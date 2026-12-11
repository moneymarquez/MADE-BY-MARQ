import type { Queryable } from './db';
import { many, one, tx } from './db';
import type { Ctx, MembershipRef } from './context';
import { clientScope, internal } from './authz';
import { audit } from './audit';
import { conflict, denied, invalid, notFound } from './errors';
import { contentHash } from './crypto';
import { projectScope } from './delivery';
import { warRoomNote } from './onboarding-flow';
import { deliveryView } from './delivery-targets';

// Studio (master brief §7, §8; W2). Read models over the ONE shared task
// queue (ops.tasks): no second task list, no stored progress. Every figure
// is counted here from rows; when there is nothing to count the answer is
// null and the screen says "Not available" with the reason.
//
// Department of a task: ops.task_department(t) (migration 0029): explicit
// tasks.department, else the generated plan item's role, the catalog item's
// department, or the assigned agent's role folder. Null stays null.

export const DEPARTMENTS = [
  { key: 'design', label: 'Design' },
  { key: 'marketing', label: 'Marketing' },
  { key: 'seo', label: 'SEO' },
  { key: 'backend', label: 'Backend' },
  { key: 'automation', label: 'Automation' },
] as const;
export type Department = (typeof DEPARTMENTS)[number]['key'];
export const DEPT_KEYS = DEPARTMENTS.map((d) => d.key) as unknown as readonly [Department, ...Department[]];
const deptLabel = (k: string | null) => DEPARTMENTS.find((d) => d.key === k)?.label ?? 'No department';

export interface TaskRow {
  id: string; project_id: string; client_id: string; title: string; description: string; status: string; due_at: Date | null; updated_at: Date; version: number;
  assignee_kind: string | null; assignee_id: string | null; assignee_name: string | null; origin: string; origin_ref: string | null;
  evidence_required: boolean; evidence_count: number; department: Department | null; depends_on: string[]; takeover_id: string | null;
  run_status: string | null; run_mode: string | null;
}

const TASK_SQL = `
  select t.id, t.project_id, t.client_id, t.title, t.description, t.status, t.due_at, t.updated_at, t.version, t.assignee_kind, t.assignee_id,
         coalesce(mm.display_name, mm.email, ai.name) as assignee_name, t.origin, t.origin_ref, t.evidence_required,
         jsonb_array_length(t.evidence)::int as evidence_count, ops.task_department(t) as department,
         coalesce((select array_agg(d.depends_on_task_id::text) from ops.task_dependencies d where d.task_id=t.id), '{}') as depends_on,
         (select jt.id from ops.job_takeovers jt where jt.task_id=t.id and jt.status='active') as takeover_id,
         (select wr.status from ops.workflow_runs wr where wr.task_id=t.id and wr.status not in ('done','cancelled') order by wr.created_at desc limit 1) as run_status,
         (select wr.mode from ops.workflow_runs wr where wr.task_id=t.id and wr.status not in ('done','cancelled') order by wr.created_at desc limit 1) as run_mode
    from ops.tasks t
    left join ops.memberships mm on t.assignee_kind='membership' and mm.id=t.assignee_id
    left join ops.agent_identities ai on t.assignee_kind='agent' and ai.id=t.assignee_id`;

async function projectTasks(q: Queryable, orgId: string, projectIds: string[]): Promise<TaskRow[]> {
  if (!projectIds.length) return [];
  return many<TaskRow>(q, `${TASK_SQL} where t.organization_id=$1 and t.project_id = any($2::uuid[]) and t.status <> 'cancelled' order by t.due_at nulls last, t.created_at`, [orgId, projectIds]);
}

const OPEN = (s: string) => s !== 'done' && s !== 'cancelled';
const CURRENT = (s: string) => s === 'in_progress' || s === 'in_review';
const WAITING = (s: string) => s === 'todo' || s === 'blocked';

function progressOf(tasks: TaskRow[]) {
  const total = tasks.length;
  const done = tasks.filter((t) => t.status === 'done').length;
  const verified = tasks.filter((t) => t.status === 'done' && (!t.evidence_required || t.evidence_count > 0)).length;
  return { done, total, verified, percent: total ? Math.round((done / total) * 100) : null };
}

const brief = (t: TaskRow) => ({ id: t.id, title: t.title, status: t.status });

function departmentsOf(tasks: TaskRow[]) {
  return DEPARTMENTS.map((d) => {
    const mine = tasks.filter((t) => t.department === d.key);
    const p = progressOf(mine);
    return {
      key: d.key, label: d.label, total: mine.length, percent: p.percent,
      completed: mine.filter((t) => t.status === 'done').map(brief),
      current: mine.filter((t) => CURRENT(t.status)).map(brief),
      waiting: mine.filter((t) => WAITING(t.status)).map(brief),
      working: mine.some((t) => CURRENT(t.status)),
    };
  });
}

interface Attention { kind: string; title: string; support: string; taskId?: string; href?: string; department: string | null }

function attentionOf(tasks: TaskRow[], byId: Map<string, TaskRow>): Attention[] {
  const out: Attention[] = [];
  for (const t of tasks) {
    const dept = deptLabel(t.department);
    if (t.takeover_id) out.push({ kind: 'takeover', title: t.title, support: `${dept} · You took this job over`, taskId: t.id, department: t.department });
    else if (t.status === 'in_review') out.push({ kind: 'review', title: t.title, support: `${dept} · Ready for your review`, taskId: t.id, department: t.department });
    else if (t.status === 'blocked') {
      const waits = t.depends_on.map((id) => byId.get(id)).filter((x): x is TaskRow => Boolean(x && OPEN(x.status)));
      out.push({ kind: 'blocked', title: t.title, support: `${dept} · ${waits.length ? `Waiting for ${waits.map((w) => w.title).join(', ')}` : 'Blocked'}`, taskId: t.id, department: t.department });
    } else if (t.run_status === 'awaiting_approval') out.push({ kind: 'approval', title: t.title, support: `${dept} · Agent run waits for your approval`, taskId: t.id, department: t.department });
  }
  return out;
}

async function currentMilestones(q: Queryable, orgId: string, projectIds: string[]) {
  if (!projectIds.length) return new Map<string, { key: string; title: string; dueAt: Date | null } | null>();
  const rows = await many<{ project_id: string; key: string; title: string; due_at: Date | null; task_status: string | null }>(q,
    `select pv.project_id, m.key, m.title, m.due_at,
            (select t.status from ops.tasks t where t.project_id=pv.project_id and t.origin='milestone' and t.origin_ref=m.key limit 1) as task_status
       from ops.plan_versions pv join ops.plan_milestones m on m.plan_version_id=pv.id
      where pv.organization_id=$1 and pv.project_id = any($2::uuid[]) and pv.status='approved'
      order by pv.project_id, m.due_at nulls last, m.key`, [orgId, projectIds]);
  const out = new Map<string, { key: string; title: string; dueAt: Date | null } | null>();
  for (const id of projectIds) {
    const ms = rows.filter((r) => r.project_id === id);
    const cur = ms.find((r) => r.task_status !== 'done' && r.task_status !== 'cancelled');
    out.set(id, cur ? { key: cur.key, title: cur.title, dueAt: cur.due_at } : null);
  }
  return out;
}

interface ProjectRow { id: string; name: string; status: string; client_id: string; client_name: string; engagement_id: string; service: string; created_at: Date; activated_at: Date | null; plan_status: string | null }

async function visibleProjects(q: Queryable, m: MembershipRef, projectId?: string): Promise<ProjectRow[]> {
  const scope = clientScope(m, 'p.client_id', 3);
  return many<ProjectRow>(q, `select p.id, p.name, p.status, p.client_id, c.name as client_name, p.engagement_id, e.title as service, p.created_at,
        (select a.created_at from ops.project_activations a where a.project_id=p.id) as activated_at,
        (select v.status from ops.plan_versions v where v.project_id=p.id order by (v.status='approved') desc, v.version desc limit 1) as plan_status
       from ops.projects p join ops.clients c on c.id=p.client_id join ops.engagements e on e.id=p.engagement_id
      where p.organization_id=$1 and ($2::uuid is null or p.id=$2) and ${scope.sql} order by p.created_at desc limit 200`, [m.organizationId, projectId ?? null, ...scope.params]);
}

/** /app/studio: every project the member may see, each with progress,
 *  current milestone, working departments, attention and per-department
 *  completed/current/waiting (counted from tasks). */
export async function studioOverview(ctx: Ctx) {
  const m = internal(ctx);
  const projects = await visibleProjects(ctx.db, m);
  const ids = projects.map((p) => p.id);
  const [tasks, ms] = await Promise.all([projectTasks(ctx.db, m.organizationId, ids), currentMilestones(ctx.db, m.organizationId, ids)]);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return {
    departments: DEPARTMENTS,
    projects: projects.map((p) => {
      const mine = tasks.filter((t) => t.project_id === p.id);
      const depts = departmentsOf(mine);
      const attention = attentionOf(mine, byId);
      return {
        id: p.id, name: p.name, clientId: p.client_id, clientName: p.client_name, service: p.service, status: p.status,
        activated: Boolean(p.activated_at), activatedAt: p.activated_at,
        progress: progressOf(mine), currentMilestone: ms.get(p.id) ?? null, planStatus: p.plan_status,
        working: depts.filter((d) => d.working).length,
        departments: depts.map((d) => ({ key: d.key, label: d.label, total: d.total, completed: d.completed.length, current: d.current.length, waiting: d.waiting.length, percent: d.percent })),
        unassignedDepartment: mine.filter((t) => !t.department).length,
        attention: attention.slice(0, 3), attentionCount: attention.length,
      };
    }),
  };
}

/** The client project page (spacing-corrected design): header figures,
 *  "Needs your attention" rows, department progress and the workspace. */
export async function projectPage(ctx: Ctx, projectId: string) {
  const { m } = await projectScope(ctx.db, ctx, projectId);
  const [p] = await visibleProjects(ctx.db, m, projectId);
  if (!p) throw notFound('project');
  const [tasks, ms, gm, runs, artifacts, service] = await Promise.all([
    projectTasks(ctx.db, m.organizationId, [projectId]),
    currentMilestones(ctx.db, m.organizationId, [projectId]),
    one<{ agent_id: string; war_room_thread_id: string | null; status: string; name: string }>(ctx.db,
      `select g.agent_id, g.war_room_thread_id, a.status, a.name from ops.growth_managers g join ops.agent_identities a on a.id=g.agent_id where g.organization_id=$1 and g.project_id=$2`, [m.organizationId, projectId]),
    one<{ n: number }>(ctx.db, `select count(*)::int n from ops.workflow_runs where organization_id=$1 and project_id=$2`, [m.organizationId, projectId]),
    one<{ n: number; review: number }>(ctx.db, `select count(*)::int n, count(*) filter (where av.status='in_review')::int review from ops.artifacts a left join lateral (select status from ops.artifact_versions v where v.artifact_id=a.id order by v.version desc limit 1) av on true where a.organization_id=$1 and a.project_id=$2`, [m.organizationId, projectId]),
    one<{ status: string }>(ctx.db, `select status from ops.service_plans where organization_id=$1 and project_id=$2 order by created_at desc limit 1`, [m.organizationId, projectId]),
  ]);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const depts = departmentsOf(tasks);
  const pending = await many<{ id: string; kind: string; subject_type: string; requested_at: Date }>(ctx.db,
    `select a.id, a.kind, a.subject_type, a.requested_at from ops.approvals a where a.organization_id=$1 and a.status='pending' and (
        a.subject_id in (select id from ops.plan_versions where project_id=$2)
     or a.subject_id in (select v.id from ops.artifact_versions v join ops.artifacts ar on ar.id=v.artifact_id where ar.project_id=$2)
     or a.subject_id in (select id from ops.workflow_runs where project_id=$2)) order by a.requested_at`, [m.organizationId, projectId]);
  const attention = [
    ...pending.map((a) => ({ kind: 'approval', title: `Approve ${a.kind.replace(/_/g, ' ')}`, support: `Waiting since ${new Date(a.requested_at).toISOString().slice(0, 10)}`, href: '/app/overview/inbox', department: null })),
    ...attentionOf(tasks, byId),
  ];
  return {
    project: { id: p.id, name: p.name, clientId: p.client_id, clientName: p.client_name, engagementId: p.engagement_id, service: p.service, status: p.status, createdAt: p.created_at, activatedAt: p.activated_at, planStatus: p.plan_status },
    progress: progressOf(tasks),
    currentMilestone: ms.get(projectId) ?? null,
    working: depts.filter((d) => d.working).length,
    departments: depts,
    unassignedDepartment: tasks.filter((t) => !t.department).map(brief),
    attention,
    growthManager: gm ? { agentId: gm.agent_id, name: gm.name, status: gm.status, warRoomThreadId: gm.war_room_thread_id } : null,
    workspace: {
      taskDeskRuns: runs?.n ?? 0,
      deliverables: artifacts?.n ?? 0, deliverablesInReview: artifacts?.review ?? 0,
      serviceStatus: service?.status ?? null,
    },
    canTakeOver: m.role === 'owner',
    canSetDepartment: m.role === 'owner' || m.role === 'manager',
  };
}

/** One department inside one project (the workspace row's scoped view). */
export async function projectDepartment(ctx: Ctx, projectId: string, dept: Department) {
  const { m } = await projectScope(ctx.db, ctx, projectId);
  const [p] = await visibleProjects(ctx.db, m, projectId);
  if (!p) throw notFound('project');
  const tasks = (await projectTasks(ctx.db, m.organizationId, [projectId])).filter((t) => t.department === dept);
  return { project: { id: p.id, name: p.name, clientName: p.client_name }, department: { key: dept, label: deptLabel(dept) }, progress: progressOf(tasks), tasks: tasks.map(shapeTask), canTakeOver: m.role === 'owner' };
}

const shapeTask = (t: TaskRow) => ({
  id: t.id, projectId: t.project_id, title: t.title, status: t.status, dueAt: t.due_at, updatedAt: t.updated_at, version: t.version, department: t.department,
  assignee: t.assignee_id ? { kind: t.assignee_kind, name: t.assignee_name } : null, takeoverId: t.takeover_id, run: t.run_status ? { status: t.run_status, mode: t.run_mode } : null,
  evidenceRequired: t.evidence_required, evidenceCount: t.evidence_count,
});

/** /app/studio/<dept>: every client job of one department in scope. The
 *  bar counts client projects by state: review (something in review),
 *  building (open work), monitoring (all done, service plan active). */
export async function departmentDashboard(ctx: Ctx, dept: Department, f: { status?: 'building' | 'review' | 'blocked' | 'done'; clientId?: string }) {
  const m = internal(ctx);
  const projects = await visibleProjects(ctx.db, m);
  const all = (await projectTasks(ctx.db, m.organizationId, projects.map((p) => p.id))).filter((t) => t.department === dept);
  const services = projects.length ? await many<{ project_id: string }>(ctx.db, `select distinct project_id from ops.service_plans where organization_id=$1 and status='active' and project_id = any($2::uuid[])`, [m.organizationId, projects.map((p) => p.id)]) : [];
  const monitored = new Set(services.map((s) => s.project_id));
  const pmap = new Map(projects.map((p) => [p.id, p]));
  const clients = projects.filter((p) => all.some((t) => t.project_id === p.id)).map((p) => {
    const mine = all.filter((t) => t.project_id === p.id);
    const state = mine.some((t) => t.status === 'in_review') ? 'review' : mine.some((t) => OPEN(t.status)) ? 'building' : monitored.has(p.id) ? 'monitoring' : 'complete';
    return { projectId: p.id, projectName: p.name, clientId: p.client_id, clientName: p.client_name, state, progress: progressOf(mine) };
  });
  const segments = (['building', 'review', 'monitoring', 'complete'] as const).map((k) => ({ key: k, count: clients.filter((c) => c.state === k).length }));
  const since = new Date(ctx.now().getTime() - 30 * 86_400_000);
  const byId = new Map(all.map((t) => [t.id, t]));
  const matches = (t: TaskRow) => (!f.clientId || t.client_id === f.clientId) && (!f.status
    || (f.status === 'building' && (t.status === 'todo' || t.status === 'in_progress'))
    || (f.status === 'review' && t.status === 'in_review') || (f.status === 'blocked' && t.status === 'blocked') || (f.status === 'done' && t.status === 'done'));
  const withProject = (t: TaskRow) => ({ ...shapeTask(t), projectName: pmap.get(t.project_id)?.name ?? '', clientName: pmap.get(t.project_id)?.client_name ?? '' });
  return {
    department: { key: dept, label: deptLabel(dept) },
    totals: { jobs: all.length, open: all.filter((t) => OPEN(t.status)).length, resolved: all.filter((t) => t.status === 'done').length, resolved30: all.filter((t) => t.status === 'done' && new Date(t.updated_at) >= since).length },
    segments,
    clients,
    attention: attentionOf(all, byId).map((a) => { const pid = a.taskId ? byId.get(a.taskId)!.project_id : null; return { ...a, projectId: pid, clientName: pid ? pmap.get(pid)?.client_name ?? '' : '' }; }),
    activity: [...all].sort((a, b) => +new Date(b.updated_at) - +new Date(a.updated_at)).slice(0, 8).map(withProject),
    production: all.filter(matches).map(withProject),
    filterClients: projects.filter((p) => all.some((t) => t.project_id === p.id)).map((p) => ({ id: p.client_id, name: p.client_name })),
    unassignedDepartment: (await projectTasks(ctx.db, m.organizationId, projects.map((p) => p.id))).filter((t) => !t.department && OPEN(t.status)).length,
  };
}

/** Owner or manager sets a task's department explicitly. */
export async function setTaskDepartment(ctx: Ctx, taskId: string, department: Department | null) {
  return tx(ctx.db, async (c) => {
    const t = await one<{ project_id: string }>(c, `select project_id from ops.tasks where id=$1 for update`, [taskId]);
    if (!t) throw notFound('task');
    const { m } = await projectScope(c, ctx, t.project_id);
    if (m.role !== 'owner' && m.role !== 'manager') throw denied('Only an owner or manager sets a department.');
    await c.query(`update ops.tasks set department=$2, version=version+1, updated_at=now() where id=$1`, [taskId, department]);
    await audit(c, ctx, { action: 'task.department', subjectType: 'task', subjectId: taskId, outcome: 'succeeded', metadata: { department } });
    return { ok: true };
  });
}

// ── Owner takeover ──────────────────────────────────────────────────────
interface TakeoverRow { id: string; organization_id: string; client_id: string; project_id: string; task_id: string; status: string; snapshot: Record<string, unknown>; paused_runs: Array<{ id: string; status: string }>; edits: unknown[]; version: number; reason: string }

async function ownerOnly(ctx: Ctx, m: MembershipRef, action: string, subjectId: string) {
  if (m.role !== 'owner') {
    await audit(ctx.db, ctx, { action, subjectType: 'task', subjectId, outcome: 'denied', metadata: { reason: 'not_owner', role: m.role } });
    throw denied('Only the owner takes over a job.', 'owner_only');
  }
}

/** Inspect + pause: the owner takes a job over. The task as it was is kept
 *  as a snapshot (the preserved version); open agent runs on it are paused
 *  ('blocked'); the owner becomes the assignee. Nothing is deleted. */
export async function takeOver(ctx: Ctx, taskId: string, i: { reason: string }) {
  return tx(ctx.db, async (c) => {
    const t = await one<{ id: string; project_id: string; client_id: string; title: string; description: string; status: string; assignee_kind: string | null; assignee_id: string | null; evidence: unknown[]; version: number; due_at: Date | null; organization_id: string }>(c,
      `select * from ops.tasks where id=$1 for update`, [taskId]);
    if (!t) throw notFound('task');
    const { m } = await projectScope(c, ctx, t.project_id);
    await ownerOnly(ctx, m, 'job.takeover', taskId);
    if (!OPEN(t.status)) throw conflict('closed', `This job is ${t.status}; there is nothing to take over.`);
    const active = await one(c, `select 1 from ops.job_takeovers where task_id=$1 and status='active'`, [taskId]);
    if (active) throw conflict('already_taken_over', 'You already took this job over. Return it first.');
    const runs = await many<{ id: string; status: string }>(c, `select id, status from ops.workflow_runs where organization_id=$1 and task_id=$2 and mode='ai_agent' and status in ('requested','in_progress','awaiting_approval') for update`, [t.organization_id, taskId]);
    for (const r of runs) await c.query(`update ops.workflow_runs set status='blocked', version=version+1, updated_at=now() where id=$1`, [r.id]);
    const snapshot = { title: t.title, description: t.description, status: t.status, assigneeKind: t.assignee_kind, assigneeId: t.assignee_id, evidence: t.evidence, version: t.version, dueAt: t.due_at };
    await c.query(`update ops.tasks set assignee_kind='membership', assignee_id=$2, version=version+1, updated_at=now() where id=$1`, [taskId, m.id]);
    const row = (await one<{ id: string }>(c, `insert into ops.job_takeovers (organization_id, client_id, project_id, task_id, taken_by, reason, snapshot, paused_runs)
        values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`, [t.organization_id, t.client_id, t.project_id, taskId, m.id, i.reason.trim(), JSON.stringify(snapshot), JSON.stringify(runs)]))!;
    await warRoomNote(c, t.organization_id, t.project_id, `The owner took over “${t.title}”${runs.length ? ` and paused ${runs.length} agent run(s)` : ''}. Reason: ${i.reason.trim()}`, `takeover:${row.id}`);
    await audit(c, ctx, { action: 'job.takeover', subjectType: 'task', subjectId: taskId, outcome: 'succeeded', scope: { project_id: t.project_id }, metadata: { pausedRuns: runs.length } });
    return { takeoverId: row.id, pausedRuns: runs.length };
  });
}

async function loadTakeover(c: Queryable, ctx: Ctx, id: string, lock = false) {
  const tk = await one<TakeoverRow>(c, `select * from ops.job_takeovers where id=$1${lock ? ' for update' : ''}`, [id]);
  if (!tk) throw notFound('takeover');
  const { m } = await projectScope(c as never, ctx, tk.project_id);
  if (tk.organization_id !== m.organizationId) throw notFound('takeover');
  return { tk, m };
}

export async function takeoverView(ctx: Ctx, id: string) {
  const { tk, m } = await loadTakeover(ctx.db, ctx, id);
  const task = await one(ctx.db, `select id, title, description, status, version, evidence from ops.tasks where id=$1`, [tk.task_id]);
  const lessons = await many(ctx.db, `select id, scope, department, body, status, created_at from ops.studio_lessons where organization_id=$1 and takeover_id=$2 order by created_at`, [m.organizationId, id]);
  return { id: tk.id, status: tk.status, reason: tk.reason, snapshot: tk.snapshot, pausedRuns: tk.paused_runs, edits: tk.edits, version: tk.version, task, lessons, canEdit: m.role === 'owner' && tk.status === 'active' };
}

/** Manual edit while taken over. Optimistic on the task version. */
export async function editTakenOver(ctx: Ctx, id: string, i: { title?: string; description?: string; expectedVersion: number; why: string }) {
  if (i.title === undefined && i.description === undefined) throw invalid('Change the title or the instructions.');
  return tx(ctx.db, async (c) => {
    const { tk, m } = await loadTakeover(c, ctx, id, true);
    await ownerOnly(ctx, m, 'job.edit', tk.task_id);
    if (tk.status !== 'active') throw conflict('returned', 'This job was already returned.');
    const t = (await one<{ title: string; description: string; version: number }>(c, `select title, description, version from ops.tasks where id=$1 for update`, [tk.task_id]))!;
    if (t.version !== i.expectedVersion) throw conflict('stale', 'This job changed; reload and try again.', { current: t.version });
    const next = { title: i.title?.trim() ?? t.title, description: i.description ?? t.description };
    await c.query(`update ops.tasks set title=$2, description=$3, version=version+1, updated_at=now() where id=$1`, [tk.task_id, next.title, next.description]);
    const edit = { at: ctx.now().toISOString(), by: m.id, why: i.why.trim(), fields: Object.keys(i).filter((k) => k === 'title' || k === 'description'), beforeHash: contentHash({ title: t.title, description: t.description }), afterHash: contentHash(next) };
    await c.query(`update ops.job_takeovers set edits = edits || $2::jsonb, version=version+1 where id=$1`, [id, JSON.stringify([edit])]);
    await audit(c, ctx, { action: 'job.edit', subjectType: 'task', subjectId: tk.task_id, outcome: 'succeeded', metadata: { fields: edit.fields } });
    return { ok: true, taskVersion: t.version + 1 };
  });
}

/** Return to the agent. The owner's edits stay (title, instructions, status
 *  and evidence are not touched); the previous assignee comes back only if
 *  the owner is still the assignee; paused runs resume their prior status. */
export async function returnJob(ctx: Ctx, id: string, i: { note: string }) {
  return tx(ctx.db, async (c) => {
    const { tk, m } = await loadTakeover(c, ctx, id, true);
    await ownerOnly(ctx, m, 'job.return', tk.task_id);
    await c.query(`select id from ops.job_takeovers where id=$1 for update`, [id]);
    const fresh = (await one<{ status: string }>(c, `select status from ops.job_takeovers where id=$1`, [id]))!;
    if (fresh.status !== 'active') throw conflict('returned', 'This job was already returned.');
    const t = (await one<{ assignee_kind: string | null; assignee_id: string | null; title: string }>(c, `select assignee_kind, assignee_id, title from ops.tasks where id=$1 for update`, [tk.task_id]))!;
    const s = tk.snapshot as { assigneeKind: string | null; assigneeId: string | null };
    let restored = false;
    if (t.assignee_kind === 'membership' && t.assignee_id === m.id) {
      await c.query(`update ops.tasks set assignee_kind=$2, assignee_id=$3, version=version+1, updated_at=now() where id=$1`, [tk.task_id, s.assigneeKind, s.assigneeId]);
      restored = true;
    }
    let resumed = 0;
    for (const r of tk.paused_runs) {
      const u = await c.query(`update ops.workflow_runs set status=$2, version=version+1, updated_at=now() where id=$1 and status='blocked'`, [r.id, r.status]);
      resumed += u.rowCount ?? 0;
    }
    await c.query(`update ops.job_takeovers set status='returned', return_note=$2, returned_by=$3, returned_at=now(), version=version+1 where id=$1`, [id, i.note.trim(), m.id]);
    await warRoomNote(c, tk.organization_id, tk.project_id, `The owner returned “${t.title}”. ${i.note.trim()}`, `return:${id}`);
    await audit(c, ctx, { action: 'job.return', subjectType: 'task', subjectId: tk.task_id, outcome: 'succeeded', metadata: { restoredAssignee: restored, resumedRuns: resumed } });
    return { ok: true, restoredAssignee: restored, resumedRuns: resumed };
  });
}

/** A lesson from a takeover, scoped to the client, the department or the
 *  agency. It waits for Academy review; nothing promotes it here. */
export async function saveLesson(ctx: Ctx, takeoverId: string, i: { scope: 'client' | 'department' | 'agency'; body: string }) {
  return tx(ctx.db, async (c) => {
    const { tk, m } = await loadTakeover(c, ctx, takeoverId, true);
    await ownerOnly(ctx, m, 'lesson.create', tk.task_id);
    let department: string | null = null;
    if (i.scope === 'department') {
      department = (await one<{ d: string | null }>(c, `select ops.task_department(t) as d from ops.tasks t where t.id=$1`, [tk.task_id]))?.d ?? null;
      if (!department) throw conflict('no_department', 'Set the job’s department before saving a department lesson.');
    }
    const r = (await one<{ id: string }>(c, `insert into ops.studio_lessons (organization_id, scope, client_id, department, takeover_id, task_id, body, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [m.organizationId, i.scope, i.scope === 'client' ? tk.client_id : null, department, takeoverId, tk.task_id, i.body.trim(), m.id]))!;
    await audit(c, ctx, { action: 'lesson.create', subjectType: 'studio_lesson', subjectId: r.id, outcome: 'succeeded', metadata: { scope: i.scope } });
    return { id: r.id, status: 'in_review' };
  });
}

export async function lessons(ctx: Ctx) {
  const m = internal(ctx);
  if (m.role === 'staff') throw denied('Lessons are reviewed by the owner and managers.');
  return many(ctx.db, `select l.id, l.scope, l.department, l.body, l.status, l.created_at, c.name as client_name, t.title as task_title
      from ops.studio_lessons l left join ops.clients c on c.id=l.client_id left join ops.tasks t on t.id=l.task_id
     where l.organization_id=$1 order by l.created_at desc limit 100`, [m.organizationId]);
}

export async function addTaskNote(ctx: Ctx, taskId: string, body: string) {
  return tx(ctx.db, async (c) => {
    const t = await one<{ project_id: string; organization_id: string }>(c, `select project_id, organization_id from ops.tasks where id=$1`, [taskId]);
    if (!t) throw notFound('task');
    const { m } = await projectScope(c, ctx, t.project_id);
    const r = (await one<{ id: string }>(c, `insert into ops.studio_task_notes (organization_id, project_id, task_id, body, author_membership_id) values ($1,$2,$3,$4,$5) returning id`, [m.organizationId, t.project_id, taskId, body.trim(), m.id]))!;
    await audit(c, ctx, { action: 'task.note', subjectType: 'task', subjectId: taskId, outcome: 'succeeded' });
    return r;
  });
}

// ── Scaling Map: four views ─────────────────────────────────────────────
/** Roadmap, Live execution, Dependencies and War Room for one project,
 *  from the approved (or latest) plan, the real tasks and their
 *  dependencies, and the project's War Room thread. */
export async function projectMap(ctx: Ctx, projectId: string) {
  const { m } = await projectScope(ctx.db, ctx, projectId);
  const [p] = await visibleProjects(ctx.db, m, projectId);
  if (!p) throw notFound('project');
  const tasks = await projectTasks(ctx.db, m.organizationId, [projectId]);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const plan = await one<{ id: string; version: number; status: string; objectives: string[]; targets: Array<{ kpi: string; from?: number | null; to: number; by?: string | null }>; strategy: string | null; approved_at: Date | null }>(ctx.db,
    `select id, version, status, objectives, targets, strategy, approved_at from ops.plan_versions where organization_id=$1 and project_id=$2 order by (status='approved') desc, version desc limit 1`, [m.organizationId, projectId]);
  const milestones = plan ? await many<{ key: string; title: string; due_at: Date | null; depends_on: string[] }>(ctx.db,
    `select key, title, due_at, depends_on from ops.plan_milestones where organization_id=$1 and plan_version_id=$2 order by due_at nulls last, key`, [m.organizationId, plan.id]) : [];
  const resources = await one<Record<string, string | null>>(ctx.db, `select
      (select id::text from ops.business_plan_versions where engagement_id=$1 order by version desc limit 1) as business_plan,
      (select id::text from ops.questionnaire_submissions where engagement_id=$1 and status='submitted' order by submitted_at desc limit 1) as questionnaire,
      (select id::text from ops.proposal_versions where engagement_id=$1 and status='accepted' order by version desc limit 1) as proposal,
      (select id::text from ops.agreement_versions where engagement_id=$1 and status in ('client_signed','countersigned') order by version desc limit 1) as agreement`, [p.engagement_id]);
  const notes = tasks.length ? await many<{ task_id: string; body: string; created_at: Date; author: string | null }>(ctx.db,
    `select n.task_id, n.body, n.created_at, coalesce(mm.display_name, mm.email) as author from ops.studio_task_notes n left join ops.memberships mm on mm.id=n.author_membership_id
      where n.organization_id=$1 and n.project_id=$2 order by n.created_at desc limit 200`, [m.organizationId, projectId]) : [];

  // Dependents (transitive) for priority and blocker impact.
  const dependents = new Map<string, string[]>();
  for (const t of tasks) for (const d of t.depends_on) dependents.set(d, [...(dependents.get(d) ?? []), t.id]);
  const affected = (id: string) => {
    const seen = new Set<string>();
    const walk = (x: string) => { for (const y of dependents.get(x) ?? []) if (!seen.has(y)) { seen.add(y); walk(y); } };
    walk(id);
    return [...seen].map((x) => byId.get(x)!).filter((t) => t && OPEN(t.status));
  };
  const openPrereqs = (t: TaskRow) => t.depends_on.map((d) => byId.get(d)).filter((x): x is TaskRow => Boolean(x && OPEN(x.status)));
  const depth = new Map<string, number>();
  const depthOf = (t: TaskRow, stack = new Set<string>()): number => {
    if (depth.has(t.id)) return depth.get(t.id)!;
    if (stack.has(t.id)) return 0;
    stack.add(t.id);
    const d = t.depends_on.length ? 1 + Math.max(...t.depends_on.map((x) => (byId.get(x) ? depthOf(byId.get(x)!, stack) : 0))) : 0;
    depth.set(t.id, d);
    return d;
  };
  for (const t of tasks) depthOf(t);
  const p0 = progressOf(tasks);
  const msTask = (key: string) => tasks.find((t) => t.origin === 'milestone' && t.origin_ref === key) ?? null;
  const thread = await one<{ id: string }>(ctx.db, `select id from ops.ai_threads where organization_id=$1 and idempotency_key=$2`, [m.organizationId, `warroom:${projectId}`]);
  const messages = thread ? await many(ctx.db, `select id, author_kind, kind, body, created_at from ops.ai_messages where thread_id=$1 order by seq desc limit 50`, [thread.id]) : [];
  const participants = thread ? await many(ctx.db, `select tp.participant_kind as kind, case tp.participant_kind when 'agent' then a.name when 'membership' then coalesce(mm.display_name, mm.email) else 'Orchestrator' end as name, a.status
      from ops.ai_thread_participants tp left join ops.agent_identities a on tp.participant_kind='agent' and a.id=tp.participant_id
      left join ops.memberships mm on tp.participant_kind='membership' and mm.id=tp.participant_id where tp.thread_id=$1 order by tp.added_at`, [thread.id]) : [];
  const dates = tasks.map((t) => t.due_at).filter((d): d is Date => Boolean(d)).map((d) => +new Date(d));
  // MB-8.9: delivery targets with on-track / at-risk / late from the real tasks.
  const delivery = await deliveryView(ctx.db, ctx, m, p, tasks);
  return {
    header: {
      projectId: p.id, name: p.name, clientName: p.client_name, service: p.service, status: p.status, activatedAt: p.activated_at, createdAt: p.created_at,
      targetDate: dates.length ? new Date(Math.max(...dates)).toISOString() : null, progress: p0, delivery,
    },
    roadmap: {
      plan: plan ? { id: plan.id, version: plan.version, status: plan.status, objectives: plan.objectives ?? [], successMeasures: plan.targets ?? [], strategy: plan.strategy, approvedAt: plan.approved_at } : null,
      milestones: milestones.map((x) => {
        const t = msTask(x.key);
        return { key: x.key, title: x.title, dueAt: x.due_at, dependsOn: x.depends_on, task: t ? shapeTask(t) : null };
      }),
      otherWork: [...DEPARTMENTS.map((d) => ({ key: d.key as string, label: d.label as string, tasks: tasks.filter((t) => t.origin !== 'milestone' && t.department === d.key).map(shapeTask) })),
        { key: 'none', label: 'No department', tasks: tasks.filter((t) => t.origin !== 'milestone' && !t.department).map(shapeTask) }]
        .filter((g) => g.tasks.length),
      resources: resources ?? {},
    },
    live: tasks.filter((t) => OPEN(t.status)).map((t) => ({
      ...shapeTask(t),
      activity: t.takeover_id ? 'Owner took over' : t.run_status ? `Task Desk run ${t.run_status.replace(/_/g, ' ')}` : t.status === 'in_progress' ? `In progress${t.assignee_name ? ` with ${t.assignee_name}` : ''}` : t.status === 'in_review' ? 'Waiting for review' : t.status === 'blocked' ? 'Blocked' : openPrereqs(t).length ? `Waiting for ${openPrereqs(t).length} prerequisite(s)` : 'Ready to start',
      unlocks: affected(t.id).length,
      guidance: t.description,
      notes: notes.filter((n) => n.task_id === t.id).slice(0, 3),
    })).sort((a, b) => b.unlocks - a.unlocks || (a.dueAt ? +new Date(a.dueAt) : Infinity) - (b.dueAt ? +new Date(b.dueAt) : Infinity)),
    dependencies: {
      nodes: tasks.map((t) => ({ id: t.id, title: t.title, status: t.status, department: t.department, depth: depth.get(t.id) ?? 0, dependsOn: t.depends_on.filter((d) => byId.has(d)) })),
      blockers: tasks.filter((t) => OPEN(t.status) && affected(t.id).length && (t.status === 'blocked' || openPrereqs(t).length || t.status === 'todo'))
        .map((t) => ({ task: shapeTask(t), responsible: t.assignee_name, affected: affected(t.id).map((x) => ({ id: x.id, title: x.title })) })),
      independent: tasks.filter((t) => OPEN(t.status) && !openPrereqs(t).length && t.status !== 'blocked').map(shapeTask),
    },
    warRoom: {
      threadId: thread?.id ?? null,
      mode: 'efficient',
      participants,
      messages: messages.reverse(),
      note: thread ? 'Status notes are written by events (activation, takeover, return). No model is called.' : 'The War Room opens when the owner activates the project.',
    },
  };
}

// ── Growth Manager: Monitor & Improve ───────────────────────────────────
export async function growthView(ctx: Ctx, projectId: string) {
  const { m } = await projectScope(ctx.db, ctx, projectId);
  const gm = await one<{ id: string; agent_id: string; name: string; status: string; current_focus: string | null; last_review_at: Date | null; memory_refs: Record<string, string | null>; war_room_thread_id: string | null; created_at: Date }>(ctx.db,
    `select g.id, g.agent_id, a.name, a.status, g.current_focus, g.last_review_at, g.memory_refs, g.war_room_thread_id, g.created_at
       from ops.growth_managers g join ops.agent_identities a on a.id=g.agent_id where g.organization_id=$1 and g.project_id=$2`, [m.organizationId, projectId]);
  const project = (await one<{ client_id: string }>(ctx.db, `select client_id from ops.projects where id=$1`, [projectId]))!;
  const [issues, modules, recent] = await Promise.all([
    many<{ id: string; title: string; severity: string; created_at: Date }>(ctx.db, `select i.id, i.title, i.severity, i.created_at from ops.service_issues i join ops.service_plans s on s.id=i.service_plan_id
        where i.organization_id=$1 and s.project_id=$2 and i.status='open' order by i.created_at desc`, [m.organizationId, projectId]),
    many<{ status: string; n: number }>(ctx.db, `select status, count(*)::int n from ops.client_module_installations where organization_id=$1 and client_id=$2 group by status order by status`, [m.organizationId, project.client_id]),
    gm?.war_room_thread_id ? many(ctx.db, `select id, author_kind, body, created_at from ops.ai_messages where thread_id=$1 order by seq desc limit 5`, [gm.war_room_thread_id]) : Promise.resolve([]),
  ]);
  const na = (reason: string) => ({ available: false as const, reason });
  return {
    manager: gm ? { agentId: gm.agent_id, name: gm.name, status: gm.status, createdAt: gm.created_at, memory: Object.keys(gm.memory_refs ?? {}).filter((k) => gm.memory_refs[k]) } : null,
    lastReview: gm?.last_review_at ? { available: true, at: gm.last_review_at } : na('No review has run. The Growth Manager has no running model until it is certified and agent actions are allowed.'),
    currentFocus: gm?.current_focus ? { available: true, text: gm.current_focus } : na('No focus recorded yet.'),
    leads: na('No ad platform or analytics source is connected for this client, so qualified leads and cost per lead are not measured.'),
    health: [
      { key: 'website', label: 'Website', ...na('No uptime or performance monitor is connected.') },
      { key: 'marketing', label: 'Marketing', ...na('No ad account is connected.') },
      { key: 'seo', label: 'SEO', ...na('Search Console and Business Profile are not connected.') },
      { key: 'automation', label: 'Automation', ...(modules.length ? { available: true, detail: modules.map((x) => `${x.n} ${x.status}`).join(', ') } : na('No automation modules are installed for this client.')) },
      { key: 'crm', label: 'Service issues', ...(issues.length ? { available: true, detail: `${issues.length} open` } : { available: true, detail: 'None open' }) },
    ],
    opportunities: issues.map((i) => ({ id: i.id, title: i.title, severity: i.severity, openedAt: i.created_at, needsApproval: true })),
    coordination: recent,
  };
}
