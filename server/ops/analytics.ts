import { busyDays } from './busyday';
import { many, one } from './db';
import type { Ctx } from './context';
import { internal, requireRole } from './authz';
import { pendingApprovals } from './approvals';

// Analytics and the operational Overview (E02). Definitions live in
// docs/crm/metric-dictionary.md (version METRICS_VERSION). All counts come
// from deduplicated ledgers (domain_events, ledger_entries) and exclude
// demo/sandbox data unless explicitly requested.

export const METRICS_VERSION = '2026-12-01.1';

export interface Range { from: string; to: string; includeDemo?: boolean }

export async function funnel(ctx: Ctx, r: Range) {
  const m = requireRole(ctx, 'owner', 'manager');
  // Cohort = engagements OPENED in [from, to). Each later stage counts the
  // unique engagements of that cohort that ever entered it.
  const rows = await many<{ stage: string; engagements: number }>(ctx.db,
    `with cohort as (
       select engagement_id from ops.domain_events where organization_id=$1 and name='engagement.opened' and occurred_at >= $2 and occurred_at < $3 and ($4 or not is_demo))
     select s.stage, count(distinct d.engagement_id)::int as engagements
       from unnest(array['questionnaire','meeting','proposal','agreement','payment','onboarding','scaling_project','execution','owner_approval','delivery','ongoing_service']) as s(stage)
       left join ops.domain_events d on d.organization_id=$1 and d.name='engagement.stage_entered' and d.props->>'to' = s.stage and d.engagement_id in (select engagement_id from cohort)
      group by s.stage`, [m.organizationId, r.from, r.to, r.includeDemo ?? false]);
  const cohort = (await one<{ n: number }>(ctx.db, `select count(distinct engagement_id)::int n from ops.domain_events where organization_id=$1 and name='engagement.opened' and occurred_at >= $2 and occurred_at < $3 and ($4 or not is_demo)`,
    [m.organizationId, r.from, r.to, r.includeDemo ?? false]))!.n;
  const order = ['questionnaire', 'meeting', 'proposal', 'agreement', 'payment', 'onboarding', 'scaling_project', 'execution', 'owner_approval', 'delivery', 'ongoing_service'];
  return { metricsVersion: METRICS_VERSION, denominator: 'engagements opened in range', cohort, stages: order.map((s) => ({ stage: s, engagements: rows.find((x) => x.stage === s)?.engagements ?? 0, rate: cohort ? (rows.find((x) => x.stage === s)?.engagements ?? 0) / cohort : null })) };
}

export async function sources(ctx: Ctx, r: Range) {
  const m = requireRole(ctx, 'owner', 'manager');
  return many(ctx.db,
    `select coalesce(a.channel, l.source) as source, count(*)::int as leads, count(*) filter (where l.status='converted')::int as converted
       from ops.leads l left join ops.attributions a on a.lead_id=l.id and a.first_touch
      where l.organization_id=$1 and l.status <> 'duplicate' and l.received_at >= $2 and l.received_at < $3 and ($4 or not l.is_demo)
      group by 1 order by 2 desc`, [m.organizationId, r.from, r.to, r.includeDemo ?? false]);
}

export async function latencies(ctx: Ctx, r: Range) {
  const m = requireRole(ctx, 'owner', 'manager');
  const approval = await one<{ n: number; p50: number | null; p90: number | null }>(ctx.db,
    `select count(*)::int n, percentile_cont(0.5) within group (order by extract(epoch from decided_at - requested_at)) p50,
            percentile_cont(0.9) within group (order by extract(epoch from decided_at - requested_at)) p90
       from ops.approvals where organization_id=$1 and decided_at >= $2 and decided_at < $3 and status in ('approved','rejected')`, [m.organizationId, r.from, r.to]);
  const delivery = await one<{ n: number; p50: number | null }>(ctx.db,
    `select count(*)::int n, percentile_cont(0.5) within group (order by extract(epoch from first_release - approved_at)) p50 from (
       select pv.approved_at, (select min(r.released_at) from ops.releases r where r.project_id=pv.project_id and r.released_at >= pv.approved_at) as first_release
         from ops.plan_versions pv where pv.organization_id=$1 and pv.version = (select min(version) from ops.plan_versions x where x.project_id=pv.project_id and x.status in ('approved','superseded'))
          and pv.approved_at >= $2 and pv.approved_at < $3) t where first_release is not null`, [m.organizationId, r.from, r.to]);
  return { approval_seconds: approval, delivery_seconds: delivery };
}

export async function billingOutcomes(ctx: Ctx, r: Range & { currency?: string }) {
  const m = requireRole(ctx, 'owner', 'manager');
  return many(ctx.db,
    `select kind, currency, livemode, sum(amount_minor)::bigint as amount_minor, count(*)::int as entries
       from ops.ledger_entries where organization_id=$1 and occurred_at >= $2 and occurred_at < $3 and ($4 or not is_demo) and ($5::text is null or currency=$5)
      group by kind, currency, livemode order by kind`, [m.organizationId, r.from, r.to, r.includeDemo ?? false, r.currency ?? null]);
}

/** Agent runs per agent. Practice runs (a practice client's project) are
 *  excluded unless includeDemo, like every other practice record (D-30). */
export async function agentQuality(ctx: Ctx, r: Range) {
  const m = requireRole(ctx, 'owner', 'manager');
  return many(ctx.db,
    `select a.name, count(*)::int runs, count(*) filter (where r.status='proposed')::int proposed, count(*) filter (where r.status='refused')::int refused,
            count(*) filter (where r.status='failed')::int failed, coalesce(sum(r.cost_minor),0)::bigint cost_minor
       from ops.agent_runs r join ops.agent_identities a on a.id=r.agent_id
       left join ops.projects p on p.id=r.project_id left join ops.clients c on c.id=p.client_id
      where r.organization_id=$1 and r.created_at >= $2 and r.created_at < $3 and ($4 or not coalesce(c.is_demo, false)) group by a.name`, [m.organizationId, r.from, r.to, r.includeDemo ?? false]);
}

export async function operations(ctx: Ctx) {
  const m = requireRole(ctx, 'owner', 'manager');
  const q = (await one<{ pending: number; dead: number; oldest_s: number | null; retrying: number }>(ctx.db,
    `select count(*) filter (where status in ('pending','leased'))::int pending, count(*) filter (where status='dead')::int dead,
            extract(epoch from now() - min(created_at) filter (where status in ('pending','leased')))::int oldest_s,
            count(*) filter (where status='pending' and attempts > 0)::int retrying
       from ops.outbox_jobs where organization_id=$1`, [m.organizationId]))!;
  const receipts = (await one<{ unprocessed: number; reconcile: number; rejected: number; p50_ms: number | null }>(ctx.db,
    `select count(*) filter (where processed_at is null)::int unprocessed, count(*) filter (where outcome='needs_reconciliation')::int reconcile,
            count(*) filter (where outcome='rejected')::int rejected,
            percentile_cont(0.5) within group (order by extract(epoch from processed_at - received_at) * 1000) p50_ms
       from ops.provider_receipts where organization_id=$1 and received_at > now() - interval '30 days'`, [m.organizationId]))!;
  const dead = await many(ctx.db, `select id, kind, attempts, last_error, created_at from ops.outbox_jobs where organization_id=$1 and status='dead' order by created_at desc limit 20`, [m.organizationId]);
  const reconcile = await many(ctx.db, `select id, provider, kind, outcome_reason, received_at, subject_type, subject_id from ops.provider_receipts where organization_id=$1 and outcome='needs_reconciliation' order by received_at desc limit 20`, [m.organizationId]);
  return { queue: q, receipts, deadJobs: dead, reconciliation: reconcile };
}

/** Overview: each item links to a real record; empty/degraded states are explicit. */
export async function overview(ctx: Ctx) {
  const m = internal(ctx);
  const manager = m.role !== 'staff';
  const [myTasks, meetings, blocked, recent, followUps] = await Promise.all([
    many(ctx.db, `select t.id, t.title, t.status, t.due_at, t.project_id, c.name as client_name from ops.tasks t join ops.clients c on c.id=t.client_id
                   where t.assignee_kind='membership' and t.assignee_id=$1 and t.status not in ('done','cancelled') order by t.due_at nulls last limit 20`, [m.id]),
    many(ctx.db, `select a.id, a.starts_at, a.timezone, a.status, a.client_id, c.name as client_name from ops.appointments a join ops.clients c on c.id=a.client_id
                   where a.organization_id=$1 and a.status in ('confirmed','reserved','failed') and a.starts_at > now() - interval '1 hour' and ($2 or a.organizer_membership_id=$3)
                   order by a.starts_at limit 10`, [m.organizationId, manager, m.id]),
    manager ? many(ctx.db, `select e.id, e.client_id, c.name as client_name, e.stage, e.next_action, e.next_action_due from ops.engagements e join ops.clients c on c.id=e.client_id
                   where e.organization_id=$1 and e.status='open' and not e.is_demo and (e.next_action_due < now() or e.updated_at < now() - interval '14 days') order by e.next_action_due nulls first limit 15`, [m.organizationId]) : Promise.resolve([]),
    manager ? many(ctx.db, `select action, subject_type, subject_id, outcome, occurred_at, actor_kind from ops.audit_events where organization_id=$1 and outcome in ('succeeded','denied') order by occurred_at desc limit 15`, [m.organizationId]) : Promise.resolve([]),
    many(ctx.db, `select f.id, f.title, f.due_at, f.client_id, c.name as client_name from ops.follow_ups f join ops.clients c on c.id=f.client_id where f.assignee_membership_id=$1 and f.done_at is null order by f.due_at limit 15`, [m.id]),
  ]);
  const approvals = m.role === 'owner' || m.role === 'manager' ? await pendingApprovals(ctx) : [];
  // Outbound messages drafted but not yet approved (DEV-004). Owners and
  // managers see the organization; outreach drafts need the owner.
  const outbound = manager
    ? (await one<{ drafts: number; outreach: number }>(ctx.db,
        `select count(*)::int as drafts, count(*) filter (where kind='outreach')::int as outreach from ops.deliveries where organization_id=$1 and status='draft'`, [m.organizationId]))!
    : null;
  const ops = manager ? await operations(ctx) : null;
  // Busy-day heads-up (behind OPS_FLAG_CALENDAR): owners and managers see
  // every host; staff see their own days.
  const busy = (await busyDays(ctx.db, ctx.cfg, m.organizationId)).filter((b) => manager || b.organizerMembershipId === m.id);
  return {
    busyDays: busy,
    busyDayCalls: ctx.cfg.scheduling.busyDayCalls,
    role: m.role,
    approvals,
    outbound,
    myTasks,
    followUps,
    meetings,
    blocked,
    recent,
    connectors: connectorHealth(ctx, ops),
  };
}

export function connectorHealth(ctx: Ctx, ops: Awaited<ReturnType<typeof operations>> | null) {
  const f = ctx.cfg.flags;
  const mode = ctx.providers.mode;
  const state = (on: boolean) => (!on ? 'off' : mode === 'fixture' ? 'fixture' : 'configured');
  const degraded = ops ? ops.queue.dead > 0 || ops.receipts.reconcile > 0 : false;
  return {
    mode,
    email: state(f.email),
    outreach: state(f.outreach),
    payments: state(f.payments),
    calendar: state(f.calendar),
    agents: state(f.agentActions),
    whatsapp: state(f.whatsapp),
    esign: mode === 'fixture' ? 'fixture' : 'configured',
    queue: ops ? (ops.queue.dead > 0 ? 'failed' : (ops.queue.oldest_s ?? 0) > 900 ? 'stale' : 'ok') : 'unknown',
    degraded,
  };
}
