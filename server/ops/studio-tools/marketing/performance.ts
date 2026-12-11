import type { Ctx } from '../../context';
import type { Db, Queryable } from '../../db';
import type { OpsConfig } from '../../config';
import { many, one, tx } from '../../db';
import { audit } from '../../audit';
import { internal } from '../../authz';
import { conflict, denied, notFound } from '../../errors';
import { resolvePeriod, periodView, addDays, localDay, type Period } from '../../analytics-period';
import { OT_ADS, isLead, projectAccess, requireLead } from './common';
import { buckets, cpl, findings, proposedTest, weekStart, type Finding } from './calc';

// Performance 7/30/90 (master brief §7, §4 MB-4.4) from recorded data
// only:
//   spend     expenses the owner recorded for this client (Billing →
//             Expenses, category advertising, allocation client), owner only;
//   leads     the client's inquiries recorded as verified numbers
//             (client record → Portal → Verified numbers), counted by the
//             week they start in;
//   revenue   the client's revenue recorded the same way (owner/manager).
// Platform metrics (impressions, clicks, platform conversions) and revenue
// attributed to a campaign need a connected ad account and tracking: they
// are "Not available — connect ad account" with the owner step.

export const PLATFORM_METRICS = [
  ['impressions', 'Impressions'], ['clicks', 'Clicks'], ['ctr', 'Click-through rate'], ['cpc', 'Cost per click'], ['platform_conversions', 'Platform conversions'], ['attributed_revenue', 'Attributed revenue'],
] as const;

async function spendBetween(q: Queryable, orgId: string, clientId: string, fromDate: string, toExclusive: string) {
  const r = await one<{ s: string | null; n: number }>(q, `select sum(amount_minor)::bigint s, count(*)::int n from ops.expenses where organization_id=$1 and client_id=$2 and allocation='client' and category='advertising'
       and voided_at is null and incurred_on >= $3::date and incurred_on < $4::date`, [orgId, clientId, fromDate, toExclusive]);
  return r?.n ? Number(r.s) : 0;
}
async function metricBetween(q: Queryable, orgId: string, clientId: string, metric: 'inquiries' | 'revenue_minor', fromDate: string, toExclusive: string) {
  const r = await one<{ s: string | null; n: number; sources: string[] | null }>(q, `select sum(value)::bigint s, count(*)::int n, array_agg(distinct source) sources from ops.portal_metrics
      where organization_id=$1 and client_id=$2 and metric=$3 and period_start >= $4::date and period_start < $5::date`, [orgId, clientId, metric, fromDate, toExclusive]);
  return r?.n ? { value: Number(r.s), sources: r.sources ?? [] } : null;
}

const figure = (value: number | null, reason: string | null = null) => ({ value, reason: value == null ? reason : null });

export async function projectPerformance(ctx: Ctx, projectId: string, days: '7' | '30' | '90') {
  const { m, project } = await projectAccess(ctx, ctx.db, projectId);
  const p = resolvePeriod(ctx, { days });
  const owner = m.role === 'owner';
  const lead = isLead(m);
  const prev = { fromDate: addDays(p.fromDate, -p.days), toExclusiveDate: p.fromDate };
  const [strategy, spend, prevSpend, leads, prevLeads, revenue] = await Promise.all([
    one<{ target_cpl_minor: string | null }>(ctx.db, `select target_cpl_minor from ops.marketing_strategies where organization_id=$1 and project_id=$2 and status='approved'`, [m.organizationId, projectId]),
    owner ? spendBetween(ctx.db, m.organizationId, project.client_id, p.fromDate, p.toExclusiveDate) : Promise.resolve(null),
    owner ? spendBetween(ctx.db, m.organizationId, project.client_id, prev.fromDate, prev.toExclusiveDate) : Promise.resolve(null),
    lead ? metricBetween(ctx.db, m.organizationId, project.client_id, 'inquiries', p.fromDate, p.toExclusiveDate) : Promise.resolve(null),
    lead ? metricBetween(ctx.db, m.organizationId, project.client_id, 'inquiries', prev.fromDate, prev.toExclusiveDate) : Promise.resolve(null),
    lead ? metricBetween(ctx.db, m.organizationId, project.client_id, 'revenue_minor', p.fromDate, p.toExclusiveDate) : Promise.resolve(null),
  ]);
  const target = strategy?.target_cpl_minor == null ? null : Number(strategy.target_cpl_minor);
  const roleNote = lead ? null : 'Owner and managers only: performance is built from the client’s recorded numbers.';
  const spendNote = owner ? 'No advertising spend is recorded for this client in this period (Billing → Expenses, category Advertising, allocated to the client).' : 'Owner only: spend comes from expenses.';
  const spendV = owner && spend ? spend : null;
  const leadsV = leads?.value ?? null;
  const trend = (owner || lead) ? await Promise.all(buckets(p.fromDate, p.toDate).map(async (b) => {
    const to = addDays(b.to, 1);
    const [s, l] = await Promise.all([owner ? spendBetween(ctx.db, m.organizationId, project.client_id, b.from, to) : Promise.resolve(null), metricBetween(ctx.db, m.organizationId, project.client_id, 'inquiries', b.from, to)]);
    return { from: b.from, to: b.to, spendMinor: owner ? s : null, leads: l?.value ?? null, cplMinor: owner ? cpl(s || null, l?.value ?? null) : null };
  })) : [];
  const rules = owner ? findings({ spendMinor: spendV, leads: leadsV, targetCplMinor: target }, p.label) : [];
  return {
    project: { id: project.id, name: project.name, clientId: project.client_id, clientName: project.client_name },
    period: periodView(p),
    role: m.role,
    figures: {
      spend: figure(spendV, spendNote),
      leads: figure(leadsV, roleNote ?? 'No inquiries are recorded for this period (client record → Portal → Verified numbers).'),
      cpl: figure(owner ? cpl(spendV, leadsV) : null, owner ? (spendV == null ? 'Needs recorded spend.' : leadsV == null ? 'Needs recorded inquiries.' : leadsV === 0 ? 'No inquiries recorded, so there is no cost per lead.' : null) : 'Owner only: built from spend.'),
      targetCpl: figure(target, 'The approved strategy has no target cost per lead.'),
      clientRevenue: figure(revenue?.value ?? null, roleNote ?? 'No client revenue is recorded for this period.'),
      attributedRevenue: figure(null, `Not available — connect ad account and conversion tracking (${OT_ADS}). Client revenue above is not attributed to campaigns.`),
    },
    previous: { spendMinor: owner ? (prevSpend || null) : null, leads: lead ? prevLeads?.value ?? null : null },
    sources: { spend: owner ? 'Billing → Expenses (advertising, allocated to this client)' : null, leads: leads?.sources ?? [], revenue: revenue?.sources ?? [] },
    trend,
    platform: PLATFORM_METRICS.map(([key, label]) => ({ key, label, value: null, reason: `Not available — connect ad account (${OT_ADS})` })),
    setup: [
      'Decide which ad accounts to connect (Meta Ads, Google Ads) and an analytics source (OT-ADS-01 in ops/owner-tasks).',
      'Add each read-only credential through the environment’s secret settings, never in chat.',
      'Until then, record advertising spend in Billing → Expenses and the client’s weekly inquiries and revenue in the client portal’s Verified numbers.',
    ],
    recommendations: rules.map((f) => ({ rule: f.rule, title: f.title, text: f.recommendation, evidence: f.detail })),
    recommendationsNote: owner ? (rules.length ? null : 'No recommendation: the recorded numbers trigger none of the rules (cost per lead over target, spend without inquiries, spend without recorded inquiries, no target).') : 'Recommendations use spend, which only the owner sees.',
  };
}

// ── Underperformance monitor (deterministic; never executes anything) ───

export interface MonitorResult { projects: number; created: number; tests: number; skipped: number; period: { fromDate: string; toDate: string } }

/** Runs the rules over the last 30 days for every project of the
 *  organization that has marketing work (an approved strategy or a
 *  campaign). Creates one open attention item per rule and project (idempotent
 *  per ISO week) and a draft test for actionable findings. Safe to call from
 *  a worker or a route; it reads recorded data and writes only drafts. */
export async function runMarketingMonitor(q: Queryable, orgId: string, period: Period): Promise<MonitorResult> {
  const projects = await many<{ project_id: string; client_id: string; target: string | null; hypotheses: Array<{ hypothesis: string; metric: string | null }> | null; offers: string[] | null; campaign_id: string | null }>(q,
    `select p.id project_id, p.client_id, s.target_cpl_minor target, s.hypotheses, s.offers,
            (select x.id from ops.marketing_campaigns x where x.organization_id=p.organization_id and x.project_id=p.id and x.status <> 'archived' and x.platform <> 'organic' order by x.created_at limit 1) campaign_id
       from ops.projects p left join ops.marketing_strategies s on s.organization_id=p.organization_id and s.project_id=p.id and s.status='approved'
      where p.organization_id=$1 and (s.id is not null or exists (select 1 from ops.marketing_campaigns x where x.organization_id=p.organization_id and x.project_id=p.id and x.status <> 'archived'))`, [orgId]);
  const week = weekStart(period.toDate);
  let created = 0, tests = 0, skipped = 0;
  for (const pr of projects) {
    const spend = await spendBetween(q, orgId, pr.client_id, period.fromDate, period.toExclusiveDate);
    const leads = await metricBetween(q, orgId, pr.client_id, 'inquiries', period.fromDate, period.toExclusiveDate);
    const fs: Finding[] = findings({ spendMinor: spend || null, leads: leads?.value ?? null, targetCplMinor: pr.target == null ? null : Number(pr.target) }, 'Last 30 days');
    for (const f of fs) {
      const open = await one(q, `select 1 from ops.marketing_attention where organization_id=$1 and project_id=$2 and rule=$3 and status='open'`, [orgId, pr.project_id, f.rule]);
      if (open) { skipped++; continue; }
      const a = await one<{ id: string }>(q, `insert into ops.marketing_attention (organization_id, client_id, project_id, campaign_id, rule, title, detail, evidence, dedupe_key)
          values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (organization_id, dedupe_key) do nothing returning id`,
        [orgId, pr.client_id, pr.project_id, pr.campaign_id, f.rule, f.title, `${f.detail} ${f.recommendation}`, JSON.stringify({ ...f.evidence, period_from: period.fromDate, period_to: period.toDate }), `${f.rule}:${pr.project_id}:${week}`]);
      if (!a) { skipped++; continue; }
      created++;
      const t = proposedTest(f, { hypotheses: pr.hypotheses ?? [], offers: pr.offers ?? [] });
      if (t) {
        await q.query(`insert into ops.marketing_tests (organization_id, client_id, project_id, campaign_id, attention_id, hypothesis, change, success_metric, proposed_by) values ($1,$2,$3,$4,$5,$6,$7,$8,'monitor') on conflict do nothing`,
          [orgId, pr.client_id, pr.project_id, pr.campaign_id, a.id, t.hypothesis, t.change, t.successMetric]);
        tests++;
      }
    }
  }
  return { projects: projects.length, created, tests, skipped, period: { fromDate: period.fromDate, toDate: period.toDate } };
}

export async function runMonitorNow(ctx: Ctx) {
  const m = internal(ctx);
  if (!isLead(m)) {
    await audit(ctx.db, ctx, { action: 'marketing.monitor_run', outcome: 'denied', metadata: { reason: 'role', role: m.role } });
    throw denied('Only the owner or a manager can run the monitor.');
  }
  const period = resolvePeriod(ctx, { days: '30' });
  const r = await tx(ctx.db, async (c) => {
    // One monitor run at a time per organization.
    await c.query(`select pg_advisory_xact_lock(hashtext('marketing-monitor:' || $1))`, [m.organizationId]);
    return runMarketingMonitor(c, m.organizationId, period);
  });
  await audit(ctx.db, ctx, { action: 'marketing.monitor_run', outcome: 'succeeded', metadata: { ...r } });
  return { ...r, ranAt: ctx.now().toISOString(), today: localDay(ctx.now(), ctx.cfg.scheduling.timezone) };
}

export async function attentionOf(q: Queryable, orgId: string, projectIds: string[] | null, owner: boolean) {
  const rows = await many<{ id: string; project_id: string; client_id: string; client_name: string; campaign_id: string | null; rule: string; title: string; detail: string; evidence: Record<string, unknown>; created_at: Date }>(q,
    `select a.id, a.project_id, a.client_id, c.name client_name, a.campaign_id, a.rule, a.title, a.detail, a.evidence, a.created_at from ops.marketing_attention a join ops.clients c on c.id=a.client_id
      where a.organization_id=$1 and a.status='open' and ($2::uuid[] is null or a.project_id = any($2)) order by a.created_at desc limit 100`, [orgId, projectIds]);
  return rows.map((a) => ({ id: a.id, projectId: a.project_id, clientName: a.client_name, campaignId: a.campaign_id, rule: a.rule, title: a.title,
    // Money is the owner's to see (it comes from expenses).
    detail: owner ? a.detail : 'Details use spend, which only the owner sees.', evidence: owner ? a.evidence : null, createdAt: a.created_at }));
}

export async function testsOf(q: Queryable, orgId: string, projectId: string) {
  return many(q, `select id, campaign_id "campaignId", attention_id "attentionId", hypothesis, change, success_metric "successMetric", status, proposed_by "proposedBy", created_at "createdAt", decided_at "decidedAt"
      from ops.marketing_tests where organization_id=$1 and project_id=$2 and status <> 'discarded' order by created_at desc limit 50`, [orgId, projectId]);
}

export async function dismissAttention(ctx: Ctx, id: string) {
  return tx(ctx.db, async (c) => {
    const head = await one<{ project_id: string }>(c, `select project_id from ops.marketing_attention where id=$1`, [id]);
    if (!head) throw notFound('attention item');
    const { m, project } = await projectAccess(ctx, c, head.project_id);
    await requireLead(ctx, m, 'marketing.attention_dismiss', head.project_id);
    const r = await one<{ id: string }>(c, `update ops.marketing_attention set status='dismissed', closed_by=$3, closed_at=now() where id=$1 and organization_id=$2 and status='open' returning id`, [id, m.organizationId, m.id]);
    if (!r) throw conflict('closed', 'This item is already closed.');
    await audit(c, ctx, { action: 'marketing.attention_dismiss', subjectType: 'marketing_attention', subjectId: id, outcome: 'succeeded', scope: { client_id: project.client_id, project_id: head.project_id } });
    return { id, status: 'dismissed' };
  });
}

/** Accepting a test records the decision only; running it is new work
 *  (a creative version and, for paid platforms, its own launch approval). */
export async function decideTest(ctx: Ctx, id: string, accept: boolean) {
  return tx(ctx.db, async (c) => {
    const head = await one<{ project_id: string }>(c, `select project_id from ops.marketing_tests where id=$1`, [id]);
    if (!head) throw notFound('test');
    const { m, project } = await projectAccess(ctx, c, head.project_id);
    await requireLead(ctx, m, 'marketing.test_decide', head.project_id);
    const r = await one<{ id: string }>(c, `update ops.marketing_tests set status=$3, decided_by=$4, decided_at=now() where id=$1 and organization_id=$2 and status='draft' returning id`, [id, m.organizationId, accept ? 'accepted' : 'discarded', m.id]);
    if (!r) throw conflict('decided', 'This test was already decided.');
    await audit(c, ctx, { action: accept ? 'marketing.test_accept' : 'marketing.test_discard', subjectType: 'marketing_test', subjectId: id, outcome: 'succeeded', scope: { client_id: project.client_id, project_id: head.project_id } });
    return { id, status: accept ? 'accepted' : 'discarded', executed: false };
  });
}

/** Scheduled run from the worker's periodic tick: every organization, the
 *  last 30 days, one run at a time per organization (same lock as the
 *  button). Idempotent per ISO week, so repeated ticks create nothing new. */
export async function runScheduledMarketingMonitor(db: Db, cfg: OpsConfig, now: Date) {
  const period = resolvePeriod({ cfg, now: () => now }, { days: '30' });
  const orgs = await many<{ id: string }>(db, `select id from ops.organizations`);
  let created = 0;
  for (const o of orgs) {
    const r = await tx(db, async (c) => {
      await c.query(`select pg_advisory_xact_lock(hashtext('marketing-monitor:' || $1))`, [o.id]);
      return runMarketingMonitor(c, o.id, period);
    });
    created += r.created;
  }
  return { organizations: orgs.length, created };
}
