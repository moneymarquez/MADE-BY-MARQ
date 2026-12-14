import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, key, type Harness, type Session } from './harness';
import { extractOwner, extraPhones, ownerFromGoogleProfile, ownerView, parseDncFile, plausibleName, truePeopleSearchUrl, callable, clearSiteOwner, saveFoundOwner } from '../../server/ops/lie-owner';
import { followLinks } from '../../server/ops/lie-discovery';
import { mapsCsvToCandidates } from '../../server/ops/lie-maps-worker';
import type { Page } from '../../server/ops/lie-model';

const page = (url: string, body: string, head = ''): Page => ({ url, finalUrl: url, outcome: 'ok', status: 200, html: `<html><head>${head}</head><body>${body}</body></html>`, checkedAt: '2026-12-14T00:00:00Z' });
const ld = (o: unknown) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`;

describe('#79 owner name from free sources (fixed rules, never guessed)', () => {
  it('reads schema.org founder and Person jobTitle markup with high confidence', () => {
    const a = extractOwner([page('https://a.example/', '<h1>Desert Fade</h1>', ld({ '@context': 'https://schema.org', '@type': 'HairSalon', name: 'Desert Fade Barbers', founder: { '@type': 'Person', name: 'Maria Lopez' } }))], 'Desert Fade Barbers');
    expect(a).toMatchObject({ name: 'Maria Lopez', role: 'founder', attribution: 'site_schema', confidence: 'high', source_url: 'https://a.example/' });
    const b = extractOwner([page('https://b.example/team', '', ld({ '@graph': [{ '@type': 'Organization', name: 'Shine Co', employee: [{ '@type': 'Person', name: 'Tom Hale', jobTitle: 'Technician' }, { '@type': 'Person', name: 'Rosa Vega', jobTitle: 'Owner & Lead Detailer' }] }] }))], 'Shine Co');
    expect(b).toMatchObject({ name: 'Rosa Vega', role: 'owner', confidence: 'high' });
  });

  it('reads plain-text owner lines with medium confidence and the quoted evidence', () => {
    const cases: Array<[string, string, string]> = [
      ['<p>Locally owned and operated by Dan Reyes since 2009.</p>', 'Dan Reyes', 'owner'],
      ['<h2>Meet Ana Ruiz, the owner</h2>', 'Ana Ruiz', 'owner'],
      ['<p>Founder: Lee Park</p>', 'Lee Park', 'founder'],
      ['<p>Jorge M. Salas is the proud owner of our shop.</p>', 'Jorge M. Salas', 'owner'],
      ['<p>Kim Tran — Owner/Operator</p>', 'Kim Tran', 'owner/operator'],
    ];
    for (const [html, name, role] of cases) {
      const f = extractOwner([page('https://c.example/about', html)], 'Mesa Ink Studio');
      expect(f, html).toMatchObject({ name, role, attribution: 'site_text', confidence: 'medium', source_url: 'https://c.example/about' });
      expect(f!.evidence).toContain(name);
    }
  });

  it('returns nothing rather than guessing: slogans, business-name words and empty pages', () => {
    for (const html of ['<p>Family Owned and Operated. Call today!</p>', '<p>Desert Fade, owner-approved cuts</p>', '<p>Our Team, owner of your weekend</p>', '<p>Licensed and insured.</p>', ''])
      expect(extractOwner([page('https://d.example/', html)], 'Desert Fade Barbers'), html).toBeNull();
    expect(extractOwner([{ url: 'https://e.example/', outcome: 'not_found', checkedAt: '2026-12-14T00:00:00Z' }])).toBeNull();
    expect(plausibleName('Maria Lopez')).toBe(true);
    expect(plausibleName('Mesa Ink', 'Mesa Ink Studio')).toBe(false);
    expect(plausibleName('Maria')).toBe(false);
  });

  it('marks conflicting names low confidence and lists the others', () => {
    const f = extractOwner([page('https://f.example/', '<p>Owned and operated by Dan Reyes.</p>'), page('https://f.example/about', '<p>Lisa Reyes, owner</p>')]);
    expect(f).toMatchObject({ name: 'Dan Reyes', confidence: 'low', others: ['Lisa Reyes'] });
    // Schema markup that names different people is not high confidence either.
    const s = extractOwner([page('https://f2.example/', '', ld({ '@type': 'LocalBusiness', founder: [{ '@type': 'Person', name: 'Dan Reyes' }, { '@type': 'Person', name: 'Lisa Reyes' }] }))]);
    expect(s).toMatchObject({ name: 'Dan Reyes', attribution: 'site_schema', confidence: 'low', others: ['Lisa Reyes'] });
  });

  it('does not take staff titles or companies for the owner', () => {
    const staff = (title: string) => extractOwner([page('https://s.example/team', '', ld({ '@type': 'Person', name: 'Jane Doe', jobTitle: title }))]);
    for (const t of ['Product Owner', 'Account Owner', 'Vice President', 'President', 'Regional Owner Liaison']) expect(staff(t), t).toBeNull();
    expect(staff('Owner')).toMatchObject({ name: 'Jane Doe', role: 'owner' });
    expect(staff('Co-Owner')).toMatchObject({ name: 'Jane Doe', role: 'co-owner' });
    for (const html of ['<p>Jane Doe, President</p>', '<p>Account Owner: Jane Doe</p>', '<p>Jane Doe, Product Owner</p>', '<p>Jane Doe is the account owner.</p>'])
      expect(extractOwner([page('https://s.example/about', html)]), html).toBeNull();
    // A founder marked as a company is not a person.
    expect(extractOwner([page('https://s.example/', '', ld({ '@type': 'LocalBusiness', founder: { '@type': 'Organization', name: 'Reyes Holdings' } }))])).toBeNull();
    expect(extractOwner([page('https://s.example/', '', ld({ '@type': 'LocalBusiness', founder: { '@type': ['Organization', 'Corporation'], name: 'Lopez Group' } }))])).toBeNull();
  });

  it('uses the Google profile owner only when it is a person, labelled unverified', () => {
    expect(ownerFromGoogleProfile('Desert Fade Barbers', 'Desert Fade Barbers', 'https://maps.google.com/?cid=1')).toBeNull();
    expect(ownerFromGoogleProfile('Ana Ruiz', 'Glow Studio', null)).toBeNull(); // no source link, no record
    expect(ownerFromGoogleProfile('Ana Ruiz', 'Glow Studio', 'https://maps.google.com/?cid=2')).toMatchObject({ name: 'Ana Ruiz', role: 'Google profile owner, unverified', confidence: 'low', attribution: 'google_profile' });
    const csv = 'title,category,phone,cid,link,owner\n"Glow Studio",Beauty salon,(480) 555-1212,77,https://maps.google.com/?cid=77,"{""id"":""1"",""name"":""Ana Ruiz"",""link"":""https://x""}"\n';
    expect(mapsCsvToCandidates(csv, { state: 'AZ', city: 'Mesa', industries: ['personal_care'] } as any, new Date('2026-12-14T00:00:00Z'))[0]).toMatchObject({ google_owner: 'Ana Ruiz', google_link: 'https://maps.google.com/?cid=77' });
  });

  it('captures extra numbers on the business pages with their source, skipping known numbers', () => {
    const got = extraPhones([
      page('https://g.example/', '<a href="tel:+14805551000">Call</a> <p>Text the owner: (480) 555-7000</p> <p>Main 480-555-1000</p>'),
      page('https://www.facebook.com/glowstudio', '<p>Bookings 602.555.3300</p>'),
    ], ['+14805551000']);
    expect(got).toEqual([
      { phone: '+14805557000', source: 'website', source_url: 'https://g.example/', label: 'Listed on website' },
      { phone: '+16025553300', source: 'facebook', source_url: 'https://www.facebook.com/glowstudio', label: 'Listed on Facebook page' },
    ]);
  });

  it('follows About and Team links only after contact and booking links', () => {
    const home = page('https://h.example/', '<a href="/about">About us</a><a href="/team">Meet the team</a><a href="/contact">Contact</a><a href="/blog">Blog</a>');
    expect(followLinks(home, 2).map((l) => l.url)).toEqual(['https://h.example/contact', 'https://h.example/about']);
  });

  it('builds the TruePeopleSearch search URL (opened by a person, never fetched)', () => {
    expect(truePeopleSearchUrl('Maria Lopez', 'Mesa', 'AZ')).toBe('https://www.truepeoplesearch.com/results?name=Maria%20Lopez&citystatezip=Mesa%2C%20AZ');
    expect(truePeopleSearchUrl("Jorge O'Neil", null, 'AZ')).toBe('https://www.truepeoplesearch.com/results?name=Jorge%20O\'Neil&citystatezip=AZ');
    expect(truePeopleSearchUrl('Maria Lopez', 'Mesa', null)).toBeNull();
    expect(ownerView(null, 'Mesa', 'AZ')).toMatchObject({ known: false, label: 'Owner unknown', lookupUrl: null });
    expect(ownerView({ name: 'Maria Lopez', role: 'founder', attribution: 'site_schema', source_url: 'https://a.example/', confidence: 'high' }, 'Mesa', 'AZ'))
      .toMatchObject({ known: true, label: 'Maria Lopez, founder', sourceLabel: 'Business website (schema.org markup)', confidence: 'high', lookupUrl: expect.stringContaining('truepeoplesearch.com/results?name=Maria%20Lopez') });
  });

  it('parses registry area-code files and blocks bad or Do-Not-Call personal cells', () => {
    expect(parseDncFile('AreaCode,PhoneNumber\n480,5558002\n4805558003\n1-480-555-8004\n480,555\n\n')).toEqual({ numbers: ['+14805558002', '+14805558003', '+14805558004'], rows: 4, rejected: 1 });
    expect(callable({ status: 'bad', dnc: false, dnc_override_reason: null, kind: 'owner_cell' })).toEqual({ callable: false, blocked_reason: 'bad_number' });
    expect(callable({ status: 'unconfirmed', dnc: true, dnc_override_reason: null, kind: 'owner_cell' })).toEqual({ callable: false, blocked_reason: 'dnc' });
    expect(callable({ status: 'unconfirmed', dnc: true, dnc_override_reason: 'Written permission on file', kind: 'owner_cell' }).callable).toBe(true);
    // A number listed on the site may still be a personal cell: on the list, it is blocked too.
    expect(callable({ status: 'unconfirmed', dnc: true, dnc_override_reason: null, kind: 'listed' })).toEqual({ callable: false, blocked_reason: 'dnc' });
    expect(callable({ status: 'unconfirmed', dnc: false, dnc_override_reason: null, kind: 'listed' }).callable).toBe(true);
  });
});

const NAMES = ['Desert Fade Barbers', 'Sonoran Shine Detailing', 'Gilbert Glow Salon', 'Usery Pressure Wash'];
const rec = (n: number, extra: Record<string, unknown> = {}) => ({
  source: 'gmaps', release: '2026-12-14', source_id: `gmaps:${7000 + n}`, region: 'Mesa, AZ', name: NAMES[n], industry: ['personal_care', 'auto_detailing', 'personal_care', 'pressure_washing'][n],
  categories: [], websites: [`https://ow${n}.example/`], phones: [`+1480555${4000 + n}`], socials: [], rating: 4.6, review_count: 30,
  address: { freeform: `${n + 1} Main St`, locality: 'Mesa', postcode: '85201', region: 'AZ', country: 'US' }, lat: 33.41, lon: -111.83,
  attribution: [{ dataset: 'Synthetic test listing', license: 'n/a', property: '', update_time: null }], ...extra,
});

describeDb('#79 owner names, owner cells, number status and Do Not Call', () => {
  let h: Harness;
  let owner: Session, manager: Session, outsider: Session;
  let dir: string;
  const opp: Record<string, string> = {};
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'lie-79-'));
    process.env.LIE_EXTRACT_DIR = dir;
    writeFileSync(join(dir, 'az-mesa-gmaps-202612140000.ndjson'), [
      rec(0), rec(1), rec(2, { google_owner: 'Gilbert Glow Salon', google_link: 'https://maps.google.com/?cid=7002' }), rec(3, { google_owner: 'Pat Usery', google_link: 'https://maps.google.com/?cid=7003' }),
    ].map((x) => JSON.stringify(x)).join('\n'));
    h = await harness();
    const P = h.providers.state.lie.pages;
    const set = (u: string, body: string, head = '') => P.set(u, { finalUrl: u, outcome: 'ok', status: 200, html: `<html><head><meta name="viewport" content="width=device-width">${head}</head><body>${body}</body></html>`, frameAllowed: true });
    set('https://ow0.example/', `<h1>Desert Fade Barbers</h1><p>Call 480-555-4000.</p><a href="/about">About us</a>`, ld({ '@type': 'HairSalon', name: 'Desert Fade Barbers', founder: { '@type': 'Person', name: 'Maria Lopez' } }));
    set('https://ow0.example/about', `<p>Maria answers her own line: 480-555-7000.</p>`);
    set('https://ow1.example/', `<h1>Sonoran Shine Detailing</h1><p>Call 480-555-4001.</p><a href="/about">Our story</a>`);
    set('https://ow1.example/about', `<p>Owned and operated by Dan Reyes since 2009.</p>`);
    set('https://ow2.example/', `<h1>Gilbert Glow Salon</h1><p>Family owned and operated. Call 480-555-4002.</p>`);
    set('https://ow3.example/', `<h1>Usery Pressure Wash</h1><p>Call 480-555-4003.</p>`);
    owner = await h.user('owner@own.test', 'owner');
    manager = await h.user('manager@own.test', 'manager');
    outsider = await h.user('owner@other-own.test', 'owner', { orgId: h.org2Id });
    const c = (await owner.post('/api/lie/searches', { name: 'Mesa owners', mode: 'quick_wins', territoryMode: 'user_selected', state: 'AZ', counties: ['Maricopa'], cities: [], industries: ['personal_care', 'auto_detailing', 'pressure_washing'], problemFilters: [] })).body.id;
    await owner.post(`/api/lie/searches/${c}/runs`, { file: 'az-mesa-gmaps-202612140000.ndjson', target: 10, idempotencyKey: key(), limits: { pages: 50, pages_per_business: 3 } });
    for (let i = 0; i < 40; i++) { const r = await h.work(); if (!r.done && !r.retried) break; }
    for (const row of (await h.db.query(`select o.id, b.name from ops.lie_opportunities o join ops.lie_businesses b on b.id=o.business_id`)).rows) opp[row.name] = row.id;
  }, 60_000);
  afterAll(async () => { await h?.close(); rmSync(dir, { recursive: true, force: true }); delete process.env.LIE_EXTRACT_DIR; });

  it('fills owner_contact from the site, keeps Google profile owners unverified, and shows "Owner unknown" otherwise', async () => {
    const oc = Object.fromEntries((await h.db.query(`select name, owner_contact from ops.lie_businesses`)).rows.map((r: any) => [r.name, r.owner_contact]));
    expect(oc['Desert Fade Barbers']).toMatchObject({ name: 'Maria Lopez', attribution: 'site_schema', confidence: 'high', source_url: 'https://ow0.example/' });
    expect(oc['Sonoran Shine Detailing']).toMatchObject({ name: 'Dan Reyes', attribution: 'site_text', confidence: 'medium', source_url: 'https://ow1.example/about' });
    expect(oc['Gilbert Glow Salon']).toBeNull(); // slogan only, and the profile owner is the business name
    expect(oc['Usery Pressure Wash']).toMatchObject({ name: 'Pat Usery', attribution: 'google_profile', confidence: 'low', role: 'Google profile owner, unverified' });

    const cards = (await owner.get('/api/lie/approvals?limit=50')).body.cards;
    expect(cards.length).toBe(4);
    const by = (n: string) => cards.find((c: any) => c.name === n).owner;
    expect(by('Desert Fade Barbers')).toMatchObject({ known: true, label: 'Maria Lopez, founder', source_url: 'https://ow0.example/', confidence: 'high', lookupUrl: 'https://www.truepeoplesearch.com/results?name=Maria%20Lopez&citystatezip=Mesa%2C%20AZ' });
    expect(by('Gilbert Glow Salon')).toMatchObject({ known: false, label: 'Owner unknown', lookupUrl: null });
    expect(by('Usery Pressure Wash').sourceLabel).toBe('Google profile owner, unverified');
    // An extra number from the About page is a candidate, labelled with its page.
    const listed = (await h.db.query(`select p.phone_e164, p.kind, p.source, p.source_url, p.status, p.added_by from ops.lie_owner_phones p join ops.lie_businesses b on b.id=p.business_id where b.name='Desert Fade Barbers'`)).rows;
    expect(listed).toEqual([{ phone_e164: '+14805557000', kind: 'listed', source: 'website', source_url: 'https://ow0.example/about', status: 'unconfirmed', added_by: null }]);
    for (const c of cards) await owner.post(`/api/lie/approvals/${c.id}`, { decision: 'approve' });
  });

  it('adds pasted owner cells as unconfirmed with who added them; more than one per lead', async () => {
    const o = opp['Desert Fade Barbers'];
    expect((await owner.post(`/api/lie/opportunities/${o}/owner-phones`, { phone: '555-12' })).status).toBe(400);
    const a = (await owner.post(`/api/lie/opportunities/${o}/owner-phones`, { phone: '(480) 555-8001' })).body;
    expect(a).toMatchObject({ dnc: false });
    expect((await manager.post(`/api/lie/opportunities/${o}/owner-phones`, { phone: '480.555.8001' })).body.code).toBe('duplicate');
    ok(await manager.post(`/api/lie/opportunities/${o}/owner-phones`, { phone: '480-555-8005', note: 'Second cell from lookup' }));
    expect((await outsider.post(`/api/lie/opportunities/${o}/owner-phones`, { phone: '480-555-8006' })).status).toBe(404);
    const d = (await owner.get(`/api/lie/opportunities/${o}`)).body;
    expect(d.owner).toMatchObject({ name: 'Maria Lopez', lookupUrl: expect.stringContaining('truepeoplesearch.com') });
    const cells = d.owner_phones.filter((p: any) => p.kind === 'owner_cell');
    expect(cells.map((p: any) => [p.phone_display, p.status, p.source, p.added_by_name !== null, p.callable])).toEqual([['(480) 555-8001', 'unconfirmed', 'manual', true, true], ['(480) 555-8005', 'unconfirmed', 'manual', true, true]]);
    expect((await h.db.query(`select count(*)::int as n from ops.audit_events where action='lie.owner_phone_add'`)).rows[0].n).toBe(2);
  });

  it('confirms or marks numbers bad from the call outcome and refuses to dial a bad number', async () => {
    const o = opp['Desert Fade Barbers'];
    const phones = (await owner.get(`/api/lie/opportunities/${o}`)).body.owner_phones;
    const p1 = phones.find((p: any) => p.phone_e164 === '+14805558001');
    const p2 = phones.find((p: any) => p.phone_e164 === '+14805558005');
    ok(await owner.post(`/api/lie/opportunities/${o}/outcomes`, { idempotencyKey: key(), outcome: 'no_answer', dialedPhone: '+14805558005', ownerPhoneId: p2.id, ownerPhoneResult: 'disconnected' }));
    ok(await owner.post(`/api/lie/opportunities/${o}/outcomes`, { idempotencyKey: key(), outcome: 'callback', dialedPhone: '+14805558001', ownerPhoneId: p1.id, ownerPhoneResult: 'reached_owner',
      callback: { reason: 'Busy with a client', localDateTime: '2026-12-15T10:00', timezone: 'America/Phoenix' } }));
    const after = (await owner.get(`/api/lie/opportunities/${o}`)).body.owner_phones;
    expect(after.find((p: any) => p.id === p1.id)).toMatchObject({ status: 'confirmed', callable: true });
    expect(after.find((p: any) => p.id === p2.id)).toMatchObject({ status: 'bad', bad_reason: 'disconnected', callable: false, blocked_reason: 'bad_number' });
    const r = await owner.post(`/api/lie/opportunities/${o}/outcomes`, { idempotencyKey: key(), outcome: 'no_answer', dialedPhone: '+14805558005', ownerPhoneId: p2.id });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('number_bad');
    // Status buttons on the call screen work the same way, and are audited.
    ok(await owner.post(`/api/lie/opportunities/${o}/owner-phones/${p1.id}/status`, { result: 'wrong_person' }));
    expect((await h.db.query(`select status, bad_reason from ops.lie_owner_phones where id=$1`, [p1.id])).rows[0]).toEqual({ status: 'bad', bad_reason: 'wrong_person' });
    expect((await h.db.query(`select owner_phone_id from ops.lie_call_attempts where owner_phone_id is not null`)).rows).toHaveLength(2);
    expect((await owner.post(`/api/lie/opportunities/${o}/owner-phones/${p1.id}/status`, { result: 'maybe' })).status).toBe(400);
  });

  it('imports the registry file, flags matching personal cells and blocks calling them unless the owner overrides with a reason', async () => {
    const o = opp['Sonoran Shine Detailing'];
    const cell = (await owner.post(`/api/lie/opportunities/${o}/owner-phones`, { phone: '480-555-8002' })).body;
    expect(cell.dnc).toBe(false);
    expect((await manager.post('/api/lie/dnc/import', { fileName: '480.txt', csv: '480,5558002\n' })).status).toBe(403);
    const imp = (await owner.post('/api/lie/dnc/import', { fileName: '480.txt', csv: 'AreaCode,PhoneNumber\n480,5558002\n480,5559999\n' })).body;
    expect(imp).toMatchObject({ areaCodes: ['480'], numbers: 2, rejected: 0, flagged: 1 });
    // A second chunk of the same file adds to the same import.
    expect((await owner.post('/api/lie/dnc/import', { csv: '4805558010\n', importId: imp.id })).body).toMatchObject({ id: imp.id, numbers: 3 });
    expect((await owner.get('/api/lie/dnc')).body.areas).toEqual([{ area_code: '480', numbers: 3 }]);
    // A number added after the import is checked on the way in.
    expect((await owner.post(`/api/lie/opportunities/${o}/owner-phones`, { phone: '480-555-8010' })).body.dnc).toBe(true);

    const blocked = await owner.post(`/api/lie/opportunities/${o}/outcomes`, { idempotencyKey: key(), outcome: 'no_answer', dialedPhone: '+14805558002', ownerPhoneId: cell.id });
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('dnc_blocked');
    // Recording do-not-contact is never blocked.
    const d = (await owner.get(`/api/lie/opportunities/${o}`)).body.owner_phones.find((p: any) => p.id === cell.id);
    expect(d).toMatchObject({ dnc: true, dnc_source: 'registry', callable: false, blocked_reason: 'dnc' });
    expect((await manager.post(`/api/lie/opportunities/${o}/owner-phones/${cell.id}/dnc-override`, { reason: 'They asked me to call' })).status).toBe(403);
    expect((await owner.post(`/api/lie/opportunities/${o}/owner-phones/${cell.id}/dnc-override`, { reason: 'ok' })).status).toBe(400);
    ok(await owner.post(`/api/lie/opportunities/${o}/owner-phones/${cell.id}/dnc-override`, { reason: 'Owner gave written permission by email on Dec 12' }));
    ok(await owner.post(`/api/lie/opportunities/${o}/outcomes`, { idempotencyKey: key(), outcome: 'no_answer', dialedPhone: '+14805558002', ownerPhoneId: cell.id }));
    // A manual DNC mark by a manager; a registry flag cannot be cleared by hand.
    expect((await manager.post(`/api/lie/opportunities/${o}/owner-phones/${cell.id}/dnc`, { on: false })).body.code).toBe('registry_dnc');
    const listed = (await owner.get(`/api/lie/opportunities/${opp['Desert Fade Barbers']}`)).body.owner_phones.find((p: any) => p.kind === 'listed');
    ok(await manager.post(`/api/lie/opportunities/${opp['Desert Fade Barbers']}/owner-phones/${listed.id}/dnc`, { on: true }));
    expect((await h.db.query(`select action from ops.audit_events where action like 'lie.dnc%' order by occurred_at`)).rows.map((r: any) => r.action)).toEqual(['lie.dnc_import', 'lie.dnc_import', 'lie.dnc_override', 'lie.dnc_mark']);
  });

  it('blocks a site-listed number on the list, and pasting it as an owner cell keeps the row and its flag', async () => {
    const o = opp['Desert Fade Barbers'];
    const before = (await owner.get(`/api/lie/opportunities/${o}`)).body.owner_phones.find((p: any) => p.phone_e164 === '+14805557000');
    expect(before).toMatchObject({ kind: 'listed', dnc: true, callable: false, blocked_reason: 'dnc' }); // marked by the manager above
    const blocked = await owner.post(`/api/lie/opportunities/${o}/outcomes`, { idempotencyKey: key(), outcome: 'no_answer', dialedPhone: '+14805557000' });
    expect(blocked.body.code).toBe('dnc_blocked');
    // Pasting the same number turns the listed row into an owner cell; it stays on the list.
    const pasted = ok(await manager.post(`/api/lie/opportunities/${o}/owner-phones`, { phone: '(480) 555-7000' }));
    expect(pasted).toMatchObject({ id: before.id, dnc: true, fromListed: true });
    const after = (await h.db.query(`select kind, source, source_url, dnc, dnc_source, added_by is not null as has_adder from ops.lie_owner_phones where id=$1`, [before.id])).rows[0];
    expect(after).toEqual({ kind: 'owner_cell', source: 'website', source_url: 'https://ow0.example/about', dnc: true, dnc_source: 'manual', has_adder: true });
    // Pasting it again is a duplicate owner cell.
    expect((await manager.post(`/api/lie/opportunities/${o}/owner-phones`, { phone: '480-555-7000' })).body.code).toBe('duplicate');
  });

  it('checks Do Not Call on the number that is stored with the outcome', async () => {
    const o = opp['Sonoran Shine Detailing'];
    const dncCell = (await owner.get(`/api/lie/opportunities/${o}`)).body.owner_phones.find((p: any) => p.phone_e164 === '+14805558010');
    expect(dncCell).toMatchObject({ dnc: true, callable: false });
    // Only the phone id: the number is looked up, checked and stored.
    expect((await owner.post(`/api/lie/opportunities/${o}/outcomes`, { idempotencyKey: key(), outcome: 'no_answer', ownerPhoneId: dncCell.id })).body.code).toBe('dnc_blocked');
    const k = key();
    ok(await owner.post(`/api/lie/opportunities/${o}/outcomes`, { idempotencyKey: k, outcome: 'no_answer', ownerPhoneId: (await owner.get(`/api/lie/opportunities/${o}`)).body.owner_phones.find((p: any) => p.phone_e164 === '+14805558002').id }));
    expect((await h.db.query(`select dialed_phone from ops.lie_call_attempts where idempotency_key=$1`, [k])).rows[0].dialed_phone).toBe('+14805558002');
    // Neither given: the business line is stored, and it is checked too.
    const k2 = key();
    ok(await owner.post(`/api/lie/opportunities/${o}/outcomes`, { idempotencyKey: k2, outcome: 'no_answer' }));
    expect((await h.db.query(`select dialed_phone from ops.lie_call_attempts where idempotency_key=$1`, [k2])).rows[0].dialed_phone).toBe('+14805554001');
    expect((await owner.post(`/api/lie/opportunities/${o}/outcomes`, { idempotencyKey: key(), outcome: 'no_answer', ownerPhoneId: '00000000-0000-4000-8000-000000000000' })).status).toBe(404);
  });

  it('replaces or clears a name from an older read of the site, but never a confirmed one', async () => {
    const b = (await h.db.query(`select id from ops.lie_businesses where name='Sonoran Shine Detailing'`)).rows[0].id;
    const now = new Date('2026-12-15T00:00:00Z');
    await h.db.query(`update ops.lie_businesses set owner_contact=$2 where id=$1`, [b, JSON.stringify({ name: 'Old Name', attribution: 'site_schema', confidence: 'high' })]);
    await saveFoundOwner(h.db, b, { name: 'Dan Reyes', role: 'owner', attribution: 'site_text', source_url: 'https://ow1.example/about', confidence: 'medium', evidence: 'x' }, now);
    expect((await h.db.query(`select owner_contact->>'name' as n from ops.lie_businesses where id=$1`, [b])).rows[0].n).toBe('Dan Reyes');
    // The Google profile field never replaces a name the site gave.
    await saveFoundOwner(h.db, b, { name: 'Pat Other', role: 'Google profile owner, unverified', attribution: 'google_profile', source_url: 'https://maps.google.com/?cid=1', confidence: 'low', evidence: 'x' }, now);
    expect((await h.db.query(`select owner_contact->>'name' as n from ops.lie_businesses where id=$1`, [b])).rows[0].n).toBe('Dan Reyes');
    await clearSiteOwner(h.db, b);
    expect((await h.db.query(`select owner_contact from ops.lie_businesses where id=$1`, [b])).rows[0].owner_contact).toBeNull();
    await h.db.query(`update ops.lie_businesses set owner_contact=$2 where id=$1`, [b, JSON.stringify({ name: 'Dan Reyes', attribution: 'owner_confirmed' })]);
    await clearSiteOwner(h.db, b);
    expect((await h.db.query(`select owner_contact->>'name' as n from ops.lie_businesses where id=$1`, [b])).rows[0].n).toBe('Dan Reyes');
  });
});

function ok(r: { status: number; body: any }) {
  if (r.status >= 300) throw new Error(`HTTP ${r.status}: ${JSON.stringify(r.body)}`);
  return r.body;
}
