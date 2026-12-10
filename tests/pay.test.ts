import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp, type Logger } from '../server/app';
import { ConfigError, loadConfig } from '../server/config';
import { blockOutboundFetch, OutboundBlockedError } from '../server/outbound';
import { handlePay, parsePayConfig, RateLimiter, type PayConfig, type PayDeps } from '../worker/lib/pay';

// The private payment page broker. EcoDeMarq is faked: these tests make no
// outbound request and use no Stripe key.

const TOKEN = 'A'.repeat(40) + 'b_-';
const SECRET = 'broker-secret-'.padEnd(40, 'x');
const UPSTREAM = 'https://billing.ecodemarq.test';
const ORIGIN = 'https://staging.madebymarq.test';

const PAY_ENV = {
  ECODEMARQ_BILLING_URL: UPSTREAM,
  ECODEMARQ_BROKER_SECRET: SECRET,
  PAY_PUBLIC_ORIGIN: ORIGIN,
  PAY_STRIPE_MODE: 'test',
};

const CFG: PayConfig = { upstream: 'ecodemarq', upstreamUrl: UPSTREAM, brokerSecret: SECRET, publicOrigin: ORIGIN, stripeMode: 'test' };
const OPS_UPSTREAM = 'https://ops.madebymarq.test';
const OPS_CFG: PayConfig = { upstream: 'ops', upstreamUrl: OPS_UPSTREAM, brokerSecret: SECRET, publicOrigin: ORIGIN, stripeMode: 'test' };

const SUMMARY = {
  projectLabel: 'Website build',
  currency: 'usd',
  kind: 'installment_plan',
  dueTodayCents: 50000,
  totalCents: 200000,
  schedule: [
    { label: 'Payment 1 of 3', amountCents: 50000, due: '2027-01-08' },
    { label: 'Payment 2 of 3', amountCents: 50000, due: '2027-02-08' },
    { label: 'Payment 3 of 3', amountCents: 50000, due: '2027-03-08' },
  ],
  livemode: false,
};

const SESSION = {
  state: 'payable',
  clientSecret: 'cs_test_a1B2c3_secret_d4E5f6',
  publishableKey: 'pk_test_51abcDEF',
  livemode: false,
  expiresAt: '2027-01-08T00:00:00Z',
};

interface Call {
  url: string;
  init: RequestInit;
}

function fakeUpstream(respond: (action: string) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    return respond(url.split('/').pop()!);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function deps(fetchImpl: typeof fetch, logs: Record<string, unknown>[] = []): PayDeps {
  return { fetch: fetchImpl, limiter: new RateLimiter(), log: (m) => logs.push(m) };
}

function req(path: string, body: unknown = { token: TOKEN }, headers: Record<string, string> = {}) {
  return new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function call(path: string, upstream: ReturnType<typeof fakeUpstream>, body?: unknown, logs?: Record<string, unknown>[]) {
  const res = await handlePay(req(path, body), CFG, 'ip', deps(upstream.fetchImpl, logs));
  return { status: res.status, headers: res.headers, body: (await res.json()) as Record<string, unknown> };
}

describe('pay config', () => {
  it('is off when no pay variable is set', () => {
    const problems: string[] = [];
    expect(parsePayConfig({}, problems)).toBeNull();
    expect(problems).toEqual([]);
  });

  it('refuses a partial configuration instead of quietly turning off', () => {
    const problems: string[] = [];
    parsePayConfig({ ECODEMARQ_BILLING_URL: UPSTREAM }, problems);
    expect(problems.join()).toMatch(/missing: ECODEMARQ_BROKER_SECRET, PAY_PUBLIC_ORIGIN, PAY_STRIPE_MODE/);
    expect(() => loadConfig({ ECODEMARQ_BILLING_URL: UPSTREAM })).toThrow(ConfigError);
  });

  it('validates each value without echoing the secret', () => {
    const problems: string[] = [];
    parsePayConfig(
      {
        ECODEMARQ_BILLING_URL: 'http://billing.example.com',
        ECODEMARQ_BROKER_SECRET: 'short',
        PAY_PUBLIC_ORIGIN: 'https://madebymarq.com/pay',
        PAY_STRIPE_MODE: 'prod',
      },
      problems,
    );
    expect(problems).toHaveLength(4);
    expect(problems.join()).not.toContain('short');
  });

  it('PAY_UPSTREAM picks the ops app with its own variables; EcoDeMarq stays the default', () => {
    const problems: string[] = [];
    expect(parsePayConfig({ PAY_UPSTREAM: 'ops', OPS_BILLING_URL: OPS_UPSTREAM, OPS_BROKER_SECRET: SECRET, PAY_PUBLIC_ORIGIN: ORIGIN, PAY_STRIPE_MODE: 'test' }, problems)).toEqual(OPS_CFG);
    expect(problems).toEqual([]);
    // EcoDeMarq variables don't satisfy the ops upstream.
    parsePayConfig({ PAY_UPSTREAM: 'ops', ...PAY_ENV }, problems);
    expect(problems.join()).toMatch(/missing: OPS_BILLING_URL, OPS_BROKER_SECRET/);
    const p2: string[] = [];
    parsePayConfig({ PAY_UPSTREAM: 'ops' }, p2);
    expect(p2.join()).toMatch(/PAY_UPSTREAM=ops needs/);
    const p3: string[] = [];
    parsePayConfig({ PAY_UPSTREAM: 'stripe', ...PAY_ENV }, p3);
    expect(p3.join()).toMatch(/PAY_UPSTREAM must be ecodemarq or ops/);
    const p4: string[] = [];
    expect(parsePayConfig({ PAY_UPSTREAM: 'ecodemarq', ...PAY_ENV }, p4)).toEqual(CFG);
  });

  it('loads alongside a disabled backend', () => {
    const cfg = loadConfig({ BACKEND_MODE: 'disabled', ...PAY_ENV });
    expect(cfg.backendMode).toBe('disabled');
    expect(cfg.pay).toEqual(CFG);
  });
});

describe('pay broker', () => {
  it('forwards only the token, server to server, with the broker credentials', async () => {
    const up = fakeUpstream(() => json({ state: 'payable', summary: SUMMARY }));
    const res = await call('/api/pay/summary', up, { token: TOKEN, amount: 1, dueTodayCents: 1, mode: 'live' });
    expect(res.body).toEqual({ state: 'payable', summary: SUMMARY });
    expect(up.calls).toHaveLength(1);
    const { url, init } = up.calls[0];
    expect(url).toBe(`${UPSTREAM}/api/billing/embed/summary`);
    expect(url).not.toContain(TOKEN);
    expect(JSON.parse(String(init.body))).toEqual({ token: TOKEN });
    const h = init.headers as Record<string, string>;
    expect(h.authorization).toBe(`Bearer ${SECRET}`);
    expect(h['x-embed-origin']).toBe(ORIGIN);
    expect(init.redirect).toBe('error');
  });

  it('ops upstream: same contract, at the ops app\'s /api/pay/* routes', async () => {
    for (const action of ['summary', 'session'] as const) {
      const up = fakeUpstream(() => json(action === 'summary' ? { state: 'payable', summary: SUMMARY } : SESSION));
      const res = await handlePay(req(`/api/pay/${action}`, { token: TOKEN, amountCents: 1 }), OPS_CFG, 'ip', deps(up.fetchImpl));
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.state).toBe('payable');
      expect(up.calls[0].url).toBe(`${OPS_UPSTREAM}/api/pay/${action}`);
      expect(JSON.parse(String(up.calls[0].init.body))).toEqual({ token: TOKEN });
      const h = up.calls[0].init.headers as Record<string, string>;
      expect(h.authorization).toBe(`Bearer ${SECRET}`);
      expect(h['x-embed-origin']).toBe(ORIGIN);
    }
    // The ops app refusing the broker (bare 404) shows "unavailable".
    const refused = fakeUpstream(() => json({ error: 'Not found.' }, 404));
    const res = await handlePay(req('/api/pay/summary'), OPS_CFG, 'ip', deps(refused.fetchImpl));
    expect(await res.json()).toEqual({ state: 'unavailable' });
  });

  it('marks every answer private and uncacheable', async () => {
    const up = fakeUpstream(() => json({ state: 'not_signed' }));
    const res = await call('/api/pay/summary', up);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it.each(['not_signed', 'expired', 'closed', 'not_found', 'unavailable'])(
    'passes %s through without a summary',
    async (state) => {
      const up = fakeUpstream(() => json({ state, summary: SUMMARY }));
      expect((await call('/api/pay/summary', up)).body).toEqual({ state });
    },
  );

  it.each(['processing', 'paid'])('keeps the summary for %s', async (state) => {
    const up = fakeUpstream(() => json({ state, summary: SUMMARY }));
    expect((await call('/api/pay/summary', up)).body).toEqual({ state, summary: SUMMARY });
  });

  it('strips fields the page does not need', async () => {
    const up = fakeUpstream(() =>
      json({ state: 'payable', agreementId: 'x', email: 'a@b.co', summary: { ...SUMMARY, customerEmail: 'a@b.co', stripeCustomer: 'cus_1' } }),
    );
    const { body } = await call('/api/pay/summary', up);
    expect(JSON.stringify(body)).not.toMatch(/a@b\.co|cus_1|agreementId/);
  });

  it('answers not_found for a malformed token without asking upstream', async () => {
    const up = fakeUpstream(() => json({ state: 'payable', summary: SUMMARY }));
    for (const token of ['short', `${TOKEN}x`, 'A'.repeat(42) + '=', 42, null]) {
      expect((await call('/api/pay/summary', up, { token })).body).toEqual({ state: 'not_found' });
    }
    expect(up.calls).toHaveLength(0);
  });

  it('rejects a summary from the other Stripe mode', async () => {
    const logs: Record<string, unknown>[] = [];
    const up = fakeUpstream(() => json({ state: 'payable', summary: { ...SUMMARY, livemode: true } }));
    expect((await call('/api/pay/summary', up, undefined, logs)).body).toEqual({ state: 'unavailable' });
    expect(logs).toContainEqual({ msg: 'pay mode mismatch', expected: 'test' });
  });

  it('rejects malformed amounts and schedules', async () => {
    for (const bad of [
      { ...SUMMARY, dueTodayCents: -1 },
      { ...SUMMARY, dueTodayCents: 10.5 },
      { ...SUMMARY, currency: 'eur' },
      { ...SUMMARY, schedule: [{ label: 'x', amountCents: '5', due: null }] },
      { ...SUMMARY, schedule: [{ label: 'x', amountCents: 5, due: 'tomorrow' }] },
      { ...SUMMARY, kind: 'invoice' },
    ]) {
      const up = fakeUpstream(() => json({ state: 'payable', summary: bad }));
      expect((await call('/api/pay/summary', up)).body).toEqual({ state: 'unavailable' });
    }
  });

  it('returns a session for the configured mode', async () => {
    const up = fakeUpstream(() => json(SESSION));
    expect((await call('/api/pay/session', up)).body).toEqual(SESSION);
    expect(up.calls[0].url).toBe(`${UPSTREAM}/api/billing/embed/session`);
  });

  it.each([
    ['live publishable key', { publishableKey: 'pk_live_51abc' }],
    ['live client secret', { clientSecret: 'cs_live_a1_secret_b2' }],
    ['livemode flag', { livemode: true }],
    ['secret key instead of publishable', { publishableKey: 'sk_test_51abc' }],
  ])('rejects a session with a mismatched %s', async (_name, patch) => {
    const up = fakeUpstream(() => json({ ...SESSION, ...patch }));
    expect((await call('/api/pay/session', up)).body).toEqual({ state: 'unavailable' });
  });

  it('passes a non-payable session state through without secrets', async () => {
    const up = fakeUpstream(() => json({ state: 'paid', clientSecret: SESSION.clientSecret }));
    expect((await call('/api/pay/session', up)).body).toEqual({ state: 'paid' });
  });

  it('turns provider and network failures into unavailable', async () => {
    for (const respond of [
      () => json({ error: 'nope' }, 404),
      () => json({ error: 'boom' }, 502),
      () => new Response('<html>', { status: 200 }),
      () => json({ state: 'weird' }),
      () => {
        throw new TypeError('fetch failed');
      },
    ]) {
      const up = fakeUpstream(respond);
      expect((await call('/api/pay/summary', up)).body).toEqual({ state: 'unavailable' });
    }
  });

  it('never logs the token or the client secret', async () => {
    const logs: Record<string, unknown>[] = [];
    for (const respond of [() => json({}, 500), () => json({ ...SESSION, livemode: true })]) {
      await call('/api/pay/session', fakeUpstream(respond), undefined, logs);
    }
    expect(logs.length).toBeGreaterThan(0);
    expect(JSON.stringify(logs)).not.toContain(TOKEN);
    expect(JSON.stringify(logs)).not.toContain('cs_test');
  });

  it('refuses cross-site requests, wrong methods and unknown paths', async () => {
    const up = fakeUpstream(() => json(SESSION));
    const d = deps(up.fetchImpl);
    expect((await handlePay(req('/api/pay/session', undefined, { 'sec-fetch-site': 'cross-site' }), CFG, 'ip', d)).status).toBe(403);
    expect((await handlePay(new Request('http://localhost/api/pay/session'), CFG, 'ip', d)).status).toBe(405);
    expect((await handlePay(req('/api/pay/other'), CFG, 'ip', d)).status).toBe(404);
    expect((await handlePay(req('/api/pay/session', '{not json'), CFG, 'ip', d)).status).toBe(400);
    expect(up.calls).toHaveLength(0);
  });

  it('answers 503 unavailable when payments are not configured', async () => {
    const up = fakeUpstream(() => json(SESSION));
    const res = await handlePay(req('/api/pay/summary'), null, 'ip', deps(up.fetchImpl));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ state: 'unavailable' });
  });

  it('rate limits per visitor', async () => {
    const up = fakeUpstream(() => json({ state: 'not_signed' }));
    const d: PayDeps = { ...deps(up.fetchImpl), limiter: new RateLimiter(3, 60_000) };
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await handlePay(req('/api/pay/summary'), CFG, 'one', d)).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
    expect((await handlePay(req('/api/pay/summary'), CFG, 'two', d)).status).toBe(200);
  });
});

describe('outbound guard with payments', () => {
  afterEach(() => undefined);

  it('lets only the EcoDeMarq origin through when the backend is disabled', async () => {
    const original = globalThis.fetch;
    const seen: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      seen.push(String(input));
      return json({ ok: true });
    }) as typeof fetch;
    const restore = blockOutboundFetch(undefined, [UPSTREAM]);
    try {
      await expect(fetch(`${UPSTREAM}/api/billing/embed/summary`, { method: 'POST' })).resolves.toBeInstanceOf(Response);
      await expect(fetch('https://production.supabase.co/rest/v1/leads')).rejects.toBeInstanceOf(OutboundBlockedError);
      await expect(fetch('https://billing.ecodemarq.test.evil.com/')).rejects.toBeInstanceOf(OutboundBlockedError);
      expect(seen).toEqual([`${UPSTREAM}/api/billing/embed/summary`]);
    } finally {
      restore();
      globalThis.fetch = original;
    }
  });
});

describe('pay routes on the Node server', () => {
  let dir: string;
  let server: Server;
  let base: string;
  const logs: Record<string, unknown>[] = [];
  const logger: Logger = { info: (m) => logs.push(m), error: (m) => logs.push(m) };
  const up = fakeUpstream((action) => (action === 'session' ? json(SESSION) : json({ state: 'payable', summary: SUMMARY })));

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mbm-pay-'));
    await writeFile(join(dir, 'index.html'), '<!doctype html><title>x</title>');
    const cfg = loadConfig({ BACKEND_MODE: 'disabled', STATIC_DIR: dir, ...PAY_ENV });
    server = await createApp(cfg, { logger, payFetch: up.fetchImpl, version: 'test' });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await rm(dir, { recursive: true, force: true });
  });

  it('brokers summary and session even with the audit backend disabled', async () => {
    const post = (p: string) =>
      fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
    expect(await (await post('/api/pay/summary')).json()).toEqual({ state: 'payable', summary: SUMMARY });
    expect(await (await post('/api/pay/session')).json()).toEqual(SESSION);
    // Audit routes are still the disabled handler's 503s.
    expect((await fetch(`${base}/api/booking/slots`)).status).toBe(503);
  });

  it('logs the path only, never the token', async () => {
    expect(JSON.stringify(logs)).not.toContain(TOKEN);
    expect(logs.some((l) => l.path === '/api/pay/summary')).toBe(true);
  });

  it('reports payment mode on /readyz without secrets', async () => {
    const text = await (await fetch(`${base}/readyz`)).text();
    expect(JSON.parse(text).features.payments).toBe('test');
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(UPSTREAM);
  });
});
