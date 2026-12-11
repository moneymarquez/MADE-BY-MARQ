import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, key, type Harness, type Session } from './harness';
import { commissionLines, ruleOn, type PaymentRow } from '../../server/ops/commission-calc';
import { canMove, recruitmentFunnel } from '../../server/ops/recruitment';
import { outsideHours, speedToLead } from '../../server/ops/analytics-calc';
import { domainCandidates, websiteVerdict } from '../../server/ops/lie-website';
import { inRadius, milesBetween } from '../../server/ops/places';
import { offLie } from '../../server/ops/lie-providers';
import { localDay, addDays } from '../../server/ops/analytics-period';
// @ts-expect-error plain ES module script without types (owner-run importer)
import { parseByCounty, parseGazetteer, placeName } from '../../scripts/lie/census_places.mjs';

// Run 2 workstream I (MB-4.6, 4.10, 5.5, 8.9, 13.15): city and radius
// search, "confirmed no website" evidence, speed-to-lead stages, the
// recruitment pipeline, referral commissions and compensation records.
// Fixtures only: no provider is live, nothing is sent or paid.

type R = { status: number; body: any };
const ok = (r: R, what = '') => { if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

describe('WS-I pure rules', () => {
  const pay = (id: string, clientId: string, amountMinor: number, day: string, first = false, kind: 'payment' | 'refund' = 'payment', installmentId = id): PaymentRow =>
    ({ id, clientId, kind, amountMinor, installmentId, day, occurredAt: `${day}T12:00:00.000Z`, firstPaymentOfClient: first });

  it('commission rules: version in effect by day, percentage with refunds, flat once', () => {
    const rules = [
      { version: 1, kind: 'percentage' as const, percentBp: 1000, flatMinor: null, effectiveFrom: '2026-01-01' },
      { version: 2, kind: 'percentage' as const, percentBp: 1500, flatMinor: null, effectiveFrom: '2026-06-01' },
    ];
    expect(ruleOn(rules, '2025-12-31')).toBeNull();
    expect(ruleOn(rules, '2026-05-31')!.version).toBe(1);
    expect(ruleOn(rules, '2026-06-01')!.version).toBe(2);
    // The refund (on b's installment) reverses what b earned at 15%.
    const lines = commissionLines([pay('a', 'c1', 100_000, '2026-03-01', true), pay('b', 'c1', 100_000, '2026-07-01'), pay('r', 'c1', -20_001, '2026-07-02', false, 'refund', 'b'), pay('z', 'c1', 5_000, '2025-12-01')], rules);
    expect(lines.map((l) => [l.paymentId, l.commissionMinor, l.ruleVersion])).toEqual([['a', 10_000, 1], ['b', 15_000, 2], ['r', -3_000, 2]]);
    const flat = commissionLines([pay('a', 'c1', 100_000, '2026-03-01', true), pay('b', 'c1', 50_000, '2026-04-01'), pay('r', 'c1', -100_000, '2026-04-02', false, 'refund')],
      [{ version: 1, kind: 'flat', percentBp: null, flatMinor: 25_000, effectiveFrom: '2026-01-01' }]);
    // A refund of a later payment leaves the flat commission alone; WS-M: a
    // refund of the first payment itself reverses it (see ws-m-money).
    expect(flat.map((l) => l.commissionMinor)).toEqual([25_000]);
  });

  it('recruitment moves and funnel with time in stage', () => {
    expect(canMove('applied', 'screened')).toBe(true);
    expect(canMove('applied', 'interviewed')).toBe(false);
    expect(canMove('offered', 'declined')).toBe(true);
    expect(canMove('hired', 'declined')).toBe(false);
    const t = (h: number) => new Date(Date.UTC(2026, 11, 1, h));
    const f = recruitmentFunnel(
      [{ id: 'a', source: 'referral', role: 'Sales', stage: 'hired' }, { id: 'b', source: 'job_board', role: 'Sales', stage: 'declined' }, { id: 'c', source: 'job_board', role: 'Sales', stage: 'applied' }],
      [
        { candidateId: 'a', from: null, to: 'applied', at: t(0) }, { candidateId: 'a', from: 'applied', to: 'screened', at: t(10) }, { candidateId: 'a', from: 'screened', to: 'interviewed', at: t(20) },
        { candidateId: 'a', from: 'interviewed', to: 'offered', at: t(22) }, { candidateId: 'a', from: 'offered', to: 'hired', at: t(23) },
        { candidateId: 'b', from: null, to: 'applied', at: t(0) }, { candidateId: 'b', from: 'applied', to: 'screened', at: t(4) }, { candidateId: 'b', from: 'screened', to: 'declined', at: t(5) },
        { candidateId: 'c', from: null, to: 'applied', at: t(1) },
      ]);
    expect(f.stages.map((s) => s.candidates)).toEqual([3, 2, 1, 1, 1]);
    expect(f.stages[1].fromPrevious).toMatchObject({ count: 2, denominator: 3, rate: 66.7 });
    expect(f.timeInStage.find((s) => s.stage === 'applied')).toMatchObject({ completedStays: 2, medianHours: 7 });
    expect(f.hireRate.rate).toBe(33.3);
    expect(f.declined).toBe(1);
  });

  it('speed to lead: missed, after hours, booking rate, quality and stage medians', () => {
    const t0 = new Date('2026-12-01T17:00:00Z');
    const at = (s: number) => new Date(+t0 + s * 1000);
    const s = speedToLead([
      { channel: 'website_quiz', createdAt: t0, inCrmAt: at(1), notifiedAt: at(1), firstAttemptAt: at(120), bookedAt: at(3600), quality: 'qualified', afterHours: false },
      { channel: 'website_quiz', createdAt: t0, inCrmAt: at(1), notifiedAt: at(1), firstAttemptAt: at(900), bookedAt: null, quality: 'disqualified', afterHours: true },
      { channel: 'website_quiz', createdAt: t0, inCrmAt: at(1), notifiedAt: null, firstAttemptAt: null, bookedAt: null, quality: 'unknown', afterHours: true },
    ]);
    const g = s.byChannel[0];
    expect(g).toMatchObject({ leads: 3, missed: 2, afterHours: 2, missedAfterHours: 2, booked: 1 });
    expect(g.bookingRate).toMatchObject({ count: 1, denominator: 3 });
    expect(g.quality).toMatchObject({ qualified: 1, disqualified: 1, unknown: 1 });
    expect(g.quality.rate.rate).toBe(50);
    expect(g.stages).toEqual({ receivedToCrm: 1, crmToNotified: 0, notifiedToResponse: 509, responseToBooking: 3480 });
    const rules = { timezone: 'America/Denver', dayStart: 9 * 60, dayEnd: 17 * 60, days: [1, 2, 3, 4, 5] };
    expect(outsideHours('2026-12-01T17:00:00Z', rules)).toBe(false); // Tue 10:00 Denver
    expect(outsideHours('2026-12-02T02:00:00Z', rules)).toBe(true); // Tue 19:00 Denver
    expect(outsideHours('2026-12-05T17:00:00Z', rules)).toBe(true); // Saturday
  });

  it('website verdict, domain candidates, distances and the Census importer', () => {
    expect(websiteVerdict(null, []).state).toBe('none_found');
    expect(websiteVerdict('https://x.example', []).state).toBe('has_site');
    const v = websiteVerdict('https://x.example', [
      { kind: 'rep_confirmation', result: 'has_website', source: 'rep', url: null, observed_at: '2026-12-01T00:00:00Z' },
      { kind: 'dead_site_check', result: 'no_website', source: 'check', url: null, observed_at: '2026-12-02T00:00:00Z' },
      { kind: 'provider_observation', result: 'inconclusive', source: 'p', url: null, observed_at: '2026-12-03T00:00:00Z' },
    ]);
    expect(v).toMatchObject({ state: 'confirmed_none', listedSiteDead: true });
    expect(v.basis!.kind).toBe('dead_site_check');
    expect(domainCandidates('Acme Rooter LLC', 'Sandy')).toEqual(['acmerooter.com', 'acmerootersandy.com', 'acmerooter.net']);
    expect(milesBetween({ lat: 40.5649, lng: -111.8389 }, { lat: 40.2338, lng: -111.6585 })).toBeGreaterThan(24);
    expect(inRadius({ lat: 40.5649, lng: -111.8389, miles: 5 }, { lat: 40.57, lon: -111.86 })).toBe(true);
    expect(inRadius({ lat: 40.5649, lng: -111.8389, miles: 5 }, { lat: undefined })).toBe(false);
    expect(placeName('Provo city')).toBe('Provo');
    expect(placeName('Kearns CDP')).toBe('Kearns');
    const counties = parseByCounty('STATE|STATEFP|COUNTYFP|COUNTYNAME|PLACEFP|PLACENS|PLACENAME|TYPE|CLASSFP|FUNCSTAT\nUT|49|049|Utah County|62470|02411501|Provo city|INCORPORATED PLACE|C1|A\n');
    expect(counties.get('4962470')).toBe('Utah');
    const gaz = 'USPS\tGEOID\tANSICODE\tNAME\tLSAD\tFUNCSTAT\tALAND\tAWATER\tALAND_SQMI\tAWATER_SQMI\tINTPTLAT\tINTPTLONG\nUT\t4962470\t02411501\tProvo city\t25\tA\t1\t1\t1\t1\t40.245\t-111.645\nFL\t1271000\t1\tTampa city\t25\tA\t1\t1\t1\t1\t27.97\t-82.47\nUT\tbad\t1\tNowhere\t25\tA\t1\t1\t1\t1\tx\ty\n';
    const out = parseGazetteer(gaz, { counties, vintage: '2023', states: ['UT'] });
    expect(out).toEqual([{ state: 'UT', county: 'Utah', name: 'Provo', lat: 40.245, lng: -111.645, geoid: '4962470', source: 'census_gazetteer', vintage: '2023' }]);
  });
});

const BASIC_CAPS = { business_intelligence: true, client_showcase: true, approved_pitches: true, book_appointments: true, log_follow_ups: true, create_lead_searches: false, assign_leads: false, send_proposals: false, offer_discounts: false };
const cand = (n: number, city: string, lat: number | null, lon: number | null) => ({
  source: 'overture', release: '2026-11-18.0', source_id: `wsi-${n}`, region: 'UT', name: `Wsi ${n} Plumbing`, industry: 'plumbing', categories: ['plumber'],
  confidence: 0.95, operating_status: 'open', brand: null, websites: [], phones: [`+1801555${String(3000 + n).slice(-4)}`], socials: [],
  address: { freeform: `${n} State St`, locality: city, postcode: '84000', region: 'US-UT', country: 'US' }, ...(lat !== null ? { lat, lon } : {}),
  attribution: [{ dataset: 'Overture', license: 'CDLA-Permissive-2.0', property: '', update_time: '2026-11-11T00:00:00Z' }],
});
const PLACES = [
  { state: 'UT', county: 'Utah', name: 'Provo', lat: 40.2338, lng: -111.6585, source: 'census_gazetteer', vintage: '2023' },
  { state: 'UT', county: 'Utah', name: 'Orem', lat: 40.2969, lng: -111.6946, source: 'census_gazetteer', vintage: '2023' },
  { state: 'UT', county: 'Salt Lake', name: 'Sandy', lat: 40.5649, lng: -111.8389, source: 'census_gazetteer', vintage: '2023' },
];

describeDb('WS-I: outreach, speed to lead, recruitment, commissions, compensation', () => {
  let h: Harness;
  let owner: Session, owner2: Session, manager: Session, staff: Session, limited: Session, outsider: Session, plain: Session;
  let dir: string;
  let placesPath: string;
  const drain = async () => { for (let i = 0; i < 40; i++) { const r = await h.work(); if (!r.done && !r.retried) break; } };
  const audits = async (action: string, outcome = 'succeeded') => (await h.db.query(`select actor_id, subject_id, metadata from ops.audit_events where action=$1 and outcome=$2 order by occurred_at, id`, [action, outcome])).rows;
  const policy = async (s: Session, caps: Partial<typeof BASIC_CAPS>, territories: string[] = []) => {
    await owner.stepUp();
    ok(await owner.put(`/api/team/dialing/${s.membershipId}`, {
      expectedVersion: 0, scopes: { assigned_leads: true, neighborhoods: false, shared_pool: true }, dailyCallGoal: 20,
      capabilities: { ...BASIC_CAPS, ...caps }, discountLimitPercent: null, territories, industries: [], campaignIds: [], clientIds: [],
    }), 'dialing policy');
  };
  let n = 0;
  const lead = async (by: Session = manager, extra: Record<string, unknown> = {}) => {
    n += 1;
    return ok(await by.post('/api/leads', { businessName: `WSI Co ${n}`, contactName: `Pat ${n}`, contactEmail: `pat${n}@wsi-${n}.example`, ...extra }), 'lead') as { id: string };
  };
  /** A converted lead with ledger payments (amounts in cents; negative = refund). */
  const paidClient = async (amounts: number[]) => {
    const l = await lead();
    const conv = ok(await manager.post(`/api/leads/${l.id}/convert`, {}), 'convert');
    const q = async (sql: string, params: unknown[]) => (await h.db.query(sql, params)).rows[0]?.id as string;
    const base = [h.orgId, conv.clientId, conv.engagementId];
    const pv = await q(`insert into ops.proposal_versions (organization_id, client_id, engagement_id, version, status, currency, line_items, total_minor, scope, content_hash, approved_hash, accepted_hash, accepted_at, created_by)
                        values ($1,$2,$3,1,'accepted','usd','[]',100000,'WSI scope','h1','h1','h1',now(),$4) returning id`, [...base, owner.membershipId]);
    const ag = await q(`insert into ops.agreement_versions (organization_id, client_id, engagement_id, proposal_version_id, version, status, template_ref, template_version, parties, content_hash, provider, provider_account, environment, client_signed_at, countersigned_at, countersigned_by, created_by)
                        values ($1,$2,$3,$4,1,'countersigned','tpl','1','[]','h2','fixture','fixture','fixture',now(),now(),$5,$5) returning id`, [...base, pv, owner.membershipId]);
    const sc = await q(`insert into ops.billing_schedules (organization_id, client_id, engagement_id, agreement_version_id, currency, total_minor, merchant_account, livemode) values ($1,$2,$3,$4,'usd',100000,'acct_fixture',false) returning id`, [...base, ag]);
    const inst = await q(`insert into ops.billing_installments (organization_id, schedule_id, sequence, amount_minor, currency, due_at, status, paid_at, livemode) values ($1,$2,1,100000,'usd',now(),'paid',now(),false) returning id`, [h.orgId, sc]);
    let i = 0;
    for (const a of amounts) {
      i += 1;
      await h.db.query(`insert into ops.ledger_entries (organization_id, kind, amount_minor, currency, livemode, subject_type, subject_id, dedupe_key, occurred_at) values ($1,$2,$3,'usd',false,'billing_installment',$4,$5, now() - make_interval(mins => $6))`,
        [h.orgId, a < 0 ? 'refund' : 'payment', a, inst, `wsi-${inst}-${i}`, 60 - i]);
    }
    return { leadId: l.id, clientId: conv.clientId as string };
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'wsi-'));
    process.env.LIE_EXTRACT_DIR = dir;
    placesPath = join(dir, 'places.ndjson');
    writeFileSync(placesPath, PLACES.map((p) => JSON.stringify(p)).join('\n'));
    writeFileSync(join(dir, 'ut.ndjson'), [cand(1, 'Sandy', 40.57, -111.86), cand(2, 'Sandy', 40.56, -111.85), cand(3, 'Provo', 40.24, -111.66), cand(4, 'Sandy', null, null)].map((r) => JSON.stringify(r)).join('\n'));
    h = await harness();
    owner = await h.user('owner@wsi.test', 'owner');
    owner2 = await h.user('owner2@wsi.test', 'owner');
    manager = await h.user('manager@wsi.test', 'manager');
    staff = await h.user('staff@wsi.test', 'staff');
    limited = await h.user('limited@wsi.test', 'staff');
    outsider = await h.user('owner@other-wsi.test', 'owner', { orgId: h.org2Id });
    await policy(staff, { create_lead_searches: true });
    await policy(limited, { create_lead_searches: true }, ['UT/Utah County']);
  }, 120_000);
  afterAll(async () => { delete process.env.OPS_PLACES_FILE; delete process.env.LIE_EXTRACT_DIR; await h?.close(); rmSync(dir, { recursive: true, force: true }); });

  it('places: seed list without the Census file; coordinates and counties with it', async () => {
    delete process.env.OPS_PLACES_FILE;
    process.env.OPS_PLACES_FILE = join(dir, 'missing.ndjson');
    const seed = ok(await staff.get('/api/lie/places?state=UT&q=san'));
    expect(seed.source).toBe('seed_list');
    expect(seed.coordinates).toBe(false);
    expect(seed.places.map((p: any) => p.name)).toContain('Sandy');
    process.env.OPS_PLACES_FILE = placesPath;
    const file = ok(await staff.get('/api/lie/places?state=UT&q=prov'));
    expect(file).toMatchObject({ source: 'census_file', vintage: '2023', coordinates: true });
    expect(file.places[0]).toMatchObject({ name: 'Provo', county: 'Utah', lat: 40.2338 });
    expect((await h.app.inject({ method: 'GET', url: '/api/lie/places' })).statusCode).toBe(401);
  });

  it('radius search runs through discovery; outside the circle or without coordinates is out of scope', async () => {
    process.env.OPS_PLACES_FILE = join(dir, 'missing.ndjson');
    const c = ok(await staff.post('/api/lie/searches', { name: 'Sandy 5 miles', mode: 'free_scrape', territoryMode: 'user_selected', state: 'UT', counties: [], cities: [], industries: ['plumbing'], problemFilters: [],
      radius: { lat: 40.5649, lng: -111.8389, miles: 5, label: 'Sandy' } }), 'radius campaign');
    const stored = (await h.db.query(`select radius, counties from ops.lie_campaigns where id=$1`, [c.id])).rows[0];
    expect(stored.radius).toMatchObject({ lat: 40.5649, miles: 5 });
    expect(stored.counties).toEqual([]);
    const run = ok(await staff.post(`/api/lie/searches/${c.id}/runs`, { file: 'ut.ndjson', target: 10, idempotencyKey: key() }), 'run');
    await drain();
    const v = ok(await staff.get(`/api/lie/runs/${run.id}`));
    expect(v.stage_counts.scanned).toBe(4);
    expect(v.stage_counts.outside_radius).toBe(2); // Provo, and the record with no coordinates
    expect(v.stage_counts.out_of_scope).toBe(2);
    const audit = (await audits('lie.campaign_create')).find((a: any) => a.subject_id === c.id);
    expect(audit.metadata.radius).toMatchObject({ miles: 5 });
    // Bad radius → 400; over 100 miles → 400.
    expect((await staff.post('/api/lie/searches', { name: 'x', mode: 'free_scrape', territoryMode: 'user_selected', state: 'UT', counties: [], cities: [], industries: ['plumbing'], problemFilters: [], radius: { lat: 40, lng: -111, miles: 500 } })).status).toBe(400);
  });

  it('radius search respects dialing territories (derived counties with place coordinates)', async () => {
    const body = (lat: number, lng: number) => ({ name: 'r', mode: 'free_scrape', territoryMode: 'user_selected', state: 'UT', counties: [], cities: [], industries: ['plumbing'], problemFilters: [], radius: { lat, lng, miles: 5 } });
    // Seed only: no coordinates, so the search is state-wide and a county-limited caller is refused.
    process.env.OPS_PLACES_FILE = join(dir, 'missing.ndjson');
    expect((await limited.post('/api/lie/searches', body(40.2338, -111.6585))).status).toBe(403);
    process.env.OPS_PLACES_FILE = placesPath;
    const inside = ok(await limited.post('/api/lie/searches', body(40.2338, -111.6585)), 'Provo radius');
    expect((await h.db.query(`select counties from ops.lie_campaigns where id=$1`, [inside.id])).rows[0].counties).toEqual(['Utah']);
    expect((await limited.post('/api/lie/searches', body(40.5649, -111.8389))).status).toBe(403);
    // Staff without "Create lead searches" cannot start a radius search at all.
    plain = await h.user('plain@wsi.test', 'staff');
    expect((await plain.post('/api/lie/searches', body(40.2338, -111.6585))).status).toBe(403);
  });

  it('confirmed no website: rep confirmation, dead-site check, website research; research off refuses', async () => {
    const p = ok(await owner.post('/api/lie/prospects', { name: 'Acme Rooter', phone: '801-555-7001', city: 'Sandy', state: 'UT', industry: 'plumbing' }), 'prospect');
    const dead = ok(await owner.post('/api/lie/prospects', { name: 'Gone Plumbing', phone: '801-555-7002', website: 'https://goneplumbing.example/', city: 'Sandy', state: 'UT', industry: 'plumbing' }), 'prospect 2');
    expect(ok(await staff.get(`/api/lie/businesses/${p.businessId}/website-evidence`)).verdict.state).toBe('none_found');
    // A business with no listed website has nothing to dead-check.
    expect((await owner.post(`/api/lie/businesses/${p.businessId}/website-check`, {})).status).toBe(400);
    // Dead-site check through the fixture research provider (page missing → not found).
    const d = ok(await owner.post(`/api/lie/businesses/${dead.businessId}/website-check`, {}));
    expect(d).toMatchObject({ result: 'no_website', outcome: 'not_found' });
    const ev = ok(await owner.get(`/api/lie/businesses/${dead.businessId}/website-evidence`));
    expect(ev.verdict).toMatchObject({ state: 'confirmed_none', listedSiteDead: true });
    expect(ev.items[0]).toMatchObject({ kind: 'dead_site_check', url: 'https://goneplumbing.example/' });
    // Website research: a candidate domain loads with the business's name → has a website.
    h.providers.state.lie.pages.set('https://acmerooter.com/', { finalUrl: 'https://acmerooter.com/', outcome: 'ok', status: 200, html: '<title>Acme Rooter</title><p>Acme Rooter of Sandy</p>' });
    const r = ok(await owner.post(`/api/lie/businesses/${p.businessId}/website-research`, {}));
    expect(r).toMatchObject({ result: 'has_website', url: 'https://acmerooter.com/' });
    expect(ok(await owner.get(`/api/lie/businesses/${p.businessId}/website-evidence`)).verdict.state).toBe('has_site');
    // The rep then hears it is gone: newest decisive evidence wins, with source and date.
    ok(await staff.post(`/api/lie/businesses/${p.businessId}/website-evidence`, { result: 'no_website', note: 'Owner said the site lapsed in 2025.' }));
    const after = ok(await staff.get(`/api/lie/businesses/${p.businessId}/website-evidence`));
    expect(after.verdict.state).toBe('confirmed_none');
    expect(after.verdict.basis).toMatchObject({ kind: 'rep_confirmation', source: 'Told to the rep on a call' });
    expect(after.items.length).toBe(2);
    expect((await audits('lie.website_confirmation')).at(-1).actor_id).toBe(staff.membershipId);
    // Append-only.
    await expect(h.db.query(`update ops.lie_website_checks set result='has_website'`)).rejects.toThrow(/append-only/);
    // Research off: refused, nothing recorded.
    const saved = h.providers.lie;
    (h.providers as any).lie = offLie();
    try {
      const off = await owner.post(`/api/lie/businesses/${p.businessId}/website-research`, {});
      expect(off.status).toBe(409);
      expect(off.body.code).toBe('research_off');
    } finally { (h.providers as any).lie = saved; }
    expect(ok(await owner.get(`/api/lie/businesses/${p.businessId}/website-evidence`)).items.length).toBe(2);
    // Staff without "Create lead searches" cannot run checks; another org sees nothing.
    expect((await plain.post(`/api/lie/businesses/${dead.businessId}/website-check`, {})).status).toBe(403);
    expect((await outsider.get(`/api/lie/businesses/${p.businessId}/website-evidence`)).status).toBe(404);
    expect((await outsider.post(`/api/lie/businesses/${p.businessId}/website-evidence`, { result: 'no_website' })).status).toBe(404);
    expect((await staff.post(`/api/lie/businesses/${p.businessId}/website-evidence`, { result: 'maybe' })).status).toBe(400);
  });

  it('speed to lead: notification records, contact attempt, stages per lead, Analytics figures', async () => {
    const l = await lead();
    const notes = (await h.db.query(`select membership_id from ops.lead_notifications where lead_id=$1`, [l.id])).rows.map((r: any) => r.membership_id).sort();
    expect(notes).toEqual([owner.membershipId, owner2.membershipId, manager.membershipId].sort());
    const mine = ok(await manager.get('/api/lead-notifications'));
    const note = mine.find((x: any) => x.lead_id === l.id);
    expect(note.read_at).toBeNull();
    ok(await manager.post(`/api/lead-notifications/${note.id}/read`, {}));
    expect((await owner.post(`/api/lead-notifications/${note.id}/read`, {})).status).toBe(404); // not theirs
    expect((await staff.get('/api/lead-notifications')).status).toBe(403);
    // Record contact attempt (the lead screen button uses this API).
    ok(await manager.post(`/api/leads/${l.id}/contact-attempts`, { channel: 'phone', note: 'Left a voicemail' }));
    const s = ok(await manager.get(`/api/leads/${l.id}/speed`));
    expect(s.stages.map((x: any) => x.key)).toEqual(['received', 'in_crm', 'notified', 'response', 'booking']);
    expect(s.stages[2].detail).toMatch(/3 people/);
    expect(s.stages[3].at).toBeTruthy();
    expect(s.stages[4].at).toBeNull();
    expect(s.missed).toBe(false);
    expect((await staff.get(`/api/leads/${l.id}/speed`)).status).toBe(403);
    expect((await outsider.get(`/api/leads/${l.id}/speed`)).status).toBe(404);
    expect((await audits('lead.speed_view', 'denied')).length).toBeGreaterThan(0);
    // A disqualified lead counts as poor quality.
    const bad = await lead();
    ok(await manager.post(`/api/leads/${bad.id}/disqualify`, { reason: 'Not a business' }));
    const a = ok(await manager.get('/api/analytics/agency'));
    const ch = a.speedToLead.byChannel.find((g: any) => g.channel === 'manual');
    expect(ch).toBeTruthy();
    expect(ch.quality.disqualified).toBeGreaterThanOrEqual(1);
    expect(ch.stages.crmToNotified).toBe(0);
    expect(ch.missed).toBeGreaterThanOrEqual(1);
    expect(typeof ch.afterHours).toBe('number');
    expect(a.speedToLead.overall.bookingRate.denominator_name).toBe('leads received');
  });

  it('recruitment: pipeline moves, interviews (no calendar), analytics; owner/manager only', async () => {
    const c = ok(await manager.post('/api/recruitment/candidates', { fullName: 'Jordan Reyes', email: 'jordan@cand.example', role: 'Sales representative', source: 'referral' }));
    const d = ok(await manager.post('/api/recruitment/candidates', { fullName: 'Casey Lin', role: 'Sales representative', source: 'job_board' }));
    expect((await manager.post(`/api/recruitment/candidates/${c.id}/move`, { to: 'interviewed', expectedVersion: 1 })).status).toBe(400);
    ok(await manager.post(`/api/recruitment/candidates/${c.id}/move`, { to: 'screened', expectedVersion: 1 }));
    expect((await manager.post(`/api/recruitment/candidates/${c.id}/move`, { to: 'interviewed', expectedVersion: 1 })).status).toBe(409);
    const iv = ok(await manager.post(`/api/recruitment/candidates/${c.id}/interviews`, { scheduledAt: new Date(Date.now() - 3_600_000).toISOString(), minutes: 30, format: 'video', interviewerId: owner.membershipId }));
    expect(iv.calendarInvitation).toBe('not_sent');
    expect(h.providers.state.sentEmails.filter((e) => /interview/i.test(e.subject)).length).toBe(0);
    expect((await manager.post(`/api/recruitment/candidates/${c.id}/interviews`, { scheduledAt: new Date().toISOString(), minutes: 30, format: 'video', interviewerId: outsider.membershipId })).status).toBe(400);
    ok(await manager.patch(`/api/recruitment/interviews/${iv.id}`, { status: 'completed', expectedVersion: 1 }));
    ok(await manager.post(`/api/recruitment/candidates/${c.id}/move`, { to: 'interviewed', expectedVersion: 2 }));
    ok(await manager.post(`/api/recruitment/candidates/${c.id}/move`, { to: 'offered', expectedVersion: 3 }));
    ok(await owner.post(`/api/recruitment/candidates/${c.id}/move`, { to: 'hired', expectedVersion: 4 }));
    expect((await manager.post(`/api/recruitment/candidates/${d.id}/move`, { to: 'declined', expectedVersion: 1 })).status).toBe(400); // reason required
    ok(await manager.post(`/api/recruitment/candidates/${d.id}/move`, { to: 'declined', reason: 'Not available weekdays', expectedVersion: 1 }));
    const an = ok(await manager.get('/api/recruitment/analytics'));
    expect(an.applied).toBe(2);
    expect(an.stages.map((s: any) => s.candidates)).toEqual([2, 1, 1, 1, 1]);
    expect(an.hired).toBe(1);
    expect(an.interviews).toMatchObject({ scheduled: 1, completed: 1 });
    expect(an.bySource.map((x: any) => x.key).sort()).toEqual(['job_board', 'referral']);
    expect((await staff.get('/api/recruitment/candidates')).status).toBe(403);
    expect((await staff.get('/api/recruitment/analytics')).status).toBe(403);
    expect((await audits('recruitment.view', 'denied')).length).toBeGreaterThan(0);
    expect((await outsider.post(`/api/recruitment/candidates/${d.id}/archive`, {})).status).toBe(404);
    ok(await manager.post(`/api/recruitment/candidates/${d.id}/archive`, {}));
    expect((await h.db.query(`select email, note, archived_at from ops.recruitment_candidates where id=$1`, [d.id])).rows[0]).toMatchObject({ email: null, note: null });
    expect((await audits('recruitment.candidate_move')).length).toBe(5);
    const ch = ok(await manager.get('/api/lie/outreach/channels/recruitment?days=30'));
    expect(ch.metrics.find((m: any) => m.key === 'applied').value).toBe(2);
  });

  it('referral partners, versioned commission rules, earned from ledger payments, payouts; compensation and CAC', async () => {
    const since = addDays(localDay(new Date(), 'America/Denver'), -40);
    const pct = ok(await manager.post('/api/referrals/partners', { name: 'Wasatch Accountants', kind: 'partner', email: 'hello@wasatch.example' }));
    const flat = ok(await manager.post('/api/referrals/partners', { name: 'Happy Client Co', kind: 'client_referrer' }));
    expect((await manager.post('/api/referrals/partners', { name: 'wasatch accountants', kind: 'partner' })).status).toBe(409);
    // Rules: owner only, step-up, versioned.
    expect((await manager.post(`/api/referrals/partners/${pct.id}/rules`, { kind: 'percentage', percent: 10, effectiveFrom: since, expectedVersion: 0 })).status).toBe(403);
    h.clock.advance(11 * 60_000); // past the 10-minute step-up window
    const stale = await owner2.post(`/api/referrals/partners/${pct.id}/rules`, { kind: 'percentage', percent: 10, effectiveFrom: since, expectedVersion: 0 });
    expect(stale.status).toBe(401);
    expect(stale.body.code).toBe('step_up_required');
    await owner.stepUp();
    expect(ok(await owner.post(`/api/referrals/partners/${pct.id}/rules`, { kind: 'percentage', percent: 10, effectiveFrom: since, expectedVersion: 0 })).version).toBe(1);
    expect((await owner.post(`/api/referrals/partners/${pct.id}/rules`, { kind: 'percentage', percent: 12, effectiveFrom: since, expectedVersion: 0 })).status).toBe(409);
    ok(await owner.post(`/api/referrals/partners/${flat.id}/rules`, { kind: 'flat', flatMinor: 25_000, effectiveFrom: since, expectedVersion: 0 }));
    expect((await audits('referral.commission_rule_set')).length).toBe(2);
    await expect(h.db.query(`delete from ops.commission_rules`)).rejects.toThrow(/append-only/);
    // Attribution: a lead (later converted) and a client.
    const a = await paidClient([100_000, -20_000]);
    const b = await paidClient([100_000, 50_000]);
    ok(await manager.post('/api/referrals/attributions', { partnerId: pct.id, leadId: a.leadId }));
    expect((await manager.post('/api/referrals/attributions', { partnerId: flat.id, clientId: a.clientId })).status).toBe(409);
    ok(await manager.post('/api/referrals/attributions', { partnerId: flat.id, clientId: b.clientId }));
    expect((await outsider.post('/api/referrals/attributions', { partnerId: pct.id, clientId: b.clientId })).status).toBe(404);
    // Earned: 10% of 100,000 − 10% of 20,000 = 8,000; flat 25,000 once.
    const sp = ok(await owner.get(`/api/referrals/partners/${pct.id}/statement`));
    expect(sp).toMatchObject({ earnedMinor: 8_000, paidMinor: 0, owedMinor: 8_000, periodEarnedMinor: 8_000 });
    expect(sp.lines.map((l: any) => l.commissionMinor)).toEqual([10_000, -2_000]);
    expect(ok(await owner.get(`/api/referrals/partners/${flat.id}/statement`)).earnedMinor).toBe(25_000);
    expect((await manager.get(`/api/referrals/partners/${pct.id}/statement`)).status).toBe(403);
    expect((await outsider.get(`/api/referrals/partners/${pct.id}/statement`)).status).toBe(404);
    // Managers see partners but never rules.
    const asMgr = ok(await manager.get('/api/referrals/partners'));
    expect(asMgr.partners.every((p: any) => p.rule === null && p.rules === null)).toBe(true);
    expect(ok(await owner.get('/api/referrals/partners')).partners.find((p: any) => p.id === pct.id).rule.describe).toBe('10% of each payment');
    // Payout record (no money moves).
    const today = localDay(new Date(), 'America/Denver');
    expect((await manager.post('/api/commission-payouts', { partnerId: pct.id, amountMinor: 5_000, paidOn: today })).status).toBe(403);
    expect((await owner.post('/api/commission-payouts', { partnerId: pct.id, amountMinor: 5_000, paidOn: addDays(today, 3) })).status).toBe(400);
    const po = ok(await owner.post('/api/commission-payouts', { partnerId: pct.id, amountMinor: 5_000, paidOn: today, reference: 'Check 1001' }));
    expect(po.executed).toBe(false);
    expect(ok(await owner.get(`/api/referrals/partners/${pct.id}/statement`))).toMatchObject({ paidMinor: 5_000, owedMinor: 3_000 });
    // Compensation: owner-only plan with step-up; the person reads their own.
    expect((await manager.post(`/api/compensation/${staff.membershipId}/plans`, { baseKind: 'monthly', baseMinor: 400_000, commissionPercent: 5, effectiveFrom: since, expectedVersion: 0 })).status).toBe(403);
    expect((await owner2.post(`/api/compensation/${staff.membershipId}/plans`, { baseKind: 'monthly', baseMinor: 400_000, commissionPercent: 5, effectiveFrom: since, expectedVersion: 0 })).body.code).toBe('step_up_required');
    expect((await owner.post(`/api/compensation/${staff.membershipId}/plans`, { baseKind: 'monthly', baseMinor: null, commissionPercent: 5, effectiveFrom: since, expectedVersion: 0 })).status).toBe(400);
    expect(ok(await owner.post(`/api/compensation/${staff.membershipId}/plans`, { baseKind: 'monthly', baseMinor: 400_000, commissionPercent: 5, effectiveFrom: since, expectedVersion: 0 })).version).toBe(1);
    expect((await audits('compensation.plan_set')).at(-1).metadata).toMatchObject({ commission_percent_bp: 500, base_minor: 400_000 });
    const c = await paidClient([60_000]);
    expect((await manager.post('/api/referrals/attributions', { membershipId: staff.membershipId, clientId: c.clientId })).status).toBe(403);
    ok(await owner.post('/api/referrals/attributions', { membershipId: staff.membershipId, clientId: c.clientId }));
    const mine = ok(await staff.get(`/api/compensation/${staff.membershipId}/statement`));
    expect(mine).toMatchObject({ earnedMinor: 3_000, creditedClients: 1 });
    expect(ok(await staff.get(`/api/compensation/${staff.membershipId}`)).current).toMatchObject({ base_kind: 'monthly', commission_percent_bp: 500 });
    expect((await staff.get(`/api/compensation/${limited.membershipId}`)).status).toBe(403);
    expect((await manager.get(`/api/compensation/${staff.membershipId}`)).status).toBe(403);
    expect((await outsider.get(`/api/compensation/${staff.membershipId}`)).status).toBe(404);
    expect((await staff.get('/api/compensation')).status).toBe(403);
    expect(ok(await owner.get('/api/compensation')).find((p: any) => p.id === staff.membershipId).commission_percent_bp).toBe(500);
    // Attributions credited to team members are hidden from managers.
    expect(ok(await manager.get('/api/referrals/attributions')).every((x: any) => x.membership_id === null)).toBe(true);
    // CAC: (no expenses) commissions earned in the period ÷ new paying clients.
    const ag = ok(await owner.get('/api/analytics/agency'));
    expect(ag.revenue.commissionsMinor).toBe(8_000 + 25_000 + 3_000);
    expect(ag.revenue.cac.value).toBe(Math.round(36_000 / ag.revenue.newPayingClients));
    expect(ok(await manager.get('/api/analytics/agency')).revenue.commissionsMinor).toBeNull();
    // Voids: owner step-up, audited.
    ok(await owner.post(`/api/commission-payouts/${po.id}/void`, { reason: 'Entered twice' }));
    expect(ok(await owner.get(`/api/referrals/partners/${pct.id}/statement`)).paidMinor).toBe(0);
    const att = ok(await owner.get('/api/referrals/attributions')).find((x: any) => x.partner_id === flat.id);
    ok(await owner.post(`/api/referrals/attributions/${att.id}/void`, { reason: 'Wrong partner' }));
    expect(ok(await owner.get(`/api/referrals/partners/${flat.id}/statement`)).earnedMinor).toBe(0);
    expect((await audits('referral.attribution_void')).length).toBe(1);
    const ch = ok(await manager.get('/api/lie/outreach/channels/referrals?days=30'));
    expect(ch.metrics.find((m: any) => m.key === 'partners').value).toBe(2);
  });
});
