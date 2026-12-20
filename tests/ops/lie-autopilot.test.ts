import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';
import { enqueueAutopilot, extractsForState } from '../../server/ops/lie-autopilot';

const TEN_MIN = 600_000;

// Lead autopilot: a saved search refills itself once a day. It starts the
// same bounded run a person starts, continues where the last run stopped,
// and never contacts anyone or approves a lead. No network: site fetches
// hit the fixture page map.

type R = { status: number; body: any };
const ok = (r: R, what = '') => { if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

const BARE = (n: number) => `<html><head><title>Biz ${n}</title></head><body><h1>Plumbing</h1><p>Call 801-555-${String(1000 + n).slice(-4)} today.</p></body></html>`;
const rec = (n: number, extra: Record<string, unknown> = {}) => ({
  source: 'overture', release: '2026-11-18.0', source_id: `src-${n}`, region: 'Salt Lake County, UT', name: `Biz ${n} Plumbing`, industry: 'plumbing', categories: ['plumber'],
  confidence: 0.95, operating_status: 'open', brand: null, websites: [`https://biz${n}.example/`], phones: [`+1801555${String(1000 + n).slice(-4)}`], socials: [],
  address: { freeform: `${n} Main St`, locality: 'Sandy', postcode: '84070', region: 'US-UT', country: 'US' }, lon: -111.86, lat: 40.57,
  attribution: [{ dataset: 'Overture', license: 'CDLA-Permissive-2.0', property: '', update_time: '2026-11-11T00:00:00Z' }], ...extra,
});
const DAY = 86_400_000;

describe('lead autopilot: choosing an extract', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'lie-auto-pick-'));
    process.env.LIE_EXTRACT_DIR = dir;
    writeFileSync(join(dir, 'ut-overture.ndjson'), [rec(1), rec(2)].map((r) => JSON.stringify(r)).join('\n'));
    writeFileSync(join(dir, 'ut-maps.ndjson'), [rec(3, { source: 'google_maps' })].map((r) => JSON.stringify(r)).join('\n'));
  });
  afterAll(() => { rmSync(dir, { recursive: true, force: true }); delete process.env.LIE_EXTRACT_DIR; });

  it('lists only extracts with records for the state, Google Maps first', () => {
    const ut = extractsForState('UT');
    expect(ut.map((e) => e.file).sort()).toEqual(['ut-maps.ndjson', 'ut-overture.ndjson']);
    expect(ut[0]).toMatchObject({ file: 'ut-maps.ndjson', family: 'gmaps', records: 1 });
    expect(extractsForState('AZ')).toEqual([]);
  });
});

describeDb('lead autopilot', () => {
  let h: Harness;
  let owner: Session, owner2: Session, staff: Session, outsider: Session;
  let dir: string;
  let campaignId: string;
  const drain = async () => { for (let i = 0; i < 60; i++) { const r = await h.work(); if (!r.done && !r.retried) break; } };
  const runs = async (id = campaignId) => (await h.db.query(
    `select id, status, target, created_by, overrides, cursor, limits, (select array_agg(source_id) from ops.lie_candidates c where c.run_id=r.id) as source_ids
       from ops.lie_runs r where campaign_id=$1 order by created_at`, [id])).rows;
  const view = async (id = campaignId) => ok(await owner.get('/api/lie/autopilot')).searches.find((s: any) => s.id === id);
  const tick = async (daysAhead: number) => { await enqueueAutopilot(h.db, new Date(Date.now() + daysAhead * DAY)); await drain(); };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'lie-auto-'));
    process.env.LIE_EXTRACT_DIR = dir;
    const rows = [];
    for (let n = 1; n <= 30; n++) rows.push(rec(n));
    writeFileSync(join(dir, 'ut.ndjson'), rows.map((r) => JSON.stringify(r)).join('\n'));
    h = await harness();
    for (let n = 1; n <= 30; n++) h.providers.state.lie.pages.set(`https://biz${n}.example/`, { finalUrl: `https://biz${n}.example/`, outcome: 'ok', status: 200, html: BARE(n), frameAllowed: n % 2 === 0 });
    owner = await h.user('owner@example.test', 'owner');
    owner2 = await h.user('second.owner@example.test', 'owner');
    staff = await h.user('caller@example.test', 'staff');
    outsider = await h.user('outsider@example.test', 'owner', { orgId: h.org2Id });
    campaignId = ok(await owner.post('/api/lie/searches', { name: 'Sandy plumbers', mode: 'free_scrape', territoryMode: 'user_selected', state: 'UT', counties: ['Salt Lake'], cities: ['Sandy'], industries: ['plumbing'], problemFilters: [] }), 'search').id;
  });
  afterAll(async () => { await h?.close(); rmSync(dir, { recursive: true, force: true }); delete process.env.LIE_EXTRACT_DIR; });

  it('is off until an owner or manager switches it on', async () => {
    const v = ok(await owner.get('/api/lie/autopilot'));
    expect(v.canChange).toBe(true);
    expect(v.searches.find((s: any) => s.id === campaignId)).toMatchObject({ enabled: false, batch: 25, floor: 30, waiting: 0, last: null });
    await tick(0);
    expect(await runs()).toHaveLength(0);
    // Staff cannot switch it; another organization cannot see the search.
    expect((await staff.put(`/api/lie/searches/${campaignId}/autopilot`, { enabled: true })).status).toBe(403);
    expect((await outsider.put(`/api/lie/searches/${campaignId}/autopilot`, { enabled: true })).status).toBe(404);
    expect((await owner.put(`/api/lie/searches/${campaignId}/autopilot`, { enabled: true, batch: 0 })).status).toBe(400);
    expect((await owner.put(`/api/lie/searches/${campaignId}/autopilot`, { enabled: true, floor: 501 })).status).toBe(400);
    expect(await runs()).toHaveLength(0);
  });

  it('switching it on starts a bounded run in that person\'s name, and the leads wait for approval', async () => {
    expect(ok(await owner.put(`/api/lie/searches/${campaignId}/autopilot`, { enabled: true, batch: 3, floor: 15 }))).toEqual({ enabled: true, batch: 3, floor: 15, approveMin: null });
    await drain();
    const rs = await runs();
    expect(rs).toHaveLength(1);
    expect(rs[0]).toMatchObject({ target: 3, created_by: owner.membershipId });
    expect(rs[0].overrides).toMatchObject({ autopilot: true });
    expect(rs[0].limits.per_page).toBe(10);
    expect(['completed', 'shortfall']).toContain(rs[0].status);
    expect(rs[0].cursor.offset).toBeGreaterThan(0);
    expect(rs[0].cursor.offset).toBeLessThanOrEqual(10);
    const v = await view();
    expect(v.enabled).toBe(true);
    expect(v.last).toMatchObject({ action: 'started', run_id: rs[0].id, file: 'ut.ndjson' });
    expect(v.waiting).toBeGreaterThan(0);
    // Nothing was approved or contacted: every lead is pending approval, and no call was logged.
    const opp = (await h.db.query(`select approval_status, count(*)::int n from ops.lie_opportunities where campaign_id=$1 group by 1`, [campaignId])).rows;
    expect(opp.every((r: any) => r.approval_status === 'pending_approval')).toBe(true);
    expect((await h.db.query(`select count(*)::int n from ops.lie_call_attempts`)).rows[0].n).toBe(0);
    const audit = (await h.db.query(`select action, actor_kind from ops.audit_events where action in ('lie.autopilot_set','lie.autopilot_check') and subject_id=$1 order by occurred_at`, [campaignId])).rows;
    expect(audit.map((a: any) => a.action)).toEqual(expect.arrayContaining(['lie.autopilot_set', 'lie.autopilot_check']));
    expect(audit.find((a: any) => a.action === 'lie.autopilot_check').actor_kind).toBe('system');
  });

  it('checks once a day and continues where the last run stopped', async () => {
    const before = await runs();
    // The same day again: no second run.
    await tick(0);
    await tick(0);
    expect(await runs()).toHaveLength(before.length);
    expect((await view()).last).toMatchObject({ action: 'already_ran', run_id: before[0].id });
    // The next day, still below the floor: a new run on the rest of the extract.
    await tick(1);
    const rs = await runs();
    expect(rs).toHaveLength(before.length + 1);
    const first: string[] = rs[0].source_ids ?? [], second: string[] = rs[1].source_ids ?? [];
    expect(second.length).toBeGreaterThan(0);
    expect(second.filter((s) => first.includes(s))).toEqual([]);
    expect(rs[1].cursor.offset).toBeGreaterThan(rs[0].cursor.offset);
    expect((await view()).last).toMatchObject({ action: 'started', run_id: rs[1].id });
  });

  it('does nothing while enough leads are waiting', async () => {
    const v0 = await view();
    ok(await owner.put(`/api/lie/searches/${campaignId}/autopilot`, { enabled: true, floor: Math.max(1, v0.waiting) }));
    await drain();
    const n = (await runs()).length;
    await tick(2);
    expect(await runs()).toHaveLength(n);
    const v = await view();
    expect(v.last.action).toBe('enough');
    expect(v.last.waiting).toBe(v0.waiting);
  });

  it('says so when the extract is used up, and when no extract covers the state', async () => {
    ok(await owner.put(`/api/lie/searches/${campaignId}/autopilot`, { enabled: true, floor: 500 }));
    await drain();
    let last = '';
    for (let d = 3; d < 12 && last !== 'extract_used_up'; d++) { await tick(d); last = (await view()).last.action; }
    expect(last).toBe('extract_used_up');
    const rs = await runs();
    expect(Math.max(...rs.map((r: any) => r.cursor.offset))).toBe(30);
    // Every record was researched exactly once across the autopilot runs.
    const all = rs.flatMap((r: any) => r.source_ids ?? []);
    expect(new Set(all).size).toBe(all.length);
    const n = rs.length;
    await tick(20);
    expect(await runs()).toHaveLength(n);

    const az = ok(await owner.post('/api/lie/searches', { name: 'Mesa roofers', mode: 'free_scrape', territoryMode: 'user_selected', state: 'AZ', counties: [], cities: [], industries: ['roofing'], problemFilters: [] }), 'az').id;
    ok(await owner.put(`/api/lie/searches/${az}/autopilot`, { enabled: true }));
    await drain();
    expect((await view(az)).last.action).toBe('no_extract');
    expect(await runs(az)).toHaveLength(0);
  });

  it('stops when the person who switched it on is no longer an active owner or manager, and when switched off', async () => {
    const c2 = ok(await owner2.post('/api/lie/searches', { name: 'Sandy plumbers 2', mode: 'free_scrape', territoryMode: 'user_selected', state: 'UT', counties: [], cities: ['Sandy'], industries: ['plumbing'], problemFilters: [] }), 'c2').id;
    await h.db.query(`update ops.memberships set status='suspended' where id=$1`, [owner2.membershipId]);
    // Switched on directly, as it would be if the person was suspended afterwards.
    await h.db.query(`update ops.lie_campaigns set autopilot_enabled=true, autopilot_by=$2, autopilot_at=now() where id=$1`, [c2, owner2.membershipId]);
    await tick(30);
    expect((await view(c2)).last.action).toBe('owner_inactive');
    expect(await runs(c2)).toHaveLength(0);

    ok(await owner.put(`/api/lie/searches/${campaignId}/autopilot`, { enabled: false }));
    const n = (await runs()).length;
    await tick(31);
    expect(await runs()).toHaveLength(n);
    expect((await view()).enabled).toBe(false);
  });
});

describeDb('lead autopilot: automatic approval', () => {
  let h: Harness;
  let owner: Session, staff: Session;
  let dir: string;
  let campaignId: string;
  let bucket = 1;
  const drain = async () => { for (let i = 0; i < 60; i++) { const r = await h.work(); if (!r.done && !r.retried) break; } };
  // A new ten-minute bucket each time, so every call queues a fresh approval
  // pass. Buckets count from noon UTC today, so they never cross into
  // another day and start an extra daily run.
  const noon = () => { const d = new Date(); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12); };
  const pass = async () => { await enqueueAutopilot(h.db, new Date(noon() + bucket++ * TEN_MIN)); await drain(); };
  const nextDay = async (d: number) => { await enqueueAutopilot(h.db, new Date(Date.now() + d * DAY)); await drain(); };
  const leads = async () => (await h.db.query(
    `select o.id, o.business_id, o.approval_status, o.approval_auto, o.approval_by, o.approval_note, o.auto_approve_checked_at, (o.qualification->'lead_score'->>'score')::int as score
       from ops.lie_opportunities o where o.campaign_id=$1 order by o.created_at`, [campaignId])).rows as Array<{ id: string; business_id: string; approval_status: string; approval_auto: boolean; approval_by: string | null; approval_note: string | null; auto_approve_checked_at: Date | null; score: number }>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'lie-auto-appr-'));
    process.env.LIE_EXTRACT_DIR = dir;
    const rows = [];
    for (let n = 1; n <= 30; n++) rows.push(rec(n));
    writeFileSync(join(dir, 'ut.ndjson'), rows.map((r) => JSON.stringify(r)).join('\n'));
    h = await harness();
    for (let n = 1; n <= 30; n++) h.providers.state.lie.pages.set(`https://biz${n}.example/`, { finalUrl: `https://biz${n}.example/`, outcome: 'ok', status: 200, html: BARE(n), frameAllowed: n % 2 === 0 });
    owner = await h.user('owner@example.test', 'owner');
    staff = await h.user('caller@example.test', 'staff');
    campaignId = ok(await owner.post('/api/lie/searches', { name: 'Sandy plumbers', mode: 'free_scrape', territoryMode: 'user_selected', state: 'UT', counties: ['Salt Lake'], cities: ['Sandy'], industries: ['plumbing'], problemFilters: [] }), 'search').id;
  });
  afterAll(async () => { await h?.close(); rmSync(dir, { recursive: true, force: true }); delete process.env.LIE_EXTRACT_DIR; });

  it('is off by default: every lead waits for a person', async () => {
    expect((await staff.put(`/api/lie/searches/${campaignId}/autopilot`, { enabled: true, approveMin: 50 })).status).toBe(403);
    expect((await owner.put(`/api/lie/searches/${campaignId}/autopilot`, { enabled: true, approveMin: 0 })).status).toBe(400);
    expect((await owner.put(`/api/lie/searches/${campaignId}/autopilot`, { enabled: true, approveMin: 101 })).status).toBe(400);
    ok(await owner.put(`/api/lie/searches/${campaignId}/autopilot`, { enabled: true, batch: 3, floor: 500 }));
    await drain();
    await pass();
    const ls = await leads();
    expect(ls.length).toBeGreaterThan(0);
    expect(ls.every((l) => l.approval_status === 'pending_approval' && !l.approval_auto && l.auto_approve_checked_at === null)).toBe(true);
    expect(ok(await owner.get('/api/lie/autopilot')).searches.find((s: any) => s.id === campaignId).approveMin).toBeNull();
  });

  it('applies only to leads found after it is set, and approves in the name of the person who set it', async () => {
    const before = await leads();
    const min = Math.min(...before.map((l) => l.score));
    expect(min).toBeGreaterThan(0);
    expect(ok(await owner.put(`/api/lie/searches/${campaignId}/autopilot`, { enabled: true, approveMin: min })).approveMin).toBe(min);
    await drain();
    await pass();
    // Leads that were already waiting stay with a person.
    const still = await leads();
    expect(still.filter((l) => before.some((b) => b.id === l.id)).every((l) => l.approval_status === 'pending_approval' && !l.approval_auto)).toBe(true);

    // The next day's run finds new leads. One is put on the do-not-contact list before the approval pass.
    await nextDay(1);
    const fresh = (await leads()).filter((l) => !before.some((b) => b.id === l.id));
    expect(fresh.length).toBeGreaterThan(1);
    expect(fresh.every((l) => l.approval_status === 'pending_approval')).toBe(true);
    const blocked = fresh[0];
    await h.db.query(`insert into ops.lie_suppressions (organization_id, business_id, reason, source) values ($1,$2,'Asked not to be called','test')`, [h.orgId, blocked.business_id]);
    await pass();

    const after = (await leads()).filter((l) => fresh.some((f) => f.id === l.id));
    const expected = fresh.filter((l) => l.id !== blocked.id && l.score >= min).map((l) => l.id).sort();
    expect(expected.length).toBeGreaterThan(0);
    expect(after.filter((l) => l.approval_status === 'approved').map((l) => l.id).sort()).toEqual(expected);
    for (const l of after.filter((x) => x.approval_status === 'approved')) {
      expect(l).toMatchObject({ approval_auto: true, approval_by: owner.membershipId });
      expect(l.approval_note).toBe(`Approved by autopilot: lead score ${l.score} (minimum ${min}).`);
    }
    // The do-not-contact lead was looked at and left pending.
    const b = after.find((l) => l.id === blocked.id)!;
    expect(b.approval_status).toBe('pending_approval');
    expect(b.auto_approve_checked_at).not.toBeNull();
    const audit = (await h.db.query(`select actor_kind, metadata from ops.audit_events where action='lie.lead_auto_approve' and subject_id = any($1)`, [expected])).rows;
    expect(audit).toHaveLength(expected.length);
    expect(audit.every((a: any) => a.actor_kind === 'system' && a.metadata.onBehalfOf === owner.membershipId && a.metadata.min === min)).toBe(true);
    // Approved leads are ready to call; nobody was contacted.
    expect((await h.db.query(`select count(*)::int n from ops.lie_call_attempts`)).rows[0].n).toBe(0);
  });

  it('never undoes a person: a lead sent back to pending or lifted off the list is not approved again', async () => {
    const approved = (await leads()).filter((l) => l.approval_auto && l.approval_status === 'approved');
    ok(await owner.post(`/api/lie/approvals/${approved[0].id}`, { decision: 'reset' }));
    await h.db.query(`update ops.lie_suppressions set lifted_at=now() where organization_id=$1`, [h.orgId]);
    await pass();
    await pass();
    const ls = await leads();
    expect(ls.find((l) => l.id === approved[0].id)!.approval_status).toBe('pending_approval');
    expect(ls.filter((l) => l.approval_status === 'approved').length).toBe(approved.length - 1);
  });

  it('a score nothing reaches approves nothing, and clearing it turns approval off', async () => {
    ok(await owner.put(`/api/lie/searches/${campaignId}/autopilot`, { enabled: true, approveMin: 100 }));
    await drain();
    const n = (await leads()).length;
    await nextDay(2);
    await pass();
    const ls = await leads();
    const fresh = ls.slice(n);
    expect(fresh.length).toBeGreaterThan(0);
    expect(fresh.every((l) => l.approval_status === 'pending_approval' && l.auto_approve_checked_at !== null)).toBe(true);
    expect(ok(await owner.put(`/api/lie/searches/${campaignId}/autopilot`, { enabled: true, approveMin: null })).approveMin).toBeNull();
  });
});

