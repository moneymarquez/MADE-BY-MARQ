import type { Queryable } from './db';
import { one, many, tx } from './db';
import type { Ctx } from './context';
import { audit } from './audit';
import { conflict, denied, unprocessable } from './errors';
import { contentHash, sha256hex } from './crypto';
import { CODE_RE } from './catalog';
import { projectScope } from './delivery';
import type { ProposalOption } from './commercial';

// DEV-140: generate a DRAFT plan version from the accepted proposal
// option's services, plus the approved diagnostic's roadmap.
// DEV-141: dependencies, blocked reasons, gates, progress and health,
// all computed here on the server.
//
// No new tables (the briefs say "DB: none"). A generated plan is an
// ordinary plan version: each generated task is one plan_milestones row
// (key, title, due date, depends_on), so the existing plan approval
// (applyPlanApproval) turns it into exactly one ops.tasks row per key. The
// service grouping and each task's role, capabilities, catalog code and
// source FG id live in the version's provenance (`generated`), which the
// content hash covers; the task description repeats them on creation.
//
// The template of a catalog item version is its `workflow`:
// - string steps run in order (each waits for the previous one);
// - object steps `{ key, title, dependsOn?, role?, capabilities? }` name
//   their own dependencies (a missing `dependsOn` means "after the previous
//   step"; `[]` means "can start at once"). `dependsOn` entries are step
//   keys of the same item, or `CODE/key` for a step of another item;
// - an empty workflow falls back to the Task Desk manual instructions, and
//   then to a single "Deliver <name>" task.
// Cross-item dependencies come from the catalog `dependencies` and Task
// Desk `prerequisites` (item codes or FG ids): the item's first steps wait
// for the last steps of each prerequisite item in the plan.

export interface TemplateService {
  code: string;
  name: string;
  sourceId: string | null;
  catalogItemId: string;
  catalogVersionId: string;
  catalogVersion: number;
  workflow: unknown[];
  manualInstructions: unknown[];
  dependencies: string[];
  prerequisites: unknown[];
  agentRoles: string[];
  executionModes: string[];
  approvalRequirements: unknown[];
}
export interface RoadmapEntry { id: string; windowDays: number; title: string; dependsOn: string[]; itemCode: string | null; sort: number }

export interface PlanItem {
  key: string;
  title: string;
  milestone: string;
  dependsOn: string[];
  dueAt: string | null;
  role: string;
  capabilities: string[];
  catalogCode: string | null;
  sourceId: string | null;
  catalogVersionId: string | null;
  executionModes: string[];
  gate: string[];
  kind: 'service_step' | 'roadmap';
}
export interface PlanGroup { key: string; title: string; items: string[] }
export interface Expansion { milestones: PlanGroup[]; items: PlanItem[]; warnings: string[] }

const KEY_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const ROLE_RE = /^[a-z][a-z0-9_-]{0,60}$/;
const DAY = 86_400_000;

function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x';
}
/** A plan key (the plan_milestones key rule), stable for the same input. */
export function planKey(...parts: string[]) {
  const k = slug(parts.join('-'));
  return k.length <= 63 ? k : `${k.slice(0, 54).replace(/-+$/, '')}-${sha256hex(k).slice(0, 8)}`;
}
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim()) : []);
const text = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

interface Step { local: string; title: string; deps: string[] | null; role: string | null; capabilities: string[] | null }

function stepsOf(s: TemplateService): Step[] {
  const src = s.workflow.length ? s.workflow : s.manualInstructions;
  if (!src.length) return [{ local: 'deliver', title: `Deliver ${s.name}`, deps: null, role: null, capabilities: null }];
  return src.map((raw, i) => {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const o = raw as Record<string, unknown>;
      const title = String(o.title ?? o.name ?? o.step ?? `Step ${i + 1}`);
      const local = typeof o.key === 'string' && o.key.trim() ? slug(o.key) : `s${i + 1}`;
      return {
        local, title,
        deps: Array.isArray(o.dependsOn) ? strings(o.dependsOn) : null,
        role: typeof o.role === 'string' && ROLE_RE.test(o.role) ? o.role : null,
        capabilities: Array.isArray(o.capabilities) ? strings(o.capabilities) : null,
      };
    }
    return { local: `s${i + 1}`, title: text(raw), deps: null, role: null, capabilities: null };
  });
}

function defaultRole(s: TemplateService) {
  if (s.executionModes.includes('ai_agent') && s.agentRoles.length) return s.agentRoles[0];
  return s.executionModes.includes('human_delegate') ? 'staff' : 'owner';
}

/** The template expansion (pure). Throws 422 on an unknown dependency or a
 *  cycle; the cycle error names its path. */
export function expandTemplate(services: TemplateService[], roadmap: RoadmapEntry[], start: Date): Expansion {
  const items: PlanItem[] = [];
  const milestones: PlanGroup[] = [];
  const warnings: string[] = [];
  const byCode = new Map<string, { s: TemplateService; first: string[]; last: string[] }>();
  const stepKey = new Map<string, string>(); // `CODE/local` → plan key
  const pending: Array<{ item: PlanItem; s: TemplateService; deps: string[] | null; prev: string | null }> = [];

  for (const s of services) {
    const steps = stepsOf(s);
    const group: PlanGroup = { key: planKey(s.code), title: `${s.code} ${s.name}`.slice(0, 200), items: [] };
    const seen = new Set<string>();
    let prev: string | null = null;
    for (const st of steps) {
      if (seen.has(st.local)) throw unprocessable('duplicate_step', `${s.code} has two steps keyed "${st.local}".`);
      seen.add(st.local);
      const key = planKey(s.code, st.local);
      stepKey.set(`${s.code}/${st.local}`, key);
      const item: PlanItem = {
        key, title: st.title.slice(0, 200), milestone: group.key, dependsOn: [], dueAt: null,
        role: st.role ?? defaultRole(s), capabilities: st.capabilities ?? [...s.agentRoles],
        catalogCode: s.code, sourceId: s.sourceId, catalogVersionId: s.catalogVersionId, executionModes: [...s.executionModes],
        gate: strings(s.approvalRequirements), kind: 'service_step',
      };
      items.push(item);
      group.items.push(key);
      pending.push({ item, s, deps: st.deps, prev });
      prev = key;
    }
    milestones.push(group);
  }
  // In-item and cross-item step dependencies.
  for (const p of pending) {
    if (p.deps === null) { if (p.prev) p.item.dependsOn.push(p.prev); continue; }
    for (const d of p.deps) {
      const ref = d.includes('/') ? d : `${p.s.code}/${slug(d)}`;
      const [code, local] = ref.split('/');
      const k = stepKey.get(`${code}/${slug(local ?? '')}`);
      if (!k) {
        if (code !== p.s.code && !services.some((x) => x.code === code)) { warnings.push(`${p.s.code}: step "${p.item.title}" waits for ${code}, which is not in this plan.`); continue; }
        throw unprocessable('unknown_dependency', `${p.s.code}: step "${p.item.title}" depends on "${d}", which is not a step of the template.`);
      }
      if (!p.item.dependsOn.includes(k)) p.item.dependsOn.push(k);
    }
  }
  for (const g of milestones) {
    const own = items.filter((i) => i.milestone === g.key);
    const inside = new Set(own.flatMap((i) => i.dependsOn.filter((d) => g.items.includes(d))));
    const code = own[0].catalogCode!;
    byCode.set(code, {
      s: services.find((s) => s.code === code)!,
      first: own.filter((i) => !i.dependsOn.some((d) => g.items.includes(d))).map((i) => i.key),
      last: own.filter((i) => !inside.has(i.key)).map((i) => i.key),
    });
  }
  const bySource = new Map(services.filter((s) => s.sourceId).map((s) => [s.sourceId!, s.code]));
  // Catalog prerequisites: an item's first steps wait for each prerequisite's last steps.
  for (const [code, e] of byCode) {
    const prereqs = [...new Set([...e.s.dependencies, ...strings(e.s.prerequisites)].map((x) => bySource.get(x) ?? x).filter((x) => CODE_RE.test(x) && x !== code))];
    for (const pc of prereqs) {
      const other = byCode.get(pc);
      if (!other) {
        if (e.s.dependencies.includes(pc)) warnings.push(`${code} needs ${pc}, which is not in the accepted option.`);
        continue;
      }
      for (const f of e.first) {
        const it = items.find((i) => i.key === f)!;
        for (const l of other.last) if (!it.dependsOn.includes(l)) it.dependsOn.push(l);
      }
    }
  }
  // The approved diagnostic's 30/60/90-day roadmap.
  const ordered = [...roadmap].sort((a, b) => a.windowDays - b.windowDays || a.sort - b.sort || a.id.localeCompare(b.id));
  const rkey = new Map<string, string>();
  for (const w of [30, 60, 90]) {
    const rows = ordered.filter((r) => r.windowDays === w);
    if (!rows.length) continue;
    const g: PlanGroup = { key: `roadmap-${w}`, title: `${w}-day roadmap`, items: [] };
    rows.forEach((r, i) => {
      const key = `roadmap-${w}-${i + 1}`;
      rkey.set(r.id, key);
      g.items.push(key);
      items.push({
        key, title: r.title.slice(0, 200), milestone: g.key, dependsOn: [], dueAt: new Date(start.getTime() + w * DAY).toISOString(),
        role: 'manager', capabilities: [], catalogCode: null, sourceId: null, catalogVersionId: null, executionModes: [], gate: [], kind: 'roadmap',
      });
    });
    milestones.push(g);
  }
  for (const r of ordered) {
    const it = items.find((i) => i.key === rkey.get(r.id))!;
    for (const d of r.dependsOn) { const k = rkey.get(d); if (k && !it.dependsOn.includes(k)) it.dependsOn.push(k); }
    const svc = r.itemCode ? byCode.get(r.itemCode) : undefined;
    if (svc) for (const l of svc.last) if (!it.dependsOn.includes(l)) it.dependsOn.push(l);
  }
  for (const i of items) if (!KEY_RE.test(i.key)) throw unprocessable('bad_key', `Generated key "${i.key}" is not valid.`);
  if (new Set(items.map((i) => i.key)).size !== items.length) throw unprocessable('duplicate_key', 'Two generated tasks share a key; rename a template step.');
  const cycle = findCycle(items.map((i) => ({ key: i.key, dependsOn: i.dependsOn })));
  if (cycle) {
    const title = new Map(items.map((i) => [i.key, i.title]));
    throw unprocessable('dependency_cycle', `The dependencies form a cycle: ${cycle.map((k) => title.get(k) ?? k).join(' → ')}.`, { cycle });
  }
  return { milestones, items, warnings };
}

/** The first dependency cycle found, as a closed path (a → b → a), or null. */
export function findCycle(nodes: Array<{ key: string; dependsOn: string[] }>): string[] | null {
  const deps = new Map(nodes.map((n) => [n.key, n.dependsOn]));
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const visit = (k: string): string[] | null => {
    state.set(k, 1);
    stack.push(k);
    for (const d of deps.get(k) ?? []) {
      if (!deps.has(d)) continue;
      if (state.get(d) === 1) return [...stack.slice(stack.indexOf(d)), d];
      if (!state.has(d)) { const c = visit(d); if (c) return c; }
    }
    stack.pop();
    state.set(k, 2);
    return null;
  };
  for (const n of [...deps.keys()].sort()) if (!state.has(n)) { const c = visit(n); if (c) return c; }
  return null;
}

// ── Generation (DEV-140) ────────────────────────────────────────────────
async function sources(q: Queryable, engagementId: string) {
  const accepted = await one<{ id: string; options: ProposalOption[] | null; accepted_option: string | null; scope: string; total_minor: string; currency: string; accepted_hash: string | null }>(q,
    `select id, options, accepted_option, scope, total_minor, currency, accepted_hash from ops.proposal_versions where engagement_id=$1 and status='accepted' order by version desc limit 1`, [engagementId]);
  const option = accepted?.options && accepted.accepted_option ? accepted.options.find((o) => o.key === accepted.accepted_option) : undefined;
  if (!accepted || !option) throw conflict('no_accepted_option', 'A plan is generated from the option the client accepted. This project has no accepted proposal option yet.');
  const versionIds = option.lines.map((l) => l.catalogVersionId);
  const rows = await many<{ id: string; item_id: string; version: number; workflow: unknown[]; manual_instructions: unknown[]; dependencies: string[]; prerequisites: unknown[]; agent_roles: string[]; execution_modes: string[]; approval_requirements: unknown[]; code: string; name: string; source_id: string | null }>(q,
    `select v.id, v.item_id, v.version, v.workflow, v.manual_instructions, v.dependencies, v.prerequisites, v.agent_roles, v.execution_modes, v.approval_requirements, i.code, i.name, i.source_id
       from ops.catalog_item_versions v join ops.catalog_items i on i.id=v.item_id where v.id = any($1::uuid[])`, [versionIds]);
  const services: TemplateService[] = option.lines.map((l) => {
    const r = rows.find((x) => x.id === l.catalogVersionId);
    if (!r) throw conflict('catalog_missing', `${l.code} is no longer in the catalog.`);
    return {
      code: r.code, name: r.name, sourceId: r.source_id, catalogItemId: r.item_id, catalogVersionId: r.id, catalogVersion: r.version, workflow: r.workflow ?? [], manualInstructions: r.manual_instructions ?? [],
      dependencies: r.dependencies ?? [], prerequisites: r.prerequisites ?? [], agentRoles: r.agent_roles ?? [], executionModes: r.execution_modes ?? [], approvalRequirements: r.approval_requirements ?? [],
    };
  });
  const diag = await one<{ id: string; version: number }>(q, `select id, version from ops.diagnostics where engagement_id=$1 and status='approved' order by version desc limit 1`, [engagementId]);
  const roadmap = diag ? (await many<{ id: string; window_days: number; title: string; depends_on: string[]; item_code: string | null; sort: number }>(q,
    `select r.id, r.window_days, r.title, r.depends_on, rec.item_code, r.sort from ops.diagnostic_roadmap_items r left join ops.diagnostic_recommendations rec on rec.id=r.recommendation_id and rec.item_kind='service'
      where r.diagnostic_id=$1`, [diag.id])).map((r) => ({ id: r.id, windowDays: r.window_days, title: r.title, dependsOn: r.depends_on ?? [], itemCode: r.item_code, sort: r.sort })) : [];
  return { accepted, option, services, diagnostic: diag ?? null, roadmap };
}

/** Owner and manager. Creates a draft plan version (or returns the latest
 *  one when it already holds this exact generation). */
export async function generatePlan(ctx: Ctx, projectId: string) {
  return tx(ctx.db, async (c) => {
    // Scope first (404 for a project outside the caller's scope), then role (403).
    const { p, m } = await projectScope(c, ctx, projectId);
    if (m.role !== 'owner' && m.role !== 'manager') throw denied('Only an owner or manager generates a plan.');
    await c.query(`select id from ops.projects where id=$1 for update`, [projectId]);
    const src = await sources(c, p.engagement_id);
    const startDay = new Date(ctx.now().toISOString().slice(0, 10) + 'T00:00:00Z');
    const ex = expandTemplate(src.services, src.roadmap, startDay);
    const sourceHash = contentHash({
      proposal: src.accepted.id, accepted_hash: src.accepted.accepted_hash, option: src.option.key,
      versions: src.services.map((s) => s.catalogVersionId), diagnostic: src.diagnostic?.id ?? null, roadmap: src.roadmap.map((r) => [r.id, r.title, r.windowDays, r.dependsOn]), start: startDay.toISOString(),
    });
    const latest = await one<{ id: string; version: number; status: string; provenance: { generated?: { source_hash?: string } } }>(c,
      `select id, version, status, provenance from ops.plan_versions where project_id=$1 order by version desc limit 1`, [projectId]);
    if (latest && latest.provenance?.generated?.source_hash === sourceHash && ['draft', 'submitted', 'approved'].includes(latest.status)) {
      return { id: latest.id, version: latest.version, status: latest.status, replayed: true, tasks: ex.items.length, warnings: ex.warnings };
    }
    const generated = { source_hash: sourceHash, at: ctx.now().toISOString(), option: src.option.key, option_name: src.option.name, milestones: ex.milestones, items: Object.fromEntries(ex.items.map((i) => [i.key, i])), warnings: ex.warnings };
    const content = { generated: { milestones: ex.milestones, items: ex.items }, strategy: src.accepted.scope, budget: Number(src.option.totalMinor), currency: src.accepted.currency };
    const version = (latest?.version ?? 0) + 1;
    const v = (await one<{ id: string }>(c,
      `insert into ops.plan_versions (organization_id, client_id, project_id, version, based_on_version_id, strategy, priorities, deliverables, budget_minor, currency, provenance, content_hash, change_summary, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning id`,
      [p.organization_id, p.client_id, projectId, version, latest?.id ?? null, src.accepted.scope, JSON.stringify(ex.milestones.map((g) => g.title)), JSON.stringify(src.services.map((s) => s.name)),
        Number(src.option.totalMinor), src.accepted.currency,
        JSON.stringify({ proposal_version_id: src.accepted.id, accepted_option: src.option.key, diagnostic_id: src.diagnostic?.id ?? null, based_on: latest?.version ?? null, generated }),
        contentHash(content), `Generated from ${src.option.name} (${src.services.map((s) => s.code).join(', ')})${src.roadmap.length ? ' and the diagnostic roadmap' : ''}`, m.id]))!;
    for (const i of ex.items) {
      await c.query(`insert into ops.plan_milestones (organization_id, plan_version_id, key, title, due_at, depends_on) values ($1,$2,$3,$4,$5,$6)`,
        [p.organization_id, v.id, i.key, i.title, i.dueAt, i.dependsOn]);
    }
    await audit(c, ctx, { action: 'plan.generate', subjectType: 'plan_version', subjectId: v.id, outcome: 'succeeded', version,
      metadata: { proposal_version_id: src.accepted.id, option: src.option.key, tasks: ex.items.length, diagnostic_id: src.diagnostic?.id ?? null } });
    return { id: v.id, version, status: 'draft', replayed: false, tasks: ex.items.length, warnings: ex.warnings };
  });
}

/** Description written on a task created from a generated plan item. */
export function itemDescription(i: PlanItem) {
  return [
    `Role: ${i.role}.${i.capabilities.length ? ` Capabilities: ${i.capabilities.join(', ')}.` : ''}`,
    ...(i.catalogCode ? [`Catalog item: ${i.catalogCode}${i.sourceId ? ` (${i.sourceId})` : ''}. Run it from the Task Desk to link the work.`] : []),
    ...(i.gate.length ? [`Approval needed: ${i.gate.join('; ')}`] : []),
  ].join('\n');
}

/** SQL (task alias `t`) for the catalog code of a task created from a
 *  generated plan: the newest approved or superseded plan version of the
 *  task's project whose provenance holds the task's milestone key. Null for
 *  any other task. The same source `itemMeta` reads for progress. */
export const TASK_CATALOG_CODE_SQL = `(case when t.origin='milestone' and t.origin_ref is not null then (
    select pv.provenance->'generated'->'items'->t.origin_ref->>'catalogCode' from ops.plan_versions pv
     where pv.project_id=t.project_id and pv.status in ('approved','superseded') and (pv.provenance->'generated'->'items') ? t.origin_ref
     order by pv.version desc limit 1) end)`;

// ── Dependencies, gates, progress and health (DEV-141) ──────────────────
type TaskRow = { id: string; title: string; status: string; origin: string; origin_ref: string | null; due_at: Date | null; assignee_name: string | null; version: number; depends_on: string[] };
const OPEN = (s: string) => s !== 'done' && s !== 'cancelled';
export const HEALTH_RULES = { offTrackOverdueDays: 7 } as const;

/** Plan item metadata per key from approved/superseded versions (newest first). */
async function itemMeta(q: Queryable, projectId: string) {
  const vs = await many<{ version: number; status: string; provenance: { generated?: { items?: Record<string, PlanItem>; milestones?: PlanGroup[] } } }>(q,
    `select version, status, provenance from ops.plan_versions where project_id=$1 and status in ('approved','superseded') order by version desc`, [projectId]);
  const items = new Map<string, PlanItem>();
  let groups: PlanGroup[] = [];
  for (const v of vs) {
    for (const [k, i] of Object.entries(v.provenance?.generated?.items ?? {})) if (!items.has(k)) items.set(k, i);
    if (!groups.length && v.status === 'approved' && v.provenance?.generated?.milestones) groups = v.provenance.generated.milestones;
  }
  const approved = vs.find((v) => v.status === 'approved') ?? null;
  return { items, groups, approvedVersion: approved?.version ?? null };
}

const pct = (done: number, total: number) => (total ? Math.round((done / total) * 100) : 0);

export function computeHealth(tasks: Array<{ id: string; title: string; status: string; due_at: Date | string | null; waitingFor: Array<{ id: string; title: string }> }>, now: Date) {
  const reasons: Array<{ kind: 'overdue' | 'blocked'; taskId: string; title: string; message: string; daysOverdue?: number; waitingFor?: string[] }> = [];
  let off = false;
  for (const t of tasks) {
    if (!OPEN(t.status)) continue;
    if (t.due_at && new Date(t.due_at).getTime() < now.getTime()) {
      const days = Math.floor((now.getTime() - new Date(t.due_at).getTime()) / DAY);
      if (days >= HEALTH_RULES.offTrackOverdueDays) off = true; // owner decision: 7 days overdue = off track
      reasons.push({ kind: 'overdue', taskId: t.id, title: t.title, daysOverdue: days, message: `“${t.title}” is ${days === 0 ? 'due today and not done' : `${days} day${days === 1 ? '' : 's'} overdue`}.` });
    }
    if (t.status === 'blocked') {
      const w = t.waitingFor.map((x) => x.title);
      reasons.push({ kind: 'blocked', taskId: t.id, title: t.title, waitingFor: w, message: `“${t.title}” is blocked${w.length ? `, waiting for ${w.map((x) => `“${x}”`).join(', ')}` : ''}.` });
    }
  }
  if (reasons.some((r) => r.kind === 'blocked' && reasons.some((o) => o.kind === 'overdue' && o.taskId === r.taskId))) off = true;
  const status = off ? 'off_track' : reasons.length ? 'at_risk' : 'on_track';
  // Overdue items first, then blocked ones, each in task order.
  return { status, reasons: [...reasons.filter((r) => r.kind === 'overdue'), ...reasons.filter((r) => r.kind === 'blocked')] };
}

export async function projectProgress(ctx: Ctx, projectId: string) {
  const { m } = await projectScope(ctx.db, ctx, projectId);
  const now = ctx.now();
  const tasks = await many<TaskRow>(ctx.db, `select t.id, t.title, t.status, t.origin, t.origin_ref, t.due_at, t.version, coalesce(mm.display_name, mm.email, ai.name) as assignee_name,
      (select coalesce(array_agg(d.depends_on_task_id::text order by d.depends_on_task_id), '{}') from ops.task_dependencies d where d.task_id=t.id) as depends_on
     from ops.tasks t left join ops.memberships mm on t.assignee_kind='membership' and mm.id=t.assignee_id
     left join ops.agent_identities ai on t.assignee_kind='agent' and ai.id=t.assignee_id
     where t.project_id=$1 order by t.created_at, t.origin_ref nulls last`, [projectId]);
  const { items, groups, approvedVersion } = await itemMeta(ctx.db, projectId);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const view = tasks.map((t) => {
    const prereqs = t.depends_on.map((id) => byId.get(id)).filter((x): x is TaskRow => Boolean(x)).map((x) => ({ id: x.id, title: x.title, status: x.status }));
    const waitingFor = prereqs.filter((x) => x.status !== 'done');
    const meta = t.origin === 'milestone' && t.origin_ref ? items.get(t.origin_ref) : undefined;
    return {
      id: t.id, title: t.title, status: t.status, version: t.version, due_at: t.due_at, assignee_name: t.assignee_name, key: t.origin === 'milestone' ? t.origin_ref : null,
      dependsOn: prereqs, waitingFor, blocked: OPEN(t.status) && (t.status === 'blocked' || waitingFor.length > 0),
      overdue: OPEN(t.status) && Boolean(t.due_at && new Date(t.due_at).getTime() < now.getTime()),
      milestone: meta?.milestone ?? null, role: meta?.role ?? null, capabilities: meta?.capabilities ?? [], catalogCode: meta?.catalogCode ?? null, sourceId: meta?.sourceId ?? null, gate: meta?.gate ?? [],
    };
  });
  // Milestones: the generated groups, else one per legacy plan milestone.
  const legacy = groups.length ? [] : await many<{ key: string; title: string; due_at: Date | null }>(ctx.db,
    `select m.key, m.title, m.due_at from ops.plan_milestones m join ops.plan_versions v on v.id=m.plan_version_id where v.project_id=$1 and v.status='approved' order by m.key`, [projectId]);
  const msDefs = groups.length ? groups : legacy.map((l) => ({ key: l.key, title: l.title, items: [l.key] }));
  const milestones = msDefs.map((g) => {
    const ts = view.filter((t) => t.key && g.items.includes(t.key) && t.status !== 'cancelled');
    const done = ts.filter((t) => t.status === 'done').length;
    const due = ts.map((t) => t.due_at).filter(Boolean).map((d) => new Date(d!).getTime());
    return { key: g.key, title: g.title, total: ts.length, done, progress: pct(done, ts.length), due_at: due.length ? new Date(Math.max(...due)).toISOString() : null, tasks: ts.map((t) => t.id) };
  });
  const counted = view.filter((t) => t.status !== 'cancelled');
  const done = counted.filter((t) => t.status === 'done').length;
  // Gates: owner approvals that belong to this project, for the timeline.
  const gates = await many<{ id: string; kind: string; status: string; subject_type: string; subject_id: string; requested_at: Date; decided_at: Date | null; label: string | null }>(ctx.db,
    `select a.id, a.kind, a.status, a.subject_type, a.subject_id, a.requested_at, a.decided_at,
        case a.subject_type when 'plan_version' then 'Plan revision ' || pv.version
                            when 'artifact_version' then 'Release: ' || ar.title || ' v' || av.version
                            when 'workflow_run' then 'Agent run: ' || ci.code end as label
       from ops.approvals a
       left join ops.plan_versions pv on a.subject_type='plan_version' and pv.id=a.subject_id
       left join ops.artifact_versions av on a.subject_type='artifact_version' and av.id=a.subject_id
       left join ops.artifacts ar on ar.id=av.artifact_id
       left join ops.workflow_runs wr on a.subject_type='workflow_run' and wr.id=a.subject_id
       left join ops.catalog_items ci on ci.id=wr.catalog_item_id
      where a.organization_id=$1 and (pv.project_id=$2 or ar.project_id=$2 or wr.project_id=$2)
      order by a.requested_at`, [m.organizationId, projectId]);
  const timeline = [
    ...gates.map((g) => ({ at: (g.decided_at ?? g.requested_at) as Date | string, kind: 'gate' as const, title: g.label ?? g.kind, status: g.status, ref: g.id })),
    ...milestones.filter((x) => x.due_at).map((x) => ({ at: x.due_at as Date | string, kind: 'milestone' as const, title: x.title, status: x.total && x.done === x.total ? 'done' : `${x.progress}%`, ref: x.key })),
    ...view.filter((t) => t.gate.length).map((t) => ({ at: (t.due_at ?? null) as Date | string | null, kind: 'task_gate' as const, title: `${t.title}: ${t.gate.join('; ')}`, status: t.status, ref: t.id })),
  ].sort((a, b) => (a.at ? new Date(a.at).getTime() : Infinity) - (b.at ? new Date(b.at).getTime() : Infinity));
  return {
    asOf: now.toISOString(),
    approvedVersion,
    progress: { total: counted.length, done, percent: pct(done, counted.length) },
    milestones,
    tasks: view,
    gates,
    timeline,
    health: computeHealth(view.map((t) => ({ ...t, waitingFor: t.waitingFor })), now),
    canGenerate: m.role === 'owner' || m.role === 'manager',
  };
}

