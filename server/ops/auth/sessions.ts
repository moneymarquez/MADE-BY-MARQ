import type { Db, Queryable } from '../db';
import { one, many } from '../db';
import { newToken, sha256 } from '../crypto';
import type { OpsConfig } from '../config';
import type { MembershipRef, Principal } from '../context';

// Opaque server-side sessions. Cookie: __Host-mbm_ops (HttpOnly, Secure,
// SameSite=Strict, Path=/). Idle and absolute expiry are enforced here, and
// the membership is re-read on EVERY request, so a suspension or offboard
// takes effect on the next privileged operation.

export const COOKIE = '__Host-mbm_ops';
export const DEV_COOKIE = 'mbm_ops'; // http://localhost cannot use __Host- (needs Secure)

export function cookieName(cfg: OpsConfig): string {
  return cfg.publicOrigin.startsWith('https://') ? COOKIE : DEV_COOKIE;
}

export function sessionCookie(cfg: OpsConfig, token: string, maxAgeSec: number): string {
  const secure = cfg.publicOrigin.startsWith('https://');
  return `${cookieName(cfg)}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
}

export function clearCookie(cfg: OpsConfig): string {
  return sessionCookie(cfg, '', 0);
}

export async function createSession(q: Queryable, cfg: OpsConfig, user: { sub: string; email: string; aal: 'aal1' | 'aal2' }, steppedUpAt: Date | null): Promise<{ token: string; id: string }> {
  const token = newToken();
  const row = await one<{ id: string }>(
    q,
    `insert into ops.sessions (token_hash, user_id, email, aal, expires_at, stepped_up_at)
     values ($1,$2,$3,$4, now() + make_interval(hours => $5), $6) returning id`,
    [sha256(token), user.sub, user.email, user.aal, cfg.session.maxHours, steppedUpAt],
  );
  return { token, id: row!.id };
}

interface SessionRow { id: string; user_id: string; email: string; aal: 'aal1' | 'aal2'; stepped_up_at: Date | null }

export async function resolveSession(db: Db, cfg: OpsConfig, token: string | undefined, orgHint?: string): Promise<Principal | null> {
  if (!token || token.length < 20 || token.length > 100) return null;
  const s = await one<SessionRow>(
    db,
    `update ops.sessions set last_seen_at = now()
      where token_hash = $1 and revoked_at is null and expires_at > now()
        and last_seen_at > now() - make_interval(mins => $2)
      returning id, user_id, email, aal, stepped_up_at`,
    [sha256(token), cfg.session.idleMinutes],
  );
  if (!s) return null;
  const membership = await membershipFor(db, s.user_id, orgHint);
  return { kind: 'user', userId: s.user_id, email: s.email, sessionId: s.id, aal: s.aal, steppedUpAt: s.stepped_up_at, membership };
}

export async function membershipFor(q: Queryable, userId: string, orgHint?: string): Promise<MembershipRef | null> {
  const rows = await many<{ id: string; organization_id: string; role: MembershipRef['role']; status: MembershipRef['status']; client_id: string | null; email: string; display_name: string | null }>(
    q,
    `select id, organization_id, role, status, client_id, email, display_name from ops.memberships
      where user_id = $1 order by (status = 'active') desc, created_at`,
    [userId],
  );
  const m = (orgHint ? rows.find((r) => r.organization_id === orgHint) : undefined) ?? rows[0];
  if (!m) return null;
  return { id: m.id, organizationId: m.organization_id, role: m.role, status: m.status, clientId: m.client_id, email: m.email, displayName: m.display_name };
}

export async function revokeSession(q: Queryable, sessionId: string, reason: string): Promise<void> {
  await q.query(`update ops.sessions set revoked_at = now(), revoked_reason = $2 where id = $1 and revoked_at is null`, [sessionId, reason]);
}

export async function revokeUserSessions(q: Queryable, userId: string, reason: string): Promise<number> {
  const r = await q.query(`update ops.sessions set revoked_at = now(), revoked_reason = $2 where user_id = $1 and revoked_at is null`, [userId, reason]);
  return r.rowCount ?? 0;
}

/** `at` is the app clock, the same one step-up freshness is judged by. */
export async function markSteppedUp(q: Queryable, sessionId: string, userId: string, at: Date): Promise<boolean> {
  const r = await q.query(`update ops.sessions set stepped_up_at = $3, aal = 'aal2' where id = $1 and user_id = $2 and revoked_at is null`, [sessionId, userId, at]);
  return r.rowCount === 1;
}
