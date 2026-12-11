import type { Ctx } from './context';
import { many, one } from './db';
import { audit } from './audit';
import { notFound } from './errors';
import { requireRoleAudited } from './analytics-period';
import { outsideHours } from './analytics-calc';

// Speed to lead for one lead (MB-8.9): the five stages with their recorded
// times, so the lead screen shows where time went. Stages:
//   inquiry received   ops.leads.received_at (form submitted, or entered)
//   in CRM             ops.leads.created_at
//   notification sent  first in-app notification (ops.lead_notifications)
//   authorized response first recorded contact attempt, delivery released
//                      to send, or LIE call (same rule as Analytics)
//   booking            first reserved/confirmed/completed appointment on
//                      the lead's engagement
// Owner and manager, like the leads inbox. Nothing is guessed: a stage
// without a record says so.

const TARGET_SECONDS = 300;

export async function leadSpeed(ctx: Ctx, leadId: string) {
  const m = await requireRoleAudited(ctx, 'lead.speed_view', 'owner', 'manager');
  const r = await one<{ received_at: Date; created_at: Date; source: string; status: string; notified_at: Date | null; notified: number; response_at: Date | null; booked_at: Date | null; qualification: string | null }>(ctx.db,
    `select l.received_at, l.created_at, l.source, l.status,
            (select min(n.created_at) from ops.lead_notifications n where n.organization_id=$1 and n.lead_id=l.id) notified_at,
            (select count(*)::int from ops.lead_notifications n where n.organization_id=$1 and n.lead_id=l.id) notified,
            least(
              (select min(x.attempted_at) from ops.lead_contact_attempts x where x.organization_id=$1 and x.lead_id=l.id and x.attempted_at >= l.received_at),
              (select min(coalesce(d.sent_at, d.queued_at)) from ops.deliveries d where l.client_id is not null and d.organization_id=$1 and d.client_id=l.client_id
                 and d.kind in ('document','calendar_link','questionnaire_link','outreach') and d.status in ('queued','sent','provider_confirmed') and coalesce(d.sent_at, d.queued_at) >= l.received_at),
              (select min(c.created_at) from ops.lie_call_attempts c join ops.lie_opportunities o on o.id=c.opportunity_id
                 where l.client_id is not null and c.organization_id=$1 and o.client_id=l.client_id and c.created_at >= l.received_at)) response_at,
            (select min(ap.created_at) from ops.appointments ap where l.engagement_id is not null and ap.organization_id=$1 and ap.engagement_id=l.engagement_id
               and ap.status in ('reserved','confirmed','completed') and ap.created_at >= l.received_at) booked_at,
            (select q.state from ops.lead_qualifications q where q.organization_id=$1 and q.lead_id=l.id) qualification
       from ops.leads l where l.id=$2 and l.organization_id=$1`, [m.organizationId, leadId]);
  if (!r) throw notFound('lead');
  const secs = (a: Date | null, b: Date | null) => (a && b ? Math.max(0, Math.round((+b - +a) / 1000)) : null);
  const firstResponse = secs(r.received_at, r.response_at);
  const quality = r.status === 'converted' || r.qualification === 'booked' || r.qualification === 'handed_off' ? 'qualified'
    : r.status === 'disqualified' || r.qualification === 'opted_out' ? 'disqualified' : 'unknown';
  return {
    targetSeconds: TARGET_SECONDS,
    afterHours: outsideHours(r.received_at, ctx.cfg.scheduling),
    missed: firstResponse === null ? (+ctx.now() - +r.received_at) / 1000 > TARGET_SECONDS : firstResponse > TARGET_SECONDS,
    quality, qualificationState: r.qualification,
    stages: [
      { key: 'received', label: 'Inquiry received', at: r.received_at, sinceStart: 0 },
      { key: 'in_crm', label: 'In CRM', at: r.created_at, sinceStart: secs(r.received_at, r.created_at) },
      { key: 'notified', label: 'Notification sent', at: r.notified_at, sinceStart: secs(r.received_at, r.notified_at), detail: r.notified ? `In-app notification to ${r.notified} ${r.notified === 1 ? 'person' : 'people'}` : r.source === 'import' ? 'Imported leads do not notify' : 'No notification recorded' },
      { key: 'response', label: 'First authorized response', at: r.response_at, sinceStart: firstResponse },
      { key: 'booking', label: 'Booking', at: r.booked_at, sinceStart: secs(r.received_at, r.booked_at) },
    ],
  };
}

/** New-lead notifications for the signed-in owner or manager. */
export async function myNotifications(ctx: Ctx) {
  const m = await requireRoleAudited(ctx, 'lead.notifications_view', 'owner', 'manager');
  return many(ctx.db,
    `select n.id, n.lead_id, l.business_name, l.source, n.created_at, n.read_at from ops.lead_notifications n join ops.leads l on l.id=n.lead_id
      where n.organization_id=$1 and n.membership_id=$2 order by (n.read_at is null) desc, n.created_at desc limit 50`, [m.organizationId, m.id]);
}

export async function markNotificationRead(ctx: Ctx, id: string) {
  const m = await requireRoleAudited(ctx, 'lead.notification_read', 'owner', 'manager');
  const r = await ctx.db.query(`update ops.lead_notifications set read_at=coalesce(read_at, $3) where id=$1 and organization_id=$2 and membership_id=$4`, [id, m.organizationId, ctx.now(), m.id]);
  if (!r.rowCount) throw notFound('notification');
  await audit(ctx.db, ctx, { action: 'lead.notification_read', subjectType: 'lead_notification', subjectId: id, outcome: 'succeeded' });
  return { read: true };
}
