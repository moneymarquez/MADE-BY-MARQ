import type { Ctx } from './context';
import { internal, clientScope } from './authz';
import { many } from './db';

// Task Desk inbox (master brief §9): one prioritized list of real work in
// three groups — Needs me, Workforce, Client actions. Nothing here is a
// separate task list: every row is an existing record (an approval, a
// project task, an onboarding item), so the inbox, the project page and the
// Scaling Map always agree. Read-only; each row links to where the work is
// done.
//
// Priority (0–100) is explainable: each point comes with a reason the screen
// shows ("Overdue by 2 days", "Unlocks 3 tasks", "Revenue: proposal").

export interface InboxItem {
  key: string;
  type: 'approval' | 'task' | 'client_item';
  title: string;
  objective: string;
  client: string | null;
  project: string | null;
  assignee: string | null;
  status: string;
  dueAt: string | null;
  waitingOn: number;
  unlocks: number;
  priority: number;
  why: string[];
  href: string;
  steps: string[];
  workflow: string | null;
}

const DAY = 86_400_000;

/** Priority from revenue, launch, acquisition, operations and dependency unlock. */
export function score(i: { kind: string; dueAt: Date | null; unlocks: number; waitingOn: number; now?: Date }): { priority: number; why: string[] } {
  const why: string[] = [];
  let p = 0;
  const area: Record<string, [number, string]> = {
    proposal: [35, 'Revenue: proposal'], agreement_send: [35, 'Revenue: agreement'], countersign: [35, 'Revenue: countersign'],
    document_send: [25, 'Revenue: document'], delivery_release: [30, 'Launch: delivery release'], outreach_send: [25, 'Customer acquisition: outreach'], growth_batch: [25, 'Customer acquisition: growth drafts'],
    plan: [20, 'Launch: plan approval'], access_grant: [15, 'Operations: access'], capability: [15, 'Operations: agent capability'],
    task: [10, 'Delivery work'], client_item: [20, 'Onboarding: waiting on the client'],
  };
  const [base, reason] = area[i.kind] ?? [10, 'Operations'];
  p += base; why.push(reason);
  const now = (i.now ?? new Date()).getTime();
  if (i.dueAt) {
    const d = (i.dueAt.getTime() - now) / DAY;
    if (d < 0) { const late = Math.max(1, Math.round(-d)); p += 40; why.push(`Overdue by ${late} day${late === 1 ? '' : 's'}`); }
    else if (d <= 2) { p += 20; why.push('Due within 2 days'); }
  }
  if (i.unlocks > 0) { p += Math.min(30, i.unlocks * 10); why.push(`Unlocks ${i.unlocks} task${i.unlocks === 1 ? '' : 's'}`); }
  if (i.waitingOn > 0) { p -= 15; why.push(`Waiting on ${i.waitingOn} task${i.waitingOn === 1 ? '' : 's'} first`); }
  return { priority: Math.max(0, Math.min(100, p)), why };
}

const APPROVAL_TITLE: Record<string, string> = {
  proposal: 'Approve a proposal', agreement_send: 'Approve sending an agreement', countersign: 'Countersign an agreement', delivery_release: 'Release a delivery',
  outreach_send: 'Approve an outreach message', growth_batch: 'Approve growth drafts', plan: 'Approve a project plan', capability: 'Approve an agent capability', import_apply: 'Approve an import',
  manual_onboarding: 'Authorize manual onboarding', access_grant: 'Approve an access grant', questionnaire_send: 'Approve sending a questionnaire', marketing_launch: 'Approve a campaign launch request (nothing launches)', document_send: 'Approve sending a document',
};

const toSteps = (text: string) => text.split(/\r?\n/).map((s) => s.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '').trim()).filter(Boolean).slice(0, 30);

export async function inbox(ctx: Ctx, now = new Date()) {
  const m = internal(ctx);
  const lead = m.role === 'owner' || m.role === 'manager';
  const scope = clientScope(m, 't.client_id', 3);

  // Project tasks the person may see, with dependency counts both ways.
  const tasks = await many<{ id: string; title: string; description: string; status: string; due_at: Date | null; assignee_kind: string | null; assignee_id: string | null;
    assignee_name: string | null; client_name: string; project_id: string; project_name: string | null; waiting_on: number; unlocks: number; workflow: string | null }>(ctx.db, `
    select t.id, t.title, t.description, t.status, t.due_at, t.assignee_kind, t.assignee_id,
           coalesce(am.display_name, am.email, ai.name) as assignee_name, c.name as client_name, t.project_id, p.name as project_name,
           (select count(*)::int from ops.task_dependencies d join ops.tasks pre on pre.id=d.depends_on_task_id and pre.organization_id=d.organization_id
             where d.organization_id=t.organization_id and d.task_id=t.id and pre.status not in ('done','cancelled')) as waiting_on,
           (select count(*)::int from ops.task_dependencies d join ops.tasks nxt on nxt.id=d.task_id and nxt.organization_id=d.organization_id
             where d.organization_id=t.organization_id and d.depends_on_task_id=t.id and nxt.status not in ('done','cancelled')) as unlocks,
           (select ci.code from ops.workflow_runs r join ops.catalog_items ci on ci.id=r.catalog_item_id where r.organization_id=t.organization_id and r.task_id=t.id order by r.created_at desc limit 1) as workflow
      from ops.tasks t
      join ops.clients c on c.id=t.client_id and c.organization_id=t.organization_id
      left join ops.projects p on p.id=t.project_id and p.organization_id=t.organization_id
      left join ops.memberships am on t.assignee_kind='membership' and am.id=t.assignee_id
      left join ops.agent_identities ai on t.assignee_kind='agent' and ai.id=t.assignee_id
     where t.organization_id=$1 and t.status not in ('done','cancelled')
       and (${lead ? 'true' : `(t.assignee_kind='membership' and t.assignee_id=$2) or ${scope.sql}`})
     order by t.due_at nulls last, t.created_at
     limit 400`, lead ? [m.organizationId] : [m.organizationId, m.id, ...scope.params]);

  const needsMe: InboxItem[] = [];
  const workforce: InboxItem[] = [];
  const clientActions: InboxItem[] = [];

  for (const t of tasks) {
    const mine = t.assignee_kind === 'membership' && t.assignee_id === m.id;
    const s = score({ kind: 'task', dueAt: t.due_at, unlocks: t.unlocks, waitingOn: t.waiting_on, now });
    const item: InboxItem = {
      key: `task:${t.id}`, type: 'task', title: t.title, objective: t.description.split(/\r?\n/)[0] || 'No description yet.', client: t.client_name, project: t.project_name,
      assignee: t.assignee_name, status: t.status, dueAt: t.due_at ? t.due_at.toISOString() : null, waitingOn: t.waiting_on, unlocks: t.unlocks,
      ...s, href: `/app/projects/${t.project_id}`, steps: toSteps(t.description), workflow: t.workflow,
    };
    if (mine || (lead && !t.assignee_kind && t.status === 'blocked')) needsMe.push(item);
    else if (t.assignee_kind) workforce.push(item);
    else if (lead) needsMe.push(item); // unassigned work lands with the owner and managers
  }

  if (lead) {
    const approvals = await many<{ id: string; kind: string; requested_at: Date; client_name: string | null; requested_by_name: string | null }>(ctx.db, `
      select a.id, a.kind, a.requested_at, c.name as client_name, coalesce(rm.display_name, rm.email, ai.name, a.requested_by_kind) as requested_by_name
        from ops.approvals a
        left join ops.clients c on c.organization_id=a.organization_id and c.id::text = a.recipient_scope->>'client_id'
        left join ops.memberships rm on rm.id=a.requested_by left join ops.agent_identities ai on ai.id=a.requested_by
       where a.organization_id=$1 and a.status='pending' order by a.requested_at limit 200`, [m.organizationId]);
    for (const a of approvals) {
      const s = score({ kind: a.kind, dueAt: null, unlocks: 0, waitingOn: 0, now });
      needsMe.push({
        key: `approval:${a.id}`, type: 'approval', title: APPROVAL_TITLE[a.kind] ?? 'Approve a request', objective: `Requested by ${a.requested_by_name ?? 'someone'}; only the owner decides.`,
        client: a.client_name, project: null, assignee: 'Owner', status: 'waiting for a decision', dueAt: null, waitingOn: 0, unlocks: 0, ...s,
        href: '/app/overview/inbox', steps: ['Open Approvals and inbox.', 'Read what was requested and by whom.', 'Approve, or reject with a reason. Approving asks for your password again.'], workflow: null,
      });
    }

    // Client actions: onboarding items the client still owes.
    const items = await many<{ id: string; title: string; status: string; client_name: string; updated_at: Date }>(ctx.db, `
      select i.id, i.title, i.status, c.name as client_name, i.updated_at
        from ops.onboarding_items i
        join ops.onboarding_checklists k on k.id=i.checklist_id and k.organization_id=i.organization_id and k.completed_at is null
        join ops.clients c on c.id=k.client_id and c.organization_id=k.organization_id
       where i.organization_id=$1 and i.audience='client' and i.required and i.status in ('requested','returned')
       order by i.updated_at limit 200`, [m.organizationId]);
    for (const i of items) {
      const s = score({ kind: 'client_item', dueAt: null, unlocks: 0, waitingOn: 0, now });
      clientActions.push({
        key: `client_item:${i.id}`, type: 'client_item', title: i.title, objective: i.status === 'returned' ? 'Returned to the client for changes.' : 'Requested from the client in their portal.',
        client: i.client_name, project: null, assignee: 'Client', status: i.status, dueAt: null, waitingOn: 0, unlocks: 0, ...s,
        href: '/app/onboarding', steps: ['The client uploads or answers this in their portal.', 'Remind them if it has been waiting; nothing is sent automatically.', 'Accept or return it from Onboarding once it arrives.'], workflow: null,
      });
    }
  }

  const byPriority = (a: InboxItem, b: InboxItem) => b.priority - a.priority || (a.dueAt ?? '9').localeCompare(b.dueAt ?? '9');
  needsMe.sort(byPriority); workforce.sort(byPriority); clientActions.sort(byPriority);
  return { counts: { needsMe: needsMe.length, workforce: workforce.length, clientActions: clientActions.length }, needsMe, workforce, clientActions };
}
