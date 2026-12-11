import { many, one, tx } from './db';
import type { Queryable, Tx } from './db';
import type { Ctx, MembershipRef } from './context';
import { audit } from './audit';
import { conflict, invalid, notFound } from './errors';
import { SECRETISH, certification } from './academy';
import { projectScope } from './delivery';
import { TASK_CATALOG_CODE_SQL } from './plan-generation';
import { authorizationSteps, authorizationsForTask } from './task-authorizations';
import { factsFor } from './registry-facts';

// Explain and Guided Mode for every task (master brief §7 last sentence,
// §9; MB-7.8, MB-9.3). One view for a task wherever it appears (Task Desk
// inbox, Studio task rows):
//   Explain  objective, why it matters, what done looks like, evidence.
//   Guided   the exact manual steps (from the Task Desk workflow, i.e. the
//            field-guide entry, when the task has one; else the task's own
//            written steps) with their links; the bot alternative only when
//            a certified capability exists for the project; progress through
//            the steps saved per task AND per person, with evidence per step.
//   Details  department, takeover, API availability and limits, the manual /
//            assisted / autonomous modes, time / AI credits / external cost
//            estimates, verification evidence, dependencies and owner
//            authorizations. Everything comes from records; when a value is
//            absent the view says "Not recorded".

const NR = 'Not recorded';
type TaskRow = { id: string; organization_id: string; project_id: string; client_id: string; title: string; description: string; status: string; version: number; due_at: Date | null;
  evidence: Array<{ label: string; ref: string }>; evidence_required: boolean; assignee_kind: string | null; assignee_id: string | null; assignee_name: string | null;
  department: string | null; catalog_code: string | null; project_name: string; client_name: string };
type VersionRow = { id: string; version: number; status: string; description: string | null; workflow: unknown[]; manual_instructions: string[]; ai_instructions: string[]; completion_evidence: string[];
  acceptance_criteria: unknown[]; outcomes: unknown[]; applicability: string[]; providers: Array<{ name: string; docsUrl?: string; websiteUrl?: string; apiAvailability?: string; limitations?: string; verified?: boolean; authRequirements?: string }>;
  execution_modes: string[]; time_estimate_min_minutes: number | null; time_estimate_max_minutes: number | null; cost_estimate_minor: string | null; currency: string; code: string; name: string; source_id: string | null; price_status: string | null };

const text = (v: unknown) => (typeof v === 'string' ? v : v && typeof v === 'object' ? String((v as Record<string, unknown>).title ?? (v as Record<string, unknown>).text ?? JSON.stringify(v)) : String(v));
const list = (v: unknown) => (Array.isArray(v) ? v.map(text).filter((x) => x.trim()) : []);
/** A task description's own steps, without the lines the Task Desk adds. */
export const descriptionSteps = (d: string) => d.split(/\r?\n/)
  .filter((l) => !/^(Workflow [A-Z0-9-]+ \(Task Desk\)\.|Completion evidence:|Role:|Catalog item:|Approval needed:)/.test(l.trim()))
  .map((s) => s.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '').trim()).filter(Boolean).slice(0, 30);

async function loadTask(q: Tx | Ctx['db'], ctx: Ctx, taskId: string): Promise<{ t: TaskRow; m: MembershipRef }> {
  const t = await one<TaskRow>(q, `select t.id, t.organization_id, t.project_id, t.client_id, t.title, t.description, t.status, t.version, t.due_at, t.evidence, t.evidence_required,
      t.assignee_kind, t.assignee_id, coalesce(mm.display_name, mm.email, ai.name) as assignee_name, ops.task_department(t) as department,
      coalesce((select ci.code from ops.workflow_runs r join ops.catalog_items ci on ci.id=r.catalog_item_id where r.task_id=t.id order by r.created_at desc limit 1), ${TASK_CATALOG_CODE_SQL}) as catalog_code,
      p.name as project_name, c.name as client_name
     from ops.tasks t join ops.projects p on p.id=t.project_id join ops.clients c on c.id=t.client_id
     left join ops.memberships mm on t.assignee_kind='membership' and mm.id=t.assignee_id left join ops.agent_identities ai on t.assignee_kind='agent' and ai.id=t.assignee_id
    where t.id=$1`, [taskId]);
  if (!t) throw notFound('task');
  const { m } = await projectScope(q, ctx, t.project_id); // 404 outside the org or the member's scope
  if (t.organization_id !== m.organizationId) throw notFound('task');
  return { t, m };
}

async function workflowVersion(q: Queryable, orgId: string, taskId: string, code: string | null): Promise<VersionRow | null> {
  const sel = `select v.id, v.version, v.status, v.description, v.workflow, v.manual_instructions, v.ai_instructions, v.completion_evidence, v.acceptance_criteria, v.outcomes, v.applicability, v.providers,
      v.execution_modes, v.time_estimate_min_minutes, v.time_estimate_max_minutes, v.cost_estimate_minor, v.currency, i.code, i.name, i.source_id, case when v.status='approved' then 'approved' else 'unapproved' end as price_status
     from ops.catalog_item_versions v join ops.catalog_items i on i.id=v.item_id`;
  const run = await one<VersionRow>(q, `${sel} join ops.workflow_runs r on r.catalog_item_version_id=v.id where r.organization_id=$1 and r.task_id=$2 order by r.created_at desc limit 1`, [orgId, taskId]);
  if (run) return run;
  if (!code) return null;
  return (await one<VersionRow>(q, `${sel} where i.organization_id=$1 and i.code=$2 and v.status in ('approved','draft') order by (v.status='approved') desc limit 1`, [orgId, code])) ?? null;
}

const stepKey = (i: number) => `s${i + 1}`;

/** Is there a certified agent for this project? (Bot alternative, assisted mode.) */
async function botAvailability(ctx: Ctx, q: Queryable, projectId: string, hasInstructions: boolean, agentMode: boolean) {
  const reasons: string[] = [];
  if (!agentMode) reasons.push('This work is not set up to be drafted by an agent.');
  if (!ctx.cfg.flags.agentActions) reasons.push('Agent actions are switched off (OPS_FLAG_AGENT_ACTIONS).');
  const agents = await many<{ id: string; name: string; role_folder_id: string }>(q, `select a.id, a.name, a.role_folder_id from ops.agent_assignments aa join ops.agent_identities a on a.id=aa.agent_id
     where aa.project_id=$1 and aa.revoked_at is null and a.status='active' order by a.name`, [projectId]);
  const certified: string[] = [];
  for (const a of agents) if (!(await certification(q, a.id, a.role_folder_id, { capability: 'draft_task_output' }, ctx.now())).reasons.length) certified.push(a.name);
  if (!agents.length) reasons.push('No agent is assigned to this project.');
  else if (!certified.length) reasons.push('No agent on this project holds a current certification to draft task output (Academy).');
  return { available: reasons.length === 0, reasons, certifiedAgents: certified, hasInstructions };
}

export async function taskGuide(ctx: Ctx, taskId: string) {
  const { t, m } = await loadTask(ctx.db, ctx, taskId);
  const v = await workflowVersion(ctx.db, m.organizationId, t.id, t.catalog_code);
  const [progress, deps, unlocks, takeover, agentCost, runEvidence, auths] = await Promise.all([
    many<{ step_key: string; done: boolean; evidence: unknown[]; version: number; updated_at: Date }>(ctx.db, `select step_key, done, evidence, version, updated_at from ops.task_guide_progress where organization_id=$1 and task_id=$2 and membership_id=$3`, [m.organizationId, t.id, m.id]),
    many<{ id: string; title: string; status: string }>(ctx.db, `select x.id, x.title, x.status from ops.task_dependencies d join ops.tasks x on x.id=d.depends_on_task_id where d.task_id=$1 order by x.title`, [t.id]),
    many<{ id: string; title: string; status: string }>(ctx.db, `select x.id, x.title, x.status from ops.task_dependencies d join ops.tasks x on x.id=d.task_id where d.depends_on_task_id=$1 order by x.title`, [t.id]),
    one<{ id: string }>(ctx.db, `select id from ops.job_takeovers where organization_id=$1 and task_id=$2 and status='active'`, [m.organizationId, t.id]),
    one<{ n: number; cost: string }>(ctx.db, `select count(*)::int n, coalesce(sum(cost_minor),0)::text cost from ops.agent_runs where organization_id=$1 and task_id=$2`, [m.organizationId, t.id]),
    many<{ evidence: Array<{ label?: string; note?: string | null; fileRef?: string | null; at?: string }>; code: string }>(ctx.db, `select r.evidence, i.code from ops.workflow_runs r join ops.catalog_items i on i.id=r.catalog_item_id where r.organization_id=$1 and r.task_id=$2`, [m.organizationId, t.id]),
    authorizationsForTask(ctx.db, m.organizationId, t.id),
  ]);
  // Connectors bound to this company's module installations: what an owner
  // or manager can mark this task as waiting on (lead, run 2).
  const authorizationOptions = m.role === 'owner' || m.role === 'manager'
    ? await many<{ installation_id: string; module_code: string; connector_key: string; connector_name: string }>(ctx.db,
      `select i.id as installation_id, a.code as module_code, k.key as connector_key, k.name as connector_name
         from ops.client_module_installations i
         join ops.automation_module_versions v on v.id=i.module_version_id join ops.automation_modules a on a.id=v.module_id
         join ops.installation_connectors ic on ic.installation_id=i.id and ic.organization_id=i.organization_id
         join ops.integration_connectors k on k.id=ic.connector_id and k.organization_id=ic.organization_id
        where i.organization_id=$1 and i.client_id=$2 and i.status <> 'retired' order by a.code, k.name`, [m.organizationId, t.client_id])
    : [];
  const modes = v?.execution_modes ?? [];
  const manualSrc = v ? (list(v.manual_instructions).length ? list(v.manual_instructions) : list(v.workflow)) : [];
  const stepsText = manualSrc.length ? manualSrc : descriptionSteps(t.description);
  const providers = v?.providers ?? [];
  const links = providers.flatMap((p) => [
    ...(p.websiteUrl ? [{ label: `Open ${p.name}`, url: p.websiteUrl, verified: Boolean(p.verified), provider: p.name }] : []),
    ...(p.docsUrl ? [{ label: `${p.name} documentation`, url: p.docsUrl, verified: Boolean(p.verified), provider: p.name }] : []),
  ]);
  const evidenceReq = v ? list(v.completion_evidence) : [];
  const steps = stepsText.map((s, i) => {
    const p = progress.find((x) => x.step_key === stepKey(i));
    const stepLinks = links.filter((l) => s.toLowerCase().includes(l.provider.toLowerCase()));
    return { key: stepKey(i), text: s, links: stepLinks, done: p?.done ?? false, evidence: p?.evidence ?? [], version: p?.version ?? 0 };
  });
  const bot = await botAvailability(ctx, ctx.db, t.project_id, Boolean(v && list(v.ai_instructions).length), modes.includes('ai_agent'));
  const facts = v ? await factsFor(ctx.db, m.organizationId, 'workflow', v.code) : null;
  const fact = (k: string) => facts?.facts.find((f) => f.key === k && f.value) ?? null;
  const manualAvailable = !v || modes.includes('owner_manual') || modes.includes('human_delegate');
  const objective = v?.description?.trim() || descriptionSteps(t.description)[0] || t.title;
  const why = [
    ...(v ? [...list(v.outcomes), ...list(v.applicability)] : []),
    ...(unlocks.filter((x) => x.status !== 'done' && x.status !== 'cancelled').length ? [`Unlocks ${unlocks.filter((x) => x.status !== 'done' && x.status !== 'cancelled').length} other task(s) on this project.`] : []),
    ...(t.due_at ? [`Due ${new Date(t.due_at).toISOString().slice(0, 10)}.`] : []),
  ];
  const timeEst = v && (v.time_estimate_min_minutes != null || v.time_estimate_max_minutes != null)
    ? { minMinutes: v.time_estimate_min_minutes, maxMinutes: v.time_estimate_max_minutes, approved: v.status === 'approved' } : null;
  const verification = [
    ...t.evidence.map((e) => ({ source: 'task', label: e.label, ref: e.ref })),
    ...runEvidence.flatMap((r) => (r.evidence ?? []).map((e) => ({ source: `workflow ${r.code}`, label: e.label ?? 'evidence', ref: (e.fileRef ?? e.note ?? '').slice(0, 500) }))),
    ...progress.flatMap((p) => (p.evidence as Array<{ note?: string | null; fileRef?: string | null }>).map((e) => ({ source: `guided step ${p.step_key.slice(1)}`, label: 'step evidence', ref: (e.fileRef ?? e.note ?? '').slice(0, 500) }))),
  ];
  return {
    task: { id: t.id, title: t.title, status: t.status, version: t.version, projectId: t.project_id, project: t.project_name, client: t.client_name, assignee: t.assignee_name, dueAt: t.due_at },
    source: v ? { kind: 'workflow', code: v.code, name: v.name, sourceId: v.source_id, version: v.version, status: v.status, href: `/app/taskdesk/${encodeURIComponent(v.code)}` } : { kind: 'task', code: null, name: null, sourceId: null, version: null, status: null, href: null },
    explain: {
      objective,
      why: why.length ? why : [NR],
      doneLooksLike: v && list(v.acceptance_criteria).length ? list(v.acceptance_criteria) : [NR],
      evidenceRequired: evidenceReq.length ? evidenceReq : t.evidence_required ? ['Evidence (a note or a file reference) is required to complete this task.'] : [NR],
      draft: v ? v.status !== 'approved' : false,
    },
    guided: {
      steps,
      progress: { done: steps.filter((s) => s.done).length, total: steps.length },
      links,
      bot: { ...bot, instructions: v ? list(v.ai_instructions) : [] },
    },
    details: {
      department: t.department ?? null,
      takeover: { activeId: takeover?.id ?? null, href: takeover ? `/app/studio/takeover/${takeover.id}` : `/app/studio/project/${t.project_id}`, canTakeOver: m.role === 'owner' && !takeover && t.status !== 'done' && t.status !== 'cancelled' },
      api: {
        providers: providers.map((p) => ({ name: p.name, availability: p.apiAvailability ?? 'unverified', limits: p.limitations ?? null, auth: p.authRequirements ?? null, docsUrl: p.docsUrl ?? null, verified: Boolean(p.verified) })),
        limits: fact('limits') ? { value: fact('limits')!.value, sourceUrl: fact('limits')!.sourceUrl, verified: fact('limits')!.verified } : null,
        classification: facts ? { key: facts.classification, label: facts.label, missing: facts.missing } : null,
      },
      modes: {
        manual: { available: manualAvailable, reason: manualAvailable ? null : 'This workflow is set up for agent drafting only.' },
        assisted: { available: modes.includes('ai_agent') && bot.available, reason: modes.includes('ai_agent') && bot.available ? null : bot.reasons.join(' ') || 'Not set up for agent drafting.' },
        autonomous: { available: false, reason: 'No live autonomy: agents only draft for review until certification, permissions, budget and owner approval allow more.' },
      },
      estimates: {
        time: timeEst,
        credits: { estimate: null, spentMinor: Number(agentCost?.cost ?? 0), runs: agentCost?.n ?? 0 },
        externalCost: v?.cost_estimate_minor != null ? { minor: Number(v.cost_estimate_minor), currency: v.currency, approved: v.price_status === 'approved' } : null,
        pricing: fact('pricing') ? { value: fact('pricing')!.value, sourceUrl: fact('pricing')!.sourceUrl, verified: fact('pricing')!.verified } : null,
      },
      verification,
      dependencies: { waitingOn: deps.filter((d) => d.status !== 'done'), prerequisites: deps, unlocks },
      authorizations: auths.map((a) => ({ ...a, guide: authorizationSteps(a.connector_key) })),
      authorizationOptions: authorizationOptions.map((o) => ({ installationId: o.installation_id, module: o.module_code, connectorKey: o.connector_key, connectorName: o.connector_name })),
    },
    canEdit: true,
    canManage: m.role === 'owner' || m.role === 'manager',
  };
}

async function stepScope(ctx: Ctx, q: Tx | Ctx['db'], taskId: string, step: string) {
  const { t, m } = await loadTask(q, ctx, taskId);
  const v = await workflowVersion(q, m.organizationId, t.id, t.catalog_code);
  const manual = v ? (list(v.manual_instructions).length ? list(v.manual_instructions) : list(v.workflow)) : [];
  const n = (manual.length ? manual : descriptionSteps(t.description)).length;
  const idx = /^s([1-9][0-9]?)$/.exec(step);
  if (!idx || Number(idx[1]) > n) throw notFound('step');
  return { t, m };
}

/** Marks one Guided Mode step done or not done for the signed-in person. */
export async function setStep(ctx: Ctx, taskId: string, step: string, i: { done: boolean; expectedVersion: number }) {
  return tx(ctx.db, async (c) => {
    const { t, m } = await stepScope(ctx, c, taskId, step);
    const prev = await one<{ id: string; version: number; done: boolean }>(c, `select id, version, done from ops.task_guide_progress where organization_id=$1 and task_id=$2 and membership_id=$3 and step_key=$4 for update`, [m.organizationId, t.id, m.id, step]);
    if ((prev?.version ?? 0) !== i.expectedVersion) throw conflict('stale', 'This step changed in another window. Reload and try again.', { current: prev?.version ?? 0 });
    if (prev) await c.query(`update ops.task_guide_progress set done=$2, version=version+1, updated_at=now() where id=$1`, [prev.id, i.done]);
    else await c.query(`insert into ops.task_guide_progress (organization_id, task_id, membership_id, step_key, done) values ($1,$2,$3,$4,$5)`, [m.organizationId, t.id, m.id, step, i.done]);
    await audit(c, ctx, { action: 'task_guide.step', subjectType: 'task', subjectId: t.id, outcome: 'succeeded', scope: { project_id: t.project_id }, metadata: { step, done: i.done } });
    return { step, done: i.done, version: (prev?.version ?? 0) + 1 };
  });
}

/** Evidence for one step (a note or a file reference; never a secret). */
export async function addStepEvidence(ctx: Ctx, taskId: string, step: string, i: { note?: string | null; fileRef?: string | null }) {
  const note = i.note?.trim() || null;
  const fileRef = i.fileRef?.trim() || null;
  if (!note && !fileRef) throw invalid('Add an evidence note or a file reference.');
  if (SECRETISH.test(`${note ?? ''} ${fileRef ?? ''}`)) throw invalid('This looks like it contains a credential. Evidence holds notes and file references only.');
  return tx(ctx.db, async (c) => {
    const { t, m } = await stepScope(ctx, c, taskId, step);
    const item = { note, fileRef, by: m.id, at: ctx.now().toISOString() };
    const r = await one<{ n: number; version: number }>(c, `insert into ops.task_guide_progress (organization_id, task_id, membership_id, step_key, evidence) values ($1,$2,$3,$4,$5)
       on conflict (organization_id, task_id, membership_id, step_key) do update set evidence = ops.task_guide_progress.evidence || excluded.evidence, version=ops.task_guide_progress.version+1, updated_at=now()
       returning jsonb_array_length(evidence) as n, version`, [m.organizationId, t.id, m.id, step, JSON.stringify([item])]);
    if (r!.n > 20) throw conflict('too_many', 'A step holds up to 20 pieces of evidence.');
    await audit(c, ctx, { action: 'task_guide.evidence', subjectType: 'task', subjectId: t.id, outcome: 'succeeded', scope: { project_id: t.project_id }, metadata: { step, has_note: Boolean(note), has_file: Boolean(fileRef) } });
    return { step, evidence: r!.n, version: r!.version };
  });
}
