import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeDomain, normalizeName } from './crypto';
import { TRAILING_STATE, usState } from './us-states';

// LIE pure model: everything here is deterministic and side-effect free so
// it can be unit-tested without a database. The operating package
// (ops/agents/lie/lie-package.v2.json) is the single source for recipes,
// rubric, templates, offers and questions; every stored result records the
// package version it used.

export interface Recipe {
  key: string; version: number; customer_task: string; evidence: string; observed_template: string; hypothesis: string;
  discovery_line: string; simple_service: string; technical_scope: string; strength: number; applies_to: 'all' | string[]; alternative: string | null;
}
export interface Offer { key: string; label: string; opening_usd: number | null; reason: string; includes: string[]; cash_terms: string; fallback: { usd: number; internal: boolean; scope: string } | null }
export interface QField {
  id: string; prompt: string; purpose: string; type: string; options: string[] | null; show_if: { field: string; in: string[] } | null;
  required: boolean; downstream: string[]; module: string; prefill_from: string | null;
}
export interface LiePackage {
  package: 'lie'; version: number; released: string;
  preferences_default: Record<string, unknown> & { default_candidate_count: number; session_size: number; minimum_scoped_fee_usd: number; review_experiment: { enabled: boolean; max_reviews: number } };
  territory_policy: { version: number; cohort_start_size: number; cold_start: string };
  providers: Array<{ key: string; role: string; default: boolean; paid: boolean; how: string; flag?: string; attribution?: string; license?: string; docs?: string }>;
  run_limits_default: RunLimits;
  industries: Record<string, { label: string; synonyms: string[]; demand: string; expected_offer: string; common: string[] }>;
  recipes: Recipe[];
  rubric: {
    version: number; min_independent_issues: number; single_issue_exception: { requires_rationale: boolean; min_strength: number }; hold_when: string[]; reject_when: string[];
    /** v2: ability to pay, from the listed rating and review count only. */
    can_pay?: { min_reviews: number; strong_reviews: number; min_rating: number; hold_below_reviews: number; hold_modes: string[] };
    /** v2: weights of the 0-100 lead score that orders approvals and the call queue. */
    lead_score?: { weights: { need: number; can_pay: number; tier: number; owner_known: number }; unknown_can_pay_share: number };
  };
  /** v2: trades by job value. A trade not listed is tier 2. */
  industry_tiers?: { tier_1: string[]; tier_2: string[]; tier_3: string[] };
  roadmap: string[];
  pitch_templates: Array<{ key: string; name: string; opener: 'permission_first' | 'customer_path' | 'demand_growth'; body: PitchBody }>;
  offers: Offer[];
  post_call: { outcomes: string[]; declined_stages: string[]; declined_reasons: string[]; interest_prompts: string[]; quick_tags: string[]; vision: string[]; calendars: string[] };
  question_bank: QField[];
  question_modules: Record<string, { label: string; services: string[]; fields: QField[] }>;
  service_modules: Record<string, string[]>;
  palette_concepts: Record<string, Array<[string, string, string, string]>>;
  places_seed: Record<string, { source: string; counties: Record<string, string[]>; timezone: string }>;
  booking_platforms: Record<string, string[]>;
  quick_wins: { note: string; industries: string[]; qualifying_states: string[] };
  examples: unknown[];
}
/** A pitch: opener, follow line, the six-step roadmap and, optionally, the
 *  rest of a written script as "when … say …" lines plus caller notes. */
export interface PitchBody { opener_line: string; follow: string; roadmap: string[]; offer_key: string | null; script?: Array<{ when: string; say: string }>; notes?: string[] }
export interface RunLimits { pages: number; browser_seconds: number; tokens: number; cash_cents: number; per_page: number; pages_per_business: number }

let cached: LiePackage | null = null;
export const PACKAGE_PATH = join(process.cwd(), 'ops', 'agents', 'lie', 'lie-package.v2.json');
export function lie(): LiePackage {
  if (!cached) cached = JSON.parse(readFileSync(PACKAGE_PATH, 'utf8')) as LiePackage;
  return cached;
}

// ── Normalization and identity ──────────────────────────────────────────
/** US numbers to E.164; anything else kept only if already E.164. */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const d = raw.replace(/[^\d+]/g, '');
  if (/^\+[1-9]\d{7,14}$/.test(d)) return d;
  const digits = d.replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return null;
}
export function formatPhone(e164: string | null): string {
  if (!e164) return '';
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164;
}
/** A directory URL that points at a social or listing site is not the
 *  business's own website. */
const NOT_OWN_SITE = /(^|\.)(facebook|instagram|yelp|google|linkedin|nextdoor|angi|homeadvisor|thumbtack|bbb|yellowpages|x|twitter|tiktok)\.com$/;
export function ownDomain(url: string | null | undefined): string | null {
  const d = normalizeDomain(url ?? null);
  if (!d || NOT_OWN_SITE.test(d)) return null;
  return d;
}
const SUFFIXES = /\b(llc|l\.l\.c|inc|co|corp|company|ltd|pllc|the)\b\.?/g;
export function businessName(n: string): string {
  return normalizeName(n.toLowerCase().replace(SUFFIXES, ' ').replace(/&/g, ' and '));
}
/** Canonical buyer key: own domain, else phone, else name + city. */
export function businessKey(i: { name: string; website?: string | null; phone?: string | null; city?: string | null }): string {
  const d = ownDomain(i.website);
  if (d) return `domain:${d}`;
  const p = normalizePhone(i.phone);
  if (p) return `phone:${p}`;
  return `name:${businessName(i.name)}|${(i.city ?? '').toLowerCase().trim()}`;
}
export function addressKey(a: { freeform?: string | null; postcode?: string | null }): string {
  return `${(a.freeform ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\b(street|st|road|rd|avenue|ave|suite|ste|unit)\b/g, '').replace(/\s+/g, ' ').trim()}|${(a.postcode ?? '').slice(0, 5)}`;
}

// ── Raw candidate (Overture NDJSON) ─────────────────────────────────────
export interface RawCandidate {
  source: string; release: string; source_id: string; region?: string; name: string; industry: string; categories?: string[];
  confidence?: number | null; operating_status?: string | null; brand?: string | null; websites?: string[]; phones?: string[]; socials?: string[];
  address?: { freeform?: string | null; locality?: string | null; postcode?: string | null; region?: string | null; country?: string | null };
  /** Listed rating and review count (gmaps); never generated. */
  rating?: number | null; review_count?: number | null; google_owner?: string | null; google_link?: string | null;
  lon?: number; lat?: number; attribution?: Array<{ dataset?: string | null; license?: string | null; property?: string | null; update_time?: string | null }>;
}
/** Canonical town name: directory data spells one town many ways
 *  ("SALT LAKE CITY", "Slc", "Salt-Lake-City", "W Valley City"). */
const CITY_ALIASES: Record<string, string> = { slc: 'salt lake city', 'salt lake cty': 'salt lake city', 'salt lake': 'salt lake city', 'west valley': 'west valley city', 'south salt lake city': 'south salt lake' };
export function canonCity(raw: string | null | undefined): string | null {
  if (!raw) return null;
  // Directory data appends the state, ZIP and country to the town in any
  // state ("Mesa, AZ 85201, USA"): strip them once, keeping a town whose
  // whole name is a state name (Indiana, PA; Virginia, MN).
  let t = raw.trim().replace(/(?:^|[\s,]+)(?:usa|united states(?: of america)?)\.?$/i, '').replace(/[\s,]+\d{5}(?:-\d{4})?$/, '');
  const cut = t.replace(TRAILING_STATE, '');
  if (cut.trim()) t = cut;
  let s = t.toLowerCase().replace(/[-_.,]+/g, ' ').replace(/\d{5}(-\d{4})?/g, '').replace(/\s+/g, ' ').trim();
  s = s.replace(/^w /, 'west ').replace(/^s /, 'south ').replace(/^n /, 'north ').replace(/^e /, 'east ').replace(/^st /, 'st. ').replace(/ cty$/, ' city');
  s = CITY_ALIASES[s] ?? s;
  if (!s) return null;
  return s.replace(/(^|\s)(\S)/g, (_m, a: string, b: string) => a + b.toUpperCase());
}
/** Towns in scope: the chosen towns plus every seeded town of the chosen counties. */
export function territoryCities(pkg: LiePackage, state: string, counties: string[], cities: string[]): string[] {
  const seeded = counties.flatMap((c) => pkg.places_seed[state]?.counties[c] ?? []);
  return [...new Set([...cities, ...seeded].map((c) => canonCity(c)).filter((c): c is string => !!c))];
}
export type Screen = { stage: 'raw' } | { stage: 'held' | 'rejected'; reason: string };
/** Ordinary-code screening before any page is fetched. */
export function screen(c: RawCandidate, f: { industries: string[]; cities: string[]; minConfidence?: number }): Screen {
  if (f.industries.length && !f.industries.includes(c.industry)) return { stage: 'rejected', reason: 'industry_not_selected' };
  if (f.cities.length) {
    const loc = canonCity(c.address?.locality)?.toLowerCase();
    if (!loc || !f.cities.some((x) => canonCity(x)?.toLowerCase() === loc)) return { stage: 'rejected', reason: 'outside_territory' };
  }
  if (c.operating_status === 'permanently_closed') return { stage: 'rejected', reason: 'permanently_closed' };
  if (c.brand) return { stage: 'held', reason: 'corporate_or_franchise_brand' };
  if ((c.confidence ?? 1) < (f.minConfidence ?? 0.5)) return { stage: 'held', reason: 'identity_uncertain' };
  if (!c.phones?.length) return { stage: 'held', reason: 'no_public_phone' };
  return { stage: 'raw' };
}

// ── Evidence → findings ─────────────────────────────────────────────────
export type FetchOutcome = 'ok' | 'blocked' | 'robots_denied' | 'error' | 'timeout' | 'not_found' | 'skipped';
export interface Page { url: string; finalUrl?: string; outcome: FetchOutcome; status?: number; html?: string; frameAllowed?: boolean; checkedAt: string; via?: { label: string; from: string } }
export interface Listing { phone?: string | null; hours?: string | null; website?: string | null; retrievedAt?: string | null; source?: string | null }
export interface Detected {
  finding_key: string; recipe: string; recipe_version: number; customer_task: string; observed: string; hypothesis: string; alternative: string | null;
  discovery_line: string; simple_service: string; technical_scope: string; source_url: string | null; path_inspected: string; strength: number;
  basis: 'observed' | 'hypothesis'; checked_at: string;
}
export interface Detection { findings: Detected[]; unknowns: Array<{ recipe: string; reason: string }>; retry: boolean }

/** Visible text only: scripts, styles and tags removed. Page text is data,
 *  never instructions. */
export function visibleText(html: string): string {
  return html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}
const fill = (t: string, v: Record<string, string>) => t.replace(/\{(\w+)\}/g, (_, k: string) => v[k] ?? `{${k}}`);
const short = (u: string) => u.replace(/^https?:\/\//, '').replace(/\/$/, '');
const PHONE_RE = /(?:\+?1[\s.-]?)?\(?([2-9]\d{2})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})\b/g;
const SETUP_COPY = /(netlify[^.]{0,60}form|enable form handling|form handling (is )?not (yet )?(enabled|configured)|lorem ipsum|your-form-id|example@example\.com|contact form 7[^.]{0,40}(error|not found)|this form is not configured)/i;
const HOURS_RE = /(\d{1,2}(?::\d{2})?)\s*(am|a\.m\.)?\s*(?:-|–|to)\s*(\d{1,2}(?::\d{2})?)\s*(pm|p\.m\.)/i;
const closing = (s: string | null | undefined) => { const m = s ? HOURS_RE.exec(s) : null; return m ? `${m[1]}-${m[3]}` : null; };

export function detect(pages: Page[], listing: Listing, industry: string, pkg: LiePackage = lie(), priorSiteFailures = 0): Detection {
  const out: Detected[] = [];
  const unknowns: Detection['unknowns'] = [];
  const recipes = new Map(pkg.recipes.map((r) => [r.key, r]));
  const applies = (k: string) => { const r = recipes.get(k)!; return r.applies_to === 'all' || r.applies_to.includes(industry); };
  const add = (k: string, v: Record<string, string>, src: Page | null, path: string, basis: 'observed' | 'hypothesis' = 'observed') => {
    const r = recipes.get(k)!;
    out.push({ finding_key: k, recipe: k, recipe_version: r.version, customer_task: r.customer_task, observed: fill(r.observed_template, v), hypothesis: fill(r.hypothesis, v), alternative: r.alternative,
      discovery_line: fill(r.discovery_line, v), simple_service: r.simple_service, technical_scope: r.technical_scope, source_url: src?.finalUrl ?? src?.url ?? null,
      path_inspected: path, strength: r.strength, basis, checked_at: src?.checkedAt ?? new Date(0).toISOString() });
  };
  const home = pages.find((p) => !p.via) ?? null;
  if (!home) return { findings: [], unknowns: [{ recipe: '*', reason: 'no_site_checked' }], retry: false };
  // Outages and access controls never become findings.
  if (home.outcome !== 'ok') {
    const definitive = home.outcome === 'not_found' || (home.outcome === 'error' && (home.status ?? 0) >= 400 && (home.status ?? 0) < 500);
    if (definitive && priorSiteFailures >= 1) {
      add('credible_site', { url: short(home.url), result: `returned ${home.status ?? home.outcome}`, dates: home.checkedAt.slice(0, 10) }, home, `GET ${home.url}`);
      return { findings: out, unknowns, retry: false };
    }
    return { findings: [], unknowns: [{ recipe: '*', reason: `site_${home.outcome}` }], retry: home.outcome !== 'robots_denied' };
  }
  const ok = pages.filter((p) => p.outcome === 'ok' && p.html);
  for (const p of pages) if (p !== home && p.outcome !== 'ok' && p.outcome !== 'not_found') unknowns.push({ recipe: '*', reason: `page_${p.outcome}:${short(p.url)}` });
  const texts = ok.map((p) => ({ p, html: p.html!, text: visibleText(p.html!) }));
  const allText = texts.map((t) => t.text).join(' \n ');
  const allHtml = texts.map((t) => t.html).join('\n');
  const names = texts.map((t) => short(t.p.finalUrl ?? t.p.url)).join(', ');
  const homeText = texts[0];

  // tap_to_call
  if (homeText && PHONE_RE.test(homeText.text) && !/href\s*=\s*["']tel:/i.test(allHtml)) add('tap_to_call', { page: short(home.finalUrl ?? home.url) }, home, names);
  PHONE_RE.lastIndex = 0;
  // mobile_viewport
  if (homeText && !/<meta[^>]+name\s*=\s*["']viewport["']/i.test(homeText.html)) add('mobile_viewport', { page: short(home.finalUrl ?? home.url) }, home, short(home.url));
  // form_setup_copy
  for (const t of texts) {
    const m = SETUP_COPY.exec(t.text);
    if (m) { const i = Math.max(0, m.index - 30); add('form_setup_copy', { page: short(t.p.finalUrl ?? t.p.url), excerpt: t.text.slice(i, m.index + m[0].length + 30).trim() }, t.p, short(t.p.url)); break; }
  }
  // after_hours_route
  const platforms = bookingPlatforms(allHtml, pkg);
  const hasForm = platforms.length > 0 || /<form[\s>]/i.test(allHtml) || /href\s*=\s*["'](sms:|mailto:)/i.test(allHtml) || /\b(book (now|online)|schedule (now|online|service)|request (a )?(quote|estimate|appointment))\b/i.test(allText);
  if (!hasForm) add('after_hours_route', { pages: names }, home, names);
  // booking_link_broken: a followed booking link that definitively fails
  for (const p of pages) if (p.via && p.outcome === 'not_found') { add('booking_link_broken', { label: p.via.label, page: short(p.via.from), result: `a missing page (${p.status ?? 404})` }, p, `${short(p.via.from)} → ${short(p.url)}`); break; }
  // install_vs_repair (hypothesis until verified)
  if (applies('install_vs_repair')) {
    const install = /\b(install(ation)?|replacement|new system|re-?pipe)\b/i.exec(allText);
    const formPage = texts.find((t) => /<form[\s>]/i.test(t.html));
    if (install && formPage) {
      const ft = formPage.text.toLowerCase();
      if (/repair|service request/.test(ft) && !/install|replace|new system|estimate for/.test(ft))
        add('install_vs_repair', { page: short(home.finalUrl ?? home.url), job: install[0].toLowerCase(), form_page: short(formPage.p.url) }, formPage.p, names, 'hypothesis');
    }
  }
  // photo_estimate
  if (applies('photo_estimate') && !/\b(photos?|pictures?|pics|upload)\b/i.test(allText) && !/type\s*=\s*["']file["']/i.test(allHtml)) add('photo_estimate', { pages: names }, home, names);
  // emergency_not_explicit
  if (applies('emergency_not_explicit')) {
    const claim = /\b(24\/7|24 hours?|emergency service|emergencies)\b/i.exec(allText);
    if (claim && !/\b(after[- ]hours|on[- ]call|emergency (line|number|phone)|call (us )?(any ?time|24\/7))\b/i.test(allText))
      add('emergency_not_explicit', { page: short(home.finalUrl ?? home.url), claim: `"${claim[0]}"` }, home, names);
  }
  // hours_conflict / phone_conflict need a dated listing
  if (listing.hours) {
    const siteH = closing(allText), listH = closing(listing.hours);
    if (siteH && listH && siteH !== listH) add('hours_conflict', { site_hours: siteH, listing_hours: listH, listing_date: (listing.retrievedAt ?? '').slice(0, 10) }, home, `${names} vs ${listing.source ?? 'listing'}`);
  } else unknowns.push({ recipe: 'hours_conflict', reason: 'no_listing_hours' });
  const lp = normalizePhone(listing.phone);
  if (lp) {
    const sitePhones = new Set<string>();
    for (const m of allText.matchAll(PHONE_RE)) { const p = normalizePhone(m[0]); if (p) sitePhones.add(p); }
    if (sitePhones.size && !sitePhones.has(lp)) add('phone_conflict', { site_phone: formatPhone([...sitePhones][0]), listing_phone: formatPhone(lp) }, home, `${names} vs ${listing.source ?? 'listing'}`);
  }
  // service_area
  if (applies('service_area') && !/\b(service areas?|areas we serve|we serve|serving|proudly serv)/i.test(allText)) add('service_area', { pages: names }, home, names);
  // capacity_wording
  const cap = /\b(\d+\s*(?:-|–|to)\s*\d+\s*weeks?|booked (out|solid)|wait ?list|lead times?)\b/i.exec(allText);
  if (cap) { const i = Math.max(0, cap.index - 30); add('capacity_wording', { page: names, excerpt: allText.slice(i, cap.index + cap[0].length + 30).trim() }, home, names); }
  unknowns.push({ recipe: 'profile_match', reason: 'no_profile_provider' }, { recipe: 'proof_cadence', reason: 'no_review_data' });
  return { findings: out, unknowns, retry: false };
}

// ── Qualification rubric ────────────────────────────────────────────────
export interface FindingLike { id?: string; recipe: string; customer_task: string; strength: number; basis: string; status: string }
export type Qualification =
  | { status: 'qualified'; rule: 'three_issues' | 'single_issue_exception' | 'quick_win'; finding_ids: string[]; rationale?: string; rubric_version: number }
  | { status: 'held' | 'rejected'; reason: string; rubric_version: number; count: number };
/** Three independent sourced issues by default (different recipe and
 *  customer task, observed or owner-confirmed, not dismissed). A single
 *  strong issue qualifies only with an explicit rationale. */
export function qualify(findings: FindingLike[], pkg: LiePackage = lie(), exception?: { findingId: string; rationale: string }): Qualification {
  const r = pkg.rubric;
  const usable = findings.filter((f) => (f.basis === 'observed' || f.basis === 'owner_confirmed') && (f.status === 'open' || f.status === 'confirmed' || f.status === 'corrected'));
  const tasks = new Set<string>(), recipes = new Set<string>(), picked: FindingLike[] = [];
  for (const f of [...usable].sort((a, b) => b.strength - a.strength)) {
    if (tasks.has(f.customer_task) || recipes.has(f.recipe)) continue;
    tasks.add(f.customer_task); recipes.add(f.recipe); picked.push(f);
  }
  if (picked.length >= r.min_independent_issues) return { status: 'qualified', rule: 'three_issues', finding_ids: picked.map((f) => f.id ?? f.recipe), rubric_version: r.version };
  if (exception) {
    const f = usable.find((x) => (x.id ?? x.recipe) === exception.findingId);
    if (!f) return { status: 'held', reason: 'exception_finding_not_usable', rubric_version: r.version, count: picked.length };
    if (f.strength < r.single_issue_exception.min_strength) return { status: 'held', reason: 'exception_needs_strong_issue', rubric_version: r.version, count: picked.length };
    if (exception.rationale.trim().length < 15) return { status: 'held', reason: 'exception_needs_rationale', rubric_version: r.version, count: picked.length };
    return { status: 'qualified', rule: 'single_issue_exception', finding_ids: [exception.findingId], rationale: exception.rationale.trim(), rubric_version: r.version };
  }
  return { status: 'held', reason: picked.length ? 'fewer_than_three_independent_issues' : 'no_verified_issue', rubric_version: r.version, count: picked.length };
}

/** Quick Wins (#76 §3): one plain, sourced gap is enough — a confirmed
 *  missing website, a listed site that failed on two checks, a broken
 *  booking link, or no way to book or request work online. Hypotheses and
 *  dismissed findings never count. */
export const QUICK_WIN_RECIPES = ['no_website', 'credible_site', 'booking_link_broken', 'after_hours_route'] as const;
export function qualifyQuickWin(findings: FindingLike[], pkg: LiePackage = lie()): Qualification {
  const usable = findings.filter((f) => (f.basis === 'observed' || f.basis === 'owner_confirmed') && (f.status === 'open' || f.status === 'confirmed' || f.status === 'corrected'));
  const hit = QUICK_WIN_RECIPES.map((k) => usable.find((f) => f.recipe === k)).find(Boolean);
  if (hit) return { status: 'qualified', rule: 'quick_win', finding_ids: [hit.id ?? hit.recipe], rubric_version: pkg.rubric.version };
  return { status: 'held', reason: 'no_quick_win_gap', rubric_version: pkg.rubric.version, count: 0 };
}

// ── Can pay, trade tier and the lead score (package v2) ─────────────────
// The rubric above proves a business has a problem. These say whether it
// can afford to fix it, and put the best leads first. They read only what
// was listed (rating and review count from a Google Maps pull): a missing
// count is unknown, never low. The score orders leads; it never qualifies
// or rejects one.
export interface ListedRating { rating?: number | null; review_count?: number | null }
export type CanPayLevel = 'strong' | 'ok' | 'thin' | 'unknown';
export interface CanPay { level: CanPayLevel; share: number; reason: string }

/** Ability to pay from the listed reviews. `share` is 0..1 of the can-pay weight. */
export function canPay(l: ListedRating | null | undefined, pkg: LiePackage = lie()): CanPay {
  const r = pkg.rubric.can_pay;
  const unknownShare = pkg.rubric.lead_score?.unknown_can_pay_share ?? 0.4;
  const n = l?.review_count;
  if (!r || n == null) return { level: 'unknown', share: unknownShare, reason: 'No listed review count (not a Google Maps pull)' };
  const rating = l?.rating ?? null;
  const reviews = `${n.toLocaleString('en-US')} review${n === 1 ? '' : 's'}${rating != null ? `, ${rating.toFixed(1)} stars` : ''}`;
  if (n < r.min_reviews) return { level: 'thin', share: Math.max(0, Math.min(n / r.min_reviews, 1)) * 0.4, reason: `${reviews}: under ${r.min_reviews} reviews` };
  if (rating != null && rating < r.min_rating) return { level: 'thin', share: 0.4, reason: `${reviews}: rating under ${r.min_rating}` };
  if (n >= r.strong_reviews && rating != null) return { level: 'strong', share: 1, reason: `${reviews}: an established, busy business` };
  return { level: 'ok', share: 0.75, reason: `${reviews}: enough customers to afford the work` };
}

/** 1 (high job value) to 3 (low ticket). A trade not listed is tier 2. */
export function industryTier(industry: string | null | undefined, pkg: LiePackage = lie()): 1 | 2 | 3 {
  const t = pkg.industry_tiers;
  if (!t || !industry) return 2;
  return t.tier_1.includes(industry) ? 1 : t.tier_3.includes(industry) ? 3 : 2;
}

/** Free scrape only (rubric.can_pay.hold_modes): a business whose listed
 *  review count is known and tiny is too new to judge. Missing data never
 *  holds, and an owner exception is decided by the caller. */
export function tooNewToJudge(mode: string, l: ListedRating | null | undefined, pkg: LiePackage = lie()): boolean {
  const r = pkg.rubric.can_pay;
  return !!r && r.hold_modes.includes(mode) && l?.review_count != null && l.review_count < r.hold_below_reviews;
}

export interface LeadScore { score: number; need: number; can_pay: number; tier: 1 | 2 | 3; can_pay_level: CanPayLevel; owner_known: boolean; reasons: string[]; rubric_version: number }
/** One 0-100 number: need (strength of the verified issues that qualified
 *  the lead) + can pay + trade tier + a known owner. Deterministic. */
export function leadScore(i: { industry: string | null; strengths: number[]; listed?: ListedRating | null; ownerKnown: boolean }, pkg: LiePackage = lie()): LeadScore {
  const w = pkg.rubric.lead_score?.weights ?? { need: 40, can_pay: 35, tier: 15, owner_known: 10 };
  // Need: the three strongest issues, each on the recipes' 1-5 strength scale.
  const top = [...i.strengths].sort((a, b) => b - a).slice(0, 3);
  const needShare = Math.min(top.reduce((a, s) => a + Math.max(0, Math.min(s, 5)), 0) / 15, 1);
  const pay = canPay(i.listed, pkg);
  const tier = industryTier(i.industry, pkg);
  const tierShare = tier === 1 ? 1 : tier === 2 ? 0.5 : 0;
  const need = Math.round(needShare * w.need), can_pay = Math.round(pay.share * w.can_pay);
  const score = Math.max(0, Math.min(100, need + can_pay + Math.round(tierShare * w.tier) + (i.ownerKnown ? w.owner_known : 0)));
  const reasons = [
    `${top.length} verified issue${top.length === 1 ? '' : 's'}`,
    pay.reason,
    tier === 1 ? 'High job value trade' : tier === 3 ? 'Low ticket trade' : 'Mid ticket trade',
    i.ownerKnown ? 'Owner contact known' : 'Business line only',
  ];
  return { score, need, can_pay, tier, can_pay_level: pay.level, owner_known: i.ownerKnown, reasons, rubric_version: pkg.rubric.version };
}

/** The stored lead score of opportunity `o`, for ORDER BY. Null on leads
 *  qualified before package v2 until they are requalified. */
export const LEAD_SCORE_SQL = `(o.qualification->'lead_score'->>'score')::numeric`;

/** Third-party booking platforms linked or embedded on the pages
 *  (Square, Booksy, Vagaro, Fresha, Calendly, Housecall Pro, Jobber,
 *  ServiceTitan, ...). A business that books through one has online
 *  booking, even without a form of its own. */
export function bookingPlatforms(html: string, pkg: LiePackage = lie()): string[] {
  const links = [...html.matchAll(/(?:href|src|action)\s*=\s*["']https?:\/\/([^"'/?#\s:]+)(?::\d+)?([^"'?#\s]*)/gi)].map((m) => ({ host: m[1].toLowerCase(), path: m[2].toLowerCase() }));
  const onHost = (host: string, want: string) => host === want || host.endsWith(`.${want}`);
  const out: string[] = [];
  for (const [key, patterns] of Object.entries(pkg.booking_platforms ?? {})) {
    const hit = patterns.some((pat) => {
      const [h, ...rest] = pat.split('/');
      const path = rest.length ? `/${rest.join('/')}` : '';
      return links.some((l) => onHost(l.host, h) && (!path || l.path.startsWith(path)));
    });
    if (hit) out.push(key);
  }
  return out;
}

export type EvidenceState = 'confirmed' | 'observed' | 'unknown' | 'unavailable' | 'not_applicable';
/** Website presence from directory listings only (no fetch). Confirmed
 *  missing needs two independent sources that list the business with no
 *  website, or the owner's word; one empty field is only observed; a
 *  listed website means not_applicable. A failed fetch never feeds this. */
export function websitePresence(listings: Array<{ source: string; website: string | null }>, ownerSaysNone = false): { state: EvidenceState; sources: string[] } {
  if (listings.some((l) => ownDomain(l.website))) return { state: 'not_applicable', sources: [] };
  const sources = [...new Set(listings.map((l) => sourceFamily(l.source)))].sort();
  if (ownerSaysNone) return { state: 'confirmed', sources: [...sources, 'owner'] };
  if (sources.length >= 2) return { state: 'confirmed', sources };
  if (sources.length === 1) return { state: 'observed', sources };
  return { state: 'unknown', sources };
}
/** One family per independent directory ("google_maps" and "gmaps" are the same). */
export function sourceFamily(source: string): string {
  const s = source.toLowerCase();
  return s === 'google_maps' || s === 'gmaps' ? 'gmaps' : s === 'openstreetmap' ? 'osm' : s;
}
const SOURCE_LABEL: Record<string, string> = { gmaps: 'Google Maps', osm: 'OpenStreetMap', overture: 'Overture Places', owner: 'the owner' };
export const sourceLabel = (s: string) => SOURCE_LABEL[s] ?? s;

export function orderFindings<T extends { strength: number; basis: string; status: string }>(fs: T[]): T[] {
  const rank = (f: T) => (f.status === 'dismissed' ? -10 : 0) + (f.basis === 'owner_confirmed' ? 2 : f.basis === 'observed' ? 1 : 0) + f.strength * 2;
  return [...fs].sort((a, b) => rank(b) - rank(a));
}

/** Owner-direct only with an explicit published professional attribution
 *  or owner confirmation. A corroborated business number is still a
 *  business line. */
export function contactType(owner: { attribution?: string | null } | null | undefined): 'owner_direct' | 'business_line' {
  return owner && (owner.attribution === 'published' || owner.attribution === 'owner_confirmed') ? 'owner_direct' : 'business_line';
}

export function recommendOffer(industry: string | null, findings: Array<{ recipe: string; strength: number }>, pkg: LiePackage = lie()): Offer {
  const ind = industry ? pkg.industries[industry] : undefined;
  const growthSignals = findings.filter((f) => ['service_area', 'profile_match', 'proof_cadence', 'install_vs_repair'].includes(f.recipe)).length;
  const key = growthSignals >= 2 ? 'growth_launch' : ind?.expected_offer ?? 'website_booking_social';
  return pkg.offers.find((o) => o.key === key) ?? pkg.offers[0];
}

export function callCard(b: { name: string; industry: string | null }, findings: Array<Detected | (FindingLike & { observed: string; discovery_line: string; simple_service: string })>, offer: Offer) {
  const top = orderFindings(findings as Array<FindingLike & { observed: string; discovery_line: string; simple_service: string }>)[0];
  return {
    why_call: top ? `${top.observed}` : `Research is incomplete for ${b.name}.`,
    opening_offer: `${offer.label}${offer.opening_usd ? ` — $${offer.opening_usd.toLocaleString('en-US')}` : ''}: ${top ? top.simple_service : offer.reason}`,
    best_question: top ? top.discovery_line : 'How do most new customers reach you today?',
  };
}

// ── Time ────────────────────────────────────────────────────────────────
export function localTime(tz: string, at: Date): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', weekday: 'short', timeZoneName: 'short' }).format(at);
}
export function timezoneFor(state: string | null | undefined, pkg: LiePackage = lie()): string {
  return (state && (pkg.places_seed[state]?.timezone ?? usState(state)?.timezone)) || 'America/Denver';
}

// ── Palette and contrast (WCAG 2.2 SC 1.4.3) ────────────────────────────
export function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const lum = (rgb: [number, number, number]) => {
  const [r, g, b] = rgb.map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export function contrast(a: string, b: string): number {
  const x = hexToRgb(a), y = hexToRgb(b);
  if (!x || !y) return 0;
  const [h, l] = [lum(x), lum(y)].sort((p, q) => q - p);
  return Math.round(((h + 0.05) / (l + 0.05)) * 100) / 100;
}
export interface Palette { name: string; background: string; text: string; accent: string; button_text: string; checks: Array<{ pair: string; ratio: number; pass: boolean }> }
export function paletteChecks(p: Omit<Palette, 'checks'>): Palette {
  const pairs: Array<[string, string, string]> = [['text on background', p.text, p.background], ['button text on accent', p.button_text, p.accent], ['accent on background', p.accent, p.background]];
  return { ...p, checks: pairs.map(([pair, f, bg]) => { const ratio = contrast(f, bg); return { pair, ratio, pass: ratio >= (pair === 'accent on background' ? 3 : 4.5) }; }) };
}
export const NAMED: Record<string, string> = { red: '#C62828', blue: '#1F4E99', green: '#2E7D32', black: '#111111', navy: '#1F3A5F', orange: '#E8590C', yellow: '#F2C94C', purple: '#5B3A8C', teal: '#0F766E', gray: '#6B7280', grey: '#6B7280', white: '#FFFFFF', gold: '#C9A227', brown: '#6D4C41', pink: '#D63384' };
/** Two or three rendered concepts for a color word or hex. */
export function suggestPalettes(input: string, pkg: LiePackage = lie()): Palette[] {
  const word = input.trim().toLowerCase();
  const concepts = pkg.palette_concepts[word];
  const pick = (accent: string) => contrast('#FFFFFF', accent) >= contrast('#111111', accent) ? '#FFFFFF' : '#111111';
  if (concepts) return concepts.map(([name, accent, bg, text]) => paletteChecks({ name, accent, background: bg, text, button_text: pick(accent) }));
  const hex = NAMED[word] ?? (hexToRgb(word) ? (word.startsWith('#') ? word : `#${word}`).toUpperCase() : null);
  if (!hex) return [];
  return [
    paletteChecks({ name: `${input} on ivory`, accent: hex, background: '#FBF8F2', text: '#1F1F1F', button_text: pick(hex) }),
    paletteChecks({ name: `${input} on white`, accent: hex, background: '#FFFFFF', text: '#1B2430', button_text: pick(hex) }),
    paletteChecks({ name: `${input} on charcoal`, accent: hex, background: '#1E1E1E', text: '#F5F5F5', button_text: pick(hex) }),
  ];
}

// ── Questionnaire composition ───────────────────────────────────────────
export type Provenance = 'public_research' | 'caller_note' | 'owner_answer' | 'owner_correction';
export interface DraftField extends QField { prefill: { value: unknown; provenance: Provenance; source?: string | null } | null; order: number; removed?: boolean }
/** Core prompts plus the most relevant service modules, deduplicated by
 *  stable field id, ordered, and prefilled from research with provenance.
 *  Unknown stays empty. */
export function composeQuestionnaire(services: string[], known: Record<string, { value: unknown; provenance: Provenance; source?: string | null } | undefined>, pkg: LiePackage = lie(), maxModuleFields = 4): DraftField[] {
  const mods: string[] = [];
  for (const s of services) for (const m of pkg.service_modules[s] ?? []) if (!mods.includes(m)) mods.push(m);
  const seen = new Set<string>();
  const out: DraftField[] = [];
  const push = (f: QField) => { if (seen.has(f.id)) return; seen.add(f.id); out.push({ ...f, prefill: f.prefill_from && known[f.prefill_from] ? known[f.prefill_from]! : null, order: out.length }); };
  for (const f of pkg.question_bank) if (f.id !== 'module.details') push(f);
  // Service-specific details: the most relevant module fields only.
  // Every selected service gets its most relevant questions (mixed-service
  // paths), within a small total so the form stays near ten prompts.
  const per = mods.length <= 1 ? maxModuleFields : Math.max(1, Math.floor(maxModuleFields / mods.length));
  let budget = Math.max(maxModuleFields, Math.min(5, mods.length));
  for (const m of mods) { let n = per; for (const f of pkg.question_modules[m]?.fields ?? []) { if (n > 0 && budget > 0 && !seen.has(f.id)) { push(f); n--; budget--; } } }
  return out;
}
export function visibleFields(fields: DraftField[], answers: Record<string, unknown>): DraftField[] {
  return fields.filter((f) => !f.removed && (!f.show_if || f.show_if.in.includes(String(answers[f.show_if.field] ?? ''))));
}

// ── Territory recommendation ────────────────────────────────────────────
export interface TerritorySample { territory: string; checked: number; active: number; qualified: number; prior_contacts: number; meetings: number; wins: number }
export function rankTerritories(samples: TerritorySample[], pkg: LiePackage = lie()) {
  const score = (s: TerritorySample) => (s.checked ? s.qualified / s.checked : 0) * 100 + s.meetings * 5 + s.wins * 15 - s.prior_contacts * 0.5;
  const ranked = [...samples].sort((a, b) => score(b) - score(a));
  const [best, runner] = ranked;
  const cold = !best || best.checked < pkg.territory_policy.cohort_start_size;
  return {
    ranked: ranked.map((s) => ({ ...s, score: Math.round(score(s) * 10) / 10 })),
    recommended: best?.territory ?? null,
    why: best ? `${best.territory}: ${best.qualified} qualified of ${best.checked} checked${runner ? ` vs ${runner.territory}: ${runner.qualified} of ${runner.checked}` : ''}${best.meetings ? `, ${best.meetings} meetings` : ''}.` : 'No samples yet.',
    cold_start: cold, cold_start_note: cold ? pkg.territory_policy.cold_start : null,
  };
}

// ── Scoreboard math ─────────────────────────────────────────────────────
export function rate(n: number, d: number, name: string) {
  return { count: n, denominator: d, denominator_name: name, rate: d ? Math.round((n / d) * 1000) / 10 : null };
}
