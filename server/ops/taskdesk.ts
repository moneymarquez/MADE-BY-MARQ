import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Queryable, Tx } from './db';
import { one, many, tx } from './db';
import type { Ctx, MembershipRef } from './context';
import { assertClientAccess, clientScope, internal, requireRole } from './authz';
import { audit } from './audit';
import { conflict, fromPg, invalid, notFound } from './errors';
import { contentHash } from './crypto';
import { requestApproval } from './commercial';
import { CATALOG, catalogImportApply, catalogImportDryRun, isUsable, versionView, type ExecutionMode } from './catalog';
import { authorizeExecution, recordExecutionUsage, type ExecutionDecision } from './execution';
import { checkAssignee, moveTaskIn, projectScope } from './delivery';
import { TASK_CATALOG_CODE_SQL } from './plan-generation';

// Task Desk: the owner's Automation Field Guide as a native part of the
// Service Catalog (no second system). A workflow IS a catalog item; its
// "how to perform it" lives on the catalog version (catalog.ts, 0018).
//
// Performing a workflow creates a workflow_run, and EVERY run creates or
// links exactly one normal project task (ops.tasks). Progress, completion
// evidence and audit live on that task whichever mode is used:
//   owner_manual    the owner does it; a draft version is allowed.
//   human_delegate  an owner or manager assigns a person; needs an approved
//                   version, and the execution gate's decision for that person.
//   ai_agent        needs an approved version and the execution gate
//                   (authorizeExecution): denied → nothing is created;
//                   needs_approval → the run waits for the owner (approval
//                   kind `workflow_run`, hash-bound); allowed → in progress,
//                   task assigned to the agent. The agent's actual work goes
//                   only through agentGate / runAgentTask (drafts for review).
// Nothing here sends, spends or calls a provider.

export const RUN_STATUSES = ['requested', 'awaiting_approval', 'in_progress', 'needs_review', 'done', 'cancelled', 'blocked'] as const;
const OPEN = ['requested', 'awaiting_approval', 'in_progress', 'needs_review', 'blocked'];
const WORKING = ['in_progress', 'needs_review', 'blocked'];

// ── Reading the desk ─────────────────────────────────────────────────────
interface DeskRow {
  id: string; code: string; name: string; audience: string; source_id: string | null; department: string; group_name: string; family_key: string;
  approved_version_id: string | null; draft_version_id: string | null; implementation_status: string | null; verification_status: string | null;
  execution_modes: string[] | null; source_classification: string | null;
}

export interface DeskFilter { q?: string; audience?: string; implementation?: string; mode?: string; state?: string }

export async function listDesk(ctx: Ctx, f: DeskFilter = {}) {
  const m = internal(ctx);
  const rows = await many<DeskRow>(ctx.db, `
    select i.id, i.code, i.name, i.audience, i.source_id, coalesce(i.department, f.title) as department, coalesce(i.group_name, 'General') as group_name, f.key as family_key,
           (select v.id from ops.catalog_item_versions v where v.item_id=i.id and v.status='approved') as approved_version_id,
           (select v.id from ops.catalog_item_versions v where v.item_id=i.id and v.status='draft') as draft_version_id,
           cv.implementation_status, cv.verification_status, cv.execution_modes, cv.source_classification
      from ops.catalog_items i join ops.service_families f on f.id=i.family_id
      left join lateral (select * from ops.catalog_item_versions v where v.item_id=i.id and v.status in ('approved','draft') order by (v.status='approved') desc limit 1) cv on true
     where i.organization_id=$1 and i.active
     order by i.code`, [m.organizationId]);
  const state = (r: DeskRow) => (r.approved_version_id ? 'approved' : r.draft_version_id ? 'draft' : 'none');
  const count = (key: (r: DeskRow) => string | null) => rows.reduce<Record<string, number>>((a, r) => { const k = key(r) ?? 'unknown'; a[k] = (a[k] ?? 0) + 1; return a; }, {});
  const q = f.q?.trim().toLowerCase();
  const shown = rows.filter((r) =>
    (!q || [r.code, r.name, r.department, r.group_name, r.source_id ?? ''].some((x) => x.toLowerCase().includes(q)))
    && (!f.audience || r.audience === f.audience)
    && (!f.implementation || (r.implementation_status ?? 'unknown') === f.implementation)
    && (!f.mode || (r.execution_modes ?? []).includes(f.mode))
    && (!f.state || state(r) === f.state));
  const departments: Array<{ name: string; count: number; groups: Array<{ name: string; workflows: unknown[] }> }> = [];
  for (const r of shown) {
    let d = departments.find((x) => x.name === r.department);
    if (!d) departments.push((d = { name: r.department, count: 0, groups: [] }));
    let g = d.groups.find((x) => x.name === r.group_name);
    if (!g) d.groups.push((g = { name: r.group_name, workflows: [] }));
    d.count++;
    g.workflows.push({
      code: r.code, name: r.name, audience: r.audience, source_id: r.source_id, state: state(r), implementation_status: r.implementation_status ?? 'unknown',
      verification_status: r.verification_status ?? 'unverified', execution_modes: r.execution_modes ?? [], source_classification: r.source_classification,
    });
  }
  return {
    departments,
    counts: { total: rows.length, shown: shown.length, audience: count((r) => r.audience), implementation: count((r) => r.implementation_status), state: count(state) },
    canImport: m.role === 'owner',
    canRun: m.role === 'owner' || m.role === 'manager',
    role: m.role,
  };
}

async function loadItem(q: Queryable, orgId: string, code: string) {
  const item = await one<Record<string, unknown> & { id: string; code: string; name: string; audience: string; active: boolean }>(q,
    `select i.*, f.key as family_key, f.title as family_title from ops.catalog_items i join ops.service_families f on f.id=i.family_id where i.organization_id=$1 and i.code=$2`, [orgId, code]);
  if (!item || !item.active) throw notFound('workflow');
  const versions = await many<Record<string, unknown> & { id: string; status: string; version: number; content_hash: string; execution_modes: string[]; agent_action_class: string | null }>(q,
    `select * from ops.catalog_item_versions where item_id=$1 and status in ('approved','draft')`, [item.id]);
  return { item, approved: versions.find((v) => v.status === 'approved') ?? null, draft: versions.find((v) => v.status === 'draft') ?? null };
}

const QUESTIONS = ['What is this?', 'Why does it matter?', 'What is happening now?', 'What data is used?', 'How does the automation work?', 'How to do it by hand', 'What could go wrong', 'How to verify'];
const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))) : []);

/** Everything needed to perform one workflow, plus its "how to do this"
 *  guide (the eight Explain answers, where data exists). */
export async function getWorkflow(ctx: Ctx, code: string) {
  const m = internal(ctx);
  const { item, approved, draft } = await loadItem(ctx.db, m.organizationId, code);
  const use = approved ?? draft;
  const view = use ? versionView(CATALOG, use, item) : null;
  const c = (view?.content ?? {}) as Record<string, unknown>;
  const usable = approved ? (await isUsable(ctx.db, CATALOG, approved.id, m.organizationId)).usable : false;
  const scope = runScope(m, 3);
  const runs = await many(ctx.db, `${RUN_SELECT} where r.organization_id=$1 and r.catalog_item_id=$2 and ${scope.sql} order by r.created_at desc limit 20`, [m.organizationId, item.id, ...scope.params]);
  const providers = (Array.isArray(c.providers) ? c.providers : []) as Array<Record<string, unknown>>;
  const answers = [
    [`${item.name} (${item.code}). ${String(c.description ?? '')}`.trim(), ...(item.audience === 'internal_build' ? ['A Made by Marq internal build: it cannot be run for a client or put in a proposal.'] : [])],
    [...list(c.applicability), ...list(c.outcomes)],
    [`Implementation: ${String(c.implementationStatus ?? 'unknown').replace(/_/g, ' ')}. Verification: ${String(c.verificationStatus ?? 'unverified').replace(/_/g, ' ')}.`,
      approved ? `Version ${approved.version} is owner-approved.` : 'Not approved by the owner yet.', `${runs.length} run(s) you can see.`],
    [...list(c.requiredInformation), ...list(c.inputs), ...providers.map((p) => `${String(p.name)} (API: ${String(p.apiAvailability ?? 'unverified')}, ${p.verified ? 'verified' : 'unverified'})`)],
    list(c.aiInstructions),
    list(c.manualInstructions),
    [...list(c.knownGaps), ...list(c.prerequisites).map((x) => `Depends on: ${x}`)],
    [...list(c.completionEvidence), ...list(c.acceptanceCriteria).filter((x) => !list(c.completionEvidence).includes(x))],
  ].map((items, i) => ({ n: i + 1, question: QUESTIONS[i], items, live: i === 2 })).filter((a) => a.items.length);
  const modes = (use?.execution_modes ?? []) as string[];
  const manager = m.role === 'owner' || m.role === 'manager';
  const why = (mode: ExecutionMode): string | null => {
    if (!use) return 'There is no version to perform yet.';
    if (!modes.includes(mode)) return `This workflow is not set up to be done as ${mode.replace(/_/g, ' ')}.`;
    if (mode === 'owner_manual') return m.role === 'owner' ? null : 'Only the owner does a workflow in owner-manual mode; a manager assigns it to a person instead.';
    if (!manager) return 'An owner or manager starts delegated and agent runs.';
    if (!approved) return 'The owner must approve this workflow first (it is a draft).';
    if (!usable) return 'The approved version changed or was retired; the owner must approve it again.';
    return null;
  };
  return {
    item: { id: item.id, code: item.code, name: item.name, audience: item.audience, department: item.department ?? item.family_title, group_name: item.group_name, source_id: item.source_id, family_key: item.family_key },
    state: approved ? 'approved' : draft ? 'draft' : 'none',
    version: view,
    approved_version: approved ? { id: approved.id, version: approved.version } : null,
    draft_version: draft ? { id: draft.id, version: draft.version } : null,
    usable_in_proposal: usable && item.audience === 'client_service',
    guide: { status: approved ? 'approved' : 'draft', badge: approved ? null : 'Draft, not reviewed', answers },
    modes: Object.fromEntries((['owner_manual', 'human_delegate', 'ai_agent'] as const).map((md) => [md, { available: !why(md), reason: why(md) }])),
    runs,
  };
}

// ── Runs ────────────────────────────────────────────────────────────────
const RUN_SELECT = `select r.id, r.catalog_item_id, r.catalog_item_version_id, r.audience, r.client_id, r.project_id, r.task_id, r.mode, r.assignee_kind, r.assignee_id, r.status,
    r.authorization_result as authorization, r.approval_id, r.evidence, r.idempotency_key, r.cancel_reason, r.version, r.created_by, r.created_at, r.updated_at, r.completed_at,
    i.code, i.name as workflow_name, v.version as catalog_version, v.status as catalog_version_status, v.completion_evidence,
    t.status as task_status, t.title as task_title, t.version as task_version, p.name as project_name, c.name as client_name,
    coalesce(mm.display_name, mm.email, ai.name) as assignee_name
  from ops.workflow_runs r join ops.catalog_items i on i.id=r.catalog_item_id join ops.catalog_item_versions v on v.id=r.catalog_item_version_id
  join ops.tasks t on t.id=r.task_id join ops.projects p on p.id=r.project_id left join ops.clients c on c.id=r.client_id
  left join ops.memberships mm on r.assignee_kind='membership' and mm.id=r.assignee_id
  left join ops.agent_identities ai on r.assignee_kind='agent' and ai.id=r.assignee_id`;

/** Staff see runs for companies in their scope (by the project's company)
 *  or runs whose task is theirs. Owner and manager see all. */
function runScope(m: MembershipRef, start: number) {
  if (m.role === 'owner' || m.role === 'manager') return { sql: 'true', params: [] as unknown[] };
  const s = clientScope(m, 'p.client_id', start);
  return { sql: `(${s.sql} or (t.assignee_kind='membership' and t.assignee_id=$${start + 1}))`, params: s.params };
}

async function runView(q: Queryable, id: string) {
  return one<Record<string, unknown> & { id: string }>(q, `${RUN_SELECT} where r.id=$1`, [id]);
}

export interface RunInput {
  mode: ExecutionMode;
  clientId?: string | null;
  projectId: string;
  taskId?: string | null;
  assignee?: { kind: 'membership' | 'agent'; id: string } | null;
  idempotencyKey: string;
  estimatedCostMinor?: number;
}

/** The exact thing the owner approves for an agent (or limited delegate) run. */
function runHash(r: { id: string; catalog_item_version_id: string; mode: string; assignee_kind: string | null; assignee_id: string | null; client_id: string | null; project_id: string; task_id: string }, versionHash: string, auth: { actionClass?: unknown; estimatedCostMinor?: unknown; grantId?: unknown } | null) {
  return contentHash({
    run: r.id, version: r.catalog_item_version_id, version_hash: versionHash, mode: r.mode, assignee: [r.assignee_kind, r.assignee_id], client: r.client_id, project: r.project_id, task: r.task_id,
    action_class: auth?.actionClass ?? null, estimated_cost_minor: auth?.estimatedCostMinor ?? null, grant: auth?.grantId ?? null,
  });
}

function taskText(item: { code: string; name: string }, v: Record<string, unknown>) {
  const steps = list(v.manual_instructions).length ? list(v.manual_instructions) : list(v.workflow);
  const ev = list(v.completion_evidence);
  return {
    title: `${item.code} ${item.name}`.slice(0, 200),
    description: [`Workflow ${item.code} (Task Desk).`, ...steps.map((s, i) => `${i + 1}. ${s}`), ...(ev.length ? [`Completion evidence: ${ev.join('; ')}`] : [])].join('\n').slice(0, 10_000),
  };
}

export async function startRun(ctx: Ctx, code: string, i: RunInput) {
  const m = internal(ctx);
  // Idempotent replay: the same key returns the same run.
  const prior = await one<{ id: string; project_id: string }>(ctx.db, `select id, project_id from ops.workflow_runs where organization_id=$1 and idempotency_key=$2`, [m.organizationId, i.idempotencyKey]);
  if (prior) {
    await projectScope(ctx.db, ctx, prior.project_id);
    return { run: await runView(ctx.db, prior.id), replayed: true };
  }
  if (i.mode === 'owner_manual') requireRole(ctx, 'owner');
  else requireRole(ctx, 'owner', 'manager');
  const { item, approved, draft } = await loadItem(ctx.db, m.organizationId, code);

  // 1. Which version, and may it be performed this way?
  const v = i.mode === 'owner_manual' ? (approved ?? draft) : approved;
  if (!v) throw conflict('not_approved', i.mode === 'owner_manual' ? 'This workflow has no version yet.' : 'The owner must approve this workflow before it is delegated or given to an agent.');
  if (!(v.execution_modes ?? []).includes(i.mode)) throw conflict('mode_not_allowed', `This workflow is not set up to be done as ${i.mode.replace(/_/g, ' ')}.`);
  if (v.status === 'approved') {
    const u = await isUsable(ctx.db, CATALOG, v.id, m.organizationId);
    if (!u.usable) throw conflict('not_usable', `The approved version is not usable: ${u.reason}.`);
  }

  // 2. Company and project (the run's task lives in this project).
  if (item.audience === 'internal_build') {
    if (i.clientId) throw invalid('This is a Made by Marq internal build; it cannot be run for a client. Attach it to an internal project.');
  } else if (!i.clientId) throw invalid('Choose the company this workflow is for.');
  if (i.clientId) await assertClientAccess(ctx, ctx.db, i.clientId);
  const { p } = await projectScope(ctx.db, ctx, i.projectId);
  if (i.clientId && p.client_id !== i.clientId) throw invalid('That project belongs to a different company.');
  // A linked task must be this project's, and a task from a generated plan
  // must be for this catalog item (checked again under lock below).
  if (i.taskId) await checkLinkedTask(ctx.db, ctx, m.organizationId, i.taskId, i.projectId, item.code);

  // 3. Who does it.
  let assignee: { kind: 'membership' | 'agent'; id: string };
  if (i.mode === 'owner_manual') {
    if (i.assignee && !(i.assignee.kind === 'membership' && i.assignee.id === m.id)) throw invalid('Owner-manual work is done by the owner; delegate it to assign someone else.');
    assignee = { kind: 'membership', id: m.id };
  } else if (i.mode === 'human_delegate') {
    if (i.assignee?.kind !== 'membership') throw invalid('Choose the person to delegate this to.');
    const who = await one<{ role: string }>(ctx.db, `select role from ops.memberships where id=$1 and organization_id=$2`, [i.assignee.id, m.organizationId]);
    if (who?.role === 'owner') throw invalid('The owner does it with "Do it myself" (owner manual).');
    assignee = i.assignee;
  } else {
    if (i.assignee?.kind !== 'agent') throw invalid('Choose the agent.');
    assignee = i.assignee;
  }
  await tx(ctx.db, (c) => checkAssignee(c, m.organizationId, i.projectId, assignee, m.role));

  // 4. The execution gate (outside the write transaction: it audits every decision).
  let decision: (ExecutionDecision & { actionClass: string; estimatedCostMinor: number }) | null = null;
  if (i.mode !== 'owner_manual') {
    const actionClass = i.mode === 'ai_agent' ? (v.agent_action_class ?? 'draft') : 'write_internal';
    const est = i.estimatedCostMinor ?? 0;
    const d = await authorizeExecution(ctx, m.organizationId, {
      subject: assignee.kind === 'agent' ? { kind: 'agent', agentId: assignee.id } : { kind: 'membership', membershipId: assignee.id },
      itemOrModuleCode: item.code, actionClass, estimatedCostMinor: est, scope: 'catalog_item',
      // Practice (is_demo) clients are refused external action classes (0019).
      ...(item.audience !== 'internal_build' && i.clientId ? { clientId: i.clientId } : {}),
    });
    decision = { ...d, actionClass, estimatedCostMinor: est };
    if (d.decision === 'denied') {
      await audit(ctx.db, ctx, { action: 'workflow_run.create', subjectType: 'catalog_item', subjectId: item.id, outcome: 'denied', metadata: { mode: i.mode, code: item.code, reasons: d.reasons } });
      throw conflict('execution_denied', `Not allowed: ${d.reasons.join(' ')}`, { reasons: d.reasons, authorization: decision });
    }
  }
  const status = decision?.decision === 'needs_approval' ? 'awaiting_approval' : 'in_progress';

  // 5. One transaction: the task (created or linked), the run, any approval.
  const runId = randomUUID();
  try {
    await tx(ctx.db, async (c) => {
      let taskId: string;
      if (i.taskId) {
        const t = await checkLinkedTask(c, ctx, m.organizationId, i.taskId, i.projectId, item.code, true);
        if (t.status === 'done' || t.status === 'cancelled') throw conflict('bad_state', `That task is ${t.status}.`);
        // DEV-141: a task still waiting for prerequisites stays to do.
        const waiting = await one(c, `select 1 from ops.task_dependencies d join ops.tasks x on x.id=d.depends_on_task_id where d.task_id=$1 and x.status <> 'done' limit 1`, [t.id]);
        await c.query(`update ops.tasks set assignee_kind=$2, assignee_id=$3, evidence_required=true, status=case when $4 then 'in_progress' else status end, version=version+1, updated_at=now() where id=$1`,
          [t.id, assignee.kind, assignee.id, status === 'in_progress' && t.status === 'todo' && !waiting]);
        await audit(c, ctx, { action: 'task.assign', subjectType: 'task', subjectId: t.id, outcome: 'succeeded', metadata: { kind: assignee.kind, workflow_run_id: runId } });
        taskId = t.id;
      } else {
        const text = taskText(item, v);
        taskId = (await one<{ id: string }>(c,
          `insert into ops.tasks (organization_id, client_id, project_id, title, description, status, origin, origin_ref, assignee_kind, assignee_id, evidence_required, created_by)
           values ($1,$2,$3,$4,$5,$6,'workflow',$7,$8,$9,true,$10) returning id`,
          [m.organizationId, p.client_id, i.projectId, text.title, text.description, status === 'in_progress' ? 'in_progress' : 'todo', runId, assignee.kind, assignee.id, m.id]))!.id;
        await audit(c, ctx, { action: 'task.create', subjectType: 'task', subjectId: taskId, outcome: 'succeeded', scope: { project_id: i.projectId }, metadata: { workflow_run_id: runId } });
      }
      const row = {
        id: runId, catalog_item_version_id: v.id, mode: i.mode, assignee_kind: assignee.kind, assignee_id: assignee.id,
        client_id: item.audience === 'internal_build' ? null : (i.clientId ?? null), project_id: i.projectId, task_id: taskId,
      };
      await c.query(`insert into ops.workflow_runs (id, organization_id, catalog_item_id, catalog_item_version_id, audience, client_id, project_id, task_id, mode, assignee_kind, assignee_id, status, authorization_result, idempotency_key, created_by)
                     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [runId, m.organizationId, item.id, v.id, item.audience, row.client_id, i.projectId, taskId, i.mode, assignee.kind, assignee.id, status, decision ? JSON.stringify(decision) : null, i.idempotencyKey, m.id]);
      if (status === 'awaiting_approval') {
        const a = await requestApproval(c, ctx, { organizationId: m.organizationId, kind: 'workflow_run', subjectType: 'workflow_run', subjectId: runId, subjectHash: runHash(row, v.content_hash, decision), recipientScope: row.client_id ? { client_id: row.client_id } : {} });
        await c.query(`update ops.workflow_runs set approval_id=$2 where id=$1`, [runId, a.id]);
      } else if (decision?.grantId) {
        await recordExecutionUsage(c, m.organizationId, { grantId: decision.grantId, code: item.code, actionClass: decision.actionClass, amountMinor: decision.estimatedCostMinor, idempotencyKey: `workflow_run:${runId}` });
      }
      await audit(c, ctx, { action: 'workflow_run.create', subjectType: 'workflow_run', subjectId: runId, outcome: 'succeeded', scope: { project_id: i.projectId, client_id: row.client_id },
        metadata: { code: item.code, mode: i.mode, status, version: v.version, version_status: v.status, decision: decision?.decision ?? null, linked_task: Boolean(i.taskId) } });
    });
  } catch (err) {
    const e = err as { code?: string; constraint?: string };
    if (e?.code === '23505' && e.constraint === 'workflow_runs_organization_id_idempotency_key_key') {
      const again = await one<{ id: string }>(ctx.db, `select id from ops.workflow_runs where organization_id=$1 and idempotency_key=$2`, [m.organizationId, i.idempotencyKey]);
      if (again) return { run: await runView(ctx.db, again.id), replayed: true };
    }
    if (e?.code === '23505' && e.constraint === 'workflow_runs_one_open_per_task') throw conflict('task_busy', 'That task already has an open workflow run.');
    throw fromPg(err) ?? err;
  }
  return { run: await runView(ctx.db, runId), replayed: false };
}

/** The task a run links to: 404 when it is missing or outside the caller's
 *  scope; 409 when it is another project's task, or when the generated plan
 *  it came from names a different catalog item. Never creates anything. */
async function checkLinkedTask(q: Tx | Ctx['db'], ctx: Ctx, orgId: string, taskId: string, projectId: string, code: string, lock = false) {
  const t = await one<{ id: string; status: string; project_id: string; catalog_code: string | null }>(q,
    `select t.id, t.status, t.project_id, ${TASK_CATALOG_CODE_SQL} as catalog_code from ops.tasks t where t.id=$1 and t.organization_id=$2${lock ? ' for update of t' : ''}`, [taskId, orgId]);
  if (!t) throw notFound('task');
  if (t.project_id !== projectId) {
    await projectScope(q, ctx, t.project_id); // out of scope: the same 404 as a missing task
    throw conflict('task_project_mismatch', 'That task belongs to a different project. Choose the task’s own project.');
  }
  if (t.catalog_code && t.catalog_code !== code) {
    throw conflict('catalog_mismatch', `That task is for ${t.catalog_code} in the approved plan, not ${code}. Start it from ${t.catalog_code}.`, { taskCatalogCode: t.catalog_code, code });
  }
  return t;
}

async function lockRun(c: Tx, ctx: Ctx, id: string) {
  const m = internal(ctx);
  const r = await one<{ id: string; organization_id: string; status: string; mode: string; project_id: string; task_id: string; client_id: string | null; evidence: unknown[]; approval_id: string | null; catalog_item_version_id: string }>(c,
    `select * from ops.workflow_runs where id=$1 and organization_id=$2 for update`, [id, m.organizationId]);
  if (!r) throw notFound('workflow run');
  await projectScope(c, ctx, r.project_id); // same answer for missing and out of scope
  const t = (await one<{ id: string; status: string; version: number; assignee_kind: string | null; assignee_id: string | null }>(c, `select id, status, version, assignee_kind, assignee_id from ops.tasks where id=$1 for update`, [r.task_id]))!;
  const manager = m.role === 'owner' || m.role === 'manager';
  const mine = t.assignee_kind === 'membership' && t.assignee_id === m.id;
  return { m, r, t, manager, mine };
}

export async function listProjectRuns(ctx: Ctx, projectId: string) {
  await projectScope(ctx.db, ctx, projectId);
  return many(ctx.db, `${RUN_SELECT} where r.project_id=$1 order by r.created_at desc limit 200`, [projectId]);
}

export async function getRun(ctx: Ctx, id: string) {
  const m = internal(ctx);
  const r = await one<{ project_id: string }>(ctx.db, `select project_id from ops.workflow_runs where id=$1 and organization_id=$2`, [id, m.organizationId]);
  if (!r) throw notFound('workflow run');
  await projectScope(ctx.db, ctx, r.project_id);
  return runView(ctx.db, id);
}

export interface EvidenceInput { note?: string | null; fileRef?: string | null; label?: string | null }

async function addEvidenceIn(c: Tx, ctx: Ctx, s: Awaited<ReturnType<typeof lockRun>>, e: EvidenceInput) {
  const note = e.note?.trim() || null;
  const fileRef = e.fileRef?.trim() || null;
  if (!note && !fileRef) throw invalid('Add an evidence note or a file reference.');
  const item = { label: e.label?.trim() || 'evidence', note, fileRef, by: s.m.id, at: ctx.now().toISOString() };
  await c.query(`update ops.workflow_runs set evidence = evidence || $2::jsonb, version=version+1, updated_at=now() where id=$1`, [s.r.id, JSON.stringify([item])]);
  // The same evidence on the task, in the task's own format.
  await c.query(`update ops.tasks set evidence = evidence || $2::jsonb, version=version+1, updated_at=now() where id=$1`, [s.t.id, JSON.stringify([{ label: item.label, ref: (fileRef ?? note)!.slice(0, 500) }])]);
  s.t.version += 1;
  s.r.evidence = [...s.r.evidence, item];
  await audit(c, ctx, { action: 'workflow_run.evidence', subjectType: 'workflow_run', subjectId: s.r.id, outcome: 'succeeded', scope: { task_id: s.t.id }, metadata: { has_note: Boolean(note), has_file: Boolean(fileRef) } });
}

export async function addEvidence(ctx: Ctx, id: string, e: EvidenceInput) {
  return tx(ctx.db, async (c) => {
    const s = await lockRun(c, ctx, id);
    if (!s.manager && !s.mine) throw invalid('Only the person doing this work, or a manager, adds evidence.');
    if (!WORKING.includes(s.r.status)) throw conflict('bad_state', `This run is ${s.r.status.replace(/_/g, ' ')}.`);
    await addEvidenceIn(c, ctx, s, e);
    return { ok: true };
  }).then(async (x) => ({ ...x, run: await runView(ctx.db, id) }));
}

/** Completion needs evidence (a note or a file reference) and moves the
 *  task through the normal task path: done for an owner or manager; in
 *  review when the assignee finishes (a manager then completes it). */
export async function completeRun(ctx: Ctx, id: string, e: EvidenceInput = {}) {
  await tx(ctx.db, async (c) => {
    const s = await lockRun(c, ctx, id);
    if (!s.manager && !s.mine) throw invalid('Only the person doing this work, or a manager, completes it.');
    if (!WORKING.includes(s.r.status)) throw conflict('bad_state', `This run is ${s.r.status.replace(/_/g, ' ')}.`);
    if (e.note?.trim() || e.fileRef?.trim()) await addEvidenceIn(c, ctx, s, e);
    const ok = (s.r.evidence as Array<{ note?: string | null; fileRef?: string | null }>).some((x) => (x.note ?? '').trim() || (x.fileRef ?? '').trim());
    if (!ok) throw conflict('evidence_required', 'Add the completion evidence (a note or a file reference) before completing this workflow.');
    const target = s.manager ? 'done' : 'in_review';
    if (s.t.status !== target) await moveTaskIn(c, ctx, s.t.id, target, s.t.version);
    const status = s.manager ? 'done' : 'needs_review';
    await c.query(`update ops.workflow_runs set status=$2, completed_at=case when $2='done' then now() end, version=version+1, updated_at=now() where id=$1`, [s.r.id, status]);
    await audit(c, ctx, { action: 'workflow_run.complete', subjectType: 'workflow_run', subjectId: s.r.id, outcome: 'succeeded', scope: { task_id: s.t.id }, metadata: { status } });
  });
  return { ok: true, run: await runView(ctx.db, id) };
}

export async function cancelRun(ctx: Ctx, id: string, reason: string) {
  await tx(ctx.db, async (c) => {
    const s = await lockRun(c, ctx, id);
    if (!s.manager) throw invalid('An owner or manager cancels a workflow run.');
    if (s.r.mode === 'owner_manual' && s.m.role !== 'owner') throw invalid('Only the owner cancels their own manual run.');
    if (!OPEN.includes(s.r.status)) throw conflict('bad_state', `This run is ${s.r.status}.`);
    if (s.t.status !== 'done' && s.t.status !== 'cancelled') await moveTaskIn(c, ctx, s.t.id, 'cancelled', s.t.version);
    await c.query(`update ops.workflow_runs set status='cancelled', cancel_reason=$2, version=version+1, updated_at=now() where id=$1`, [s.r.id, reason]);
    await c.query(`update ops.approvals set status='invalidated', decided_at=now(), reason='run cancelled' where kind='workflow_run' and subject_id=$1 and status='pending'`, [s.r.id]);
    await audit(c, ctx, { action: 'workflow_run.cancel', subjectType: 'workflow_run', subjectId: s.r.id, outcome: 'succeeded', metadata: { reason } });
  });
  return { ok: true, run: await runView(ctx.db, id) };
}

/** Called by approvals.decide (owner + step-up already checked). Approve →
 *  in progress (the task too); reject → cancelled (the task too). Returns
 *  a reason when the approval must be invalidated instead. */
export async function applyRunDecision(c: Tx, ctx: Ctx, a: { subject_id: string; subject_hash: string; organization_id: string }, approve: boolean): Promise<string | null> {
  const r = await one<{ id: string; status: string; mode: string; catalog_item_id: string; catalog_item_version_id: string; assignee_kind: string | null; assignee_id: string | null; client_id: string | null; project_id: string; task_id: string; authorization_result: Record<string, unknown> | null }>(c,
    `select * from ops.workflow_runs where id=$1 and organization_id=$2 for update`, [a.subject_id, a.organization_id]);
  if (!r) return 'workflow run no longer exists';
  if (r.status !== 'awaiting_approval') return 'workflow run is no longer waiting for approval';
  const v = (await one<{ content_hash: string; status: string }>(c, `select content_hash, status from ops.catalog_item_versions where id=$1`, [r.catalog_item_version_id]))!;
  if (runHash(r, v.content_hash, r.authorization_result) !== a.subject_hash) return 'workflow run changed since it was requested';
  const t = (await one<{ id: string; status: string; version: number }>(c, `select id, status, version from ops.tasks where id=$1 for update`, [r.task_id]))!;
  const code = (await one<{ code: string }>(c, `select code from ops.catalog_items where id=$1`, [r.catalog_item_id]))!.code;
  if (approve) {
    const use = await isUsable(c, CATALOG, r.catalog_item_version_id, a.organization_id);
    if (!use.usable) return `the workflow version is no longer usable: ${use.reason}`;
    const auth = r.authorization_result ?? {};
    // The grant must still allow it (revoked, expired or over budget → invalidated).
    const again = await authorizeExecution(ctx, a.organization_id, {
      subject: r.assignee_kind === 'agent' ? { kind: 'agent', agentId: r.assignee_id! } : { kind: 'membership', membershipId: r.assignee_id! },
      itemOrModuleCode: code, actionClass: String(auth.actionClass ?? 'draft'), estimatedCostMinor: Number(auth.estimatedCostMinor ?? 0), scope: 'catalog_item',
      ...(r.client_id ? { clientId: r.client_id } : {}),
    });
    if (again.decision === 'denied') return `the execution gate now refuses it: ${again.reasons.join(' ')}`;
    if (t.status === 'todo') await moveTaskIn(c, ctx, t.id, 'in_progress', t.version);
    await c.query(`update ops.workflow_runs set status='in_progress', authorization_result = authorization_result || $2::jsonb, version=version+1, updated_at=now() where id=$1`,
      [r.id, JSON.stringify({ ownerApproved: true, approvedAt: ctx.now().toISOString() })]);
    if (again.grantId) await recordExecutionUsage(c, a.organization_id, { grantId: again.grantId, code, actionClass: String(auth.actionClass ?? 'draft'), amountMinor: Number(auth.estimatedCostMinor ?? 0), idempotencyKey: `workflow_run:${r.id}` });
  } else {
    if (t.status !== 'done' && t.status !== 'cancelled') await moveTaskIn(c, ctx, t.id, 'cancelled', t.version);
    await c.query(`update ops.workflow_runs set status='cancelled', cancel_reason='The owner rejected this run.', version=version+1, updated_at=now() where id=$1`, [r.id]);
  }
  await audit(c, ctx, { action: approve ? 'workflow_run.approve' : 'workflow_run.reject', subjectType: 'workflow_run', subjectId: r.id, outcome: 'succeeded' });
  return null;
}

// ── Field guide import (a thin wrapper over the catalog importer) ──────
export const FIELD_GUIDE_PATH = join(process.cwd(), 'ops', 'catalog', 'field-guide-v1.json');

export async function fieldGuideRows(path = FIELD_GUIDE_PATH): Promise<unknown[]> {
  const doc = JSON.parse(await readFile(path, 'utf8')) as { rows: unknown[] };
  if (!Array.isArray(doc.rows)) throw new Error('field guide file has no rows');
  return doc.rows;
}

/** Owner only. dry_run validates all 137 rows and writes nothing to the
 *  catalog; apply (owner + step-up) creates DRAFT versions only. */
export async function importFieldGuide(ctx: Ctx, i: { mode: 'dry_run' } | { mode: 'apply'; batchId: string }) {
  requireRole(ctx, 'owner');
  if (i.mode === 'apply') return catalogImportApply(ctx, i.batchId);
  const r = await catalogImportDryRun(ctx, { format: 'json', source: 'owner_catalog', rows: await fieldGuideRows() });
  const { needs_owner_input: needs, ...rest } = r.manifest;
  return { ...r, manifest: { ...rest, needs_owner_input_count: needs.length } };
}
