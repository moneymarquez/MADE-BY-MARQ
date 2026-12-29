import type { Ctx, MembershipRef } from '../../context';
import { many, one, tx, type Queryable } from '../../db';
import { audit } from '../../audit';
import { clientScope, internal } from '../../authz';
import { conflict, denied, invalid, notFound } from '../../errors';
import { projectScope } from '../../delivery';
import { healthChecker, publicHttpsUrl, type HealthResult } from './health';
import {
  BLOCKER_TEXT, GROUPS, INFRASTRUCTURE, INTEGRATIONS, MODE_TEXT, TESTING,
  type CheckTemplate, type IntegrationTemplate,
} from './templates';

// Backend Studio server logic (master brief §7, MB-7.5 Backend). Every read
// and write goes through projectScope (client access; 404 for missing or
// not yours). Roles: any internal member with access records checks and
// integration steps (owner-only blocker steps — identity, bank, legal,
// access, spend — only the owner confirms); the owner or a manager edits
// environments, runs health checks and adds an integration outside the
// matched scope; costs are owner only (they come from the owner's expenses).

type Area = 'infrastructure' | 'testing';
interface EnvRow { id: string; kind: 'staging' | 'production'; url: string | null; status: string; last_deploy_at: Date | null; last_deploy_note: string | null; last_health: HealthResult | null; version: number; updated_at: Date }
interface CheckRow { id: string; area: Area; item_key: string; category: string; title: string; custom: boolean; status: string; evidence: string | null; evidence_url: string | null; version: number; recorded_at: Date; by_name: string | null }
interface IntRow { id: string; integration_key: string; added_reason: string; step_states: Record<string, { done: boolean; note: string | null; by: string; byName: string; at: string }>; version: number }

async function deny(ctx: Ctx, m: MembershipRef, action: string, subjectId: string, why: string, msg: string): Promise<never> {
  await audit(ctx.db, ctx, { action, subjectType: 'project', subjectId, outcome: 'denied', metadata: { reason: why, role: m.role } });
  throw denied(msg, why === 'not_owner' ? 'owner_only' : 'forbidden');
}
const ownerOrManager = (ctx: Ctx, m: MembershipRef, action: string, id: string, what: string) => (m.role === 'owner' || m.role === 'manager' ? Promise.resolve() : deny(ctx, m, action, id, 'role', `Only the owner or a manager can ${what}.`));

// ── Purchased scope ────────────────────────────────────────────────────
/** What the client bought: the accepted proposal option's services and the
 *  automation modules installed for them. */
export async function purchasedScope(q: Queryable, orgId: string, engagementId: string, clientId: string) {
  const accepted = await one<{ options: Array<{ key: string; lines: Array<{ catalogVersionId: string }> }> | null; accepted_option: string | null; scope: string }>(q,
    `select options, accepted_option, scope from ops.proposal_versions where organization_id=$1 and engagement_id=$2 and status='accepted' order by version desc limit 1`, [orgId, engagementId]);
  const opt = accepted?.options?.find((o) => o.key === accepted.accepted_option);
  // Custom lines have no catalog version (catalogVersionId is empty).
  const ids = opt?.lines.map((l) => l.catalogVersionId).filter(Boolean) ?? [];
  const services = ids.length ? await many<{ code: string; name: string; family_key: string | null }>(q,
    `select i.code, i.name, f.key family_key from ops.catalog_item_versions v join ops.catalog_items i on i.id=v.item_id left join ops.service_families f on f.id=i.family_id where v.organization_id=$1 and v.id = any($2::uuid[])`, [orgId, ids]) : [];
  const modules = await many<{ code: string; name: string; family_key: string | null; required_connectors: string[] }>(q,
    `select am.code, am.name, am.family_key, mv.required_connectors from ops.client_module_installations ci join ops.automation_module_versions mv on mv.id=ci.module_version_id join ops.automation_modules am on am.id=mv.module_id
      where ci.organization_id=$1 and ci.client_id=$2 and ci.status <> 'retired'`, [orgId, clientId]);
  const sources = [
    ...services.map((x) => ({ label: `Service: ${x.name} (${x.code})`, text: `${x.code} ${x.name} ${x.family_key ?? ''}`.toLowerCase() })),
    ...modules.map((x) => ({ label: `Automation module: ${x.name} (${x.code})`, text: `${x.code} ${x.name} ${x.family_key ?? ''} ${(x.required_connectors ?? []).join(' ')}`.toLowerCase() })),
  ];
  return { hasAcceptedOption: !!opt, sources };
}
export function matchIntegrations(sources: Array<{ label: string; text: string }>) {
  return INTEGRATIONS.map((t) => ({ t, why: sources.filter((s) => t.matchTerms.some((term) => s.text.includes(term))).map((s) => s.label) })).filter((x) => x.why.length);
}

function integrationView(t: IntegrationTemplate, row: IntRow | undefined, matched: string[], m: MembershipRef) {
  const states = row?.step_states ?? {};
  const steps = t.steps.map((st) => ({
    key: st.key, text: st.text, link: st.link, mode: st.mode, modeText: MODE_TEXT[st.mode], ownerOnly: st.ownerOnly, ownerOnlyText: st.ownerOnly ? BLOCKER_TEXT[st.ownerOnly] : null,
    done: !!states[st.key]?.done, note: states[st.key]?.note ?? null, doneBy: states[st.key]?.byName ?? null, doneAt: states[st.key]?.at ?? null,
    canToggle: !st.ownerOnly || m.role === 'owner',
  }));
  const done = steps.filter((x) => x.done).length;
  const blockers = [...new Set(steps.filter((x) => !x.done && x.ownerOnly).map((x) => x.ownerOnlyText!))];
  return {
    key: t.key, group: t.group, name: t.name, purpose: t.purpose, matchedBy: matched, addedReason: row?.added_reason ?? null, tracked: !!row, version: row?.version ?? 0,
    steps, progress: { done, total: steps.length, percent: Math.round((done / steps.length) * 100) }, ownerBlockers: blockers,
  };
}

// ── Project view ───────────────────────────────────────────────────────
export async function backendProject(ctx: Ctx, projectId: string) {
  const { p, m } = await projectScope(ctx.db, ctx, projectId);
  const envs = await many<EnvRow>(ctx.db, `select * from ops.backend_environments where organization_id=$1 and project_id=$2`, [m.organizationId, p.id]);
  const checks = await many<CheckRow>(ctx.db, `select b.*, coalesce(mb.display_name, mb.email) by_name from ops.backend_checks b left join ops.memberships mb on mb.id=b.recorded_by
      where b.organization_id=$1 and b.project_id=$2 order by b.recorded_at`, [m.organizationId, p.id]);
  const ints = await many<IntRow>(ctx.db, `select id, integration_key, added_reason, step_states, version from ops.backend_integrations where organization_id=$1 and project_id=$2`, [m.organizationId, p.id]);
  const scope = await purchasedScope(ctx.db, m.organizationId, p.engagement_id, p.client_id);
  const matched = matchIntegrations(scope.sources);
  const shown = new Map<string, string[]>(matched.map((x) => [x.t.key, x.why]));
  for (const r of ints) if (!shown.has(r.integration_key)) shown.set(r.integration_key, []);
  const integrations = INTEGRATIONS.filter((t) => shown.has(t.key)).map((t) => integrationView(t, ints.find((r) => r.integration_key === t.key), shown.get(t.key)!, m));
  const health = healthChecker(ctx.cfg);
  return {
    projectId: p.id,
    environments: (['staging', 'production'] as const).map((k) => {
      const e = envs.find((x) => x.kind === k);
      return e ? { kind: k, url: e.url, status: e.status, lastDeployAt: e.last_deploy_at, lastDeployNote: e.last_deploy_note, health: e.last_health, version: e.version, updatedAt: e.updated_at }
        : { kind: k, url: null, status: 'not_set_up', lastDeployAt: null, lastDeployNote: null, health: null, version: 0, updatedAt: null };
    }),
    healthChecker: { mode: health.checker.mode, reason: health.reason },
    infrastructure: checkList('infrastructure', INFRASTRUCTURE, checks),
    testing: checkList('testing', TESTING, checks),
    integrations: {
      groups: GROUPS.map((g) => ({ key: g.key, label: g.label, items: integrations.filter((x) => x.group === g.key) })).filter((g) => g.items.length),
      scope: { hasAcceptedOption: scope.hasAcceptedOption, sources: scope.sources.map((s) => s.label) },
      addable: m.role === 'owner' || m.role === 'manager' ? INTEGRATIONS.filter((t) => !shown.has(t.key)).map((t) => ({ key: t.key, name: t.name, group: t.group })) : [],
    },
    can: { editEnvironments: m.role === 'owner' || m.role === 'manager', seeCosts: m.role === 'owner' },
  };
}

function checkList(area: Area, tpl: readonly CheckTemplate[], rows: CheckRow[]) {
  const mine = rows.filter((r) => r.area === area);
  const items = [
    ...tpl.map((t) => {
      const r = mine.find((x) => x.item_key === t.key);
      return { key: t.key, category: t.category, title: t.title, custom: false, status: r?.status ?? 'not_checked', evidence: r?.evidence ?? null, evidenceUrl: r?.evidence_url ?? null, by: r?.by_name ?? null, at: r?.recorded_at ?? null, version: r?.version ?? 0 };
    }),
    ...mine.filter((r) => r.custom).map((r) => ({ key: r.item_key, category: r.category, title: r.title, custom: true, status: r.status, evidence: r.evidence, evidenceUrl: r.evidence_url, by: r.by_name, at: r.recorded_at, version: r.version })),
  ];
  const applicable = items.filter((x) => x.status !== 'not_applicable');
  const good = applicable.filter((x) => x.status === 'done' || x.status === 'passed').length;
  return { items, summary: { applicable: applicable.length, good, failed: applicable.filter((x) => x.status === 'failed').length, notChecked: applicable.filter((x) => x.status === 'not_checked').length } };
}

// ── Writes ─────────────────────────────────────────────────────────────
export async function saveEnvironment(ctx: Ctx, projectId: string, kind: 'staging' | 'production', i: { url: string | null; status: string; lastDeployAt: string | null; lastDeployNote: string | null; expectedVersion: number }) {
  if (i.url && !publicHttpsUrl(i.url)) throw invalid('The address must be a public https:// URL.');
  return tx(ctx.db, async (c) => {
    const { p, m } = await projectScope(c, ctx, projectId);
    await ownerOrManager(ctx, m, 'backend.environment.save', p.id, 'change an environment');
    const e = await one<EnvRow>(c, `select * from ops.backend_environments where organization_id=$1 and project_id=$2 and kind=$3 for update`, [m.organizationId, p.id, kind]);
    if ((e?.version ?? 0) !== i.expectedVersion) throw conflict('stale', 'This environment changed since you opened it. Reload and try again.', { current: e?.version ?? 0 });
    const urlChanged = (e?.url ?? null) !== i.url;
    if (e) await c.query(`update ops.backend_environments set url=$2, status=$3, last_deploy_at=$4, last_deploy_note=$5, last_health=case when $6 then null else last_health end, version=version+1, updated_by=$7, updated_at=now() where id=$1`,
      [e.id, i.url, i.status, i.lastDeployAt, i.lastDeployNote, urlChanged, m.id]);
    else await c.query(`insert into ops.backend_environments (organization_id, client_id, project_id, kind, url, status, last_deploy_at, last_deploy_note, updated_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [m.organizationId, p.client_id, p.id, kind, i.url, i.status, i.lastDeployAt, i.lastDeployNote, m.id]);
    await audit(c, ctx, { action: 'backend.environment.save', subjectType: 'project', subjectId: p.id, outcome: 'succeeded', metadata: { kind, url: i.url, status: { from: e?.status ?? null, to: i.status } } });
    return { version: (e?.version ?? 0) + 1 };
  });
}

export async function checkHealth(ctx: Ctx, projectId: string, kind: 'staging' | 'production') {
  const { p, m } = await projectScope(ctx.db, ctx, projectId);
  await ownerOrManager(ctx, m, 'backend.health_check', p.id, 'run a health check');
  const e = await one<EnvRow>(ctx.db, `select * from ops.backend_environments where organization_id=$1 and project_id=$2 and kind=$3`, [m.organizationId, p.id, kind]);
  if (!e?.url) throw conflict('no_url', 'Add the environment’s address first.');
  const { checker } = healthChecker(ctx.cfg);
  const r = await checker.check(e.url, ctx.now());
  await ctx.db.query(`update ops.backend_environments set last_health=$2, updated_at=now() where id=$1`, [e.id, JSON.stringify(r)]);
  await audit(ctx.db, ctx, { action: 'backend.health_check', subjectType: 'project', subjectId: p.id, outcome: 'succeeded', metadata: { kind, mode: r.mode, ok: r.ok, status_code: r.statusCode } });
  return r;
}

export async function recordCheck(ctx: Ctx, projectId: string, area: Area, key: string, i: { status: string; evidence: string | null; evidenceUrl: string | null; expectedVersion: number }) {
  const tpl = (area === 'infrastructure' ? INFRASTRUCTURE : TESTING).find((t) => t.key === key);
  const allowed = area === 'testing' ? ['not_checked', 'passed', 'failed', 'not_applicable'] : ['not_checked', 'done', 'failed', 'not_applicable'];
  if (!allowed.includes(i.status)) throw invalid(`A ${area} item is ${allowed.join(', ')}.`);
  if (['done', 'passed', 'failed'].includes(i.status) && !i.evidence?.trim()) throw invalid('Record the evidence: what was checked and what you saw.');
  return tx(ctx.db, async (c) => {
    const { p, m } = await projectScope(c, ctx, projectId);
    const r = await one<CheckRow>(c, `select * from ops.backend_checks where organization_id=$1 and project_id=$2 and area=$3 and item_key=$4 for update`, [m.organizationId, p.id, area, key]);
    if (!tpl && !r) throw notFound('check');
    if ((r?.version ?? 0) !== i.expectedVersion) throw conflict('stale', 'This item changed since you opened it. Reload and try again.', { current: r?.version ?? 0 });
    const ev = i.evidence?.trim() || null;
    if (r) await c.query(`update ops.backend_checks set status=$2, evidence=$3, evidence_url=$4, version=version+1, recorded_by=$5, recorded_at=now() where id=$1`, [r.id, i.status, ev, i.evidenceUrl, m.id]);
    else await c.query(`insert into ops.backend_checks (organization_id, client_id, project_id, area, item_key, category, title, status, evidence, evidence_url, recorded_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [m.organizationId, p.client_id, p.id, area, key, tpl!.category, tpl!.title, i.status, ev, i.evidenceUrl, m.id]);
    await audit(c, ctx, { action: `backend.${area}.record`, subjectType: 'project', subjectId: p.id, outcome: 'succeeded', metadata: { key, from: r?.status ?? 'not_checked', to: i.status } });
    return { version: (r?.version ?? 0) + 1 };
  });
}

export async function addCustomCheck(ctx: Ctx, projectId: string, area: Area, i: { category: string; title: string }) {
  const cats: readonly string[] = area === 'infrastructure' ? ['hosting', 'domains', 'database', 'storage', 'security'] : ['functional', 'security', 'errors', 'readiness'];
  if (!cats.includes(i.category)) throw invalid(`A ${area} item is in ${cats.join(', ')}.`);
  return tx(ctx.db, async (c) => {
    const { p, m } = await projectScope(c, ctx, projectId);
    const key = `custom-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    await c.query(`insert into ops.backend_checks (organization_id, client_id, project_id, area, item_key, category, title, custom, status, recorded_by) values ($1,$2,$3,$4,$5,$6,$7,true,'not_checked',$8)`,
      [m.organizationId, p.client_id, p.id, area, key, i.category, i.title.trim(), m.id]);
    await audit(c, ctx, { action: `backend.${area}.add`, subjectType: 'project', subjectId: p.id, outcome: 'succeeded', metadata: { key, category: i.category } });
    return { key };
  });
}

export async function addIntegration(ctx: Ctx, projectId: string, i: { key: string; reason: string }) {
  const t = INTEGRATIONS.find((x) => x.key === i.key);
  if (!t) throw notFound('integration');
  return tx(ctx.db, async (c) => {
    const { p, m } = await projectScope(c, ctx, projectId);
    await ownerOrManager(ctx, m, 'backend.integration.add', p.id, 'add an integration outside the purchased scope');
    const r = await c.query(`insert into ops.backend_integrations (organization_id, client_id, project_id, integration_key, added_reason, added_by) values ($1,$2,$3,$4,$5,$6) on conflict (organization_id, project_id, integration_key) do nothing`,
      [m.organizationId, p.client_id, p.id, t.key, i.reason.trim(), m.id]);
    if (!r.rowCount) throw conflict('exists', 'This integration is already on the project.');
    await audit(c, ctx, { action: 'backend.integration.add', subjectType: 'project', subjectId: p.id, outcome: 'succeeded', metadata: { key: t.key, reason: i.reason.trim() } });
    return { ok: true };
  });
}

export async function setIntegrationStep(ctx: Ctx, projectId: string, key: string, stepKey: string, i: { done: boolean; note: string | null; expectedVersion: number }) {
  const t = INTEGRATIONS.find((x) => x.key === key);
  const step = t?.steps.find((s) => s.key === stepKey);
  if (!t || !step) throw notFound('integration step');
  return tx(ctx.db, async (c) => {
    const { p, m } = await projectScope(c, ctx, projectId);
    if (step.ownerOnly && m.role !== 'owner') await deny(ctx, m, 'backend.integration.step', p.id, 'not_owner', `Only the owner confirms a step that needs ${BLOCKER_TEXT[step.ownerOnly]}.`);
    let row = await one<IntRow>(c, `select id, integration_key, added_reason, step_states, version from ops.backend_integrations where organization_id=$1 and project_id=$2 and integration_key=$3 for update`, [m.organizationId, p.id, key]);
    if (!row) {
      // First step on a scope-matched integration starts tracking it.
      const scope = await purchasedScope(c, m.organizationId, p.engagement_id, p.client_id);
      const why = matchIntegrations(scope.sources).find((x) => x.t.key === key)?.why;
      if (!why) throw notFound('integration');
      if (i.expectedVersion !== 0) throw conflict('stale', 'This checklist changed since you opened it. Reload and try again.', { current: 0 });
      row = (await one<IntRow>(c, `insert into ops.backend_integrations (organization_id, client_id, project_id, integration_key, added_reason, added_by) values ($1,$2,$3,$4,$5,$6)
          on conflict (organization_id, project_id, integration_key) do nothing returning id, integration_key, added_reason, step_states, version`,
        [m.organizationId, p.client_id, p.id, key, `Matched purchased scope: ${why.join('; ')}`.slice(0, 500), m.id]));
      if (!row) throw conflict('stale', 'This checklist changed since you opened it. Reload and try again.');
    } else if (row.version !== i.expectedVersion) throw conflict('stale', 'This checklist changed since you opened it. Reload and try again.', { current: row.version });
    const states = { ...row.step_states };
    if (i.done) states[stepKey] = { done: true, note: i.note?.trim() || null, by: m.id, byName: m.displayName ?? m.email ?? 'Team member', at: ctx.now().toISOString() };
    else delete states[stepKey];
    await c.query(`update ops.backend_integrations set step_states=$2, version=version+1, updated_at=now() where id=$1`, [row.id, JSON.stringify(states)]);
    await audit(c, ctx, { action: 'backend.integration.step', subjectType: 'project', subjectId: p.id, outcome: 'succeeded', metadata: { key, step: stepKey, done: i.done, owner_only: step.ownerOnly } });
    return { version: row.version + 1 };
  });
}

// ── Costs (owner only) ─────────────────────────────────────────────────
export async function backendCosts(ctx: Ctx, projectId: string) {
  const { p, m } = await projectScope(ctx.db, ctx, projectId);
  if (m.role !== 'owner') await deny(ctx, m, 'backend.costs', p.id, 'not_owner', 'Only the owner sees client costs.');
  const expenses = await many<{ id: string; category: string; description: string; vendor: string | null; amount_minor: string; incurred_on: string; recurrence: string }>(ctx.db,
    `select id, category, description, vendor, amount_minor, to_char(incurred_on,'YYYY-MM-DD') incurred_on, recurrence from ops.expenses
      where organization_id=$1 and client_id=$2 and allocation='client' and voided_at is null and not client_ad_funds order by incurred_on desc limit 100`, [m.organizationId, p.client_id]);
  const agent = (await one<{ s: string | null; n: number }>(ctx.db, `select sum(cost_minor)::bigint s, count(*)::int n from ops.agent_runs where organization_id=$1 and project_id=$2`, [m.organizationId, p.id]))!;
  const auto = (await one<{ s: string | null; n: number }>(ctx.db, `select sum(r.cost_minor)::bigint s, count(*)::int n from ops.automation_runs r join ops.automation_workflows w on w.id=r.workflow_id where r.organization_id=$1 and w.project_id=$2`, [m.organizationId, p.id]))!;
  const byCategory = ['infrastructure', 'software', 'ai', 'contractor', 'team', 'advertising'].map((k) => ({ category: k, totalMinor: expenses.filter((e) => e.category === k).reduce((s, e) => s + Number(e.amount_minor), 0) })).filter((x) => x.totalMinor > 0);
  return {
    currency: 'usd',
    expenses: expenses.map((e) => ({ id: e.id, category: e.category, description: e.description, vendor: e.vendor, amountMinor: Number(e.amount_minor), incurredOn: e.incurred_on, recurrence: e.recurrence })),
    byCategory,
    expensesRecorded: expenses.length > 0,
    agentRuns: agent.n ? { totalMinor: Number(agent.s ?? 0), runs: agent.n } : null,
    automationTests: auto.n ? { totalMinor: Number(auto.s ?? 0), runs: auto.n, note: 'Fixture test runs record 0.' } : null,
    note: 'Only costs recorded as client expenses (Finance → Expenses, allocated to this client) and recorded agent runs. Nothing is estimated here.',
  };
}

// ── Global dashboard ───────────────────────────────────────────────────
export async function backendDashboard(ctx: Ctx) {
  const m = internal(ctx);
  const s = clientScope(m, 'x.client_id', 2);
  const envs = await many<EnvRow & { client_name: string; project_id: string }>(ctx.db,
    `select x.*, c.name client_name from ops.backend_environments x join ops.clients c on c.id=x.client_id where x.organization_id=$1 and ${s.sql} order by c.name, x.kind`, [m.organizationId, ...s.params]);
  const builds = await many<{ project_id: string; client_name: string; open: number; in_progress: number; blocked: number; review: number }>(ctx.db,
    `select t.project_id, c.name client_name, count(*)::int open, count(*) filter (where t.status='in_progress')::int in_progress, count(*) filter (where t.status='blocked')::int blocked, count(*) filter (where t.status='in_review')::int review
       from ops.tasks t join ops.clients c on c.id=t.client_id join ops.projects x on x.id=t.project_id
      where t.organization_id=$1 and ${s.sql} and ops.task_department(t)='backend' and t.status not in ('done','cancelled') and x.status='active'
      group by t.project_id, c.name order by c.name`, [m.organizationId, ...s.params]);
  const tests = await many<{ project_id: string; client_name: string; passed: number; failed: number; na: number; recorded: number }>(ctx.db,
    `select x.project_id, c.name client_name, count(*) filter (where x.status='passed')::int passed, count(*) filter (where x.status='failed')::int failed,
            count(*) filter (where x.status='not_applicable')::int na, count(*) filter (where x.custom)::int recorded
       from ops.backend_checks x join ops.clients c on c.id=x.client_id where x.organization_id=$1 and ${s.sql} and x.area='testing' group by x.project_id, c.name order by c.name`, [m.organizationId, ...s.params]);
  const infraFails = await many<{ project_id: string; client_name: string; title: string }>(ctx.db,
    `select x.project_id, c.name client_name, x.title from ops.backend_checks x join ops.clients c on c.id=x.client_id where x.organization_id=$1 and ${s.sql} and x.status='failed' order by x.recorded_at desc limit 20`, [m.organizationId, ...s.params]);
  const health = envs.map((e) => ({ projectId: e.project_id, clientName: e.client_name, kind: e.kind, url: e.url, status: e.status, health: e.last_health }));
  const attention = [
    ...health.filter((h) => h.status === 'down' || (h.health && !h.health.ok)).map((h) => ({ kind: 'health', projectId: h.projectId, title: `${h.clientName} ${h.kind} ${h.status === 'down' ? 'marked down' : 'failed its health check'}`, support: h.health ? `${h.health.mode === 'fixture' ? 'Fixture result' : 'Live check'}: ${h.health.detail}` : 'Status set by the team' })),
    ...infraFails.map((f) => ({ kind: 'check', projectId: f.project_id, title: `${f.client_name}: ${f.title}`, support: 'Recorded as failed' })),
    ...builds.filter((b) => b.blocked).map((b) => ({ kind: 'build', projectId: b.project_id, title: `${b.client_name}: ${b.blocked} blocked backend job(s)`, support: 'Open the project to unblock' })),
  ];
  return {
    systemHealth: {
      environments: health,
      counts: {
        liveOk: health.filter((h) => h.health?.mode === 'http' && h.health.ok).length,
        liveFailing: health.filter((h) => h.health?.mode === 'http' && !h.health.ok).length,
        fixtureOnly: health.filter((h) => h.health?.mode === 'fixture').length,
        notChecked: health.filter((h) => !h.health).length,
      },
      checker: healthChecker(ctx.cfg).reason,
    },
    activeBuilds: builds.map((b) => ({ projectId: b.project_id, clientName: b.client_name, open: b.open, inProgress: b.in_progress, blocked: b.blocked, review: b.review })),
    testProgress: tests.map((t) => {
      const applicable = TESTING.length + t.recorded - t.na;
      return { projectId: t.project_id, clientName: t.client_name, passed: t.passed, failed: t.failed, applicable, percent: applicable ? Math.round((t.passed / applicable) * 100) : null };
    }),
    attention,
  };
}
