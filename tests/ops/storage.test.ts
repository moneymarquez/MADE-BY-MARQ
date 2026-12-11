import { describe, expect, it } from 'vitest';
import { loadOpsConfig } from '../../server/ops/config';
import { buildProviders, supabaseStorage } from '../../server/ops/providers';

// The Supabase Storage adapter against a stubbed fetch (no network).

const cfg = loadOpsConfig({
  OPS_ENVIRONMENT: 'development', OPS_DATABASE_URL: 'postgres://x', OPS_AUTH_MODE: 'fixture', OPS_FIXTURE_AUTH_SECRET: 'x'.repeat(32),
  OPS_STORAGE_MODE: 'supabase', OPS_STORAGE_BUCKET: 'ops-private', OPS_STORAGE_SERVICE_ROLE_KEY: 'fixture-service-role', OPS_SUPABASE_URL: 'https://proj.supabase.example',
});

function stub(responses: Array<() => Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return responses.shift()!();
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe('supabase storage adapter', () => {
  it('is selected by OPS_STORAGE_MODE even with fixture providers', () => {
    const p = buildProviders(cfg, stub([]).f);
    expect(p.mode).toBe('fixture');
    expect(p.storage).not.toBe(undefined);
    expect(p.storage.put.toString()).toMatch(/storage rejected/);
  });
  it('uploads privately with the service role and treats an existing key as success', async () => {
    const { f, calls } = stub([() => new Response('{}', { status: 200 }), () => new Response('{}', { status: 409 })]);
    const s = supabaseStorage(cfg, f);
    const r = await s.put('org/a b/v1.txt', Buffer.from('hello'), 'text/plain');
    expect(r.size).toBe(5);
    await s.put('org/a b/v1.txt', Buffer.from('hello'), 'text/plain');
    expect(calls[0].url).toBe('https://proj.supabase.example/storage/v1/object/ops-private/org/a%20b/v1.txt');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer fixture-service-role');
    expect((calls[0].init.headers as Record<string, string>)['x-upsert']).toBe('false');
  });
  it('maps outages to retryable errors and missing objects to null', async () => {
    const { f } = stub([() => new Response('', { status: 503 }), () => new Response('', { status: 404 }), () => new Response('data', { status: 200, headers: { 'content-type': 'text/plain' } })]);
    const s = supabaseStorage(cfg, f);
    await expect(s.put('k', Buffer.from('x'), 'text/plain')).rejects.toMatchObject({ retryable: true });
    expect(await s.get('missing')).toBeNull();
    expect((await s.get('k'))!.body.toString()).toBe('data');
  });
  it('deletes an object by path (bulk delete endpoint), treating absent as gone', async () => {
    const { f, calls } = stub([() => new Response('[]', { status: 200 }), () => new Response('', { status: 404 }), () => new Response('', { status: 503 })]);
    const s = supabaseStorage(cfg, f);
    expect(await s.remove!('orgs/1/voice/a b')).toBe(true);
    expect(calls[0].url).toBe('https://proj.supabase.example/storage/v1/object/ops-private');
    expect(calls[0].init.method).toBe('DELETE');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ prefixes: ['orgs/1/voice/a b'] });
    expect(await s.remove!('gone')).toBe(true);
    await expect(s.remove!('k')).rejects.toMatchObject({ retryable: true });
  });
});
