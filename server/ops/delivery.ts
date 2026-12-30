import type { Tx } from './db';
import { seedPackageChecklist } from './sprint-offers';
import { one, many, tx } from './db';
import type { Ctx } from './context';
import { assertClientAccess, clientScope, internal } from './authz';
import { STAGES } from './lifecycle';
import { audit, emitEvent } from './audit';
import { conflict, denied, fromPg, invalid, notFound } from './errors';
import { projectReadiness, projectReadinessMany, type Requirement } from './readiness';
import { contentHash, sha256hex } from './crypto';
import { requestApproval } from './commercial';
import { createDeliveryDraft } from './deliveries';
import { TASK_CATALOG_CODE_SQL, itemDescription, type PlanItem } from './plan-generation';

// Projects, scaling plans, the shared human/agent task queue, Dispatch,
// artifacts, owner-approved releases and recurring service (D02, D03, E01).
// Data model adapted from Mastermind ScalingPlannerScreen/ScalingStart
// (baseline, targets, strategy, milestones) and schema_111 Dispatch
// (capture → triage → assign; members may only move status). ecodemarq
// Projects/BPO structures informed task evidence and review states.

export async function projectScope(c: Tx | Ctx['db'], ctx: Ctx, projectId: string) {
  const p = await one<{ id: string; organization_id: string; client_id: string; engagement_id: string; status: string }>(c, `select * from ops.projects where id=$1`, [projectId]);
  if (!p) throw notFound('project');
  const m = await assertClientAccess(ctx, c, p.client_id);
  return { p, m };
}

/** A qualified engagement creates exactly one project and its first plan
 *  version seeded from intake + the accepted proposal. Readiness is the one
 *  policy in readiness.ts (all four requirements, or an owner waiver for
 *  payment/countersign), checked under the engagement lock. Owner/manager
 *  only; staff never start projects. */
export async function createProject(ctx: Ctx, engagementId: string, name?: string) {
  try {
    return await tx(ctx.db, async (c) => {
      const e = await one<{ id: string; organization_id: string; client_id: string; title: string; stage: string }>(c, `select * from ops.engagements where id=$1 for update`, [engagementId]);
      if (!e) throw notFound('engagement');
      const m = await assertClientAccess(ctx, c, e.client_id);
      if (m.role !== 'owner' && m.role !== 'manager') {
        await audit(ctx.db, ctx, { action: 'project.create', subjectType: 'engagement', subjectId: engagementId, outcome: 'denied', metadata: { reason: 'role', role: m.role } });
        throw denied('Only an owner or manager can start a project.');
      }
      const existing = await one<{ id: string }>(c, `select id from ops.projects where engagement_id=$1`, [engagementId]);
      if (existing) return { id: existing.id, replayed: true };
      const r = await projectReadiness(c, m.organizationId, engagementId);
      if (!r.ready) {
        await audit(ctx.db, ctx, { action: 'project.create', subjectType: 'engagement', subjectId: engagementId, outcome: 'denied', metadata: { reason: 'not_ready', missing: r.missing } });
        throw conflict('not_ready', 'A project starts after an accepted proposal, a verified first payment, a countersigned agreement and completed onboarding (payment and countersign can be waived only by the owner).', { missing: r.missing });
      }
      const accepted = (await one<{ id: string; scope: string; total_minor: string; currency: string; options: Array<{ key: string; lines: Array<{ code: string }> }> | null; accepted_option: string | null }>(c, `select id, scope, total_minor, currency, options, accepted_option from ops.proposal_versions
                                 where engagement_id=$1 and status='accepted' and accepted_hash = content_hash and approved_hash = content_hash order by version desc limit 1`, [engagementId]))!;
      const p = (await one<{ id: string }>(c, `insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,$4,$5) returning id`,
        [m.organizationId, e.client_id, engagementId, name ?? e.title, m.id]))!;
      const intake = await one<{ id: string; answers: Record<string, string> }>(c, `select id, answers from ops.questionnaire_submissions where engagement_id=$1 and status='submitted' order by submitted_at desc limit 1`, [engagementId]);
      const baseline = intake ? { daily_customers: intake.answers.dailyCustomers ?? null, avg_ticket: intake.answers.avgTicket ?? null, bottleneck: intake.answers.bottleneck ?? null } : {};
      const content = { objectives: [], baseline, targets: [], strategy: accepted.scope, priorities: [], deliverables: [], budget: Number(accepted.total_minor), currency: accepted.currency, milestones: [] };
      await c.query(`insert into ops.plan_versions (organization_id, client_id, project_id, version, baseline, strategy, budget_minor, currency, provenance, content_hash, created_by, change_summary)
                     values ($1,$2,$3,1,$4,$5,$6,$7,$8,$9,$10,'Seeded from intake and accepted proposal')`,
        [m.organizationId, e.client_id, p.id, JSON.stringify(baseline), accepted.scope, accepted.total_minor, accepted.currency,
          JSON.stringify({ intake_submission_id: intake?.id ?? null, proposal_version_id: accepted.id }), contentHash(content), m.id]);
      // Sprint offers (Booking Boost, Acquisition System): the package
      // checklist, created here and only here, so exactly once.
      const codes = (accepted.options ?? []).find((o) => o.key === accepted.accepted_option)?.lines.map((l) => l.code) ?? [];
      const checklist = codes.length ? await seedPackageChecklist(c, { organizationId: m.organizationId, clientId: e.client_id, projectId: p.id, createdBy: m.id, codes }) : 0;
      await audit(c, ctx, { action: 'project.create', subjectType: 'project', subjectId: p.id, outcome: 'succeeded', scope: { engagement_id: engagementId }, ...(checklist ? { metadata: { package_checklist_tasks: checklist } } : {}) });
      await emitEvent(c, { organizationId: m.organizationId, name: 'project.created', dedupeKey: `project:${engagementId}`, engagementId, clientId: e.client_id });
      return { id: p.id, replayed: false };
    });
  } catch (err) {
    throw fromPg(err) ?? err;
  }
}

export interface PlanInput {
  basedOnVersion: number;
  objectives: string[];
  baseline: Record<string, unknown>;
  targets: Array<{ kpi: string; from?: number | null; to: number; by?: string | null }>;
  strategy: string;
  priorities: string[];
  deliverables: string[];
  budgetMinor?: number | null;
  milestones: Array<{ key: string; title: string; dueAt?: string | null; ownerMembershipId?: string | null; budgetMinor?: number | null; dependsOn?: string[] }>;
  changeSummary: string;
}

/** Every edit is a new revision based on a specific prior version. */
export async function revisePlan(ctx: Ctx, projectId: string, i: PlanInput) {
  const keys = new Set(i.milestones.map((x) => x.key));
  if (keys.size !== i.milestones.length) throw invalid('Milestone keys must be unique.');
  for (const ms of i.milestones) for (const d of ms.dependsOn ?? []) if (!keys.has(d) || d === ms.key) throw invalid(`Milestone "${ms.key}" depends on an unknown milestone.`);
  return tx(ctx.db, async (c) => {
    const { p, m } = await projectScope(c, ctx, projectId);
    const latest = (await one<{ id: string; version: number; currency: string | null; provenance: object }>(c, `select id, version, currency, provenance from ops.plan_versions where project_id=$1 order by version desc limit 1 for update`, [projectId]))!;
    if (latest.version !== i.basedOnVersion) throw conflict('stale', `The plan is now at revision ${latest.version}; reload before editing.`, { current: latest.version });
    const content = { ...i, basedOnVersion: undefined, changeSummary: undefined };
    const v = (await one<{ id: string }>(c,
      `insert into ops.plan_versions (organization_id, client_id, project_id, version, based_on_version_id, objectives, baseline, targets, strategy, priorities, deliverables, budget_minor, currency, provenance, content_hash, change_summary, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) returning id`,
      [m.organizationId, p.client_id, projectId, latest.version + 1, latest.id, JSON.stringify(i.objectives), JSON.stringify(i.baseline), JSON.stringify(i.targets), i.strategy,
        JSON.stringify(i.priorities), JSON.stringify(i.deliverables), i.budgetMinor ?? null, latest.currency, JSON.stringify({ ...latest.provenance, based_on: latest.version }), contentHash(content), i.changeSummary, m.id]))!;
    for (const ms of i.milestones) {
      await c.query(`insert into ops.plan_milestones (organization_id, plan_version_id, key, title, due_at, owner_membership_id, budget_minor, depends_on) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [m.organizationId, v.id, ms.key, ms.title, ms.dueAt ?? null, ms.ownerMembershipId ?? null, ms.budgetMinor ?? null, ms.dependsOn ?? []]);
    }
    await audit(c, ctx, { action: 'plan.revise', subjectType: 'plan_version', subjectId: v.id, outcome: 'succeeded', version: latest.version + 1 });
    return { id: v.id, version: latest.version + 1 };
  });
}

export async function submitPlan(ctx: Ctx, planVersionId: string) {
  return tx(ctx.db, async (c) => {
    const v = await one<{ project_id: string; status: string; content_hash: string; organization_id: string }>(c, `select project_id, status, content_hash, organization_id from ops.plan_versions where id=$1`, [planVersionId]);
    if (!v) throw notFound('plan');
    await projectScope(c, ctx, v.project_id);
    if (v.status !== 'draft') throw conflict('bad_state', `This revision is ${v.status}.`);
    await c.query(`update ops.plan_versions set status='submitted' where id=$1`, [planVersionId]);
    return requestApproval(c, ctx, { organizationId: v.organization_id, kind: 'plan', subjectType: 'plan_version', subjectId: planVersionId, subjectHash: v.content_hash });
  });
}

/** Called from the approval decision. Supersedes the prior approved plan
 *  and converts milestones to tasks EXACTLY ONCE per (project, key). */
export async function applyPlanApproval(c: Tx, ctx: Ctx, planVersionId: string, ownerId: string) {
  const v = (await one<{ id: string; project_id: string; organization_id: string; client_id: string; provenance: { generated?: { items?: Record<string, PlanItem> } } }>(c, `select * from ops.plan_versions where id=$1 for update`, [planVersionId]))!;
  // DEV-140: a generated item's role, capabilities and catalog code go on its task.
  const gen = v.provenance?.generated?.items ?? {};
  await c.query(`update ops.plan_versions set status='superseded' where project_id=$1 and status='approved'`, [v.project_id]);
  await c.query(`update ops.plan_versions set status='approved', approved_by=$2, approved_at=now() where id=$1`, [planVersionId, ownerId]);
  const ms = await many<{ key: string; title: string; due_at: Date | null; owner_membership_id: string | null; depends_on: string[] }>(c, `select * from ops.plan_milestones where plan_version_id=$1 order by key`, [planVersionId]);
  const ids = new Map<string, string>();
  for (const x of ms) {
    const ins = await one<{ id: string }>(c,
      `insert into ops.tasks (organization_id, client_id, project_id, title, description, origin, origin_ref, assignee_kind, assignee_id, due_at, created_by, created_by_kind)
       values ($1,$2,$3,$4,$10,'milestone',$5,$6,$7,$8,$9,'user')
       on conflict (organization_id, project_id, origin_ref) where origin='milestone' do nothing returning id`,
      [v.organization_id, v.client_id, v.project_id, x.title, x.key, x.owner_membership_id ? 'membership' : null, x.owner_membership_id, x.due_at, ownerId, gen[x.key] ? itemDescription(gen[x.key]) : '']);
    ids.set(x.key, ins?.id ?? (await one<{ id: string }>(c, `select id from ops.tasks where project_id=$1 and origin='milestone' and origin_ref=$2`, [v.project_id, x.key]))!.id);
  }
  for (const x of ms) for (const d of x.depends_on) {
    await c.query(`insert into ops.task_dependencies (organization_id, project_id, task_id, depends_on_task_id) values ($1,$2,$3,$4) on conflict do nothing`, [v.organization_id, v.project_id, ids.get(x.key), ids.get(d)]);
  }
  const e = (await one<{ engagement_id: string }>(c, `select engagement_id from ops.projects where id=$1`, [v.project_id]))!;
  await emitEvent(c, { organizationId: v.organization_id, name: 'plan.approved', dedupeKey: `plan.approved:${planVersionId}`, engagementId: e.engagement_id, clientId: v.client_id });
  void ctx;
  return { tasks: ids.size };
}

export async function planView(ctx: Ctx, projectId: string) {
  await projectScope(ctx.db, ctx, projectId);
  const versions = await many(ctx.db, `select v.*, (select coalesce(json_agg(m order by m.key), '[]') from ops.plan_milestones m where m.plan_version_id=v.id) as milestones from ops.plan_versions v where v.project_id=$1 order by v.version desc`, [projectId]);
  const linked = await many(ctx.db, `select origin_ref as milestone_key, id as task_id, status, title from ops.tasks where project_id=$1 and origin='milestone'`, [projectId]);
  return { versions, linkedTasks: linked };
}

// ── Tasks ───────────────────────────────────────────────────────────────
export async function createTask(ctx: Ctx, projectId: string, i: { title: string; description?: string; assignee?: { kind: 'membership' | 'agent'; id: string } | null; dueAt?: string | null; evidenceRequired?: boolean; dependsOn?: string[]; origin?: 'manual' | 'dispatch' | 'revision' | 'service'; originRef?: string }) {
  return tx(ctx.db, async (c) => {
    const { p, m } = await projectScope(c, ctx, projectId);
    if (i.assignee) await checkAssignee(c, p.organization_id, projectId, i.assignee, m.role);
    const t = (await one<{ id: string }>(c,
      `insert into ops.tasks (organization_id, client_id, project_id, title, description, origin, origin_ref, assignee_kind, assignee_id, due_at, evidence_required, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
      [p.organization_id, p.client_id, projectId, i.title, i.description ?? '', i.origin ?? 'manual', i.originRef ?? null, i.assignee?.kind ?? null, i.assignee?.id ?? null, i.dueAt ?? null, i.evidenceRequired ?? false, m.id]))!;
    for (const d of i.dependsOn ?? []) {
      await c.query(`insert into ops.task_dependencies (organization_id, project_id, task_id, depends_on_task_id) values ($1,$2,$3,$4)`, [p.organization_id, projectId, t.id, d]).catch((err) => { throw fromPg(err) ?? err; });
    }
    await audit(c, ctx, { action: 'task.create', subjectType: 'task', subjectId: t.id, outcome: 'succeeded', scope: { project_id: projectId } });
    return t;
  });
}

export async function checkAssignee(c: Tx, orgId: string, projectId: string, a: { kind: 'membership' | 'agent'; id: string }, actorRole: string) {
  if (actorRole === 'staff') throw invalid('Assignments are made by an owner or manager.');
  if (a.kind === 'membership') {
    const mem = await one<{ status: string; role: string }>(c, `select status, role from ops.memberships where id=$1 and organization_id=$2`, [a.id, orgId]);
    if (!mem || mem.status !== 'active' || mem.role === 'client') throw invalid('That person cannot be assigned work.');
  } else {
    const ag = await one(c, `select 1 from ops.agent_assignments aa join ops.agent_identities ai on ai.id=aa.agent_id
                              where aa.agent_id=$1 and aa.project_id=$2 and aa.revoked_at is null and ai.status='active'`, [a.id, projectId]);
    if (!ag) throw invalid('That agent is not active on this project.');
  }
}

export async function assignTask(ctx: Ctx, taskId: string, assignee: { kind: 'membership' | 'agent'; id: string } | null, expectedVersion: number) {
  return tx(ctx.db, async (c) => {
    const t = await one<{ project_id: string; version: number }>(c, `select project_id, version from ops.tasks where id=$1 for update`, [taskId]);
    if (!t) throw notFound('task');
    const { p, m } = await projectScope(c, ctx, t.project_id);
    if (t.version !== expectedVersion) throw conflict('stale', 'This task changed — reload and try again.');
    if (assignee) await checkAssignee(c, p.organization_id, t.project_id, assignee, m.role);
    else if (m.role === 'staff') throw invalid('Assignments are made by an owner or manager.');
    await c.query(`update ops.tasks set assignee_kind=$2, assignee_id=$3, version=version+1, updated_at=now() where id=$1`, [taskId, assignee?.kind ?? null, assignee?.id ?? null]);
    await audit(c, ctx, { action: 'task.assign', subjectType: 'task', subjectId: taskId, outcome: 'succeeded', metadata: { kind: assignee?.kind ?? null } });
    return { ok: true };
  });
}

const STAFF_MOVES: Record<string, string[]> = {
  todo: ['in_progress', 'blocked'], in_progress: ['blocked', 'in_review', 'todo'], blocked: ['todo', 'in_progress'], in_review: ['in_progress'], done: [], cancelled: [],
};

/** Members move only status (Dispatch rule); prerequisites and evidence are
 *  enforced; only owner/manager complete a task out of review. */
export async function moveTask(ctx: Ctx, taskId: string, status: string, expectedVersion: number, evidence?: Array<{ label: string; ref: string }>) {
  return tx(ctx.db, (c) => moveTaskIn(c, ctx, taskId, status, expectedVersion, evidence));
}

/** The task move rules, inside the caller's transaction (workflow runs use
 *  this so a run and its task change together). */
export async function moveTaskIn(c: Tx, ctx: Ctx, taskId: string, status: string, expectedVersion: number, evidence?: Array<{ label: string; ref: string }>) {
  {
    const t = await one<{ id: string; project_id: string; status: string; version: number; assignee_kind: string | null; assignee_id: string | null; evidence_required: boolean; evidence: unknown[] }>(c, `select * from ops.tasks where id=$1 for update`, [taskId]);
    if (!t) throw notFound('task');
    const { m } = await projectScope(c, ctx, t.project_id);
    if (t.version !== expectedVersion) throw conflict('stale', 'This task changed — reload and try again.');
    const manager = m.role === 'owner' || m.role === 'manager';
    if (!manager && !(t.assignee_kind === 'membership' && t.assignee_id === m.id)) throw invalid('Only the assignee or a manager can move this task.');
    const allowed = manager ? ['todo', 'in_progress', 'blocked', 'in_review', 'done', 'cancelled'] : STAFF_MOVES[t.status] ?? [];
    if (!allowed.includes(status) || status === t.status) throw conflict('illegal_move', `Cannot move a ${t.status} task to ${status}.`);
    if (status === 'in_progress') {
      // DEV-141: the refusal names the prerequisites the task waits for.
      const open = await many<{ id: string; title: string; status: string }>(c, `select x.id, x.title, x.status from ops.task_dependencies d join ops.tasks x on x.id=d.depends_on_task_id where d.task_id=$1 and x.status <> 'done' order by x.title`, [taskId]);
      if (open.length) throw conflict('prerequisites', `${open.length} prerequisite task(s) are not done yet: waiting for ${open.map((x) => `“${x.title}”`).join(', ')}.`, { waitingFor: open });
    }
    const ev = [...(t.evidence as unknown[]), ...(evidence ?? [])];
    if ((status === 'in_review' || status === 'done') && t.evidence_required && ev.length === 0) throw conflict('evidence_required', 'Attach evidence before submitting this task.');
    await c.query(`update ops.tasks set status=$2, evidence=$3, version=version+1, updated_at=now() where id=$1`, [taskId, status, JSON.stringify(ev)]);
    await audit(c, ctx, { action: 'task.move', subjectType: 'task', subjectId: taskId, outcome: 'succeeded', metadata: { from: t.status, to: status } });
    return { ok: true };
  }
}

export async function tasksFor(ctx: Ctx, f: { projectId?: string; mine?: boolean; status?: string }) {
  const m = internal(ctx);
  const params: unknown[] = [m.organizationId];
  const where = ['t.organization_id=$1'];
  if (f.projectId) { await projectScope(ctx.db, ctx, f.projectId); params.push(f.projectId); where.push(`t.project_id=$${params.length}`); }
  if (f.mine || m.role === 'staff') {
    params.push(m.id);
    where.push(f.mine ? `t.assignee_kind='membership' and t.assignee_id=$${params.length}` :
      `(t.assignee_id=$${params.length} or exists (select 1 from ops.client_access ca where ca.membership_id=$${params.length} and ca.client_id=t.client_id and ca.revoked_at is null))`);
  }
  if (f.status) { params.push(f.status); where.push(`t.status=$${params.length}`); }
  return many(ctx.db, `select t.*, p.name as project_name, c.name as client_name,
      coalesce(mm.display_name, mm.email, ai.name) as assignee_name, ${TASK_CATALOG_CODE_SQL} as "catalogCode",
      (select coalesce(json_agg(d.depends_on_task_id), '[]') from ops.task_dependencies d where d.task_id=t.id) as depends_on
     from ops.tasks t join ops.projects p on p.id=t.project_id join ops.clients c on c.id=t.client_id
     left join ops.memberships mm on t.assignee_kind='membership' and mm.id=t.assignee_id
     left join ops.agent_identities ai on t.assignee_kind='agent' and ai.id=t.assignee_id
     where ${where.join(' and ')} order by t.status, t.due_at nulls last limit 500`, params);
}

// ── Dispatch capture → draft tasks ──────────────────────────────────────
export async function capture(ctx: Ctx, projectId: string, body: string, source: 'manual' | 'meeting_note' | 'simulated_agent' = 'manual') {
  return tx(ctx.db, async (c) => {
    const { p, m } = await projectScope(c, ctx, projectId);
    const r = (await one<{ id: string }>(c, `insert into ops.dispatch_captures (organization_id, project_id, body, source, captured_by) values ($1,$2,$3,$4,$5) returning id`, [p.organization_id, projectId, body, source, m.id]))!;
    await audit(c, ctx, { action: 'dispatch.capture', subjectType: 'dispatch_capture', subjectId: r.id, outcome: 'succeeded' });
    return r;
  });
}

/** Turn a capture into a DRAFT task (status todo, unassigned) — permitted
 *  users assign it afterwards. */
export async function triageCapture(ctx: Ctx, captureId: string, decision: 'draft' | 'discard', title?: string) {
  return tx(ctx.db, async (c) => {
    const cap = await one<{ project_id: string; body: string; status: string; organization_id: string }>(c, `select * from ops.dispatch_captures where id=$1 for update`, [captureId]);
    if (!cap) throw notFound('capture');
    const { p, m } = await projectScope(c, ctx, cap.project_id);
    if (cap.status !== 'new') throw conflict('bad_state', 'Already triaged.');
    if (decision === 'discard') {
      await c.query(`update ops.dispatch_captures set status='discarded' where id=$1`, [captureId]);
      return { taskId: null };
    }
    const t = (await one<{ id: string }>(c, `insert into ops.tasks (organization_id, client_id, project_id, title, description, origin, origin_ref, created_by) values ($1,$2,$3,$4,$5,'dispatch',$6,$7) returning id`,
      [p.organization_id, p.client_id, cap.project_id, (title ?? cap.body.split('\n')[0]).slice(0, 200), cap.body, captureId, m.id]))!;
    await c.query(`update ops.dispatch_captures set status='drafted', draft_task_id=$2 where id=$1`, [captureId, t.id]);
    await audit(c, ctx, { action: 'dispatch.triage', subjectType: 'task', subjectId: t.id, outcome: 'succeeded' });
    return { taskId: t.id };
  });
}

export async function capturesFor(ctx: Ctx, projectId: string) {
  await projectScope(ctx.db, ctx, projectId);
  return many(ctx.db, `select * from ops.dispatch_captures where project_id=$1 order by created_at desc limit 200`, [projectId]);
}

// ── Artifacts, review and release ───────────────────────────────────────
export async function addArtifactVersion(ctx: Ctx, projectId: string, i: { artifactId?: string; title?: string; kind?: 'deliverable' | 'document' | 'report' | 'asset'; taskId?: string; content: string; mime: string; summary?: string }, byAgent?: { agentId: string }) {
  const body = Buffer.from(i.content, 'utf8');
  if (body.length > 2_000_000) throw invalid('That file is too large (2 MB limit for inline uploads).');
  return tx(ctx.db, async (c) => {
    let p: { organization_id: string; client_id: string };
    let actorId: string;
    if (byAgent) {
      p = (await one<{ organization_id: string; client_id: string }>(c, `select organization_id, client_id from ops.projects where id=$1`, [projectId]))!;
      actorId = byAgent.agentId;
    } else {
      const s = await projectScope(c, ctx, projectId);
      p = s.p;
      actorId = s.m.id;
    }
    const artifactId = i.artifactId ?? (await one<{ id: string }>(c, `insert into ops.artifacts (organization_id, client_id, project_id, title, kind, task_id) values ($1,$2,$3,$4,$5,$6) returning id`,
      [p.organization_id, p.client_id, projectId, i.title ?? 'Untitled', i.kind ?? 'deliverable', i.taskId ?? null]))!.id;
    const n = (await one<{ n: number }>(c, `select coalesce(max(version),0)+1 n from ops.artifact_versions where artifact_id=$1`, [artifactId]))!.n;
    const key = `orgs/${p.organization_id}/clients/${p.client_id}/projects/${projectId}/artifacts/${artifactId}/v${n}`;
    await ctx.providers.storage.put(key, body, i.mime);
    // A new version invalidates any pending/approved release decision on the prior ones.
    await c.query(`update ops.artifact_versions set status='superseded' where artifact_id=$1 and status in ('draft','in_review','approved')`, [artifactId]);
    await c.query(`update ops.approvals set status='invalidated', decided_at=now(), reason='new version' where subject_type='artifact_version' and status in ('pending','approved')
                    and subject_id in (select id from ops.artifact_versions where artifact_id=$1) and kind='delivery_release'
                    and not exists (select 1 from ops.releases r where r.approval_id = ops.approvals.id)`, [artifactId]);
    const v = (await one<{ id: string }>(c, `insert into ops.artifact_versions (organization_id, client_id, artifact_id, version, status, storage_key, content_hash, byte_size, mime_type, summary, created_by, created_by_kind)
                 values ($1,$2,$3,$4,'draft',$5,$6,$7,$8,$9,$10,$11) returning id`,
      [p.organization_id, p.client_id, artifactId, n, key, sha256hex(body), body.length, i.mime, i.summary ?? null, actorId, byAgent ? 'agent' : 'user']))!;
    await audit(c, byAgent ? { ...ctx, principal: { kind: 'agent', agentId: byAgent.agentId, organizationId: p.organization_id, runId: '' } } : ctx,
      { action: 'artifact.version', subjectType: 'artifact_version', subjectId: v.id, outcome: 'succeeded', version: n, organizationId: p.organization_id });
    return { artifactId, versionId: v.id, version: n };
  });
}

/** Submit a specific snapshot for owner release approval, with the exact
 *  recipient scope (one client). */
export async function submitForRelease(ctx: Ctx, artifactVersionId: string) {
  return tx(ctx.db, async (c) => {
    const v = await one<{ id: string; organization_id: string; client_id: string; status: string; content_hash: string; artifact_id: string }>(c, `select * from ops.artifact_versions where id=$1 for update`, [artifactVersionId]);
    if (!v) throw notFound('artifact');
    await assertClientAccess(ctx, c, v.client_id);
    if (v.status !== 'draft') throw conflict('bad_state', `This version is ${v.status}.`);
    await c.query(`update ops.artifact_versions set status='in_review' where id=$1`, [v.id]);
    return requestApproval(c, ctx, { organizationId: v.organization_id, kind: 'delivery_release', subjectType: 'artifact_version', subjectId: v.id, subjectHash: v.content_hash, recipientScope: { client_id: v.client_id } });
  });
}

export async function applyReleaseDecision(c: Tx, ctx: Ctx, approval: { id: string; subject_id: string; subject_hash: string; recipient_scope: { client_id?: string } }, approve: boolean, ownerId: string, reason: string | null) {
  const v = (await one<{ id: string; organization_id: string; client_id: string; artifact_id: string; status: string; content_hash: string }>(c, `select * from ops.artifact_versions where id=$1 for update`, [approval.subject_id]))!;
  const a = (await one<{ project_id: string; task_id: string | null; title: string }>(c, `select project_id, task_id, title from ops.artifacts where id=$1`, [v.artifact_id]))!;
  if (!approve) {
    await c.query(`update ops.artifact_versions set status='rejected' where id=$1`, [v.id]);
    // Rejection opens an assigned revision task (assigned to the task's assignee, else unassigned).
    const prev = a.task_id ? await one<{ assignee_kind: string | null; assignee_id: string | null }>(c, `select assignee_kind, assignee_id from ops.tasks where id=$1`, [a.task_id]) : undefined;
    await c.query(`insert into ops.tasks (organization_id, client_id, project_id, title, description, origin, origin_ref, assignee_kind, assignee_id, created_by, evidence_required)
                   values ($1,$2,$3,$4,$5,'revision',$6,$7,$8,$9,true)`,
      [v.organization_id, v.client_id, a.project_id, `Revise: ${a.title}`, reason ?? 'Owner requested changes.', v.id, prev?.assignee_kind ?? null, prev?.assignee_id ?? null, ownerId]);
    return { released: false };
  }
  if (v.content_hash !== approval.subject_hash || v.status !== 'in_review') throw conflict('changed', 'This deliverable changed after it was submitted.');
  if (approval.recipient_scope.client_id !== v.client_id) throw conflict('scope', 'Recipient scope does not match the deliverable.');
  await c.query(`update ops.artifact_versions set status='released' where id=$1`, [v.id]);
  await c.query(`update ops.artifact_versions set status='superseded' where artifact_id=$1 and id<>$2 and status='released'`, [v.artifact_id, v.id]);
  const r = await one<{ id: string }>(c, `insert into ops.releases (organization_id, client_id, project_id, artifact_version_id, approval_id, released_by) values ($1,$2,$3,$4,$5,$6)
                                          on conflict (organization_id, artifact_version_id, client_id) do nothing returning id`,
    [v.organization_id, v.client_id, a.project_id, v.id, approval.id, ownerId]);
  if (r) {
    const e = (await one<{ engagement_id: string }>(c, `select engagement_id from ops.projects where id=$1`, [a.project_id]))!;
    await emitEvent(c, { organizationId: v.organization_id, name: 'delivery.released', dedupeKey: `release:${v.id}`, engagementId: e.engagement_id, clientId: v.client_id });
    // Notification is recorded separately as a delivery draft; it is never the release itself.
    const contact = await one<{ primary_contact_id: string | null }>(c, `select primary_contact_id from ops.engagements where id=$1`, [e.engagement_id]);
    if (contact?.primary_contact_id) {
      await createDeliveryDraft(c, ctx, { organizationId: v.organization_id, clientId: v.client_id, engagementId: e.engagement_id, contactId: contact.primary_contact_id, kind: 'release_notice',
        subjectType: 'artifact_version', subjectId: v.id, payload: { subject: `New in your Made by Marq portal: ${a.title}`, text: `${a.title} is ready in your client portal.` }, idempotencyKey: `release_notice:${v.id}`, createdByKind: 'system' });
    }
  }
  return { released: Boolean(r) };
}

export async function artifactsFor(ctx: Ctx, projectId: string) {
  await projectScope(ctx.db, ctx, projectId);
  return many(ctx.db, `select a.id, a.title, a.kind, a.task_id, v.id as version_id, v.version, v.status, v.byte_size, v.mime_type, v.summary, v.created_by_kind, v.created_at,
                              exists (select 1 from ops.releases r where r.artifact_version_id=v.id) as released
                         from ops.artifacts a join ops.artifact_versions v on v.artifact_id=a.id where a.project_id=$1 order by a.title, v.version desc`, [projectId]);
}

// ── Recurring service (E01) ─────────────────────────────────────────────
const STEP: Record<string, string> = { weekly: '7 days', monthly: '1 month', quarterly: '3 months' };

export async function createServicePlan(ctx: Ctx, projectId: string, i: { cadence: 'weekly' | 'monthly' | 'quarterly'; checklist: string[]; timezone: string; anchorDate: string; billingScheduleId?: string | null }) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: i.timezone });
  } catch {
    throw invalid('Unknown time zone.');
  }
  return tx(ctx.db, async (c) => {
    const { p, m } = await projectScope(c, ctx, projectId);
    if (m.role === 'staff') throw invalid('Service plans are set up by an owner or manager.');
    if (i.billingScheduleId) {
      // Service must stay within the agreed billing boundary of THIS engagement.
      const ok = await one(c, `select 1 from ops.billing_schedules where id=$1 and engagement_id=$2`, [i.billingScheduleId, p.engagement_id]);
      if (!ok) throw invalid('That billing schedule belongs to a different engagement.');
    }
    const s = (await one<{ id: string }>(c, `insert into ops.service_plans (organization_id, client_id, engagement_id, project_id, cadence, checklist, billing_schedule_id, timezone, anchor_date, created_by)
                 values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
      [p.organization_id, p.client_id, p.engagement_id, projectId, i.cadence, JSON.stringify(i.checklist), i.billingScheduleId ?? null, i.timezone, i.anchorDate, m.id]))!;
    await audit(c, ctx, { action: 'service.create', subjectType: 'service_plan', subjectId: s.id, outcome: 'succeeded' });
    return s;
  });
}

/** pending → active → paused ↔ active → cancelled; failed is explicit. */
export async function setServiceStatus(ctx: Ctx, servicePlanId: string, status: 'active' | 'paused' | 'cancelled' | 'failed', reason?: string) {
  return tx(ctx.db, async (c) => {
    const s = await one<{ project_id: string; status: string; organization_id: string; engagement_id: string; client_id: string }>(c, `select * from ops.service_plans where id=$1 for update`, [servicePlanId]);
    if (!s) throw notFound('service plan');
    const { m } = await projectScope(c, ctx, s.project_id);
    if (m.role === 'staff') throw invalid('Only an owner or manager can change a service plan.');
    const allowed: Record<string, string[]> = { pending: ['active', 'cancelled'], active: ['paused', 'cancelled', 'failed'], paused: ['active', 'cancelled'], failed: ['active', 'cancelled'], cancelled: [] };
    if (!allowed[s.status]?.includes(status)) throw conflict('illegal_move', `Cannot move a ${s.status} service to ${status}.`);
    await c.query(`update ops.service_plans set status=$2, updated_at=now() where id=$1`, [servicePlanId, status]);
    if (status === 'cancelled') await c.query(`update ops.service_cycles set status='cancelled' where service_plan_id=$1 and status='scheduled'`, [servicePlanId]);
    await audit(c, ctx, { action: `service.${status}`, subjectType: 'service_plan', subjectId: servicePlanId, outcome: 'succeeded', metadata: { reason: reason ?? null } });
    await emitEvent(c, { organizationId: s.organization_id, name: `service.${status}`, dedupeKey: `service:${servicePlanId}:${status}:${Date.now()}`, engagementId: s.engagement_id, clientId: s.client_id });
    return { ok: true };
  });
}

/** Schedules the next cycle (idempotent per sequence). Period boundaries are
 *  computed in the plan's time zone, so cycles stay on local midnight across DST. */
export async function scheduleNextCycle(ctx: Ctx, servicePlanId: string) {
  return tx(ctx.db, async (c) => {
    const s = await one<{ project_id: string; status: string; cadence: string; timezone: string; anchor_date: string; organization_id: string }>(c, `select project_id, status, cadence, timezone, anchor_date::text, organization_id from ops.service_plans where id=$1 for update`, [servicePlanId]);
    if (!s) throw notFound('service plan');
    await projectScope(c, ctx, s.project_id);
    if (s.status !== 'active') throw conflict('not_active', `Service is ${s.status}; no new cycles are scheduled.`);
    const n = (await one<{ n: number }>(c, `select coalesce(max(sequence),0)+1 n from ops.service_cycles where service_plan_id=$1`, [servicePlanId]))!.n;
    const row = (await one<{ id: string; period_start: Date; period_end: Date }>(c,
      `insert into ops.service_cycles (organization_id, service_plan_id, sequence, period_start, period_end)
       select $1, $2, $3,
              (($4::date + ($6::interval * ($3 - 1)))::timestamp at time zone $5),
              (($4::date + ($6::interval * $3))::timestamp at time zone $5)
       on conflict (organization_id, service_plan_id, sequence) do nothing returning id, period_start, period_end`,
      [s.organization_id, servicePlanId, n, s.anchor_date, s.timezone, STEP[s.cadence]]))!;
    return row;
  });
}

export async function completeCycle(ctx: Ctx, servicePlanId: string, sequence: number, i: { healthReview: string; invoiceRef?: string | null; artifactVersionIds?: string[]; checklistState?: Record<string, boolean> }) {
  return tx(ctx.db, async (c) => {
    const s = await one<{ project_id: string; organization_id: string; engagement_id: string; client_id: string }>(c, `select * from ops.service_plans where id=$1`, [servicePlanId]);
    if (!s) throw notFound('service plan');
    await projectScope(c, ctx, s.project_id);
    const r = await c.query(`update ops.service_cycles set status='completed', completed_at=now(), health_review=$3, invoice_ref=coalesce($4, invoice_ref),
                              artifact_version_ids=$5, checklist_state=$6 where service_plan_id=$1 and sequence=$2 and status in ('scheduled','in_progress','review')`,
      [servicePlanId, sequence, i.healthReview, i.invoiceRef ?? null, i.artifactVersionIds ?? [], JSON.stringify(i.checklistState ?? {})]);
    if (!r.rowCount) throw conflict('bad_state', 'That cycle is not open.');
    await emitEvent(c, { organizationId: s.organization_id, name: 'service.cycle_completed', dedupeKey: `cycle:${servicePlanId}:${sequence}`, engagementId: s.engagement_id, clientId: s.client_id });
    return { ok: true };
  });
}

export async function serviceFor(ctx: Ctx, projectId: string) {
  await projectScope(ctx.db, ctx, projectId);
  return many(ctx.db, `select s.*, (select coalesce(json_agg(c order by c.sequence), '[]') from ops.service_cycles c where c.service_plan_id=s.id) as cycles,
                              (select coalesce(json_agg(i order by i.created_at desc), '[]') from ops.service_issues i where i.service_plan_id=s.id) as issues
                         from ops.service_plans s where s.project_id=$1 order by s.created_at`, [projectId]);
}

export async function openIssue(ctx: Ctx, servicePlanId: string, title: string, severity: 'low' | 'medium' | 'high') {
  return tx(ctx.db, async (c) => {
    const s = await one<{ project_id: string; organization_id: string }>(c, `select project_id, organization_id from ops.service_plans where id=$1`, [servicePlanId]);
    if (!s) throw notFound('service plan');
    const { m } = await projectScope(c, ctx, s.project_id);
    return (await one<{ id: string }>(c, `insert into ops.service_issues (organization_id, service_plan_id, title, severity, opened_by) values ($1,$2,$3,$4,$5) returning id`, [s.organization_id, servicePlanId, title, severity, m.id]))!;
  });
}

/** Read-only: engagements at onboarding or later that have no project yet,
 *  scoped like the client record. Each carries the SAME readiness that
 *  createProject enforces (readiness.ts): the four D-04 steps, met or
 *  waived by an explicit owner waiver (payment and countersign only). */
export async function projectCandidates(ctx: Ctx) {
  const m = internal(ctx);
  const scope = clientScope(m, 'e.client_id', 3);
  const stages = STAGES.slice(STAGES.indexOf('onboarding'));
  const rows = await many<{ engagement_id: string; client_id: string; client_name: string; title: string; stage: string }>(ctx.db,
    `select e.id as engagement_id, e.client_id, c.name as client_name, e.title, e.stage
       from ops.engagements e join ops.clients c on c.id=e.client_id
      where e.organization_id=$1 and e.stage = any($2::text[]) and ${scope.sql}
        and not exists (select 1 from ops.projects p where p.engagement_id=e.id)
      order by c.name, e.created_at`, [m.organizationId, stages, ...scope.params]);
  const rd = await projectReadinessMany(ctx.db, m.organizationId, rows.map((r) => r.engagement_id));
  return rows.map((r) => {
    const x = rd.get(r.engagement_id)!;
    const met = Object.fromEntries(x.items.map((i) => [i.key, i.met])) as Record<Requirement, boolean>;
    return { ...r, ...met, items: x.items, missing: x.missing, ready: x.ready };
  });
}

export async function projectsList(ctx: Ctx) {
  const m = internal(ctx);
  const params: unknown[] = [m.organizationId];
  let scope = 'true';
  if (m.role === 'staff') {
    params.push(m.id);
    scope = `(exists (select 1 from ops.client_access ca where ca.membership_id=$2 and ca.client_id=p.client_id and ca.revoked_at is null)
              or exists (select 1 from ops.tasks t where t.project_id=p.id and t.assignee_id=$2 and t.status not in ('done','cancelled')))`;
  }
  return many(ctx.db, `select p.*, c.name as client_name, e.stage,
      (select count(*)::int from ops.tasks t where t.project_id=p.id and t.status not in ('done','cancelled')) as open_tasks,
      (select version from ops.plan_versions v where v.project_id=p.id and v.status='approved') as approved_plan
     from ops.projects p join ops.clients c on c.id=p.client_id join ops.engagements e on e.id=p.engagement_id where p.organization_id=$1 and ${scope} order by p.created_at desc`, params);
}
