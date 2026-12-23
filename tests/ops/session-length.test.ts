import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, ORIGIN, type Harness } from './harness';
import { fixtureTotp } from '../../server/ops/auth/idp';
import { loadOpsConfig } from '../../server/ops/config';

// #84: the owner stays signed in for at least a day. Sessions slide (default
// 7 days of inactivity), renew the cookie at most hourly, and stop at an
// absolute cap (default 30 days). Time passing is simulated by moving the
// session row's timestamps back, which is what the server compares against.

const DAY = 24 * 3600;

describe('session length config (#84)', () => {
  const base = { OPS_ENVIRONMENT: 'development', OPS_DATABASE_URL: 'postgres://x', OPS_AUTH_MODE: 'fixture', OPS_FIXTURE_AUTH_SECRET: 'x'.repeat(32) };

  it('defaults to a 7-day sliding window and a 30-day cap', () => {
    const c = loadOpsConfig(base);
    expect(c.session.idleMinutes).toBe(7 * 24 * 60);
    expect(c.session.maxHours).toBe(30 * 24);
  });

  it('refuses anything that could end an active session before 24 hours', () => {
    expect(() => loadOpsConfig({ ...base, OPS_SESSION_IDLE_MINUTES: '120' })).toThrow(/OPS_SESSION_IDLE_MINUTES must be an integer between 1440/);
    expect(() => loadOpsConfig({ ...base, OPS_SESSION_MAX_HOURS: '12' })).toThrow(/OPS_SESSION_MAX_HOURS must be an integer between 24/);
    expect(() => loadOpsConfig({ ...base, OPS_SESSION_IDLE_MINUTES: '1440', OPS_SESSION_MAX_HOURS: '24' })).not.toThrow();
    // The idle window can't be longer than the cap when both are set...
    expect(() => loadOpsConfig({ ...base, OPS_SESSION_IDLE_MINUTES: '4320', OPS_SESSION_MAX_HOURS: '48' })).toThrow(/must not be longer than OPS_SESSION_MAX_HOURS/);
    // ...and a shorter cap alone just shortens the default window.
    expect(loadOpsConfig({ ...base, OPS_SESSION_MAX_HOURS: '48' }).session.idleMinutes).toBe(48 * 60);
    // The ranges reach far enough to configure a week and a month.
    expect(loadOpsConfig({ ...base, OPS_SESSION_IDLE_MINUTES: '43200', OPS_SESSION_MAX_HOURS: '2160' }).session.maxHours).toBe(2160);
  });
});

describeDb('sliding sign-in session (#84)', () => {
  let h: Harness;
  let factorId: string;
  const email = 'session.owner@example.test';
  const pw = 'pw-session-owner';
  const json = (body: unknown, cookie = '') => ({ headers: { origin: ORIGIN, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, payload: JSON.stringify(body) });
  const post = (url: string, body: unknown, cookie = '') => h.app.inject({ method: 'POST', url, ...json(body, cookie) });
  const get = (url: string, cookie: string) => h.app.inject({ method: 'GET', url, headers: { cookie } });

  async function signIn(): Promise<{ cookie: string; setCookie: string; id: string }> {
    const l = await post('/api/auth/login', { email, password: pw });
    const v = await post('/api/auth/mfa/verify', { pending: l.json().pending, factorId, code: fixtureTotp(factorId) });
    expect(v.statusCode).toBe(200);
    const setCookie = String(v.headers['set-cookie']);
    const cookie = setCookie.split(';')[0];
    const id = (await h.db.query(`select id from ops.sessions where revoked_at is null and email=$1 order by created_at desc limit 1`, [email])).rows[0].id;
    return { cookie, setCookie, id };
  }
  /** Pretend `hours` have passed since the last request (and since sign-in). */
  async function pass(id: string, hours: number) {
    await h.db.query(
      `update ops.sessions set created_at = created_at - make_interval(secs => $2), last_seen_at = last_seen_at - make_interval(secs => $2), expires_at = expires_at - make_interval(secs => $2) where id = $1`,
      [id, hours * 3600],
    );
  }
  const maxAge = (setCookie: unknown) => Number(/Max-Age=(\d+)/.exec(String(setCookie))?.[1]);

  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ops-static-'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>ops</title><div id="root"></div>');
    h = await harness({ OPS_STATIC_DIR: dir });
    factorId = h.idp.addUser(email, pw).factorId!;
  });
  afterAll(async () => { await h?.close(); });

  it('sign-in sets a persistent HttpOnly, SameSite=Lax cookie of 7 days', async () => {
    const s = await signIn();
    expect(s.setCookie).toMatch(/; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+/);
    expect(maxAge(s.setCookie)).toBe(7 * DAY);
    expect(maxAge(s.setCookie)).toBeGreaterThanOrEqual(DAY);
    const row = (await h.db.query(`select extract(epoch from expires_at - created_at)::int n from ops.sessions where id=$1`, [s.id])).rows[0];
    expect(Math.abs(row.n - 30 * DAY)).toBeLessThan(5);
  });

  it('stays signed in after 3 hours idle and 13 hours after sign-in', async () => {
    const s = await signIn();
    await pass(s.id, 3);
    expect((await get('/api/me', s.cookie)).statusCode).toBe(200);
    await pass(s.id, 10); // 13 hours since sign-in; last use 10 hours ago
    expect((await get('/api/me', s.cookie)).statusCode).toBe(200);
    await pass(s.id, 20); // overnight + a working day, used within the window
    expect((await get('/app/overview', s.cookie)).statusCode).toBe(200);
  });

  it('activity renews the cookie at most hourly, and the window slides', async () => {
    const s = await signIn();
    // A request right after sign-in doesn't re-send the cookie.
    expect((await get('/api/me', s.cookie)).headers['set-cookie']).toBeUndefined();
    await pass(s.id, 2);
    const r = await get('/api/me', s.cookie);
    expect(r.statusCode).toBe(200);
    expect(String(r.headers['set-cookie'])).toMatch(/HttpOnly; SameSite=Lax/);
    expect(maxAge(r.headers['set-cookie'])).toBe(7 * DAY);
    expect((await get('/api/me', s.cookie)).headers['set-cookie']).toBeUndefined();
    // Pages renew too.
    await pass(s.id, 1.5);
    expect(maxAge((await get('/app/overview', s.cookie)).headers['set-cookie'])).toBe(7 * DAY);
    // Six days quiet, use, six more days quiet: still signed in (12 days total).
    await pass(s.id, 6 * 24);
    expect((await get('/api/me', s.cookie)).statusCode).toBe(200);
    await pass(s.id, 6 * 24);
    expect((await get('/api/me', s.cookie)).statusCode).toBe(200);
    // More than 7 days without use ends it.
    await pass(s.id, 7 * 24 + 1);
    expect((await get('/api/me', s.cookie)).statusCode).toBe(401);
    expect((await get('/app/overview', s.cookie)).statusCode).toBe(302);
  });

  it('stops at the absolute cap, and the cookie never outlives it', async () => {
    const s = await signIn();
    // 29.5 days since sign-in, used 2 hours ago: renewed only up to the cap.
    await h.db.query(`update ops.sessions set created_at = now() - interval '29 days 12 hours', expires_at = now() + interval '12 hours', last_seen_at = now() - interval '2 hours' where id=$1`, [s.id]);
    const r = await get('/api/me', s.cookie);
    expect(r.statusCode).toBe(200);
    const left = maxAge(r.headers['set-cookie']);
    expect(left).toBeLessThanOrEqual(12 * 3600);
    expect(left).toBeGreaterThan(12 * 3600 - 60);
    // Past the cap: signed out even though it was used a minute ago.
    await h.db.query(`update ops.sessions set expires_at = now() - interval '1 second', last_seen_at = now() - interval '1 minute' where id=$1`, [s.id]);
    expect((await get('/api/me', s.cookie)).statusCode).toBe(401);
  });

  it('logout still ends the session and clears the cookie', async () => {
    const s = await signIn();
    await pass(s.id, 2);
    const out = await post('/api/auth/logout', {}, s.cookie);
    // The clear wins over the hourly renewal on the same response.
    expect(String(out.headers['set-cookie'])).toMatch(/Max-Age=0/);
    expect((await get('/api/me', s.cookie)).statusCode).toBe(401);
    expect((await get('/app/overview', s.cookie)).statusCode).toBe(302);
  });
});
