import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, key, type Harness, type Session } from './harness';
import { fixtureDemand, industriesFor, setDemandProvider } from '../../server/ops/lie-demand';

// Outreach workspace (master brief §4–§5) on fixtures: the Outreach home and
// channel dashboards (real counts or an honest "not connected"), campaign
// coverage for the map, the Lead Pool with neighborhoods, queue leases so
// two callers never hold the same lead, the calling outcomes including
// "Meeting booked" through the existing booking path, and the demand
// overlay behind its provider switch. Negative authorization throughout:
// staff vs owner, and another organization.

type R = { status: number; body: any };
const ok = (r: R, what = '') => { if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

// §13 dialing permissions are enforced on the LIE routes. A staff member
// without a saved policy gets the basic preset (no lead searches, no
// proposals, no neighborhoods or shared Lead Pool), so the owner gives the
// test callers an explicit policy through
// the real API (fresh step-up, versioned), exactly as in production.
const BASIC_CAPS = { business_intelligence: true, client_showcase: true, approved_pitches: true, book_appointments: true, log_follow_ups: true, create_lead_searches: false, assign_leads: false, send_proposals: false, offer_discounts: false };
async function grantDialing(owner: Session, staff: Session, extra: Partial<typeof BASIC_CAPS>, scopes: { neighborhoods?: boolean; shared_pool?: boolean } = {}) {
  await owner.stepUp();
  const r = await owner.put(`/api/team/dialing/${staff.membershipId}`, {
    expectedVersion: 0, scopes: { assigned_leads: true, neighborhoods: false, shared_pool: false, ...scopes }, dailyCallGoal: 20,
    capabilities: { ...BASIC_CAPS, ...extra }, discountLimitPercent: null, territories: [], industries: [], campaignIds: [], clientIds: [],
  });
  if (r.status !== 200) throw new Error(`dialing policy → ${r.status} ${JSON.stringify(r.body)}`);
}
const BARE = (n: number) => `<html><head><title>Biz ${n}</title></head><body><h1>Plumbing</h1><p>Call 801-555-${String(2000 + n).slice(-4)} today.</p></body></html>`;
const rec = (n: number) => ({
  source: 'overture', release: '2026-11-18.0', source_id: `src-${n}`, region: 'Salt Lake County, UT', name: `Biz ${n} Plumbing`, industry: 'plumbing', categories: ['plumber'],
  confidence: 0.95, operating_status: 'open', brand: null, websites: [`https://ob${n}.example/`], phones: [`+1801555${String(2000 + n).slice(-4)}`],
  socials: n === 1 ? ['https://www.facebook.com/biz1plumbing'] : [],
  address: { freeform: `${n} Main St`, locality: 'Sandy', postcode: '84070', region: 'US-UT', country: 'US' }, lon: -111.86, lat: 40.57,
  attribution: [{ dataset: 'Overture', license: 'CDLA-Permissive-2.0', property: '', update_time: '2026-11-11T00:00:00Z' }],
});

describeDb('Outreach workspace', () => {
  let h: Harness;
  let owner: Session, caller: Session, staff2: Session, outsider: Session;
  let dir: string;
  let campaignId: string;
  const drain = async () => { for (let i = 0; i < 40; i++) { const r = await h.work(); if (!r.done && !r.retried) break; } };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'outreach-'));
    process.env.LIE_EXTRACT_DIR = dir;
    writeFileSync(join(dir, 'sandy.ndjson'), Array.from({ length: 12 }, (_, i) => JSON.stringify(rec(i + 1))).join('\n'));
    h = await harness();
    for (let n = 1; n <= 12; n++) h.providers.state.lie.pages.set(`https://ob${n}.example/`, { finalUrl: `https://ob${n}.example/`, outcome: 'ok', status: 200, html: BARE(n), frameAllowed: false });
    owner = await h.user('owner@outreach.test', 'owner');
    caller = await h.user('caller@outreach.test', 'staff');
    staff2 = await h.user('caller2@outreach.test', 'staff');
    outsider = await h.user('owner@other.test', 'owner', { orgId: h.org2Id });
    await grantDialing(owner, caller, { create_lead_searches: true, assign_leads: true }, { neighborhoods: true, shared_pool: true });
    await grantDialing(owner, staff2, {}, { shared_pool: true });
    campaignId = ok(await caller.post('/api/lie/searches', { name: 'Sandy plumbers', mode: 'free_scrape', territoryMode: 'user_selected', state: 'UT', counties: ['Salt Lake'], cities: ['Sandy'], industries: ['plumbing'], problemFilters: [] }), 'campaign').id;
    ok(await caller.post(`/api/lie/searches/${campaignId}/runs`, { file: 'sandy.ndjson', target: 12, idempotencyKey: key() }), 'run');
    await drain();
    // #76: leads from Find Leads wait for approval before they can be called.
    for (const c of ok(await owner.get('/api/lie/approvals?limit=200')).cards) ok(await owner.post(`/api/lie/approvals/${c.id}`, { decision: 'approve' }));
  }, 120_000);
  afterAll(async () => { setDemandProvider(undefined); await h?.close(); rmSync(dir, { recursive: true, force: true }); delete process.env.LIE_EXTRACT_DIR; });

  it('Outreach home: goal, workspace counts and channel badges from saved rows only', async () => {
    const o = ok(await owner.get('/api/lie/outreach'));
    expect(o.goal).toMatchObject({ goal: 20, made: 0, remaining: 20 });
    expect(o.workspace.queue).toBe(12);
    expect(o.workspace.pool).toBe(12);
    expect(o.channels.paid_advertising).toMatchObject({ connected: false, count: null });
    expect(o.channels.organic_marketing).toMatchObject({ connected: false, count: null });
    expect(o.channels.website_inquiries.count).toBe(0);
    // Staff get the workspace but no CRM channel counts.
    const s = ok(await caller.get('/api/lie/outreach'));
    expect(s.workspace.queue).toBe(12);
    expect(s.channels.website_inquiries.count).toBeNull();
    expect(s.channels.website_inquiries.reason).toMatch(/owners and managers/);
    // Another organization sees none of it.
    const x = ok(await outsider.get('/api/lie/outreach'));
    expect(x.workspace).toMatchObject({ queue: 0, pool: 0 });
  });

  it('channel dashboards: real counts, honest not-connected states, and authorization', async () => {
    await h.db.query(`insert into ops.leads (organization_id, source, dedupe_key, business_name, status) values ($1,'website_audit','name:acme','Acme Roofing','new'), ($1,'referral','name:beta','Beta HVAC','new')`, [h.orgId]);
    const w = ok(await owner.get('/api/lie/outreach/channels/website_inquiries?days=7'));
    expect(w.period.days).toBe(7);
    expect(w.metrics.find((m: any) => m.key === 'inquiries').value).toBe(1);
    expect(w.rows[0].business_name).toBe('Acme Roofing');
    const r = ok(await owner.get('/api/lie/outreach/channels/referrals'));
    expect(r.metrics.find((m: any) => m.key === 'referrals').value).toBe(1);
    // Run 2 WS-I: partners are tracked now (commissions are owner-only on the Referrals panel).
    expect(r.metrics.find((m: any) => m.key === 'partners').value).toBe(0);
    const rec2 = ok(await owner.get('/api/lie/outreach/channels/recruitment?days=90'));
    expect(rec2.metrics.find((m: any) => m.key === 'review').value).toBe(0);
    const bp = ok(await owner.get('/api/lie/outreach/channels/business_prospecting'));
    expect(bp.metrics.find((m: any) => m.key === 'drafted').value).toBe(0);
    for (const k of ['paid_advertising', 'organic_marketing']) {
      const p = ok(await caller.get(`/api/lie/outreach/channels/${k}?days=90`));
      expect(p.connected).toBe(false);
      expect(p.metrics.every((m: any) => m.value === null && /Not available/.test(m.reason))).toBe(true);
      expect(p.setup.length).toBeGreaterThan(2);
    }
    expect((await caller.get('/api/lie/outreach/channels/website_inquiries')).status).toBe(403);
    expect((await caller.get('/api/lie/outreach/channels/recruitment')).status).toBe(403);
    expect((await owner.get('/api/lie/outreach/channels/tv_ads')).status).toBe(400);
    expect((await owner.get('/api/lie/outreach/channels/paid_advertising?days=14')).status).toBe(400);
    const o = ok(await outsider.get('/api/lie/outreach/channels/website_inquiries'));
    expect(o.metrics.find((m: any) => m.key === 'inquiries').value).toBe(0);
    expect(ok(await owner.get('/api/lie/outreach')).channels.website_inquiries.count).toBe(1);
  });

  it('coverage: a county is working while leads are open, worked only when every lead is closed; a state never turns worked', async () => {
    const us = ok(await caller.get('/api/lie/coverage'));
    expect(us.states).toEqual([expect.objectContaining({ state: 'UT', status: 'working' })]);
    const ut = ok(await caller.get(`/api/lie/coverage?state=UT&campaignId=${campaignId}`));
    expect(ut.counties).toEqual([expect.objectContaining({ county: 'Salt Lake', status: 'working', total: 12, open: 12 })]);
    // A separate closed-out campaign in another county.
    const c2 = ok(await owner.post('/api/lie/searches', { name: 'Utah County', mode: 'free_scrape', territoryMode: 'user_selected', state: 'UT', counties: ['Utah'], cities: [], industries: ['plumbing'], problemFilters: [] })).id;
    const b = (await h.db.query(`insert into ops.lie_businesses (organization_id, dedupe_key, name, normalized_name, hq_county, state, phone_e164) values ($1,'t:prov','Provo Pipes','provo pipes','Utah','UT','+18015559999') returning id`, [h.orgId])).rows[0].id;
    await h.db.query(`insert into ops.lie_opportunities (organization_id, business_id, campaign_id, status, qualification, last_attempt_at) values ($1,$2,$3,'declined','{}',now())`, [h.orgId, b, c2]);
    const ut2 = ok(await caller.get(`/api/lie/coverage?state=UT&campaignId=${c2}`));
    expect(ut2.counties).toEqual([expect.objectContaining({ county: 'Utah', status: 'worked' })]);
    expect(ok(await caller.get('/api/lie/coverage')).states[0].status).toBe('working');
    expect((await caller.get('/api/lie/coverage?state=Utah')).status).toBe(400);
    expect(ok(await outsider.get('/api/lie/coverage?state=UT')).counties).toEqual([]);
  });

  it('Lead Pool filters, and neighborhoods: create, assign, move, scoped to the organization and creator', async () => {
    const all = ok(await caller.get('/api/lie/pool?state=UT&county=Salt%20Lake&status=callable'));
    expect(all.total).toBe(12);
    expect(all.rows[0]).toEqual(expect.objectContaining({ county: 'Salt Lake', industry: 'plumbing', leased_by_other: false }));
    expect(ok(await caller.get('/api/lie/pool?q=Biz%2012'))).toMatchObject({ total: 1 });
    expect(ok(await outsider.get('/api/lie/pool')).total).toBe(0);
    expect((await caller.get('/api/lie/pool?status=everything')).status).toBe(400);

    const n1 = ok(await caller.post('/api/lie/neighborhoods', { name: 'Sandy east', state: 'UT', county: 'Salt Lake', city: 'Sandy', industry: 'plumbing', strategy: 'Trades east of I-15' })).id;
    const n2 = ok(await caller.post('/api/lie/neighborhoods', { name: 'Sandy west' })).id;
    expect((await caller.post('/api/lie/neighborhoods', { name: 'sandy EAST' })).status).toBe(409);
    const ids = all.rows.slice(0, 3).map((r: any) => r.business_id);
    expect(ok(await caller.post(`/api/lie/neighborhoods/${n1}/members`, { businessIds: ids })).changed).toBe(3);
    ok(await caller.post(`/api/lie/neighborhoods/${n2}/members`, { businessIds: [ids[0]], fromNeighborhoodId: n1 }));
    const list = ok(await caller.get('/api/lie/neighborhoods'));
    expect(list.find((n: any) => n.id === n1)).toMatchObject({ businesses: 2, callable: 2 });
    expect(list.find((n: any) => n.id === n2)).toMatchObject({ businesses: 1 });
    expect(ok(await caller.get(`/api/lie/pool?neighborhoodId=${n1}`)).total).toBe(2);
    expect(ok(await caller.get(`/api/lie/neighborhoods/${n1}/queue`)).opportunityIds).toHaveLength(2);
    // Another organization: invisible.
    expect(ok(await outsider.get('/api/lie/neighborhoods'))).toEqual([]);
    expect((await outsider.post(`/api/lie/neighborhoods/${n1}/members`, { businessIds: ids })).status).toBe(404);
    expect((await outsider.patch(`/api/lie/neighborhoods/${n1}`, { archived: true })).status).toBe(404);
    const foreign = (await h.db.query(`insert into ops.lie_businesses (organization_id, dedupe_key, name, normalized_name) values ($1,'t:x','Other Co','other co') returning id`, [h.org2Id])).rows[0].id;
    expect((await caller.post(`/api/lie/neighborhoods/${n1}/members`, { businessIds: [foreign] })).status).toBe(400);
    // Another staff member cannot archive a neighborhood they did not create; the owner can.
    expect((await staff2.patch(`/api/lie/neighborhoods/${n1}`, { archived: true })).status).toBe(404);
    ok(await owner.patch(`/api/lie/neighborhoods/${n2}`, { archived: true }));
    expect(ok(await caller.get('/api/lie/neighborhoods')).map((n: any) => n.id)).toEqual([n1]);
    const audits = (await h.db.query(`select action from ops.audit_events where action like 'lie.neighborhood%'`)).rows.map((r: any) => r.action);
    expect(audits).toEqual(expect.arrayContaining(['lie.neighborhood_create', 'lie.neighborhood_assign', 'lie.neighborhood_move', 'lie.neighborhood_archive']));
  });

  it('queue leases: two callers never hold the same lead; closing or expiry frees it', async () => {
    const s1 = ok(await caller.post('/api/lie/sessions', { size: 3, idempotencyKey: key() }));
    const mine = ok(await caller.get(`/api/lie/sessions/${s1.id}`)).leads.map((l: any) => l.id);
    expect(mine).toHaveLength(3);
    const q2: any[] = ok(await staff2.get('/api/lie/queue'));
    expect(q2.some((x) => mine.includes(x.id))).toBe(false);
    expect(q2).toHaveLength(9);
    const r = await staff2.post('/api/lie/sessions', { opportunityIds: [mine[0]], idempotencyKey: key() });
    expect(r.status).toBe(409);
    const out = await staff2.post(`/api/lie/opportunities/${mine[1]}/outcomes`, { idempotencyKey: key(), outcome: 'no_answer' });
    expect(out.status).toBe(409);
    expect(out.body.code ?? out.body.error?.code ?? JSON.stringify(out.body)).toMatch(/leased/);
    expect(ok(await staff2.get(`/api/lie/pool?status=callable`)).rows.filter((x: any) => mine.includes(x.opportunity_id)).every((x: any) => x.leased_by_other)).toBe(true);
    // Concurrent starts split the queue instead of sharing it.
    const [a, b] = await Promise.all([staff2.post('/api/lie/sessions', { size: 5, idempotencyKey: key() }), owner.post('/api/lie/sessions', { size: 5, idempotencyKey: key() })]);
    const la = a.status === 200 ? ok(await staff2.get(`/api/lie/sessions/${a.body.id}`)).leads.map((l: any) => l.id) : [];
    const lb = b.status === 200 ? ok(await owner.get(`/api/lie/sessions/${b.body.id}`)).leads.map((l: any) => l.id) : [];
    expect(la.filter((x: string) => lb.includes(x))).toEqual([]);
    expect(la.filter((x: string) => mine.includes(x))).toEqual([]);
    if (a.status === 200) ok(await staff2.post(`/api/lie/sessions/${a.body.id}/close`, {}));
    if (b.status === 200) ok(await owner.post(`/api/lie/sessions/${b.body.id}/close`, {}));
    // Closing frees the caller's leads.
    ok(await caller.post(`/api/lie/sessions/${s1.id}/close`, {}));
    expect((ok(await staff2.get('/api/lie/queue')) as any[]).some((x) => x.id === mine[0])).toBe(true);
    // An abandoned (never closed) session frees its leads when the lease expires.
    const s2 = ok(await caller.post('/api/lie/sessions', { opportunityIds: [mine[0]], idempotencyKey: key() }));
    expect((ok(await staff2.get('/api/lie/queue')) as any[]).some((x) => x.id === mine[0])).toBe(false);
    h.clock.advance(3 * 60 * 60 * 1000);
    expect((ok(await staff2.get('/api/lie/queue')) as any[]).some((x) => x.id === mine[0])).toBe(true);
    ok(await caller.post(`/api/lie/sessions/${s2.id}/close`, {}));
  });

  it('calling outcomes: not interested closes; meeting booked saves the prospect, books without double booking and records the outcome', async () => {
    const s = ok(await caller.post('/api/lie/sessions', { size: 4, idempotencyKey: key() }));
    const v = ok(await caller.get(`/api/lie/sessions/${s.id}`));
    const [o1, o2, o3] = v.leads.map((l: any) => l.id);
    const ni = ok(await caller.post(`/api/lie/opportunities/${o1}/outcomes`, { idempotencyKey: key(), sessionId: s.id, outcome: 'not_interested' }));
    expect(ni.next).toBe(o2);
    expect((await h.db.query(`select status from ops.lie_opportunities where id=$1`, [o1])).rows[0].status).toBe('declined');
    // "Meeting booked" cannot be recorded by hand without a booking.
    expect((await caller.post(`/api/lie/opportunities/${o2}/outcomes`, { idempotencyKey: key(), outcome: 'meeting_booked' })).status).toBe(409);
    const sc = ok(await caller.get(`/api/lie/opportunities/${o2}`));
    expect(sc.score.value).toBeGreaterThan(0);
    expect(sc.lease).toMatchObject({ mine: true });
    const slots = ok(await caller.get(`/api/lie/opportunities/${o2}/slots`));
    const slot = slots.slots[0];
    const body = { firstName: 'Dana', lastName: 'Reyes', phone: '(801) 555-0142', email: 'dana@prospect.example', service: 'revamp', startsAt: slot.start, minutes: slots.minutes, sessionId: s.id, idempotencyKey: key() };
    const taken = await staff2.post(`/api/lie/opportunities/${o2}/meeting-booked`, { ...body, idempotencyKey: key() }); // another caller holds the lead
    expect(taken.status).toBe(409);
    expect(JSON.stringify(taken.body)).toMatch(/leased/);
    expect((await h.db.query(`select count(*)::int n from ops.lie_interest where opportunity_id=$1`, [o2])).rows[0].n).toBe(0);
    expect((await caller.post(`/api/lie/opportunities/${o2}/meeting-booked`, { ...body, service: 'website' })).status).toBe(400);
    const mb = ok(await caller.post(`/api/lie/opportunities/${o2}/meeting-booked`, body));
    expect(mb.appointmentId).toBeTruthy();
    expect(mb.next).toBe(o3);
    const opp = (await h.db.query(`select status, engagement_id, client_id from ops.lie_opportunities where id=$1`, [o2])).rows[0];
    expect(opp.status).toBe('booked');
    expect(opp.engagement_id).toBe(mb.engagementId);
    const lead = (await h.db.query(`select source, status, contact_name from ops.leads where engagement_id=$1`, [mb.engagementId])).rows[0];
    expect(lead).toMatchObject({ source: 'prospecting', status: 'converted', contact_name: 'Dana Reyes' });
    const att = (await h.db.query(`select outcome from ops.lie_call_attempts where opportunity_id=$1`, [o2])).rows.map((r: any) => r.outcome);
    expect(att).toEqual(['meeting_booked']);
    expect((await h.db.query(`select count(*)::int n from ops.lie_profiles where opportunity_id=$1`, [o2])).rows[0].n).toBeGreaterThan(0);
    // Same request again: the same booking, no second appointment.
    const again = await caller.post(`/api/lie/opportunities/${o2}/meeting-booked`, body);
    expect(again.status === 200 ? again.body.appointmentId : null).toBe(mb.appointmentId);
    expect((await h.db.query(`select count(*)::int n from ops.appointments where engagement_id=$1`, [mb.engagementId])).rows[0].n).toBe(1);
    // The same slot is no longer offered and cannot be booked for another prospect.
    const slots2 = ok(await caller.get(`/api/lie/opportunities/${o3}/slots`));
    expect(slots2.slots.some((x: any) => x.start === slot.start)).toBe(false);
    const clash = await caller.post(`/api/lie/opportunities/${o3}/meeting-booked`, { ...body, firstName: 'Lee', email: 'lee@prospect.example', idempotencyKey: key() });
    expect(clash.status).toBe(409);
    expect(JSON.stringify(clash.body)).toMatch(/slot_taken|just taken/);
    // Callback with a structured reason in the prospect's time zone.
    const cb = ok(await caller.post(`/api/lie/opportunities/${o3}/outcomes`, { idempotencyKey: key(), sessionId: s.id, outcome: 'callback', callback: { reason: 'Spoke to receptionist', localDateTime: '2026-12-15T10:30', timezone: 'America/Denver' } }));
    expect(cb.followUpId).toBeTruthy();
    const fu = (await h.db.query(`select reason, timezone, due_at from ops.lie_follow_ups where id=$1`, [cb.followUpId])).rows[0];
    expect(fu).toMatchObject({ reason: 'Spoke to receptionist', timezone: 'America/Denver' });
    expect(new Date(fu.due_at).toISOString()).toBe('2026-12-15T17:30:00.000Z');
    expect(ok(await caller.get('/api/lie/outreach/goal')).made).toBe(3);
  });

  it('demand overlay: off by default with setup steps; fixture provider behind the switch; refresh is owner/manager only', async () => {
    setDemandProvider(null);
    const off = ok(await caller.get('/api/lie/demand?state=UT'));
    expect(off).toMatchObject({ enabled: false, provider: 'off', events: [] });
    expect(off.setup.length).toBeGreaterThan(1);
    expect((await owner.post('/api/lie/demand/refresh', { state: 'UT' })).status).toBe(409);
    setDemandProvider(fixtureDemand());
    expect((await caller.post('/api/lie/demand/refresh', { state: 'UT' })).status).toBe(403);
    expect(ok(await owner.post('/api/lie/demand/refresh', { state: 'UT' })).events).toBe(1);
    ok(await owner.post('/api/lie/demand/refresh', { state: 'UT' })); // idempotent upsert
    const on = ok(await caller.get('/api/lie/demand?state=UT'));
    expect(on).toMatchObject({ enabled: true, provider: 'fixture', fixture: true });
    expect(on.events).toHaveLength(1);
    expect(on.events[0]).toMatchObject({ county_fips: ['49035', '49049'], source_url: 'https://www.weather.gov/slc/' });
    expect(on.events[0].industries).toEqual(expect.arrayContaining(['hvac', 'plumbing']));
    expect(ok(await outsider.get('/api/lie/demand?state=UT')).events).toEqual([]);
    expect(industriesFor('Severe Thunderstorm Warning')).toContain('roofing');
  });
});
