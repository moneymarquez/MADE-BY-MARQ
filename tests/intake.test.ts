import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp, type Logger } from '../server/app';
import { ConfigError, loadConfig } from '../server/config';
import { handleIntake, hashIp, parseIntakeConfig, parseSubmission, type IntakeConfig, type IntakeDeps } from '../worker/lib/intake';
import { RateLimiter } from '../worker/lib/pay';
import { QUIZ, WHATSAPP_CONSENT_VERSION, parseAnswers, scoreQuiz, toE164 } from '../worker/lib/quiz';

// Quiz intake broker (issue #19, DEV-051). Ops is faked: these tests make
// no outbound request.

const SECRET = 'intake-secret-'.padEnd(40, 'x');
const OPS = 'https://ops.madebymarq.test';
const ORIGIN = 'https://staging.madebymarq.test';
const ENV = { INTAKE_OPS_URL: OPS, INTAKE_BROKER_SECRET: SECRET, INTAKE_PUBLIC_ORIGIN: ORIGIN };
const CFG: IntakeConfig = { opsUrl: OPS, brokerSecret: SECRET, publicOrigin: ORIGIN };

const ANSWERS = { challenge: 'not_buying', source: 'google', response: 'day_plus', urgency: 'this_month' };
const body = (over: Record<string, unknown> = {}) => ({
  submissionId: '0b5c8a3e-6c55-4a43-9a51-6f1a2d3e4b5c',
  answers: ANSWERS,
  startedAt: '2026-12-10T10:00:00.000Z',
  contact: { name: 'Pat Lee', email: 'Pat@Example.test', businessName: 'Lee Plumbing', phone: '(801) 555-0199' },
  whatsapp: { consent: true, textVersion: WHATSAPP_CONSENT_VERSION },
  utm: { source: 'newsletter', bogus: 'x' },
  website: '',
  ...over,
});

function fakeOps(respond: () => Response = () => Response.json({ ok: true, next_step: 'book' })) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return respond();
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const deps = (f: typeof fetch, logs: Record<string, unknown>[] = []): IntakeDeps => ({ fetch: f, limiter: new RateLimiter(5, 60_000), log: (m) => logs.push(m) });
const req = (b: unknown, headers: Record<string, string> = {}) =>
  new Request('http://localhost/api/intake', { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'user-agent': 'TestAgent/1', ...headers }, body: JSON.stringify(b) });

describe('quiz definition', () => {
  it('has the four Candidate A questions', () => {
    expect(QUIZ.map((q) => q.id)).toEqual(['challenge', 'source', 'response', 'urgency']);
    expect(QUIZ.map((q) => q.options.length)).toEqual([4, 5, 4, 3]);
  });

  it('names the bottleneck from the answers only, with no statistics', () => {
    const r = scoreQuiz(parseAnswers(ANSWERS)!);
    expect(r.segment).toBe('conversion_gap');
    expect(r.nextStep).toBe('book');
    expect(r.reasons).toEqual(["You said people inquire but don't buy.", 'You said replies usually take a day or more. Slow replies lose interested buyers.']);
    for (const c of ['customers', 'not_buying', 'doing_everything', 'undersells']) {
      for (const u of ['this_month', 'one_to_three', 'exploring']) {
        const res = scoreQuiz({ challenge: c, source: 'not_sure', response: 'untracked', urgency: u });
        const text = [res.headline, ...res.reasons].join(' ');
        expect(text).not.toMatch(/\d|%|businesses like yours|guarantee/i);
      }
    }
    expect(scoreQuiz({ ...ANSWERS, urgency: 'one_to_three' }).nextStep).toBe('book_or_whatsapp');
    expect(scoreQuiz({ ...ANSWERS, urgency: 'exploring' }).nextStep).toBe('email');
  });

  it('refuses unknown or missing answers', () => {
    expect(parseAnswers({ ...ANSWERS, urgency: 'yesterday' })).toBeNull();
    expect(parseAnswers({ challenge: 'customers' })).toBeNull();
    expect(parseAnswers({ ...ANSWERS, extra: 'x' })).toBeNull();
  });

  it('normalizes phones to E.164 without guessing', () => {
    expect(toE164('(801) 555-0199')).toBe('+18015550199');
    expect(toE164('1 801 555 0199')).toBe('+18015550199');
    expect(toE164('+44 20 7946 0958')).toBe('+442079460958');
    expect(toE164('555-0199')).toBeNull();
    expect(toE164('call me')).toBeNull();
  });
});

describe('intake config', () => {
  it('is all three variables or none', () => {
    const p: string[] = [];
    expect(parseIntakeConfig({}, p)).toBeNull();
    expect(p).toEqual([]);
    expect(parseIntakeConfig(ENV, p)).toEqual(CFG);
    const partial: string[] = [];
    expect(parseIntakeConfig({ INTAKE_OPS_URL: OPS }, partial)).toBeNull();
    expect(partial[0]).toMatch(/missing: INTAKE_BROKER_SECRET, INTAKE_PUBLIC_ORIGIN/);
    const short: string[] = [];
    parseIntakeConfig({ ...ENV, INTAKE_BROKER_SECRET: 'short' }, short);
    expect(short).toEqual(['INTAKE_BROKER_SECRET must be at least 32 characters']);
  });

  it('fails server start on a partial setup', () => {
    expect(() => loadConfig({ BACKEND_MODE: 'disabled', INTAKE_OPS_URL: OPS })).toThrow(ConfigError);
  });
});

describe('intake submission parsing', () => {
  it('requires a phone and a known consent version to record WhatsApp consent', () => {
    expect(parseSubmission(body({ contact: { name: 'Pat', email: 'p@x.test', businessName: 'B', phone: '' } }))).toEqual({ ok: false, field: 'phone' });
    expect(parseSubmission(body({ whatsapp: { consent: true, textVersion: 'made-up' } }))).toEqual({ ok: false, field: 'whatsapp' });
    const noConsent = parseSubmission(body({ whatsapp: { consent: false } }));
    expect(noConsent.ok === true && noConsent.value.whatsapp).toEqual({ consent: false, textVersion: null });
  });

  it('cleans the submission', () => {
    const r = parseSubmission(body());
    if (r.ok !== true) throw new Error('expected ok');
    expect(r.value.contact).toEqual({ name: 'Pat Lee', email: 'pat@example.test', businessName: 'Lee Plumbing', phone: '+18015550199' });
    expect(r.value.utm).toEqual({ source: 'newsletter' });
  });

  it('treats a filled honeypot as spam', () => {
    expect(parseSubmission(body({ website: 'http://spam.example' }))).toEqual({ ok: 'spam' });
  });
});

describe('intake broker', () => {
  it('forwards to ops with the broker headers and a keyed IP hash, never the raw IP', async () => {
    const ops = fakeOps();
    const res = await handleIntake(req(body()), CFG, '203.0.113.7', deps(ops.fetchImpl));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(ops.calls).toHaveLength(1);
    const call = ops.calls[0];
    expect(call.url).toBe(`${OPS}/api/intake/quiz`);
    const h = call.init.headers as Record<string, string>;
    expect(h.authorization).toBe(`Bearer ${SECRET}`);
    expect(h['x-embed-origin']).toBe(ORIGIN);
    expect(call.init.redirect).toBe('error');
    const sent = JSON.parse(String(call.init.body));
    expect(sent.evidence).toEqual({ ipHash: await hashIp('203.0.113.7', SECRET), userAgent: 'TestAgent/1', page: '/#/quiz' });
    expect(String(call.init.body)).not.toContain('203.0.113.7');
    expect(sent.website).toBeUndefined();
  });

  it('refuses cross-site posts, non-JSON and other methods', async () => {
    const ops = fakeOps();
    expect((await handleIntake(req(body(), { 'sec-fetch-site': 'cross-site' }), CFG, 'ip', deps(ops.fetchImpl))).status).toBe(403);
    expect((await handleIntake(req(body(), { 'content-type': 'text/plain' }), CFG, 'ip', deps(ops.fetchImpl))).status).toBe(415);
    expect((await handleIntake(new Request('http://localhost/api/intake'), CFG, 'ip', deps(ops.fetchImpl))).status).toBe(405);
    expect(ops.calls).toHaveLength(0);
  });

  it('answers 503 when not configured, and 400 with the field for bad input', async () => {
    const ops = fakeOps();
    expect((await handleIntake(req(body()), null, 'ip', deps(ops.fetchImpl))).status).toBe(503);
    const bad = await handleIntake(req(body({ contact: { name: 'Pat', email: 'nope', businessName: 'B' } })), CFG, 'ip', deps(ops.fetchImpl));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ field: 'email' });
    expect(ops.calls).toHaveLength(0);
  });

  it('drops honeypot submissions without calling ops', async () => {
    const ops = fakeOps();
    const res = await handleIntake(req(body({ website: 'x' })), CFG, 'ip', deps(ops.fetchImpl));
    expect(await res.json()).toEqual({ ok: true });
    expect(ops.calls).toHaveLength(0);
  });

  it('reports an ops refusal as unavailable and logs no personal data', async () => {
    const logs: Record<string, unknown>[] = [];
    const ops = fakeOps(() => Response.json({ error: 'Not found.' }, { status: 404 }));
    const res = await handleIntake(req(body()), CFG, '203.0.113.7', deps(ops.fetchImpl, logs));
    expect(res.status).toBe(503);
    expect(logs).toEqual([{ msg: 'intake upstream refused', status: 404 }]);
    const text = JSON.stringify(logs);
    for (const pii of ['pat@example.test', 'Pat Lee', '8015550199', '203.0.113.7']) expect(text).not.toContain(pii);
  });

  it('rate limits per visitor', async () => {
    const ops = fakeOps();
    const d = { ...deps(ops.fetchImpl), limiter: new RateLimiter(1, 60_000) };
    expect((await handleIntake(req(body()), CFG, 'a', d)).status).toBe(200);
    expect((await handleIntake(req(body()), CFG, 'a', d)).status).toBe(429);
    expect((await handleIntake(req(body()), CFG, 'b', d)).status).toBe(200);
  });
});

describe('intake on the Node server', () => {
  let dir: string;
  let server: Server;
  let base: string;
  const logs: Record<string, unknown>[] = [];
  const logger: Logger = { info: (m) => logs.push(m), error: (m) => logs.push(m) };
  const ops = fakeOps();

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'mbm-intake-'));
    await writeFile(join(dir, 'index.html'), '<!doctype html><title>x</title>');
    const cfg = loadConfig({ BACKEND_MODE: 'disabled', STATIC_DIR: dir, ...ENV });
    server = await createApp(cfg, { logger, intakeFetch: ops.fetchImpl, version: 'test' });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await rm(dir, { recursive: true, force: true });
  });

  it('brokers /api/intake with the rest of the backend disabled (D-17)', async () => {
    const res = await fetch(`${base}/api/intake`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body()) });
    expect(res.status).toBe(200);
    expect(ops.calls).toHaveLength(1);
    expect((await fetch(`${base}/api/booking/slots`)).status).toBe(503);
    expect(JSON.stringify(logs)).not.toContain('pat@example.test');
  });

  it('reports intake on /readyz without secrets', async () => {
    const text = await (await fetch(`${base}/readyz`)).text();
    expect(JSON.parse(text).features.intake).toBe('on');
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(OPS);
  });
});
