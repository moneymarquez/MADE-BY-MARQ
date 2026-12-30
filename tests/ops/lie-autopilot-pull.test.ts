import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';
import { autopullLimits, enqueueAutopilot, pullScopeFor } from '../../server/ops/lie-autopilot';
import { setPullFetch } from '../../server/ops/lie-pulls';

// Lead autopilot pulls fresh OpenStreetMap data when its loaded data runs
// out: bounded (one per search per N days, M per organization a day, the
// usual one-at-a-time and cooldown), failures reported and retried the next
// day, known businesses recognised as duplicates. No network: Overpass is
// a recorded fake, and site fetches hit the fixture page map.

type R = { status: number; body: any };
const ok = (r: R, what = '') => { if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const DAY = 86_400_000;

const N = 12;
const site = (n: number) => `https://provo-plumb${n}.example/`;
const overpass = () => JSON.stringify({
  osm3s: { timestamp_osm_base: '2026-12-28T00:00:00Z' },
  elements: Array.from({ length: N }, (_, i) => ({
    type: 'node', id: 9000 + i, lat: 40.23, lon: -111.66,
    tags: { name: `Provo Plumbing ${i}`, craft: 'plumber', phone: `+1801555${String(2000 + i)}`, website: site(i), 'addr:city': 'Provo', 'addr:street': 'Center St', 'addr:housenumber': String(10 + i) },
  })),
});
const page = (n: number) => `<html><head><title>Plumb ${n}</title></head><body><h1>Plumbing</h1><p>Call 801-555-${2000 + n} today.</p></body></html>`;

describe('fresh pull scope and limits', () => {
  it('uses the radius (capped), else one city, else the state, and only OSM-tagged industries', () => {
    const base = { id: 'c1', state: 'UT', cities: ['Provo'], radius: null, industries: ['plumbing', 'not_a_tag'] };
    expect(pullScopeFor(base)).toEqual({ state: 'UT', city: 'Provo', radius: null, industries: ['plumbing'], campaignId: 'c1', auto: true });
    expect(pullScopeFor({ ...base, cities: ['Provo', 'Orem'] })).toMatchObject({ city: null });
    expect(pullScopeFor({ ...base, radius: { lat: 40.2, lng: -111.6, miles: 80 } })).toMatchObject({ city: null, radius: { miles: 50 } });
    expect(pullScopeFor({ ...base, industries: ['not_a_tag'] })).toBeNull();
  });
  it('reads bounded limits from the environment', () => {
    expect(autopullLimits({})).toEqual({ minDays: 7, maxPerDay: 5 });
    expect(autopullLimits({ OPS_LIE_AUTOPULL_MIN_DAYS: '3', OPS_LIE_AUTOPULL_MAX_PER_DAY: '0' })).toEqual({ minDays: 3, maxPerDay: 0 });
    expect(autopullLimits({ OPS_LIE_AUTOPULL_MIN_DAYS: '0', OPS_LIE_AUTOPULL_MAX_PER_DAY: 'lots' })).toEqual({ minDays: 7, maxPerDay: 5 });
  });
});

describeDb('lead autopilot: fresh pulls', () => {
  let h: Harness;
  let owner: Session;
  let dir: string;
  let campaignId: string;
  let overpassUp = true;
  const calls: string[] = [];
  const drain = async () => {
    for (let i = 0; i < 80; i++) {
      const r = await h.work();
      if (!r.done && !r.retried) {
        // Pull retries wait for their backoff; let them run now.
        const due = await h.db.query(`update ops.outbox_jobs set run_after=now() where kind='lie.extract_pull' and status='pending' and run_after > now()`);
        if (!due.rowCount) break;
      }
    }
  };
  const view = async (id = campaignId) => ok(await owner.get('/api/lie/autopilot')).searches.find((s: any) => s.id === id);
  const pulls = async () => (await h.db.query(`select id, status, params, records, error, requested_by from ops.lie_extract_pulls where params->>'campaignId'=$1 order by created_at`, [campaignId])).rows;
  const opportunities = async () => Number((await h.db.query(`select count(*) from ops.lie_opportunities where campaign_id=$1`, [campaignId])).rows[0].count);
  const tick = async (daysAhead: number) => { await enqueueAutopilot(h.db, new Date(Date.now() + daysAhead * DAY)); await drain(); };
  const age = async (days: number) => h.db.query(`update ops.lie_extract_pulls set created_at=created_at - make_interval(days => $2) where params->>'campaignId'=$1`, [campaignId, days]);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'lie-autopull-'));
    process.env.LIE_EXTRACT_DIR = dir;
    process.env.OPS_OVERPASS_URLS = 'https://overpass-test.example/api/interpreter';
    process.env.OPS_LIE_PULL_COOLDOWN_MINUTES = '1';
    setPullFetch((async (input: string | URL, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${String(input)}`);
      if (!overpassUp) return new Response('server error', { status: 500 });
      return new Response(overpass(), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch);
    h = await harness({ OPS_FLAG_LIE_OSM_PULL: 'true' });
    for (let n = 0; n < N; n++) h.providers.state.lie.pages.set(site(n), { finalUrl: site(n), outcome: 'ok', status: 200, html: page(n), frameAllowed: true });
    owner = await h.user('owner@autopull.test', 'owner');
    campaignId = ok(await owner.post('/api/lie/searches', { name: 'Provo plumbers', mode: 'free_scrape', territoryMode: 'user_selected', state: 'UT', counties: [], cities: ['Provo'], industries: ['plumbing'], problemFilters: [] }), 'search').id;
  });
  afterAll(async () => {
    setPullFetch(undefined);
    await h?.close();
    rmSync(dir, { recursive: true, force: true });
    for (const k of ['LIE_EXTRACT_DIR', 'OPS_OVERPASS_URLS', 'OPS_LIE_PULL_COOLDOWN_MINUTES', 'OPS_LIE_AUTOPULL_MAX_PER_DAY']) delete process.env[k];
  });

  it('with no data for the state, pulls fresh data in the owner\'s name and refills as soon as it lands', async () => {
    ok(await owner.put(`/api/lie/searches/${campaignId}/autopilot`, { enabled: true, batch: 5, floor: 500 }));
    await drain();
    const ps = await pulls();
    expect(ps).toHaveLength(1);
    expect(ps[0]).toMatchObject({ status: 'completed', records: N, requested_by: owner.membershipId, params: { state: 'UT', city: 'Provo', industries: ['plumbing'], auto: true } });
    expect(calls.filter((c) => c.startsWith('POST https://overpass-test.example'))).toHaveLength(1);
    expect(readdirSync(dir).filter((f) => f.endsWith('.ndjson'))).toHaveLength(1);
    // The re-check after the pull started today's run from the new file.
    const v = await view();
    expect(v.last).toMatchObject({ action: 'started' });
    expect(await opportunities()).toBeGreaterThan(0);
    // Nobody was contacted and nothing was approved.
    expect(Number((await h.db.query(`select count(*) from ops.lie_opportunities where campaign_id=$1 and approval_status='approved'`, [campaignId])).rows[0].count)).toBe(0);
  });

  it('when the fresh data is used up, waits the minimum days, then pulls again and adds no duplicates', async () => {
    let last = '';
    for (let d = 1; d < 10 && last !== 'pull_waiting'; d++) { await tick(d); last = (await view()).last.action; }
    expect(last).toBe('pull_waiting');
    expect((await view()).last.detail).toMatch(/next automatic pull is on \d{4}-\d{2}-\d{2}/);
    expect(await pulls()).toHaveLength(1);
    const before = await opportunities();

    await age(8);
    await tick(12);
    const ps = await pulls();
    expect(ps).toHaveLength(2);
    expect(ps[1].status).toBe('completed');
    // Same businesses again: recognised as known, never new leads.
    for (let d = 13; d < 20; d++) await tick(d);
    expect(await opportunities()).toBe(before);
  });

  it('a failed pull is reported and tried again the next day, not before', async () => {
    overpassUp = false;
    await age(8);
    await tick(21);
    let ps = await pulls();
    expect(ps.at(-1)).toMatchObject({ status: 'failed' });
    expect(ps.at(-1).error).toMatch(/500|server error|failed/i);
    await tick(22);
    expect((await view()).last).toMatchObject({ action: 'pull_failed' });
    expect(await pulls()).toHaveLength(ps.length);

    overpassUp = true;
    await h.db.query(`update ops.lie_extract_pulls set created_at=created_at - interval '25 hours' where status='failed'`);
    await tick(23);
    ps = await pulls();
    expect(ps.at(-1)).toMatchObject({ status: 'completed' });
  });

  it('respects the per-day organization limit', async () => {
    process.env.OPS_LIE_AUTOPULL_MAX_PER_DAY = '0';
    await age(8);
    const n = (await pulls()).length;
    for (let d = 24; d < 30; d++) await tick(d);
    expect(await pulls()).toHaveLength(n);
    expect((await view()).last.detail).toMatch(/automatic pulls allowed today have been used/);
    delete process.env.OPS_LIE_AUTOPULL_MAX_PER_DAY;

  });
});
