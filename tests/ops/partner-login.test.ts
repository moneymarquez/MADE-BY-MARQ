import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, ORIGIN, type Harness } from './harness';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { bootstrapOwner } from '../../server/ops/team';

// Partner Login: the owner account is provisioned from a one-time setup link
// with a username, the owner chooses the password privately, sign-in works
// by username or email, /app/* is gated on the server, and recovery resets
// the password and signs every session out. Passwords here are generated per
// run; none is a fixed or default value.

const json = (body: unknown, cookie = '') => ({ headers: { origin: ORIGIN, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, payload: JSON.stringify(body) });
const freshPassword = () => `Pw-${randomUUID()}`;

describeDb('Partner Login: owner provisioning, username sign-in, gated /app, recovery', () => {
  let h: Harness;
  let token: string;
  let password: string;
  let ownerCookie: string;
  let factorId: string;
  const post = (url: string, body: unknown, cookie = '') => h.app.inject({ method: 'POST', url, ...json(body, cookie) });
  const page = (url: string, cookie = '') => h.app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });

  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ops-static-'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>ops</title><div id="root"></div>');
    h = await harness({ OPS_STATIC_DIR: dir });
    const r = await bootstrapOwner(h.db, ORIGIN, 'mbm-owner', 'Made by Marq (owner test)', 'zebra.owner@example.test', 24, 'fluffyzebra');
    expect(r.claimUrl.startsWith(`${ORIGIN}/login#/claim/`)).toBe(true);
    token = r.claimUrl.split('/claim/')[1];
    password = freshPassword();
  });
  afterAll(async () => { await h?.close(); });

  it('bootstrap validates the username and refuses one that is taken', async () => {
    await expect(bootstrapOwner(h.db, ORIGIN, 'mbm-x', 'X', 'x@example.test', 24, 'No Spaces!')).rejects.toThrow(/invalid username/);
    await expect(bootstrapOwner(h.db, ORIGIN, 'mbm-y', 'Y', 'y@example.test', 24, 'fluffyzebra')).rejects.toThrow(/already in use/);
    // Nothing about the setup is stored in the clear.
    const row = (await h.db.query(`select * from ops.invitations where username='fluffyzebra'`)).rows[0];
    expect(JSON.stringify(row)).not.toContain(token);
  });

  it('there is no public self-registration: sign-up needs an open invitation', async () => {
    const none = await post('/api/auth/signup', { token: 'x'.repeat(40), email: 'walk-in@example.test', password: freshPassword() });
    expect(none.statusCode).toBe(403);
    expect(none.json().code).toBe('invite_unavailable');
    // A body without an invitation token is refused outright.
    expect((await post('/api/auth/signup', { email: 'walk-in@example.test', password: freshPassword() })).statusCode).toBe(400);
  });

  it('the setup page learns the username and a masked email, nothing more', async () => {
    const r = await post('/api/auth/invitation', { token });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ username: 'fluffyzebra', role: 'owner', email: expect.stringMatching(/^z•+@example\.test$/) });
    expect((await post('/api/auth/invitation', { token: 'y'.repeat(40) })).statusCode).toBe(403);
  });

  it('the owner sets a private password, enrolls an authenticator and claims the owner role', async () => {
    const weak = await post('/api/auth/signup', { token, email: 'zebra.owner@example.test', password: 'short' });
    expect(weak.statusCode).toBe(400);
    const s = await post('/api/auth/signup', { token, email: 'Zebra.Owner@Example.test', password });
    expect(s.statusCode).toBe(200);
    expect(s.json().next).toBe('enroll');
    expect(s.headers['set-cookie']).toBeUndefined();
    const en = await post('/api/auth/mfa/enroll', { pending: s.json().pending });
    factorId = en.json().factorId;
    const v = await post('/api/auth/mfa/verify', { pending: s.json().pending, factorId, code: fixtureTotp(factorId) });
    expect(v.statusCode).toBe(200);
    ownerCookie = String(v.headers['set-cookie']).split(';')[0];
    const c = await post('/api/team/claim', { token }, ownerCookie);
    expect(c.statusCode).toBe(200);
    expect(c.json()).toMatchObject({ role: 'owner', status: 'active' });
    const me = await h.app.inject({ method: 'GET', url: '/api/me', headers: { cookie: ownerCookie } });
    expect(me.json().membership).toMatchObject({ role: 'owner', status: 'active' });
    const m = (await h.db.query(`select username from ops.memberships where email='zebra.owner@example.test'`)).rows[0];
    expect(m.username).toBe('fluffyzebra');
    // The link is single use, for sign-up as well as for claiming.
    expect((await post('/api/auth/signup', { token, email: 'zebra.owner@example.test', password: freshPassword() })).statusCode).toBe(403);
    expect((await post('/api/auth/invitation', { token })).statusCode).toBe(403);
  });

  it('signs in by username (any case) or email; a wrong password and an unknown username get the same answer', async () => {
    for (const identifier of ['fluffyzebra', 'FluffyZebra', 'zebra.owner@example.test']) {
      const r = await post('/api/auth/login', { identifier, password });
      expect(r.statusCode, identifier).toBe(200);
      expect(r.json().next).toBe('verify');
      expect(r.headers['set-cookie']).toBeUndefined();
    }
    const wrong = await post('/api/auth/login', { identifier: 'fluffyzebra', password: freshPassword() });
    const unknown = await post('/api/auth/login', { identifier: 'nosuchzebra', password: freshPassword() });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json().error).toBe(unknown.json().error);
    expect(wrong.json().code).toBe(unknown.json().code);
  });

  it('the username grants nothing by itself: no session without password and authenticator code', async () => {
    const l = await post('/api/auth/login', { identifier: 'fluffyzebra', password });
    const bad = await post('/api/auth/mfa/verify', { pending: l.json().pending, factorId, code: fixtureTotp(factorId) === '000000' ? '111111' : '000000' });
    expect(bad.statusCode).toBe(401);
    expect(bad.headers['set-cookie']).toBeUndefined();
    // A pending sign-in token is not a session.
    expect((await h.app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Bearer ${l.json().pending}` } })).statusCode).toBe(401);
  });

  it('owner-only actions are refused to other roles on the server', async () => {
    const staff = await h.user('staff.pl@example.test', 'staff');
    const manager = await h.user('manager.pl@example.test', 'manager');
    expect((await staff.post('/api/team/invitations', { email: 'n1@example.test', role: 'staff' })).status).toBe(403);
    expect((await manager.post('/api/team/invitations', { email: 'n2@example.test', role: 'owner' })).status).toBe(403);
    expect((await staff.post(`/api/team/members/${manager.membershipId}/role`, { role: 'owner' })).status).toBe(403);
    expect((await staff.get('/api/analytics?from=2026-01-01T00:00:00Z&to=2026-12-31T00:00:00Z')).status).toBe(403);
  });

  it('gates /app/* on the server and sends signed-in partners from /login to the Overview', async () => {
    const anon = await page('/app/overview');
    expect(anon.statusCode).toBe(302);
    expect(anon.headers.location).toBe('/login?next=%2Fapp%2Foverview');
    expect((await page('/app/outreach/leads')).headers.location).toBe('/login?next=%2Fapp%2Foutreach%2Fleads');
    expect((await page('/app')).statusCode).toBe(302);
    expect((await page('/login')).statusCode).toBe(200);
    expect((await page('/reset-password')).statusCode).toBe(200);
    // Protected APIs answer 401 without a session.
    for (const url of ['/api/me', '/api/overview', '/api/clients', '/api/team', '/api/analytics?from=2026-01-01T00:00:00Z&to=2026-12-31T00:00:00Z']) {
      expect((await page(url)).statusCode, url).toBe(401);
    }
    const ok = await page('/app/overview', ownerCookie);
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-type']).toMatch(/text\/html/);
    expect(ok.headers['cache-control']).toMatch(/no-(store|cache)/);
    const login = await page('/login', ownerCookie);
    expect(login.statusCode).toBe(302);
    expect(login.headers.location).toBe('/app/overview');
    // A client contact is sent to the portal, not the internal shell.
    const owner = await h.user('owner.pl@example.test', 'owner');
    const clientId = (await owner.post('/api/clients', { name: 'Gate Bakery' })).body.id;
    const client = await h.user('client.pl@example.test', 'client', { clientId });
    const c = await page('/app/overview', client.cookie);
    expect(c.statusCode).toBe(302);
    expect(c.headers.location).toBe('/portal.html');
  });

  it('a session survives a reload, expires when idle and ends on logout', async () => {
    const l = await post('/api/auth/login', { identifier: 'fluffyzebra', password });
    const v = await post('/api/auth/mfa/verify', { pending: l.json().pending, factorId, code: fixtureTotp(factorId) });
    const cookie = String(v.headers['set-cookie']).split(';')[0];
    expect(String(v.headers['set-cookie'])).toMatch(/HttpOnly; SameSite=Strict/);
    // "Refresh": the same cookie on new requests keeps working.
    expect((await page('/app/overview', cookie)).statusCode).toBe(200);
    expect((await page('/api/me', cookie)).statusCode).toBe(200);
    const out = await post('/api/auth/logout', {}, cookie);
    expect(String(out.headers['set-cookie'])).toMatch(/Max-Age=0/);
    expect((await page('/api/me', cookie)).statusCode).toBe(401);
    expect((await page('/app/overview', cookie)).statusCode).toBe(302);
    // Idle expiry is enforced by the server.
    const l2 = await post('/api/auth/login', { identifier: 'fluffyzebra', password });
    const v2 = await post('/api/auth/mfa/verify', { pending: l2.json().pending, factorId, code: fixtureTotp(factorId) });
    const idle = String(v2.headers['set-cookie']).split(';')[0];
    await h.db.query(`update ops.sessions set last_seen_at = now() - make_interval(mins => $1 + 1) where revoked_at is null and email='zebra.owner@example.test'`, [h.cfg.session.idleMinutes]);
    expect((await page('/api/me', idle)).statusCode).toBe(401);
    expect((await page('/api/me', ownerCookie)).statusCode).toBe(401);
  });

  it('rate-limits password attempts', async () => {
    const id = `ratelimit${randomUUID().slice(0, 6)}`;
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await post('/api/auth/login', { identifier: id, password: 'x' })).statusCode);
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes[10]).toBe(429);
  });

  it('password recovery: generic answer, authenticator required, all sessions signed out', async () => {
    const l = await post('/api/auth/login', { identifier: 'fluffyzebra', password });
    const v = await post('/api/auth/mfa/verify', { pending: l.json().pending, factorId, code: fixtureTotp(factorId) });
    const before = String(v.headers['set-cookie']).split(';')[0];

    const known = await post('/api/auth/recover', { identifier: 'fluffyzebra' });
    const unknown = await post('/api/auth/recover', { identifier: 'nobody-here' });
    expect(known.statusCode).toBe(200);
    expect(unknown.json()).toEqual(known.json());
    const sent = h.idp.recoveries.filter((r) => r.email === 'zebra.owner@example.test');
    expect(sent).toHaveLength(1);
    expect(sent[0].redirectTo).toBe(`${ORIGIN}/reset-password`);
    const recovery = sent[0].accessToken!;

    const next = freshPassword();
    const noCode = await post('/api/auth/reset', { recovery, password: next });
    expect(noCode.statusCode).toBe(400);
    expect(noCode.json().code).toBe('code_required');
    const badCode = await post('/api/auth/reset', { recovery, password: next, code: fixtureTotp(factorId) === '000000' ? '111111' : '000000' });
    expect(badCode.statusCode).toBe(401);
    expect((await post('/api/auth/reset', { recovery: 'not-a-token-at-all-xxxxxxxx', password: next, code: '123456' })).statusCode).toBe(401);
    const ok = await post('/api/auth/reset', { recovery, password: next, code: fixtureTotp(factorId) });
    expect(ok.statusCode).toBe(200);
    expect((await page('/api/me', before)).statusCode).toBe(401);
    expect((await post('/api/auth/login', { identifier: 'fluffyzebra', password })).statusCode).toBe(401);
    expect((await post('/api/auth/login', { identifier: 'fluffyzebra', password: next })).statusCode).toBe(200);
    password = next;
  });

  it('setup link: one account only, for the invited email, one generic answer for every refusal', async () => {
    const mk = async (slug: string, email: string) => (await bootstrapOwner(h.db, ORIGIN, slug, slug, email, 24)).claimUrl.split('/claim/')[1];
    const generic = (r: { statusCode: number; json(): { code: string; error: string } }) => [r.statusCode, r.json().code, r.json().error];
    const expected = [403, 'invite_unavailable', 'This setup link can’t be used. Ask the owner for a new one.'];

    // Wrong email: refused, and the link is not used up by the attempt.
    const t1 = await mk('inv-email', 'invited@example.test');
    expect(generic(await post('/api/auth/signup', { token: t1, email: 'someone.else@example.test', password: freshPassword() }))).toEqual(expected);
    expect((await post('/api/auth/invitation', { token: t1 })).statusCode).toBe(200);

    // Two sign-ups on one link at once: exactly one account is created.
    const both = await Promise.all([1, 2].map(() => post('/api/auth/signup', { token: t1, email: 'invited@example.test', password: freshPassword() })));
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 403]);
    expect(generic(both.find((r) => r.statusCode === 403)!)).toEqual(expected);
    // Locked once used, before any claim: a later sign-up is refused too.
    expect(generic(await post('/api/auth/signup', { token: t1, email: 'invited@example.test', password: freshPassword() }))).toEqual(expected);
    expect(generic(await post('/api/auth/invitation', { token: t1 }))).toEqual(expected);
    expect((await h.db.query(`select signup_started_at, claimed_at from ops.invitations where email='invited@example.test'`)).rows[0]).toMatchObject({ signup_started_at: expect.any(Date), claimed_at: null });

    // Expired, revoked and claimed links get the identical answer.
    const t2 = await mk('inv-expired', 'expired@example.test');
    await h.db.query(`update ops.invitations set expires_at = now() - interval '1 minute' where email='expired@example.test'`);
    expect(generic(await post('/api/auth/signup', { token: t2, email: 'expired@example.test', password: freshPassword() }))).toEqual(expected);
    const t3 = await mk('inv-revoked', 'revoked@example.test');
    await h.db.query(`update ops.invitations set revoked_at = now() where email='revoked@example.test'`);
    expect(generic(await post('/api/auth/signup', { token: t3, email: 'revoked@example.test', password: freshPassword() }))).toEqual(expected);
    // (claimed: the fluffyzebra link, claimed in an earlier test)
    expect(generic(await post('/api/auth/signup', { token, email: 'zebra.owner@example.test', password: freshPassword() }))).toEqual(expected);

    // If the IdP does not create the account, the lock is released so the
    // invited person can try again.
    const t4 = await mk('inv-retry', 'retry@example.test');
    h.idp.setUnavailable(true);
    expect((await post('/api/auth/signup', { token: t4, email: 'retry@example.test', password: freshPassword() })).statusCode).toBe(503);
    h.idp.setUnavailable(false);
    expect((await post('/api/auth/signup', { token: t4, email: 'retry@example.test', password: freshPassword() })).statusCode).toBe(200);
  });

  it('password reset fails closed when the authenticator cannot be confirmed', async () => {
    const recoveryFor = async (identifier: string, email: string) => {
      await post('/api/auth/recover', { identifier });
      return h.idp.recoveries.filter((r) => r.email === email).at(-1)!.accessToken!;
    };
    const attempt = freshPassword();
    // Signs in by email (same account; a separate rate-limit key from the
    // many username sign-ins earlier in this file).
    const stillWorks = async () => expect((await post('/api/auth/login', { identifier: 'zebra.owner@example.test', password })).statusCode).toBe(200);

    // 1. Factor lookup errors → refused (even with a valid code), password unchanged.
    let recovery = await recoveryFor('fluffyzebra', 'zebra.owner@example.test');
    h.idp.setFactorLookup('error');
    const err = await post('/api/auth/reset', { recovery, password: attempt, code: fixtureTotp(factorId) });
    expect(err.statusCode).toBe(503);
    expect(err.json().code).toBe('mfa_unverifiable');
    // 2. Lookup "succeeds" but lists no factors for an MFA account → refused.
    h.idp.setFactorLookup('empty');
    const empty = await post('/api/auth/reset', { recovery, password: attempt });
    expect(empty.statusCode).toBe(403);
    expect(empty.json().code).toBe('mfa_required');
    expect((await post('/api/auth/reset', { recovery, password: attempt, code: fixtureTotp(factorId) })).statusCode).toBe(403);
    h.idp.setFactorLookup('normal');
    await stillWorks();
    const denied = (await h.db.query(`select metadata->>'reason' r from ops.audit_events where action='auth.password_reset' and outcome='denied'`)).rows.map((x) => x.r);
    expect(denied).toEqual(expect.arrayContaining(['factors_unavailable', 'factors_missing_for_mfa_account']));

    // 3. An account with no verified authenticator at all cannot reset either.
    h.idp.addUser('nomfa@example.test', freshPassword(), { withVerifiedTotp: false });
    const nomfa = await post('/api/auth/reset', { recovery: await recoveryFor('nomfa@example.test', 'nomfa@example.test'), password: attempt });
    expect(nomfa.statusCode).toBe(403);

    // 4. Missing or wrong code → refused; 5. happy path with a valid code.
    recovery = await recoveryFor('fluffyzebra', 'zebra.owner@example.test');
    expect((await post('/api/auth/reset', { recovery, password: attempt })).json().code).toBe('code_required');
    expect((await post('/api/auth/reset', { recovery, password: attempt, code: fixtureTotp(factorId) === '000000' ? '111111' : '000000' })).statusCode).toBe(401);
    await stillWorks();
    expect((await post('/api/auth/reset', { recovery, password: attempt, code: fixtureTotp(factorId) })).statusCode).toBe(200);
    expect((await post('/api/auth/login', { identifier: 'zebra.owner@example.test', password: attempt })).statusCode).toBe(200);
    password = attempt;
  });

  it('audits sign-in outcomes without storing passwords', async () => {
    const rows = (await h.db.query(`select action, outcome, metadata from ops.audit_events where action like 'auth.%'`)).rows;
    expect(rows.some((r) => r.action === 'auth.signup' && r.outcome === 'denied')).toBe(true);
    expect(rows.some((r) => r.action === 'auth.password' && r.outcome === 'denied')).toBe(true);
    expect(rows.some((r) => r.action === 'auth.password_reset' && r.outcome === 'succeeded')).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(password);
    expect(JSON.stringify(rows)).not.toMatch(/Pw-[0-9a-f-]{36}/);
  });
});
