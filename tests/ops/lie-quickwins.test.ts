import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, key, type Harness, type Session } from './harness';
import { setPullFetch } from '../../server/ops/lie-pulls';
import { overpassQuery, osmToCandidates } from '../../server/ops/lie-osm';
import { mapsCsvToCandidates, parseCsv } from '../../server/ops/lie-maps-worker';
import { localClaimFound, pitchPrep } from '../../server/ops/lie-pitch-prep';
import { browserAuditClient, offLie } from '../../server/ops/lie-providers';
import { withBrowserAudit } from '../../server/ops/providers';
import { bookingPlatforms, canonCity, qualifyQuickWin, timezoneFor, websitePresence } from '../../server/ops/lie-model';

// Issue #76 (folds in #75) on fixtures: fresh extracts from OpenStreetMap
// (recorded Overpass response, mirror fallback) and the Google Maps scraper
// worker (REST job → CSV), Quick Wins in Arizona with explicit evidence
// states, Pending Approval → Approved Leads → County × Industry folders →
// transactional queue builder, rejection reasons feeding suppression and
// recommendations. No network: every request hits the fixture fetch.

type R = { status: number; body: any };
const ok = (r: R, what = '') => { if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const OVERPASS = readFileSync(join(__dirname, 'fixtures', 'overpass-az-mesa.json'), 'utf8');
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

// The scraper's CSV: Desert Fade (same phone as the OSM record, no website),
// Glow Studio (same phone, has its site), a new no-site detailer, a result
// across the state line (dropped) and a duplicate phone (dropped).
const CSV = [
  'input_id,link,title,category,address,website,phone,review_count,review_rating,latitude,longitude,cid,status,complete_address',
  `1,https://maps.example/1,Desert Fade Barbers,Barber shop,"120 Main St, Mesa, AZ 85201",,(480) 555-0101,87,4.8,33.4152,-111.8315,111,,"{""street"":""120 Main St"",""city"":""Mesa"",""postal_code"":""85201"",""state"":""Arizona""}"`,
  `1,https://maps.example/2,Glow Studio,Beauty salon,"9 Elm, Mesa, AZ",https://glow-studio.example/,480-555-0103,12,4.1,33.4099,-111.8201,222,,"{""city"":""Mesa"",""state"":""AZ""}"`,
  `1,https://maps.example/3,"Shine ""Mobile"" Detail",Car detailing service,"Mesa, AZ",,480-555-0109,3,5,33.40,-111.80,333,,"{""city"":""Mesa"",""state"":""AZ""}"`,
  `1,https://maps.example/4,Border Barber,Barber shop,"Las Vegas, NV",,702-555-0110,1,4,36.1,-115.1,444,,"{""city"":""Las Vegas"",""state"":""NV""}"`,
  `1,https://maps.example/5,Desert Fade Again,Barber shop,"Mesa, AZ",,480.555.0101,1,4,33.41,-111.83,555,,"{""city"":""Mesa"",""state"":""AZ""}"`,
].join('\n');

describe('#76 model: states, Quick Wins, evidence states', () => {
  it('strips any state, ZIP or country from a town and uses each state\'s time zone', () => {
    expect(canonCity('Mesa, AZ 85201, USA')).toBe('Mesa');
    expect(canonCity('Scottsdale Arizona')).toBe('Scottsdale');
    expect(canonCity('Kansas City MO')).toBe('Kansas City');
    expect(canonCity('Indiana, PA')).toBe('Indiana');
    expect(canonCity('Virginia')).toBe('Virginia'); // a town named like a state keeps its name
    expect(canonCity('West Valley City UT 84120')).toBe('West Valley City');
    expect(timezoneFor('AZ')).toBe('America/Phoenix');
    expect(timezoneFor('TX')).toBe('America/Chicago');
    expect(timezoneFor('HI')).toBe('Pacific/Honolulu');
  });
  it('recognises third-party booking platforms and never treats one empty field as confirmed', () => {
    expect(bookingPlatforms('<a href="https://booksy.com/en-us/1">Book</a><iframe src="https://app.squareup.com/appointments/book/x"></iframe>')).toEqual(['square', 'booksy']);
    expect(bookingPlatforms('<a href="https://www.vagaro.com/x">x</a><a href="https://getjobber.com/r">r</a><a href="https://notcalendly.com">n</a>')).toEqual(['vagaro', 'jobber']);
    expect(websitePresence([{ source: 'gmaps', website: null }]).state).toBe('observed');
    expect(websitePresence([{ source: 'gmaps', website: null }, { source: 'google_maps', website: '' }]).state).toBe('observed'); // same directory twice
    expect(websitePresence([{ source: 'osm', website: null }, { source: 'gmaps', website: null }])).toEqual({ state: 'confirmed', sources: ['gmaps', 'osm'] });
    expect(websitePresence([{ source: 'osm', website: null }, { source: 'gmaps', website: 'https://own-site.example/' }]).state).toBe('not_applicable');
    expect(websitePresence([], true).state).toBe('confirmed');
    const f = (recipe: string, basis = 'observed') => ({ recipe, customer_task: recipe, strength: 3, basis, status: 'open' });
    expect(qualifyQuickWin([f('after_hours_route')])).toMatchObject({ status: 'qualified', rule: 'quick_win' });
    expect(qualifyQuickWin([f('no_website', 'hypothesis')]).status).toBe('held');
    expect(qualifyQuickWin([f('mobile_viewport')]).status).toBe('held');
  });
  it('builds a bounded Overpass query and turns the response into extract lines', () => {
    const q = overpassQuery({ state: 'AZ', city: 'Mesa', industries: ['personal_care'] });
    expect(q).toContain('area["ISO3166-2"="US-AZ"]');
    expect(q).toContain('area["name"="Mesa"]');
    expect(q).toContain('nwr["shop"="hairdresser"]["name"](area.a);');
    expect(overpassQuery({ state: 'AZ', radius: { lat: 33.4, lng: -111.8, miles: 5 }, industries: ['tattoo'] })).toContain('(around:8047,33.4,-111.8)');
    const { rows, dropped } = osmToCandidates(JSON.parse(OVERPASS), { state: 'AZ', city: 'Mesa', industries: ['personal_care'] }, new Date('2026-12-13T00:00:00Z'));
    expect(rows.map((r) => r.name)).toEqual(['Desert Fade Barbers', 'Booksy Booked Salon', 'Glow Studio']);
    expect(dropped).toEqual({ brand: 1, duplicate_phone: 1, no_industry: 1 });
    expect(rows[0]).toMatchObject({ source: 'osm', source_id: 'osm:node/9001', release: '2026-12-12', phones: ['+14805550101'], websites: [], address: { locality: 'Mesa', region: 'AZ' } });
    expect(rows[2]).toMatchObject({ source_id: 'osm:way/9003', lat: 33.4099 });
    expect(rows[0].attribution?.[0].license).toBe('ODbL-1.0');
  });
  it('parses the scraper CSV with quotes, keeps listed ratings and drops other states and duplicate phones', () => {
    expect(parseCsv('a,"b ""c""",d\n1,"x,y",3\n')).toEqual([['a', 'b "c"', 'd'], ['1', 'x,y', '3']]);
    const rows = mapsCsvToCandidates(CSV, { state: 'AZ', city: 'Mesa', industries: ['personal_care', 'auto_detailing'] }, new Date('2026-12-13T00:00:00Z'));
    expect(rows.map((r) => r.name)).toEqual(['Desert Fade Barbers', 'Glow Studio', 'Shine "Mobile" Detail']);
    expect(rows[0]).toMatchObject({ source: 'gmaps', source_id: 'gmaps:111', rating: 4.8, review_count: 87, industry: 'personal_care', address: { locality: 'Mesa', region: 'AZ' } });
    expect(rows[2].industry).toBe('auto_detailing');
  });
});

describe('#76 browser audit is a separate worker, gated by flag and URL', () => {
  it('is offered only with the flag on and a worker URL, and keeps only sane values from the worker', async () => {
    const on = { namedFlags: { OPS_FLAG_LIE_BROWSER_AUDIT: true } } as any;
    const off = { namedFlags: {} } as any;
    const url = { OPS_BROWSER_AUDIT_URL: 'http://audit-worker.internal:9000' };
    expect(withBrowserAudit(off, offLie(), fetch, url).browserAudit).toBeUndefined();
    expect(withBrowserAudit(on, offLie(), fetch, {}).browserAudit).toBeUndefined();
    expect(withBrowserAudit(on, offLie(), fetch, url).browserAuditProvider).toBe('worker');
    const seen: Array<{ url: string; auth: string | null; body: string }> = [];
    const fake = (async (u: URL, init: RequestInit) => {
      seen.push({ url: String(u), auth: (init.headers as Record<string, string>).authorization ?? null, body: String(init.body) });
      return new Response(JSON.stringify({ scores: { performance: 0.512, accessibility: 7, seo: 0.9 }, screenshot_url: 'http://not-https.example/x.png', viewport: 'mobile', seconds: 9999 }), { status: 200 });
    }) as unknown as typeof fetch;
    const audit = browserAuditClient('http://audit-worker.internal:9000', 'tok', fake);
    const r = await audit('https://8.8.8.8/');
    expect(seen).toEqual([{ url: 'http://audit-worker.internal:9000/audit', auth: 'Bearer tok', body: JSON.stringify({ url: 'https://8.8.8.8/' }) }]);
    expect(r).toEqual({ scores: { performance: 0.51, accessibility: null, best_practices: null, seo: 0.9 }, screenshotUrl: null, viewport: 'mobile', seconds: 600 });
    // Private destinations are never sent to the worker.
    expect(await audit('http://10.0.0.5/')).toBeNull();
    expect(seen).toHaveLength(1);
  });
});

describe('#76 §6 truthful pitch prep', () => {
  it('builds county-aware lines from the evidence on record and never claims local clients', () => {
    const p = pitchPrep({ name: 'Desert Fade Barbers', industry: 'personal_care', town: 'Mesa', county: 'Maricopa', countyBasis: 'derived', state: 'AZ', mode: 'quick_wins',
      findings: [{ recipe: 'no_website', observed: 'No website on Google Maps and OpenStreetMap.', status: 'open' }] });
    expect(p.intro).toMatch(/^I'm reaching out to independent .+ businesses in Maricopa County\.$/);
    expect(p.noticed).toMatch(/I was researching local .+ and noticed no website on Google Maps and OpenStreetMap\.$/);
    expect(p.county).toMatchObject({ name: 'Maricopa County', basis: 'derived' });
    expect(p.source).toBe('template');
    // Deterministic: same evidence, same key; new evidence, new key.
    expect(pitchPrep({ ...p as any, name: 'Desert Fade Barbers', industry: 'personal_care', town: 'Mesa', county: 'Maricopa', countyBasis: 'derived', state: 'AZ', mode: 'quick_wins', findings: [{ recipe: 'no_website', observed: 'No website on Google Maps and OpenStreetMap.', status: 'open' }] }).evidenceKey).toBe(p.evidenceKey);
    expect(pitchPrep({ name: 'Desert Fade Barbers', industry: 'personal_care', town: 'Mesa', county: 'Maricopa', countyBasis: 'derived', state: 'AZ', mode: null, findings: [] }).evidenceKey).not.toBe(p.evidenceKey);
    // No county and no findings still gives a usable line.
    expect(pitchPrep({ name: 'X', industry: null, town: null, county: null, countyBasis: null, state: null, mode: null, findings: [] })).toMatchObject({ intro: "I'm reaching out to independent local businesses nearby.", noticed: null, county: null });
    for (const bad of ['I help a lot of businesses in Maricopa County', 'We work with many barbers around Mesa', 'Our clients in Gilbert love it'])
      expect(localClaimFound(bad), bad).not.toBeNull();
    for (const good of ["I'm reaching out to independent businesses in Maricopa County", 'I was researching local barbershops and noticed your booking link'])
      expect(localClaimFound(good), good).toBeNull();
  });
});

describeDb('#76 pulls, Quick Wins, approvals and the queue builder', () => {
  let h: Harness;
  let owner: Session, manager: Session, staff: Session, outsider: Session;
  let dir: string;
  const calls: string[] = [];
  let scraperStatus = 'pending';
  const drain = async () => { for (let i = 0; i < 60; i++) { const r = await h.work(); if (!r.done && !r.retried) break; } };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'lie-qw-'));
    process.env.LIE_EXTRACT_DIR = dir;
    process.env.OPS_OVERPASS_URLS = 'https://overpass-a.example/api/interpreter,https://overpass-b.example/api/interpreter';
    process.env.OPS_MAPS_SCRAPER_URL = 'http://maps-scraper.internal:8080';
    process.env.OPS_LIE_PULL_COOLDOWN_MINUTES = '10';
    setPullFetch((async (input: string | URL, init?: RequestInit) => {
      const u = String(input);
      calls.push(`${init?.method ?? 'GET'} ${u}`);
      if (u.startsWith('https://overpass-a.example')) return new Response('rate limited', { status: 429 });
      if (u.startsWith('https://overpass-b.example')) return new Response(OVERPASS, { status: 200, headers: { 'content-type': 'application/json' } });
      if (u === 'http://maps-scraper.internal:8080/api/v1/jobs' && init?.method === 'POST') return json({ id: 'job-42' }, 201);
      if (u === 'http://maps-scraper.internal:8080/api/v1/jobs/job-42') return json({ id: 'job-42', status: scraperStatus });
      if (u === 'http://maps-scraper.internal:8080/api/v1/jobs/job-42/download') return new Response(CSV, { status: 200, headers: { 'content-type': 'text/csv' } });
      return new Response('not found', { status: 404 });
    }) as typeof fetch);
    h = await harness({ OPS_FLAG_LIE_OSM_PULL: 'true', OPS_FLAG_LIE_MAPS_PULL: 'true' });
    // Glow Studio's site has no form or booking link; the Booksy salon books online.
    h.providers.state.lie.pages.set('https://glow-studio.example/', { finalUrl: 'https://glow-studio.example/', outcome: 'ok', status: 200, frameAllowed: true,
      html: '<html><head><meta name="viewport" content="width=device-width"></head><body><h1>Glow Studio</h1><p>Call 480-555-0103. Open 9am-6pm.</p></body></html>' });
    h.providers.state.lie.pages.set('https://booked-salon.example/', { finalUrl: 'https://booked-salon.example/', outcome: 'ok', status: 200, frameAllowed: true,
      html: '<html><head><meta name="viewport" content="x"></head><body><a href="tel:+14805550102">Call</a><a href="https://booksy.com/en-us/555">Book now</a><p>Service areas: Mesa</p><p>Upload photos</p></body></html>' });
    owner = await h.user('owner@qw.test', 'owner');
    manager = await h.user('manager@qw.test', 'manager');
    staff = await h.user('staff@qw.test', 'staff');
    outsider = await h.user('owner@other-qw.test', 'owner', { orgId: h.org2Id });
  }, 120_000);
  afterAll(async () => {
    setPullFetch(undefined);
    for (const k of ['LIE_EXTRACT_DIR', 'OPS_OVERPASS_URLS', 'OPS_MAPS_SCRAPER_URL', 'OPS_LIE_PULL_COOLDOWN_MINUTES']) delete process.env[k];
    await h?.close(); rmSync(dir, { recursive: true, force: true });
  });

  let osmFile = '', mapsFile = '';
  it('pulls an OpenStreetMap extract through the mirror list, gated by role and cooldown', async () => {
    const body = { source: 'osm', state: 'AZ', city: 'Mesa', industries: ['personal_care'] };
    expect((await staff.post('/api/lie/extracts/pull', body)).status).toBe(403);
    expect((await manager.post('/api/lie/extracts/pull', { ...body, source: 'gmaps' })).status).toBe(403); // Maps scraping is owner-only
    const p = ok(await manager.post('/api/lie/extracts/pull', body), 'osm pull');
    expect((await manager.post('/api/lie/extracts/pull', body)).body.code).toBe('cooldown');
    await drain();
    const v = ok(await manager.get(`/api/lie/extracts/pulls/${p.id}`));
    expect(v).toMatchObject({ status: 'completed', records: 3, with_phone: 3, with_website: 2, mirror: 'overpass-b.example' });
    expect(calls.filter((c) => c.includes('overpass-a.example'))).toHaveLength(2); // retried, then fell back
    osmFile = v.file;
    expect(readdirSync(dir)).toEqual([osmFile]); // temp file renamed away
    const cat = ok(await owner.get('/api/lie/catalog'));
    expect(cat.extracts.find((e: any) => e.file === osmFile)).toMatchObject({ source: 'osm', records: 3 });
    expect(cat.providers.find((x: any) => x.key === 'osm_extract').state).toBe('pull_on');
    expect(cat.places.AZ).toMatchObject({ timezone: 'America/Phoenix', seeded: true });
    expect(cat.places.AZ.counties.Maricopa).toContain('Mesa');
    expect(Object.keys(cat.places)).toHaveLength(51);
    expect((await outsider.get(`/api/lie/extracts/pulls/${p.id}`)).status).toBe(404);
  });

  it('pulls from the Google Maps scraper worker: creates the job, polls, downloads', async () => {
    const p = ok(await owner.post('/api/lie/extracts/pull', { source: 'gmaps', state: 'AZ', city: 'Mesa', industries: ['personal_care', 'auto_detailing'] }), 'maps pull');
    await drain();
    expect(ok(await owner.get(`/api/lie/extracts/pulls/${p.id}`)).status).toBe('running');
    expect(calls).toContain('POST http://maps-scraper.internal:8080/api/v1/jobs');
    // The next poll is a minute out; let it come due.
    scraperStatus = 'ok';
    await h.db.query(`update ops.outbox_jobs set run_after=now() where kind='lie.extract_pull' and status='pending'`);
    await drain();
    const v = ok(await owner.get(`/api/lie/extracts/pulls/${p.id}`));
    expect(v).toMatchObject({ status: 'completed', records: 3, with_phone: 3, with_website: 1 });
    mapsFile = v.file;
    expect(mapsFile).toMatch(/^az-mesa-gmaps-\d{12}\.ndjson$/);
  });

  let campaignId = '';
  it('Quick Wins: a no-website lead is observed from one source and confirmed by a second; booking platforms count as booking', async () => {
    campaignId = ok(await owner.post('/api/lie/searches', { name: 'Mesa quick wins', mode: 'quick_wins', territoryMode: 'user_selected', state: 'AZ', counties: ['Maricopa'], cities: [], industries: ['personal_care', 'auto_detailing'], problemFilters: [] }), 'campaign').id;
    const r1 = ok(await owner.post(`/api/lie/searches/${campaignId}/runs`, { file: osmFile, target: 20, idempotencyKey: key(), limits: { pages: 50, pages_per_business: 1 } })).id;
    await drain();
    const stage = async (run: string) => Object.fromEntries((await h.db.query(`select b.name, c.stage, c.reason from ops.lie_candidates c join ops.lie_businesses b on b.id=c.business_id where c.run_id=$1`, [run])).rows.map((x: any) => [x.name, `${x.stage}:${x.reason}`]));
    expect(await stage(r1)).toEqual({
      'Desert Fade Barbers': 'held:website_observed_needs_verification', // one directory: not proof
      'Booksy Booked Salon': 'held:no_quick_win_gap',                    // books online through Booksy
      'Glow Studio': 'qualified:quick_win',                              // no form or booking route
    });
    const r2 = ok(await owner.post(`/api/lie/searches/${campaignId}/runs`, { file: mapsFile, target: 20, idempotencyKey: key(), limits: { pages: 50, pages_per_business: 1 } })).id;
    await drain();
    const s2 = await stage(r2);
    expect(s2['Desert Fade Barbers']).toBe('qualified:quick_win');        // OSM + Google Maps agree: confirmed
    expect(s2['Glow Studio']).toBe('duplicate:additional_branch_of_known_business'); // a second address of the same phone
    expect(s2['Shine "Mobile" Detail']).toBe('held:website_observed_needs_verification');
    const biz = (await h.db.query(`select id, timezone, hq_county, state from ops.lie_businesses where name='Desert Fade Barbers'`)).rows[0];
    expect(biz).toMatchObject({ timezone: 'America/Phoenix', hq_county: 'Maricopa', state: 'AZ' });
    const ev = (await h.db.query(`select check_key, state, detail from ops.lie_evidence where business_id=$1 and kind='check' order by checked_at`, [biz.id])).rows;
    expect(ev.filter((e: any) => e.check_key === 'website_presence').map((e: any) => e.state)).toEqual(['observed', 'confirmed']);
    expect(ev.find((e: any) => e.check_key === 'listed_rating').detail).toMatchObject({ rating: 4.8, review_count: 87, source: 'gmaps' });
    const finding = (await h.db.query(`select observed, basis from ops.lie_findings where business_id=$1 and recipe='no_website'`, [biz.id])).rows[0];
    expect(finding.observed).toMatch(/^Google Maps and OpenStreetMap list this business with a phone number and no website/);
    // The browser audit is off: no worker was asked and nothing was invented.
    expect((await h.db.query(`select count(*)::int as n from ops.lie_evidence where kind in ('lighthouse','screenshot')`)).rows[0].n).toBe(0);
  });

  it('approvals: pending leads are not callable; reject needs a reason; do-not-contact suppresses; folders and the queue builder use approved leads only', async () => {
    const pend = ok(await owner.get('/api/lie/approvals'));
    expect(pend.cards.map((c: any) => c.name).sort()).toEqual(['Desert Fade Barbers', 'Glow Studio']);
    const glow = pend.cards.find((c: any) => c.name === 'Glow Studio');
    expect(glow.checks.online_booking).toMatchObject({ state: 'observed', present: false });
    expect(glow.checks.mobile_viewport.present).toBe(true);
    expect(glow.timezone).toBe('America/Phoenix');
    expect(ok(await owner.get('/api/lie/queue'))).toHaveLength(0);
    expect(ok(await owner.get('/api/lie/approved/folders')).totals).toEqual({ approved: 0, callable: 0 });

    expect((await owner.post(`/api/lie/approvals/${glow.id}`, { decision: 'reject' })).status).toBe(400);
    expect((await outsider.post(`/api/lie/approvals/${glow.id}`, { decision: 'approve' })).status).toBe(404);
    ok(await owner.post(`/api/lie/approvals/${glow.id}`, { decision: 'reject', reason: 'do_not_contact', note: 'Owner asked not to be called' }));
    const sup = (await h.db.query(`select s.reason, s.source from ops.lie_suppressions s join ops.lie_businesses b on b.id=s.business_id where b.name='Glow Studio'`)).rows;
    expect(sup).toEqual([{ reason: 'Owner asked not to be called', source: 'approval' }]);

    const fade = pend.cards.find((c: any) => c.name === 'Desert Fade Barbers');
    ok(await owner.post(`/api/lie/approvals/${fade.id}`, { decision: 'approve' }));
    expect(ok(await owner.get('/api/lie/approvals')).total).toBe(0);
    expect(ok(await owner.get('/api/lie/approvals?status=rejected')).cards[0].approval).toMatchObject({ status: 'rejected', reason: 'do_not_contact' });

    const f = ok(await owner.get('/api/lie/approved/folders'));
    expect(f.folders).toHaveLength(1);
    expect(f.folders[0]).toMatchObject({ county: 'Maricopa', state: 'AZ', label: 'Maricopa County, AZ', approved: 1, callable: 1 });
    expect(f.folders[0].groups[0]).toMatchObject({ industry: 'personal_care', callable: 1 });

    // Approving did not start anything; building the queue does, in one step.
    expect((await h.db.query(`select count(*)::int as n from ops.lie_call_sessions`)).rows[0].n).toBe(0);
    const k = key();
    const s = ok(await owner.post('/api/lie/approved/queue', { groups: [{ county: 'Maricopa', industry: 'personal_care', count: 5 }], idempotencyKey: k }), 'queue');
    expect(s).toMatchObject({ size: 1, replayed: false });
    expect(ok(await owner.post('/api/lie/approved/queue', { groups: [{ county: 'Maricopa', industry: 'personal_care', count: 5 }], idempotencyKey: k })).replayed).toBe(true);
    // A second caller cannot take the leased lead.
    expect((await manager.post('/api/lie/approved/queue', { groups: [{ county: 'Maricopa', industry: 'personal_care', count: 5 }], idempotencyKey: key() })).body.code).toBe('empty');
    expect((await owner.post('/api/lie/approved/queue', { opportunityIds: [glow.id], idempotencyKey: key() })).body.code).toBe('not_eligible'); // rejected
  });

  it('call detail carries the prepared lines; a pitch that claims local clients is refused', async () => {
    const id = (await h.db.query(`select o.id from ops.lie_opportunities o join ops.lie_businesses b on b.id=o.business_id where b.name='Desert Fade Barbers'`)).rows[0].id;
    const d = ok(await owner.get(`/api/lie/opportunities/${id}`), 'detail');
    expect(d.prep.intro).toMatch(/in Maricopa County\.$/);
    expect(d.prep.rule).toMatch(/Never claim existing local clients/);
    const p = ok(await owner.get('/api/lie/pitches'))[0];
    const body = { ...p.body, opener_line: 'Hi, I help a lot of businesses in {county} with their websites.' };
    const r = await owner.post(`/api/lie/pitches/${p.id}/versions`, { body, expectedVersion: p.current_version });
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toMatch(/claims local clients/);
    ok(await owner.post(`/api/lie/pitches/${p.id}/versions`, { body: { ...p.body, opener_line: "Hi, I'm reaching out to independent businesses in {county}." }, expectedVersion: p.current_version }), 'truthful pitch saves');
  });

  it('recommends counties with reasons and ranked Quick Wins industries from saved records only', async () => {
    const r = ok(await owner.get('/api/lie/recommend?mode=quick_wins&state=AZ'));
    expect(r).toMatchObject({ state: 'AZ', timezone: 'America/Phoenix', defaultCount: 20, counts: [10, 20, 50, 100, 300] });
    const mar = r.counties.find((c: any) => c.county === 'Maricopa');
    expect(mar.exploratory).toBe(true); // two reviewed leads is thin evidence
    expect(mar.reasons.join(' ')).toMatch(/1 of 2 reviewed leads approved/);
    expect(r.industries.length).toBeLessThanOrEqual(10);
    expect(r.industries[0].key).toBe('personal_care');
    const fb = ok(await owner.get('/api/lie/approvals/feedback'));
    expect(fb[0]).toMatchObject({ county: 'Maricopa', industry: 'personal_care', decided: 2, approved: 1, top_reason: { key: 'do_not_contact' } });
  });
});
