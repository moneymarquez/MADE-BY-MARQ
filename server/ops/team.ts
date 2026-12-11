import type { Db } from './db';
import { one, many, tx } from './db';
import type { Ctx, Role } from './context';
import { internal, member, requireOwnerStepUp, requireRole } from './authz';
import { audit } from './audit';
import { ApiError, conflict, denied, fromPg, invalid, notFound } from './errors';
import { newToken, normalizeEmail, sha256 } from './crypto';
import { revokeUserSessions } from './auth/sessions';
import { flaggedTasks } from './people';
import { startFromInvitation, type Track } from './team-onboarding';

// Team Portal: invitations (expiring, hashed, email-bound, one-time claim),
// membership lifecycle (review_requested → active → suspended/offboarded),
// company access, personal onboarding checklist, readiness view.

export const STAFF_ONBOARDING = [
  { key: 'mfa', title: 'Authenticator app set up' },
  { key: 'handbook', title: 'Read the Made by Marq operating handbook' },
  { key: 'privacy', title: 'Client data and privacy rules acknowledged' },
  { key: 'tools', title: 'Tool access walkthrough with the owner' },
  { key: 'academy', title: 'Academy: role SOP reviewed' },
] as const;

export async function createInvitation(ctx: Ctx, i: { email: string; role: Role; clientId?: string | null; track?: Track | null; paperwork?: string[] }) {
  const email = normalizeEmail(i.email);
  if (!email) throw invalid('That email address does not look right.');
  if ((i.role === 'client') !== Boolean(i.clientId)) throw invalid('Client invitations need a company; team invitations must not have one.');
  if (i.role === 'client' && (i.track || i.paperwork?.length)) throw invalid('Client invitations have no role track or team paperwork.');
  try {
    return await tx(ctx.db, async (c) => {
      const m = await requireOwnerStepUp(ctx, c, 'invitation.create');
      const live = await one(c, `select 1 from ops.memberships where organization_id=$1 and email=$2 and status <> 'offboarded'`, [m.organizationId, email]);
      if (live) throw conflict('member_exists', 'That person already has access.');
      const token = newToken();
      const row = await one<{ id: string; expires_at: Date }>(
        c,
        `insert into ops.invitations (organization_id, email, role, client_id, token_hash, expires_at, created_by, track, paperwork)
         values ($1,$2,$3,$4,$5, now() + make_interval(hours => $6), $7, $8, $9) returning id, expires_at`,
        [m.organizationId, email, i.role, i.clientId ?? null, sha256(token), ctx.cfg.inviteTtlHours, m.id, i.track ?? null, [...new Set(i.paperwork ?? [])]],
      );
      await audit(c, ctx, { action: 'invitation.create', subjectType: 'invitation', subjectId: row!.id, outcome: 'succeeded', metadata: { role: i.role, email, track: i.track ?? null, paperwork: i.paperwork ?? [] } });
      // The token is returned exactly once; only its hash is stored.
      return { id: row!.id, expiresAt: row!.expires_at, claimUrl: `${ctx.cfg.publicOrigin}/login#/claim/${token}` };
    });
  } catch (err) {
    throw fromPg(err) ?? err;
  }
}

export async function revokeInvitation(ctx: Ctx, id: string) {
  return tx(ctx.db, async (c) => {
    const m = await requireOwnerStepUp(ctx, c, 'invitation.revoke');
    const r = await c.query(`update ops.invitations set revoked_at=now(), revoked_by=$3 where id=$1 and organization_id=$2 and claimed_at is null and revoked_at is null`, [id, m.organizationId, m.id]);
    if (!r.rowCount) throw notFound('open invitation');
    await audit(c, ctx, { action: 'invitation.revoke', subjectType: 'invitation', subjectId: id, outcome: 'succeeded' });
    return { ok: true };
  });
}

/** Transactional one-time claim. The caller must be signed in with MFA
 *  (aal2) as the exact invited email. Races have one winner. */
export async function claimInvitation(ctx: Ctx, token: string) {
  const p = ctx.principal;
  if (p.kind !== 'user') throw new ApiError(401, 'unauthenticated', 'Sign in to accept the invitation.');
  if (p.aal !== 'aal2') throw new ApiError(401, 'mfa_required', 'Set up your authenticator app before accepting.');
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw invalid('That invitation link is not valid.');
  return tx(ctx.db, async (c) => {
    const inv = await one<{ id: string; organization_id: string; email: string; role: Role; client_id: string | null; created_by: string | null; username: string | null; track: Track | null; paperwork: string[] }>(
      c,
      `update ops.invitations set claimed_at = now(), claimed_user_id = $2
        where token_hash = $1 and claimed_at is null and revoked_at is null and expires_at > now() and email = $3
        returning id, organization_id, email, role, client_id, created_by, username, track, paperwork`,
      [sha256(token), p.userId, p.email.toLowerCase()],
    );
    if (!inv) {
      const why = await one<{ claimed_at: Date | null; revoked_at: Date | null; expires_at: Date; email: string; organization_id: string }>(c, `select claimed_at, revoked_at, expires_at, email, organization_id from ops.invitations where token_hash=$1`, [sha256(token)]);
      const reason = !why ? 'unknown' : why.claimed_at ? 'already_claimed' : why.revoked_at ? 'revoked' : why.expires_at <= ctx.now() ? 'expired' : why.email !== p.email.toLowerCase() ? 'email_mismatch' : 'unknown';
      await audit(ctx.db, ctx, { action: 'invitation.claim', outcome: 'denied', organizationId: why?.organization_id ?? null, metadata: { reason } });
      const msg: Record<string, string> = {
        unknown: 'That invitation link is not valid.',
        already_claimed: 'This invitation has already been used.',
        revoked: 'This invitation was withdrawn. Ask the owner for a new one.',
        expired: 'This invitation has expired. Ask the owner for a new one.',
        email_mismatch: 'This invitation was sent to a different email address. Sign in with that address.',
      };
      throw new ApiError(403, `invite_${reason}`, msg[reason]);
    }
    const prior = await one<{ status: string }>(c, `select status from ops.memberships where organization_id=$1 and (user_id=$2 or email=$3) order by created_at desc limit 1`, [inv.organization_id, p.userId, inv.email]);
    if (prior?.status === 'offboarded') {
      await audit(ctx.db, ctx, { action: 'invitation.claim', outcome: 'denied', organizationId: inv.organization_id, metadata: { reason: 'offboarded' } });
      throw new ApiError(403, 'invite_offboarded', 'This account was offboarded. The owner must restore access directly.');
    }
    // Bootstrap owner (no creator) and client invites start active; team
    // invites wait for owner review.
    const status = inv.created_by === null || inv.role === 'client' ? 'active' : 'review_requested';
    let mem: { id: string } | undefined;
    try {
      mem = await one<{ id: string }>(
        c,
        `insert into ops.memberships (organization_id, user_id, email, role, client_id, status, onboarding, username)
         values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
        [inv.organization_id, p.userId, inv.email, inv.role, inv.client_id, status, JSON.stringify({ mfa: ctx.now().toISOString() }), inv.username],
      );
    } catch (err) {
      throw fromPg(err) ?? err;
    }
    await c.query(`update ops.invitations set membership_id=$2 where id=$1`, [inv.id, mem!.id]);
    // Team invitations start the human onboarding pipeline (paperwork →
    // profile → assessment → owner review), team-onboarding.ts.
    if (status === 'review_requested') await startFromInvitation(c, inv.organization_id, mem!.id, inv.track, inv.paperwork ?? []);
    await audit(c, { ...ctx, principal: { ...p, membership: { id: mem!.id, organizationId: inv.organization_id, role: inv.role, status: status as 'active', clientId: inv.client_id, email: inv.email, displayName: null } } },
      { action: 'invitation.claim', subjectType: 'membership', subjectId: mem!.id, outcome: 'succeeded', organizationId: inv.organization_id, metadata: { role: inv.role, status } });
    return { membershipId: mem!.id, status, role: inv.role };
  });
}

type MemberStatus = 'active' | 'suspended' | 'offboarded';

/** Owner-only, step-up. Suspension/offboarding revokes sessions, company
 *  access, open task assignments and unsent drafts immediately. */
export async function setMembershipStatus(ctx: Ctx, membershipId: string, status: MemberStatus, reason: string) {
  return tx(ctx.db, async (c) => {
    const owner = await requireOwnerStepUp(ctx, c, `membership.${status}`);
    const target = await one<{ id: string; user_id: string | null; role: Role; status: string }>(c, `select id, user_id, role, status from ops.memberships where id=$1 and organization_id=$2 for update`, [membershipId, owner.organizationId]);
    if (!target) throw notFound('team member');
    if (target.id === owner.id) throw invalid('You cannot change your own access.');
    if (target.status === 'offboarded') throw conflict('offboarded', 'This person was offboarded; invite them again to restore access.');
    if (target.role === 'owner' && status !== 'active') {
      const others = await one<{ n: number }>(c, `select count(*)::int n from ops.memberships where organization_id=$1 and role='owner' and status='active' and id<>$2`, [owner.organizationId, target.id]);
      if (!others!.n) throw invalid('The organization must keep at least one active owner.');
    }
    await c.query(`update ops.memberships set status=$2, status_changed_at=now(), status_changed_by=$3 where id=$1`, [target.id, status, owner.id]);
    // Activating someone straight from review is an owner override of the
    // onboarding pipeline: their onboarding row (if any) becomes active too,
    // so dialing and scoped work are not left switched off by a stale stage.
    let onboardingOverride = false;
    if (status === 'active' && target.status === 'review_requested') {
      onboardingOverride = Boolean((await c.query(`update ops.team_onboarding set stage='active', activated_by=$2, activated_at=now(), version=version+1, updated_at=now()
          where membership_id=$1 and stage <> 'active'`, [target.id, owner.id])).rowCount);
    }
    if (status === 'offboarded') await c.query(`update ops.team_onboarding set stage='offboarded', version=version+1, updated_at=now() where membership_id=$1`, [target.id]);
    let sessions = 0;
    if (status !== 'active') {
      if (target.user_id) sessions = await revokeUserSessions(c, target.user_id, `membership ${status}`);
      if (status === 'offboarded') {
        await c.query(`update ops.client_access set revoked_at=now() where membership_id=$1 and revoked_at is null`, [target.id]);
        await c.query(`update ops.tasks set assignee_kind=null, assignee_id=null, status=case when status='in_progress' then 'todo' else status end, updated_at=now()
                        where assignee_kind='membership' and assignee_id=$1 and status not in ('done','cancelled')`, [target.id]);
        await c.query(`update ops.deliveries set status='cancelled', last_error='author offboarded' where created_by=$1 and status in ('draft','approved')`, [target.id]);
        await c.query(`update ops.invitations set revoked_at=now(), revoked_by=$2 where created_by=$1 and claimed_at is null and revoked_at is null`, [target.id, owner.id]);
      }
    }
    await audit(c, ctx, { action: `membership.${status}`, subjectType: 'membership', subjectId: target.id, outcome: 'succeeded', metadata: { reason, sessions_revoked: sessions, ...(onboardingOverride ? { onboarding_override: true } : {}) } });
    return { ok: true, sessionsRevoked: sessions };
  });
}

export async function setRole(ctx: Ctx, membershipId: string, role: Exclude<Role, 'client'>) {
  return tx(ctx.db, async (c) => {
    const owner = await requireOwnerStepUp(ctx, c, 'membership.role');
    const t = await one<{ role: Role; user_id: string | null }>(c, `select role, user_id from ops.memberships where id=$1 and organization_id=$2`, [membershipId, owner.organizationId]);
    if (!t) throw notFound('team member');
    if (t.role === 'client') throw invalid('Client accounts cannot be given team roles.');
    if (membershipId === owner.id) throw invalid('You cannot change your own role.');
    await c.query(`update ops.memberships set role=$2 where id=$1`, [membershipId, role]);
    if (t.user_id) await revokeUserSessions(c, t.user_id, 'role changed');
    await audit(c, ctx, { action: 'membership.role', subjectType: 'membership', subjectId: membershipId, outcome: 'succeeded', metadata: { from: t.role, to: role } });
    return { ok: true };
  });
}

export async function grantClientAccess(ctx: Ctx, membershipId: string, clientId: string, grant: boolean) {
  return tx(ctx.db, async (c) => {
    const owner = await requireOwnerStepUp(ctx, c, grant ? 'access.grant' : 'access.revoke');
    const t = await one<{ role: Role }>(c, `select role from ops.memberships where id=$1 and organization_id=$2`, [membershipId, owner.organizationId]);
    if (!t) throw notFound('team member');
    if (t.role === 'client') throw invalid('Client accounts get access through their own company only.');
    if (grant) {
      await c.query(`insert into ops.client_access (organization_id, membership_id, client_id, granted_by) values ($1,$2,$3,$4)
                     on conflict (organization_id, membership_id, client_id) do update set revoked_at=null, granted_by=$4, granted_at=now()`,
        [owner.organizationId, membershipId, clientId, owner.id]);
    } else {
      await c.query(`update ops.client_access set revoked_at=now() where organization_id=$1 and membership_id=$2 and client_id=$3 and revoked_at is null`, [owner.organizationId, membershipId, clientId]);
    }
    await audit(c, ctx, { action: grant ? 'access.grant' : 'access.revoke', subjectType: 'membership', subjectId: membershipId, outcome: 'succeeded', scope: { client_id: clientId } });
    return { ok: true };
  });
}

export async function myChecklist(ctx: Ctx) {
  const p = ctx.principal;
  if (p.kind !== 'user' || !p.membership) throw denied();
  const m = p.membership;
  const row = await one<{ onboarding: Record<string, string> }>(ctx.db, `select onboarding from ops.memberships where id=$1`, [m.id]);
  const done = row?.onboarding ?? {};
  return { status: m.status, role: m.role, items: STAFF_ONBOARDING.map((i) => ({ ...i, doneAt: done[i.key] ?? null })) };
}

export async function completeChecklistItem(ctx: Ctx, key: string) {
  const p = ctx.principal;
  if (p.kind !== 'user' || !p.membership || p.aal !== 'aal2') throw denied();
  if (!STAFF_ONBOARDING.some((i) => i.key === key)) throw invalid('Unknown checklist item.');
  if (p.membership.status === 'suspended' || p.membership.status === 'offboarded') throw denied();
  await ctx.db.query(`update ops.memberships set onboarding = onboarding || jsonb_build_object($2::text, now()) where id=$1`, [p.membership.id, key]);
  await audit(ctx.db, ctx, { action: 'onboarding.item', subjectType: 'membership', subjectId: p.membership.id, outcome: 'succeeded', metadata: { key } });
  return myChecklist(ctx);
}

export async function teamOverview(ctx: Ctx) {
  const m = requireRole(ctx, 'owner', 'manager');
  const members = await many(ctx.db,
    `select m.id, m.email, m.display_name, m.role, m.status, m.status_changed_at, m.onboarding,
            (select count(*)::int from ops.tasks t where t.assignee_kind='membership' and t.assignee_id=m.id and t.status not in ('done','cancelled')) as open_tasks,
            (select coalesce(json_agg(json_build_object('client_id', ca.client_id, 'name', c.name)), '[]') from ops.client_access ca join ops.clients c on c.id=ca.client_id
              where ca.membership_id=m.id and ca.revoked_at is null) as access
       from ops.memberships m where m.organization_id=$1 and m.role <> 'client' order by m.status, m.role, m.email`, [m.organizationId]);
  const invitations = await many(ctx.db,
    `select id, email, role, expires_at, created_at, claimed_at, revoked_at, case when claimed_at is not null then 'claimed' when revoked_at is not null then 'revoked'
            when expires_at < now() then 'expired' else 'open' end as state from ops.invitations where organization_id=$1 and role <> 'client' order by created_at desc limit 100`, [m.organizationId]);
  return {
    flaggedTasks: await flaggedTasks(ctx.db, m.organizationId),
    members: members.map((r) => ({ ...r, readiness: Math.round((Object.keys((r as { onboarding: object }).onboarding ?? {}).filter((k) => STAFF_ONBOARDING.some((i) => i.key === k)).length / STAFF_ONBOARDING.length) * 100) })),
    invitations,
    checklist: STAFF_ONBOARDING,
  };
}

export async function listAssignable(ctx: Ctx) {
  const m = internal(ctx);
  return many(ctx.db, `select id, display_name, email, role from ops.memberships where organization_id=$1 and status='active' and role <> 'client' order by display_name nulls last, email`, [m.organizationId]);
}

export async function updateProfile(ctx: Ctx, displayName: string) {
  const m = member(ctx);
  await ctx.db.query(`update ops.memberships set display_name=$2 where id=$1`, [m.id, displayName.trim().slice(0, 80)]);
  return { ok: true };
}

/** CLI bootstrap: create the organization (if needed) and a first-owner
 *  invitation. Prints the claim link once; nothing secret is stored. */
export const USERNAME_RE = /^[a-z][a-z0-9_.-]{2,31}$/;

export async function bootstrapOwner(db: Db, publicOrigin: string, slug: string, name: string, email: string, ttlHours = 24, username: string | null = null) {
  const e = normalizeEmail(email);
  if (!e) throw new Error('invalid email');
  const u = username === null ? null : username.trim().toLowerCase();
  if (u !== null && !USERNAME_RE.test(u)) throw new Error('invalid username: 3-32 characters, lowercase letters, digits, dot, dash or underscore, starting with a letter');
  return tx(db, async (c) => {
    const org = (await one<{ id: string }>(c, `insert into ops.organizations (slug, name) values ($1,$2) on conflict (slug) do update set name = ops.organizations.name returning id`, [slug, name]))!;
    const owners = await one<{ n: number }>(c, `select count(*)::int n from ops.memberships where organization_id=$1 and role='owner' and status='active'`, [org.id]);
    if (owners!.n > 0) throw new Error('This organization already has an active owner; invite further owners from the Team section.');
    await c.query(`update ops.invitations set revoked_at=now() where organization_id=$1 and created_by is null and claimed_at is null and revoked_at is null`, [org.id]);
    if (u !== null) {
      const held = await one<{ email: string }>(c,
        `select email from ops.memberships where username=$1 and status <> 'offboarded'
         union all select email from ops.invitations where username=$1 and claimed_at is null and revoked_at is null limit 1`, [u]);
      if (held) throw new Error('That username is already in use.');
    }
    const token = newToken();
    await c.query(`insert into ops.invitations (organization_id, email, role, token_hash, expires_at, username) values ($1,$2,'owner',$3, now() + make_interval(hours => $4), $5)`, [org.id, e, sha256(token), ttlHours, u]);
    await c.query(`insert into ops.audit_events (organization_id, actor_kind, action, correlation_id, outcome, metadata) values ($1,'system','owner.bootstrap','cli','succeeded',$2)`,
      [org.id, JSON.stringify({ email_domain: e.split('@')[1], username: u })]);
    // The setup page lives at /login; the token stays in the fragment, so it
    // never reaches a server log or a Referer header.
    return { organizationId: org.id, claimUrl: `${publicOrigin}/login#/claim/${token}` };
  });
}

/** Maps a sign-in identifier to the email the IdP knows. An email passes
 *  through; a username resolves only while its holder is live (a membership
 *  that is not offboarded, or an open invitation). Returns null for an
 *  unknown username: the caller answers exactly as for a wrong password. */
export async function resolveLoginEmail(db: Db, identifier: string): Promise<string | null> {
  const id = identifier.trim().toLowerCase();
  if (id.includes('@')) return normalizeEmail(id);
  if (!USERNAME_RE.test(id)) return null;
  const r = await one<{ email: string }>(db,
    `select email from ops.memberships where username=$1 and status <> 'offboarded'
     union all
     select email from ops.invitations where username=$1 and claimed_at is null and revoked_at is null and expires_at > now()
     limit 1`, [id]);
  return r?.email ?? null;
}

/** An invitation whose setup link can still create an account, for the
 *  account-setup page. Null when claimed, revoked, expired, already used
 *  for a sign-up, or unknown (callers give one generic answer for all). */
export async function openInvitation(db: Db, token: string): Promise<{ id: string; email: string; role: Role; username: string | null } | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  return (await one<{ id: string; email: string; role: Role; username: string | null }>(db,
    `select id, email, role, username from ops.invitations
      where token_hash=$1 and claimed_at is null and revoked_at is null and expires_at > now() and signup_started_at is null`, [sha256(token)])) ?? null;
}

/** Atomically locks an invitation for account creation: one statement
 *  checks it is open, unlocked and addressed to `email`, and marks it.
 *  Concurrent sign-ups on the same link have exactly one winner. */
export async function lockInvitationForSignup(db: Db, token: string, email: string): Promise<{ id: string; email: string; role: Role; username: string | null } | null> {
  const e = normalizeEmail(email);
  if (!e || !/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  return (await one<{ id: string; email: string; role: Role; username: string | null }>(db,
    `update ops.invitations set signup_started_at = now()
      where token_hash=$1 and email=$2 and claimed_at is null and revoked_at is null and expires_at > now() and signup_started_at is null
      returning id, email, role, username`, [sha256(token), e])) ?? null;
}

/** Undoes the lock when the identity provider did not create the account. */
export async function releaseSignupLock(db: Db, invitationId: string): Promise<void> {
  await db.query(`update ops.invitations set signup_started_at = null where id=$1 and claimed_at is null`, [invitationId]);
}

/** Whether ops has evidence this user completed MFA: a membership (claiming
 *  one requires aal2) or any aal2 session. */
export async function hasMfaEvidence(db: Db, userId: string): Promise<boolean> {
  const r = await one(db, `select 1 from ops.memberships where user_id=$1 union all select 1 from ops.sessions where user_id=$1 and aal='aal2' limit 1`, [userId]);
  return Boolean(r);
}
