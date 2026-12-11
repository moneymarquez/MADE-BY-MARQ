import type { Ctx, MembershipRef } from '../../context';
import { many, one, tx } from '../../db';
import { audit } from '../../audit';
import { conflict, denied, invalid } from '../../errors';
import { internal } from '../../authz';
import { fixtureAllowed, iso, leadOnly, projectOf, seoProject, type ProjectRef } from './access';
import { executeAudit, sites, type SiteRow } from './audits';
import { insertObservation } from './keywords';
import { chooseAuditor, chooseKeywords } from './providers';

// Monitoring jobs (deterministic). A monitor is due when next_run_at has
// passed; running it re-audits the site (broken links, indexing,
// performance, content changes) or re-checks keyword ranks, and creates
// attention items from regressions. One run per monitor per slot
// (seo_monitor_runs unique). Monitors run only where a provider may
// measure: test sites with the fixture, or real sites with PageSpeed
// switched on; otherwise the run is recorded as not allowed with the reason.

export const MONITOR_KINDS = ['broken_links', 'indexing', 'performance', 'content_changes', 'rank'] as const;
export type MonitorKind = (typeof MONITOR_KINDS)[number];
const HOUR = 3_600_000;

export async function createMonitor(ctx: Ctx, projectId: string, i: { siteId: string; kind: MonitorKind; cadenceHours: 24 | 168 }) {
  const { p, m } = await seoProject(ctx.db, ctx, projectId);
  await leadOnly(ctx, m, 'seo.monitor_create', p.id);
  const site = (await sites(ctx.db, m.organizationId, p.id)).find((s) => s.id === i.siteId && s.role === 'client');
  if (!site) throw invalid('Monitors watch one of the client’s own sites on this project.');
  try {
    const r = (await one<{ id: string }>(ctx.db, `insert into ops.seo_monitors (organization_id, client_id, project_id, site_id, kind, cadence_hours, next_run_at, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [m.organizationId, p.client_id, p.id, site.id, i.kind, i.cadenceHours, ctx.now(), m.id]))!;
    await audit(ctx.db, ctx, { action: 'seo.monitor_create', subjectType: 'seo_monitor', subjectId: r.id, outcome: 'succeeded', scope: { project_id: p.id }, metadata: { kind: i.kind, cadence_hours: i.cadenceHours } });
    return r;
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw conflict('exists', 'This site already has that monitor.');
    throw e;
  }
}

export async function updateMonitor(ctx: Ctx, monitorId: string, i: { enabled?: boolean; cadenceHours?: 24 | 168; expectedVersion: number }) {
  const projectId = await projectOf(ctx.db, ctx, 'seo_monitors', monitorId);
  const { m } = await seoProject(ctx.db, ctx, projectId);
  await leadOnly(ctx, m, 'seo.monitor_update', projectId);
  return tx(ctx.db, async (c) => {
    const mo = (await one<{ version: number; enabled: boolean; cadence_hours: number }>(c, `select version, enabled, cadence_hours from ops.seo_monitors where id=$1 and organization_id=$2 for update`, [monitorId, m.organizationId]))!;
    if (mo.version !== i.expectedVersion) throw conflict('stale', 'This monitor changed. Reload and try again.');
    const enabled = i.enabled ?? mo.enabled;
    // Re-enabling makes it due now; it never "catches up" missed runs.
    await c.query(`update ops.seo_monitors set enabled=$2, cadence_hours=$3, next_run_at = case when $2 and not enabled then $4 else next_run_at end, version=version+1, updated_at=now() where id=$1`,
      [monitorId, enabled, i.cadenceHours ?? mo.cadence_hours, ctx.now()]);
    await audit(c, ctx, { action: 'seo.monitor_update', subjectType: 'seo_monitor', subjectId: monitorId, outcome: 'succeeded', version: mo.version + 1, scope: { project_id: projectId }, metadata: { enabled, cadence_hours: i.cadenceHours ?? mo.cadence_hours } });
    return { version: mo.version + 1 };
  });
}

interface MonitorRow { id: string; project_id: string; client_id: string; site_id: string; kind: MonitorKind; cadence_hours: number; enabled: boolean; next_run_at: Date }

async function runOne(ctx: Ctx, m: MembershipRef, mo: MonitorRow, slot: Date, shared: Map<string, Promise<{ runId: string; status: string; reason?: string }>>) {
  const done = await one(ctx.db, `select 1 from ops.seo_monitor_runs where organization_id=$1 and monitor_id=$2 and slot=$3`, [m.organizationId, mo.id, slot]);
  if (done) return { monitorId: mo.id, outcome: 'already_ran' as const };
  const p = (await one<ProjectRef>(ctx.db, `select p.id, p.organization_id, p.client_id, p.name, c.is_demo, c.name as client_name from ops.projects p join ops.clients c on c.id=p.client_id where p.id=$1 and p.organization_id=$2`, [mo.project_id, m.organizationId]))!;
  const ss = await sites(ctx.db, m.organizationId, p.id);
  const site = ss.find((s) => s.id === mo.site_id) as SiteRow;
  let outcome: 'ran' | 'not_allowed' | 'failed' = 'ran';
  let detail = '';
  let runId: string | null = null;
  let attention = 0;
  if (mo.kind === 'rank') {
    const kp = chooseKeywords(ctx, fixtureAllowed(p, ss.map((s) => s.url)));
    const kws = await many<{ id: string; keyword: string; location: string | null }>(ctx.db, `select id, keyword, location from ops.seo_keywords where organization_id=$1 and project_id=$2`, [m.organizationId, p.id]);
    if (!kp.provider) { outcome = 'not_allowed'; detail = kp.reason; }
    else if (!kws.length) { outcome = 'ran'; detail = 'No keywords to check.'; }
    else {
      const w = { orgId: m.organizationId, clientId: p.client_id, projectId: p.id, by: m.id };
      for (const k of kws) {
        const prev = await one<{ value: { rank: number | null } }>(ctx.db, `select value from ops.seo_observations where organization_id=$1 and keyword_id=$2 and site_id=$3 and kind='keyword_rank' and source_kind='provider' order by observed_on desc, created_at desc limit 1`, [m.organizationId, k.id, site.id]);
        const r = await kp.provider.rank(site.url, k.keyword, k.location);
        const o = await insertObservation(ctx, w, { kind: 'keyword_rank', keywordId: k.id, siteId: site.id, location: k.location, value: { rank: r.rank, depth: r.depth }, observedOn: iso(ctx.now()), sourceKind: 'provider', providerMode: 'fixture', source: 'Test provider (fixture)' });
        const before = prev?.value.rank ?? null;
        if (before != null && (r.rank == null || r.rank - before >= 3)) {
          const ins = await ctx.db.query(`insert into ops.seo_attention (organization_id, client_id, project_id, site_id, kind, severity, title, detail, monitor_id, dedupe_key) values ($1,$2,$3,$4,'rank_drop','medium',$5,$6,$7,$8) on conflict do nothing`,
            [m.organizationId, p.client_id, p.id, site.id, `Rank dropped for “${k.keyword}”`, JSON.stringify({ keyword: k.keyword, before, after: r.rank, depth: r.depth, source: 'Test provider (fixture)' }), mo.id, `rank:${o.id}`]);
          attention += ins.rowCount ?? 0;
        }
      }
      detail = `Checked ${kws.length} keyword(s).`;
    }
  } else {
    let pending = shared.get(site.id);
    if (!pending) {
      const contentWatch = Boolean(await one(ctx.db, `select 1 from ops.seo_monitors where organization_id=$1 and site_id=$2 and kind='content_changes' and enabled`, [m.organizationId, site.id]));
      pending = executeAudit(ctx, m, p, site, { strategy: 'mobile', trigger: 'monitor', monitorId: mo.id, key: `monitor:${mo.id}:${slot.toISOString()}`, contentWatch })
        .then((r) => { attention += r.attention ?? 0; return r as { runId: string; status: string; reason?: string }; });
      shared.set(site.id, pending);
    }
    const r = await pending;
    runId = r.runId;
    if (r.status === 'not_measured') { outcome = 'not_allowed'; detail = r.reason ?? chooseAuditor(ctx, site.url).reason; }
    else if (r.status === 'failed') { outcome = 'failed'; detail = r.reason ?? 'The provider failed.'; }
    else detail = 'Audit completed.';
  }
  if (outcome === 'not_allowed') {
    const ins = await ctx.db.query(`insert into ops.seo_attention (organization_id, client_id, project_id, site_id, kind, severity, title, detail, monitor_id, dedupe_key) values ($1,$2,$3,$4,'monitor_not_allowed','low',$5,$6,$7,$8) on conflict do nothing`,
      [m.organizationId, p.client_id, p.id, site.id, `Monitoring cannot run: ${mo.kind.replace(/_/g, ' ')}`, JSON.stringify({ reason: detail }), mo.id, `monitor_na:${mo.id}`]);
    attention += ins.rowCount ?? 0;
  }
  const ins = await ctx.db.query(`insert into ops.seo_monitor_runs (organization_id, monitor_id, slot, outcome, detail, audit_run_id, attention_created, started_by) values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict do nothing`,
    [m.organizationId, mo.id, slot, outcome, detail.slice(0, 2000), runId, attention, m.id]);
  if (!ins.rowCount) return { monitorId: mo.id, outcome: 'already_ran' as const };
  await ctx.db.query(`update ops.seo_monitors set last_run_at=$2, last_outcome=$3, last_detail=$4 where id=$1`, [mo.id, ctx.now(), outcome, detail.slice(0, 2000)]);
  await audit(ctx.db, ctx, { action: 'seo.monitor_run', subjectType: 'seo_monitor', subjectId: mo.id, outcome: 'succeeded', scope: { project_id: p.id }, metadata: { kind: mo.kind, result: outcome, slot: slot.toISOString(), attention } });
  return { monitorId: mo.id, kind: mo.kind, outcome, detail, auditRunId: runId, attention };
}

/** Runs every due monitor the member can see (owner or manager). Each due
 *  monitor is claimed under a row lock and its schedule advanced before it
 *  runs, so two callers never run the same slot. */
export async function runDue(ctx: Ctx) {
  const m = internal(ctx);
  if (m.role !== 'owner' && m.role !== 'manager') {
    await audit(ctx.db, ctx, { action: 'seo.monitor_run_due', outcome: 'denied', metadata: { role: m.role } });
    throw denied('Only the owner or a manager can run monitors.');
  }
  const now = ctx.now();
  const claimed = await tx(ctx.db, async (c) => {
    const due = await many<MonitorRow>(c, `select id, project_id, client_id, site_id, kind, cadence_hours, enabled, next_run_at from ops.seo_monitors where organization_id=$1 and enabled and next_run_at <= $2 order by next_run_at limit 50 for update skip locked`, [m.organizationId, now]);
    for (const mo of due) {
      let next = mo.next_run_at.getTime() + mo.cadence_hours * HOUR;
      while (next <= now.getTime()) next += mo.cadence_hours * HOUR;
      await c.query(`update ops.seo_monitors set next_run_at=$2 where id=$1`, [mo.id, new Date(next)]);
    }
    return due;
  });
  const shared = new Map<string, Promise<{ runId: string; status: string; reason?: string }>>();
  const results = [];
  for (const mo of claimed) results.push(await runOne(ctx, m, mo, mo.next_run_at, shared));
  return { ran: results.length, results };
}

/** Runs one monitor now (slot = the current minute), without moving its schedule. */
export async function runMonitorNow(ctx: Ctx, monitorId: string) {
  const projectId = await projectOf(ctx.db, ctx, 'seo_monitors', monitorId);
  const { m } = await seoProject(ctx.db, ctx, projectId);
  await leadOnly(ctx, m, 'seo.monitor_run', projectId);
  const mo = (await one<MonitorRow>(ctx.db, `select id, project_id, client_id, site_id, kind, cadence_hours, enabled, next_run_at from ops.seo_monitors where id=$1 and organization_id=$2`, [monitorId, m.organizationId]))!;
  const slot = new Date(Math.floor(ctx.now().getTime() / 60_000) * 60_000);
  return runOne(ctx, m, mo, slot, new Map());
}

export async function monitorsOf(ctx: Ctx, orgId: string, projectId: string) {
  return many(ctx.db, `select mo.id, mo.site_id as "siteId", s.url as "siteUrl", mo.kind, mo.cadence_hours as "cadenceHours", mo.enabled, mo.next_run_at as "nextRunAt", mo.last_run_at as "lastRunAt",
      mo.last_outcome as "lastOutcome", mo.last_detail as "lastDetail", mo.version
     from ops.seo_monitors mo join ops.seo_sites s on s.id=mo.site_id where mo.organization_id=$1 and mo.project_id=$2 order by s.url, mo.kind`, [orgId, projectId]);
}
