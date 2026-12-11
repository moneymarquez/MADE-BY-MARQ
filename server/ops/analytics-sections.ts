import type { Ctx } from './context';
import { many, one, tx } from './db';
import { audit } from './audit';
import { requireRole } from './authz';
import { conflict, invalid, notFound } from './errors';
import * as an from './analytics';
import { periodView, requireRoleAudited, resolvePeriod, type Period, type PeriodQuery } from './analytics-period';
import {
  allocateOverhead, figure, funnelBy, funnelCounts, funnelRates, growthScore, metricProgress, outsideHours, rate, recommendations, speedToLead, splitByWeights,
  GROWTH_DIMENSIONS, GROWTH_WEIGHTS, type GrowthDimension,
} from './analytics-calc';
import { cashCollected, expensesIn, recognizedByClient, reportLivemode, soldByService } from './billing-finance';
import { commissionsInPeriod } from './people-money';

// Analytics v2 (master brief §11): four sections, each from real rows with
// stated denominators, periods and time zone. Definitions and their
// version: docs/crm/metric-dictionary.md (ANALYTICS_VERSION).
//
// Permissions: owner and manager for Made by Marq, Client growth and AI
// workforce; Profitability, and any figure built from expenses (CAC), is
// owner only (D-11: managers see balances, not finance). Staff and clients
// get 403 from every route.

export const ANALYTICS_VERSION = '2026-12-11.2';
const num = (x: unknown) => Number(x ?? 0);
const head = (p: Period) => ({ metricsVersion: ANALYTICS_VERSION, period: periodView(p) });

// ── Made by Marq: the agency's own acquisition ─────────────────────────
interface CohortRow { id: string; conversation: boolean; interested: boolean; meeting: boolean; closed: boolean; industry: string | null; territory: string | null; pitch: string | null; person: string | null; service: string | null }

export async function agency(ctx: Ctx, pq: PeriodQuery) {
  const m = requireRole(ctx, 'owner', 'manager');
  const p = resolvePeriod(ctx, pq, 30);
  const owner = m.role === 'owner';
  const live = reportLivemode(ctx);
  // Cohort: opportunities with at least one call attempt in the period.
  // Later stages count what that cohort ever reached, up to now.
  const raw = await many<CohortRow & { calls: number }>(ctx.db,
    `with cohort as (
       select a.opportunity_id, count(*)::int calls from ops.lie_call_attempts a where a.organization_id=$1 and a.created_at >= $2 and a.created_at < $3 group by 1)
     select o.id, k.calls,
            exists (select 1 from ops.lie_call_attempts x where x.opportunity_id=o.id and x.reached in ('owner','other')) as conversation,
            (exists (select 1 from ops.lie_call_attempts x where x.opportunity_id=o.id and (x.outcome='interested' or x.interest='interested'))
              or o.status in ('interested','booked','meeting_held','proposal','won')) as interested,
            (exists (select 1 from ops.lie_bookings bk where bk.opportunity_id=o.id and bk.save_status <> 'failed') or o.status in ('booked','meeting_held','proposal','won')) as meeting,
            (o.status='won' or exists (select 1 from ops.lie_handoffs h where h.opportunity_id=o.id)) as closed,
            b.industry, nullif(concat_ws(' · ', b.state, coalesce(b.hq_county, b.hq_city)), '') as territory,
            la.pitch, la.person, coalesce(la.offer_key, o.recommended_offer) as service
       from cohort k join ops.lie_opportunities o on o.id=k.opportunity_id join ops.lie_businesses b on b.id=o.business_id
       left join lateral (
         select (select t.name || ' v' || pv.version from ops.lie_call_attempts a join ops.lie_pitch_versions pv on pv.id=a.pitch_version_id join ops.lie_pitch_templates t on t.id=pv.template_id
                  where a.opportunity_id=o.id and a.created_at >= $2 and a.created_at < $3 order by a.created_at desc limit 1) as pitch,
                (select a.offer_key from ops.lie_call_attempts a where a.opportunity_id=o.id and a.offer_key is not null and a.created_at >= $2 and a.created_at < $3 order by a.created_at desc limit 1) as offer_key,
                (select coalesce(mm.display_name, 'Team member') from ops.lie_call_attempts a left join ops.memberships mm on mm.id=a.caller_membership_id
                  where a.opportunity_id=o.id and a.created_at >= $2 and a.created_at < $3 order by a.created_at desc limit 1) as person) la on true
      limit 20000`, [m.organizationId, p.from, p.to]).catch((e: { code?: string }) => { if (e.code === '42P01') return null; throw e; });
  const rows: CohortRow[] = (raw ?? []).map((r) => {
    // A later stage implies the earlier ones (a booked meeting had a conversation).
    const closed = r.closed, meeting = r.meeting || closed, interested = r.interested || meeting, conversation = r.conversation || interested;
    return { ...r, closed, meeting, interested, conversation };
  });
  const calls = (raw ?? []).reduce((s, r) => s + num(r.calls), 0);
  const counts = funnelCounts(rows);
  const byIndustry = funnelBy(rows, (r) => r.industry);
  const byPitch = funnelBy(rows, (r) => r.pitch);
  const sources = await an.sources(ctx, { from: p.from.toISOString(), to: p.to.toISOString() }) as Array<{ source: string; leads: number; converted: number }>;
  const cash = await cashCollected(ctx.db, m.organizationId, p.from, p.to, live);
  const newClients = (await one<{ n: number }>(ctx.db,
    `select count(*)::int n from (
       select s.client_id, min(l.occurred_at) first_paid from ops.ledger_entries l join ops.billing_installments i on i.id=l.subject_id join ops.billing_schedules s on s.id=i.schedule_id
         join ops.clients c on c.id=s.client_id
        where l.organization_id=$1 and l.kind='payment' and l.subject_type='billing_installment' and l.livemode=$2 and not l.is_demo and not c.is_demo group by s.client_id) t
      where first_paid >= $3 and first_paid < $4`, [m.organizationId, live, p.from, p.to]))!.n;
  let acquisitionSpend: number | null = null;
  if (owner) {
    acquisitionSpend = num((await one<{ s: string | null }>(ctx.db,
      `select sum(amount_minor)::bigint s from ops.expenses where organization_id=$1 and allocation='acquisition' and voided_at is null and not client_ad_funds and incurred_on >= $2::date and incurred_on < $3::date`,
      [m.organizationId, p.fromDate, p.toExclusiveDate]))?.s) || null;
  }
  // Run 2 (WS-I): CAC = (acquisition spend + commission earned in the
  // period by partners and credited team members) ÷ new paying clients,
  // shown only when at least one input is recorded.
  const commissions = owner ? await commissionsInPeriod(ctx, m.organizationId, p) : null;
  const acquisitionCost = acquisitionSpend === null && !commissions?.totalMinor ? null : (acquisitionSpend ?? 0) + (commissions?.totalMinor ?? 0);
  const cac = !owner ? figure(null, 'Owner only: customer acquisition cost is built from expenses.')
    : acquisitionCost === null ? figure(null, 'No acquisition spend (Billing → Expenses) or earned commission (Outreach → Referrals) is recorded for this period.')
      : newClients === 0 ? figure(null, 'No new paying client in this period, so there is nothing to divide the spend by.')
        : figure(Math.round(acquisitionCost / newClients));
  const speed = speedToLead(await leadTimings(ctx, m.organizationId, p));
  return {
    ...head(p),
    source: raw === null ? 'unavailable' : 'lie',
    calls,
    funnel: counts,
    rates: funnelRates(counts),
    breakdowns: {
      industry: byIndustry, territory: funnelBy(rows, (r) => r.territory), pitch: byPitch, person: funnelBy(rows, (r) => r.person), service: funnelBy(rows, (r) => r.service),
    },
    channels: sources.map((s) => ({ ...s, conversion: rate(s.converted, s.leads, 'leads received') })),
    revenue: { reportedMode: live ? 'live' : 'test', collected: cash, newPayingClients: newClients, acquisitionSpendMinor: owner ? acquisitionSpend : null, commissionsMinor: owner ? commissions?.totalMinor ?? null : null, cac },
    recommendations: recommendations({ counts, byIndustry, byPitch, acquisitionSpendRecorded: owner ? acquisitionSpend !== null : true }),
    caution: 'Small or mixed cohorts do not show which script, offer or person caused a result.',
    speedToLead: { ...speed, timezone: p.timezone },
  };
}

/** Speed to lead (MB-8.9): every lead created in the period with its first
 *  recorded contact attempt at or after creation, up to now. Leads: website
 *  inquiries, intake (quiz/booking) and manual leads (`ops.leads`, not
 *  duplicates, not practice), by first-touch channel else intake source;
 *  and LIE prospects (`ops.lie_opportunities`) as channel `lie_prospecting`.
 *  A contact attempt is a recorded attempt (`ops.lead_contact_attempts`), an
 *  email or WhatsApp delivery released to send to the lead's company
 *  (document, calendar link, questionnaire link, outreach), or a LIE call
 *  attempt on the lead's company or on the prospect itself. */
async function leadTimings(ctx: Ctx, orgId: string, p: Period) {
  // Run 2 (WS-I) adds the other speed-to-lead stages: in CRM (row created),
  // in-app notification sent (ops.lead_notifications), booking (first
  // appointment on the lead's engagement, or a saved LIE booking) and the
  // qualification outcome (WhatsApp qualification or the lead's own status).
  const rows = await many<{ channel: string | null; createdAt: Date; firstAttemptAt: Date | null; inCrmAt: Date | null; notifiedAt: Date | null; bookedAt: Date | null; quality: 'qualified' | 'disqualified' | 'unknown' | null }>(ctx.db,
    `with k as (
       select l.id, l.client_id, l.engagement_id, l.status, coalesce(a.channel, l.source) channel, l.received_at created_at, l.created_at in_crm_at
         from ops.leads l left join ops.attributions a on a.lead_id=l.id and a.first_touch
        where l.organization_id=$1 and l.status <> 'duplicate' and not l.is_demo and l.received_at >= $2 and l.received_at < $3)
     select k.channel, k.created_at "createdAt", k.in_crm_at "inCrmAt",
         (select min(n.created_at) from ops.lead_notifications n where n.organization_id=$1 and n.lead_id=k.id) "notifiedAt",
         (select min(ap.created_at) from ops.appointments ap where k.engagement_id is not null and ap.organization_id=$1 and ap.engagement_id=k.engagement_id
            and ap.status in ('reserved','confirmed','completed') and ap.created_at >= k.created_at) "bookedAt",
         case when k.status='converted' or exists (select 1 from ops.lead_qualifications q where q.organization_id=$1 and q.lead_id=k.id and q.state in ('booked','handed_off')) then 'qualified'
              when k.status='disqualified' or exists (select 1 from ops.lead_qualifications q where q.organization_id=$1 and q.lead_id=k.id and q.state='opted_out') then 'disqualified'
              else 'unknown' end quality,
         least(
         (select min(x.attempted_at) from ops.lead_contact_attempts x where x.organization_id=$1 and x.lead_id=k.id and x.attempted_at >= k.created_at),
         (select min(coalesce(d.sent_at, d.queued_at)) from ops.deliveries d
           where k.client_id is not null and d.organization_id=$1 and d.client_id=k.client_id and d.kind in ('document','calendar_link','questionnaire_link','outreach')
             and d.status in ('queued','sent','provider_confirmed')
             and coalesce(d.sent_at, d.queued_at) >= k.created_at),
         (select min(c.created_at) from ops.lie_call_attempts c join ops.lie_opportunities o on o.id=c.opportunity_id
           where k.client_id is not null and c.organization_id=$1 and o.client_id=k.client_id and c.created_at >= k.created_at)) "firstAttemptAt"
       from k
     union all
     select 'lie_prospecting', o.created_at, o.created_at, null,
            (select min(bk.created_at) from ops.lie_bookings bk where bk.organization_id=$1 and bk.opportunity_id=o.id and bk.save_status <> 'failed'),
            null,
            (select min(c.created_at) from ops.lie_call_attempts c where c.organization_id=$1 and c.opportunity_id=o.id and c.created_at >= o.created_at)
       from ops.lie_opportunities o where o.organization_id=$1 and o.created_at >= $2 and o.created_at < $3
     limit 50000`, [orgId, p.from, p.to]);
  const hours = ctx.cfg.scheduling;
  return rows.map((r) => ({ ...r, afterHours: r.channel === 'lie_prospecting' ? false : outsideHours(r.createdAt, hours) }));
}

// ── Client growth ───────────────────────────────────────────────────────
interface MetricRow { id: string; client_id: string; dimension: GrowthDimension; label: string; unit: string; baseline_value: string; baseline_on: string; target_value: string; target_on: string | null; source: string;
  current_value: string | null; current_on: string | null; evidence: string | null; readings: number }

async function growthData(ctx: Ctx, orgId: string, clientId?: string) {
  const [clients, scopes, metrics] = await Promise.all([
    many<{ id: string; name: string; status: string }>(ctx.db, `select id, name, status from ops.clients c where organization_id=$1 and not is_demo and archived_at is null
        ${clientId ? 'and id=$2' : `and (status='active' or exists (select 1 from ops.billing_schedules s where s.client_id=c.id and s.status <> 'cancelled')
                                        or exists (select 1 from ops.growth_metrics g where g.client_id=c.id and g.archived_at is null))`} order by name limit 500`,
      clientId ? [orgId, clientId] : [orgId]),
    many<{ client_id: string; dimension: GrowthDimension; applicable: boolean; reason: string | null }>(ctx.db, `select client_id, dimension, applicable, reason from ops.growth_scopes where organization_id=$1 ${clientId ? 'and client_id=$2' : ''}`, clientId ? [orgId, clientId] : [orgId]),
    many<MetricRow>(ctx.db,
      `select g.id, g.client_id, g.dimension, g.label, g.unit, g.baseline_value, to_char(g.baseline_on,'YYYY-MM-DD') baseline_on, g.target_value, to_char(g.target_on,'YYYY-MM-DD') target_on, g.source,
              r.value current_value, to_char(r.measured_on,'YYYY-MM-DD') current_on, r.evidence, (select count(*)::int from ops.growth_readings x where x.metric_id=g.id) readings
         from ops.growth_metrics g left join lateral (select value, measured_on, evidence from ops.growth_readings r where r.metric_id=g.id order by measured_on desc limit 1) r on true
        where g.organization_id=$1 and g.archived_at is null ${clientId ? 'and g.client_id=$2' : ''} order by g.created_at`, clientId ? [orgId, clientId] : [orgId]),
  ]);
  return clients.map((c) => {
    const ms = metrics.filter((x) => x.client_id === c.id).map((x) => ({
      ...x, baseline_value: num(x.baseline_value), target_value: num(x.target_value), current_value: x.current_value === null ? null : num(x.current_value),
      progress: metricProgress(num(x.baseline_value), num(x.target_value), x.current_value === null ? null : num(x.current_value)),
    }));
    const score = growthScore(GROWTH_DIMENSIONS.map((d) => ({
      dimension: d, applicable: scopes.find((s) => s.client_id === c.id && s.dimension === d)?.applicable ?? true, metrics: ms.filter((x) => x.dimension === d),
    })));
    return { client: c, ...score, scope: scopes.filter((s) => s.client_id === c.id), metrics: ms };
  });
}

export async function growthPortfolio(ctx: Ctx) {
  const m = requireRole(ctx, 'owner', 'manager');
  const rows = await growthData(ctx, m.organizationId);
  return {
    metricsVersion: ANALYTICS_VERSION, weights: GROWTH_WEIGHTS,
    clients: rows.map((r) => ({ id: r.client.id, name: r.client.name, score: r.score, confidence: r.confidence, confidence_label: r.confidence_label, bottleneck: r.bottleneck, missing: r.missing, excluded: r.excluded, reason: r.reason })),
  };
}

export async function growthClient(ctx: Ctx, clientId: string) {
  const m = requireRole(ctx, 'owner', 'manager');
  const [r] = await growthData(ctx, m.organizationId, clientId);
  if (!r) throw notFound('client');
  return { metricsVersion: ANALYTICS_VERSION, weights: GROWTH_WEIGHTS, ...r };
}

async function assertActiveClient(ctx: Ctx, orgId: string, clientId: string) {
  if (!(await one(ctx.db, `select 1 from ops.clients where id=$1 and organization_id=$2 and not is_demo`, [clientId, orgId]))) throw notFound('client');
}

export async function setGrowthScope(ctx: Ctx, clientId: string, i: { dimension: GrowthDimension; applicable: boolean; reason?: string | null }) {
  const m = await requireRoleAudited(ctx, 'growth.scope', 'owner', 'manager');
  await assertActiveClient(ctx, m.organizationId, clientId);
  if (!i.applicable && !i.reason?.trim()) throw invalid('Say why this dimension does not apply (for example, not in the purchased scope).');
  await tx(ctx.db, async (c) => {
    await c.query(`insert into ops.growth_scopes (organization_id, client_id, dimension, applicable, reason, updated_by) values ($1,$2,$3,$4,$5,$6)
                   on conflict (organization_id, client_id, dimension) do update set applicable=excluded.applicable, reason=excluded.reason, updated_by=excluded.updated_by, updated_at=now()`,
      [m.organizationId, clientId, i.dimension, i.applicable, i.reason?.trim() || null, m.id]);
    await audit(c, ctx, { action: 'growth.scope', subjectType: 'client', subjectId: clientId, outcome: 'succeeded', metadata: { dimension: i.dimension, applicable: i.applicable } });
  });
  return growthClient(ctx, clientId);
}

export async function createGrowthMetric(ctx: Ctx, clientId: string, i: { dimension: GrowthDimension; label: string; unit: string; baselineValue: number; baselineOn: string; targetValue: number; targetOn?: string | null; source: string }) {
  const m = await requireRoleAudited(ctx, 'growth.metric_create', 'owner', 'manager');
  await assertActiveClient(ctx, m.organizationId, clientId);
  if (i.targetValue === i.baselineValue) throw invalid('The target must differ from the baseline.');
  return tx(ctx.db, async (c) => {
    const row = (await one<{ id: string }>(c,
      `insert into ops.growth_metrics (organization_id, client_id, dimension, label, unit, baseline_value, baseline_on, target_value, target_on, source, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
      [m.organizationId, clientId, i.dimension, i.label.trim(), i.unit.trim(), i.baselineValue, i.baselineOn, i.targetValue, i.targetOn ?? null, i.source.trim(), m.id]))!;
    await audit(c, ctx, { action: 'growth.metric_create', subjectType: 'growth_metric', subjectId: row.id, outcome: 'succeeded', scope: { client_id: clientId }, metadata: { dimension: i.dimension } });
    return { id: row.id };
  });
}

export async function addGrowthReading(ctx: Ctx, metricId: string, i: { value: number; measuredOn: string; evidence: string }) {
  const m = await requireRoleAudited(ctx, 'growth.reading', 'owner', 'manager');
  return tx(ctx.db, async (c) => {
    const g = await one<{ client_id: string; archived_at: Date | null }>(c, `select client_id, archived_at from ops.growth_metrics where id=$1 and organization_id=$2`, [metricId, m.organizationId]);
    if (!g) throw notFound('metric');
    if (g.archived_at) throw conflict('archived', 'This metric is archived.');
    if (await one(c, `select 1 from ops.growth_readings where metric_id=$1 and measured_on=$2`, [metricId, i.measuredOn])) throw conflict('duplicate_reading', 'There is already a reading for that date. Readings are never overwritten.');
    const row = (await one<{ id: string }>(c, `insert into ops.growth_readings (organization_id, metric_id, value, measured_on, evidence, recorded_by) values ($1,$2,$3,$4,$5,$6) returning id`,
      [m.organizationId, metricId, i.value, i.measuredOn, i.evidence.trim(), m.id]))!;
    await audit(c, ctx, { action: 'growth.reading', subjectType: 'growth_metric', subjectId: metricId, outcome: 'succeeded', scope: { client_id: g.client_id }, metadata: { measured_on: i.measuredOn } });
    return { id: row.id };
  });
}

export async function archiveGrowthMetric(ctx: Ctx, metricId: string) {
  const m = await requireRoleAudited(ctx, 'growth.metric_archive', 'owner', 'manager');
  const r = await ctx.db.query(`update ops.growth_metrics set archived_at=now() where id=$1 and organization_id=$2 and archived_at is null returning client_id`, [metricId, m.organizationId]);
  if (!r.rowCount) throw notFound('metric');
  await audit(ctx.db, ctx, { action: 'growth.metric_archive', subjectType: 'growth_metric', subjectId: metricId, outcome: 'succeeded', scope: { client_id: r.rows[0].client_id } });
  return { id: metricId, archived: true };
}

// ── AI workforce ────────────────────────────────────────────────────────
interface RunRow { id: string; agent_id: string; agent_name: string; agent_status: string; task_id: string | null; status: string; cost_minor: string; created_at: Date;
  accepted: boolean; corrected: boolean; first_on_task: boolean; verified_at: Date | null }

export async function workforce(ctx: Ctx, pq: PeriodQuery & { includeDemo?: boolean }) {
  const m = requireRole(ctx, 'owner', 'manager');
  const p = resolvePeriod(ctx, pq, 30);
  const runs = await many<RunRow>(ctx.db,
    `with r as (
       select r.*, a.name agent_name, a.status agent_status, av.id av_id, av.status av_status, av.artifact_id, av.version av_version
         from ops.agent_runs r join ops.agent_identities a on a.id=r.agent_id
         left join ops.projects p on p.id=r.project_id left join ops.clients c on c.id=p.client_id
         left join ops.artifact_versions av on av.id = (case when r.output_ref->>'artifact_version_id' ~ '^[0-9a-f-]{36}$' then (r.output_ref->>'artifact_version_id')::uuid end)
        where r.organization_id=$1 and r.created_at >= $2 and r.created_at < $3 and ($4 or not coalesce(c.is_demo, false)))
     select r.id, r.agent_id, r.agent_name, r.agent_status, r.task_id, r.status, r.cost_minor, r.created_at,
            (r.av_status in ('approved','released') or rv.accepted is true) as accepted,
            (r.av_status = 'rejected' or rv.accepted is false
              or exists (select 1 from ops.artifact_versions x where x.artifact_id=r.artifact_id and x.version > r.av_version and x.created_by_kind='user')) as corrected,
            not exists (select 1 from ops.agent_runs e where e.task_id=r.task_id and e.organization_id=r.organization_id and e.status in ('proposed','completed') and e.created_at < r.created_at) as first_on_task,
            least(rv.at, (select min(ap.decided_at) from ops.approvals ap where ap.subject_type='artifact_version' and ap.subject_id=r.av_id and ap.status='approved')) as verified_at
       from r left join lateral (
         select left(m2.body, 8) = 'Accepted' as accepted, m2.created_at at
           from ops.ai_messages m1 join ops.ai_messages m2 on m2.reviews_message_id=m1.id and m2.kind='review'
          where m1.agent_run_id=r.id and m1.kind='agent_output' limit 1) rv on true
      order by r.created_at`, [m.organizationId, p.from, p.to, pq.includeDemo ?? false]);
  const agents = await many<{ id: string; name: string; status: string; capabilities: number; last_eval_status: string | null; last_eval_score: string | null }>(ctx.db,
    `select a.id, a.name, a.status, (select count(*)::int from ops.agent_capabilities c where c.agent_id=a.id and c.status='active') capabilities,
            (select e.status from ops.evaluations e where e.agent_id=a.id order by e.created_at desc limit 1) last_eval_status,
            (select e.score from ops.evaluations e where e.agent_id=a.id order by e.created_at desc limit 1) last_eval_score
       from ops.agent_identities a where a.organization_id=$1 and a.status <> 'revoked' order by a.name`, [m.organizationId]);
  const summarize = (rs: RunRow[]) => {
    const drafts = rs.filter((r) => r.status === 'proposed' || r.status === 'completed');
    const accepted = drafts.filter((r) => r.accepted && !r.corrected);
    const corrected = drafts.filter((r) => r.corrected);
    const reviewed = drafts.filter((r) => r.accepted || r.corrected);
    const firstReviewed = reviewed.filter((r) => r.first_on_task);
    const failed = rs.filter((r) => r.status === 'failed').length;
    const cost = rs.reduce((s, r) => s + num(r.cost_minor), 0);
    const hours = accepted.filter((r) => r.verified_at).map((r) => (new Date(r.verified_at!).getTime() - new Date(r.created_at).getTime()) / 3_600_000).sort((a, b) => a - b);
    return {
      runs: rs.length, drafts: drafts.length, refused: rs.filter((r) => r.status === 'refused').length, failed,
      verified: accepted.length, corrected: corrected.length, awaiting_review: drafts.length - reviewed.length,
      first_pass: rate(firstReviewed.filter((r) => r.accepted && !r.corrected).length, firstReviewed.length, 'first drafts reviewed'),
      correction_rate: rate(corrected.length, reviewed.length, 'drafts reviewed'),
      reliability: rate(rs.length - failed, rs.length, 'runs'),
      cost_minor: cost,
      cost_per_verified: accepted.length ? figure(Math.round(cost / accepted.length)) : figure(null, 'No verified task in this period.'),
      median_hours_to_verify: hours.length ? figure(Math.round(hours[Math.floor((hours.length - 1) / 2)] * 10) / 10) : figure(null, 'No review timestamps in this period.'),
    };
  };
  const perAgent = agents.map((a) => {
    const s = summarize(runs.filter((r) => r.agent_id === a.id));
    const weak: string[] = [];
    if (a.last_eval_status === 'failed') weak.push('Latest evaluation failed.');
    if (s.first_pass.denominator >= 5 && (s.first_pass.rate ?? 100) < 60) weak.push(`First-pass acceptance ${s.first_pass.rate}% of ${s.first_pass.denominator} reviewed drafts.`);
    if (s.reliability.denominator >= 5 && (s.reliability.rate ?? 100) < 90) weak.push(`Reliability ${s.reliability.rate}% of ${s.reliability.denominator} runs.`);
    return { ...a, last_eval_score: a.last_eval_score === null ? null : num(a.last_eval_score), ...s, weaknesses: weak };
  });
  return {
    ...head(p), totals: summarize(runs), agents: perAgent,
    allocation: figure(null, 'Runs are not tagged as build, test or monitor work yet.'),
    costNote: 'Costs are what each run recorded. Fixture runs record a fixed fixture cost; real model cost starts when a model account exists (OT-AGENT-01).',
    academy: '/app/team/academy',
    loop: ['Detect a weakness', 'Investigate the runs', 'Train in the Academy', 'Controlled evaluation', 'Owner approves the SOP', 'Measure again'],
  };
}

// ── Profitability (owner only) ──────────────────────────────────────────
export async function profitability(ctx: Ctx, pq: PeriodQuery) {
  const m = await requireRoleAudited(ctx, 'analytics.profitability', 'owner');
  const p = resolvePeriod(ctx, pq, 30);
  const live = reportLivemode(ctx);
  const [cash, recognized, expenses, fees, agentCost, sold, channels] = await Promise.all([
    cashCollected(ctx.db, m.organizationId, p.from, p.to, live),
    recognizedByClient(ctx.db, m.organizationId, p.from, p.to, live),
    expensesIn(ctx.db, m.organizationId, p.fromDate, p.toExclusiveDate),
    one<{ s: string | null }>(ctx.db, `select sum(-abs(amount_minor))::bigint s from ops.ledger_entries where organization_id=$1 and kind='provider_fee' and currency='usd' and livemode=$2 and not is_demo and occurred_at >= $3 and occurred_at < $4`, [m.organizationId, live, p.from, p.to]),
    one<{ s: string | null; n: number }>(ctx.db, `select sum(amount_minor)::bigint s, count(*)::int n from ops.ledger_entries where organization_id=$1 and kind='agent_cost' and not is_demo and occurred_at >= $2 and occurred_at < $3`, [m.organizationId, p.from, p.to]),
    soldByService(ctx.db, m.organizationId),
    many<{ client_id: string; channel: string }>(ctx.db,
      `select c.id client_id, coalesce((select coalesce(a.channel, l.source) from ops.leads l left join ops.attributions a on a.lead_id=l.id and a.first_touch where l.client_id=c.id order by l.received_at limit 1),
                                      case when exists (select 1 from ops.lie_businesses b where b.client_id=c.id) then 'prospecting' end, 'unknown') channel
         from ops.clients c where c.organization_id=$1 and not c.is_demo`, [m.organizationId]),
  ]);
  const operating = expenses.filter((x) => !x.client_ad_funds);
  const adFunds = expenses.filter((x) => x.client_ad_funds);
  const sum = (xs: typeof expenses) => xs.reduce((s, x) => s + num(x.amount_minor), 0);
  const revenueByClient = recognized.map((r) => ({ client_id: r.client_id, client_name: r.client_name, revenue: num(r.billed_minor) + num(r.reversals_minor) }));
  const recognizedTotal = revenueByClient.reduce((s, r) => s + r.revenue, 0);
  const feeTotal = -num(fees?.s);
  const opex = sum(operating) + feeTotal;
  const overhead = sum(operating.filter((x) => x.allocation === 'overhead'));
  // Client margins: direct = expenses allocated to that client.
  const clientIds = new Set([...revenueByClient.map((r) => r.client_id), ...operating.filter((x) => x.client_id).map((x) => x.client_id!)]);
  const nameOf = (id: string) => revenueByClient.find((r) => r.client_id === id)?.client_name ?? operating.find((x) => x.client_id === id)?.client_name ?? 'Client';
  const byClient = allocateOverhead([...clientIds].map((id) => ({
    key: nameOf(id), revenue: revenueByClient.find((r) => r.client_id === id)?.revenue ?? 0, direct: sum(operating.filter((x) => x.allocation === 'client' && x.client_id === id)),
  })), overhead);
  // Service margins: recognized revenue split by the contracted mix of
  // catalog services (accepted options); the rest is "Not attributed".
  const mix = sold.map((s) => num(s.total));
  const attributable = mix.reduce((a, b) => a + b, 0) > 0;
  const svcRevenue = attributable ? splitByWeights(recognizedTotal, mix) : [];
  const serviceCodes = new Set([...sold.map((s) => s.code), ...operating.filter((x) => x.service_code).map((x) => x.service_code!)]);
  const byService = allocateOverhead([...serviceCodes].map((code) => {
    const i = sold.findIndex((s) => s.code === code);
    return { key: code, revenue: i >= 0 ? svcRevenue[i] ?? 0 : 0, direct: sum(operating.filter((x) => x.allocation === 'service' && x.service_code === code)) };
  }).concat(attributable ? [] : [{ key: 'Not attributed', revenue: recognizedTotal, direct: 0 }]), overhead);
  // Channel margins: revenue by the client's first-touch channel; direct =
  // acquisition expenses tagged with that channel.
  const chOf = (id: string) => channels.find((c) => c.client_id === id)?.channel ?? 'unknown';
  const chKeys = new Set([...revenueByClient.map((r) => chOf(r.client_id)), ...operating.filter((x) => x.allocation === 'acquisition').map((x) => x.channel ?? 'untagged')]);
  const byChannel = [...chKeys].map((k) => {
    const revenue = revenueByClient.filter((r) => chOf(r.client_id) === k).reduce((s, r) => s + r.revenue, 0);
    const direct = sum(operating.filter((x) => x.allocation === 'acquisition' && (x.channel ?? 'untagged') === k));
    return { key: k, revenue, direct, contribution: revenue - direct, contribution_margin: revenue > 0 ? Math.round(((revenue - direct) / revenue) * 1000) / 10 : null };
  }).sort((a, b) => b.revenue - a.revenue);
  const departments = (['acquisition', 'client', 'service', 'overhead'] as const).map((k) => ({ key: k, total_minor: sum(operating.filter((x) => x.allocation === k)) }));
  return {
    ...head(p),
    reportedMode: live ? 'live' : 'test',
    recognizedRevenue: { total_minor: recognizedTotal, basis: 'Installments due in the period (not void, schedule not cancelled), less refunds and lost disputes recorded in the period.' },
    collectedCash: cash,
    timingDifference_minor: recognizedTotal - cash.net_minor,
    expenses: {
      total_minor: opex, recorded_minor: sum(operating), provider_fees_minor: feeTotal,
      byCategory: ['software', 'ai', 'infrastructure', 'team', 'contractor', 'advertising'].map((c) => ({ key: c, total_minor: sum(operating.filter((x) => x.category === c)) })),
      agentRunsLedger: { minor: num(agentCost?.s), runs: agentCost?.n ?? 0, note: 'Shown for reference and not added: record the model provider’s invoice as an AI expense.' },
    },
    operatingProfitBeforeTax: { value: recognizedTotal - opex, cash_basis: cash.net_minor - opex },
    clientAdFunds: { total_minor: sum(adFunds), byClient: [...new Set(adFunds.map((x) => x.client_name ?? 'Client'))].map((k) => ({ key: k, total_minor: sum(adFunds.filter((x) => (x.client_name ?? 'Client') === k)) })),
      note: 'Money held to spend on a client’s own ads. It is not our revenue and not our expense, so it is left out of profit.' },
    overhead: { total_minor: overhead, method: 'Overhead (expenses allocated to "overhead") is shared out by each row’s share of recognized revenue in the period. Rows with no revenue get none.' },
    margins: { byClient, byService, byChannel, byDepartment: departments, serviceNote: attributable ? 'Service revenue is recognized revenue split by the contracted mix of catalog services on accepted proposals.' : 'No accepted proposal was built from the catalog yet, so revenue cannot be attributed to services.' },
    warnings: [
      ...(opex === 0 ? ['No expenses are recorded for this period, so profit equals revenue. Record expenses in Billing → Expenses.'] : []),
      'Billing-basis figures for management use, not tax accounting. Revenue recognition and tax treatment need the accountant (OT-FIN-01).',
    ],
  };
}
