import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp, silentLogger } from '../server/app';
import { loadConfig } from '../server/config';
import { DISABLED_MESSAGE, SIGNUP_DISABLED } from '../server/disabled';
import { blockOutboundFetch, OutboundBlockedError } from '../server/outbound';
import { QUESTIONS } from '../worker/lib/questions';
import { installFakeBackends, SAMPLE_ANSWERS, SAMPLE_CONTACT, type FakeBackends } from './helpers';

// The fresh-start staging configuration: no Supabase, Anthropic or Resend
// credentials. The site must deploy, pass its health checks, render the
// audit, and refuse every backend action cleanly — without making a single
// outbound request.

const INDEX_HTML = '<!doctype html><title>Made by Marq</title><div id="root"></div>';

let dir: string;
let server: Server;
let base: string;
let fake: FakeBackends;

async function start(env: Record<string, string>) {
  const cfg = loadConfig({ STATIC_DIR: dir, ...env });
  server = await createApp(cfg, { logger: silentLogger, version: 'test' });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mbm-disabled-'));
  await writeFile(join(dir, 'index.html'), INDEX_HTML);
});
afterAll(() => rm(dir, { recursive: true, force: true }));

beforeEach(async () => {
  // The fake records any request that escapes to Supabase, Anthropic or
  // Resend, so `fake.calls` must stay empty throughout.
  fake = installFakeBackends();
  await start({});
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  fake.restore();
});

const post = (path: string, body: unknown) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('backend disabled (no credentials)', () => {
  it('passes liveness and readiness without probing Supabase', async () => {
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
    const ready = await fetch(`${base}/readyz`);
    expect(ready.status).toBe(200);
    expect(await ready.json()).toMatchObject({
      status: 'ok',
      backend: 'disabled',
      checks: { static: 'ok', supabase: 'disabled' },
      features: { ai_diagnosis: false, email: false, payments: 'off' },
    });
    expect(fake.calls).toHaveLength(0);
  });

  it('serves the site and the full question set', async () => {
    expect(await (await fetch(`${base}/`)).text()).toBe(INDEX_HTML);
    const res = await fetch(`${base}/api/audit/questions`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { questions: unknown[] }).questions).toHaveLength(QUESTIONS.length);
  });

  it('answers every backend route with a clear 503 and makes no outbound call', async () => {
    const id = '00000000-0000-4000-8000-000000000000';
    const responses = [
      await post('/api/audit/autosave', { answers: SAMPLE_ANSWERS }),
      await fetch(`${base}/api/audit/resume?session=${id}`),
      await post('/api/audit/submit', { answers: SAMPLE_ANSWERS, contact: SAMPLE_CONTACT }),
      await fetch(`${base}/api/audit/${id}`),
      await fetch(`${base}/api/booking/slots`),
      await post('/api/booking/confirm', { auditId: id, at: new Date().toISOString() }),
    ];
    for (const res of responses) {
      expect(res.status, res.url).toBe(503);
      expect(res.headers.get('content-type')).toBe('application/json');
      expect(res.headers.get('retry-after')).toBe('3600');
      expect(await res.json()).toEqual({ error: DISABLED_MESSAGE, code: 'backend_disabled' });
    }
    expect(fake.calls).toHaveLength(0);
  });

  it('refuses the launch questionnaire and newsletter with their own 503, so the pages fall back to email (#78)', async () => {
    for (const path of ['/api/launch', '/api/newsletter'] as const) {
      const res = await post(path, { email: 'visitor@example.com' });
      expect(res.status, path).toBe(503);
      expect(res.headers.get('retry-after')).toBe('3600');
      expect(await res.json()).toEqual({ error: SIGNUP_DISABLED[path], code: 'backend_disabled' });
    }
    expect((await fetch(`${base}/api/launch`)).status).toBe(404);
    expect(fake.calls).toHaveLength(0);
  });

  it('keeps unknown API routes and wrong methods as 404', async () => {
    expect((await fetch(`${base}/api/nope`)).status).toBe(404);
    expect((await fetch(`${base}/api/audit/submit`, { method: 'PUT' })).status).toBe(404);
  });

  it('never uses credentials that are present when BACKEND_MODE=disabled', async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await start({
      BACKEND_MODE: 'disabled',
      SUPABASE_URL: 'https://production.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'prod-key',
      ANTHROPIC_API_KEY: 'sk-ant-prod',
      RESEND_API_KEY: 're_prod',
      RESEND_FROM_EMAIL: 'a@b.co',
    });
    await post('/api/audit/submit', { answers: SAMPLE_ANSWERS, contact: SAMPLE_CONTACT });
    await fetch(`${base}/api/booking/slots`);
    const ready = (await (await fetch(`${base}/readyz`)).json()) as { features: object };
    expect(ready.features).toEqual({ ai_diagnosis: false, email: false, payments: 'off', intake: 'off' });
    expect(fake.calls).toHaveLength(0);
  });
});

describe('outbound kill switch', () => {
  it('rejects every outbound request and reports only the host', async () => {
    const onBlocked = vi.fn();
    const restore = blockOutboundFetch(onBlocked);
    try {
      await expect(fetch('https://x.supabase.co/rest/v1/leads?token=secret')).rejects.toBeInstanceOf(OutboundBlockedError);
      await expect(fetch(new Request('https://api.anthropic.com/v1/messages'))).rejects.toBeInstanceOf(OutboundBlockedError);
      await expect(fetch('https://api.resend.com/emails', { method: 'POST' })).rejects.toBeInstanceOf(OutboundBlockedError);
    } finally {
      restore();
    }
    expect(onBlocked.mock.calls.map((c) => c[0])).toEqual(['x.supabase.co', 'api.anthropic.com', 'api.resend.com']);
    expect(fake.calls).toHaveLength(0);
  });
});
