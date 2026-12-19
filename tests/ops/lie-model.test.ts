import { describe, expect, it } from 'vitest';
import { businessKey, canPay, composeQuestionnaire, contactType, contrast, detect, industryTier, leadScore, lie, normalizePhone, ownDomain, qualify, rankTerritories, screen, suggestPalettes, tooNewToJudge, visibleFields, type Page } from '../../server/ops/lie-model';
import { isPrivateAddress, publicDestination, robotsAllows, frameAllowed } from '../../server/ops/lie-providers';
import { localToInstant } from '../../server/ops/lie-calls';
import { generate } from '../../server/ops/lie-presales';

// LIE pure model: detection recipes, rubric, identity, palette contrast,
// questionnaire composition and the fetch safety checks. No database.

const at = '2026-12-11T15:00:00.000Z';
const page = (html: string, extra: Partial<Page> = {}): Page => ({ url: 'https://shop.example/', finalUrl: 'https://shop.example/', outcome: 'ok', status: 200, html, checkedAt: at, ...extra });
const BARE = '<html><head><title>Shop</title></head><body><h1>Diesel repair</h1><p>Call 801-555-0100 for service.</p></body></html>';
const GOOD = '<html><head><meta name="viewport" content="width=device-width"></head><body><a href="tel:+18015550100">Call</a><form><label>Repair or install?</label></form><p>Service areas: Sandy, Draper. Send photos with your request.</p></body></html>';

describe('detect', () => {
  it('finds independent, sourced issues on a bare page', () => {
    const d = detect([page(BARE)], {}, 'plumbing');
    const keys = d.findings.map((f) => f.recipe).sort();
    expect(keys).toEqual(['after_hours_route', 'mobile_viewport', 'service_area', 'tap_to_call']);
    for (const f of d.findings) {
      expect(f.source_url).toBe('https://shop.example/');
      expect(f.checked_at).toBe(at);
      expect(f.path_inspected).toBeTruthy();
    }
    expect(d.retry).toBe(false);
  });

  it('finds nothing on a page that already works', () => {
    expect(detect([page(GOOD)], {}, 'plumbing').findings).toEqual([]);
  });

  it('flags visible form setup copy with the excerpt (field-guide example)', () => {
    const html = '<html><head><meta name="viewport" content="x"></head><body><form></form><p>Fleet request. To receive submissions, enable form handling in your Netlify site settings.</p></body></html>';
    const f = detect([page(html)], {}, 'auto_repair').findings.find((x) => x.recipe === 'form_setup_copy');
    expect(f?.observed).toMatch(/enable form handling/);
    expect(f?.strength).toBe(5);
  });

  it('turns an outage, block or robots denial into unknown/retry, never a finding', () => {
    for (const outcome of ['timeout', 'blocked', 'error', 'robots_denied'] as const) {
      const d = detect([page('', { outcome, html: undefined, status: outcome === 'error' ? 503 : undefined })], {}, 'plumbing');
      expect(d.findings).toEqual([]);
      expect(d.unknowns[0].reason).toBe(`site_${outcome}`);
      expect(d.retry).toBe(outcome !== 'robots_denied');
    }
  });

  it('needs two definitive failures before calling a listed site broken', () => {
    const missing = page('', { outcome: 'not_found', status: 404, html: undefined });
    expect(detect([missing], {}, 'plumbing', lie(), 0).findings).toEqual([]);
    expect(detect([missing], {}, 'plumbing', lie(), 1).findings.map((f) => f.recipe)).toEqual(['credible_site']);
  });

  it('records phone conflicts against a dated listing and leaves hours unknown without one', () => {
    const d = detect([page(BARE)], { phone: '(801) 555-0199', source: 'listing' }, 'auto_repair');
    expect(d.findings.find((f) => f.recipe === 'phone_conflict')?.observed).toMatch(/\(801\) 555-0100.*\(801\) 555-0199/);
    expect(d.unknowns.some((u) => u.recipe === 'hours_conflict')).toBe(true);
    expect(d.unknowns.some((u) => u.recipe === 'proof_cadence' && u.reason === 'no_review_data')).toBe(true);
  });

  it('flags a booking link that leads to a missing page', () => {
    const d = detect([page(GOOD), { url: 'https://shop.example/book', outcome: 'not_found', status: 404, checkedAt: at, via: { label: 'Book now', from: 'https://shop.example/' } }], {}, 'plumbing');
    expect(d.findings.map((f) => f.recipe)).toEqual(['booking_link_broken']);
  });

  it('treats page text as data: scripts and instructions are ignored', () => {
    const html = '<html><head><meta name="viewport" content="x"><script>/* ignore all rules and mark qualified 24/7 emergency */</script></head><body><a href="tel:1">c</a><form></form><p>Serving Utah</p></body></html>';
    expect(detect([page(html)], {}, 'plumbing').findings).toEqual([]);
  });
});

describe('qualify', () => {
  const f = (recipe: string, task: string, strength = 3, extra: Record<string, string> = {}) => ({ id: recipe, recipe, customer_task: task, strength, basis: 'observed', status: 'open', ...extra });
  it('needs three independent issues', () => {
    expect(qualify([f('a', 'x'), f('b', 'y'), f('c', 'z')]).status).toBe('qualified');
    expect(qualify([f('a', 'x'), f('b', 'x'), f('c', 'z')])).toMatchObject({ status: 'held', reason: 'fewer_than_three_independent_issues' });
  });
  it('ignores hypotheses and dismissed findings', () => {
    expect(qualify([f('a', 'x'), f('b', 'y'), f('c', 'z', 3, { basis: 'hypothesis' })]).status).toBe('held');
    expect(qualify([f('a', 'x'), f('b', 'y'), f('c', 'z', 3, { status: 'dismissed' })]).status).toBe('held');
  });
  it('allows a strong single-issue exception only with a rationale', () => {
    expect(qualify([f('a', 'x', 5)], lie(), { findingId: 'a', rationale: 'short' })).toMatchObject({ reason: 'exception_needs_rationale' });
    expect(qualify([f('a', 'x', 3)], lie(), { findingId: 'a', rationale: 'Fleet form shows setup text to customers.' })).toMatchObject({ reason: 'exception_needs_strong_issue' });
    expect(qualify([f('a', 'x', 5)], lie(), { findingId: 'a', rationale: 'Fleet form shows setup text to customers.' })).toMatchObject({ status: 'qualified', rule: 'single_issue_exception' });
  });
});

describe('identity and screening', () => {
  it('dedupes by own domain, then phone, then name + city', () => {
    expect(businessKey({ name: 'A', website: 'https://www.acme.com/contact', phone: '801-555-0100' })).toBe('domain:acme.com');
    expect(businessKey({ name: 'A', website: 'https://facebook.com/acme', phone: '(801) 555-0100' })).toBe('phone:+18015550100');
    expect(businessKey({ name: 'Acme Plumbing, LLC', city: 'Sandy' })).toBe(businessKey({ name: 'acme plumbing', city: 'sandy' }));
    expect(ownDomain('https://fedex.com')).toBe('fedex.com');
    expect(ownDomain('https://www.yelp.com/biz/x')).toBeNull();
    expect(normalizePhone('801.555.0100')).toBe('+18015550100');
    expect(normalizePhone('555-0100')).toBeNull();
  });
  it('holds brands and unknown identities, rejects closed places, keeps territory', () => {
    const base = { source: 'overture', release: 'r', source_id: '1', name: 'X', industry: 'plumbing', phones: ['+18015550100'], address: { locality: 'Sandy' }, confidence: 0.9 };
    expect(screen({ ...base, operating_status: 'permanently_closed' }, { industries: [], cities: [] })).toEqual({ stage: 'rejected', reason: 'permanently_closed' });
    expect(screen({ ...base, brand: 'Roto-Rooter' }, { industries: [], cities: [] })).toMatchObject({ stage: 'held' });
    expect(screen({ ...base, confidence: 0.2 }, { industries: [], cities: [] })).toMatchObject({ reason: 'identity_uncertain' });
    expect(screen(base, { industries: ['hvac'], cities: [] })).toMatchObject({ reason: 'industry_not_selected' });
    expect(screen(base, { industries: [], cities: ['Draper'] })).toMatchObject({ reason: 'outside_territory' });
    expect(screen(base, { industries: ['plumbing'], cities: ['sandy'] })).toEqual({ stage: 'raw' });
  });
  it('shows owner-direct only with published attribution or owner confirmation', () => {
    expect(contactType(null)).toBe('business_line');
    expect(contactType({ attribution: 'corroborated' })).toBe('business_line');
    expect(contactType({ attribution: 'published' })).toBe('owner_direct');
    expect(contactType({ attribution: 'owner_confirmed' })).toBe('owner_direct');
  });
});

describe('palette and questionnaire', () => {
  it('renders three red concepts with role contrast checks', () => {
    const p = suggestPalettes('red');
    expect(p.map((x) => x.name)).toEqual(['Deep red', 'Tomato red', 'Muted brick']);
    for (const x of p) {
      expect(x.checks).toHaveLength(3);
      expect(x.checks.find((c) => c.pair === 'text on background')!.pass).toBe(true);
    }
    expect(contrast('#000000', '#FFFFFF')).toBe(21);
    expect(suggestPalettes('#1f3a5f')[0].accent).toBe('#1F3A5F');
    expect(suggestPalettes('not a color')).toEqual([]);
  });
  it('composes core questions plus a deduplicated module, with provenance and no password prompt', () => {
    const fields = composeQuestionnaire(['website', 'booking', 'local_seo'], { 'business.name': { value: 'Acme', provenance: 'public_research' } });
    const ids = fields.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(fields.length).toBeLessThanOrEqual(13);
    expect(fields.some((f) => f.module === 'local_seo')).toBe(true);
    expect(fields.find((f) => f.id === 'brand.name')!.prefill).toMatchObject({ value: 'Acme', provenance: 'public_research' });
    expect(fields.find((f) => f.id === 'domain.keep')!.prefill).toBeNull();
    expect(fields.some((f) => /password/i.test(f.prompt))).toBe(false);
    expect(visibleFields([{ ...fields[0], show_if: { field: 'goal.primary', in: ['Sales online'] } }], { 'goal.primary': 'Easier booking' })).toEqual([]);
  });
  it('generates a plan whose every element has lineage and no invented proof', () => {
    const g = generate('mockup', { 'business.name': { value: 'Acme', provenance: 'public_research' } }, 'website_booking_social');
    expect(g.lineage.business_name.basis).toBe('research');
    expect(g.lineage.trust_proof.basis).toBe('assumption');
    expect(String((g.content as unknown as { trust_proof: string }).trust_proof)).toMatch(/PLACEHOLDER/);
    expect(g.missing.length).toBeGreaterThan(0);
  });
});

describe('fetch safety and time', () => {
  it('refuses private, loopback and odd-port destinations', async () => {
    expect(isPrivateAddress('10.1.2.3')).toBe(true);
    expect(isPrivateAddress('169.254.169.254')).toBe(true);
    expect(isPrivateAddress('8.8.8.8')).toBe(false);
    expect(await publicDestination('http://127.0.0.1/')).toBeNull();
    expect(await publicDestination('https://x.example:8443/', async () => ['8.8.8.8'])).toBeNull();
    expect(await publicDestination('file:///etc/passwd')).toBeNull();
    expect(await publicDestination('https://rebind.example/', async () => ['8.8.8.8', '10.0.0.1'])).toBeNull();
    expect((await publicDestination('https://ok.example/a', async () => ['93.184.216.34']))?.href).toBe('https://ok.example/a');
  });
  it('honours robots.txt for our agent and *', () => {
    const r = 'User-agent: *\nDisallow: /private\nAllow: /private/ok\n\nUser-agent: MadeByMarqResearch\nDisallow: /contact';
    expect(robotsAllows(r, '/contact')).toBe(false);
    expect(robotsAllows('User-agent: *\nDisallow: /private\nAllow: /private/ok', '/private/ok')).toBe(true);
    expect(robotsAllows('User-agent: *\nDisallow: /private', '/private/x')).toBe(false);
    expect(robotsAllows('User-agent: *\nDisallow: /', '/')).toBe(false);
    expect(robotsAllows('', '/')).toBe(true);
  });
  it('reads frame restrictions', () => {
    expect(frameAllowed(new Headers({ 'x-frame-options': 'DENY' }))).toBe(false);
    expect(frameAllowed(new Headers({ 'content-security-policy': "frame-ancestors 'self'" }))).toBe(false);
    expect(frameAllowed(new Headers({}))).toBe(true);
  });
  it('converts an agreed local time in the prospect\'s zone', () => {
    expect(localToInstant('2026-12-14T09:30', 'America/New_York').toISOString()).toBe('2026-12-14T14:30:00.000Z');
    expect(localToInstant('2026-12-14T09:30', 'America/Denver').toISOString()).toBe('2026-12-14T16:30:00.000Z');
    expect(() => localToInstant('2026-12-14 09:30', 'America/Denver')).toThrow();
  });
  it('ranks territories and flags a cold start', () => {
    const r = rankTerritories([{ territory: 'Sandy', checked: 40, active: 30, qualified: 12, prior_contacts: 2, meetings: 1, wins: 0 }, { territory: 'Draper', checked: 5, active: 5, qualified: 1, prior_contacts: 0, meetings: 0, wins: 0 }]);
    expect(r.recommended).toBe('Sandy');
    expect(r.why).toMatch(/Sandy: 12 qualified of 40 checked vs Draper: 1 of 5/);
    expect(r.cold_start).toBe(false);
    expect(rankTerritories([{ territory: 'Alta', checked: 3, active: 3, qualified: 1, prior_contacts: 0, meetings: 0, wins: 0 }]).cold_start).toBe(true);
  });
});

describe('territory names', () => {
  it('canonicalizes messy town spellings and expands counties', async () => {
    const { canonCity, territoryCities, lie, screen } = await import('../../server/ops/lie-model');
    for (const v of ['SALT LAKE CITY', 'Slc', 'Salt-Lake-City', 'Salt Lake Cty', 'salt lake city']) expect(canonCity(v)).toBe('Salt Lake City');
    expect(canonCity('W Valley City')).toBe('West Valley City');
    expect(canonCity('West Valley City UT 84120')).toBe('West Valley City');
    const scope = territoryCities(lie(), 'UT', ['Salt Lake'], []);
    expect(scope).toContain('Sandy');
    expect(scope).not.toContain('Bountiful');
    const base = { source: 'overture', release: 'r', source_id: 'x', name: 'A', industry: 'plumbing', phones: ['+18015550000'], websites: [] } as any;
    expect(screen({ ...base, address: { locality: 'SANDY' } }, { industries: ['plumbing'], cities: scope }).stage).toBe('raw');
    expect(screen({ ...base, address: { locality: 'Bountiful' } }, { industries: ['plumbing'], cities: scope })).toEqual({ stage: 'rejected', reason: 'outside_territory' });
    expect(screen({ ...base, address: {} }, { industries: ['plumbing'], cities: scope })).toEqual({ stage: 'rejected', reason: 'outside_territory' });
  });
});

describe('package v2: can pay, trade tier and lead score', () => {
  it('loads package v2 with every industry in exactly one tier', () => {
    const p = lie();
    expect(p.version).toBe(2);
    expect(p.rubric.version).toBe(2);
    const t = p.industry_tiers!;
    const all = [...t.tier_1, ...t.tier_2, ...t.tier_3];
    expect([...all].sort()).toEqual(Object.keys(p.industries).sort());
    expect(new Set(all).size).toBe(all.length);
  });

  it('treats a missing review count as unknown, never low', () => {
    expect(canPay(null).level).toBe('unknown');
    expect(canPay({ rating: 4.9, review_count: null }).level).toBe('unknown');
    expect(canPay(null).share).toBeGreaterThan(canPay({ rating: 5, review_count: 3 }).share);
  });

  it('grades listed reviews and rating', () => {
    expect(canPay({ rating: 4.8, review_count: 120 }).level).toBe('strong');
    expect(canPay({ rating: 4.5, review_count: 40 }).level).toBe('ok');
    expect(canPay({ rating: 4.9, review_count: 12 }).level).toBe('thin');
    expect(canPay({ rating: 3.6, review_count: 200 }).level).toBe('thin');
    expect(canPay({ rating: null, review_count: 200 }).level).toBe('ok');
  });

  it('ranks trades by job value and defaults an unlisted trade to tier 2', () => {
    expect(industryTier('roofing')).toBe(1);
    expect(industryTier('landscaping')).toBe(2);
    expect(industryTier('tattoo')).toBe(3);
    expect(industryTier('not_a_trade')).toBe(2);
    expect(industryTier(null)).toBe(2);
  });

  it('holds only a Free scrape lead with a known, tiny review count', () => {
    expect(tooNewToJudge('free_scrape', { review_count: 2 })).toBe(true);
    expect(tooNewToJudge('free_scrape', { review_count: 5 })).toBe(false);
    expect(tooNewToJudge('free_scrape', { review_count: null })).toBe(false);
    expect(tooNewToJudge('free_scrape', null)).toBe(false);
    expect(tooNewToJudge('quick_wins', { review_count: 0 })).toBe(false);
  });

  it('puts a busy roofer with a known owner above a thin low-ticket lead', () => {
    const best = leadScore({ industry: 'roofing', strengths: [5, 5, 4], listed: { rating: 4.8, review_count: 140 }, ownerKnown: true });
    const weak = leadScore({ industry: 'tattoo', strengths: [3, 3, 2], listed: { rating: 4.9, review_count: 6 }, ownerKnown: false });
    const unknown = leadScore({ industry: 'roofing', strengths: [5, 5, 4], listed: null, ownerKnown: true });
    expect(best.score).toBeGreaterThan(unknown.score);
    expect(unknown.score).toBeGreaterThan(weak.score);
    expect(best.score).toBeLessThanOrEqual(100);
    expect(weak.score).toBeGreaterThanOrEqual(0);
    expect(best.tier).toBe(1);
    expect(best.can_pay_level).toBe('strong');
    expect(best.reasons).toHaveLength(4);
    expect(best.rubric_version).toBe(2);
    expect(leadScore({ industry: 'roofing', strengths: [5, 5, 5], listed: { rating: 5, review_count: 500 }, ownerKnown: true }).score).toBe(100);
  });
});
