import type { Queryable } from './db';
import { many, one, tx } from './db';
import type { Ctx, MembershipRef } from './context';
import { assertClientAccess, clientScope, internal, requireRole } from './authz';
import { audit } from './audit';
import { ApiError, conflict, invalid, notFound } from './errors';
import { runAgentTask } from './academy';
import { onReview as warRoomReviewed } from './war-room';
import { checkReviewReason, reviewRunTx } from './agent-runtime';

// AI workspace (brief §6): persistent conversations with agents. This module
// stores history and routes work through the existing supervised runner
// (academy.runAgentTask: certification, budget, assignment and the
// OPS_FLAG_AGENT_ACTIONS gate). It never writes an agent reply on its own:
// when no runner path applies, it records one system message saying why.

export const THREAD_KINDS = ['direct', 'orchestrator', 'group', 'project'] as const;
export type ThreadKind = (typeof THREAD_KINDS)[number];
const REPLY_CAPS = ['summarize', 'draft_task_output'];
const PROVIDERS = new Set(['anthropic', 'openai', 'google', 'mistral', 'fixture']);

/** The provider and model an agent runs on, read from its model_policy
 *  ("fixture" or "provider:model"). Never taken from a request. */
export function providerOf(policy: string | null | undefined): { provider: string; model: string | null } {
  const p = (policy ?? 'fixture').trim();
  const [head, ...rest] = p.split(':');
  const provider = PROVIDERS.has(head.toLowerCase()) ? head.toLowerCase() : 'unknown';
  return { provider, model: rest.length ? rest.join(':') : null };
}

interface AgentRow { id: string; name: string; status: string; model_policy: string; role_key: string; role_title: string; capabilities: string[] }
async function agents(q: Queryable, orgId: string, ids?: string[]): Promise<AgentRow[]> {
  return many<AgentRow>(q, `select a.id, a.name, a.status, a.model_policy, f.role_key, f.title as role_title,
      coalesce((select array_agg(c.capability order by c.capability) from ops.agent_capabilities c where c.agent_id=a.id and c.status='active'), '{}') as capabilities
     from ops.agent_identities a join ops.role_folders f on f.id=a.role_folder_id
    where a.organization_id=$1 and a.status <> 'revoked' and ($2::uuid[] is null or a.id = any($2)) order by a.name`, [orgId, ids ?? null]);
}

async function orchestratorState(q: Queryable, ctx: Ctx, orgId: string) {
  const list = (await agents(q, orgId)).filter((a) => a.role_key === 'orchestrator');
  const live = list.find((a) => a.status === 'active');
  if (!ctx.cfg.flags.agentActions) return { available: false, agentId: live?.id ?? null, reason: 'Agent actions are switched off (OPS_FLAG_AGENT_ACTIONS).' };
  if (!list.length) return { available: false, agentId: null, reason: 'No orchestrator agent exists yet. Create one in Team → Academy.' };
  if (!live) return { available: false, agentId: null, reason: `The orchestrator agent is ${list[0].status}.` };
  if (!live.capabilities.some((c) => REPLY_CAPS.includes(c))) return { available: false, agentId: live.id, reason: 'The orchestrator agent holds no certified capability yet.' };
  return { available: true, agentId: live.id, reason: 'Ready. Work runs through Task Desk tasks and needs review.' };
}

const shapeAgent = (a: AgentRow) => ({ id: a.id, name: a.name, status: a.status, role: a.role_title, roleKey: a.role_key, ...providerOf(a.model_policy), capabilities: a.capabilities });

// ── Visibility ──────────────────────────────────────────────────────────
interface ThreadRow { id: string; organization_id: string; kind: ThreadKind; title: string; project_id: string | null; created_by: string; created_at: Date; updated_at: Date; project_name?: string | null; client_id?: string | null }

/** Owner/manager: every thread. Staff: threads they take part in, plus
 *  project threads for companies they can access. Same 404 otherwise. */
function visibleSql(m: MembershipRef, start: number): { sql: string; params: unknown[] } {
  if (m.role === 'owner' || m.role === 'manager') return { sql: 'true', params: [] };
  const scope = clientScope(m, 'p.client_id', start + 1);
  return {
    sql: `(exists (select 1 from ops.ai_thread_participants tp where tp.thread_id=t.id and tp.participant_kind='membership' and tp.participant_id=$${start})
           or (t.project_id is not null and ${scope.sql}))`,
    params: [m.id, ...scope.params],
  };
}

async function loadThread(q: Queryable, m: MembershipRef, threadId: string): Promise<ThreadRow> {
  const v = visibleSql(m, 3);
  const t = await one<ThreadRow>(q, `select t.*, p.name as project_name, p.client_id from ops.ai_threads t left join ops.projects p on p.id=t.project_id
     where t.id=$1 and t.organization_id=$2 and t.archived_at is null and ${v.sql}`, [threadId, m.organizationId, ...v.params]);
  if (!t) throw notFound('conversation');
  return t;
}

async function participants(q: Queryable, threadIds: string[]) {
  if (!threadIds.length) return [];
  return many<{ thread_id: string; participant_kind: string; participant_id: string | null; name: string | null }>(q,
    `select tp.thread_id, tp.participant_kind, tp.participant_id,
            case tp.participant_kind when 'agent' then a.name when 'membership' then coalesce(mm.display_name, mm.email) else 'Orchestrator' end as name
       from ops.ai_thread_participants tp
       left join ops.agent_identities a on tp.participant_kind='agent' and a.id=tp.participant_id
       left join ops.memberships mm on tp.participant_kind='membership' and mm.id=tp.participant_id
      where tp.thread_id = any($1) order by tp.added_at`, [threadIds]);
}

// ── Workspace ───────────────────────────────────────────────────────────
export async function workspace(ctx: Ctx) {
  const m = internal(ctx);
  const v = visibleSql(m, 2);
  const [list, threads, orch] = await Promise.all([
    agents(ctx.db, m.organizationId),
    many<ThreadRow & { last_body: string | null; last_kind: string | null; last_at: Date | null }>(ctx.db,
      `select t.*, p.name as project_name, lm.body as last_body, lm.kind as last_kind, lm.created_at as last_at
         from ops.ai_threads t left join ops.projects p on p.id=t.project_id
         left join lateral (select body, kind, created_at from ops.ai_messages x where x.thread_id=t.id order by seq desc limit 1) lm on true
        where t.organization_id=$1 and t.archived_at is null and ${v.sql}
        order by t.updated_at desc limit 30`, [m.organizationId, ...v.params]),
    orchestratorState(ctx.db, ctx, m.organizationId),
  ]);
  const parts = await participants(ctx.db, threads.map((t) => t.id));
  return {
    agents: list.map(shapeAgent),
    orchestrator: { available: orch.available, reason: orch.reason },
    flags: { agentActions: ctx.cfg.flags.agentActions },
    canDelegate: m.role === 'owner' || m.role === 'manager',
    threads: threads.map((t) => ({
      id: t.id, kind: t.kind, title: t.title, projectId: t.project_id, projectName: t.project_name ?? null, updatedAt: t.updated_at,
      lastMessage: t.last_body ? { body: t.last_body.slice(0, 140), kind: t.last_kind, at: t.last_at } : null,
      participants: parts.filter((p) => p.thread_id === t.id).map((p) => ({ kind: p.participant_kind, id: p.participant_id, name: p.name })),
    })),
  };
}

// ── Threads ─────────────────────────────────────────────────────────────
export async function createThread(ctx: Ctx, i: { kind: ThreadKind; title?: string | null; agentIds: string[]; projectId?: string | null; idempotencyKey: string }) {
  const m = internal(ctx);
  const ids = [...new Set(i.agentIds)];
  if (i.kind === 'direct' && ids.length !== 1) throw invalid('A direct conversation has exactly one agent.');
  if (i.kind === 'group' && ids.length < 2) throw invalid('A group conversation needs at least two agents.');
  if (i.kind === 'orchestrator' && ids.length) throw invalid('Orchestrator conversations do not take agents; the orchestrator brings them in.');
  if (i.kind === 'project' && !i.projectId) throw invalid('A project conversation needs a project.');
  if (i.kind !== 'project' && i.projectId) throw invalid('Only project conversations take a project.');
  const prior = await one<{ id: string }>(ctx.db, `select id from ops.ai_threads where organization_id=$1 and idempotency_key=$2`, [m.organizationId, `${m.id}:${i.idempotencyKey}`]);
  if (prior) return { id: prior.id, replayed: true };
  let project: { id: string; name: string; client_id: string } | undefined;
  if (i.projectId) {
    project = await one(ctx.db, `select id, name, client_id from ops.projects where id=$1 and organization_id=$2`, [i.projectId, m.organizationId]);
    if (!project) throw notFound('project');
    await assertClientAccess(ctx, ctx.db, project.client_id);
  }
  const found = ids.length ? await agents(ctx.db, m.organizationId, ids) : [];
  if (found.length !== ids.length) throw notFound('agent');
  // A direct conversation with an agent is one thread per person and agent.
  if (i.kind === 'direct') {
    const existing = await one<{ id: string }>(ctx.db, `select t.id from ops.ai_threads t
        join ops.ai_thread_participants a on a.thread_id=t.id and a.participant_kind='agent' and a.participant_id=$3
        join ops.ai_thread_participants me on me.thread_id=t.id and me.participant_kind='membership' and me.participant_id=$2
       where t.organization_id=$1 and t.kind='direct' and t.archived_at is null limit 1`, [m.organizationId, m.id, ids[0]]);
    if (existing) return { id: existing.id, replayed: true };
  }
  const title = (i.title?.trim() || (i.kind === 'direct' ? found[0].name : i.kind === 'orchestrator' ? 'Orchestrator' : i.kind === 'project' ? project!.name : found.map((a) => a.name).join(', '))).slice(0, 200);
  return tx(ctx.db, async (c) => {
    const t = (await one<{ id: string }>(c, `insert into ops.ai_threads (organization_id, kind, title, project_id, idempotency_key, created_by) values ($1,$2,$3,$4,$5,$6)
        on conflict (organization_id, idempotency_key) do nothing returning id`, [m.organizationId, i.kind, title, project?.id ?? null, `${m.id}:${i.idempotencyKey}`, m.id]));
    if (!t) return { id: (await one<{ id: string }>(c, `select id from ops.ai_threads where organization_id=$1 and idempotency_key=$2`, [m.organizationId, `${m.id}:${i.idempotencyKey}`]))!.id, replayed: true };
    await c.query(`insert into ops.ai_thread_participants (organization_id, thread_id, participant_kind, participant_id) values ($1,$2,'membership',$3)`, [m.organizationId, t.id, m.id]);
    for (const a of found) await c.query(`insert into ops.ai_thread_participants (organization_id, thread_id, participant_kind, participant_id) values ($1,$2,'agent',$3)`, [m.organizationId, t.id, a.id]);
    if (i.kind === 'orchestrator') await c.query(`insert into ops.ai_thread_participants (organization_id, thread_id, participant_kind, participant_id) values ($1,$2,'orchestrator',null)`, [m.organizationId, t.id]);
    if (i.kind === 'project') {
      // Agents already assigned to the project join its conversation.
      await c.query(`insert into ops.ai_thread_participants (organization_id, thread_id, participant_kind, participant_id)
          select $1,$2,'agent',aa.agent_id from ops.agent_assignments aa join ops.agent_identities ai on ai.id=aa.agent_id
           where aa.project_id=$3 and aa.revoked_at is null and ai.status <> 'revoked' on conflict do nothing`, [m.organizationId, t.id, project!.id]);
    }
    await audit(c, ctx, { action: 'ai.thread_create', subjectType: 'ai_thread', subjectId: t.id, outcome: 'succeeded', metadata: { kind: i.kind, agents: found.length, project: Boolean(project) } });
    return { id: t.id, replayed: false };
  });
}

export async function threadView(ctx: Ctx, threadId: string) {
  const m = internal(ctx);
  const t = await loadThread(ctx.db, m, threadId);
  const [parts, messages] = await Promise.all([
    participants(ctx.db, [t.id]),
    many(ctx.db, `select x.id, x.author_kind, x.author_id, x.kind, x.body, x.provider, x.model, x.agent_run_id, x.task_id, x.approval_id, x.reviews_message_id, x.created_at,
        case x.author_kind when 'agent' then a.name when 'membership' then coalesce(mm.display_name, mm.email) when 'orchestrator' then 'Orchestrator' else 'System' end as author_name,
        (select r.body from ops.ai_messages r where r.reviews_message_id=x.id and r.kind='review' limit 1) as review
       from ops.ai_messages x
       left join ops.agent_identities a on x.author_kind='agent' and a.id=x.author_id
       left join ops.memberships mm on x.author_kind='membership' and mm.id=x.author_id
      where x.thread_id=$1 order by x.seq desc limit 200`, [t.id]),
  ]);
  return {
    thread: { id: t.id, kind: t.kind, title: t.title, projectId: t.project_id, projectName: t.project_name ?? null, createdAt: t.created_at },
    participants: parts.map((p) => ({ kind: p.participant_kind, id: p.participant_id, name: p.name })),
    messages: messages.reverse(),
    canDelegate: m.role === 'owner' || m.role === 'manager',
  };
}

// ── Messages ────────────────────────────────────────────────────────────
async function insertMessage(q: Queryable, orgId: string, threadId: string, msg: {
  authorKind: 'membership' | 'agent' | 'orchestrator' | 'system'; authorId?: string | null; kind: 'text' | 'delegation_request' | 'agent_output' | 'review' | 'system'; body: string;
  provider?: string | null; model?: string | null; agentRunId?: string | null; taskId?: string | null; approvalId?: string | null; reviewsMessageId?: string | null; key: string;
}) {
  const row = await one<{ id: string }>(q, `insert into ops.ai_messages (organization_id, thread_id, author_kind, author_id, kind, body, provider, model, agent_run_id, task_id, approval_id, reviews_message_id, idempotency_key)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) on conflict (organization_id, idempotency_key) do nothing returning id`,
    [orgId, threadId, msg.authorKind, msg.authorId ?? null, msg.kind, msg.body.slice(0, 8000), msg.provider ?? null, msg.model ?? null, msg.agentRunId ?? null, msg.taskId ?? null, msg.approvalId ?? null, msg.reviewsMessageId ?? null, msg.key]);
  await q.query(`update ops.ai_threads set updated_at=now() where id=$1`, [threadId]);
  return row?.id ?? null;
}

/** Why no agent answered a message in this thread. Always returns a reason:
 *  conversational replies are not wired to a model; work goes through
 *  Task Desk tasks (Delegate), where the runner enforces every gate. */
async function noReplyReason(q: Queryable, ctx: Ctx, orgId: string, t: ThreadRow): Promise<string> {
  if (t.kind === 'orchestrator') {
    const o = await orchestratorState(q, ctx, orgId);
    return o.available ? 'The orchestrator does not answer chat messages directly yet. Agent replies run through Task Desk tasks; use Delegate.' : `No reply: ${o.reason}`;
  }
  if (!ctx.cfg.flags.agentActions) return 'No reply: agent actions are switched off (OPS_FLAG_AGENT_ACTIONS).';
  const ids = (await many<{ participant_id: string }>(q, `select participant_id from ops.ai_thread_participants where thread_id=$1 and participant_kind='agent'`, [t.id])).map((r) => r.participant_id);
  if (!ids.length) return 'No reply: no agent takes part in this conversation yet.';
  const list = await agents(q, orgId, ids);
  const why: string[] = [];
  for (const a of list) {
    if (a.status !== 'active') why.push(`${a.name} is ${a.status}.`);
    else if (!a.capabilities.some((c) => REPLY_CAPS.includes(c))) why.push(`${a.name} holds no certified capability.`);
  }
  if (why.length === list.length) return `No reply: ${why.join(' ')}`;
  return `Agent replies run through Task Desk tasks; use Delegate.${why.length ? ` ${why.join(' ')}` : ''}`;
}

export async function postMessage(ctx: Ctx, threadId: string, i: { body: string; idempotencyKey: string }) {
  const m = internal(ctx);
  const t = await loadThread(ctx.db, m, threadId);
  const key = `${m.id}:${i.idempotencyKey}`;
  return tx(ctx.db, async (c) => {
    const id = await insertMessage(c, m.organizationId, t.id, { authorKind: 'membership', authorId: m.id, kind: 'text', body: i.body, key });
    if (!id) {
      const prior = await one<{ id: string }>(c, `select id from ops.ai_messages where organization_id=$1 and idempotency_key=$2`, [m.organizationId, key]);
      return { id: prior!.id, replayed: true };
    }
    // Staff who write in a project thread become participants.
    await c.query(`insert into ops.ai_thread_participants (organization_id, thread_id, participant_kind, participant_id) values ($1,$2,'membership',$3) on conflict do nothing`, [m.organizationId, t.id, m.id]);
    const reason = await noReplyReason(c, ctx, m.organizationId, t);
    await insertMessage(c, m.organizationId, t.id, { authorKind: 'system', kind: 'system', body: reason, key: `${key}:system` });
    await audit(c, ctx, { action: 'ai.message', subjectType: 'ai_thread', subjectId: t.id, outcome: 'succeeded', metadata: { message_id: id, length: i.body.length } });
    return { id, replayed: false, reply: null, note: reason };
  });
}

/** Agent-to-agent and runner messages. Server-side only: no route lets a
 *  browser post as an agent. The provider comes from the agent record. */
export async function postAgentMessage(q: Queryable, orgId: string, threadId: string, agentId: string, i: { body: string; key: string; kind?: 'text' | 'agent_output'; agentRunId?: string | null; taskId?: string | null }) {
  const a = await one<{ model_policy: string }>(q, `select model_policy from ops.agent_identities where id=$1 and organization_id=$2`, [agentId, orgId]);
  if (!a) throw notFound('agent');
  const inThread = await one(q, `select 1 from ops.ai_thread_participants where thread_id=$1 and participant_kind='agent' and participant_id=$2`, [threadId, agentId]);
  if (!inThread) throw conflict('not_participant', 'That agent is not part of this conversation.');
  const { provider, model } = providerOf(a.model_policy);
  return insertMessage(q, orgId, threadId, { authorKind: 'agent', authorId: agentId, kind: i.kind ?? 'text', body: i.body, provider, model, agentRunId: i.agentRunId ?? null, taskId: i.taskId ?? null, key: i.key });
}

// ── Delegation and review ───────────────────────────────────────────────
export async function delegate(ctx: Ctx, threadId: string, i: { agentId: string; taskId: string; idempotencyKey: string }) {
  const m = requireRole(ctx, 'owner', 'manager');
  const t = await loadThread(ctx.db, m, threadId);
  const key = `${m.id}:${i.idempotencyKey}`;
  const prior = await one<{ id: string }>(ctx.db, `select id from ops.ai_messages where organization_id=$1 and idempotency_key=$2`, [m.organizationId, `${key}:request`]);
  if (prior) {
    const res = await one<{ kind: string; body: string; agent_run_id: string | null }>(ctx.db, `select kind, body, agent_run_id from ops.ai_messages where organization_id=$1 and idempotency_key=$2`, [m.organizationId, `${key}:result`]);
    return { requestId: prior.id, status: res?.kind === 'agent_output' ? 'proposed' : 'refused', reason: res?.kind === 'agent_output' ? null : res?.body ?? null, runId: res?.agent_run_id ?? null, replayed: true };
  }
  const task = await one<{ id: string; title: string; project_id: string; client_id: string }>(ctx.db, `select id, title, project_id, client_id from ops.tasks where id=$1 and organization_id=$2`, [i.taskId, m.organizationId]);
  if (!task) throw notFound('task');
  if (t.project_id && t.project_id !== task.project_id) throw invalid('That task belongs to a different project than this conversation.');
  const agent = await one<{ id: string; name: string; model_policy: string }>(ctx.db, `select id, name, model_policy from ops.agent_identities where id=$1 and organization_id=$2`, [i.agentId, m.organizationId]);
  if (!agent) throw notFound('agent');
  const inThread = await one(ctx.db, `select 1 from ops.ai_thread_participants where thread_id=$1 and participant_kind='agent' and participant_id=$2`, [t.id, agent.id]);
  if (!inThread) throw conflict('not_participant', 'Add the agent to this conversation first.');
  const assigned = await one(ctx.db, `select 1 from ops.agent_assignments where agent_id=$1 and project_id=$2 and revoked_at is null`, [agent.id, task.project_id]);
  const requestId = await insertMessage(ctx.db, m.organizationId, t.id, { authorKind: 'membership', authorId: m.id, kind: 'delegation_request', body: `Delegated "${task.title}" to ${agent.name}.`, taskId: task.id, key: `${key}:request` });
  const { provider, model } = providerOf(agent.model_policy);
  let status: string; let reason: string | null = null; let runId: string | null = null;
  if (!assigned) { status = 'refused'; reason = 'Agent is not assigned to this project.'; }
  else {
    try {
      const r = await runAgentTask(ctx, agent.id, task.id, 'draft_task_output', `ai:${key}`);
      status = r.status; reason = r.reason ?? null; runId = r.runId ?? null;
    } catch (err) {
      if (!(err instanceof ApiError) || err.status >= 500) throw err;
      status = 'refused'; reason = err.message;
    }
  }
  if (status === 'proposed' && runId) {
    await postAgentMessage(ctx.db, m.organizationId, t.id, agent.id, { kind: 'agent_output', body: `Draft ready for review: "${task.title}". Open the project to read it before accepting.`, agentRunId: runId, taskId: task.id, key: `${key}:result` });
  } else {
    await insertMessage(ctx.db, m.organizationId, t.id, { authorKind: 'system', kind: 'system', body: `${agent.name} did not run: ${reason ?? status}`, provider, model, agentRunId: runId, taskId: task.id, key: `${key}:result` });
  }
  await audit(ctx.db, ctx, { action: 'ai.delegate', subjectType: 'task', subjectId: task.id, outcome: status === 'proposed' ? 'succeeded' : 'denied', metadata: { thread_id: t.id, agent_id: agent.id, status } });
  return { requestId, status, reason, runId, replayed: false };
}

/** Review of agent work in a conversation. When the work came from an agent
 *  run (every Delegate result does), the run is decided in the same
 *  transaction through agent-runtime reviewRunTx: same stage change, task
 *  evidence or rejected draft, lesson candidate, revocation measurements and
 *  audit as Team → AI workforce → Runs (WS-J). A rejection then needs a
 *  reason (it becomes an Academy lesson), and a run already decided there is
 *  a 409 here. */
export async function review(ctx: Ctx, messageId: string, i: { decision: 'accepted' | 'rejected'; note?: string | null; lessonScope?: 'client' | 'department' | 'agency' | null }) {
  const m = requireRole(ctx, 'owner', 'manager');
  const msg = await one<{ id: string; thread_id: string; kind: string; task_id: string | null; agent_run_id: string | null }>(ctx.db, `select id, thread_id, kind, task_id, agent_run_id from ops.ai_messages where id=$1 and organization_id=$2`, [messageId, m.organizationId]);
  if (!msg) throw notFound('message');
  await loadThread(ctx.db, m, msg.thread_id);
  if (msg.kind !== 'agent_output') throw invalid('Only agent work can be reviewed.');
  if (msg.agent_run_id) checkReviewReason({ decision: i.decision, reason: i.note });
  return tx(ctx.db, async (c) => {
    const done = await one(c, `select 1 from ops.ai_messages where reviews_message_id=$1 and kind='review'`, [msg.id]);
    if (done) throw conflict('already_reviewed', 'This work was already reviewed.');
    const run = msg.agent_run_id
      ? await reviewRunTx(c, ctx, m, msg.agent_run_id, { decision: i.decision, reason: i.note ?? null, lessonScope: i.lessonScope ?? null }, { fromMessageId: msg.id })
      : null;
    const body = `${i.decision === 'accepted' ? 'Accepted' : 'Rejected'}${i.note?.trim() ? `: ${i.note.trim()}` : '.'}`;
    const id = await insertMessage(c, m.organizationId, msg.thread_id, { authorKind: 'membership', authorId: m.id, kind: 'review', body, reviewsMessageId: msg.id, agentRunId: msg.agent_run_id, taskId: msg.task_id, key: `review:${msg.id}` });
    // A review in a War Room is also an event there (run accepted / rejected).
    const key = (await one<{ idempotency_key: string }>(c, `select idempotency_key from ops.ai_threads where id=$1`, [msg.thread_id]))!.idempotency_key;
    if (id) await warRoomReviewed(c, m.organizationId, key, id, i.decision, msg.task_id);
    await audit(c, ctx, { action: 'ai.review', subjectType: 'ai_message', subjectId: msg.id, outcome: 'succeeded', metadata: { decision: i.decision, agent_run_id: msg.agent_run_id } });
    return { id, decision: i.decision, runId: msg.agent_run_id, lessonCandidateId: run?.knowledgeId ?? null, revoked: run?.revoked ?? false };
  });
}
