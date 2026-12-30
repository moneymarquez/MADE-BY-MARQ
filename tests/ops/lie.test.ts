import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, key, type Harness, type Session } from './harness';

// LIE end to end on fixtures: discovery run (interrupt/resume, shortfall,
// duplicate branch, suppression, source failure, sparse-data exception),
// call session (gatekeeper, decline, callback across time zones,
// interested), booking with the three actions, questionnaire builder and
// guest form, artifacts with lineage, handoff exactly once, scoreboard
// counts against saved events, and access isolation. No network, no
// outreach: fetches hit the fixture page map; email stays a draft.

type R = { status: number; body: any };
const ok = (r: R, what = '') => { if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

// §13 dialing permissions are enforced on the LIE routes. A staff member
// without a saved policy gets the basic preset (no lead searches, no
// proposals), so the owner gives the test caller an explicit policy through
// the real API (fresh step-up, versioned), exactly as in production.
const BASIC_CAPS = { business_intelligence: true, client_showcase: true, approved_pitches: true, book_appointments: true, log_follow_ups: true, create_lead_searches: false, assign_leads: false, send_proposals: false, offer_discounts: false };
async function grantDialing(owner: Session, staff: Session, extra: Partial<typeof BASIC_CAPS>) {
  await owner.stepUp();
  const r = await owner.put(`/api/team/dialing/${staff.membershipId}`, {
    expectedVersion: 0, scopes: { assigned_leads: true, neighborhoods: false, shared_pool: false }, dailyCallGoal: 20,
    capabilities: { ...BASIC_CAPS, ...extra }, discountLimitPercent: null, territories: [], industries: [], campaignIds: [], clientIds: [],
  });
  if (r.status !== 200) throw new Error(`dialing policy → ${r.status} ${JSON.stringify(r.body)}`);
}

const BARE = (n: number) => `<html><head><title>Biz ${n}</title></head><body><h1>Plumbing</h1><p>Call 801-555-${String(1000 + n).slice(-4)} today.</p></body></html>`;
const GOOD = '<html><head><meta name="viewport" content="width=device-width"></head><body><a href="tel:+18015550000">Call</a><form></form><p>Service areas: Sandy</p><p>Upload photos</p></body></html>';
const rec = (n: number, extra: Record<string, unknown> = {}) => ({
  source: 'overture', release: '2026-11-18.0', source_id: `src-${n}`, region: 'Salt Lake County, UT', name: `Biz ${n} Plumbing`, industry: 'plumbing', categories: ['plumber'],
  confidence: 0.95, operating_status: 'open', brand: null, websites: [`https://biz${n}.example/`], phones: [`+1801555${String(1000 + n).slice(-4)}`], socials: [],
  address: { freeform: `${n} Main St`, locality: 'Sandy', postcode: '84070', region: 'US-UT', country: 'US' }, lon: -111.86, lat: 40.57,
  attribution: [{ dataset: 'Overture', license: 'CDLA-Permissive-2.0', property: '', update_time: '2026-11-11T00:00:00Z' }], ...extra,
});

/** Tomorrow's date (YYYY-MM-DD) in a time zone, so dated fixtures never expire. */
const tomorrowIn = (timeZone: string, days = 1) => {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date()).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

describeDb('Lead Intelligence Engine', () => {
  let h: Harness;
  let owner: Session, caller: Session, staff2: Session, outsider: Session;
  let dir: string;
  let campaignId: string;
  let runId: string;
  const drain = async () => { for (let i = 0; i < 40; i++) { const r = await h.work(); if (!r.done && !r.retried) break; } };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'lie-'));
    process.env.LIE_EXTRACT_DIR = dir;
    const rows = [];
    for (let n = 1; n <= 24; n++) rows.push(rec(n));
    rows.push(rec(25, { brand: 'Big Franchise' }));                    // held: corporate
    rows.push(rec(26, { operating_status: 'permanently_closed' }));    // rejected
    rows.push(rec(27, { websites: [] }));                              // held: empty website field is not evidence
    rows.push(rec(28, { websites: ['https://good.example/'] }));       // no issues → held
    rows.push(rec(29, { websites: ['https://down.example/'] }));       // outage → retry, no finding
    rows.push(rec(30, { source_id: 'src-30', address: { freeform: '9 Other Rd', locality: 'Sandy', postcode: '84070' }, websites: ['https://biz1.example/'] })); // 2nd branch of biz1
    rows.push(rec(31, { industry: 'hvac' }));                          // out of scope (industry)
    rows.push(rec(32, { websites: ['https://sparse.example/'] }));     // one strong issue only
    writeFileSync(join(dir, 'slc-fixture.ndjson'), rows.map((r) => JSON.stringify(r)).join('\n'));
    writeFileSync(join(dir, 'tiny.ndjson'), [rec(1), rec(28, { websites: ['https://good.example/'] })].map((r) => JSON.stringify(r)).join('\n'));
    h = await harness();
    for (let n = 1; n <= 24; n++) h.providers.state.lie.pages.set(`https://biz${n}.example/`, { finalUrl: `https://biz${n}.example/`, outcome: 'ok', status: 200, html: BARE(n), frameAllowed: n % 2 === 0 });
    h.providers.state.lie.pages.set('https://good.example/', { finalUrl: 'https://good.example/', outcome: 'ok', status: 200, html: GOOD, frameAllowed: true });
    h.providers.state.lie.pages.set('https://down.example/', { finalUrl: 'https://down.example/', outcome: 'timeout' });
    h.providers.state.lie.pages.set('https://sparse.example/', { finalUrl: 'https://sparse.example/', outcome: 'ok', status: 200,
      html: '<html><head><meta name="viewport" content="x"></head><body><a href="tel:+18015551032">Call</a><form></form><p>Service areas: Sandy. Upload photos. To receive submissions, enable form handling in Netlify.</p></body></html>' });
    owner = await h.user('owner@example.test', 'owner');
    caller = await h.user('christopher@example.test', 'staff');
    staff2 = await h.user('other.caller@example.test', 'staff');
    outsider = await h.user('outsider@example.test', 'owner', { orgId: h.org2Id });
    await grantDialing(owner, caller, { create_lead_searches: true, send_proposals: true });
  });
  afterAll(async () => { await h?.close(); rmSync(dir, { recursive: true, force: true }); delete process.env.LIE_EXTRACT_DIR; });

  it('shows the catalog with expected offers, checkable problems and truthful provider states', async () => {
    const c = ok(await caller.get('/api/lie/catalog'));
    expect(c.modes).toEqual(['free_scrape', 'high_demand', 'growth_signals', 'quick_wins']);
    const plumbing = c.industries.find((i: any) => i.key === 'plumbing');
    expect(plumbing.expected_offer).toBe('Growth launch');
    expect(plumbing.common_problems.length).toBeGreaterThan(1);
    expect(c.offers.every((o: any) => o.fallback === undefined)).toBe(true);
    expect(c.providers.find((p: any) => p.key === 'web_research').state).toBe('fixture');
    expect(c.providers.find((p: any) => p.key === 'registrar_lookup').state).toBe('not_configured');
    expect(c.extracts.map((e: any) => e.file).sort()).toEqual(['slc-fixture.ndjson', 'tiny.ndjson']);
    expect(c.places.UT.counties['Salt Lake']).toContain('Sandy');
  });

  it('requires a dated sourced signal for High Demand', async () => {
    const r = await caller.post('/api/lie/searches', { name: 'Hail', mode: 'high_demand', territoryMode: 'user_selected', state: 'UT', counties: [], cities: [], industries: ['roofing'], problemFilters: [] });
    expect(r.status).toBe(400);
    const r2 = await caller.post('/api/lie/searches', { name: 'Hail', mode: 'high_demand', territoryMode: 'user_selected', state: 'UT', counties: [], cities: [], industries: ['roofing'], problemFilters: [],
      signal: { date: '2026-12-01', description: 'Severe thunderstorm warning', source_url: 'https://www.weather.gov/slc/', kind: 'weather_warning' } });
    expect(r2.status).toBe(200);
  });

  it('runs a bounded discovery job, interrupted and resumed, without duplicates', async () => {
    campaignId = ok(await caller.post('/api/lie/searches', { name: 'Sandy plumbers', mode: 'free_scrape', territoryMode: 'user_selected', state: 'UT', counties: ['Salt Lake'], cities: ['Sandy'], industries: ['plumbing'], problemFilters: [] })).id;
    const k = key();
    runId = ok(await caller.post(`/api/lie/searches/${campaignId}/runs`, { file: 'slc-fixture.ndjson', target: 300, idempotencyKey: k, limits: { per_page: 8, pages: 500, pages_per_business: 1 } })).id;
    expect(ok(await caller.post(`/api/lie/searches/${campaignId}/runs`, { file: 'slc-fixture.ndjson', target: 300, idempotencyKey: k })).replayed).toBe(true);
    // One step, then interrupt.
    await h.work();
    ok(await caller.post(`/api/lie/runs/${runId}/pause`, {}));
    await drain();
    let v = ok(await caller.get(`/api/lie/runs/${runId}`));
    expect(v.status).toBe('paused');
    expect(v.progress.offset).toBe(8);
    expect(v.qualified.length).toBeGreaterThan(0); // streamed while running
    ok(await caller.post(`/api/lie/runs/${runId}/resume`, {}));
    await drain();
    v = ok(await caller.get(`/api/lie/runs/${runId}`));
    // A genuine shortfall: the pool ran out before 300; nothing was padded.
    expect(v.status).toBe('shortfall');
    expect(v.shortfall_reason).toMatch(/No duplicates or weak leads/);
    const cands = (await h.db.query(`select source_id, stage, reason from ops.lie_candidates where run_id=$1`, [runId])).rows;
    expect(new Set(cands.map((c: any) => c.source_id)).size).toBe(cands.length);
    const by = (id: string) => cands.find((c: any) => c.source_id === id);
    expect(by('src-25')).toMatchObject({ stage: 'held', reason: 'corporate_or_franchise_brand' });
    expect(by('src-26')).toMatchObject({ stage: 'rejected', reason: 'permanently_closed' });
    expect(by('src-27')).toMatchObject({ stage: 'held', reason: 'website_observed_needs_verification' });
    expect(by('src-28')).toMatchObject({ stage: 'held', reason: 'no_verified_issue' });
    expect(by('src-29').stage).toBe('retry');
    expect(by('src-30')).toMatchObject({ stage: 'duplicate', reason: 'additional_branch_of_known_business' });
    expect(by('src-31')).toBeUndefined(); // out of scope, counted only
    expect(by('src-32')).toMatchObject({ stage: 'held', reason: 'fewer_than_three_independent_issues' });
    expect(v.stage_counts.qualified).toBe(24);
    // #76: new leads wait in Pending Approval and are not callable until approved.
    expect(ok(await caller.get('/api/lie/queue'))).toHaveLength(0);
    const pend = ok(await caller.get('/api/lie/approvals?limit=200'));
    expect(pend.total).toBe(24);
    expect(pend.cards[0].checks.site_reachable.state).toBe('observed');
    for (const c of pend.cards) ok(await caller.post(`/api/lie/approvals/${c.id}`, { decision: 'approve' }));
    expect(ok(await caller.get('/api/lie/approvals')).total).toBe(0);
    expect(v.stage_counts.out_of_scope).toBe(1);
    expect(v.usage.pages).toBeGreaterThanOrEqual(26);
    // The outage produced no finding.
    const down = (await h.db.query(`select count(*)::int as n from ops.lie_findings f join ops.lie_businesses b on b.id=f.business_id where b.website_domain='down.example'`)).rows[0].n;
    expect(down).toBe(0);
    // Two branches, one business.
    const br = (await h.db.query(`select count(*)::int as n from ops.lie_branches r join ops.lie_businesses b on b.id=r.business_id where b.website_domain='biz1.example'`)).rows[0].n;
    expect(br).toBe(2);
    // Attribution and release travel with the run.
    expect(v.source_release).toBe('2026-11-18.0');
    expect(v.source_attribution[0].license).toBe('CDLA-Permissive-2.0');
  });

  it('stops at the page ceiling and reports partial completion', async () => {
    const c2 = ok(await caller.post('/api/lie/searches', { name: 'Ceiling', mode: 'free_scrape', territoryMode: 'user_selected', state: 'UT', counties: [], cities: [], industries: ['plumbing'], problemFilters: [] })).id;
    const r = ok(await caller.post(`/api/lie/searches/${c2}/runs`, { file: 'slc-fixture.ndjson', idempotencyKey: key(), limits: { per_page: 50, pages: 3, pages_per_business: 1 } })).id;
    await drain();
    const v = ok(await caller.get(`/api/lie/runs/${r}`));
    expect(v.status).toBe('paused');
    expect(v.last_error).toBe('page ceiling reached');
    expect(v.usage.pages).toBe(3);
  });

  it('qualifies a sparse business only by an explicit strong-issue exception', async () => {
    const b = (await h.db.query(`select id from ops.lie_businesses where website_domain='sparse.example'`)).rows[0];
    const f = ok(await caller.get(`/api/lie/businesses/${b.id}`)).findings.find((x: any) => x.recipe === 'form_setup_copy');
    expect((await caller.post(`/api/lie/businesses/${b.id}/qualify-exception`, { campaignId, findingId: f.id, rationale: 'too short' })).status).toBe(400);
    const q = ok(await caller.post(`/api/lie/businesses/${b.id}/qualify-exception`, { campaignId, findingId: f.id, rationale: 'Customers see setup text on the only request form; worth one call.' }));
    expect(q.rule).toBe('single_issue_exception');
  });

  let sessionId: string;
  let leads: string[];
  it('starts a 20-lead session with a snapshotted order and saves drafts per lead', async () => {
    const r = ok(await caller.post('/api/lie/sessions', { size: 20, campaignId, idempotencyKey: key() }));
    sessionId = r.id;
    const s = ok(await caller.get(`/api/lie/sessions/${sessionId}`));
    expect(s.total).toBe(20);
    expect(s.position).toBe(0);
    leads = s.leads.map((l: any) => l.id);
    // Another caller cannot take these leads into their own session.
    const other = await staff2.post('/api/lie/sessions', { opportunityIds: [leads[0]], idempotencyKey: key() });
    expect(other.status).toBe(409);
    // Drafts are stored per lead: a draft for lead 1 never shows on lead 2.
    ok(await caller.put(`/api/lie/sessions/${sessionId}/drafts/${leads[0]}`, { notes: 'Spoke to Pam at the desk', panel: 'findings' }));
    const s2 = ok(await caller.get(`/api/lie/sessions/${sessionId}`));
    expect(s2.drafts[leads[0]].notes).toBe('Spoke to Pam at the desk');
    expect(s2.drafts[leads[1]]).toBeUndefined();
    const card = ok(await caller.get(`/api/lie/opportunities/${leads[0]}`));
    expect(card.header.contact_type).toBe('business_line');
    expect(card.header.phone_display).toMatch(/^\(801\) 555-/);
    expect(card.pinned.why_call).toBeTruthy();
    expect(card.findings.length).toBeGreaterThanOrEqual(3);
    expect(card.findings[0].strength).toBeGreaterThanOrEqual(card.findings[card.findings.length - 1].strength);
    expect(card.profile.profile_match).toBe('unknown');
    expect(card.maps_search_url).toMatch(/^https:\/\/www\.google\.com\/maps\/search\//);
    expect(['allowed', 'blocked_or_unknown']).toContain(card.website.embed);
  });

  let pitchVersionId: string;
  it('edits a versioned pitch while keeping the version actually used', async () => {
    const p = ok(await caller.get('/api/lie/pitches'));
    expect(p.map((x: any) => x.key)).toEqual(['permission_first', 'customer_path', 'demand_growth', 'mil_pitch']);
    const t = p[0];
    expect(t.body.roadmap).toHaveLength(6);
    const v = ok(await caller.post(`/api/lie/pitches/${t.id}/versions`, { body: { ...t.body, opener_line: "Hey, it's Christopher with Made by Marq. Cold call — thirty seconds?" }, expectedVersion: 1 }));
    expect(v.version).toBe(2);
    expect((await caller.post(`/api/lie/pitches/${t.id}/versions`, { body: t.body, expectedVersion: 1 })).status).toBe(409);
    pitchVersionId = v.versionId;
    const variant = ok(await caller.post('/api/lie/pitches', { name: 'My short opener', fromTemplateId: t.id }));
    expect((await staff2.get('/api/lie/pitches')).body.some((x: any) => x.id === variant.id)).toBe(false);
  });

  it('lists the Mil pitch with its written script and keeps the script through an edit', async () => {
    const mil = ok(await caller.get('/api/lie/pitches')).find((x: any) => x.key === 'mil_pitch');
    expect(mil.name).toBe('Mil pitch');
    expect(mil.body.opener_line).toMatch(/^Hey, what's up, man\? Is this \{company\}\?/);
    expect(mil.body.script.map((s: any) => s.when)).toEqual(['If they say yes', 'If they agree', "Once they've received it", 'If they ask how much', "If they're fully booked"]);
    expect(mil.body.script[3].say).toContain('$500 package');
    expect(mil.body.notes).toEqual(["Only mention an existing mockup when you've actually created one."]);
    expect(mil.body.roadmap).toHaveLength(6);
    const script = mil.body.script.map((s: any, i: number) => (i === 1 ? { ...s, say: 'Perfect. Is this the best number to text it to?' } : s));
    const v = ok(await caller.post(`/api/lie/pitches/${mil.id}/versions`, { body: { ...mil.body, script }, expectedVersion: mil.current_version }));
    const after = ok(await caller.get('/api/lie/pitches')).find((x: any) => x.key === 'mil_pitch');
    expect(after.current_version).toBe(v.version);
    expect(after.body.script[1].say).toBe('Perfect. Is this the best number to text it to?');
    expect(after.body.script).toHaveLength(5);
    // The truthfulness check covers script lines too, and unknown keys are refused.
    const claim = mil.body.script.map((s: any, i: number) => (i === 0 ? { ...s, say: 'We work with a lot of barbers in Mesa already.' } : s));
    expect((await caller.post(`/api/lie/pitches/${mil.id}/versions`, { body: { ...after.body, script: claim }, expectedVersion: after.current_version })).status).toBe(400);
    expect((await caller.post(`/api/lie/pitches/${mil.id}/versions`, { body: { ...after.body, extra: 1 }, expectedVersion: after.current_version })).status).toBe(400);
  });

  it('records outcomes atomically and advances on the displayed lead', async () => {
    // Lead 1: front desk, callback tomorrow 9:30 in the prospect's zone (Eastern).
    const k1 = key();
    const r1 = ok(await caller.post(`/api/lie/opportunities/${leads[0]}/outcomes`, { idempotencyKey: k1, sessionId, outcome: 'front_desk', pitchVersionId,
      callback: { reason: 'Owner is on a job; call back', localDateTime: `${tomorrowIn('America/New_York')}T09:30`, timezone: 'America/New_York', askFor: 'Dave (owner)' }, notes: 'Pam said Dave decides' }));
    expect(r1.next).toBe(leads[1]);
    expect(ok(await caller.post(`/api/lie/opportunities/${leads[0]}/outcomes`, { idempotencyKey: k1, sessionId, outcome: 'front_desk' })).replayed).toBe(true);
    const fu = (await h.db.query(`select * from ops.lie_follow_ups where opportunity_id=$1`, [leads[0]])).rows[0];
    expect(fu.due_at.toLocaleString('sv-SE', { timeZone: 'America/New_York' })).toBe(`${tomorrowIn('America/New_York')} 09:30:00`);
    expect(fu.ask_for).toBe('Dave (owner)');
    const s = ok(await caller.get(`/api/lie/sessions/${sessionId}`));
    expect(s.position).toBe(1);
    expect(s.drafts[leads[0]]).toBeUndefined();
    // Lead 2: declined needs stage + reason; one save advances.
    expect((await caller.post(`/api/lie/opportunities/${leads[1]}/outcomes`, { idempotencyKey: key(), sessionId, outcome: 'declined' })).status).toBe(400);
    ok(await caller.post(`/api/lie/opportunities/${leads[1]}/outcomes`, { idempotencyKey: key(), sessionId, outcome: 'declined', declinedStage: 'after_finding', declinedReason: 'already_covered', exactWords: 'My nephew does our website', pitchVersionId }));
    // Lead 3: no answer; lead 4: explicit do-not-contact.
    ok(await caller.post(`/api/lie/opportunities/${leads[2]}/outcomes`, { idempotencyKey: key(), sessionId, outcome: 'no_answer' }));
    ok(await caller.post(`/api/lie/opportunities/${leads[3]}/outcomes`, { idempotencyKey: key(), sessionId, outcome: 'do_not_contact', notes: 'Take us off your list' }));
    // Suppression applies across future searches and sessions.
    const q = ok(await caller.get('/api/lie/queue'));
    expect(q.some((x: any) => x.id === leads[3])).toBe(false);
    expect(q.some((x: any) => x.id === leads[0])).toBe(false); // open callback lives in Follow-ups
    const sup = (await h.db.query(`select b.website_domain from ops.lie_opportunities o join ops.lie_businesses b on b.id=o.business_id where o.id=$1`, [leads[3]])).rows[0];
    const c3 = ok(await caller.post('/api/lie/searches', { name: 'Again', mode: 'free_scrape', territoryMode: 'user_selected', state: 'UT', counties: [], cities: ['Sandy'], industries: ['plumbing'], problemFilters: [] })).id;
    const r3 = ok(await caller.post(`/api/lie/searches/${c3}/runs`, { file: 'slc-fixture.ndjson', idempotencyKey: key(), limits: { per_page: 100, pages: 500, pages_per_business: 1 } })).id;
    await drain();
    const again = (await h.db.query(`select c.stage from ops.lie_candidates c join ops.lie_businesses b on b.id=c.business_id where c.run_id=$1 and b.website_domain=$2`, [r3, sup.website_domain])).rows;
    expect(again.map((x: any) => x.stage)).toEqual(['suppressed']);
  });

  it('lists follow-ups by bucket, reopens the same showcase and keeps reschedule history', async () => {
    const all = ok(await caller.get('/api/lie/follow-ups?bucket=all'));
    const f = all.find((x: any) => x.opportunity_id === leads[0]);
    expect(f.bucket).toBe('upcoming');
    expect(f.last_attempt.notes).toBe('Pam said Dave decides');
    expect(f.due_local).toMatch(/9:30/);
    ok(await caller.post(`/api/lie/follow-ups/${f.id}/reschedule`, { localDateTime: `${tomorrowIn('America/New_York', 2)}T10:00`, timezone: 'America/New_York', reason: 'Pam asked for Thursday' }));
    const card = ok(await caller.get(`/api/lie/opportunities/${leads[0]}`));
    expect(card.attempts[0].pitch_version).toBe(2);
    expect(card.follow_ups[0].history.map((x: any) => x.action)).toEqual(['scheduled', 'rescheduled']);
    // Another staff caller cannot see this lead's showcase.
    expect((await staff2.get(`/api/lie/opportunities/${leads[0]}`)).status).toBe(404);
    expect((await outsider.get(`/api/lie/opportunities/${leads[0]}`)).status).toBe(404);
  });

  let qnToken: string;
  it('turns an interested owner into a saved prospect, a booked meeting and an invitation draft', async () => {
    const opp = leads[0];
    ok(await caller.post(`/api/lie/opportunities/${opp}/outcomes`, { idempotencyKey: key(), outcome: 'interested', reached: 'owner', offerKey: 'website_booking_social', priceQuotedUsd: 1000, pitchVersionId }));
    ok(await caller.put(`/api/lie/opportunities/${opp}/interest`, { contactName: 'Dave Rivera', contactRole: 'Owner', bestPhone: '+18015551001', email: 'dave@biz.example', calendarPref: 'google',
      recap: 'Covered the missing tap-to-call; he wants more install jobs.', problemsFeedback: 'Recognized phone issue; dismissed service-area point.', servicesPitched: ['website', 'booking'], servicesWanted: ['website', 'local_seo'],
      meetingValue: 'See a mock-up of the install request path', attendees: 'His wife (books jobs)', tags: ['requested_example'], visionCustomer: 'Book an install estimate at night', privateImpressions: 'Busy but friendly' }));
    // Staff peer cannot read private impressions; the author can.
    expect((await caller.get(`/api/lie/opportunities/${opp}`)).body.interest.private_impressions).toBe('Busy but friendly');
    // Booking before saving the prospect is refused with the dependency named.
    expect((await caller.post(`/api/lie/opportunities/${opp}/book`, { startsAt: new Date(Date.now() + 3 * 86400000).toISOString(), minutes: 30, createMeet: true, sendInvite: true, idempotencyKey: key() })).body.code).toBe('save_first');
    const saved = ok(await caller.post(`/api/lie/opportunities/${opp}/save-prospect`, {}));
    expect(ok(await caller.post(`/api/lie/opportunities/${opp}/save-prospect`, {})).engagementId).toBe(saved.engagementId);
    const lead = (await h.db.query(`select source, status, submitted_snapshot from ops.leads where engagement_id=$1`, [saved.engagementId])).rows[0];
    expect(lead).toMatchObject({ source: 'prospecting', status: 'converted' });
    expect(lead.submitted_snapshot.lie_opportunity_id).toBe(opp);
    const origin = ok(await owner.get(`/api/lie/origin?engagementId=${saved.engagementId}`));
    expect(origin.opportunity_id).toBe(opp);
    const sl = ok(await caller.get(`/api/lie/opportunities/${opp}/slots?minutes=30`));
    expect(sl.slots.length).toBeGreaterThan(0);
    expect(sl.slots[0].prospect_local).toBeTruthy();
    const k = key();
    const b = ok(await caller.post(`/api/lie/opportunities/${opp}/book`, { startsAt: sl.slots[0].start, minutes: 30, createMeet: true, sendInvite: true, idempotencyKey: k }));
    // OPS_FLAG_CALENDAR is on in tests: one organizer event carries the Meet and the invitation.
    expect(b).toMatchObject({ meet: 'pending', invite: 'pending', deliveryId: null });
    expect(ok(await caller.post(`/api/lie/opportunities/${opp}/book`, { startsAt: sl.slots[0].start, minutes: 30, createMeet: true, sendInvite: true, idempotencyKey: k })).replayed).toBe(true);
    // A confirmed prospect never picks the same time again.
    expect((await caller.post(`/api/lie/opportunities/${opp}/book`, { startsAt: sl.slots[1].start, minutes: 30, createMeet: false, sendInvite: false, idempotencyKey: key() })).body.code).toBe('already_booked');
    // No join link is promised until the provider reports it.
    expect(ok(await caller.get(`/api/lie/opportunities/${opp}/booking`))[0].meet_status).toBe('pending');
    await drain();
    const st = ok(await caller.get(`/api/lie/opportunities/${opp}/booking`));
    expect(st[0]).toMatchObject({ meet_status: 'ready', invite_status: 'sent' });
    expect(st[0].appointment.conference_url).toBeTruthy();
    expect([...h.providers.state.reservations.values()].filter((r) => !r.cancelled)).toHaveLength(1);
    // Questionnaire: draft from research → edit → approve → send.
    const q = ok(await caller.post(`/api/lie/opportunities/${opp}/questionnaires`, {}));
    expect(q.fields.find((f: any) => f.id === 'brand.name').prefill.provenance).toBe('public_research');
    expect(q.fields.some((f: any) => f.module === 'local_seo')).toBe(true);
    expect((await caller.post(`/api/lie/questionnaires/${q.id}/send`, {})).body.code).toBe('not_approved');
    const edited = q.fields.map((f: any) => ({ id: f.id, ...(f.id === 'brand.direction' ? { removed: true } : {}) })).reverse();
    expect((await caller.put(`/api/lie/questionnaires/${q.id}`, { fields: edited.map((f: any, i: number) => (i === 0 ? { ...f, prompt: 'What is your password?' } : f)) })).status).toBe(400);
    ok(await caller.put(`/api/lie/questionnaires/${q.id}`, { fields: edited }));
    ok(await caller.post(`/api/lie/questionnaires/${q.id}/approve`, {}));
    const sent = ok(await caller.post(`/api/lie/questionnaires/${q.id}/send`, {}));
    expect(sent.url).toMatch(/#\/lq\//);
    qnToken = sent.url.split('#/lq/')[1];
  });

  it('serves one scoped form to the respondent, whose correction wins', async () => {
    const g = (await h.app.inject({ method: 'GET', url: `/api/lq/${qnToken}` })).json();
    expect(g.fields.some((f: any) => f.id === 'brand.direction')).toBe(false);
    expect(g.fields.find((f: any) => f.id === 'brand.name').prefill).toEqual({ value: 'Biz 1 Plumbing' });
    const post = (path: string, body: unknown) => h.app.inject({ method: 'POST', url: `/api/lq/${qnToken}${path}`, headers: { origin: h.cfg.publicOrigin, 'content-type': 'application/json' }, payload: JSON.stringify(body) });
    const pal = (await post('/palette', { color: 'red' })).json();
    expect(pal.palettes).toHaveLength(3);
    const dom = (await post('/domains', { domains: ['riveraplumbing.com', 'not a domain'] })).json();
    expect(dom.results).toEqual([expect.objectContaining({ domain: 'riveraplumbing.com', result: 'unknown', provider: 'none' })]);
    expect((await post('/save', { answers: { 'goal.primary': 'Easier booking', unknown_key: 'x' } })).statusCode).toBe(200);
    const resumed = (await h.app.inject({ method: 'GET', url: `/api/lq/${qnToken}` })).json();
    expect(resumed.answers).toEqual({ 'goal.primary': 'Easier booking' });
    expect((await post('/submit', { answers: {} })).statusCode).toBe(400); // brand.name required
    expect((await post('/submit', { answers: { 'brand.name': 'Rivera Plumbing & Drain', 'brand.colors': { accent: '#8B1E1E' } } })).statusCode).toBe(200);
    const prof = ok(await caller.get(`/api/lie/opportunities/${leads[0]}/profile`))[0];
    expect(prof.data['business.name']).toMatchObject({ value: 'Rivera Plumbing & Drain', provenance: 'owner_correction' });
    expect(prof.data['business.name'].superseded[0].provenance).toBe('public_research');
    // The token opens this form only, and a bad token nothing.
    expect((await h.app.inject({ method: 'GET', url: `/api/lq/${'x'.repeat(32)}` })).statusCode).toBe(404);
    expect((await h.app.inject({ method: 'GET', url: `/api/lie/opportunities/${leads[0]}`, headers: { cookie: '' } })).statusCode).toBe(401);
  });

  it('prepares private artifacts with lineage and flags them stale when answers change', async () => {
    const opp = leads[0];
    const k = key();
    const mock = ok(await caller.post(`/api/lie/opportunities/${opp}/artifacts`, { kind: 'mockup', idempotencyKey: k }));
    expect(ok(await caller.post(`/api/lie/opportunities/${opp}/artifacts`, { kind: 'mockup', idempotencyKey: k })).replayed).toBe(true);
    ok(await caller.post(`/api/lie/opportunities/${opp}/artifacts`, { kind: 'plan', idempotencyKey: key() }));
    const p = ok(await caller.get(`/api/lie/opportunities/${opp}/presales`));
    const m = p.artifacts.find((a: any) => a.id === mock.id);
    expect(m.visibility).toBe('private');
    expect(m.lineage.business_name.basis).toBe('owner_input');
    expect(m.content.business).toBe('Rivera Plumbing & Drain');
    const plan = p.artifacts.find((a: any) => a.kind === 'plan');
    expect(plan.content.baseline[0].type).toBe('baseline (observed)');
    expect(plan.content.proposed_fee_usd).toBe(1000);
    ok(await caller.post(`/api/lie/opportunities/${opp}/profile`, {}));
    expect(ok(await caller.get(`/api/lie/opportunities/${opp}/presales`)).item.stale_reason).toMatch(/Regenerate/);
  });

  it('hands off to exactly one engagement and project only after acceptance', async () => {
    const opp = leads[0];
    ok(await caller.post(`/api/lie/opportunities/${opp}/meeting-outcome`, { held: true, decision: 'proposal_requested', nextOwner: 'Marq', nextDate: '2027-01-05' }));
    expect((await caller.post(`/api/lie/opportunities/${opp}/handoff`, {})).body.code).toBe('not_accepted');
    // Fixture for the existing gates: an accepted proposal, a paid deposit and the project they create.
    const o = (await h.db.query(`select engagement_id, client_id from ops.lie_opportunities where id=$1`, [opp])).rows[0];
    await h.db.query(`insert into ops.proposal_versions (organization_id, client_id, engagement_id, version, status, currency, line_items, total_minor, scope, content_hash, created_by, accepted_at)
                      values ($1,$2,$3,1,'accepted','usd','[]',100000,'Website + booking','h',$4, now())`, [h.orgId, o.client_id, o.engagement_id, owner.membershipId]);
    await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Rivera website',$4)`, [h.orgId, o.client_id, o.engagement_id, owner.membershipId]);
    const a = ok(await caller.post(`/api/lie/opportunities/${opp}/handoff`, { promises: ['Weekly progress note for 4 weeks'], reportingCadence: 'weekly' }));
    const b = ok(await caller.post(`/api/lie/opportunities/${opp}/handoff`, {}));
    expect(a.id).toBe(b.id);
    expect(b.created).toBe(false);
    expect(a).toMatchObject({ contracted_minor: 100000, invoiced_minor: 0, received_minor: 0 });
    expect(a.projectId).toBeTruthy();
    expect((await h.db.query(`select count(*)::int as n from ops.lie_handoffs where engagement_id=$1`, [o.engagement_id])).rows[0].n).toBe(1);
    // Origin on the client record; the presales board hides other callers' leads from staff.
    expect(ok(await owner.get(`/api/lie/origin?clientId=${o.client_id}`)).opportunity_id).toBe(opp);
    expect(ok(await owner.get(`/api/lie/origin?clientId=${h.orgId}`)).opportunity_id).toBeUndefined();
    expect(ok(await caller.get('/api/lie/presales')).some((p: any) => p.opportunity_id === opp)).toBe(true);
    expect(ok(await staff2.get('/api/lie/presales')).some((p: any) => p.opportunity_id === opp)).toBe(false);
  });

  it('scoreboard counts match the saved events, with named denominators', async () => {
    const from = new Date(Date.now() - 86400000).toISOString(), to = new Date(Date.now() + 86400000).toISOString();
    const s = ok(await caller.get(`/api/lie/scoreboard?from=${from}&to=${to}`));
    const saved = (await h.db.query(`select outcome, reached from ops.lie_call_attempts where caller_membership_id=$1`, [caller.membershipId])).rows;
    expect(s.counts.attempts).toBe(saved.length);
    expect(s.counts.owner_conversations).toBe(saved.filter((x: any) => x.reached === 'owner').length);
    expect(s.counts.gatekeepers).toBe(saved.filter((x: any) => x.reached === 'gatekeeper').length);
    expect(s.counts.interested_owners).toBe(1);
    expect(s.counts.meetings_booked).toBe(1);
    expect(s.counts.won).toBe(1);
    expect(s.counts.fees_agreed_minor).toBe(100000);
    expect(s.rates.interested_per_owner_conversation).toMatchObject({ count: 1, denominator_name: 'owner conversations' });
    expect(s.rejection_reasons).toEqual([{ declined_stage: 'after_finding', declined_reason: 'already_covered', n: 1 }]);
    const other = ok(await staff2.get(`/api/lie/scoreboard?from=${from}&to=${to}`));
    expect(other.counts.attempts).toBe(0);
    expect((await outsider.get(`/api/lie/scoreboard?from=${from}&to=${to}`)).body.counts.attempts).toBe(0);
  });

  it('records an owner correction on a finding and keeps its history', async () => {
    const card = ok(await caller.get(`/api/lie/opportunities/${leads[4]}`));
    const f = card.findings[0];
    ok(await caller.post(`/api/lie/findings/${f.id}`, { action: 'correct', text: 'They text-dispatch at night; phone is answered 24/7' }));
    const after = ok(await caller.get(`/api/lie/opportunities/${leads[4]}`)).findings.find((x: any) => x.id === f.id);
    expect(after).toMatchObject({ status: 'corrected', basis: 'owner_confirmed' });
    expect(after.history[0]).toMatchObject({ action: 'correct', observed_before: f.observed });
  });

  it('lets only the owner lift a suppression', async () => {
    const s = ok(await caller.get('/api/lie/suppressions'));
    expect(s).toHaveLength(1);
    expect((await caller.post(`/api/lie/suppressions/${s[0].id}/lift`, {})).status).toBe(403);
    ok(await owner.post(`/api/lie/suppressions/${s[0].id}/lift`, {}));
  });
});

describeDb('LIE booking with the calendar flag off', () => {
  let h: Harness;
  let caller: Session;
  beforeAll(async () => {
    h = await harness({ OPS_FLAG_CALENDAR: '0' }); caller = await h.user('christopher@example.test', 'staff');
    await grantDialing(await h.user('owner@example.test', 'owner'), caller, { create_lead_searches: true });
  });
  afterAll(async () => h?.close());
  it('drafts an ICS invitation for approval and promises no Meet link', async () => {
    const p = ok(await caller.post('/api/lie/prospects', { name: 'Manual Garage Doors', phone: '801-555-0177', state: 'UT', city: 'Draper', industry: 'garage_door' }));
    ok(await caller.post(`/api/lie/opportunities/${p.opportunityId}/outcomes`, { idempotencyKey: key(), outcome: 'interested' }));
    ok(await caller.put(`/api/lie/opportunities/${p.opportunityId}/interest`, { contactName: 'Jo', email: 'jo@garage.example', servicesPitched: [], servicesWanted: ['website'], tags: [] }));
    ok(await caller.post(`/api/lie/opportunities/${p.opportunityId}/save-prospect`, {}));
    const sl = ok(await caller.get(`/api/lie/opportunities/${p.opportunityId}/slots`));
    expect(sl.calendar).toBe('off');
    const b = ok(await caller.post(`/api/lie/opportunities/${p.opportunityId}/book`, { startsAt: sl.slots[0].start, minutes: 30, createMeet: true, sendInvite: true, idempotencyKey: key() }));
    expect(b).toMatchObject({ meet: 'off', invite: 'pending' });
    const d = (await h.db.query(`select status, kind, payload from ops.deliveries where id=$1`, [b.deliveryId])).rows[0];
    expect(d).toMatchObject({ status: 'draft', kind: 'calendar_link' });
    expect(d.payload.text).toMatch(/BEGIN:VCALENDAR[\s\S]*ATTENDEE;ROLE=REQ-PARTICIPANT;RSVP=TRUE:mailto:jo@garage.example/);
    expect(h.providers.state.sentEmails).toHaveLength(0);
    expect(ok(await caller.get(`/api/lie/opportunities/${p.opportunityId}/booking`))[0].next_step).toMatch(/owner approval/);
  });
});
