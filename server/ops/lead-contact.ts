import { many, one, tx } from './db';
import type { Ctx } from './context';
import { audit } from './audit';
import { invalid, notFound } from './errors';
import { requireRoleAudited } from './analytics-period';

// Recorded contact attempts on a lead (MB-8.9 speed to lead; G3). A team
// member records that they tried to reach a lead (a call, an email sent
// outside the ops app, a text). Append-only (database trigger); nothing is
// sent from here. Owner and manager, like the leads inbox.

export const CONTACT_CHANNELS = ['phone', 'email', 'text', 'whatsapp', 'in_person', 'other'] as const;

export async function recordContactAttempt(ctx: Ctx, leadId: string, i: { channel: (typeof CONTACT_CHANNELS)[number]; attemptedAt?: string | null; note?: string | null }) {
  const m = await requireRoleAudited(ctx, 'lead.contact_attempt', 'owner', 'manager');
  const now = ctx.now();
  const at = i.attemptedAt ? new Date(i.attemptedAt) : now;
  if (Number.isNaN(+at)) throw invalid('That time is not valid.');
  if (+at > +now + 60_000) throw invalid('A contact attempt cannot be in the future.');
  return tx(ctx.db, async (c) => {
    const lead = await one<{ id: string; received_at: Date }>(c, `select id, received_at from ops.leads where id=$1 and organization_id=$2`, [leadId, m.organizationId]);
    if (!lead) throw notFound('lead');
    if (+at < +new Date(lead.received_at) - 60_000) throw invalid('A contact attempt cannot be before the lead was received.');
    const r = await c.query(`insert into ops.lead_contact_attempts (organization_id, lead_id, channel, attempted_at, note, recorded_by) values ($1,$2,$3,$4,$5,$6) returning id`,
      [m.organizationId, leadId, i.channel, at, i.note?.trim() || null, m.id]);
    await audit(c, ctx, { action: 'lead.contact_attempt', subjectType: 'lead', subjectId: leadId, outcome: 'succeeded', metadata: { channel: i.channel } });
    return { id: r.rows[0].id as string, attemptedAt: at.toISOString() };
  });
}

export async function contactAttempts(ctx: Ctx, leadId: string) {
  const m = await requireRoleAudited(ctx, 'lead.contact_attempts', 'owner', 'manager');
  if (!(await one(ctx.db, `select 1 from ops.leads where id=$1 and organization_id=$2`, [leadId, m.organizationId]))) throw notFound('lead');
  return many(ctx.db, `select a.id, a.channel, a.attempted_at, a.note, coalesce(mm.display_name, mm.email) recorded_by
      from ops.lead_contact_attempts a left join ops.memberships mm on mm.id=a.recorded_by where a.organization_id=$1 and a.lead_id=$2 order by a.attempted_at`, [m.organizationId, leadId]);
}
