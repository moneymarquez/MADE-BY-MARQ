import type { Queryable } from './db';
import { many, one, tx } from './db';
import type { Ctx } from './context';
import { clientScope, internal, requireOwnerStepUp, requireRole } from './authz';
import { audit } from './audit';
import { ApiError, conflict, denied, invalid, notFound } from './errors';
import { projectScope } from './delivery';
import { startAgentRun } from './agent-runtime';
import { postAgentMessage } from './ai-workspace';

// War Room per client project (master brief §8, §14; run 2 WS-B).
//
// The War Room is the project's existing AI workspace thread (`warroom:<id>`).
// This module adds what real collaboration needs on top of it:
//  - event notes (status, handoff, dependency unblocked, review requested,
//    run accepted/rejected, assignments, mode changes) written by code and
//    by the task trigger in migration 0037, never by a model;
//  - human messages with @mentions of agents and people. An @agent mention
//    with "assign" creates a real ops.tasks row assigned to that agent, with
//    acceptance criteria from the message and a link back to it; the agent
//    only ever runs through agent-runtime.startAgentRun (certification, budget,
//    assignment and the OPS_FLAG_AGENT_ACTIONS gate). No agent reply is
//    ever written here: a run either produces a draft the runner recorded,
//    or a system note saying exactly why it did not run;
//  - modes: efficient (events only; agents run only when someone presses
//    Run on an assignment), deep (the owner's chosen specialists run as soon
//    as they are assigned, within the War Room spend cap), manual (the person
//    picks agents for each message and they run on send). Runs never start
//    while the War Room is paused, and only owners and managers start them;
//  - attachments by reference to project artifacts and tasks;
//  - a deterministic digest for a period, and usage from agent_runs.

export const MODES = ['efficient', 'deep', 'manual'] as const;
export type Mode = (typeof MODES)[number];
const MODE_LABEL: Record<Mode, string> = { efficient: 'Efficient', deep: 'Deep collaboration', manual: 'Manual' };

/** Runs query thunks one after another: safe on a transaction client,
 *  where concurrent queries on one connection are not allowed. */
export async function inSeq<T extends readonly unknown[]>(fns: readonly [...{ [K in keyof T]: () => Promise<T[K]> }]): Promise<T> {
  const out: unknown[] = [];
  for (const f of fns as unknown as Array<() => Promise<unknown>>) out.push(await f());
  return out as unknown as T;
}

interface Settings { mode: Mode; specialists: string[]; budget_cap_minor: string | null; paused: boolean; paused_reason: string | null; paused_at: Date | null; version: number }
const DEFAULTS: Settings = { mode: 'efficient', specialists: [], budget_cap_minor: null, paused: false, paused_reason: null, paused_at: null, version: 0 };

async function loadRoom(q: Queryable, ctx: Ctx, projectId: string) {
  const { p, m } = await projectScope(q as never, ctx, projectId);
  if (p.organization_id !== m.organizationId) throw notFound('project');
  const thread = await one<{ id: string; title: string }>(q, `select id, title from ops.ai_threads where organization_id=$1 and idempotency_key=$2`, [m.organizationId, `warroom:${projectId}`]);
  const client = (await one<{ name: string }>(q, `select name from ops.clients where id=$1`, [p.client_id]))!;
  return { p, m, thread, clientName: client.name };
}

async function settingsOf(q: Queryable, orgId: string, projectId: string, lock = false): Promise<Settings> {
  const s = await one<Settings>(q, `select mode, specialists, budget_cap_minor, paused, paused_reason, paused_at, version from ops.war_room_settings where organization_id=$1 and project_id=$2${lock ? ' for update' : ''}`, [orgId, projectId]);
  return s ?? DEFAULTS;
}

/** Writes one event note. With `messageId` the event points at a message
 *  that already exists (an agent draft or a review); otherwise the SQL
 *  function writes the system note and the event row together. */
export async function recordEvent(q: Queryable, orgId: string, projectId: string, e: { kind: string; body: string; taskId?: string | null; detail?: Record<string, unknown>; messageId?: string | null }) {
  if (e.messageId) {
    const t = await one<{ id: string }>(q, `select id from ops.ai_threads where organization_id=$1 and idempotency_key=$2`, [orgId, `warroom:${projectId}`]);
    if (!t) return;
    await q.query(`insert into ops.war_room_events (organization_id, project_id, thread_id, message_id, kind, task_id, detail) values ($1,$2,$3,$4,$5,$6,$7)`,
      [orgId, projectId, t.id, e.messageId, e.kind, e.taskId ?? null, JSON.stringify(e.detail ?? {})]);
    return;
  }
  await q.query(`select ops.war_room_event($1,$2,$3,$4,$5,$6::jsonb)`, [orgId, projectId, e.taskId ?? null, e.kind, e.body, JSON.stringify(e.detail ?? {})]);
}

interface Mentionable { kind: 'agent' | 'membership'; id: string; name: string; role: string; department: string | null; status?: string; assigned?: boolean; growthManager?: boolean }

/** Who can be @mentioned in this War Room: every non-revoked agent of the
 *  organization except other clients' Growth Managers, and the people who
 *  can see this client (owner and managers always; staff with access). */
async function mentionables(q: Queryable, orgId: string, projectId: string, clientId: string): Promise<Mentionable[]> {
  const [agents, people] = await inSeq([
    () => many<{ id: string; name: string; status: string; role_key: string; role_title: string; department: string | null; assigned: boolean; gm: boolean }>(q,
      `select a.id, a.name, a.status, f.role_key, f.title as role_title, ops.department_of_label(f.role_key) as department,
              exists (select 1 from ops.agent_assignments aa where aa.agent_id=a.id and aa.project_id=$2 and aa.revoked_at is null) as assigned,
              exists (select 1 from ops.growth_managers g where g.agent_id=a.id and g.project_id=$2) as gm
         from ops.agent_identities a join ops.role_folders f on f.id=a.role_folder_id
        where a.organization_id=$1 and a.status <> 'revoked'
          and (f.role_key <> 'growth-manager' or exists (select 1 from ops.growth_managers g where g.agent_id=a.id and g.project_id=$2))
        order by (f.role_key='growth-manager') desc, (f.role_key='orchestrator') desc, a.name`, [orgId, projectId]),
    () => many<{ id: string; name: string; role: string }>(q,
      `select m.id, coalesce(m.display_name, m.email) as name, m.role from ops.memberships m
        where m.organization_id=$1 and m.role in ('owner','manager','staff') and m.status not in ('suspended','offboarded')
          and (m.role in ('owner','manager')
               or exists (select 1 from ops.client_access ca where ca.organization_id=$1 and ca.membership_id=m.id and ca.client_id=$2 and ca.revoked_at is null)
               or exists (select 1 from ops.clients c where c.id=$2 and c.owner_membership_id=m.id))
        order by (m.role='owner') desc, name`, [orgId, clientId]),
  ]);
  return [
    ...agents.map((a) => ({ kind: 'agent' as const, id: a.id, name: a.name, role: a.gm ? 'Growth Manager' : a.role_title, department: a.department, status: a.status, assigned: a.assigned, growthManager: a.gm })),
    ...people.map((p) => ({ kind: 'membership' as const, id: p.id, name: p.name, role: p.role, department: null })),
  ];
}

async function usage(q: Queryable, orgId: string, projectId: string, s: Settings, now: Date) {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const [tot, byAgent] = await inSeq([
    () => one<{ runs: number; cost: string; month: string; proposed: number; refused: number; failed: number }>(q,
      `select count(*)::int runs, coalesce(sum(cost_minor),0)::text cost, coalesce(sum(cost_minor) filter (where created_at >= $3),0)::text as month,
              count(*) filter (where status='proposed')::int proposed, count(*) filter (where status='refused')::int refused, count(*) filter (where status='failed')::int failed
         from ops.agent_runs where organization_id=$1 and project_id=$2`, [orgId, projectId, monthStart]),
    () => many<{ agent_id: string; name: string; runs: number; cost: string; budget_minor: string; spent_minor: string }>(q,
      `select r.agent_id, a.name, count(*)::int runs, coalesce(sum(r.cost_minor),0)::text cost, a.budget_minor::text, a.spent_minor::text
         from ops.agent_runs r join ops.agent_identities a on a.id=r.agent_id where r.organization_id=$1 and r.project_id=$2
        group by r.agent_id, a.name, a.budget_minor, a.spent_minor order by sum(r.cost_minor) desc, a.name`, [orgId, projectId]),
  ]);
  const spent = Number(tot?.cost ?? 0);
  const cap = s.budget_cap_minor == null ? null : Number(s.budget_cap_minor);
  return {
    runs: tot?.runs ?? 0, proposed: tot?.proposed ?? 0, refused: tot?.refused ?? 0, failed: tot?.failed ?? 0,
    spentMinor: spent, monthMinor: Number(tot?.month ?? 0), capMinor: cap, remainingMinor: cap == null ? null : Math.max(0, cap - spent),
    byAgent: byAgent.map((a) => ({ agentId: a.agent_id, name: a.name, runs: a.runs, costMinor: Number(a.cost), budgetMinor: Number(a.budget_minor), spentMinor: Number(a.spent_minor) })),
    source: 'Agent runs recorded by the supervised runner for this project (cost as recorded per run).',
  };
}

// ── Read ────────────────────────────────────────────────────────────────
export async function warRoomView(ctx: Ctx, projectId: string) {
  const { p, m, thread, clientName } = await loadRoom(ctx.db, ctx, projectId);
  const project = (await one<{ name: string }>(ctx.db, `select name from ops.projects where id=$1`, [projectId]))!;
  const s = await settingsOf(ctx.db, m.organizationId, projectId);
  const base = { projectId, projectName: project.name, clientName, canRun: m.role === 'owner' || m.role === 'manager', canConfigure: m.role === 'owner', canPause: m.role === 'owner' || m.role === 'manager' };
  if (!thread) return { ...base, threadId: null, note: 'The War Room opens when the owner activates the project.' };
  const [people, messages, participants, assignments, use, attachables] = await Promise.all([
    mentionables(ctx.db, m.organizationId, projectId, p.client_id),
    many<{ id: string; author_kind: string; author_id: string | null; kind: string; body: string; provider: string | null; model: string | null; agent_run_id: string | null; task_id: string | null; created_at: Date; author_name: string; review: string | null; event_kind: string | null }>(ctx.db,
      `select x.id, x.author_kind, x.author_id, x.kind, x.body, x.provider, x.model, x.agent_run_id, x.task_id, x.created_at,
              case x.author_kind when 'agent' then a.name when 'membership' then coalesce(mm.display_name, mm.email) when 'orchestrator' then 'Orchestrator' else 'Event' end as author_name,
              (select r.body from ops.ai_messages r where r.reviews_message_id=x.id and r.kind='review' limit 1) as review,
              (select e.kind from ops.war_room_events e where e.message_id=x.id limit 1) as event_kind
         from ops.ai_messages x
         left join ops.agent_identities a on x.author_kind='agent' and a.id=x.author_id
         left join ops.memberships mm on x.author_kind='membership' and mm.id=x.author_id
        where x.thread_id=$1 order by x.seq desc limit 150`, [thread.id]),
    many<{ kind: string; id: string | null; name: string | null; status: string | null }>(ctx.db,
      `select tp.participant_kind as kind, tp.participant_id as id,
              case tp.participant_kind when 'agent' then a.name when 'membership' then coalesce(mm.display_name, mm.email) else 'Orchestrator' end as name, a.status
         from ops.ai_thread_participants tp left join ops.agent_identities a on tp.participant_kind='agent' and a.id=tp.participant_id
         left join ops.memberships mm on tp.participant_kind='membership' and mm.id=tp.participant_id where tp.thread_id=$1 order by tp.added_at`, [thread.id]),
    assignmentRows(ctx.db, m.organizationId, projectId),
    usage(ctx.db, m.organizationId, projectId, s, ctx.now()),
    many<{ kind: string; id: string; label: string }>(ctx.db,
      `(select 'artifact' as kind, a.id, a.title as label from ops.artifacts a where a.organization_id=$1 and a.project_id=$2 order by a.created_at desc limit 50)
       union all (select 'task', t.id, t.title from ops.tasks t where t.organization_id=$1 and t.project_id=$2 and t.status <> 'cancelled' order by t.created_at desc limit 100)`, [m.organizationId, projectId]),
  ]);
  const ids = messages.map((x) => x.id);
  const [atts, mentions] = ids.length ? await Promise.all([
    many<{ message_id: string; ref_kind: string; ref_id: string; label: string }>(ctx.db, `select message_id, ref_kind, ref_id, label from ops.war_room_attachments where message_id = any($1)`, [ids]),
    many<{ message_id: string; target_kind: string; target_id: string; assignment_id: string | null }>(ctx.db, `select message_id, target_kind, target_id, assignment_id from ops.war_room_mentions where message_id = any($1)`, [ids]),
  ]) : [[], []];
  const nameOf = new Map(people.map((x) => [`${x.kind}:${x.id}`, x.name]));
  return {
    ...base,
    threadId: thread.id,
    title: thread.title,
    settings: { mode: s.mode, modeLabel: MODE_LABEL[s.mode], specialists: s.specialists, budgetCapMinor: s.budget_cap_minor == null ? null : Number(s.budget_cap_minor), paused: s.paused, pausedReason: s.paused_reason, pausedAt: s.paused_at, version: s.version },
    agentActions: ctx.cfg.flags.agentActions,
    participants,
    mentionable: people,
    attachable: attachables,
    messages: messages.reverse().map((x) => ({
      ...x,
      attachments: atts.filter((a) => a.message_id === x.id).map((a) => ({ kind: a.ref_kind, id: a.ref_id, label: a.label })),
      mentions: mentions.filter((a) => a.message_id === x.id).map((a) => ({ kind: a.target_kind, id: a.target_id, name: nameOf.get(`${a.target_kind}:${a.target_id}`) ?? 'Unknown', assignmentId: a.assignment_id })),
    })),
    assignments,
    usage: use,
  };
}

async function assignmentRows(q: Queryable, orgId: string, projectId: string, onlyOpen = false) {
  return many<{ id: string; task_id: string; title: string; task_status: string; target_kind: string; target_name: string; agent_id: string | null; department: string | null; acceptance_criteria: string[]; message_id: string; last_run_id: string | null; last_run_status: string | null; last_run_reason: string | null; created_at: Date }>(q,
    `select w.id, w.task_id, t.title, t.status as task_status, w.target_kind, coalesce(a.name, mm.display_name, mm.email) as target_name, w.agent_id, w.department,
            w.acceptance_criteria, w.message_id, w.last_run_id, w.last_run_status, w.last_run_reason, w.created_at
       from ops.war_room_assignments w join ops.tasks t on t.id=w.task_id
       left join ops.agent_identities a on a.id=w.agent_id left join ops.memberships mm on mm.id=w.membership_id
      where w.organization_id=$1 and w.project_id=$2 ${onlyOpen ? `and t.status in ('todo','in_progress','blocked','in_review')` : ''}
      order by (t.status in ('todo','in_progress','blocked','in_review')) desc, w.created_at desc limit 100`, [orgId, projectId]);
}

/** War Rooms the member can open from the global bot sheet. */
export async function warRoomList(ctx: Ctx) {
  const m = internal(ctx);
  const scope = clientScope(m, 'p.client_id', 2);
  const rows = await many<{ project_id: string; thread_id: string; project_name: string; client_name: string; updated_at: Date; mode: string | null; paused: boolean | null; last_body: string | null; open_assignments: number }>(ctx.db,
    `select p.id as project_id, t.id as thread_id, p.name as project_name, c.name as client_name, t.updated_at, s.mode, s.paused,
            (select body from ops.ai_messages x where x.thread_id=t.id order by seq desc limit 1) as last_body,
            (select count(*)::int from ops.war_room_assignments w join ops.tasks tk on tk.id=w.task_id where w.project_id=p.id and tk.status in ('todo','in_progress','blocked','in_review')) as open_assignments
       from ops.ai_threads t join ops.projects p on p.id=t.project_id join ops.clients c on c.id=p.client_id
       left join ops.war_room_settings s on s.organization_id=p.organization_id and s.project_id=p.id
      where t.organization_id=$1 and t.idempotency_key = 'warroom:' || p.id::text and t.archived_at is null and ${scope.sql}
      order by t.updated_at desc limit 50`, [m.organizationId, ...scope.params]);
  return rows.map((r) => ({ projectId: r.project_id, threadId: r.thread_id, projectName: r.project_name, clientName: r.client_name, updatedAt: r.updated_at, mode: r.mode ?? 'efficient', paused: Boolean(r.paused), lastMessage: r.last_body ? r.last_body.slice(0, 140) : null, openAssignments: r.open_assignments }));
}

// ── Settings: mode, specialists, cap; pause and resume ──────────────────
export async function updateSettings(ctx: Ctx, projectId: string, i: { mode: Mode; specialists: string[]; budgetCapMinor: number | null; expectedVersion: number }) {
  return tx(ctx.db, async (c) => {
    const { p, m, thread } = await loadRoom(c, ctx, projectId);
    if (m.role !== 'owner') {
      await audit(ctx.db, ctx, { action: 'war_room.settings', subjectType: 'project', subjectId: projectId, outcome: 'denied', metadata: { reason: 'not_owner', role: m.role } });
      throw denied('Only the owner changes the War Room mode, specialists and spend cap.', 'owner_only');
    }
    if (!thread) throw conflict('no_war_room', 'The War Room opens when the owner activates the project.');
    const s = await settingsOf(c, m.organizationId, projectId, true);
    if (s.version !== i.expectedVersion) throw conflict('stale', 'The War Room settings changed; reload and try again.', { current: s.version });
    const capChanged = (s.budget_cap_minor == null ? null : Number(s.budget_cap_minor)) !== i.budgetCapMinor;
    if (capChanged) await requireOwnerStepUp(ctx, c, 'war_room.budget_cap');
    const specialists = [...new Set(i.specialists)];
    if (i.mode !== 'deep' && specialists.length) throw invalid('Specialists are chosen for deep collaboration only.');
    if (i.mode === 'deep' && !specialists.length) throw invalid('Choose at least one specialist for deep collaboration.');
    if (specialists.length) {
      const ok = (await mentionables(c, m.organizationId, projectId, p.client_id)).filter((x) => x.kind === 'agent' && specialists.includes(x.id));
      if (ok.length !== specialists.length) throw notFound('agent');
    }
    await c.query(`insert into ops.war_room_settings (organization_id, project_id, thread_id, mode, specialists, budget_cap_minor, updated_by) values ($1,$2,$3,$4,$5,$6,$7)
        on conflict (organization_id, project_id) do update set mode=excluded.mode, specialists=excluded.specialists, budget_cap_minor=excluded.budget_cap_minor,
          updated_by=excluded.updated_by, updated_at=now(), version=war_room_settings.version+1`,
      [m.organizationId, projectId, thread.id, i.mode, specialists, i.budgetCapMinor, m.id]);
    for (const a of specialists) await c.query(`insert into ops.ai_thread_participants (organization_id, thread_id, participant_kind, participant_id) values ($1,$2,'agent',$3) on conflict do nothing`, [m.organizationId, thread.id, a]);
    const names = specialists.length ? (await many<{ name: string }>(c, `select name from ops.agent_identities where id = any($1) order by name`, [specialists])).map((x) => x.name) : [];
    await recordEvent(c, m.organizationId, projectId, { kind: 'mode_changed', body: `Mode set to ${MODE_LABEL[i.mode]}${names.length ? ` with ${names.join(', ')}` : ''}. ${i.budgetCapMinor == null ? 'No War Room spend cap.' : `War Room agent spend cap ${(i.budgetCapMinor / 100).toFixed(2)} USD.`}`, detail: { mode: i.mode, specialists, cap: i.budgetCapMinor } });
    await audit(c, ctx, { action: 'war_room.settings', subjectType: 'project', subjectId: projectId, outcome: 'succeeded', metadata: { mode: i.mode, specialists: specialists.length, cap: i.budgetCapMinor, capChanged } });
    return { ok: true, version: s.version + 1 };
  });
}

export async function setPaused(ctx: Ctx, projectId: string, i: { paused: boolean; reason?: string | null }) {
  return tx(ctx.db, async (c) => {
    const { m, thread } = await loadRoom(c, ctx, projectId);
    if (m.role !== 'owner' && m.role !== 'manager') {
      await audit(ctx.db, ctx, { action: 'war_room.pause', subjectType: 'project', subjectId: projectId, outcome: 'denied', metadata: { role: m.role } });
      throw denied('Owners and managers pause and resume the War Room.');
    }
    if (!thread) throw conflict('no_war_room', 'The War Room opens when the owner activates the project.');
    const s = await settingsOf(c, m.organizationId, projectId, true);
    if (s.paused === i.paused) return { ok: true, paused: s.paused, changed: false };
    const reason = i.reason?.trim() || null;
    await c.query(`insert into ops.war_room_settings (organization_id, project_id, thread_id, paused, paused_reason, paused_by, paused_at, updated_by) values ($1,$2,$3,$4,$5,$6,$7,$6)
        on conflict (organization_id, project_id) do update set paused=excluded.paused, paused_reason=excluded.paused_reason, paused_by=excluded.paused_by, paused_at=excluded.paused_at,
          updated_by=excluded.updated_by, updated_at=now(), version=war_room_settings.version+1`,
      [m.organizationId, projectId, thread.id, i.paused, i.paused ? reason : null, m.id, i.paused ? ctx.now() : null]);
    await recordEvent(c, m.organizationId, projectId, { kind: i.paused ? 'paused' : 'resumed', body: i.paused ? `Agent activity paused${reason ? `: ${reason}` : '.'} No agent runs start from the War Room until it is resumed.` : 'Agent activity resumed.', detail: { reason } });
    await audit(c, ctx, { action: i.paused ? 'war_room.pause' : 'war_room.resume', subjectType: 'project', subjectId: projectId, outcome: 'succeeded' });
    return { ok: true, paused: i.paused, changed: true };
  });
}

// ── Messages, mentions, assignments ─────────────────────────────────────
export interface MentionInput { kind: 'agent' | 'membership'; id: string; assign: boolean }

/** The request in a message, without the @names, for a task title. */
export function requestTitle(body: string, names: string[]): string {
  let text = body;
  for (const n of names.sort((a, b) => b.length - a.length)) text = text.split(`@${n}`).join(' ');
  const first = text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).find((l) => l && !/^([-*•]|\d+[.)])\s/.test(l) && !/^(acceptance|done when)\s*:/i.test(l)) ?? '';
  const t = first.replace(/^[,:;.\s-]+/, '').trim();
  return (t || 'Request from the War Room').slice(0, 160);
}

/** Acceptance criteria from the message: bulleted or numbered lines, or
 *  "Acceptance:" / "Done when:" lines. Without any, the request itself. */
export function acceptanceCriteria(body: string, fallback: string): string[] {
  const out: string[] = [];
  for (const raw of body.split('\n')) {
    const l = raw.trim();
    const bullet = l.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
    const label = l.match(/^(?:acceptance(?: criteria)?|done when)\s*:\s*(.+)$/i);
    const v = (bullet?.[1] ?? label?.[1])?.trim();
    if (v) out.push(v.slice(0, 500));
  }
  return (out.length ? out : [fallback]).slice(0, 20);
}

export async function postWarRoomMessage(ctx: Ctx, projectId: string, i: { body: string; mentions: MentionInput[]; agentIds: string[]; attachments: Array<{ kind: 'artifact' | 'task'; id: string }>; idempotencyKey: string }) {
  const m0 = internal(ctx);
  const key = `${m0.id}:wr:${i.idempotencyKey}`;
  const prior = await one<{ id: string }>(ctx.db, `select id from ops.ai_messages where organization_id=$1 and idempotency_key=$2`, [m0.organizationId, key]);
  if (prior) {
    const rows = await many<{ id: string; task_id: string; last_run_status: string | null; last_run_reason: string | null }>(ctx.db, `select id, task_id, last_run_status, last_run_reason from ops.war_room_assignments where organization_id=$1 and message_id=$2`, [m0.organizationId, prior.id]);
    return { id: prior.id, replayed: true, assignments: rows.map((r) => ({ id: r.id, taskId: r.task_id, run: r.last_run_status ? { status: r.last_run_status, reason: r.last_run_reason } : null })) };
  }
  const created = await tx(ctx.db, async (c) => {
    const { p, m, thread, clientName } = await loadRoom(c, ctx, projectId);
    if (!thread) throw conflict('no_war_room', 'The War Room opens when the owner activates the project.');
    const s = await settingsOf(c, m.organizationId, projectId);
    if (i.agentIds.length && s.mode !== 'manual') throw invalid('Picking agents per message is for Manual mode. Use @mentions to assign work.');
    const people = await mentionables(c, m.organizationId, projectId, p.client_id);
    const wanted: MentionInput[] = [...i.mentions, ...i.agentIds.map((id) => ({ kind: 'agent' as const, id, assign: true }))];
    const seen = new Set<string>();
    const targets: Array<MentionInput & { who: Mentionable }> = [];
    for (const x of wanted) {
      const k = `${x.kind}:${x.id}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const who = people.find((y) => y.kind === x.kind && y.id === x.id);
      if (!who) throw notFound(x.kind === 'agent' ? 'agent' : 'team member');
      targets.push({ ...x, who });
    }
    const msg = (await one<{ id: string }>(c, `insert into ops.ai_messages (organization_id, thread_id, author_kind, author_id, kind, body, idempotency_key) values ($1,$2,'membership',$3,'text',$4,$5) returning id`,
      [m.organizationId, thread.id, m.id, i.body.slice(0, 8000), key]))!;
    await c.query(`update ops.ai_threads set updated_at=now() where id=$1`, [thread.id]);
    await c.query(`insert into ops.ai_thread_participants (organization_id, thread_id, participant_kind, participant_id) values ($1,$2,'membership',$3) on conflict do nothing`, [m.organizationId, thread.id, m.id]);
    // Attachments: references to this project's artifacts and tasks only.
    for (const a of dedupe(i.attachments)) {
      const row = a.kind === 'artifact'
        ? await one<{ label: string }>(c, `select title as label from ops.artifacts where id=$1 and organization_id=$2 and project_id=$3`, [a.id, m.organizationId, projectId])
        : await one<{ label: string }>(c, `select title as label from ops.tasks where id=$1 and organization_id=$2 and project_id=$3`, [a.id, m.organizationId, projectId]);
      if (!row) throw notFound(a.kind);
      await c.query(`insert into ops.war_room_attachments (organization_id, message_id, ref_kind, ref_id, label) values ($1,$2,$3,$4,$5) on conflict do nothing`, [m.organizationId, msg.id, a.kind, a.id, row.label.slice(0, 300)]);
    }
    const title = requestTitle(i.body, targets.map((t) => t.who.name));
    let plain = i.body;
    for (const t of targets) plain = plain.split(`@${t.who.name}`).join('');
    const criteria = acceptanceCriteria(plain.replace(/[ \t]+$/gm, ''), title);
    const href = `/app/scaling-map/project/${projectId}/war-room`;
    const author = (await one<{ name: string }>(c, `select coalesce(display_name, email) as name from ops.memberships where id=$1`, [m.id]))!.name;
    const assignments: Array<{ id: string; taskId: string; agentId: string | null }> = [];
    for (const t of targets) {
      let assignmentId: string | null = null;
      let notificationId: string | null = null;
      if (t.kind === 'agent') await c.query(`insert into ops.ai_thread_participants (organization_id, thread_id, participant_kind, participant_id) values ($1,$2,'agent',$3) on conflict do nothing`, [m.organizationId, thread.id, t.id]);
      if (t.assign) {
        const description = `${i.body.slice(0, 6000)}\n\nAcceptance criteria:\n${criteria.map((x) => `- ${x}`).join('\n')}\n\nRequested in the ${clientName} War Room by ${author}.`;
        const task = (await one<{ id: string }>(c, `insert into ops.tasks (organization_id, client_id, project_id, title, description, assignee_kind, assignee_id, origin, origin_ref, evidence_required, department, created_by)
            values ($1,$2,$3,$4,$5,$6,$7,'manual',$8,true,$9,$10) returning id`,
          [m.organizationId, p.client_id, projectId, title, description, t.kind, t.id, `war_room:${msg.id}`, t.who.department, m.id]))!;
        const a = (await one<{ id: string }>(c, `insert into ops.war_room_assignments (organization_id, project_id, thread_id, message_id, task_id, target_kind, agent_id, membership_id, department, acceptance_criteria, created_by)
            values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
          [m.organizationId, projectId, thread.id, msg.id, task.id, t.kind, t.kind === 'agent' ? t.id : null, t.kind === 'membership' ? t.id : null, t.who.department, criteria, m.id]))!;
        assignmentId = a.id;
        assignments.push({ id: a.id, taskId: task.id, agentId: t.kind === 'agent' ? t.id : null });
        const runs = t.kind === 'agent' ? (s.paused ? ' Agent activity is paused, so it will not run until resumed.' : s.mode === 'efficient' ? ' It runs only when an owner or manager presses Run.' : '') : '';
        await recordEvent(c, m.organizationId, projectId, { kind: 'assignment_created', taskId: task.id, body: `Assignment for ${t.who.name}: “${title}”. Acceptance: ${criteria.join('; ')}.${runs}`, detail: { assignment_id: a.id, message_id: msg.id, target_kind: t.kind } });
      } else if (t.kind === 'agent') {
        await recordEvent(c, m.organizationId, projectId, { kind: 'mention', body: `${t.who.name} was mentioned. No assignment was created, so the agent does not act on it.`, detail: { message_id: msg.id, agent_id: t.id } });
      }
      if (t.kind === 'membership' && t.id !== m.id) {
        notificationId = (await one<{ id: string }>(c, `insert into ops.member_notifications (organization_id, membership_id, kind, title, body, href, source_type, source_id, dedupe_key)
            values ($1,$2,$3,$4,$5,$6,'ai_message',$7,$8) on conflict (organization_id, dedupe_key) do nothing returning id`,
          [m.organizationId, t.id, t.assign ? 'assignment' : 'mention', t.assign ? `${author} assigned you “${title}” in the ${clientName} War Room` : `${author} mentioned you in the ${clientName} War Room`,
            i.body.slice(0, 2000), href, msg.id, `wr:${msg.id}:${t.id}`]))?.id ?? null;
      }
      await c.query(`insert into ops.war_room_mentions (organization_id, thread_id, message_id, target_kind, target_id, assignment_id, notification_id) values ($1,$2,$3,$4,$5,$6,$7)`,
        [m.organizationId, thread.id, msg.id, t.kind, t.id, assignmentId, notificationId]);
    }
    await audit(c, ctx, { action: 'war_room.message', subjectType: 'project', subjectId: projectId, outcome: 'succeeded', metadata: { message_id: msg.id, mentions: targets.length, assignments: assignments.length, attachments: i.attachments.length, length: i.body.length } });
    return { id: msg.id, assignments, settings: s, role: m.role };
  });
  // Runs start after the message is saved, each through the runner's gate.
  const results: Array<{ id: string; taskId: string; run: { status: string; reason: string | null } | null }> = [];
  for (const a of created.assignments) {
    const s = created.settings;
    const auto = a.agentId && !s.paused && (created.role === 'owner' || created.role === 'manager')
      && (s.mode === 'manual' || (s.mode === 'deep' && s.specialists.includes(a.agentId)));
    if (!auto) { results.push({ id: a.id, taskId: a.taskId, run: null }); continue; }
    const r = await runAssignment(ctx, a.id, { idempotencyKey: `auto:${created.id}` }).catch((err) => {
      if (err instanceof ApiError && err.status < 500) return { status: 'refused', reason: err.message, runId: null };
      throw err;
    });
    results.push({ id: a.id, taskId: a.taskId, run: { status: r.status, reason: r.reason ?? null } });
  }
  return { id: created.id, replayed: false, assignments: results };
}

function dedupe<T extends { kind: string; id: string }>(xs: T[]): T[] {
  const s = new Set<string>();
  return xs.filter((x) => (s.has(`${x.kind}:${x.id}`) ? false : (s.add(`${x.kind}:${x.id}`), true)));
}

/** Runs an agent assignment through the supervised runner. Refused while
 *  the War Room is paused or the spend cap is reached; every other gate
 *  (flag, certification, budget, project assignment) is the runner's. */
export async function runAssignment(ctx: Ctx, assignmentId: string, i: { idempotencyKey: string }) {
  const m = requireRole(ctx, 'owner', 'manager');
  const a = await one<{ id: string; project_id: string; task_id: string; agent_id: string | null; target_kind: string; organization_id: string }>(ctx.db,
    `select id, project_id, task_id, agent_id, target_kind, organization_id from ops.war_room_assignments where id=$1 and organization_id=$2`, [assignmentId, m.organizationId]);
  if (!a) throw notFound('assignment');
  const { thread } = await loadRoom(ctx.db, ctx, a.project_id);
  if (a.target_kind !== 'agent' || !a.agent_id) throw invalid('Only agent assignments run. People work on their tasks directly.');
  const s = await settingsOf(ctx.db, m.organizationId, a.project_id);
  const agent = (await one<{ name: string }>(ctx.db, `select name from ops.agent_identities where id=$1`, [a.agent_id]))!;
  if (s.paused) {
    await audit(ctx.db, ctx, { action: 'war_room.run', subjectType: 'task', subjectId: a.task_id, outcome: 'denied', metadata: { reason: 'paused' } });
    throw conflict('paused', 'Agent activity in this War Room is paused. Resume it first.');
  }
  const u = await usage(ctx.db, m.organizationId, a.project_id, s, ctx.now());
  if (u.capMinor != null && u.spentMinor >= u.capMinor) {
    await audit(ctx.db, ctx, { action: 'war_room.run', subjectType: 'task', subjectId: a.task_id, outcome: 'denied', metadata: { reason: 'budget_cap', spent: u.spentMinor, cap: u.capMinor } });
    await recordEvent(ctx.db, m.organizationId, a.project_id, { kind: 'run_refused', taskId: a.task_id, body: `${agent.name} did not run: the War Room spend cap is reached.`, detail: { reason: 'budget_cap' } });
    throw conflict('budget_cap', `The War Room spend cap (${(u.capMinor / 100).toFixed(2)} USD) is reached. The owner can raise it.`);
  }
  let status: string; let reason: string | null = null; let runId: string | null = null; let replayed = false;
  try {
    // The cap is checked again inside the runner, under its locks, with the
    // project's reserved runs and this run's estimate, so concurrent runs
    // cannot together pass it.
    const r = await startAgentRun(ctx, { agentId: a.agent_id, taskId: a.task_id, capability: 'draft_task_output', idempotencyKey: `wr:${assignmentId}:${i.idempotencyKey}`,
      extraProjectCap: u.capMinor == null ? null : { capMinor: u.capMinor, label: 'The War Room spend cap' } });
    status = r.status; reason = r.reason ?? null; runId = r.runId ?? null; replayed = Boolean(r.replayed);
  } catch (err) {
    if (!(err instanceof ApiError) || err.status >= 500) throw err;
    status = 'refused'; reason = err.message;
  }
  if (replayed) return { status, reason, runId, replayed };
  await tx(ctx.db, async (c) => {
    await c.query(`update ops.war_room_assignments set last_run_id=$2, last_run_status=$3, last_run_reason=$4, updated_at=now() where id=$1`,
      [a.id, runId, ['proposed', 'refused', 'failed', 'completed'].includes(status) ? status : 'refused', reason]);
    if (status === 'proposed' && runId && thread) {
      await c.query(`insert into ops.ai_thread_participants (organization_id, thread_id, participant_kind, participant_id) values ($1,$2,'agent',$3) on conflict do nothing`, [m.organizationId, thread.id, a.agent_id]);
      const title = (await one<{ title: string }>(c, `select title from ops.tasks where id=$1`, [a.task_id]))!.title;
      const msgId = await postAgentMessage(c, m.organizationId, thread.id, a.agent_id!, { kind: 'agent_output', body: `Draft ready for review: “${title}”. It is saved on the task as evidence; read it before accepting.`, agentRunId: runId, taskId: a.task_id, key: `wr-run:${runId}` });
      if (msgId) await recordEvent(c, m.organizationId, a.project_id, { kind: 'run_proposed', body: '', messageId: msgId, taskId: a.task_id, detail: { run_id: runId } });
    } else {
      await recordEvent(c, m.organizationId, a.project_id, { kind: 'run_refused', taskId: a.task_id, body: `${agent.name} did not run: ${reason ?? status}`, detail: { run_id: runId, status } });
    }
    await audit(c, ctx, { action: 'war_room.run', subjectType: 'task', subjectId: a.task_id, outcome: status === 'proposed' ? 'succeeded' : 'denied', metadata: { assignment_id: a.id, status, run_id: runId } });
  });
  return { status, reason, runId, replayed: false };
}

/** After a person reviews an agent draft in a War Room thread. */
export async function onReview(q: Queryable, orgId: string, threadKey: string, reviewMessageId: string, decision: 'accepted' | 'rejected', taskId: string | null) {
  if (!threadKey.startsWith('warroom:')) return;
  const projectId = threadKey.slice('warroom:'.length);
  await recordEvent(q, orgId, projectId, { kind: decision === 'accepted' ? 'run_accepted' : 'run_rejected', body: '', messageId: reviewMessageId, taskId, detail: { decision } });
}

// ── Summary (deterministic digest) ──────────────────────────────────────
export async function warRoomSummary(ctx: Ctx, projectId: string, q: { from?: string; to?: string }) {
  const { m, thread } = await loadRoom(ctx.db, ctx, projectId);
  const to = q.to ? new Date(`${q.to}T23:59:59.999Z`) : ctx.now();
  const from = q.from ? new Date(`${q.from}T00:00:00.000Z`) : new Date(to.getTime() - 7 * 86400_000);
  if (!(from < to)) throw invalid('The period must start before it ends.');
  if (to.getTime() - from.getTime() > 366 * 86400_000) throw invalid('A summary covers at most one year.');
  if (!thread) return { period: { from, to }, available: false, reason: 'The War Room opens when the owner activates the project.' };
  const [events, human, decisions, created, open, runs] = await Promise.all([
    many<{ kind: string; n: number }>(ctx.db, `select kind, count(*)::int n from ops.war_room_events where organization_id=$1 and project_id=$2 and created_at >= $3 and created_at <= $4 group by kind order by kind`, [m.organizationId, projectId, from, to]),
    one<{ n: number }>(ctx.db, `select count(*)::int n from ops.ai_messages where thread_id=$1 and author_kind='membership' and kind='text' and created_at >= $2 and created_at <= $3`, [thread.id, from, to]),
    many<{ at: Date; kind: string; body: string; task: string | null }>(ctx.db,
      `select e.created_at as at, e.kind, coalesce(x.body, '') as body, t.title as task from ops.war_room_events e left join ops.ai_messages x on x.id=e.message_id left join ops.tasks t on t.id=e.task_id
        where e.organization_id=$1 and e.project_id=$2 and e.kind in ('run_accepted','run_rejected','mode_changed','paused','resumed','opportunity') and e.created_at >= $3 and e.created_at <= $4
        order by e.created_at desc limit 50`, [m.organizationId, projectId, from, to]),
    one<{ n: number }>(ctx.db, `select count(*)::int n from ops.war_room_assignments where organization_id=$1 and project_id=$2 and created_at >= $3 and created_at <= $4`, [m.organizationId, projectId, from, to]),
    assignmentRows(ctx.db, m.organizationId, projectId, true),
    one<{ n: number; cost: string; proposed: number; refused: number; failed: number }>(ctx.db,
      `select count(*)::int n, coalesce(sum(cost_minor),0)::text cost, count(*) filter (where status='proposed')::int proposed, count(*) filter (where status='refused')::int refused, count(*) filter (where status='failed')::int failed
         from ops.agent_runs where organization_id=$1 and project_id=$2 and created_at >= $3 and created_at <= $4`, [m.organizationId, projectId, from, to]),
  ]);
  const count = (k: string) => events.find((e) => e.kind === k)?.n ?? 0;
  return {
    available: true,
    period: { from, to },
    method: 'Counted from the War Room event log, messages, assignments and agent runs. No model is used.',
    events: events.map((e) => ({ kind: e.kind, count: e.n })),
    highlights: {
      statusChanges: count('status_changed'), handoffs: count('handoff'), unblocked: count('dependency_unblocked'), reviewsRequested: count('review_requested'),
      runsAccepted: count('run_accepted'), runsRejected: count('run_rejected'), humanMessages: human?.n ?? 0, assignmentsCreated: created?.n ?? 0,
    },
    decisions: decisions.map((d) => ({ at: d.at, kind: d.kind, text: d.body, task: d.task })),
    openAssignments: open.map((a) => ({ id: a.id, title: a.title, status: a.task_status, assignee: a.target_name, lastRun: a.last_run_status })),
    runs: { count: runs?.n ?? 0, costMinor: Number(runs?.cost ?? 0), proposed: runs?.proposed ?? 0, refused: runs?.refused ?? 0, failed: runs?.failed ?? 0 },
  };
}
