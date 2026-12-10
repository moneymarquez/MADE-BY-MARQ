import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, brotliDecompressSync } from 'node:zlib';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp, silentLogger, type AppOptions } from '../server/app';
import { loadConfig, type ServerConfig } from '../server/config';
import { installFakeBackends, SAMPLE_ANSWERS, SAMPLE_CONTACT, SERVICE_KEY, SUPABASE_URL, type FakeBackends } from './helpers';

// Boots the real Node server on an ephemeral port against a throwaway
// dist/ directory, and checks it end to end over HTTP: health checks,
// static serving, SPA fallback, the API, and failure handling.

const INDEX_HTML = '<!doctype html><html><head><title>Made by Marq</title></head><body><div id="root"></div></body></html>';
const BIG_JS = `console.log(${JSON.stringify('x'.repeat(5000))});`;

let dir: string;
let server: Server;
let base: string;
let cfg: ServerConfig;
let fake: FakeBackends;

async function start(overrides: Record<string, string> = {}, apiHandler?: AppOptions['apiHandler']) {
  cfg = loadConfig({
    SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
    STATIC_DIR: dir,
    MAX_BODY_BYTES: '4096',
    ...overrides,
  });
  server = await createApp(cfg, { logger: silentLogger, apiHandler, version: 'test-sha' });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function stop() {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
}

/** Raw HTTP, for paths fetch() would normalise (../) or encodings it would
 *  transparently decode. */
function raw(path: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  const url = new URL(base);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: url.hostname, port: url.port, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mbm-dist-'));
  await writeFile(join(dir, 'index.html'), INDEX_HTML);
  await mkdir(join(dir, 'assets'));
  await writeFile(join(dir, 'assets', 'index-abc123.js'), BIG_JS);
  await writeFile(join(dir, 'marq-mark.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await writeFile(join(tmpdir(), 'mbm-secret.txt'), 'outside the web root');
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  fake = installFakeBackends();
  await start();
});
afterEach(async () => {
  await stop();
  fake.restore();
});

describe('health checks', () => {
  it('/healthz is a dependency-free liveness check', async () => {
    fake.supabaseDown = true;
    const res = await fetch(`${base}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ok', version: 'test-sha' });
  });

  it('/readyz probes Supabase read-only and reports optional features', async () => {
    const res = await fetch(`${base}/readyz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      status: 'ok',
      checks: { static: 'ok', supabase: 'ok' },
      features: { ai_diagnosis: false, email: false },
    });
    const probes = fake.calls.filter((c) => c.url.startsWith(SUPABASE_URL));
    expect(probes).toHaveLength(1);
    expect(probes[0].method).toBe('GET');
  });

  it('/readyz is 503 when Supabase is unreachable', async () => {
    fake.supabaseDown = true;
    const res = await fetch(`${base}/readyz`);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ status: 'unavailable', checks: { supabase: 'unreachable' } });
  });

  it('/readyz never leaks credentials', async () => {
    await stop();
    await start({ ANTHROPIC_API_KEY: 'sk-ant-secret', RESEND_API_KEY: 're_secret', RESEND_FROM_EMAIL: 'a@b.co' });
    const text = await (await fetch(`${base}/readyz`)).text();
    expect(text).not.toContain('secret');
    expect(text).not.toContain(SERVICE_KEY);
    expect(JSON.parse(text).features).toEqual({ ai_diagnosis: true, email: true, payments: 'off', intake: 'off' });
  });
});

describe('static frontend', () => {
  it('serves index.html at / with no-cache and security headers', async () => {
    const res = await fetch(`${base}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(await res.text()).toBe(INDEX_HTML);
  });

  it('serves hashed assets as immutable with the right MIME type', async () => {
    const res = await fetch(`${base}/assets/index-abc123.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await res.text()).toBe(BIG_JS);
  });

  it('serves public/ files from the root', async () => {
    const res = await fetch(`${base}/marq-mark.png`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
  });

  it('compresses text assets with brotli or gzip', async () => {
    const br = await raw('/assets/index-abc123.js', { 'accept-encoding': 'gzip, br' });
    expect(br.headers['content-encoding']).toBe('br');
    expect(br.headers.vary).toBe('Accept-Encoding');
    expect(brotliDecompressSync(br.body).toString()).toBe(BIG_JS);
    expect(br.body.length).toBeLessThan(BIG_JS.length);

    const gz = await raw('/assets/index-abc123.js', { 'accept-encoding': 'gzip' });
    expect(gz.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(gz.body).toString()).toBe(BIG_JS);

    const plain = await raw('/assets/index-abc123.js');
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.body.toString()).toBe(BIG_JS);
  });

  it('answers a matching If-None-Match with 304', async () => {
    const first = await fetch(`${base}/assets/index-abc123.js`);
    const etag = first.headers.get('etag')!;
    const second = await raw('/assets/index-abc123.js', { 'if-none-match': etag });
    expect(second.status).toBe(304);
    expect(second.body.length).toBe(0);
  });

  it('supports HEAD without a body', async () => {
    const res = await fetch(`${base}/`, { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
  });

  it('falls back to index.html for SPA routes', async () => {
    for (const path of ['/contact', '/how-it-works', '/audit/step/3', '/results?x=1']) {
      const res = await fetch(`${base}${path}`, { headers: { accept: 'text/html' } });
      expect(res.status, path).toBe(200);
      expect(await res.text(), path).toBe(INDEX_HTML);
    }
  });

  it('404s a missing asset instead of returning HTML', async () => {
    const res = await fetch(`${base}/assets/index-old999.js`, { headers: { accept: '*/*' } });
    expect(res.status).toBe(404);
    const res2 = await fetch(`${base}/missing.css`, { headers: { accept: 'text/css' } });
    expect(res2.status).toBe(404);
  });

  it('never serves files outside the web root', async () => {
    for (const path of ['/../mbm-secret.txt', '/..%2fmbm-secret.txt', '/%2e%2e/mbm-secret.txt', '/assets/..%2f..%2fmbm-secret.txt', '/%00', '/%E0%A4%A']) {
      const res = await raw(path, { accept: '*/*' });
      expect(res.body.toString(), path).not.toContain('outside the web root');
    }
  });

  it('rejects non-GET methods on pages', async () => {
    const res = await fetch(`${base}/`, { method: 'POST', body: 'x' });
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('GET, HEAD');
  });
});

describe('API over HTTP', () => {
  it('serves the API from the same origin', async () => {
    const res = await fetch(`${base}/api/audit/questions`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('runs a full audit submit and booking through the server', async () => {
    const submit = await fetch(`${base}/api/audit/submit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: SAMPLE_ANSWERS, contact: SAMPLE_CONTACT }),
    });
    expect(submit.status).toBe(200);
    const { audit_id } = (await submit.json()) as { audit_id: string };

    const slots = (await (await fetch(`${base}/api/booking/slots`)).json()) as { days: { slots: { at: string }[] }[] };
    const at = slots.days.flatMap((d) => d.slots)[0].at;

    const confirm = await fetch(`${base}/api/booking/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ auditId: audit_id, at }),
    });
    expect(confirm.status).toBe(200);
    expect(fake.tables.bookings).toHaveLength(1);
  });

  it('returns a JSON 404 for unknown API routes rather than the SPA shell', async () => {
    const res = await fetch(`${base}/api/does-not-exist`, { headers: { accept: 'text/html' } });
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toBe('application/json');
  });

  it('rejects an oversized request body with 413', async () => {
    const res = await fetch(`${base}/api/audit/autosave`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answers: { bizName: 'x'.repeat(10_000) } }),
    });
    expect(res.status).toBe(413);
    expect(fake.tables.audit_sessions).toHaveLength(0);
  });

  it('turns a thrown handler error into a JSON 500 and keeps serving', async () => {
    await stop();
    await start({}, async () => {
      throw new Error('boom');
    });
    const res = await fetch(`${base}/api/audit/questions`);
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).not.toContain('boom');
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
  });
});
