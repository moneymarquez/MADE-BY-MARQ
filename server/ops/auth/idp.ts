import { randomUUID, createHmac } from 'node:crypto';
import type { OpsConfig } from '../config';
import { signHs256 } from './jwt';

// Identity provider adapter. Production uses Supabase Auth (GoTrue REST)
// in the Made by Marq Supabase project; tests and local development use the
// fixture provider below. The ops server talks to the IdP; the browser
// never holds an IdP token beyond a single sign-in step.

export interface Factor { id: string; type: 'totp'; status: 'verified' | 'unverified' }

export interface IdentityProvider {
  signIn(email: string, password: string): Promise<{ accessToken: string; factors: Factor[] }>;
  signUp(email: string, password: string): Promise<{ accessToken: string | null; confirmationRequired: boolean }>;
  enrollTotp(accessToken: string): Promise<{ factorId: string; uri: string; qrSvg: string | null }>;
  verifyTotp(accessToken: string, factorId: string, code: string): Promise<{ accessToken: string }>;
  /** Sends the IdP's password-recovery email. Resolves whether or not the
   *  address exists, so callers cannot learn which accounts exist. */
  recover(email: string, redirectTo: string): Promise<void>;
  /** The factors on the account a (recovery) access token belongs to. */
  factors(accessToken: string): Promise<Factor[]>;
  /** Sets a new password. Needs an aal2 token when the account has MFA. */
  updatePassword(accessToken: string, password: string): Promise<void>;
}

export type IdpErrorCode = 'invalid_credentials' | 'invalid_code' | 'unavailable' | 'confirmation_required' | 'exists' | 'password_rejected';
export class IdpError extends Error {
  code: IdpErrorCode;
  constructor(code: IdpErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

// ── Supabase Auth ───────────────────────────────────────────────────────
export function supabaseIdp(cfg: OpsConfig, fetchImpl: typeof fetch = globalThis.fetch): IdentityProvider {
  const base = `${cfg.auth.supabaseUrl}/auth/v1`;
  const anon = cfg.auth.supabaseAnonKey ?? '';
  async function call(path: string, init: { method?: string; body?: unknown; token?: string }): Promise<Record<string, unknown>> {
    let res: Response;
    try {
      res = await fetchImpl(`${base}${path}`, {
        method: init.method ?? 'POST',
        headers: { apikey: anon, 'Content-Type': 'application/json', ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}) },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new IdpError('unavailable', 'Sign-in service is unreachable.');
    }
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.status >= 500) throw new IdpError('unavailable', 'Sign-in service error.');
    if (!res.ok) {
      const msg = String(data.msg ?? data.error_description ?? data.message ?? 'rejected');
      if (/confirm/i.test(msg)) throw new IdpError('confirmation_required', 'Confirm your email address first.');
      if (/already/i.test(msg)) throw new IdpError('exists', 'An account already exists for that email.');
      if (path === '/user' && /password/i.test(msg)) throw new IdpError('password_rejected', 'That password was not accepted. Choose a longer one you have not used before.');
      if (path.includes('/verify')) throw new IdpError('invalid_code', 'That code did not work.');
      throw new IdpError('invalid_credentials', 'Email or password is incorrect.');
    }
    return data;
  }
  return {
    async signIn(email, password) {
      const d = await call('/token?grant_type=password', { body: { email, password } });
      const user = (d.user ?? {}) as { factors?: Array<{ id: string; factor_type: string; status: string }> };
      const factors = (user.factors ?? [])
        .filter((f) => f.factor_type === 'totp')
        .map((f) => ({ id: f.id, type: 'totp' as const, status: f.status === 'verified' ? ('verified' as const) : ('unverified' as const) }));
      return { accessToken: String(d.access_token), factors };
    },
    async signUp(email, password) {
      const d = await call('/signup', { body: { email, password } });
      return { accessToken: typeof d.access_token === 'string' ? d.access_token : null, confirmationRequired: typeof d.access_token !== 'string' };
    },
    async enrollTotp(token) {
      const d = await call('/factors', { token, body: { factor_type: 'totp', friendly_name: `ops-${Date.now()}` } });
      const totp = (d.totp ?? {}) as { uri?: string; qr_code?: string };
      return { factorId: String(d.id), uri: String(totp.uri ?? ''), qrSvg: totp.qr_code ?? null };
    },
    async verifyTotp(token, factorId, code) {
      const ch = await call(`/factors/${encodeURIComponent(factorId)}/challenge`, { token, body: {} });
      const v = await call(`/factors/${encodeURIComponent(factorId)}/verify`, { token, body: { challenge_id: ch.id, code } });
      return { accessToken: String(v.access_token) };
    },
    async recover(email, redirectTo) {
      // GoTrue answers 200 for unknown addresses too.
      await call(`/recover?redirect_to=${encodeURIComponent(redirectTo)}`, { body: { email } });
    },
    async factors(token) {
      const d = await call('/user', { method: 'GET', token });
      return ((d.factors ?? []) as Array<{ id: string; factor_type: string; status: string }>)
        .filter((f) => f.factor_type === 'totp')
        .map((f) => ({ id: f.id, type: 'totp' as const, status: f.status === 'verified' ? ('verified' as const) : ('unverified' as const) }));
    },
    async updatePassword(token, password) {
      await call('/user', { method: 'PUT', token, body: { password } });
    },
  };
}

// ── Fixture IdP (tests and local development only) ──────────────────────
// Users live in memory. The TOTP "code" for a factor is derived from the
// factor id, so tests can compute it with `fixtureTotp(factorId)`.

export function fixtureTotp(factorId: string): string {
  const n = parseInt(createHmac('sha256', 'fixture-totp').update(factorId).digest('hex').slice(0, 8), 16);
  return String(n % 1_000_000).padStart(6, '0');
}

export interface FixtureIdp extends IdentityProvider {
  addUser(email: string, password: string, opts?: { withVerifiedTotp?: boolean; emailVerified?: boolean }): { userId: string; factorId: string | null };
  issue(email: string, aal: 'aal1' | 'aal2', iatOffsetSec?: number): string;
  setUnavailable(v: boolean): void;
  /** Recovery emails "sent" (tests read the link instead of an inbox). */
  recoveries: Array<{ email: string; redirectTo: string; accessToken: string | null }>;
  /** Simulates the factor lookup failing ('error') or listing nothing
   *  ('empty') for a recovery token. */
  setFactorLookup(mode: 'normal' | 'error' | 'empty'): void;
}

export function fixtureIdp(secret: string, now: () => number = () => Math.floor(Date.now() / 1000)): FixtureIdp {
  const users = new Map<string, { id: string; password: string; factors: Factor[]; emailVerified: boolean }>();
  let down = false;
  const sign = (email: string, aal: 'aal1' | 'aal2', iatOffset = 0) => {
    const u = users.get(email)!;
    const iat = now() + iatOffset;
    return signHs256(secret, { sub: u.id, email, aal, aud: 'authenticated', iat, exp: iat + 3600, user_metadata: { email_verified: u.emailVerified } });
  };
  const byToken = (token: string) => {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as { email: string };
    const u = users.get(payload.email);
    if (!u) throw new IdpError('invalid_credentials', 'Unknown user.');
    return { email: payload.email, u };
  };
  const guard = () => {
    if (down) throw new IdpError('unavailable', 'Sign-in service is unreachable.');
  };
  const recoveries: FixtureIdp['recoveries'] = [];
  let factorLookup: 'normal' | 'error' | 'empty' = 'normal';
  return {
    recoveries,
    setFactorLookup: (m) => {
      factorLookup = m;
    },
    addUser(email, password, opts = {}) {
      const id = randomUUID();
      const factors: Factor[] = opts.withVerifiedTotp === false ? [] : [{ id: randomUUID(), type: 'totp', status: 'verified' }];
      users.set(email.toLowerCase(), { id, password, factors, emailVerified: opts.emailVerified ?? true });
      return { userId: id, factorId: factors[0]?.id ?? null };
    },
    issue: (email, aal, off) => sign(email.toLowerCase(), aal, off),
    setUnavailable: (v) => {
      down = v;
    },
    async signIn(email, password) {
      guard();
      const u = users.get(email.toLowerCase());
      if (!u || u.password !== password) throw new IdpError('invalid_credentials', 'Email or password is incorrect.');
      return { accessToken: sign(email.toLowerCase(), 'aal1'), factors: u.factors };
    },
    async signUp(email, password) {
      guard();
      if (users.has(email.toLowerCase())) throw new IdpError('exists', 'An account already exists for that email.');
      users.set(email.toLowerCase(), { id: randomUUID(), password, factors: [], emailVerified: true });
      return { accessToken: sign(email.toLowerCase(), 'aal1'), confirmationRequired: false };
    },
    async enrollTotp(token) {
      guard();
      const { u, email } = byToken(token);
      const f: Factor = { id: randomUUID(), type: 'totp', status: 'unverified' };
      u.factors.push(f);
      return { factorId: f.id, uri: `otpauth://totp/MBM%20Ops:${encodeURIComponent(email)}?secret=FIXTURE`, qrSvg: null };
    },
    async verifyTotp(token, factorId, code) {
      guard();
      const { u, email } = byToken(token);
      const f = u.factors.find((x) => x.id === factorId);
      if (!f || code !== fixtureTotp(factorId)) throw new IdpError('invalid_code', 'That code did not work.');
      f.status = 'verified';
      return { accessToken: sign(email, 'aal2') };
    },
    async recover(email, redirectTo) {
      guard();
      const e = email.toLowerCase();
      recoveries.push({ email: e, redirectTo, accessToken: users.has(e) ? sign(e, 'aal1') : null });
    },
    async factors(token) {
      guard();
      if (factorLookup === 'error') throw new IdpError('unavailable', 'Sign-in service error.');
      if (factorLookup === 'empty') return [];
      return byToken(token).u.factors;
    },
    async updatePassword(token, password) {
      guard();
      const { u } = byToken(token);
      const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as { aal: string };
      if (u.factors.some((f) => f.status === 'verified') && payload.aal !== 'aal2') throw new IdpError('invalid_credentials', 'Verify your authenticator first.');
      if (password.length < 12) throw new IdpError('password_rejected', 'That password was not accepted.');
      u.password = password;
    },
  };
}
