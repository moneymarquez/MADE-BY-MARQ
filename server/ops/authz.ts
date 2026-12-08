import type { Queryable } from './db';
import { one } from './db';
import type { Ctx, MembershipRef, Role } from './context';
import { denied, unauthenticated, ApiError } from './errors';
import { audit } from './audit';

// Object authorization. Rules (see docs/crm/permissions.md):
//   owner    everything in the organization; sensitive changes need a
//            fresh step-up (re-verified MFA within OPS_STEP_UP_MINUTES).
//   manager  all CRM/project records; no rates, contracts, payments,
//            access grants or agent capability changes.
//   staff    only companies they own, were granted, or have assigned work in.
//   client   portal projection of their own company only (never this API).
// All checks are server-side and re-run on every request.

export function member(ctx: Ctx): MembershipRef {
  const p = ctx.principal;
  if (p.kind !== 'user') throw unauthenticated();
  if (p.aal !== 'aal2') throw new ApiError(401, 'mfa_required', 'Verify your authenticator code to continue.');
  const m = p.membership;
  if (!m) throw denied('Your account is not part of the team yet.', 'no_membership');
  if (m.status === 'review_requested') throw denied('Your access is waiting for owner review.', 'review_requested');
  if (m.status === 'suspended') throw denied('Your access is suspended. Contact the owner.', 'suspended');
  if (m.status === 'offboarded') throw denied('Your access has ended.', 'offboarded');
  return m;
}

export function requireRole(ctx: Ctx, ...roles: Role[]): MembershipRef {
  const m = member(ctx);
  if (!roles.includes(m.role)) throw denied();
  return m;
}

export const staffRoles: Role[] = ['owner', 'manager', 'staff'];
export const internal = (ctx: Ctx) => requireRole(ctx, ...staffRoles);

/** Owner + fresh step-up. Denials of sensitive actions are audited. */
/** Denials are audited on the pool (`ctx.db`), not on `_q`: the caller's
 *  transaction rolls back when we throw, and a denial must still be recorded. */
export async function requireOwnerStepUp(ctx: Ctx, _q: Queryable, action: string): Promise<MembershipRef> {
  const m = member(ctx);
  const p = ctx.principal;
  if (m.role !== 'owner') {
    await audit(ctx.db, ctx, { action, outcome: 'denied', metadata: { reason: 'not_owner', role: m.role } });
    throw denied('Only the owner can do this.', 'owner_only');
  }
  const fresh = p.kind === 'user' && p.steppedUpAt && ctx.now().getTime() - new Date(p.steppedUpAt).getTime() < ctx.cfg.session.stepUpMinutes * 60_000;
  if (!fresh) {
    await audit(ctx.db, ctx, { action, outcome: 'denied', metadata: { reason: 'step_up_required' } });
    throw new ApiError(401, 'step_up_required', 'Confirm with your authenticator code to make this change.');
  }
  return m;
}

/** SQL predicate (as a string with $n placeholders starting at `start`)
 *  restricting `alias`.id (a client id column) to what the member may see. */
export function clientScope(m: MembershipRef, clientIdExpr: string, start: number): { sql: string; params: unknown[] } {
  if (m.role === 'owner' || m.role === 'manager') return { sql: 'true', params: [] };
  return {
    sql: `(exists (select 1 from ops.client_access ca where ca.organization_id = $${start} and ca.membership_id = $${start + 1}
                    and ca.client_id = ${clientIdExpr} and ca.revoked_at is null)
           or exists (select 1 from ops.clients cx where cx.id = ${clientIdExpr} and cx.owner_membership_id = $${start + 1})
           or exists (select 1 from ops.tasks tx where tx.client_id = ${clientIdExpr} and tx.assignee_kind = 'membership'
                       and tx.assignee_id = $${start + 1} and tx.status not in ('done','cancelled')))`,
    params: [m.organizationId, m.id],
  };
}

export async function assertClientAccess(ctx: Ctx, q: Queryable, clientId: string): Promise<MembershipRef> {
  const m = internal(ctx);
  const scope = clientScope(m, '$2', 3);
  const row = await one(q, `select 1 from ops.clients c where c.organization_id = $1 and c.id = $2 and ${scope.sql}`, [m.organizationId, clientId, ...scope.params]);
  if (!row) {
    await audit(ctx.db, ctx, { action: 'client.access', subjectType: 'client', subjectId: clientId, outcome: 'denied' });
    // Same answer for "missing" and "not yours": no existence oracle.
    throw new ApiError(404, 'not_found', 'That company does not exist or is not available to you.');
  }
  return m;
}

export function requireSession(ctx: Ctx): void {
  if (ctx.principal.kind !== 'user') throw unauthenticated();
}
