import type { Queryable } from './db';
import { one, many, tx } from './db';
import type { Ctx } from './context';
import { audit } from './audit';
import { enqueue, type OutboxJob } from './outbox';
import { isSuppressed } from './crm';
import { createDeliveryDraft } from './deliveries';

// Appointment reminders (field guide FG-065, gap N-07; D-15).
//
//  schedule  when an appointment is created, one outbox job per offset
//            (24 h and 2 h before the start). The dedupe key is
//            appointment id + start + offset, so a booking replay queues
//            nothing new. Offsets already in the past are not scheduled.
//  change    cancel, reschedule (a new appointment; the old one is
//            cancelled), a move in Google Calendar, an outcome (attended or
//            no-show) or a failed reservation cancels the pending jobs. A
//            move schedules fresh ones for the new start.
//  send      the job re-checks everything at run time: the appointment is
//            still confirmed at the SAME start and not past due;
//            OPS_FLAG_REMINDERS and OPS_FLAG_EMAIL are on; not a practice
//            (is_demo) client; the contact has an email and is not
//            suppressed for email.
//            Only then is a delivery drafted, from the fixed script below
//            (never free-form text). Under D-15 the draft waits for an
//            approval unless OPS_FLAG_REMINDERS_AUTO is on, which queues the
//            fixed script itself; the delivery job re-checks the appointment
//            once more right before the provider call.
//  record    the job's outcome is written onto the job row (payload.outcome)
//            and audited; the client record shows it read-only.

/** Minutes before the start. */
export const REMINDER_OFFSETS_MINUTES = [24 * 60, 2 * 60] as const;
/** A reminder that runs this much after its due time is not sent. */
export const REMINDER_MAX_LATE_MINUTES = 60;
export const REMINDER_JOB = 'appointment.reminder';
export const REMINDER_SUBJECT_TYPE = 'appointment_reminder';

export type ReminderOutcome =
  | 'drafted' | 'queued'
  | 'skipped_flag_off' | 'skipped_no_consent' | 'skipped_no_contact' | 'skipped_demo' | 'skipped_stale' | 'skipped_late'
  | 'cancelled';

type JobCtx = Pick<Ctx, 'correlationId' | 'now'>;

export const reminderKey = (appointmentId: string, startsAt: Date, offsetMinutes: number) =>
  `appt.reminder:${appointmentId}:${startsAt.toISOString()}:${offsetMinutes}m`;

/** The fixed reminder script. The only inputs are the appointment's own
 *  time, zone and meeting link: there is no way to pass other text. */
export function renderReminder(a: { starts_at: Date; timezone: string; conference_url: string | null }, offsetMinutes: number): { subject: string; text: string } {
  const when = new Intl.DateTimeFormat('en-US', { timeZone: a.timezone, dateStyle: 'full', timeStyle: 'short' }).format(a.starts_at);
  const lead = offsetMinutes >= 24 * 60 ? 'tomorrow' : 'soon';
  return {
    subject: `Reminder: our meeting ${lead} — ${when}`,
    text: `A reminder that we're meeting ${when} (${a.timezone}).${a.conference_url ? `\nJoin: ${a.conference_url}` : ''}\nIf you need a different time, reply to this email and we'll find one.`,
  };
}

/** Inside the booking transaction. Offsets whose time has passed are
 *  skipped (never sent late). A job cancelled for this same start (moved
 *  away and back) is brought back. */
export async function scheduleReminders(c: Queryable, ctx: JobCtx, a: { id: string; organizationId: string; startsAt: Date }) {
  const now = ctx.now().getTime();
  let scheduled = 0;
  for (const offset of REMINDER_OFFSETS_MINUTES) {
    const runAfter = new Date(a.startsAt.getTime() - offset * 60_000);
    if (runAfter.getTime() <= now) continue;
    const dedupeKey = reminderKey(a.id, a.startsAt, offset);
    const r = await enqueue(c, { organizationId: a.organizationId, kind: REMINDER_JOB, dedupeKey, runAfter, maxAttempts: 5, correlationId: ctx.correlationId,
      payload: { appointmentId: a.id, startsAt: a.startsAt.toISOString(), offsetMinutes: offset } });
    if (!r.created) {
      await c.query(`update ops.outbox_jobs set status='pending', attempts=0, run_after=$3, last_error=null, payload=payload - 'outcome' - 'reason' - 'deliveryId'
                      where id=$1 and organization_id=$2 and status='cancelled'`, [r.id, a.organizationId, runAfter]);
    }
    scheduled++;
  }
  return scheduled;
}

/** Cancels the appointment's pending reminders and any reminder message
 *  not yet sent. */
export async function cancelReminders(c: Queryable, organizationId: string, appointmentId: string, reason: string) {
  const jobs = await c.query(
    `update ops.outbox_jobs set status='cancelled', payload = payload || jsonb_build_object('outcome','cancelled','reason',$3::text)
      where organization_id=$1 and kind=$4 and status='pending' and payload->>'appointmentId'=$2`,
    [organizationId, appointmentId, reason, REMINDER_JOB]);
  const ds = await many<{ id: string }>(c,
    `update ops.deliveries set status='cancelled', last_error=$3 where organization_id=$1 and subject_type=$4 and subject_id=$2 and status in ('draft','approved','queued') returning id`,
    [organizationId, appointmentId, `reminder withdrawn: ${reason}`, REMINDER_SUBJECT_TYPE]);
  if (ds.length) {
    await c.query(`update ops.outbox_jobs set status='cancelled' where organization_id=$1 and kind='delivery.send' and status='pending' and payload->>'deliveryId' = any($2::text[])`,
      [organizationId, ds.map((d) => d.id)]);
  }
  return { jobs: jobs.rowCount ?? 0, deliveries: ds.length };
}

interface ApptRow { id: string; organization_id: string; client_id: string; engagement_id: string; contact_id: string | null; status: string; starts_at: Date; timezone: string; conference_url: string | null }

/** Is a reminder for this start still right to send now? */
function staleReason(a: ApptRow | undefined, startsAt: Date, now: Date): 'skipped_stale' | 'skipped_late' | null {
  if (!a || a.status !== 'confirmed' || a.starts_at.getTime() !== startsAt.getTime()) return 'skipped_stale';
  if (now.getTime() >= a.starts_at.getTime()) return 'skipped_late';
  return null;
}

/** The outbox body for one reminder. Safe to run any number of times: the
 *  delivery is keyed by the reminder, so it is drafted and sent once. */
export async function executeReminder(ctx: Ctx, job: Pick<OutboxJob, 'id' | 'organization_id' | 'payload'>): Promise<ReminderOutcome> {
  const orgId = job.organization_id;
  const appointmentId = String(job.payload.appointmentId ?? '');
  const startsAt = new Date(String(job.payload.startsAt ?? ''));
  const offset = Number(job.payload.offsetMinutes);
  const sys = { ...ctx, principal: { kind: 'system' as const, organizationId: orgId, reason: REMINDER_JOB } };
  const now = ctx.now();

  const record = async (q: Queryable, outcome: ReminderOutcome, extra: { reason?: string; deliveryId?: string } = {}) => {
    await q.query(`update ops.outbox_jobs set payload = payload || $2::jsonb where id=$1 and organization_id=$3`,
      [job.id, JSON.stringify({ outcome, reason: extra.reason ?? null, deliveryId: extra.deliveryId ?? null, decidedAt: now.toISOString() }), orgId]);
    await audit(q, sys, { action: 'appointment.reminder', subjectType: 'appointment', subjectId: /^[0-9a-f-]{36}$/i.test(appointmentId) ? appointmentId : null,
      outcome: outcome === 'drafted' || outcome === 'queued' ? 'succeeded' : 'denied', organizationId: orgId, metadata: { outcome, offset_minutes: offset, reason: extra.reason ?? null } });
    return outcome;
  };

  if (!/^[0-9a-f-]{36}$/i.test(appointmentId) || Number.isNaN(startsAt.getTime()) || !REMINDER_OFFSETS_MINUTES.includes(offset as 1440)) {
    return record(ctx.db, 'skipped_stale', { reason: 'malformed reminder' });
  }

  // A previous run already drafted it: report that, send nothing new.
  const prior = await one<{ id: string; status: string }>(ctx.db, `select id, status from ops.deliveries where organization_id=$1 and idempotency_key=$2`, [orgId, reminderKey(appointmentId, startsAt, offset)]);
  if (prior) return prior.status === 'draft' ? 'drafted' : 'queued';

  // Organization-scoped: a job never reads another organization's appointment.
  const a = await one<ApptRow>(ctx.db, `select id, organization_id, client_id, engagement_id, contact_id, status, starts_at, timezone, conference_url from ops.appointments where id=$1 and organization_id=$2`, [appointmentId, orgId]);
  const stale = staleReason(a, startsAt, now);
  if (stale) return record(ctx.db, stale, { reason: stale === 'skipped_late' ? 'the meeting already started' : 'the meeting was moved, cancelled or not confirmed' });
  if (now.getTime() > startsAt.getTime() - offset * 60_000 + REMINDER_MAX_LATE_MINUTES * 60_000) return record(ctx.db, 'skipped_late', { reason: 'ran too long after it was due' });

  const flags = ctx.cfg.flags;
  if (!flags.reminders || !flags.email) return record(ctx.db, 'skipped_flag_off', { reason: !flags.reminders ? 'OPS_FLAG_REMINDERS is off' : 'OPS_FLAG_EMAIL is off' });

  const client = await one<{ is_demo: boolean }>(ctx.db, `select is_demo from ops.clients where id=$1 and organization_id=$2`, [a!.client_id, orgId]);
  if (!client || client.is_demo) return record(ctx.db, 'skipped_demo', { reason: 'practice client' });
  const contact = a!.contact_id ? await one<{ email: string | null; archived_at: Date | null }>(ctx.db, `select email, archived_at from ops.contacts where id=$1 and organization_id=$2`, [a!.contact_id, orgId]) : undefined;
  if (!contact?.email || contact.archived_at) return record(ctx.db, 'skipped_no_contact', { reason: 'no contact email on the meeting' });
  if (await isSuppressed(ctx.db, orgId, contact.email, 'email')) return record(ctx.db, 'skipped_no_consent', { reason: 'the contact opted out of email' });

  return tx(ctx.db, async (c) => {
    // Lock the appointment so a concurrent cancel/move can't slip between the check and the draft.
    const locked = await one<ApptRow>(c, `select id, organization_id, client_id, engagement_id, contact_id, status, starts_at, timezone, conference_url from ops.appointments where id=$1 and organization_id=$2 for update`, [appointmentId, orgId]);
    const again = staleReason(locked, startsAt, now);
    if (again) return record(c, again);
    const d = await createDeliveryDraft(c, sys, {
      organizationId: orgId, clientId: locked!.client_id, engagementId: locked!.engagement_id, contactId: locked!.contact_id!, kind: 'calendar_link',
      subjectType: REMINDER_SUBJECT_TYPE, subjectId: appointmentId, payload: renderReminder(locked!, offset),
      idempotencyKey: reminderKey(appointmentId, startsAt, offset), createdByKind: 'system',
    });
    if (!flags.remindersAuto) return record(c, 'drafted', { deliveryId: d.id, reason: 'awaiting approval (D-15)' });
    if (d.replayed && d.status !== 'draft') return record(c, 'queued', { deliveryId: d.id });
    // D-15 automation: the fixed script is approved by the system, bound to its hash.
    const hash = (await one<{ payload_hash: string }>(c, `select payload_hash from ops.deliveries where id=$1`, [d.id]))!.payload_hash;
    const appr = (await one<{ id: string }>(c,
      `insert into ops.approvals (organization_id, kind, subject_type, subject_id, subject_hash, status, requested_by_kind, decided_at, reason)
       values ($1,'document_send','delivery',$2,$3,'approved','system',now(),'D-15 fixed reminder script (OPS_FLAG_REMINDERS_AUTO)') returning id`,
      [orgId, d.id, hash]))!;
    await c.query(`update ops.deliveries set status='queued', approval_id=$2, queued_at=now(), version=version+1 where id=$1 and status='draft'`, [d.id, appr.id]);
    await enqueue(c, { organizationId: orgId, kind: 'delivery.send', dedupeKey: `delivery:${d.id}`, payload: { deliveryId: d.id }, correlationId: ctx.correlationId });
    return record(c, 'queued', { deliveryId: d.id });
  });
}

/** Right before a reminder delivery goes to the provider: still the same
 *  confirmed meeting, still ahead? The start is part of its idempotency key. */
export async function reminderStillValid(q: Queryable, d: { organization_id: string; subject_id: string | null; idempotency_key: string }, now: Date): Promise<boolean> {
  const m = /^appt\.reminder:[0-9a-f-]{36}:(.+):\d+m$/i.exec(d.idempotency_key);
  if (!m || !d.subject_id) return false;
  const a = await one<ApptRow>(q, `select id, organization_id, client_id, engagement_id, contact_id, status, starts_at, timezone, conference_url from ops.appointments where id=$1 and organization_id=$2`, [d.subject_id, d.organization_id]);
  return staleReason(a, new Date(m[1]), now) === null;
}

/** Read-only view for the client record. */
export async function remindersForAppointments(q: Queryable, organizationId: string, appointmentIds: string[]) {
  if (!appointmentIds.length) return [];
  return many<{ appointment_id: string; offset_minutes: number; starts_at: string; run_after: Date; status: string; outcome: string | null; reason: string | null }>(q,
    `select payload->>'appointmentId' as appointment_id, (payload->>'offsetMinutes')::int as offset_minutes, payload->>'startsAt' as starts_at, run_after,
            case when status='cancelled' then 'cancelled' when payload ? 'outcome' then payload->>'outcome' when status in ('pending','leased') then 'scheduled' else status end as status,
            payload->>'outcome' as outcome, payload->>'reason' as reason
       from ops.outbox_jobs where organization_id=$1 and kind=$3 and payload->>'appointmentId' = any($2::text[]) order by run_after`,
    [organizationId, appointmentIds, REMINDER_JOB]);
}
