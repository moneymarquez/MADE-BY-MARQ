import type { Ctx } from '../../context';
import { many, one, tx } from '../../db';
import { audit } from '../../audit';
import { clientScope, internal } from '../../authz';
import { conflict } from '../../errors';
import { iso, leadOnly, projectOf, seoProject } from './access';
import { sites } from './audits';
import { obsOut, observations } from './keywords';
import { monitorsOf } from './monitors';
import { chooseAuditor, providerStatus } from './providers';
import { isFixtureHost } from './rules';

// Read models: the client Overview, Performance, the attention rows and
// the global SEO dashboard. Every figure is counted from recorded rows.

const attentionSql = (where: string) => `select a.id, a.project_id as "projectId", c.name as "clientName", a.kind, a.severity, a.title, a.detail, a.created_at as "createdAt", a.run_id as "runId", a.issue_id as "issueId", a.monitor_id as "monitorId"
   from ops.seo_attention a join ops.clients c on c.id=a.client_id where a.organization_id=$1 and a.status='open' and ${where}
   order by array_position(array['critical','high','medium','low'], a.severity), a.created_at desc limit 100`;

export async function overview(ctx: Ctx, projectId: string) {
  const { p, m } = await seoProject(ctx.db, ctx, projectId);
  const [ss, latest, counts, kw, listings, monitors, attention] = await Promise.all([
    sites(ctx.db, m.organizationId, p.id),
    many<{ site_id: string; id: string; method_key: string; status: string; score: number | null; reason: string | null; created_at: Date; prev_score: number | null }>(ctx.db,
      `select distinct on (r.site_id) r.site_id, r.id, r.method_key, r.status, r.score, r.reason, r.created_at,
              (select r2.score from ops.seo_audit_runs r2 where r2.site_id=r.site_id and r2.status='completed' and r2.method_key=r.method_key and r2.created_at < r.created_at order by r2.created_at desc limit 1) prev_score
         from ops.seo_audit_runs r where r.organization_id=$1 and r.project_id=$2 order by r.site_id, r.created_at desc`, [m.organizationId, p.id]),
    many<{ severity: string; status: string; delegated: boolean; n: number }>(ctx.db, `select severity, status, task_id is not null as delegated, count(*)::int n from ops.seo_issues where organization_id=$1 and project_id=$2 group by 1,2,3`, [m.organizationId, p.id]),
    one<{ n: number; measured: number }>(ctx.db, `select count(*)::int n, count(*) filter (where exists (select 1 from ops.seo_observations o where o.keyword_id=k.id and o.kind='keyword_rank'))::int measured from ops.seo_keywords k where k.organization_id=$1 and k.project_id=$2`, [m.organizationId, p.id]),
    one<{ n: number }>(ctx.db, `select count(*)::int n from ops.seo_listings where organization_id=$1 and project_id=$2`, [m.organizationId, p.id]),
    monitorsOf(ctx, m.organizationId, p.id),
    many(ctx.db, attentionSql('a.project_id=$2'), [m.organizationId, p.id]),
  ]);
  const sum = (f: (x: (typeof counts)[number]) => boolean) => counts.filter(f).reduce((s, x) => s + x.n, 0);
  return {
    project: { id: p.id, clientName: p.client_name, practice: p.is_demo },
    sites: ss.map((s) => {
      const l = latest.find((x) => x.site_id === s.id);
      const c = chooseAuditor(ctx, s.url);
      return { id: s.id, role: s.role, url: s.url, name: s.name, testSite: isFixtureHost(s.url), measuredBy: c.mode, measureNote: c.reason,
        latest: l ? { id: l.id, status: l.status, score: l.score, previousScore: l.prev_score, methodKey: l.method_key, reason: l.reason, at: l.created_at } : null };
    }),
    issues: {
      open: sum((x) => x.status === 'open'), resolved: sum((x) => x.status === 'resolved'), delegated: sum((x) => x.status === 'open' && x.delegated),
      bySeverity: ['critical', 'high', 'medium', 'low'].map((s) => ({ severity: s, open: sum((x) => x.status === 'open' && x.severity === s) })),
    },
    keywords: { tracked: kw?.n ?? 0, withRank: kw?.measured ?? 0 },
    listings: listings?.n ?? 0,
    monitors, attention,
    providers: providerStatus(ctx),
    canManage: m.role === 'owner' || m.role === 'manager',
  };
}

/** Search, analytics, Business Profile and CRM figures for a period. Each
 *  comes from a recorded observation (with its source and period) or a
 *  recorded CRM metric; otherwise "Not available" with the owner step. */
export async function performance(ctx: Ctx, projectId: string, days: 28 | 90) {
  const { p, m } = await seoProject(ctx.db, ctx, projectId);
  const end = iso(ctx.now());
  const start = iso(new Date(ctx.now().getTime() - (days - 1) * 86_400_000));
  const obs = (await observations(ctx, m.organizationId, p.id, ['search_performance', 'analytics_organic', 'listing_performance', 'index_coverage']))
    .filter((o) => (o.period_end ?? o.observed_on) >= start && (o.period_start ?? o.observed_on) <= end);
  const inq = await many<{ period_start: string; value: string; source: string }>(ctx.db,
    `select to_char(period_start,'YYYY-MM-DD') period_start, value::text, source from ops.portal_metrics where organization_id=$1 and client_id=$2 and metric='inquiries' and period_start between $3::date and $4::date order by period_start`,
    [m.organizationId, p.client_id, start, end]);
  const rows = (kind: string) => obs.filter((o) => o.kind === kind).map((o) => {
    const v = o.value as Record<string, number | null>;
    const ctr = o.kind === 'search_performance' && v.impressions ? Math.round(((v.clicks ?? 0) / v.impressions) * 10000) / 100 : null;
    return { ...obsOut(o)!, ctr };
  });
  const section = (kind: string, title: string, missing: string) => {
    const r = rows(kind);
    return { kind, title, rows: r, available: r.length > 0, missing };
  };
  return {
    period: { days, start, end },
    sections: [
      section('search_performance', 'Search Console: impressions, clicks, CTR', 'Not available — connect Search Console (owner step: grant the agency access to the property, then record or sync its performance report).'),
      section('analytics_organic', 'Analytics: organic sessions and conversions', 'Not available — connect Google Analytics (owner step: grant access to the property and bind the Analytics connector to this client).'),
      section('listing_performance', 'Business Profile: views, calls, website clicks', 'Not available — connect Google Business Profile (owner step: add the agency as a manager of the profile).'),
      section('index_coverage', 'Index coverage', 'Not available — connect Search Console (owner step).'),
    ],
    crm: inq.length
      ? { available: true, total: inq.reduce((s, x) => s + Number(x.value), 0), rows: inq.map((x) => ({ periodStart: x.period_start, value: Number(x.value), source: x.source })),
        note: 'Inquiries recorded for this client in the CRM (all channels). Qualification and organic attribution are not recorded per inquiry, so they are not shown.' }
      : { available: false, total: null, rows: [], note: 'Not available — no inquiries recorded for this client in this period (Client record → Portal → verified numbers).' },
  };
}

export async function dismissAttention(ctx: Ctx, attentionId: string, note: string) {
  const projectId = await projectOf(ctx.db, ctx, 'seo_attention', attentionId);
  const { m } = await seoProject(ctx.db, ctx, projectId);
  await leadOnly(ctx, m, 'seo.attention_dismiss', projectId);
  return tx(ctx.db, async (c) => {
    const a = (await one<{ status: string }>(c, `select status from ops.seo_attention where id=$1 for update`, [attentionId]))!;
    if (a.status !== 'open') throw conflict('bad_state', 'Already dismissed.');
    await c.query(`update ops.seo_attention set status='dismissed', closed_by=$2, closed_at=now(), close_note=$3 where id=$1`, [attentionId, m.id, note]);
    await audit(c, ctx, { action: 'seo.attention_dismiss', subjectType: 'seo_attention', subjectId: attentionId, outcome: 'succeeded', scope: { project_id: projectId } });
    return { ok: true };
  });
}

/** Global SEO dashboard data (below the shared department dashboard):
 *  issues across clients, audits, monitors and attention, per client. */
export async function dashboard(ctx: Ctx, f: { clientId?: string; severity?: 'critical' | 'high' | 'medium' | 'low' }) {
  const m = internal(ctx);
  const scope = clientScope(m, 'p.client_id', 2);
  const projects = await many<{ id: string; client_id: string; client_name: string }>(ctx.db,
    `select p.id, p.client_id, c.name as client_name from ops.projects p join ops.clients c on c.id=p.client_id where p.organization_id=$1 and ${scope.sql} order by c.name`, [m.organizationId, ...scope.params]);
  const ids = projects.map((p) => p.id);
  const sel = f.clientId ? projects.filter((p) => p.client_id === f.clientId).map((p) => p.id) : ids;
  const since30 = new Date(ctx.now().getTime() - 30 * 86_400_000);
  const [issues, scores, runs30, monitors, attention, recent] = await Promise.all([
    many<{ project_id: string; status: string; severity: string; delegated: boolean; resolved30: boolean; n: number }>(ctx.db,
      `select project_id, status, severity, task_id is not null as delegated, coalesce(resolved_at >= $3, false) as resolved30, count(*)::int n from ops.seo_issues where organization_id=$1 and project_id = any($2::uuid[]) group by 1,2,3,4,5`, [m.organizationId, sel, since30]),
    many<{ project_id: string; score: number; prev: number | null; at: Date }>(ctx.db,
      `select distinct on (r.project_id) r.project_id, r.score, r.created_at at,
              (select r2.score from ops.seo_audit_runs r2 where r2.site_id=r.site_id and r2.status='completed' and r2.method_key=r.method_key and r2.created_at < r.created_at order by r2.created_at desc limit 1) prev
         from ops.seo_audit_runs r join ops.seo_sites s on s.id=r.site_id where r.organization_id=$1 and r.project_id = any($2::uuid[]) and r.status='completed' and s.role='client' order by r.project_id, r.created_at desc`, [m.organizationId, sel]),
    one<{ n: number; clients: number }>(ctx.db, `select count(*)::int n, count(distinct project_id)::int clients from ops.seo_audit_runs where organization_id=$1 and project_id = any($2::uuid[]) and created_at >= $3 and status='completed'`, [m.organizationId, sel, since30]),
    many<{ project_id: string; enabled: boolean; due: boolean; last_outcome: string | null }>(ctx.db, `select project_id, enabled, (enabled and next_run_at <= $3) as due, last_outcome from ops.seo_monitors where organization_id=$1 and project_id = any($2::uuid[])`, [m.organizationId, sel, ctx.now()]),
    many(ctx.db, attentionSql(`a.project_id = any($2::uuid[])${f.severity ? ' and a.severity=$3' : ''}`), f.severity ? [m.organizationId, sel, f.severity] : [m.organizationId, sel]),
    many(ctx.db, `select r.id, r.project_id as "projectId", c.name as "clientName", s.url, r.status, r.score, r.trigger, r.created_at as "createdAt" from ops.seo_audit_runs r join ops.seo_sites s on s.id=r.site_id join ops.clients c on c.id=r.client_id
      where r.organization_id=$1 and r.project_id = any($2::uuid[]) order by r.created_at desc limit 10`, [m.organizationId, sel]),
  ]);
  const count = (pid: string | null, fn: (x: (typeof issues)[number]) => boolean) => issues.filter((x) => (pid == null || x.project_id === pid) && fn(x)).reduce((s, x) => s + x.n, 0);
  const sevOk = (x: { severity: string }) => !f.severity || x.severity === f.severity;
  const clients = projects.filter((p) => sel.includes(p.id)).map((p) => {
    const sc = scores.find((s) => s.project_id === p.id);
    const mons = monitors.filter((x) => x.project_id === p.id);
    return {
      projectId: p.id, clientId: p.client_id, clientName: p.client_name,
      score: sc ? { value: sc.score, previous: sc.prev, at: sc.at } : null,
      open: count(p.id, (x) => x.status === 'open' && sevOk(x)), resolved: count(p.id, (x) => x.status === 'resolved' && sevOk(x)),
      monitors: { active: mons.filter((x) => x.enabled).length, due: mons.filter((x) => x.due).length, notAllowed: mons.filter((x) => x.last_outcome === 'not_allowed').length },
    };
  }).filter((c) => c.score || c.open || c.resolved || c.monitors.active);
  return {
    filters: { clients: projects.map((p) => ({ id: p.client_id, name: p.client_name })).filter((c, i, a) => a.findIndex((x) => x.id === c.id) === i), severity: f.severity ?? null, clientId: f.clientId ?? null },
    totals: {
      open: count(null, (x) => x.status === 'open' && !x.delegated && sevOk(x)),
      delegated: count(null, (x) => x.status === 'open' && x.delegated && sevOk(x)),
      resolved: count(null, (x) => x.status === 'resolved' && sevOk(x)),
      resolved30: count(null, (x) => x.status === 'resolved' && x.resolved30 && sevOk(x)),
      audits30: runs30?.n ?? 0, auditedClients30: runs30?.clients ?? 0,
      monitorsActive: monitors.filter((x) => x.enabled).length, monitorsDue: monitors.filter((x) => x.due).length,
    },
    clients, attention, recent,
    canRunMonitors: m.role === 'owner' || m.role === 'manager',
  };
}

export async function providersView(ctx: Ctx) {
  internal(ctx);
  return { providers: providerStatus(ctx), providerMode: ctx.cfg.providerMode };
}
