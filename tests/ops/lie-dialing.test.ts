import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';

// §13 dialing permissions on the Lead Intelligence Engine routes (mapping
// table in docs/crm/run/2026-12-11-master/ws-4.md). One route per wired
// capability: a staff member without the capability is refused (403,
// audited `dialing.denied`), with it the same route answers; owner and
// manager follow dialing.ts; leads outside the person's territory or
// industry are refused; another organization's lead (or another staff
// caller's lead) is still 404, never a 403 that would confirm it exists.
// Synthetic businesses only, no providers.

type R = { status: number; body: any };
const CAPS = ['business_intelligence', 'client_showcase', 'approved_pitches', 'book_appointments', 'log_follow_ups', 'create_lead_searches', 'assign_leads', 'send_proposals', 'offer_discounts'] as const;
type Cap = (typeof CAPS)[number];
const caps = (on: Cap[]) => Object.fromEntries(CAPS.map((c) => [c, on.includes(c)])) as Record<Cap, boolean>;
const CALLING: Cap[] = ['business_intelligence', 'client_showcase', 'approved_pitches', 'book_appointments', 'log_follow_ups'];

describeDb('LIE routes enforce dialing permissions', () => {
  let h: Harness;
  let owner: Session, manager: Session, none: Session, full: Session, basic: Session, narrow: Session, noArea: Session, trainee: Session, outsider: Session;
  let seq = 0;
  let opp: string, theirs: string, foreign: string;

  async function lead(orgId: string, n: number, caller: string | null) {
    const camp = (await h.db.query(`insert into ops.lie_campaigns (organization_id, name, mode, state, counties, industries) values ($1,'Synthetic search','free_scrape','UT','{Salt Lake}','{plumbing}') returning id`, [orgId])).rows[0].id;
    const b = (await h.db.query(
      `insert into ops.lie_businesses (organization_id, dedupe_key, name, normalized_name, phone_e164, hq_city, hq_county, state, timezone, industry)
       values ($1,$2,$3,lower($3),$4,'Sandy','Salt Lake','UT','America/Denver','plumbing') returning id`, [orgId, `dial-${n}`, `Synthetic Plumbing ${n}`, `+1801555${String(3000 + n)}`])).rows[0].id;
    return (await h.db.query(`insert into ops.lie_opportunities (organization_id, business_id, campaign_id, qualification, caller_membership_id, approval_status) values ($1,$2,$3,'{}',$4,'approved') returning id`, [orgId, b, camp, caller])).rows[0].id as string;
  }
  async function policy(s: Session, on: Cap[], over: Record<string, unknown> = {}) {
    const r = await owner.put(`/api/team/dialing/${s.membershipId}`, {
      expectedVersion: 0, scopes: { assigned_leads: true, neighborhoods: false, shared_pool: false }, dailyCallGoal: 20,
      capabilities: caps(on), discountLimitPercent: null, territories: [], industries: [], campaignIds: [], clientIds: [], ...over,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  const denials = async (s: Session) => (await h.db.query(`select metadata->>'capability' cap, metadata->>'reason' reason from ops.audit_events where action='dialing.denied' and actor_id=$1 order by occurred_at`, [s.membershipId])).rows.map((r) => `${r.cap}:${r.reason}`);

  // One route per capability that the LIE wiring maps.
  const probes: Array<[Cap, (s: Session) => Promise<R>]> = [
    ['business_intelligence', (s) => s.get(`/api/lie/opportunities/${opp}`)],
    ['client_showcase', (s) => s.get('/api/lie/presales')],
    ['approved_pitches', (s) => s.get('/api/lie/pitches')],
    ['book_appointments', (s) => s.get(`/api/lie/opportunities/${opp}/booking`)],
    ['log_follow_ups', (s) => s.get('/api/lie/queue')],
    ['create_lead_searches', (s) => s.get('/api/lie/searches')],
    ['send_proposals', (s) => s.post(`/api/lie/opportunities/${opp}/questionnaires`, {})],
    ['assign_leads', (s) => s.post('/api/lie/neighborhoods', { name: `Area ${++seq}`, state: 'UT', county: 'Salt Lake', industry: 'plumbing' })],
  ];

  beforeAll(async () => {
    h = await harness({ OPS_FLAG_EMAIL: '0', OPS_FLAG_OUTREACH: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    owner = await h.user('owner@dial-lie.test', 'owner');
    manager = await h.user('manager@dial-lie.test', 'manager');
    none = await h.user('none@dial-lie.test', 'staff');
    full = await h.user('full@dial-lie.test', 'staff');
    basic = await h.user('basic@dial-lie.test', 'staff');
    narrow = await h.user('narrow@dial-lie.test', 'staff');
    noArea = await h.user('noarea@dial-lie.test', 'staff');
    trainee = await h.user('trainee@dial-lie.test', 'staff');
    outsider = await h.user('owner@other-dial.test', 'owner', { orgId: h.org2Id });
    await owner.stepUp();
    await policy(none, []);
    await policy(full, [...CALLING, 'create_lead_searches', 'send_proposals', 'assign_leads'], { scopes: { assigned_leads: true, neighborhoods: true, shared_pool: true } });
    await policy(noArea, [...CALLING, 'assign_leads']);
    // Approved but untrained: membership active, onboarding at `training`.
    await policy(trainee, CALLING, { scopes: { assigned_leads: true, neighborhoods: true, shared_pool: true } });
    await h.db.query(`insert into ops.team_onboarding (organization_id, membership_id, stage, track) values ($1,$2,'training','sales')`, [h.orgId, trainee.membershipId]);
    await policy(narrow, CALLING, { territories: ['UT/Davis County'] });
    opp = await lead(h.orgId, 1, null);
    theirs = await lead(h.orgId, 2, full.membershipId);
    foreign = await lead(h.org2Id, 3, null);
  }, 60_000);
  afterAll(async () => h?.close());

  it('refuses each capability to a staff member who does not have it, and audits the refusal', async () => {
    for (const [cap, call] of probes) {
      const r = await call(none);
      expect(r.status, cap).toBe(403);
      expect(r.body.code, cap).toBe('dialing_capability');
    }
    expect(await denials(none)).toEqual(probes.map(([cap]) => `${cap}:capability`));
  });

  it('answers the same routes for a staff member who has the capability', async () => {
    for (const [cap, call] of probes) {
      const r = await call(full);
      expect(r.status, `${cap} ${JSON.stringify(r.body)}`).toBe(200);
    }
    expect(await denials(full)).toEqual([]);
  });

  it('owner passes every route; manager every calling one but not proposals (default off)', async () => {
    for (const [cap, call] of probes) expect((await call(owner)).status, cap).toBe(200);
    for (const [cap, call] of probes) expect((await call(manager)).status, cap).toBe(cap === 'send_proposals' ? 403 : 200);
    expect(await denials(manager)).toEqual(['send_proposals:capability']);
  });

  it('staff without a saved policy get the basic preset: calling yes, searches and proposals no', async () => {
    expect((await basic.get('/api/lie/queue')).status).toBe(200);
    expect((await basic.get(`/api/lie/opportunities/${opp}`)).status).toBe(200);
    const s = await basic.post('/api/lie/searches', { name: 'Not allowed', mode: 'free_scrape', territoryMode: 'user_selected', state: 'UT', counties: ['Salt Lake'], cities: ['Sandy'], industries: ['plumbing'], problemFilters: [] });
    expect(s.status).toBe(403);
    expect(s.body.code).toBe('dialing_capability');
    expect((await basic.post(`/api/lie/opportunities/${opp}/questionnaires`, {})).body.code).toBe('dialing_capability');
    expect((await h.db.query(`select count(*)::int n from ops.lie_campaigns where name='Not allowed'`)).rows[0].n).toBe(0);
  });

  it('refuses a lead outside the person’s territory, and a search outside it', async () => {
    const r = await narrow.get(`/api/lie/opportunities/${opp}`);
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('dialing_outside_scope');
    expect((await narrow.get(`/api/lie/opportunities/${opp}/booking`)).body.code).toBe('dialing_outside_scope');
    // Lists with no single lead are not territory-checked.
    expect((await narrow.get('/api/lie/pitches')).status).toBe(200);
    expect(await denials(narrow)).toEqual(['business_intelligence:outside_scope', 'book_appointments:outside_scope']);
  });

  it('keeps another organization’s lead and another caller’s lead at 404, never a dialing 403', async () => {
    for (const s of [full, none, owner]) {
      expect((await s.get(`/api/lie/opportunities/${foreign}`)).status).toBe(404);
      expect((await s.get(`/api/lie/opportunities/${foreign}/booking`)).status).toBe(404);
      expect((await s.post(`/api/lie/opportunities/${foreign}/questionnaires`, {})).status).toBe(404);
    }
    expect((await outsider.get(`/api/lie/opportunities/${opp}`)).status).toBe(404);
    expect((await outsider.get(`/api/lie/opportunities/${opp}/booking`)).status).toBe(404);
    // A staff member without any capability cannot learn that another rep's lead exists.
    expect((await none.get(`/api/lie/opportunities/${theirs}`)).status).toBe(404);
    expect((await full.get(`/api/lie/opportunities/${theirs}`)).status).toBe(200);
  });

  it('neighborhoods: assign_leads within the neighborhoods scope; staff act only on their own neighborhoods', async () => {
    // assign_leads without the neighborhoods scope.
    const r = await noArea.post('/api/lie/neighborhoods', { name: 'No area scope' });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('dialing_scope');
    const n = (await full.post('/api/lie/neighborhoods', { name: 'Full east', state: 'UT', county: 'Salt Lake', industry: 'plumbing' })).body.id;
    const biz = (await h.db.query(`select business_id from ops.lie_opportunities where id=$1`, [opp])).rows[0].business_id;
    // Without the capability: refused before anything changes.
    const denied = await none.post(`/api/lie/neighborhoods/${n}/members`, { businessIds: [biz] });
    expect(denied.status).toBe(404); // not their neighborhood: no oracle, even without the capability
    expect((await basic.post(`/api/lie/neighborhoods/${n}/members`, { businessIds: [biz] })).status).toBe(404);
    // With it, on their own neighborhood: assign, then remove.
    expect((await full.post(`/api/lie/neighborhoods/${n}/members`, { businessIds: [biz] })).body.changed).toBe(1);
    expect((await full.post(`/api/lie/neighborhoods/${n}/members`, { businessIds: [biz], remove: true })).body.changed).toBe(1);
    // The owner may work any neighborhood; another organization still 404.
    expect((await owner.post(`/api/lie/neighborhoods/${n}/members`, { businessIds: [biz] })).status).toBe(200);
    expect((await outsider.post(`/api/lie/neighborhoods/${n}/members`, { businessIds: [biz] })).status).toBe(404);
    // A staff member without assign_leads cannot create one either.
    expect((await basic.post('/api/lie/neighborhoods', { name: 'Basic area' })).body.code).toBe('dialing_capability');
    expect((await h.db.query(`select count(*)::int n from ops.lie_neighborhoods where name in ('No area scope','Basic area')`)).rows[0].n).toBe(0);
    expect((await h.db.query(`select count(*)::int n from ops.lie_neighborhood_members where business_id=$1`, [biz])).rows[0].n).toBe(1);
    // Calling a neighborhood's queue needs the neighborhoods scope.
    expect((await basic.get(`/api/lie/neighborhoods/${n}/queue`)).body.code).toBe('dialing_scope');
    expect((await full.get(`/api/lie/neighborhoods/${n}/queue`)).status).toBe(200);
  });

  it('Lead Pool reads need business intelligence with the shared pool (or neighborhoods) scope', async () => {
    const r = await basic.get('/api/lie/pool');
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('dialing_scope');
    expect((await none.get('/api/lie/pool')).body.code).toBe('dialing_capability');
    expect((await full.get('/api/lie/pool')).status).toBe(200);
    expect((await manager.get('/api/lie/pool')).status).toBe(200);
    expect((await outsider.get('/api/lie/pool')).body.rows.map((x: any) => x.opportunity_id)).toEqual([foreign]);
  });

  it('calling: session start, outcomes and Meeting booked need their capabilities', async () => {
    const start = await none.post('/api/lie/sessions', { size: 1, idempotencyKey: `dial-${Date.now()}-a` });
    expect(start.status).toBe(403);
    expect(start.body.code).toBe('dialing_capability');
    expect((await none.post(`/api/lie/opportunities/${opp}/outcomes`, { idempotencyKey: `dial-${Date.now()}-b`, outcome: 'no_answer' })).body.code).toBe('dialing_capability');
    const booked = { firstName: 'Sam', lastName: 'Rivera', phone: '801-555-0199', service: 'revamp', startsAt: '2026-12-15T17:00:00Z', minutes: 30, idempotencyKey: `dial-${Date.now()}-c` };
    const mb = await none.post(`/api/lie/opportunities/${opp}/meeting-booked`, booked);
    expect(mb.status).toBe(403);
    expect(mb.body.code).toBe('dialing_capability');
    expect((await full.post(`/api/lie/opportunities/${foreign}/meeting-booked`, booked)).status).toBe(404);
    expect((await outsider.post(`/api/lie/opportunities/${opp}/meeting-booked`, booked)).status).toBe(404);
    // Nothing was recorded for the refused calls.
    expect((await h.db.query(`select count(*)::int n from ops.lie_call_attempts where caller_membership_id=$1`, [none.membershipId])).rows[0].n).toBe(0);
    expect((await h.db.query(`select count(*)::int n from ops.lie_call_sessions where caller_membership_id=$1`, [none.membershipId])).rows[0].n).toBe(0);
    // With the capability, an outcome is recorded.
    expect((await full.post(`/api/lie/opportunities/${opp}/outcomes`, { idempotencyKey: `dial-${Date.now()}-d`, outcome: 'no_answer' })).status).toBe(200);
  });

  it('a price quoted below the offer’s opening price is a discount: it needs the capability and stays within the limit', async () => {
    const disc = await h.user('disc@dial-lie.test', 'staff');
    await policy(disc, [...CALLING, 'offer_discounts'], { discountLimitPercent: 10 });
    const leads = new Map<Session, string>([[full, await lead(h.orgId, 60, null)], [disc, await lead(h.orgId, 61, null)], [owner, await lead(h.orgId, 62, null)]]);
    const quote = (s: Session, usd: number) => s.post(`/api/lie/opportunities/${leads.get(s)}/outcomes`, { idempotencyKey: `disc-${++seq}-${Date.now()}`, outcome: 'no_answer', offerKey: 'website_booking_social', priceQuotedUsd: usd });
    // website_booking_social opens at $1,000 in the offer catalog.
    const noCap = await quote(full, 900);
    expect(noCap.status).toBe(403);
    expect(noCap.body.code).toBe('dialing_capability');
    expect((await quote(full, 1000)).status).toBe(200); // the opening price is not a discount
    expect((await quote(disc, 900)).status).toBe(200); // 10%, at the limit
    const over = await quote(disc, 850); // 15%
    expect(over.status).toBe(403);
    expect(over.body.code).toBe('dialing_discount_limit');
    expect((await quote(owner, 500)).status).toBe(200); // the owner has no limit here
    expect(await denials(disc)).toEqual(['offer_discounts:discount_limit']);
  });

  it('refuses an approved rep whose role training is not finished, even with a saved policy', async () => {
    const open = await lead(h.orgId, 4, null);
    for (const call of [() => trainee.get('/api/lie/queue'), () => trainee.get(`/api/lie/opportunities/${open}`), () => trainee.get('/api/lie/pool')]) {
      const r = await call();
      expect(r.status, JSON.stringify(r.body)).toBe(403);
      expect(r.body.code).toBe('dialing_inactive');
    }
    expect((await denials(trainee)).every((d) => d.endsWith(':inactive'))).toBe(true);
  });
});
