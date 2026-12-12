import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { describe } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { loadOpsConfig, type OpsConfig } from '../../server/ops/config';
import { createDb, migrate, type Db } from '../../server/ops/db';
import { fixtureProviders, type FixtureState, type Providers } from '../../server/ops/providers';
import { fixtureIdp, fixtureTotp, type FixtureIdp } from '../../server/ops/auth/idp';
import { buildOpsApp } from '../../server/ops/app';
import { runOnce } from '../../server/ops/outbox';
import { addDays, localDay } from '../../server/ops/analytics-period';
import { handlers } from '../../server/ops/jobs';
import { seedAcademy } from '../../server/ops/seed';

// Integration harness. Each test FILE gets its own throwaway database
// (created from TEST_DATABASE_URL's server), migrated from scratch, so
// files can run in parallel and nothing touches a real environment.
// Without TEST_DATABASE_URL the DB suites are skipped (the Docker build
// runs unit tests only; CI provides Postgres).

export const TEST_DB = process.env.TEST_DATABASE_URL;
export const describeDb = TEST_DB ? describe : describe.skip;
export const ORIGIN = 'http://ops.test';
/** The website origin and broker secret the ops pay API expects (tests only). */
export const SITE_ORIGIN = 'https://site.test';
export const PAY_BROKER_SECRET = 'pay-broker-secret-for-tests-only-0123456789';
export const INTAKE_BROKER_SECRET = 'intake-broker-secret-for-tests-only-0123456789';

export function testConfig(over: Record<string, string> = {}): OpsConfig {
  return loadOpsConfig({
    OPS_ENVIRONMENT: 'test',
    OPS_DATABASE_URL: 'postgres://unused',
    OPS_PUBLIC_ORIGIN: ORIGIN,
    OPS_AUTH_MODE: 'fixture',
    OPS_FIXTURE_AUTH_SECRET: 'test-secret-' + 'x'.repeat(20),
    OPS_FLAG_EMAIL: '1',
    OPS_FLAG_OUTREACH: '1',
    OPS_FLAG_PAYMENTS: '1',
    OPS_FLAG_CALENDAR: '1',
    OPS_FLAG_AGENT_ACTIONS: '1',
    OPS_FLAG_WHATSAPP: '1',
    OPS_STATIC_DIR: '/nonexistent',
    OPS_SITE_ORIGIN: SITE_ORIGIN,
    OPS_PAY_BROKER_SECRET: PAY_BROKER_SECRET,
    OPS_INTAKE_BROKER_SECRET: INTAKE_BROKER_SECRET,
    OPS_INTAKE_ORG: 'made-by-marq',
    ...over,
  });
}

export async function createTestDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  const base = new URL(TEST_DB!);
  const name = `ops_t_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query(`create database ${name}`);
  await admin.end();
  const url = new URL(base.toString());
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    drop: async () => {
      const a = new pg.Client({ connectionString: TEST_DB });
      await a.connect();
      await a.query(`drop database if exists ${name} with (force)`);
      await a.end();
    },
  };
}

export interface Harness {
  app: FastifyInstance;
  db: Db;
  cfg: OpsConfig;
  providers: Providers & { state: FixtureState };
  idp: FixtureIdp;
  clock: { now: Date; advance(ms: number): void };
  orgId: string;
  org2Id: string;
  close(): Promise<void>;
  user(email: string, role: 'owner' | 'manager' | 'staff' | 'client', opts?: { orgId?: string; clientId?: string; status?: string }): Promise<Session>;
  work(): Promise<{ done: number; retried: number; dead: number }>;
}

export interface Session {
  cookie: string;
  membershipId: string;
  userId: string;
  email: string;
  factorId: string;
  get<T = any>(url: string): Promise<{ status: number; body: T }>;
  post<T = any>(url: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; body: T }>;
  patch<T = any>(url: string, body?: unknown): Promise<{ status: number; body: T }>;
  put<T = any>(url: string, body?: unknown): Promise<{ status: number; body: T }>;
  del<T = any>(url: string): Promise<{ status: number; body: T }>;
  stepUp(): Promise<void>;
}

export async function harness(over: Record<string, string> = {}): Promise<Harness> {
  const tdb = await createTestDatabase();
  const cfg = { ...testConfig(over), databaseUrl: tdb.url };
  const db = createDb(tdb.url, 20);
  await migrate(db);
  const providers = fixtureProviders();
  const idp = fixtureIdp(cfg.auth.fixtureSecret!);
  const clock = { now: new Date(), advance(ms: number) { this.now = new Date(this.now.getTime() + ms); } };
  const app = await buildOpsApp({ db, cfg, providers, idp, now: () => new Date(Math.max(Date.now(), clock.now.getTime())), log: (m) => { if (process.env.OPS_TEST_LOG || (m as { level?: string }).level === 'error') console.error(JSON.stringify(m)); } });
  const orgId = (await db.query(`insert into ops.organizations (slug, name) values ('made-by-marq','Made by Marq') returning id`)).rows[0].id;
  const org2Id = (await db.query(`insert into ops.organizations (slug, name) values ('other-agency','Other Agency') returning id`)).rows[0].id;
  await seedAcademy(db, 'made-by-marq');

  const request = async (cookie: string, method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await app.inject({ method: method as 'GET', url, headers: { cookie, origin: cfg.publicOrigin, ...(body !== undefined || method !== 'GET' ? { 'content-type': 'application/json' } : {}), ...headers }, payload: body === undefined ? (method === 'GET' ? undefined : '{}') : JSON.stringify(body) });
    let parsed: unknown;
    try { parsed = r.json(); } catch { parsed = r.body; }
    return { status: r.statusCode, body: parsed as any, headers: r.headers };
  };

  async function login(email: string, factorId: string): Promise<string> {
    const l = await request('', 'POST', '/api/auth/login', { email, password: 'pw-' + email });
    if (l.status !== 200) throw new Error(`login failed ${l.status} ${JSON.stringify(l.body)}`);
    const v = await request('', 'POST', '/api/auth/mfa/verify', { pending: l.body.pending, factorId, code: fixtureTotp(factorId) });
    if (v.status !== 200) throw new Error(`mfa failed ${v.status} ${JSON.stringify(v.body)}`);
    const set = String(v.headers['set-cookie']);
    return set.split(';')[0];
  }

  const h: Harness = {
    app, db, cfg, providers, idp, clock, orgId, org2Id,
    async close() {
      await app.close();
      await db.end();
      await tdb.drop();
    },
    async user(email, role, opts = {}) {
      const { userId, factorId } = idp.addUser(email, 'pw-' + email);
      const m = await db.query(`insert into ops.memberships (organization_id, user_id, email, display_name, role, client_id, status) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
        [opts.orgId ?? orgId, userId, email, email.split('@')[0], role, opts.clientId ?? null, opts.status ?? 'active']);
      const cookie = await login(email, factorId!);
      const s: Session = {
        cookie, membershipId: m.rows[0].id, userId, email, factorId: factorId!,
        get: (url) => request(s.cookie, 'GET', url),
        post: (url, body, headers) => request(s.cookie, 'POST', url, body ?? {}, headers),
        patch: (url, body) => request(s.cookie, 'PATCH', url, body ?? {}),
        put: (url, body) => request(s.cookie, 'PUT', url, body ?? {}),
        del: (url) => request(s.cookie, 'DELETE', url, {}),
        async stepUp() {
          const pending = idp.issue(email, 'aal1');
          const r = await request(s.cookie, 'POST', '/api/auth/mfa/verify', { pending, factorId: s.factorId, code: fixtureTotp(s.factorId), purpose: 'step_up' });
          if (r.status !== 200) throw new Error(`step-up failed ${JSON.stringify(r.body)}`);
        },
      };
      return s;
    },
    work: () => runOnce(db, handlers(cfg, providers), 'test-worker', 50),
  };
  return h;
}

export const key = () => `k-${randomUUID()}`;

/** Calls the pay broker API the way the website's server does: no cookie,
 *  no browser Origin, bearer secret + X-Embed-Origin. */
export async function broker(h: Harness, action: 'summary' | 'session', body: unknown, headers: Record<string, string> = {}) {
  const r = await h.app.inject({
    method: 'POST',
    url: `/api/pay/${action}`,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${PAY_BROKER_SECRET}`, 'x-embed-origin': SITE_ORIGIN, ...headers },
    payload: JSON.stringify(body),
  });
  let parsed: any;
  try { parsed = r.json(); } catch { parsed = r.body; }
  return { status: r.statusCode, body: parsed };
}

/** The token from a pay link URL (<site>/#/pay/<token>). */
export const tokenOf = (url: string) => url.split('#/pay/')[1];

/** A date (YYYY-MM-DD) in the business time zone the app reports in
 *  (OPS_SCHEDULE_TIMEZONE, America/Denver by default), offset by whole days.
 *  Use it, not the UTC date: from midnight UTC until midnight in that zone the
 *  UTC date is already tomorrow there, so "today" falls outside every period. */
export const businessDay = (offsetDays = 0, tz = testConfig().scheduling.timezone) => addDays(localDay(new Date(), tz), offsetDays);
