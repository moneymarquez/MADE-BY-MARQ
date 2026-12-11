import type { Tx } from './db';
import { many, one } from './db';
import { enqueue } from './outbox';

// The two places the WhatsApp webhook (messaging.ts) touches the
// qualification script (qualification.ts, DEV-054). Kept apart so the
// webhook does not import the script and its scheduling dependencies.

export const QUAL_INBOUND_JOB = 'qualification.inbound';
export const QUAL_JOB_KINDS = ['qualification.inbound', 'qualification.timer', 'qualification.after_booking', 'qualification.notify_owner'];

/** An opt-out stops the script at once, in the same transaction as the
 *  suppression: the conversation becomes opted_out and its pending timers
 *  and follow-up jobs are cancelled. (The suppression itself has already
 *  blocked every unsent message to the number.) */
export async function qualificationOptOut(c: Tx, orgId: string, threadId: string, source: string) {
  const rows = await many<{ id: string; state: string; question_index: number }>(c,
    `select id, state, question_index from ops.lead_qualifications where organization_id=$1 and thread_id=$2 and state <> 'opted_out' for update`, [orgId, threadId]);
  for (const q of rows) {
    await c.query(`update ops.lead_qualifications set state='opted_out', stalled_from=null, needs_owner=null, version=version+1, last_transition_at=now() where id=$1`, [q.id]);
    await c.query(`insert into ops.qualification_transitions (organization_id, qualification_id, from_state, to_state, question_index, cause, reason) values ($1,$2,$3,'opted_out',$4,'opt_out',$5)`,
      [orgId, q.id, q.state, q.question_index, `Opted out (${source})`]);
    await c.query(`update ops.outbox_jobs set status='cancelled' where organization_id=$1 and kind = any($2::text[]) and status='pending' and payload->>'qualificationId'=$3`,
      [orgId, QUAL_JOB_KINDS.filter((k) => k !== 'qualification.notify_owner'), q.id]);
  }
  return rows.length;
}

/** A reply (not an opt-out) on a number with a running script, or on any
 *  number while the script is enabled, is handed to the script by a job:
 *  the webhook stays fast and the job can call the calendar. */
export async function queueQualificationInbound(c: Tx, orgId: string, threadId: string, inboundId: string, providerMessageId: string, correlationId: string) {
  const relevant = await one(c,
    `select 1 where exists (select 1 from ops.lead_qualifications where organization_id=$1 and thread_id=$2 and state <> 'opted_out')
                 or exists (select 1 from ops.qualification_settings where organization_id=$1 and enabled)`, [orgId, threadId]);
  if (!relevant) return false;
  await enqueue(c, { organizationId: orgId, kind: QUAL_INBOUND_JOB, dedupeKey: `qual.in:${providerMessageId}`, payload: { threadId, inboundId }, correlationId, maxAttempts: 6 });
  return true;
}
