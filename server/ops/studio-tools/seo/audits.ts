import type { Ctx, MembershipRef } from '../../context';
import type { Queryable } from '../../db';
import { many, one, tx } from '../../db';
import { audit } from '../../audit';
import { checkAssignee } from '../../delivery';
import { conflict, fromPg } from '../../errors';
import { leadOnly, projectOf, seoProject, type ProjectRef } from './access';
import { chooseAuditor, type Strategy } from './providers';
import { compareRuns, findingsOf, isFixtureHost, regressions, scoreOf, type Finding, type PageMeasure, type RunForCompare } from './rules';

// Sites, audits, issues and delegation (SEO Studio → Audits).

export interface SiteRow { id: string; project_id: string; client_id: string; role: 'client' | 'competitor'; url: string; name: string; note: string | null; created_at: Date }

export async function sites(q: Queryable, orgId: string, projectId: string) {
  return many<SiteRow>(q, `select id, project_id, client_id, role, url, name, note, created_at from ops.seo_sites where organization_id=$1 and project_id=$2 order by role, created_at`, [orgId, projectId]);
}

export async function addSite(ctx: Ctx, projectId: string, i: { role: 'client' | 'competitor'; url: string; name: string; note?: string | null }) {
  const { p, m } = await seoProject(ctx.db, ctx, projectId);
  const url = new URL(i.url);
  const clean = `${url.protocol}//${url.host}${url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '')}`;
  try {
    const r = (await one<{ id: string }>(ctx.db, `insert into ops.seo_sites (organization_id, client_id, project_id, role, url, name, note, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [m.organizationId, p.client_id, p.id, i.role, clean, i.name.trim(), i.note ?? null, m.id]))!;
    await audit(ctx.db, ctx, { action: 'seo.site_add', subjectType: 'seo_site', subjectId: r.id, outcome: 'succeeded', scope: { project_id: p.id }, metadata: { role: i.role, url: clean } });
    return { id: r.id, url: clean };
  } catch (e) {
    const pg = e as { code?: string };
    if (pg.code === '23505') throw conflict('exists', 'This site is already recorded on the project.');
    throw fromPg(e) ?? e;
  }
}

export async function removeSite(ctx: Ctx, siteId: string) {
  const projectId = await projectOf(ctx.db, ctx, 'seo_sites', siteId);
  const { m } = await seoProject(ctx.db, ctx, projectId);
  await leadOnly(ctx, m, 'seo.site_remove', projectId);
  const used = await one<{ n: number }>(ctx.db, `select (select count(*) from ops.seo_audit_runs where site_id=$1) + (select count(*) from ops.seo_observations where site_id=$1) as n`, [siteId]);
  if (Number(used?.n ?? 0) > 0) throw conflict('has_history', 'This site has audits or observations; it is kept so its history stays verifiable.');
  await ctx.db.query(`delete from ops.seo_sites where id=$1 and organization_id=$2`, [siteId, m.organizationId]);
  await audit(ctx.db, ctx, { action: 'seo.site_remove', subjectType: 'seo_site', subjectId: siteId, outcome: 'succeeded', scope: { project_id: projectId } });
  return { ok: true };
}

interface RunRow { id: string; site_id: string; provider: string; method_key: string; strategy: string; status: string; reason: string | null; score: number | null; deductions: unknown; findings: Finding[]; pages: PageMeasure[]; trigger: string; monitor_id: string | null; created_at: Date }
const RUN_COLS = `id, site_id, provider, method_key, strategy, status, reason, score, deductions, findings, pages, trigger, monitor_id, created_at`;
const forCompare = (r: RunRow): RunForCompare => ({ id: r.id, status: r.status, methodKey: r.method_key, score: r.score, createdAt: r.created_at.toISOString(), pages: r.pages });

/** Runs one audit of one site and records it, its issues and any attention
 *  items. Used by the Audits tab and by monitors (inside their own lock). */
/** `m` is the member who started the audit, or `{ organizationId, id: null }`
 *  for a scheduled monitor run (the worker; allowed for trigger 'monitor' only). */
export async function executeAudit(ctx: Ctx, m: Pick<MembershipRef, 'organizationId'> & { id: string | null }, p: ProjectRef, site: SiteRow, o: { strategy: Strategy; trigger: 'manual' | 'monitor'; monitorId?: string | null; key: string; contentWatch?: boolean }) {
  const prior = await one<{ id: string; status: string }>(ctx.db, `select id, status from ops.seo_audit_runs where organization_id=$1 and idempotency_key=$2`, [m.organizationId, o.key]);
  if (prior) return { runId: prior.id, status: prior.status, replayed: true, attention: 0 };
  const choice = chooseAuditor(ctx, site.url);
  // Test-provider data is never attached to a real business: the fixture
  // measures reserved test hosts only (chooseAuditor), whatever the client.
  const outcome = choice.auditor ? await choice.auditor.audit(site.url, o.strategy)
    : { status: 'not_measured' as const, provider: 'none' as const, methodKey: `none:${o.strategy}`, reason: choice.reason };
  return tx(ctx.db, async (c) => {
    const again = await one<{ id: string; status: string }>(c, `select id, status from ops.seo_audit_runs where organization_id=$1 and idempotency_key=$2`, [m.organizationId, o.key]);
    if (again) return { runId: again.id, status: again.status, replayed: true, attention: 0 };
    // One audit write per site at a time.
    await c.query(`select id from ops.seo_sites where id=$1 for update`, [site.id]);
    if (outcome.status !== 'completed') {
      const r = (await one<{ id: string }>(c, `insert into ops.seo_audit_runs (organization_id, client_id, project_id, site_id, provider, method_key, strategy, status, reason, trigger, monitor_id, idempotency_key, started_by)
          values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
        [m.organizationId, p.client_id, p.id, site.id, outcome.provider, outcome.methodKey, o.strategy, outcome.status, outcome.reason, o.trigger, o.monitorId ?? null, o.key, m.id]))!;
      await audit(c, ctx, { action: 'seo.audit_run', subjectType: 'seo_audit_run', subjectId: r.id, outcome: 'succeeded', scope: { project_id: p.id }, metadata: { status: outcome.status, provider: outcome.provider, trigger: o.trigger } });
      return { runId: r.id, status: outcome.status, reason: outcome.reason, replayed: false, attention: 0 };
    }
    const findings = findingsOf(outcome.pages, outcome.source);
    const { score, deductions } = scoreOf(findings);
    const prev = await one<RunRow>(c, `select ${RUN_COLS} from ops.seo_audit_runs where organization_id=$1 and site_id=$2 and status='completed' and method_key=$3 order by created_at desc limit 1`, [m.organizationId, site.id, outcome.methodKey]);
    const anyPrev = await one<{ id: string }>(c, `select id from ops.seo_audit_runs where organization_id=$1 and site_id=$2 and status='completed' limit 1`, [m.organizationId, site.id]);
    const run = (await one<{ id: string; created_at: Date }>(c, `insert into ops.seo_audit_runs (organization_id, client_id, project_id, site_id, provider, method_key, strategy, status, score, deductions, findings, pages, trigger, monitor_id, idempotency_key, started_by)
        values ($1,$2,$3,$4,$5,$6,$7,'completed',$8,$9,$10,$11,$12,$13,$14,$15) returning id, created_at`,
      [m.organizationId, p.client_id, p.id, site.id, outcome.provider, outcome.methodKey, o.strategy, score, JSON.stringify(deductions), JSON.stringify(findings), JSON.stringify(outcome.pages), o.trigger, o.monitorId ?? null, o.key, m.id]))!;
    let attention = 0;
    const attend = async (a: { kind: string; severity: string; title: string; detail: Record<string, unknown>; issueId?: string | null; dedupe: string }) => {
      const r = await c.query(`insert into ops.seo_attention (organization_id, client_id, project_id, site_id, kind, severity, title, detail, run_id, issue_id, monitor_id, dedupe_key)
          values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) on conflict (organization_id, dedupe_key) do nothing`,
        [m.organizationId, p.client_id, p.id, site.id, a.kind, a.severity, a.title, JSON.stringify(a.detail), run.id, a.issueId ?? null, o.monitorId ?? null, a.dedupe]);
      attention += r.rowCount ?? 0;
    };
    // Issues only for the client's own sites; a competitor audit is evidence for the gap list.
    let opened = 0, reopened = 0, resolved = 0;
    if (site.role === 'client') {
      for (const x of findings) {
        const ex = await one<{ id: string; status: string }>(c, `select id, status from ops.seo_issues where organization_id=$1 and site_id=$2 and fingerprint=$3 for update`, [m.organizationId, site.id, x.fingerprint]);
        if (!ex) {
          const ins = (await one<{ id: string }>(c, `insert into ops.seo_issues (organization_id, client_id, project_id, site_id, fingerprint, rule, category, severity, title, url, evidence, fix, success_metric, guide, first_run_id, last_run_id)
              values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15) returning id`,
            [m.organizationId, p.client_id, p.id, site.id, x.fingerprint, x.rule, x.category, x.severity, x.title, x.url, JSON.stringify(x.evidence), x.fix, x.successMetric, JSON.stringify(x.guide), run.id]))!;
          opened += 1;
          if (anyPrev && (x.severity === 'critical' || x.severity === 'high')) await attend({ kind: 'new_issue', severity: x.severity, title: `New: ${x.title}`, detail: { url: x.url, evidence: x.evidence }, issueId: ins.id, dedupe: `new:${ins.id}` });
        } else {
          await c.query(`update ops.seo_issues set severity=$2, title=$3, evidence=$4, fix=$5, success_metric=$6, guide=$7, last_run_id=$8, updated_at=now(),
              status='open', resolved_run_id=null, resolved_at=null, reopened_count = reopened_count + (case when status='resolved' then 1 else 0 end) where id=$1`,
            [ex.id, x.severity, x.title, JSON.stringify(x.evidence), x.fix, x.successMetric, JSON.stringify(x.guide), run.id]);
          if (ex.status === 'resolved') {
            reopened += 1;
            await attend({ kind: 'reopened_issue', severity: x.severity, title: `Came back: ${x.title}`, detail: { url: x.url, evidence: x.evidence }, issueId: ex.id, dedupe: `reopen:${ex.id}:${run.id}` });
          }
        }
      }
      // Resolved = an issue on a URL this provider measured again and no longer found.
      const measured = outcome.pages.map((pg) => pg.url);
      const fps = findings.map((x) => x.fingerprint);
      const r = await c.query(`update ops.seo_issues i set status='resolved', resolved_run_id=$1, resolved_at=now(), last_run_id=$1, updated_at=now()
          from ops.seo_audit_runs lr where i.organization_id=$2 and i.site_id=$3 and i.status='open' and lr.id=i.last_run_id and lr.provider=$4
            and i.url = any($5::text[]) and not (i.fingerprint = any($6::text[]))`,
        [run.id, m.organizationId, site.id, outcome.provider, measured, fps]);
      resolved = r.rowCount ?? 0;
      if (prev) {
        const before = forCompare(prev);
        const after: RunForCompare = { id: run.id, status: 'completed', methodKey: outcome.methodKey, score, createdAt: run.created_at.toISOString(), pages: outcome.pages };
        for (const g of regressions(before, after)) {
          await attend({ kind: 'regression', severity: 'high', title: `${g.metric} got worse on ${new URL(g.url).pathname}`, detail: { url: g.url, metric: g.metric, before: g.before, after: g.after, methodKey: outcome.methodKey, beforeRun: prev.id }, dedupe: `reg:${run.id}:${g.url}:${g.metric}` });
        }
        if (prev.score != null && prev.score - score >= 5) await attend({ kind: 'regression', severity: 'medium', title: `Technical score fell from ${prev.score} to ${score}`, detail: { before: prev.score, after: score, methodKey: outcome.methodKey, beforeRun: prev.id }, dedupe: `score:${run.id}` });
        if (o.contentWatch) {
          const changed = outcome.pages.filter((pg) => { const b = prev.pages.find((x) => x.url === pg.url); return b && b.contentHash && pg.contentHash && b.contentHash !== pg.contentHash; }).map((pg) => pg.url);
          if (changed.length) await attend({ kind: 'content_changed', severity: 'low', title: `Content changed on ${changed.length} page${changed.length === 1 ? '' : 's'}`, detail: { urls: changed, beforeRun: prev.id }, dedupe: `content:${run.id}` });
        }
      }
    }
    await audit(c, ctx, { action: 'seo.audit_run', subjectType: 'seo_audit_run', subjectId: run.id, outcome: 'succeeded', scope: { project_id: p.id }, metadata: { status: 'completed', provider: outcome.provider, score, findings: findings.length, opened, reopened, resolved, trigger: o.trigger } });
    return { runId: run.id, status: 'completed', score, findings: findings.length, opened, reopened, resolved, attention, replayed: false };
  });
}

export async function runAudit(ctx: Ctx, siteId: string, i: { strategy: Strategy; idempotencyKey?: string }) {
  const projectId = await projectOf(ctx.db, ctx, 'seo_sites', siteId);
  const { p, m } = await seoProject(ctx.db, ctx, projectId);
  const site = (await one<SiteRow>(ctx.db, `select * from ops.seo_sites where id=$1 and organization_id=$2`, [siteId, m.organizationId]))!;
  const watch = await one(ctx.db, `select 1 from ops.seo_monitors where organization_id=$1 and site_id=$2 and kind='content_changes' and enabled`, [m.organizationId, siteId]);
  return executeAudit(ctx, m, p, site, { strategy: i.strategy, trigger: 'manual', key: i.idempotencyKey ? `manual:${i.idempotencyKey}` : `manual:${siteId}:${ctx.correlationId}`, contentWatch: Boolean(watch) });
}

export async function auditsView(ctx: Ctx, projectId: string) {
  const { p, m } = await seoProject(ctx.db, ctx, projectId);
  const lead = m.role === 'owner' || m.role === 'manager';
  const [ss, runs, issues, people, agents] = await Promise.all([
    sites(ctx.db, m.organizationId, p.id),
    many<RunRow>(ctx.db, `select ${RUN_COLS} from ops.seo_audit_runs where organization_id=$1 and project_id=$2 order by created_at desc limit 60`, [m.organizationId, p.id]),
    issueRows(ctx.db, m.organizationId, p.id),
    lead ? many<{ id: string; name: string }>(ctx.db, `select id, coalesce(display_name, email) as name from ops.memberships where organization_id=$1 and status='active' and role <> 'client' order by 2`, [m.organizationId]) : Promise.resolve([]),
    lead ? many<{ id: string; name: string }>(ctx.db, `select ai.id, ai.name from ops.agent_assignments aa join ops.agent_identities ai on ai.id=aa.agent_id where aa.organization_id=$1 and aa.project_id=$2 and aa.revoked_at is null and ai.status='active' order by ai.name`, [m.organizationId, p.id]) : Promise.resolve([]),
  ]);
  return {
    sites: ss.map((s) => ({ ...s, testSite: isFixtureHost(s.url), provider: (({ mode, reason }) => ({ mode, reason }))(chooseAuditor(ctx, s.url)) })),
    runs: runs.map((r) => ({ id: r.id, siteId: r.site_id, provider: r.provider, methodKey: r.method_key, strategy: r.strategy, status: r.status, reason: r.reason, score: r.score, deductions: r.deductions, findingsCount: r.findings.length, pagesCount: r.pages.length, trigger: r.trigger, createdAt: r.created_at })),
    issues,
    scoring: { points: { critical: 20, high: 10, medium: 5, low: 2 }, ruleCap: 30, text: 'Score = 100 minus points per finding (critical 20, high 10, medium 5, low 2); one rule takes at most 30 points; never below 0. An issue is resolved only when a later audit by the same provider measures the URL again and no longer finds it.' },
    canDelegate: lead,
    assignees: { people, agents },
  };
}

async function issueRows(q: Queryable, orgId: string, projectId: string) {
  return many(q, `select i.id, i.site_id as "siteId", i.rule, i.category, i.severity, i.title, i.url, i.evidence, i.fix, i.success_metric as "successMetric", i.guide, i.status,
      i.reopened_count as "reopenedCount", i.created_at as "firstSeenAt", i.resolved_at as "resolvedAt", i.task_id as "taskId", t.status as "taskStatus", t.title as "taskTitle",
      coalesce(mm.display_name, mm.email, ai.name) as "taskAssignee", t.assignee_kind as "taskAssigneeKind"
     from ops.seo_issues i left join ops.tasks t on t.id=i.task_id
     left join ops.memberships mm on t.assignee_kind='membership' and mm.id=t.assignee_id
     left join ops.agent_identities ai on t.assignee_kind='agent' and ai.id=t.assignee_id
    where i.organization_id=$1 and i.project_id=$2
    order by (i.status='open') desc, array_position(array['critical','high','medium','low'], i.severity), i.url limit 500`, [orgId, projectId]);
}

export async function runDetail(ctx: Ctx, runId: string) {
  const projectId = await projectOf(ctx.db, ctx, 'seo_audit_runs', runId);
  const { m } = await seoProject(ctx.db, ctx, projectId);
  const r = (await one<RunRow>(ctx.db, `select ${RUN_COLS} from ops.seo_audit_runs where id=$1 and organization_id=$2`, [runId, m.organizationId]))!;
  return { id: r.id, siteId: r.site_id, provider: r.provider, methodKey: r.method_key, strategy: r.strategy, status: r.status, reason: r.reason, score: r.score, deductions: r.deductions, findings: r.findings, pages: r.pages, trigger: r.trigger, createdAt: r.created_at };
}

/** Before/after of two runs of the same site (only when measured the same way). */
export async function compare(ctx: Ctx, beforeId: string, afterId: string) {
  const projectId = await projectOf(ctx.db, ctx, 'seo_audit_runs', afterId);
  const { m } = await seoProject(ctx.db, ctx, projectId);
  const [b, a] = await Promise.all([beforeId, afterId].map((id) => one<RunRow & { project_id: string }>(ctx.db, `select ${RUN_COLS}, project_id from ops.seo_audit_runs where id=$1 and organization_id=$2`, [id, m.organizationId])));
  if (!b || !a || b.project_id !== projectId) throw conflict('not_comparable', 'Both audits must belong to the same project.');
  if (b.site_id !== a.site_id) return { comparable: false, reason: 'Not comparable: the audits are of different sites.' };
  const [x, y] = b.created_at <= a.created_at ? [b, a] : [a, b];
  return { before: { id: x.id, createdAt: x.created_at }, after: { id: y.id, createdAt: y.created_at }, ...compareRuns(forCompare(x), forCompare(y)) };
}

/** Delegates an issue as a Studio task (department SEO) with the evidence,
 *  fix, success metric and manual steps. Assigning an agent only creates
 *  the task; the agent works on it only through the supervised run gate
 *  (runAgentTask: certification, permission and budget checks). */
export async function delegateIssue(ctx: Ctx, issueId: string, i: { assignee: { kind: 'membership' | 'agent'; id: string } | null; dueAt?: string | null }) {
  const projectId = await projectOf(ctx.db, ctx, 'seo_issues', issueId);
  const { p, m } = await seoProject(ctx.db, ctx, projectId);
  await leadOnly(ctx, m, 'seo.issue_delegate', projectId);
  return tx(ctx.db, async (c) => {
    const is = (await one<{ id: string; status: string; title: string; url: string; evidence: Record<string, string>; fix: string; success_metric: string; guide: string[]; severity: string; task_id: string | null }>(c,
      `select * from ops.seo_issues where id=$1 and organization_id=$2 for update`, [issueId, m.organizationId]))!;
    if (is.status !== 'open') throw conflict('bad_state', 'This issue is already resolved.');
    if (is.task_id) {
      const t = await one<{ status: string }>(c, `select status from ops.tasks where id=$1`, [is.task_id]);
      if (t && t.status !== 'cancelled') throw conflict('already_delegated', 'This issue already has a task.');
    }
    if (i.assignee) await checkAssignee(c, m.organizationId, p.id, i.assignee, m.role);
    const description = issueTaskText(is);
    const t = (await one<{ id: string }>(c, `insert into ops.tasks (organization_id, client_id, project_id, title, description, origin, origin_ref, assignee_kind, assignee_id, due_at, evidence_required, created_by, department)
        values ($1,$2,$3,$4,$5,'manual',$6,$7,$8,$9,true,$10,'seo') returning id`,
      [m.organizationId, p.client_id, p.id, `SEO fix: ${is.title}`.slice(0, 300), description, `seo_issue:${is.id}`, i.assignee?.kind ?? null, i.assignee?.id ?? null, i.dueAt ?? null, m.id]))!;
    await c.query(`update ops.seo_issues set task_id=$2, delegated_by=$3, delegated_at=now(), updated_at=now() where id=$1`, [is.id, t.id, m.id]);
    await audit(c, ctx, { action: 'task.create', subjectType: 'task', subjectId: t.id, outcome: 'succeeded', scope: { project_id: p.id }, metadata: { from: 'seo_issue', issue_id: is.id } });
    await audit(c, ctx, { action: 'seo.issue_delegate', subjectType: 'seo_issue', subjectId: is.id, outcome: 'succeeded', scope: { project_id: p.id }, metadata: { task_id: t.id, assignee_kind: i.assignee?.kind ?? null } });
    return { taskId: t.id, agentRuns: i.assignee?.kind === 'agent' ? 'The agent works on it only when someone starts a supervised run (certification, permission and budget checks apply).' : null };
  });
}

export function issueTaskText(is: { title: string; url: string; evidence: Record<string, string>; fix: string; success_metric: string; guide: string[]; severity: string }) {
  return [
    `Issue (${is.severity}): ${is.title}`,
    `URL: ${is.url}`,
    `Evidence: ${is.evidence.metric} = ${is.evidence.observed} (threshold: ${is.evidence.threshold}; source: ${is.evidence.source})`,
    `Fix: ${is.fix}`,
    `Success metric: ${is.success_metric}`,
    'Manual steps:', ...is.guide.map((g, n) => `${n + 1}. ${g}`),
    'Verify by running the audit again in SEO Studio; the issue resolves only when the audit no longer finds it.',
  ].join('\n');
}

