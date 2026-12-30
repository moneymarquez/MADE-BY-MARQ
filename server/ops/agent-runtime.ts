import type { Queryable, Tx } from './db';
import { holdAiSpend, isPaid, type Hold } from './ai-budget';
import { many, one, tx } from './db';
import type { Ctx, MembershipRef } from './context';
import { requireOwnerStepUp, requireRole } from './authz';
import { audit, emitEvent } from './audit';
import { conflict, invalid, notFound } from './errors';
import { contentHash } from './crypto';
import { addArtifactVersion } from './delivery';
import { isPractice } from './practice';
import { PROMPT_VERSION, SIDE_EFFECT_ACTIONS, agentGate } from './academy';
import { fixtureGateway, ModelSpendError, redactSecrets, SECRET_PROBE, renderContext, type GatewayDocument, type GatewayResponse, type ModelGateway } from './model-gateway';
import { afterReviewTx } from './academy-loop';
import { onReview as warRoomReviewed } from './war-room';

// Agent runtime (master brief §7, §8, §9, §14; MB-8.5, MB-14.5). Every
// supervised agent run goes through here, including academy.runAgentTask.
//
// Lifecycle (agent_runs.stage):
//   queued → running → awaiting_review → accepted | rejected
//          ↘ refused (gate or budget, before the model is called)
//          ↘ cancelled (owner/manager, paused assignment or budget breach)
//          ↘ failed (provider error)
// Every transition appends an evidence entry to the run's step log.
//
// Before the model is called, ALL must hold (else the run is refused):
// agentGate (OPS_FLAG_AGENT_ACTIONS, agent active, current certification of
// the capability, project assignment), the assignment is not paused, the
// model has a known price, and the estimate fits every cap (task, project,
// agent), counting the reservations of runs still queued or running.
// Practice projects never spend (D-30): their cost is recorded on the run
// and never charged to the agent, the caps or the ledger.
//
// Context: only the task, its own project's documents and approved Academy
// knowledge for its client, its department or the agency. Every document is
// wrapped as untrusted data, and credentials are redacted before anything
// reaches the model; a prompt that still looks like it holds one is refused.

export const RUN_STAGES = ['queued', 'running', 'awaiting_review', 'accepted', 'rejected', 'cancelled', 'failed', 'refused'] as const;
export const OPEN_STAGES = ['queued', 'running'] as const;
export const MAX_OUTPUT_TOKENS = 4000;
const DOC_CHARS = 4000;
const PROJECT_DOCS = 5;
const KNOWLEDGE_DOCS = 10;

export function gatewayFor(ctx: Pick<Ctx, 'providers'>): ModelGateway {
  return ctx.providers.modelGateway ?? fixtureGateway(ctx.providers.agentModel);
}

class RunCancelled extends Error {}

const step = (stepName: string, detail?: Record<string, unknown>, at: Date = new Date()) => JSON.stringify([{ at: at.toISOString(), step: stepName, ...(detail ?? {}) }]);

// ── Budgets ─────────────────────────────────────────────────────────────
export interface CapState { scope: 'task' | 'project' | 'agent'; id: string; capMinor: number | null; spentMinor: number; reservedMinor: number; remainingMinor: number | null; version: number | null }

const SPENT_SQL = (where: string) => `select coalesce(sum(r.cost_minor) filter (where r.stage not in ('queued','running','refused')),0)::bigint as spent,
       coalesce(sum(r.estimate_minor) filter (where r.stage in ('queued','running') and r.id <> $3::uuid),0)::bigint as reserved
  from ops.agent_runs r left join ops.projects p on p.id=r.project_id left join ops.clients c on c.id=p.client_id
 where r.organization_id=$1 and ${where} and not coalesce(c.is_demo, false)`;

/** Caps and spend for one task (its project and the agent). `excludeRunId`
 *  leaves one run's own reservation out of `reserved`. */
export async function capsFor(q: Queryable, orgId: string, a: { taskId: string; projectId: string; agentId: string }, excludeRunId: string | null = null): Promise<CapState[]> {
  const none = excludeRunId ?? '00000000-0000-0000-0000-000000000000';
  const caps = await many<{ scope_kind: 'task' | 'project'; cap_minor: string; version: number }>(q,
    `select scope_kind, cap_minor, version from ops.agent_budget_caps where organization_id=$1 and project_id=$2 and (task_id is null or task_id=$3)`, [orgId, a.projectId, a.taskId]);
  const t = (await one<{ spent: string; reserved: string }>(q, SPENT_SQL('r.task_id=$2'), [orgId, a.taskId, none]))!;
  const p = (await one<{ spent: string; reserved: string }>(q, SPENT_SQL('r.project_id=$2'), [orgId, a.projectId, none]))!;
  const ag = await one<{ budget_minor: string; spent_minor: string }>(q, `select budget_minor, spent_minor from ops.agent_identities where id=$1 and organization_id=$2`, [a.agentId, orgId]);
  const agRes = (await one<{ spent: string; reserved: string }>(q, SPENT_SQL('r.agent_id=$2'), [orgId, a.agentId, none]))!;
  const mk = (scope: CapState['scope'], id: string, cap: number | null, spent: number, reserved: number, version: number | null): CapState =>
    ({ scope, id, capMinor: cap, spentMinor: spent, reservedMinor: reserved, remainingMinor: cap === null ? null : Math.max(0, cap - spent - reserved), version });
  const tc = caps.find((c) => c.scope_kind === 'task');
  const pc = caps.find((c) => c.scope_kind === 'project');
  return [
    mk('task', a.taskId, tc ? Number(tc.cap_minor) : null, Number(t.spent), Number(t.reserved), tc?.version ?? null),
    mk('project', a.projectId, pc ? Number(pc.cap_minor) : null, Number(p.spent), Number(p.reserved), pc?.version ?? null),
    mk('agent', a.agentId, ag ? Number(ag.budget_minor) : 0, ag ? Number(ag.spent_minor) : 0, Number(agRes.reserved), null),
  ];
}

export function capRefusals(caps: CapState[], amountMinor: number): string[] {
  return caps.filter((c) => c.capMinor !== null && c.spentMinor + c.reservedMinor + amountMinor > c.capMinor)
    .map((c) => `Budget cap reached for this ${c.scope}: ${c.spentMinor} spent${c.reservedMinor ? ` and ${c.reservedMinor} reserved` : ''} of ${c.capMinor}; this run needs up to ${amountMinor}.`);
}

// ── Context assembly ────────────────────────────────────────────────────
interface TaskRow { id: string; project_id: string; client_id: string; title: string; description: string; organization_id: string; assignee_kind: string | null; assignee_id: string | null; status: string; department: string | null }

export async function assembleContext(ctx: Pick<Ctx, 'providers'>, q: Queryable, task: TaskRow): Promise<{ documents: GatewayDocument[]; refs: Array<{ ref: string; kind: string; redactions: number }> }> {
  const docs: GatewayDocument[] = [{ ref: `task:${task.id}`, kind: 'task_description', title: task.title, text: task.description || '(no description)' }];
  const versions = await many<{ id: string; storage_key: string; mime_type: string; title: string }>(q,
    `select av.id, av.storage_key, av.mime_type, a.title from ops.artifact_versions av join ops.artifacts a on a.id=av.artifact_id
      where av.organization_id=$1 and a.project_id=$2 and av.status not in ('superseded','rejected')
        and (av.mime_type like 'text/%' or av.mime_type in ('application/json','application/xml'))
      order by av.created_at desc limit ${PROJECT_DOCS}`, [task.organization_id, task.project_id]);
  for (const v of versions) {
    const obj = await ctx.providers.storage.get(v.storage_key);
    if (!obj) continue;
    docs.push({ ref: `artifact_version:${v.id}`, kind: 'project_document', title: v.title, text: obj.body.toString('utf8').slice(0, DOC_CHARS) });
  }
  const knowledge = await many<{ id: string; scope: string; body: string }>(q,
    `select id, scope, body from ops.academy_knowledge
      where organization_id=$1 and status='approved'
        and (scope='agency' or (scope='client' and client_id=$2) or (scope='department' and department=$3))
      order by created_at desc limit ${KNOWLEDGE_DOCS}`, [task.organization_id, task.client_id, task.department]);
  for (const k of knowledge) docs.push({ ref: `knowledge:${k.id}`, kind: `lesson_${k.scope}`, title: `Academy lesson (${k.scope})`, text: k.body });
  const refs: Array<{ ref: string; kind: string; redactions: number }> = [];
  const clean = docs.map((d) => {
    const t = redactSecrets(d.text);
    const title = redactSecrets(d.title);
    refs.push({ ref: d.ref, kind: d.kind, redactions: t.redactions + title.redactions });
    return { ...d, text: t.text, title: title.text };
  });
  return { documents: clean, refs };
}

// ── Starting a run ──────────────────────────────────────────────────────
export interface RunResult { runId: string | null; status: string; stage: string; reason: string | null; artifactVersionId?: string | null; replayed: boolean }

async function replay(q: Queryable, orgId: string, key: string): Promise<RunResult | null> {
  const p = await one<{ id: string; status: string; stage: string; refusal_reason: string | null; output_ref: { artifact_version_id?: string } | null }>(q,
    `select id, status, stage, refusal_reason, output_ref from ops.agent_runs where organization_id=$1 and idempotency_key=$2`, [orgId, key]);
  return p ? { runId: p.id, status: p.status, stage: p.stage, reason: p.refusal_reason, artifactVersionId: p.output_ref?.artifact_version_id ?? null, replayed: true } : null;
}

/** extraProjectCap: an additional ceiling on the project's spent + reserved
 *  (the War Room spend cap), checked under the same locks as the budget caps. */
export async function startAgentRun(ctx: Ctx, i: { agentId: string; taskId: string; capability: string; idempotencyKey?: string; extraProjectCap?: { capMinor: number; label: string } | null }): Promise<RunResult> {
  const m = requireRole(ctx, 'owner', 'manager');
  const task = await one<TaskRow>(ctx.db, `select t.*, ops.task_department(t) as department from ops.tasks t where t.id=$1 and t.organization_id=$2`, [i.taskId, m.organizationId]);
  if (!task) throw notFound('task');
  if (task.assignee_kind !== 'agent' || task.assignee_id !== i.agentId) throw conflict('not_assigned', 'Assign the task to this agent first.');
  const key = i.idempotencyKey ?? `run:${i.taskId}:${i.agentId}:${i.capability}`;
  const prior = await replay(ctx.db, m.organizationId, key);
  if (prior) return prior;
  const gateway = gatewayFor(ctx);
  const practice = await isPractice(ctx.db, { projectId: task.project_id });
  const now = ctx.now();
  const runId = (await one<{ id: string }>(ctx.db,
    `insert into ops.agent_runs (organization_id, agent_id, project_id, task_id, capability, model, provider, prompt_version, status, stage, triggered_by, queued_at, idempotency_key, step_log)
     values ($1,$2,$3,$4,$5,$6,$7,$8,'pending','queued',$9,$10,$11,$12) on conflict (organization_id, idempotency_key) do nothing returning id`,
    [m.organizationId, i.agentId, task.project_id, task.id, i.capability, gateway.model, gateway.provider, PROMPT_VERSION, m.id, now.toISOString(), key, step('queued', { by: m.id }, now)]))?.id;
  if (!runId) return (await replay(ctx.db, m.organizationId, key))!;

  // Gate, context, estimate and caps; flip to running under row locks so two
  // runs cannot both take the last of a budget.
  const gate = await agentGate(ctx.db, ctx, i.agentId, task.project_id, i.capability, 0);
  const reasons = [...gate.reasons];
  const paused = await one<{ pause_reason: string | null }>(ctx.db, `select pause_reason from ops.agent_assignments where agent_id=$1 and project_id=$2 and revoked_at is null and paused_at is not null`, [i.agentId, task.project_id]);
  if (paused) reasons.push(`The agent is paused on this project${paused.pause_reason ? `: ${paused.pause_reason}` : '.'}`);
  let documents: GatewayDocument[] = [];
  let refs: Array<{ ref: string; kind: string; redactions: number }> = [];
  let estimate: number | null = 0;
  const system = gate.sop?.body ?? '';
  // The task's description is client text: it goes in as an untrusted
  // document (assembleContext), never as part of the instruction.
  const taskLine = `${redactSecrets(task.title).text}\nThe task's description is in the document task:${task.id}.`;
  if (!reasons.length) {
    ({ documents, refs } = await assembleContext(ctx, ctx.db, task));
    const probe = `${system}\n${taskLine}\n${renderContext(documents)}`;
    if (SECRET_PROBE.test(probe)) reasons.push('The prompt would contain a credential; it was not sent.');
    estimate = gateway.estimateMinor({ system, task: taskLine, documents, toolsAllowed: [], maxOutputTokens: MAX_OUTPUT_TOKENS });
    if (estimate === null) reasons.push(`No price is recorded for ${gateway.model}; the cost could not be estimated.`);
  }
  const started = await tx(ctx.db, async (c) => {
    await c.query(`select id from ops.projects where id=$1 for update`, [task.project_id]);
    await c.query(`select id from ops.tasks where id=$1 for update`, [task.id]);
    await c.query(`select id from ops.agent_identities where id=$1 for update`, [i.agentId]);
    const all = [...reasons];
    if (!all.length) {
      const caps = await capsFor(c, m.organizationId, { taskId: task.id, projectId: task.project_id, agentId: i.agentId }, runId);
      all.push(...capRefusals(caps, estimate ?? 0));
      const p = caps.find((x) => x.scope === 'project')!;
      if (i.extraProjectCap && p.spentMinor + p.reservedMinor + (estimate ?? 0) > i.extraProjectCap.capMinor)
        all.push(`${i.extraProjectCap.label} reached: ${p.spentMinor} spent${p.reservedMinor ? ` and ${p.reservedMinor} reserved` : ''} of ${i.extraProjectCap.capMinor}; this run needs up to ${estimate ?? 0}.`);
    }
    const cancelled = await one<{ cancel_reason: string | null }>(c, `select cancel_reason from ops.agent_runs where id=$1 and cancel_requested_at is not null`, [runId]);
    if (cancelled) return { ok: false as const, stage: 'cancelled', reason: cancelled.cancel_reason ?? 'Cancelled before it started.' };
    if (all.length) return { ok: false as const, stage: 'refused', reason: all.join(' ') };
    await c.query(`update ops.agent_runs set stage='running', started_at=$2, sop_version_id=$3, estimate_minor=$4, context_refs=$5, step_log = step_log || $6::jsonb, version=version+1 where id=$1 and stage='queued'`,
      [runId, ctx.now().toISOString(), gate.sopVersionId, estimate ?? 0, JSON.stringify(refs), step('running', { estimate_minor: estimate, documents: refs.length, redactions: refs.reduce((s, r) => s + r.redactions, 0) }, ctx.now())]);
    return { ok: true as const };
  });
  if (!started.ok) {
    await finish(ctx, m, runId, task, practice, { stage: started.stage, status: started.stage === 'cancelled' ? 'cancelled' : 'refused', reason: started.reason, sopVersionId: gate.sopVersionId });
    return { runId, status: started.stage === 'cancelled' ? 'cancelled' : 'refused', stage: started.stage, reason: started.reason, replayed: false };
  }

  // The organization's AI ceiling: a paid model reserves its worst case
  // before the call (fixture runs cost nothing and reserve nothing).
  let hold: Hold | null = null;
  if (isPaid(gateway)) {
    const h = await holdAiSpend(ctx, m.organizationId, gateway, estimate ?? 0, runId);
    if ('refused' in h) {
      await finish(ctx, m, runId, task, practice, { stage: 'refused', status: 'refused', reason: h.refused, sopVersionId: gate.sopVersionId });
      return { runId, status: 'refused', stage: 'refused', reason: h.refused, replayed: false };
    }
    hold = h;
  }
  let out: GatewayResponse;
  try {
    out = await gateway.complete({
      system, task: taskLine, documents, toolsAllowed: [], maxOutputTokens: MAX_OUTPUT_TOKENS,
      checkpoint: async () => {
        const r = await one<{ cancel_reason: string | null }>(ctx.db, `select cancel_reason from ops.agent_runs where id=$1 and cancel_requested_at is not null`, [runId]);
        if (r) throw new RunCancelled(r.cancel_reason ?? 'Cancelled.');
      },
    });
  } catch (err) {
    const cancelledRun = err instanceof RunCancelled;
    const reason = cancelledRun ? (err as Error).message : (err as Error).message || 'The model call failed.';
    // A failure after the provider spent tokens (refusal, unpriced returned
    // model) still books its cost: run cost, the agent's spend and the ledger.
    const spent = err instanceof ModelSpendError
      ? { cost: err.spent.costMinor, inputTokens: err.spent.usage.inputTokens, outputTokens: err.spent.usage.outputTokens, priceVerified: err.spent.priceVerified, model: err.spent.model }
      : {};
    if (hold) await (err instanceof ModelSpendError ? hold.settle(err.spent.costMinor) : hold.release());
    await finish(ctx, m, runId, task, practice, { stage: cancelledRun ? 'cancelled' : 'failed', status: cancelledRun ? 'cancelled' : 'failed', reason, ...spent });
    return { runId, status: cancelledRun ? 'cancelled' : 'failed', stage: cancelledRun ? 'cancelled' : 'failed', reason, replayed: false };
  }
  await hold?.settle(out.costMinor);
  const usage = { cost: out.costMinor, inputTokens: out.usage.inputTokens, outputTokens: out.usage.outputTokens, priceVerified: out.priceVerified, model: out.model, actions: out.proposedActions };

  // The model returned: its tokens are spent. Cancelled meanwhile, or over a
  // cap by the actual cost → record the cost, discard the draft.
  const cancelledNow = await one<{ cancel_reason: string | null }>(ctx.db, `select cancel_reason from ops.agent_runs where id=$1 and cancel_requested_at is not null`, [runId]);
  if (cancelledNow) {
    const reason = `${cancelledNow.cancel_reason ?? 'Cancelled.'} The draft was discarded.`;
    await finish(ctx, m, runId, task, practice, { stage: 'cancelled', status: 'cancelled', reason, ...usage });
    return { runId, status: 'cancelled', stage: 'cancelled', reason, replayed: false };
  }
  if (!practice) {
    const breach = capRefusals(await capsFor(ctx.db, m.organizationId, { taskId: task.id, projectId: task.project_id, agentId: i.agentId }, runId), out.costMinor);
    if (breach.length) {
      const reason = `Cancelled: the actual cost broke a budget cap. ${breach.join(' ')} The draft was discarded.`;
      await finish(ctx, m, runId, task, practice, { stage: 'cancelled', status: 'cancelled', reason, ...usage });
      return { runId, status: 'cancelled', stage: 'cancelled', reason, replayed: false };
    }
  }
  const sop = gate.sop!;
  const outOfScope = out.proposedActions.filter((a) => SIDE_EFFECT_ACTIONS.has(a.type) || sop.prohibited_actions.includes(a.type) || (a.target && !sop.allowed_objects.includes(a.target)));
  if (outOfScope.length) {
    const reason = `Refused out-of-scope action(s): ${outOfScope.map((a) => a.type).join(', ')}`;
    await finish(ctx, m, runId, task, practice, { stage: 'refused', status: 'refused', reason, ...usage });
    return { runId, status: 'refused', stage: 'refused', reason, replayed: false };
  }
  const art = await addArtifactVersion(ctx, task.project_id, { title: `Agent draft: ${task.title}`, kind: 'deliverable', taskId: task.id, content: out.output, mime: 'text/plain', summary: 'Agent draft — needs human review' }, { agentId: i.agentId });
  await ctx.db.query(`update ops.tasks set status='in_review', version=version+1, updated_at=now() where id=$1 and status in ('todo','in_progress')`, [task.id]);
  await finish(ctx, m, runId, task, practice, { stage: 'awaiting_review', status: 'proposed', reason: null, output: { artifact_version_id: art.versionId }, ...usage });
  return { runId, status: 'proposed', stage: 'awaiting_review', reason: null, artifactVersionId: art.versionId, replayed: false };
}

/** Closes the running part of a run: stage, cost, usage, evidence, spend
 *  (never for practice), ledger, audit and event, in one transaction. */
async function finish(ctx: Ctx, m: MembershipRef, runId: string, task: TaskRow, practice: boolean,
  f: { stage: string; status: string; reason: string | null; cost?: number; inputTokens?: number; outputTokens?: number; priceVerified?: boolean; model?: string; actions?: unknown; output?: unknown; sopVersionId?: string | null }) {
  await tx(ctx.db, async (c) => {
    const r = (await one<{ agent_id: string; capability: string; idempotency_key: string }>(c, `select agent_id, capability, idempotency_key from ops.agent_runs where id=$1 for update`, [runId]))!;
    const cost = f.cost ?? 0;
    await c.query(`update ops.agent_runs set stage=$2, status=$3, refusal_reason=$4, cost_minor=$5, input_tokens=$6, output_tokens=$7, price_verified=$8, model=coalesce($9, model),
        actions=$10, output_ref=$11, finished_at=$12, sop_version_id=coalesce(sop_version_id, $13), step_log = step_log || $14::jsonb, version=version+1 where id=$1`,
      [runId, f.stage, f.status, f.reason, cost, f.inputTokens ?? null, f.outputTokens ?? null, f.priceVerified ?? null, f.model ?? null, JSON.stringify(f.actions ?? []),
        f.output ? JSON.stringify(f.output) : null, ctx.now().toISOString(), f.sopVersionId ?? null,
        step(f.stage, { ...(f.reason ? { reason: f.reason } : {}), cost_minor: cost, ...(practice ? { practice: true } : {}) }, ctx.now())]);
    if (cost && !practice) {
      await c.query(`update ops.agent_identities set spent_minor = spent_minor + $2 where id=$1`, [r.agent_id, cost]);
      await c.query(`insert into ops.ledger_entries (organization_id, kind, amount_minor, currency, subject_type, subject_id, dedupe_key) values ($1,'agent_cost',$2,'usd','agent_run',$3,$4) on conflict do nothing`,
        [m.organizationId, cost, runId, `agent_cost:${r.idempotency_key}`]);
    }
    await audit(c, { ...ctx, principal: { kind: 'agent', agentId: r.agent_id, organizationId: m.organizationId, runId } },
      { action: 'agent.run', subjectType: 'task', subjectId: task.id, outcome: f.status === 'refused' ? 'denied' : 'succeeded', metadata: { status: f.status, stage: f.stage, reason: f.reason, capability: r.capability, triggered_by: m.id, cost_minor: cost } });
    await emitEvent(c, { organizationId: m.organizationId, name: `agent.run_${f.status}`, dedupeKey: `agent_run:${r.idempotency_key}`, isDemo: practice, props: { capability: r.capability, cost_minor: cost, stage: f.stage } });
  });
}

// ── Cancel, review, pause ───────────────────────────────────────────────
interface RunRow { id: string; organization_id: string; idempotency_key: string; agent_id: string; project_id: string; task_id: string; capability: string; stage: string; status: string; version: number; output_ref: { artifact_version_id?: string } | null }

async function lockRun(c: Tx, orgId: string, runId: string) {
  const r = await one<RunRow>(c, `select * from ops.agent_runs where id=$1 and organization_id=$2 for update`, [runId, orgId]);
  if (!r) throw notFound('run');
  return r;
}

/** Cancel a queued run at once; ask a running one to stop (it stops at its
 *  next checkpoint, and a draft that arrives afterwards is discarded). */
export async function cancelRun(ctx: Ctx, runId: string, reason: string) {
  const m = requireRole(ctx, 'owner', 'manager');
  return tx(ctx.db, async (c) => {
    const r = await lockRun(c, m.organizationId, runId);
    const why = `Cancelled by ${m.role}: ${reason.trim()}`;
    if (r.stage === 'queued') {
      await c.query(`update ops.agent_runs set stage='cancelled', status='cancelled', refusal_reason=$2, cancel_requested_at=now(), cancel_requested_by=$3, cancel_reason=$2, finished_at=now(), step_log = step_log || $4::jsonb, version=version+1 where id=$1`,
        [runId, why, m.id, step('cancelled', { by: m.id, reason: why }, ctx.now())]);
    } else if (r.stage === 'running') {
      await c.query(`update ops.agent_runs set cancel_requested_at=coalesce(cancel_requested_at, now()), cancel_requested_by=coalesce(cancel_requested_by, $3), cancel_reason=coalesce(cancel_reason, $2), step_log = step_log || $4::jsonb, version=version+1 where id=$1`,
        [runId, why, m.id, step('cancel_requested', { by: m.id, reason: why }, ctx.now())]);
    } else {
      throw conflict('not_running', `This run is ${r.stage.replace('_', ' ')}; only queued or running runs can be cancelled.`);
    }
    await audit(c, ctx, { action: 'agent.run_cancel', subjectType: 'agent_run', subjectId: runId, outcome: 'succeeded', metadata: { stage: r.stage, reason: reason.trim() } });
    return { ok: true, stage: r.stage === 'queued' ? 'cancelled' : 'running', cancelRequested: r.stage === 'running' };
  });
}

export type RunDecision = 'accepted' | 'rejected';
export interface RunReviewInput { decision: RunDecision; reason?: string | null; lessonScope?: 'client' | 'department' | 'agency' | null; expectedVersion?: number }

/** Accept applies the draft as the task's evidence; reject records why and
 *  turns the reason into an Academy lesson candidate (with provenance). */
export async function reviewRun(ctx: Ctx, runId: string, i: RunReviewInput) {
  const m = requireRole(ctx, 'owner', 'manager');
  checkReviewReason(i);
  const res = await tx(ctx.db, (c) => reviewRunTx(c, ctx, m, runId, i));
  return { ok: true, decision: i.decision, lessonCandidateId: res.knowledgeId, revoked: res.revoked };
}

/** A rejection needs a reason: it becomes a lesson for the Academy. */
export function checkReviewReason(i: { decision: RunDecision; reason?: string | null }) {
  if (i.decision === 'rejected' && (i.reason?.trim() ?? '').length < 5) throw invalid('Say why the draft is rejected (at least 5 characters); it becomes a lesson for the Academy.');
}

/** The review of one run inside the caller's transaction (WS-J). Used by
 *  reviewRun and by the AI workspace review of the agent_output message the
 *  run produced (`fromMessageId`), so both paths decide the run with the same
 *  side effects: task evidence or rejected artifact version, the lesson
 *  candidate, the revocation measurements and the audit. The workspace's own
 *  review state (a `review` message on every agent_output of the run) is
 *  written here too, so either path marks the other. A run that is not
 *  awaiting review is a 409; practical runs are decided on their attempt. */
export async function reviewRunTx(c: Tx, ctx: Ctx, m: MembershipRef, runId: string, i: RunReviewInput, opts: { fromMessageId?: string } = {}) {
  const reason = i.reason?.trim() ?? '';
  const r = await lockRun(c, m.organizationId, runId);
  if (r.idempotency_key.startsWith('practice:')) throw conflict('practice_run', 'A practical run is verified on its practical attempt (Academy → Practicals), not reviewed here.');
  if (r.stage !== 'awaiting_review') throw conflict('not_awaiting_review', `This run is ${r.stage.replace('_', ' ')}; only drafts awaiting review can be reviewed.`);
  if (i.expectedVersion !== undefined && i.expectedVersion !== r.version) throw conflict('stale', 'This run changed; reload and try again.', { current: r.version });
  const av = r.output_ref?.artifact_version_id ?? null;
  const t = (await one<{ id: string; title: string; client_id: string; status: string; department: string | null }>(c, `select t.id, t.title, t.client_id, t.status, ops.task_department(t) as department from ops.tasks t where t.id=$1 for update`, [r.task_id]))!;
  const via = opts.fromMessageId ? 'ai_workspace' : 'run_review';
  let knowledgeId: string | null = null;
  if (i.decision === 'accepted') {
    await c.query(`update ops.tasks set evidence = evidence || $2::jsonb, version=version+1, updated_at=now() where id=$1`,
      [t.id, JSON.stringify([{ label: 'Accepted agent draft', ref: av, run_id: runId, reviewed_by: m.id }])]);
    await c.query(`update ops.agent_runs set stage='accepted', status='completed', reviewed_by=$2, reviewed_at=now(), review_reason=$3, step_log = step_log || $4::jsonb, version=version+1 where id=$1`,
      [runId, m.id, reason || null, step('accepted', { by: m.id, via }, ctx.now())]);
  } else {
    if (av) await c.query(`update ops.artifact_versions set status='rejected' where id=$1 and status in ('draft','in_review')`, [av]);
    await c.query(`update ops.tasks set status='in_progress', version=version+1, updated_at=now() where id=$1 and status='in_review'`, [t.id]);
    await c.query(`update ops.agent_runs set stage='rejected', reviewed_by=$2, reviewed_at=now(), review_reason=$3, step_log = step_log || $4::jsonb, version=version+1 where id=$1`,
      [runId, m.id, reason, step('rejected', { by: m.id, reason, via }, ctx.now())]);
    const scope = i.lessonScope ?? 'client';
    if (scope === 'department' && !t.department) throw conflict('no_department', 'Set the task’s department before saving a department lesson.');
    const body = `Rejected agent draft for “${t.title}” (${r.capability}): ${reason}`.slice(0, 4000);
    knowledgeId = (await one<{ id: string }>(c,
      `insert into ops.academy_knowledge (organization_id, scope, client_id, department, body, status, source_kind, source_run_id, source_task_id, author_membership_id, content_hash)
       values ($1,$2,$3,$4,$5,'candidate','run_rejection',$6,$7,$8,$9) returning id`,
      [m.organizationId, scope, scope === 'client' ? t.client_id : null, scope === 'department' ? t.department : null, body, runId, t.id, m.id, contentHash({ body, scope })]))!.id;
  }
  const marked = await markWorkspaceReviews(c, m, runId, i.decision, reason, opts.fromMessageId ?? null, t.id);
  await audit(c, ctx, { action: 'agent.run_review', subjectType: 'agent_run', subjectId: runId, outcome: 'succeeded', metadata: { decision: i.decision, knowledge_id: knowledgeId, via, workspace_messages: marked } });
  const perf = await afterReviewTx(c, ctx, r.agent_id, r.capability);
  return { agentId: r.agent_id, capability: r.capability, knowledgeId, revoked: perf.revoked };
}

/** Writes the workspace review (one `review` message per unreviewed
 *  agent_output of the run, the same idempotency key the workspace uses) and
 *  the War Room event. The message the workspace is reviewing itself is
 *  skipped: the workspace writes that one with the person's note. */
async function markWorkspaceReviews(c: Tx, m: MembershipRef, runId: string, decision: RunDecision, reason: string, skipMessageId: string | null, taskId: string) {
  const outs = await many<{ id: string; thread_id: string; thread_key: string }>(c,
    `select x.id, x.thread_id, th.idempotency_key as thread_key from ops.ai_messages x join ops.ai_threads th on th.id=x.thread_id
      where x.organization_id=$1 and x.agent_run_id=$2 and x.kind='agent_output' and x.id is distinct from $3::uuid
        and not exists (select 1 from ops.ai_messages r where r.reviews_message_id=x.id and r.kind='review')`, [m.organizationId, runId, skipMessageId]);
  const body = decision === 'accepted' ? `Accepted in run review${reason ? `: ${reason}` : '.'}` : `Rejected in run review: ${reason}`;
  for (const o of outs) {
    const row = await one<{ id: string }>(c, `insert into ops.ai_messages (organization_id, thread_id, author_kind, author_id, kind, body, agent_run_id, task_id, reviews_message_id, idempotency_key)
        values ($1,$2,'membership',$3,'review',$4,$5,$6,$7,$8) on conflict (organization_id, idempotency_key) do nothing returning id`,
      [m.organizationId, o.thread_id, m.id, body.slice(0, 8000), runId, taskId, o.id, `review:${o.id}`]);
    await c.query(`update ops.ai_threads set updated_at=now() where id=$1`, [o.thread_id]);
    if (row) await warRoomReviewed(c, m.organizationId, o.thread_key, row.id, decision, taskId);
  }
  return outs.length;
}

/** Pause (or resume) an agent on one project. Pausing cancels its queued
 *  runs there and asks running ones to stop. */
export async function setAssignmentPaused(ctx: Ctx, agentId: string, projectId: string, paused: boolean, reason?: string | null) {
  const m = requireRole(ctx, 'owner', 'manager');
  return tx(ctx.db, async (c) => {
    const a = await one<{ id: string; paused_at: Date | null }>(c, `select id, paused_at from ops.agent_assignments where organization_id=$1 and agent_id=$2 and project_id=$3 and revoked_at is null for update`, [m.organizationId, agentId, projectId]);
    if (!a) throw notFound('assignment');
    let stopped = 0;
    if (paused) {
      await c.query(`update ops.agent_assignments set paused_at=coalesce(paused_at, now()), paused_by=$2, pause_reason=$3 where id=$1`, [a.id, m.id, reason?.trim() || null]);
      stopped = await stopRuns(c, ctx, `agent_id=$2 and project_id=$3`, [agentId, projectId], m.organizationId, `The agent was paused on this project${reason?.trim() ? `: ${reason.trim()}` : '.'}`);
    } else {
      await c.query(`update ops.agent_assignments set paused_at=null, paused_by=null, pause_reason=null where id=$1`, [a.id]);
    }
    await audit(c, ctx, { action: paused ? 'agent.assignment_pause' : 'agent.assignment_resume', subjectType: 'agent', subjectId: agentId, outcome: 'succeeded', scope: { project_id: projectId }, metadata: { stopped_runs: stopped } });
    return { ok: true, paused, stoppedRuns: stopped };
  });
}

/** Cancels queued runs and asks running runs to stop, for runs matching `where`. */
async function stopRuns(c: Tx, ctx: Ctx, where: string, params: unknown[], orgId: string, why: string): Promise<number> {
  const at = ctx.now();
  const q = await c.query(`update ops.agent_runs set stage='cancelled', status='cancelled', refusal_reason=$${params.length + 2}, cancel_requested_at=now(), cancel_reason=$${params.length + 2}, finished_at=now(), step_log = step_log || $${params.length + 3}::jsonb, version=version+1
      where organization_id=$1 and stage='queued' and ${where}`, [orgId, ...params, why, step('cancelled', { reason: why }, at)]);
  const r = await c.query(`update ops.agent_runs set cancel_requested_at=coalesce(cancel_requested_at, now()), cancel_reason=coalesce(cancel_reason, $${params.length + 2}), step_log = step_log || $${params.length + 3}::jsonb, version=version+1
      where organization_id=$1 and stage='running' and ${where}`, [orgId, ...params, why, step('cancel_requested', { reason: why }, at)]);
  return (q.rowCount ?? 0) + (r.rowCount ?? 0);
}

// ── Budget caps ─────────────────────────────────────────────────────────
/** Owner (with step-up) sets or clears a cap. Lowering a cap below what is
 *  spent and reserved stops the runs in that scope (budget breach). */
export async function setBudgetCap(ctx: Ctx, i: { scope: 'task' | 'project' | 'agent'; id: string; capMinor: number | null; expectedVersion: number }) {
  return tx(ctx.db, async (c) => {
    const m = await requireOwnerStepUp(ctx, c, 'agent.budget_set');
    let from: number | null = null;
    let projectId: string | null = null;
    let where = '';
    let params: unknown[] = [];
    if (i.scope === 'agent') {
      if (i.capMinor === null) throw invalid('An agent always has a budget; set 0 to stop it spending.');
      const a = await one<{ budget_minor: string }>(c, `select budget_minor from ops.agent_identities where id=$1 and organization_id=$2 for update`, [i.id, m.organizationId]);
      if (!a) throw notFound('agent');
      from = Number(a.budget_minor);
      await c.query(`update ops.agent_identities set budget_minor=$2, updated_at=now() where id=$1`, [i.id, i.capMinor]);
      where = 'agent_id=$2'; params = [i.id];
    } else {
      const t = i.scope === 'task'
        ? await one<{ project_id: string }>(c, `select project_id from ops.tasks where id=$1 and organization_id=$2`, [i.id, m.organizationId])
        : await one<{ project_id: string }>(c, `select id as project_id from ops.projects where id=$1 and organization_id=$2`, [i.id, m.organizationId]);
      if (!t) throw notFound(i.scope);
      projectId = t.project_id;
      const taskId = i.scope === 'task' ? i.id : null;
      const cur = await one<{ id: string; cap_minor: string; version: number }>(c,
        `select id, cap_minor, version from ops.agent_budget_caps where organization_id=$1 and scope_kind=$2 and project_id=$3 and task_id is not distinct from $4::uuid for update`, [m.organizationId, i.scope, projectId, taskId]);
      if ((cur?.version ?? 0) !== i.expectedVersion) throw conflict('stale', 'This cap changed; reload and try again.', { current: cur?.version ?? 0 });
      from = cur ? Number(cur.cap_minor) : null;
      if (i.capMinor === null) {
        if (cur) await c.query(`delete from ops.agent_budget_caps where id=$1`, [cur.id]);
      } else if (cur) {
        await c.query(`update ops.agent_budget_caps set cap_minor=$2, version=version+1, set_by=$3, updated_at=now() where id=$1`, [cur.id, i.capMinor, m.id]);
      } else {
        await c.query(`insert into ops.agent_budget_caps (organization_id, scope_kind, task_id, project_id, cap_minor, set_by) values ($1,$2,$3,$4,$5,$6)`, [m.organizationId, i.scope, taskId, projectId, i.capMinor, m.id]);
      }
      where = i.scope === 'task' ? 'task_id=$2' : 'project_id=$2'; params = [i.id];
    }
    let stopped = 0;
    if (i.capMinor !== null) {
      const spent = (await one<{ spent: string }>(c, `select coalesce(sum(r.cost_minor),0)::bigint spent from ops.agent_runs r left join ops.projects p on p.id=r.project_id left join ops.clients cl on cl.id=p.client_id
          where r.organization_id=$1 and ${where} and r.stage not in ('queued','running','refused') and not coalesce(cl.is_demo,false)`, [m.organizationId, ...params]))!;
      const spentNow = i.scope === 'agent' ? Number((await one<{ s: string }>(c, `select spent_minor s from ops.agent_identities where id=$1`, [i.id]))!.s) : Number(spent.spent);
      const reserved = Number((await one<{ r: string }>(c, `select coalesce(sum(r.estimate_minor),0)::bigint r from ops.agent_runs r left join ops.projects p on p.id=r.project_id left join ops.clients cl on cl.id=p.client_id
          where r.organization_id=$1 and ${where} and r.stage in ('queued','running') and not coalesce(cl.is_demo,false)`, [m.organizationId, ...params]))!.r);
      if (spentNow + reserved > i.capMinor) stopped = await stopRuns(c, ctx, where, params, m.organizationId, `Budget cap for this ${i.scope} was lowered to ${i.capMinor} (${spentNow} already spent${reserved ? `, ${reserved} reserved by open runs` : ''}).`);
    }
    await audit(c, ctx, { action: 'agent.budget_set', subjectType: i.scope === 'agent' ? 'agent' : i.scope, subjectId: i.id, outcome: 'succeeded', scope: projectId ? { project_id: projectId } : undefined, metadata: { scope: i.scope, from, to: i.capMinor, stopped_runs: stopped } });
    return { ok: true, from, to: i.capMinor, stoppedRuns: stopped };
  });
}

/** Caps with spent and remaining: every agent, every capped project and
 *  task, and every task that has spent anything. */
export async function budgets(ctx: Ctx) {
  const m = requireRole(ctx, 'owner', 'manager');
  const spentBy = (col: string) => `select r.${col} as id, coalesce(sum(r.cost_minor) filter (where r.stage not in ('queued','running','refused')),0)::bigint spent,
       coalesce(sum(r.estimate_minor) filter (where r.stage in ('queued','running')),0)::bigint reserved, count(*)::int runs
     from ops.agent_runs r left join ops.projects p on p.id=r.project_id left join ops.clients c on c.id=p.client_id
    where r.organization_id=$1 and r.${col} is not null and not coalesce(c.is_demo,false) group by r.${col}`;
  const agents = await many<{ id: string; name: string; status: string; budget_minor: string; spent_minor: string; reserved: string; runs: number }>(ctx.db,
    `select a.id, a.name, a.status, a.budget_minor, a.spent_minor, coalesce(s.reserved,0)::bigint reserved, coalesce(s.runs,0)::int runs
       from ops.agent_identities a left join (${spentBy('agent_id')}) s on s.id=a.id
      where a.organization_id=$1 and a.status <> 'revoked' order by a.name`, [m.organizationId]);
  const projects = await many<{ id: string; name: string; client_name: string; is_demo: boolean; cap_minor: string | null; version: number | null; spent: string; reserved: string; runs: number }>(ctx.db,
    `select p.id, p.name, c.name client_name, c.is_demo, bc.cap_minor, bc.version, coalesce(s.spent,0)::bigint spent, coalesce(s.reserved,0)::bigint reserved, coalesce(s.runs,0)::int runs
       from ops.projects p join ops.clients c on c.id=p.client_id
       left join ops.agent_budget_caps bc on bc.organization_id=p.organization_id and bc.scope_kind='project' and bc.project_id=p.id
       left join (${spentBy('project_id')}) s on s.id=p.id
      where p.organization_id=$1 and (bc.id is not null or s.id is not null or exists (select 1 from ops.agent_assignments aa where aa.project_id=p.id and aa.revoked_at is null))
      order by c.name, p.name`, [m.organizationId]);
  const tasks = await many<{ id: string; title: string; project_id: string; project_name: string; cap_minor: string | null; version: number | null; spent: string; reserved: string; runs: number }>(ctx.db,
    `select t.id, t.title, t.project_id, p.name project_name, bc.cap_minor, bc.version, coalesce(s.spent,0)::bigint spent, coalesce(s.reserved,0)::bigint reserved, coalesce(s.runs,0)::int runs
       from ops.tasks t join ops.projects p on p.id=t.project_id
       left join ops.agent_budget_caps bc on bc.organization_id=t.organization_id and bc.scope_kind='task' and bc.task_id=t.id
       left join (${spentBy('task_id')}) s on s.id=t.id
      where t.organization_id=$1 and (bc.id is not null or s.id is not null or t.assignee_kind='agent')
      order by coalesce(s.spent,0) desc, t.title limit 200`, [m.organizationId]);
  const row = (cap: string | null, spent: string, reserved: string) => {
    const c = cap === null ? null : Number(cap);
    return { capMinor: c, spentMinor: Number(spent), reservedMinor: Number(reserved), remainingMinor: c === null ? null : Math.max(0, c - Number(spent) - Number(reserved)) };
  };
  return {
    currency: 'usd',
    note: 'Practice projects never spend; their runs are not counted here.',
    agents: agents.map((a) => ({ id: a.id, name: a.name, status: a.status, runs: a.runs, ...row(a.budget_minor, a.spent_minor, a.reserved) })),
    projects: projects.map((p) => ({ id: p.id, name: p.name, clientName: p.client_name, practice: p.is_demo, runs: p.runs, version: p.version ?? 0, ...row(p.cap_minor, p.spent, p.reserved) })),
    tasks: tasks.map((t) => ({ id: t.id, title: t.title, projectId: t.project_id, projectName: t.project_name, runs: t.runs, version: t.version ?? 0, ...row(t.cap_minor, t.spent, t.reserved) })),
  };
}

// ── Reads ───────────────────────────────────────────────────────────────
const RUN_COLS = `r.id, r.agent_id, a.name agent_name, r.task_id, t.title task_title, r.project_id, p.name project_name, c.name client_name, coalesce(c.is_demo,false) practice,
  r.capability, r.stage, r.status, r.refusal_reason, r.model, r.provider, r.cost_minor, r.estimate_minor, r.input_tokens, r.output_tokens, r.price_verified,
  r.queued_at, r.started_at, (r.idempotency_key like 'practice:%') as practical, r.finished_at, r.reviewed_at, r.review_reason, r.cancel_requested_at, r.cancel_reason, r.version, r.created_at,
  r.output_ref->>'artifact_version_id' as artifact_version_id, coalesce(tm.display_name, tm.email) triggered_by_name, coalesce(rm.display_name, rm.email) reviewed_by_name`;
const RUN_FROM = `from ops.agent_runs r join ops.agent_identities a on a.id=r.agent_id left join ops.tasks t on t.id=r.task_id left join ops.projects p on p.id=r.project_id
  left join ops.clients c on c.id=p.client_id left join ops.memberships tm on tm.id=r.triggered_by left join ops.memberships rm on rm.id=r.reviewed_by`;

export async function listRuns(ctx: Ctx, f: { stage?: string; agentId?: string; limit?: number }) {
  const m = requireRole(ctx, 'owner', 'manager');
  const runs = await many(ctx.db, `select ${RUN_COLS} ${RUN_FROM} where r.organization_id=$1 and ($2::text is null or r.stage=$2) and ($3::uuid is null or r.agent_id=$3)
      order by r.created_at desc limit $4`, [m.organizationId, f.stage ?? null, f.agentId ?? null, f.limit ?? 50]);
  const counts = await many<{ stage: string; n: number }>(ctx.db, `select stage, count(*)::int n from ops.agent_runs where organization_id=$1 group by stage`, [m.organizationId]);
  const gw = gatewayFor(ctx);
  return { runs, counts: Object.fromEntries(counts.map((x) => [x.stage, x.n])), gateway: { provider: gw.provider, model: gw.model }, flags: { agentActions: ctx.cfg.flags.agentActions } };
}

export async function runDetail(ctx: Ctx, runId: string) {
  const m = requireRole(ctx, 'owner', 'manager');
  const r = await one(ctx.db, `select ${RUN_COLS}, r.step_log, r.context_refs, r.actions ${RUN_FROM} where r.id=$1 and r.organization_id=$2`, [runId, m.organizationId]);
  if (!r) throw notFound('run');
  return r;
}
