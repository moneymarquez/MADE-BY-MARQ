import { many, one, tx } from './db';
import type { Queryable } from './db';
import type { Ctx, MembershipRef, Role } from './context';
import { internal, requireOwnerStepUp } from './authz';
import { audit } from './audit';
import { conflict, denied, invalid, notFound } from './errors';
import { revokeUserSessions } from './auth/sessions';

// DEV-062 + FG-133: the team person page, the per-person onboarding
// checklist and access removal (offboarding).
//
// Visibility: owner and manager see every internal person in their
// organization; staff see only their own page; clients never (the
// internal() gate refuses them). A page outside the caller's reach answers
// 404, the same as a missing one, so ids are not an existence oracle.
//
// The checklist is computed from facts wherever a fact exists. Only the
// manual ticks are stored (in memberships.onboarding, keyed below), and
// every tick is audited.

/** FG-133 steps, in order. `manual` items are the only stored ones. */
export const TEAM_CHECKLIST = [
  { key: 'access', title: 'Access granted', manual: false },
  { key: 'mfa', title: 'Authenticator (MFA) enrolled', manual: false },
  { key: 'sops_read', title: 'Role SOPs read', manual: true },
  { key: 'first_task', title: 'First task assigned', manual: false },
] as const;
export type ManualKey = Extract<(typeof TEAM_CHECKLIST)[number], { manual: true }>['key'];
const MANUAL_KEYS: readonly string[] = TEAM_CHECKLIST.filter((i) => i.manual).map((i) => i.key);

/** The audit action whose task-subject rows mark a task as left
 *  unassigned (and flagged) when its assignee's access was removed. */
export const FLAG_ACTION = 'task.unassigned_on_removal';

interface PersonRow {
  id: string; organization_id: string; user_id: string | null; email: string; display_name: string | null; role: Role;
  status: MembershipRef['status']; onboarding: Record<string, unknown>; status_changed_at: Date; created_at: Date;
}

async function loadPerson(q: Queryable, ctx: Ctx, id: string): Promise<{ viewer: MembershipRef; person: PersonRow }> {
  const viewer = internal(ctx);
  if (viewer.role === 'staff' && viewer.id !== id) {
    await audit(ctx.db, ctx, { action: 'team.person.view', subjectType: 'membership', subjectId: id, outcome: 'denied', metadata: { reason: 'not_self' } });
    throw notFound('team member');
  }
  const person = await one<PersonRow>(q,
    `select id, organization_id, user_id, email, display_name, role, status, onboarding, status_changed_at, created_at
       from ops.memberships where id=$1 and organization_id=$2 and role <> 'client'`, [id, viewer.organizationId]);
  if (!person) throw notFound('team member');
  return { viewer, person };
}

export interface ChecklistItem { key: string; title: string; done: boolean; source: 'computed' | 'manual'; detail: string; at: string | null }

/** Computes the FG-133 checklist for one membership. */
export async function computeChecklist(q: Queryable, p: Pick<PersonRow, 'id' | 'organization_id' | 'user_id' | 'role' | 'status' | 'onboarding'>): Promise<ChecklistItem[]> {
  const facts = (await one<{ grants: number; mfa_at: Date | null; first_task_at: Date | null; approved_sops: number }>(q,
    `select (select count(*)::int from ops.client_access ca where ca.membership_id=$1 and ca.revoked_at is null) as grants,
            (select min(s.created_at) from ops.sessions s where $2::uuid is not null and s.user_id=$2 and s.aal='aal2') as mfa_at,
            (select min(t.created_at) from ops.tasks t where t.organization_id=$3 and t.assignee_kind='membership' and t.assignee_id=$1) as first_task_at,
            (select count(*)::int from ops.sop_versions v where v.organization_id=$3 and v.status='approved') as approved_sops`,
    [p.id, p.user_id, p.organization_id]))!;
  const ob = p.onboarding ?? {};
  const claimMfa = typeof ob.mfa === 'string' ? ob.mfa : null; // set when an invitation is claimed (claim requires aal2)
  const mfaAt = facts.mfa_at ? facts.mfa_at.toISOString() : claimMfa;
  const broad = p.role === 'owner' || p.role === 'manager';
  const accessDone = p.status === 'active' && (broad || facts.grants > 0);
  const sops = typeof ob.sops_read === 'string' ? ob.sops_read : null;
  const selfReported = typeof ob.academy === 'string';
  return [
    { key: 'access', title: 'Access granted', source: 'computed', at: null, done: accessDone,
      detail: p.status !== 'active' ? `Membership is ${p.status.replace('_', ' ')}.` : broad ? `The ${p.role} role sees every company.` : facts.grants ? `${facts.grants} company grant(s).` : 'Active, but no company access granted yet.' },
    { key: 'mfa', title: 'Authenticator (MFA) enrolled', source: 'computed', at: mfaAt, done: Boolean(mfaAt),
      detail: mfaAt ? 'Verified: signed in with an authenticator code.' : p.user_id ? 'No verified authenticator sign-in recorded yet.' : 'Not signed up yet.' },
    { key: 'sops_read', title: 'Role SOPs read', source: 'manual', at: sops, done: Boolean(sops),
      detail: sops ? 'Confirmed.' : `${facts.approved_sops} approved SOP(s) in the Academy.${selfReported ? ' Self-reported in My onboarding; confirm to tick.' : ''}` },
    { key: 'first_task', title: 'First task assigned', source: 'computed', at: facts.first_task_at?.toISOString() ?? null, done: Boolean(facts.first_task_at),
      detail: facts.first_task_at ? 'Has assigned work.' : 'No task assigned yet.' },
  ];
}

export async function personPage(ctx: Ctx, id: string) {
  const { viewer, person } = await loadPerson(ctx.db, ctx, id);
  const [grants, tasks, activity, checklist, flagged] = await Promise.all([
    many(ctx.db, `select ca.client_id, c.name, ca.granted_at from ops.client_access ca join ops.clients c on c.id=ca.client_id
                   where ca.organization_id=$1 and ca.membership_id=$2 and ca.revoked_at is null order by c.name`, [person.organization_id, id]),
    many(ctx.db, `select t.id, t.title, t.status, t.due_at, t.project_id, p.name as project_name, c.name as client_name
                    from ops.tasks t join ops.projects p on p.id=t.project_id join ops.clients c on c.id=t.client_id
                   where t.organization_id=$1 and t.assignee_kind='membership' and t.assignee_id=$2 and t.status not in ('done','cancelled')
                   order by t.due_at nulls last, t.created_at limit 200`, [person.organization_id, id]),
    many<{ occurred_at: Date; action: string; outcome: string; subject_type: string | null; metadata: unknown; actor_name: string | null }>(ctx.db,
      `select a.occurred_at, a.action, a.outcome, a.subject_type, a.metadata, coalesce(am.display_name, am.email) as actor_name
         from ops.audit_events a left join ops.memberships am on a.actor_kind='user' and am.id=a.actor_id
        where a.organization_id=$1 and ((a.actor_kind='user' and a.actor_id=$2) or (a.subject_type='membership' and a.subject_id=$2))
        order by a.occurred_at desc limit 25`, [person.organization_id, id]),
    computeChecklist(ctx.db, person),
    many(ctx.db, flaggedSql('t.organization_id=$1 and ae.metadata->>\'from_membership\'=$2'), [person.organization_id, id]),
  ]);
  const owner = viewer.role === 'owner';
  return {
    person: { id: person.id, email: person.email, displayName: person.display_name, role: person.role, status: person.status, statusChangedAt: person.status_changed_at, createdAt: person.created_at, self: viewer.id === person.id },
    grants,
    tasks,
    flaggedTasks: flagged,
    // Metadata is already redacted at write time; only the owner sees it.
    activity: activity.map((a) => ({ occurred_at: a.occurred_at, action: a.action, outcome: a.outcome, subject_type: a.subject_type, actor_name: a.actor_name, ...(owner ? { metadata: a.metadata } : {}) })),
    checklist,
    can: {
      tick: person.status === 'active' || person.status === 'review_requested',
      removeAccess: owner && viewer.id !== person.id,
      academy: viewer.role !== 'staff',
    },
  };
}

/** Org-wide list of flagged tasks, for the Team overview. */
export function flaggedTasks(q: Queryable, orgId: string) {
  return many(q, flaggedSql('t.organization_id=$1'), [orgId]);
}

/** Open, unassigned tasks flagged when their assignee's access was removed
 *  (the flag clears as soon as someone is assigned). */
function flaggedSql(where: string) {
  return `select distinct t.id, t.title, t.status, t.project_id, p.name as project_name, c.name as client_name
            from ops.tasks t join ops.projects p on p.id=t.project_id join ops.clients c on c.id=t.client_id
            join ops.audit_events ae on ae.organization_id=t.organization_id and ae.subject_type='task' and ae.subject_id=t.id and ae.action='${FLAG_ACTION}'
           where ${where} and t.assignee_id is null and t.status not in ('done','cancelled')`;
}

/** Manual tick (or untick) of a stored checklist item. Owner and manager
 *  may tick for anyone in the organization; staff only for themselves. */
export async function tickChecklist(ctx: Ctx, id: string, key: string, done: boolean) {
  if (!MANUAL_KEYS.includes(key)) throw invalid('That checklist item is computed and cannot be ticked by hand.');
  return tx(ctx.db, async (c) => {
    const { person } = await loadPerson(c, ctx, id);
    const locked = await one<{ status: string }>(c, `select status from ops.memberships where id=$1 for update`, [id]);
    if (locked!.status !== 'active' && locked!.status !== 'review_requested') throw conflict('inactive', 'This person no longer has access.');
    if (done) await c.query(`update ops.memberships set onboarding = onboarding || jsonb_build_object($2::text, $3::text) where id=$1`, [id, key, ctx.now().toISOString()]);
    else await c.query(`update ops.memberships set onboarding = onboarding - $2::text where id=$1`, [id, key]);
    await audit(c, ctx, { action: 'team.checklist.tick', subjectType: 'membership', subjectId: id, outcome: 'succeeded', metadata: { key, done } });
    const fresh = await one<PersonRow>(c, `select id, organization_id, user_id, role, status, onboarding from ops.memberships where id=$1`, [person.id]);
    return { checklist: await computeChecklist(c, fresh!) };
  });
}

export interface RemovalSummary {
  membershipId: string;
  status: string;
  /** The membership was already suspended or offboarded before this call. */
  alreadyRemoved: boolean;
  /** Whether this call changed anything (false on a pure retry). */
  changed: boolean;
  grantsRevoked: number;
  sessionsEnded: number;
  tasksReassigned: number;
  tasksUnassigned: number;
  invitationsRevoked: number;
  /** Their open execution grants (requested or active), now revoked. */
  executionGrantsRevoked: number;
  /** Open workflow runs assigned to them, now cancelled (their tasks are handed over as above). */
  workflowRunsCancelled: number;
  reassignedTo: string | null;
  /** LIE leads they were calling, handed to `reassignTo` or back to the pool. */
  leadsReclaimed: number;
  /** Their open call sessions, closed as abandoned. */
  callSessionsClosed: number;
  /** Their open follow-ups, handed to `reassignTo` (or the owner removing access). */
  followUpsReassigned: number;
  /** Their stored Google Calendar access, erased. */
  calendarDisconnected: number;
  /** Steps in other services the owner must do by hand (team_external_actions). */
  externalActions: Array<{ key: string; title: string; steps: string; status: string }>;
}

/** What access removal cannot do itself: the owner's checklist, stored per
 *  person so it survives the dialog and can be ticked off later. */
export const EXTERNAL_ACTIONS = [
  { key: 'google_workspace', title: 'Google Workspace account', steps: 'admin.google.com → Directory → Users → the person → Suspend user (or Delete user after transferring Drive files to the owner).' },
  { key: 'github', title: 'GitHub organization', steps: 'github.com/orgs/<org>/people → the person → Remove from organization. Check deploy keys and personal access tokens they created.' },
  { key: 'dokploy', title: 'Dokploy', steps: 'Dokploy → Settings → Users → remove the person; rotate any environment value they could read.' },
  { key: 'stripe', title: 'Stripe dashboard', steps: 'dashboard.stripe.com → Settings → Team and security → Team → remove the person.' },
  { key: 'docuseal', title: 'DocuSeal', steps: 'Self-hosted DocuSeal → Settings → Users → archive the person.' },
  { key: 'whatsapp', title: 'WhatsApp Business / Meta Business', steps: 'business.facebook.com → Settings → Users → People → remove the person.' },
  { key: 'shared_credentials', title: 'Shared credentials they could see', steps: 'In the password vault, rotate every shared entry the person had (client logins, social accounts). The app stores only references, never the values.' },
] as const;

/** Access removal (offboarding), owner-only with a fresh step-up, in ONE
 *  transaction: suspend the membership, revoke every company grant, end
 *  every session, and reassign the open tasks to `reassignTo` (or leave
 *  them unassigned and flagged). The audit row is the evidence. Retrying
 *  is safe: a second call finds nothing left to revoke and changes nothing.
 *  The owner cannot remove themselves, and the last active owner can never
 *  be removed (owner rows are locked, so two owners removing each other at
 *  once cannot both succeed). */
export async function removeAccess(ctx: Ctx, id: string, i: { reassignTo: string | null; reason: string }): Promise<RemovalSummary> {
  return tx(ctx.db, async (c) => {
    const actor = await requireOwnerStepUp(ctx, c, 'membership.access_removed');
    if (actor.id === id) {
      await audit(ctx.db, ctx, { action: 'membership.access_removed', subjectType: 'membership', subjectId: id, outcome: 'denied', metadata: { reason: 'self' } });
      throw invalid('You cannot remove your own access.');
    }
    // Lock every owner row of the organization (stable order) plus the
    // target, then re-check the actor is still an active owner.
    await c.query(`select id from ops.memberships where organization_id=$1 and (role='owner' or id=$2) order by id for update`, [actor.organizationId, id]);
    const me = await one<{ status: string; role: string }>(c, `select status, role from ops.memberships where id=$1`, [actor.id]);
    if (me?.status !== 'active' || me.role !== 'owner') throw denied('Only an active owner can do this.', 'owner_only');
    const t = await one<{ id: string; user_id: string | null; role: Role; status: string; email: string }>(c,
      `select id, user_id, role, status, email from ops.memberships where id=$1 and organization_id=$2 and role <> 'client'`, [id, actor.organizationId]);
    if (!t) throw notFound('team member');
    if (t.role === 'owner') {
      const others = await one<{ n: number }>(c, `select count(*)::int n from ops.memberships where organization_id=$1 and role='owner' and status='active' and id<>$2`, [actor.organizationId, t.id]);
      if (!others!.n) {
        await audit(ctx.db, ctx, { action: 'membership.access_removed', subjectType: 'membership', subjectId: id, outcome: 'denied', metadata: { reason: 'last_owner' } });
        throw invalid('The organization must keep at least one active owner.');
      }
    }
    if (i.reassignTo) {
      if (i.reassignTo === t.id) throw invalid('Choose someone other than the person whose access is being removed.');
      const to = await one<{ status: string; role: string }>(c, `select status, role from ops.memberships where id=$1 and organization_id=$2`, [i.reassignTo, actor.organizationId]);
      if (!to || to.status !== 'active' || to.role === 'client') throw invalid('That person cannot be assigned work.');
    }

    const alreadyRemoved = t.status === 'suspended' || t.status === 'offboarded';
    // Offboarded stays offboarded; anything else becomes suspended.
    const status = t.status === 'offboarded' ? 'offboarded' : 'suspended';
    if (t.status !== status) await c.query(`update ops.memberships set status=$2, status_changed_at=now(), status_changed_by=$3 where id=$1`, [t.id, status, actor.id]);
    const grants = await c.query(`update ops.client_access set revoked_at=now() where organization_id=$1 and membership_id=$2 and revoked_at is null`, [actor.organizationId, t.id]);
    const sessions = t.user_id ? await revokeUserSessions(c, t.user_id, 'access removed') : 0;
    const invites = await c.query(`update ops.invitations set revoked_at=now(), revoked_by=$3 where organization_id=$1 and created_by=$2 and claimed_at is null and revoked_at is null`, [actor.organizationId, t.id, actor.id]);
    const moved = (await c.query<{ id: string }>(
      `update ops.tasks set assignee_kind=$3, assignee_id=$4, status=case when $4::uuid is null and status='in_progress' then 'todo' else status end, version=version+1, updated_at=now()
        where organization_id=$1 and assignee_kind='membership' and assignee_id=$2 and status not in ('done','cancelled') returning id`,
      [actor.organizationId, t.id, i.reassignTo ? 'membership' : null, i.reassignTo])).rows.map((r) => r.id);
    // Their open execution grants and the open workflow runs assigned to them stop now too.
    const xg = (await c.query<{ id: string }>(`update ops.execution_grants set status='revoked', revoked_at=now(), revoked_by=$3, revoke_reason='access removed'
        where organization_id=$1 and subject_kind='membership' and membership_id=$2 and status in ('requested','active') returning id`, [actor.organizationId, t.id, actor.id])).rows.map((r) => r.id);
    for (const gid of xg) {
      await c.query(`update ops.approvals set status='invalidated', decided_at=now(), reason='grant revoked' where kind='execution_grant' and subject_id=$1 and status='pending'`, [gid]);
      await audit(c, ctx, { action: 'execution.grant_revoke', subjectType: 'execution_grant', subjectId: gid, outcome: 'succeeded', metadata: { reason: 'access_removed', from_membership: t.id } });
    }
    const runs = (await c.query<{ id: string }>(`update ops.workflow_runs set status='cancelled', cancel_reason='Access removed.', version=version+1, updated_at=now()
        where organization_id=$1 and assignee_kind='membership' and assignee_id=$2 and status not in ('done','cancelled') returning id`, [actor.organizationId, t.id])).rows.map((r) => r.id);
    for (const rid of runs) {
      await c.query(`update ops.approvals set status='invalidated', decided_at=now(), reason='run cancelled' where kind='workflow_run' and subject_id=$1 and status='pending'`, [rid]);
      await audit(c, ctx, { action: 'workflow_run.cancel', subjectType: 'workflow_run', subjectId: rid, outcome: 'succeeded', metadata: { reason: 'access_removed', from_membership: t.id } });
    }
    for (const taskId of moved) {
      await audit(c, ctx, i.reassignTo
        ? { action: 'task.assign', subjectType: 'task', subjectId: taskId, outcome: 'succeeded', metadata: { kind: 'membership', reason: 'access_removed', from_membership: t.id } }
        : { action: FLAG_ACTION, subjectType: 'task', subjectId: taskId, outcome: 'succeeded', metadata: { from_membership: t.id } });
    }
    // Lead outreach: leads they were calling go to the new owner of their
    // work, or back to the shared pool; open call sessions close; open
    // follow-ups move (assigned_to cannot be empty, so the remover takes them
    // when nobody is named). Stored calendar access is erased.
    const reclaimed = (await c.query<{ id: string }>(
      `update ops.lie_opportunities set caller_membership_id=$3, status=case when status='in_session' then 'qualified' else status end, version=version+1, updated_at=now()
        where organization_id=$1 and caller_membership_id=$2 and status not in ('won','lost','do_not_contact','declined') returning id`,
      [actor.organizationId, t.id, i.reassignTo])).rows.length;
    const sessionsClosed = (await c.query(`update ops.lie_call_sessions set status='abandoned', updated_at=now() where organization_id=$1 and caller_membership_id=$2 and status='open'`, [actor.organizationId, t.id])).rowCount ?? 0;
    // Their queue leases go too, so the leads are callable by others now
    // rather than after the lease expires.
    await c.query(`delete from ops.lie_leases where organization_id=$1 and membership_id=$2`, [actor.organizationId, t.id]);
    const followUps = (await c.query(`update ops.lie_follow_ups set assigned_to=$3, updated_at=now() where organization_id=$1 and assigned_to=$2 and status='open'`, [actor.organizationId, t.id, i.reassignTo ?? actor.id])).rowCount ?? 0;
    const calendar = (await c.query(`update ops.calendar_connections set status='disconnected', refresh_token_sealed=null, updated_at=now() where organization_id=$1 and membership_id=$2 and status <> 'disconnected'`, [actor.organizationId, t.id])).rowCount ?? 0;
    for (const x of EXTERNAL_ACTIONS) {
      await c.query(`insert into ops.team_external_actions (organization_id, membership_id, key, title, steps) values ($1,$2,$3,$4,$5) on conflict (organization_id, membership_id, key) do nothing`,
        [actor.organizationId, t.id, x.key, x.title, x.steps]);
    }
    const externalActions = await many<{ key: string; title: string; steps: string; status: string }>(c,
      `select key, title, steps, status from ops.team_external_actions where organization_id=$1 and membership_id=$2 order by created_at, key`, [actor.organizationId, t.id]);
    const summary: RemovalSummary = {
      membershipId: t.id, status, alreadyRemoved, changed: !alreadyRemoved || Boolean(grants.rowCount || sessions || moved.length || invites.rowCount || xg.length || runs.length),
      grantsRevoked: grants.rowCount ?? 0, sessionsEnded: sessions, invitationsRevoked: invites.rowCount ?? 0,
      executionGrantsRevoked: xg.length, workflowRunsCancelled: runs.length,
      tasksReassigned: i.reassignTo ? moved.length : 0, tasksUnassigned: i.reassignTo ? 0 : moved.length, reassignedTo: i.reassignTo,
      leadsReclaimed: reclaimed, callSessionsClosed: sessionsClosed, followUpsReassigned: followUps, calendarDisconnected: calendar, externalActions,
    };
    if (reclaimed || sessionsClosed || followUps || calendar) summary.changed = true;
    // Evidence: what was revoked, in the same transaction as the revocation.
    await audit(c, ctx, { action: 'membership.access_removed', subjectType: 'membership', subjectId: t.id, outcome: 'succeeded',
      metadata: { reason: i.reason, from_status: t.status, to_status: status, grants_revoked: summary.grantsRevoked, sessions_ended: sessions,
        invitations_revoked: summary.invitationsRevoked, execution_grants_revoked: xg.length, workflow_runs_cancelled: runs.length, tasks_reassigned: summary.tasksReassigned, tasks_unassigned: summary.tasksUnassigned,
        leads_reclaimed: reclaimed, call_sessions_closed: sessionsClosed, follow_ups_reassigned: followUps, calendar_disconnected: calendar,
        reassigned_to: i.reassignTo, repeat: alreadyRemoved, changed: summary.changed } });
    return summary;
  });
}

/** Owner: the external offboarding checklist for one person. */
export async function externalActions(ctx: Ctx, id: string) {
  const { viewer, person } = await loadPerson(ctx.db, ctx, id);
  if (viewer.role !== 'owner') throw notFound('team member');
  return many(ctx.db, `select id, key, title, steps, status, done_at from ops.team_external_actions where organization_id=$1 and membership_id=$2 order by created_at, key`, [person.organization_id, id]);
}

/** Owner + step-up: tick an external step done (or not applicable). */
export async function setExternalAction(ctx: Ctx, actionId: string, status: 'pending' | 'done' | 'not_applicable') {
  return tx(ctx.db, async (c) => {
    const owner = await requireOwnerStepUp(ctx, c, 'membership.external_action');
    const r = await one<{ id: string; membership_id: string; key: string }>(c, `update ops.team_external_actions set status=$3, done_by=case when $3='pending' then null else $4::uuid end, done_at=case when $3='pending' then null else now() end
        where id=$1 and organization_id=$2 returning id, membership_id, key`, [actionId, owner.organizationId, status, owner.id]);
    if (!r) throw notFound('step');
    await audit(c, ctx, { action: 'membership.external_action', subjectType: 'membership', subjectId: r.membership_id, outcome: 'succeeded', metadata: { key: r.key, status } });
    return { ok: true };
  });
}
