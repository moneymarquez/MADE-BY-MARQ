import type { Tx } from './db';
import { one, many, tx } from './db';
import type { Ctx } from './context';
import { assertClientAccess, member, requireRole } from './authz';
import type { MembershipRef } from './context';
import { audit, emitEvent } from './audit';
import { conflict, invalid, notFound } from './errors';
import { contentHash } from './crypto';
import { enqueue } from './outbox';
import { isSuppressed } from './crm';
import { executeWhatsapp, whatsappPermission } from './messaging';
import { REMINDER_SUBJECT_TYPE, reminderStillValid } from './reminders';

// Sends from the client record: draft → approved → queued → sent →
// provider_confirmed | failed (plus blocked/cancelled). The payload is
// immutable once approved (the approval binds payload_hash). Sends are
// idempotent by delivery id at the provider, and suppressions are checked
// at execution, not only at draft time.

export type DeliveryKind = 'document' | 'calendar_link' | 'questionnaire_link' | 'outreach' | 'release_notice' | 'client_invite';

export async function createDeliveryDraft(c: Tx, ctx: Ctx, i: {
  organizationId: string; clientId: string; engagementId?: string | null; contactId: string; kind: DeliveryKind;
  subjectType?: string; subjectId?: string; payload: { subject: string; text: string }; idempotencyKey: string; createdByKind?: 'user' | 'agent' | 'system';
}) {
  const hash = contentHash(i.payload);
  const existing = await one<{ id: string; payload_hash: string; status: string }>(c, `select id, payload_hash, status from ops.deliveries where organization_id=$1 and idempotency_key=$2`, [i.organizationId, i.idempotencyKey]);
  if (existing) {
    if (existing.payload_hash !== hash) throw conflict('idempotency_mismatch', 'A different message was already drafted with this key.');
    return { id: existing.id, status: existing.status, replayed: true };
  }
  const creator = ctx.principal.kind === 'user' ? ctx.principal.membership?.id : ctx.principal.kind === 'agent' ? ctx.principal.agentId : null;
  const row = (await one<{ id: string }>(c,
    `insert into ops.deliveries (organization_id, client_id, engagement_id, kind, contact_id, subject_type, subject_id, payload, payload_hash, idempotency_key, created_by, created_by_kind)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
    [i.organizationId, i.clientId, i.engagementId ?? null, i.kind, i.contactId, i.subjectType ?? null, i.subjectId ?? null, JSON.stringify(i.payload), hash, i.idempotencyKey,
      creator ?? '00000000-0000-0000-0000-000000000000', i.createdByKind ?? (ctx.principal.kind === 'agent' ? 'agent' : ctx.principal.kind === 'user' ? 'user' : 'system')]))!;
  await audit(c, ctx, { action: 'delivery.draft', subjectType: 'delivery', subjectId: row.id, outcome: 'succeeded', organizationId: i.organizationId, scope: { client_id: i.clientId, kind: i.kind } });
  return { id: row.id, status: 'draft', replayed: false };
}

export async function draftDelivery(ctx: Ctx, clientId: string, i: { engagementId?: string | null; contactId: string; kind: 'document' | 'calendar_link' | 'outreach'; subject: string; text: string; subjectType?: string; subjectId?: string; idempotencyKey: string }) {
  return tx(ctx.db, async (c) => {
    const m = await assertClientAccess(ctx, c, clientId);
    if (i.kind === 'document') {
      // Only an owner-approved document may be sent (proposal/agreement/artifact).
      const ok = i.subjectType === 'proposal_version'
        ? await one(c, `select 1 from ops.proposal_versions where id=$1 and client_id=$2 and status in ('approved','sent') and approved_hash=content_hash`, [i.subjectId, clientId])
        : i.subjectType === 'artifact_version'
          ? await one(c, `select 1 from ops.artifact_versions where id=$1 and client_id=$2 and status in ('approved','released')`, [i.subjectId, clientId])
          : undefined;
      if (!ok) throw conflict('not_approved', 'Only an approved document can be sent.');
    }
    return createDeliveryDraft(c, ctx, { organizationId: m.organizationId, clientId, engagementId: i.engagementId, contactId: i.contactId, kind: i.kind, subjectType: i.subjectType, subjectId: i.subjectId, payload: { subject: i.subject, text: i.text }, idempotencyKey: i.idempotencyKey });
  });
}

/** Who may act on a delivery: anyone with access to its company, or for a
 *  WhatsApp message to a lead with no company yet, the owner or a manager
 *  (the people who triage leads). */
async function deliveryAccess(ctx: Ctx, c: Tx, d: { client_id: string | null; organization_id: string }): Promise<MembershipRef> {
  if (d.client_id) return assertClientAccess(ctx, c, d.client_id);
  const m = requireRole(ctx, 'owner', 'manager');
  if (m.organizationId !== d.organization_id) throw notFound('message');
  return m;
}

/** Approve and queue. Outreach (every WhatsApp message included, D-15)
 *  needs the owner; other kinds are reviewed by the sender (any team
 *  member with access to the company). */
export async function approveDelivery(ctx: Ctx, id: string, payloadHash: string) {
  return tx(ctx.db, async (c) => {
    const d = await one<{ id: string; organization_id: string; client_id: string | null; kind: DeliveryKind; channel: 'email' | 'whatsapp'; thread_id: string | null; status: string; payload_hash: string; engagement_id: string | null }>(c, `select * from ops.deliveries where id=$1 for update`, [id]);
    if (!d) throw notFound('message');
    const m = await deliveryAccess(ctx, c, d);
    if ((d.kind === 'outreach' || d.channel === 'whatsapp') && m.role !== 'owner') throw invalid('Outreach drafts are approved by the owner.');
    if (d.status === 'queued' || d.status === 'sent' || d.status === 'provider_confirmed') return { id, status: d.status, replayed: true };
    if (d.status !== 'draft' && d.status !== 'approved') throw conflict('bad_state', `This message is ${d.status}.`);
    if (payloadHash !== d.payload_hash) throw conflict('changed', 'The message changed since you reviewed it — review it again.');
    if (d.channel === 'whatsapp') {
      const t = await one<{ phone_e164: string }>(c, `select phone_e164 from ops.message_threads where id=$1`, [d.thread_id]);
      const perm = t ? await whatsappPermission(c, d.organization_id, t.phone_e164) : null;
      if (!perm?.allowed) throw conflict('no_consent', perm?.reason ?? 'No WhatsApp consent.');
    }
    const flags = ctx.cfg.flags;
    const blockedBy = d.channel === 'whatsapp'
      ? (!flags.whatsapp ? 'WhatsApp sending is off (OPS_FLAG_WHATSAPP).' : null)
      : !flags.email ? 'Email sending is off (OPS_FLAG_EMAIL).' : d.kind === 'outreach' && !flags.outreach ? 'Outreach is off (OPS_FLAG_OUTREACH).' : null;
    const appr = (await one<{ id: string }>(c,
      `insert into ops.approvals (organization_id, kind, subject_type, subject_id, subject_hash, status, requested_by, decided_by, decided_at)
       values ($1,$2,'delivery',$3,$4,'approved',$5,$5,now()) returning id`,
      [d.organization_id, d.kind === 'outreach' ? 'outreach_send' : 'document_send', id, d.payload_hash, m.id]))!;
    await c.query(`update ops.deliveries set status=$2, approval_id=$3, queued_at=case when $2='queued' then now() end, last_error=$4, version=version+1 where id=$1`,
      [id, blockedBy ? 'approved' : 'queued', appr.id, blockedBy]);
    if (!blockedBy) await enqueue(c, { organizationId: d.organization_id, kind: 'delivery.send', dedupeKey: `delivery:${id}`, payload: { deliveryId: id }, correlationId: ctx.correlationId });
    await audit(c, ctx, { action: 'delivery.approve', subjectType: 'delivery', subjectId: id, outcome: 'succeeded', metadata: { kind: d.kind, channel: d.channel, queued: !blockedBy } });
    return { id, status: blockedBy ? 'approved' : 'queued', note: blockedBy, replayed: false };
  });
}

export async function cancelDelivery(ctx: Ctx, id: string) {
  return tx(ctx.db, async (c) => {
    const d = await one<{ client_id: string | null; organization_id: string; status: string }>(c, `select client_id, organization_id, status from ops.deliveries where id=$1 for update`, [id]);
    if (!d) throw notFound('message');
    await deliveryAccess(ctx, c, d);
    if (!['draft', 'approved', 'queued', 'failed'].includes(d.status)) throw conflict('bad_state', `This message is ${d.status}.`);
    await c.query(`update ops.deliveries set status='cancelled' where id=$1`, [id]);
    await c.query(`update ops.outbox_jobs set status='cancelled' where organization_id=$1 and kind='delivery.send' and status='pending' and payload->>'deliveryId'=$2`, [d.organization_id, id]);
    await audit(c, ctx, { action: 'delivery.cancel', subjectType: 'delivery', subjectId: id, outcome: 'succeeded' });
    return { ok: true };
  });
}

/** Retry a failed delivery with the SAME idempotency key at the provider. */
export async function retryDelivery(ctx: Ctx, id: string) {
  return tx(ctx.db, async (c) => {
    const d = await one<{ client_id: string | null; status: string; organization_id: string; channel: string }>(c, `select client_id, status, organization_id, channel from ops.deliveries where id=$1 for update`, [id]);
    if (!d) throw notFound('message');
    const m = await deliveryAccess(ctx, c, d);
    if (d.channel === 'whatsapp' && m.role !== 'owner') throw invalid('WhatsApp messages are retried by the owner.');
    if (d.status !== 'failed') throw conflict('bad_state', 'Only a failed message can be retried.');
    await c.query(`update ops.deliveries set status='queued', last_error=null where id=$1`, [id]);
    await enqueue(c, { organizationId: d.organization_id, kind: 'delivery.send', dedupeKey: `delivery:${id}:retry:${Date.now()}`, payload: { deliveryId: id }, correlationId: ctx.correlationId });
    await audit(c, ctx, { action: 'delivery.retry', subjectType: 'delivery', subjectId: id, outcome: 'succeeded' });
    return { ok: true };
  });
}

/** Outbox handler body. */
export async function executeDelivery(ctx: Ctx, deliveryId: string): Promise<'sent' | 'blocked' | 'noop'> {
  const d = await one<{ id: string; organization_id: string; client_id: string; engagement_id: string | null; status: string; kind: DeliveryKind; channel: 'email' | 'whatsapp'; thread_id: string | null; payload: { subject: string; text: string }; contact_id: string; subject_type: string | null; subject_id: string | null; idempotency_key: string }>(
    ctx.db, `select * from ops.deliveries where id=$1`, [deliveryId]);
  if (!d || d.status !== 'queued') return 'noop';
  // An appointment reminder approved late, or whose meeting moved or was
  // cancelled after it was queued, is withdrawn rather than sent.
  if (d.subject_type === REMINDER_SUBJECT_TYPE && !(await reminderStillValid(ctx.db, d, ctx.now()))) {
    await ctx.db.query(`update ops.deliveries set status='cancelled', last_error='reminder withdrawn: the meeting moved, was cancelled or has started' where id=$1 and status='queued'`, [d.id]);
    return 'blocked';
  }
  if (d.channel === 'whatsapp') {
    const r = await executeWhatsapp(ctx, { ...d, thread_id: d.thread_id!, payload: d.payload as unknown as Parameters<typeof executeWhatsapp>[1]['payload'] });
    return r === 'deferred' ? 'noop' : r;
  }
  const contact = await one<{ email: string | null; archived_at: Date | null }>(ctx.db, `select email, archived_at from ops.contacts where id=$1`, [d.contact_id]);
  const sys = { ...ctx, principal: { kind: 'system' as const, organizationId: d.organization_id, reason: 'delivery.send' } };
  if (!contact?.email || contact.archived_at || (await isSuppressed(ctx.db, d.organization_id, contact.email, 'email'))) {
    await tx(ctx.db, async (c) => {
      await c.query(`update ops.deliveries set status='blocked', last_error=$2 where id=$1 and status='queued'`, [d.id, contact?.email ? 'recipient suppressed or archived' : 'no email address']);
      await audit(c, sys, { action: 'delivery.blocked', subjectType: 'delivery', subjectId: d.id, outcome: 'denied', metadata: { reason: 'suppressed_or_missing' } });
    });
    return 'blocked';
  }
  const flags = ctx.cfg.flags;
  if (!flags.email || (d.kind === 'outreach' && !flags.outreach)) {
    await ctx.db.query(`update ops.deliveries set status='approved', last_error='sending turned off before execution' where id=$1 and status='queued'`, [d.id]);
    return 'blocked';
  }
  await ctx.db.query(`update ops.deliveries set attempts = attempts + 1 where id=$1`, [d.id]);
  const res = await ctx.providers.email.send({ to: contact.email, subject: d.payload.subject, text: d.payload.text, idempotencyKey: `delivery:${d.id}` });
  await tx(ctx.db, async (c) => {
    await c.query(`update ops.deliveries set status='sent', sent_at=now(), provider_message_id=$2, last_error=null where id=$1 and status='queued'`, [d.id, res.messageId]);
    await audit(c, sys, { action: 'delivery.sent', subjectType: 'delivery', subjectId: d.id, outcome: 'succeeded', metadata: { kind: d.kind } });
    await emitEvent(c, { organizationId: d.organization_id, name: 'delivery.sent', dedupeKey: `delivery.sent:${d.id}`, engagementId: d.engagement_id, clientId: d.client_id, props: { kind: d.kind } });
    if (d.kind === 'document') {
      const s = await one<{ subject_type: string; subject_id: string }>(c, `select subject_type, subject_id from ops.deliveries where id=$1`, [d.id]);
      if (s?.subject_type === 'proposal_version') await c.query(`update ops.proposal_versions set status='sent' where id=$1 and status='approved'`, [s.subject_id]);
    }
  });
  return 'sent';
}

export async function markDeliveryFailed(db: Ctx['db'], deliveryId: string, reason: string) {
  await db.query(`update ops.deliveries set status='failed', last_error=$2 where id=$1 and status='queued'`, [deliveryId, reason.slice(0, 300)]);
}

/** Provider delivery confirmation (email provider webhook). Recorded as a
 *  delivery state only — it is never evidence for a business transition. */
export async function confirmDelivery(db: Ctx['db'], providerMessageId: string): Promise<boolean> {
  const r = await db.query(`update ops.deliveries set status='provider_confirmed', confirmed_at=now() where provider_message_id=$1 and status='sent'`, [providerMessageId]);
  return (r.rowCount ?? 0) > 0;
}

export async function deliveriesFor(ctx: Ctx, clientId: string) {
  await assertClientAccess(ctx, ctx.db, clientId);
  member(ctx);
  return many(ctx.db, `select d.id, d.kind, d.channel, d.status, d.payload, d.payload_hash, d.attempts, coalesce(d.provider_error, d.last_error) as last_error, d.created_at, d.sent_at, d.confirmed_at, d.read_at, d.deferred_until, d.engagement_id, k.full_name as contact_name
                         from ops.deliveries d left join ops.contacts k on k.id=d.contact_id where d.client_id=$1 order by d.created_at desc`, [clientId]);
}
