import { clearSiteOwner, extractOwner, extraPhones, ownerFromGoogleProfile, saveFoundOwner, saveFoundPhones } from './lie-owner';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Queryable, Tx } from './db';
import { many, one, tx } from './db';
import type { Ctx, MembershipRef } from './context';
import { internal, requireRole } from './authz';
import { audit } from './audit';
import { conflict, invalid, notFound } from './errors';
import { enqueue } from './outbox';
import { namedFlagOn } from './config';
import { normalizeName } from './crypto';
import {
  addressKey, bookingPlatforms, businessKey, callCard, canonCity, contactType, detect, leadScore, lie, normalizePhone, ownDomain, qualify, qualifyQuickWin, rankTerritories, recommendOffer, screen,
  sourceFamily, sourceLabel, territoryCities, timezoneFor, tooNewToJudge, visibleText, websitePresence, type EvidenceState,
  type ListedRating, type Page, type RawCandidate, type RunLimits,
} from './lie-model';
import { allPlaces, fileTownsOf, inRadius, type Radius } from './places';
import { US_STATES, stateCode } from './us-states';

// LIE discovery: campaign → run → candidates → canonical business/branch →
// evidence/findings → opportunity. A run is a persisted job with a cursor
// into a versioned open-data extract; each step is one outbox job, so a
// refresh, a worker restart or a pause resumes the same run where it was.
// Ordinary code screens, dedupes and normalizes; public pages are fetched
// only under the run's ceilings and only when research is switched on.

export const MODES = ['free_scrape', 'high_demand', 'growth_signals', 'quick_wins'] as const;
const FILE_RE = /^[a-z0-9][a-z0-9._-]{0,80}\.ndjson$/i;
export const extractDir = () => process.env.LIE_EXTRACT_DIR || join(process.cwd(), 'ops', 'lie-data');

// ── Extract files (versioned open-data pools) ───────────────────────────
const fileCache = new Map<string, { mtime: number; rows: RawCandidate[] }>();
export function readExtract(file: string): RawCandidate[] {
  if (!FILE_RE.test(file)) throw invalid('Unknown extract file.');
  const p = join(extractDir(), basename(file));
  if (!existsSync(p)) throw notFound('extract');
  const mtime = statSync(p).mtimeMs;
  const hit = fileCache.get(p);
  if (hit && hit.mtime === mtime) return hit.rows;
  const rows = readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as RawCandidate).filter((r) => r && typeof r.name === 'string' && typeof r.source_id === 'string');
  fileCache.set(p, { mtime, rows });
  return rows;
}
export function listExtracts() {
  const dir = extractDir();
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => FILE_RE.test(f)).map((f) => {
    const rows = readExtract(f);
    const first = rows[0];
    const cities = new Map<string, number>();
    for (const r of rows) { const c = canonCity(r.address?.locality); if (c) cities.set(c, (cities.get(c) ?? 0) + 1); }
    return { file: f, records: rows.length, source: first?.source ?? 'unknown', release: first?.release ?? 'unknown', region: first?.region ?? null,
      cities: [...cities.entries()].sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, n })),
      attribution: [...new Set(rows.slice(0, 500).flatMap((r) => (r.attribution ?? []).map((a) => `${a.dataset} (${a.license})`)))].slice(0, 12) };
  });
}

// ── Catalog for the UI ──────────────────────────────────────────────────
export function catalog(ctx: Ctx) {
  internal(ctx);
  const p = lie();
  const recipes = new Map(p.recipes.map((r) => [r.key, r]));
  return {
    package_version: p.version,
    modes: MODES,
    industries: Object.entries(p.industries).map(([key, v]) => ({ key, label: v.label, demand: v.demand, expected_offer: p.offers.find((o) => o.key === v.expected_offer)?.label ?? v.expected_offer,
      common_problems: v.common.map((k) => recipes.get(k)?.customer_task ?? k) })),
    recipes: p.recipes.map((r) => ({ key: r.key, customer_task: r.customer_task, strength: r.strength })),
    offers: p.offers.map((o) => ({ ...o, fallback: undefined, has_internal_floor: Boolean(o.fallback) })),
    // Every state is selectable (#76 §1); seeded states carry their county lists.
    places: Object.fromEntries(US_STATES.map((st) => { const v = p.places_seed[st.code]; return [st.code, { name: st.name, source: v?.source ?? 'Census places file when imported; no seed list for this state', counties: v?.counties ?? {}, timezone: v?.timezone ?? st.timezone, seeded: !!v }]; })),
    limits_default: p.run_limits_default,
    post_call: p.post_call,
    roadmap: p.roadmap,
    providers: p.providers.map((x) => ({ key: x.key, role: x.role, paid: x.paid, how: x.how, state: providerState(ctx, x.key) })),
    extracts: listExtracts().map((e) => ({ ...e, cities: e.cities.slice(0, 200) })),
  };
}
/** Businesses per state, county and industry across the loaded extracts
 *  (supply for Find Leads recommendations). Cached per file version. */
const supplyCache = new Map<string, { mtime: number; rows: Array<{ state: string; county: string | null; industry: string; n: number }> }>();
export function extractSupply(): Map<string, Array<{ county: string | null; industry: string; n: number }>> {
  const out = new Map<string, Array<{ county: string | null; industry: string; n: number }>>();
  for (const e of listExtracts()) {
    const path = join(extractDir(), e.file);
    const mtime = existsSync(path) ? statSync(path).mtimeMs : 0;
    let hit = supplyCache.get(path);
    if (!hit || hit.mtime !== mtime) {
      const counts = new Map<string, { state: string; county: string | null; industry: string; n: number }>();
      for (const r of readExtract(e.file)) {
        const st = stateCode(r.address?.region) ?? stateCode(r.region);
        if (!st) continue;
        const county = countyOf(st, r.address?.locality);
        const k = `${st}|${county ?? ''}|${r.industry}`;
        const x = counts.get(k) ?? { state: st, county, industry: r.industry, n: 0 };
        x.n++; counts.set(k, x);
      }
      hit = { mtime, rows: [...counts.values()] };
      supplyCache.set(path, hit);
    }
    for (const r of hit.rows) (out.get(r.state) ?? (out.set(r.state, []), out.get(r.state)!)).push({ county: r.county, industry: r.industry, n: r.n });
  }
  return out;
}
export function providerState(ctx: Ctx, key: string): string {
  switch (key) {
    case 'overture_places': return listExtracts().length ? 'extract_loaded' : 'no_extract';
    case 'web_research': return ctx.providers.lie.fetchMode === 'off' ? 'off' : ctx.providers.lie.fetchMode;
    case 'registrar_lookup': return ctx.providers.lie.domainProvider === 'none' ? 'not_configured' : ctx.providers.lie.domainProvider;
    case 'census_places': return allPlaces().source === 'census_file' ? 'census_file' : 'seed_list';
    case 'osm_extract': return namedFlagOn(ctx.cfg, 'OPS_FLAG_LIE_OSM_PULL') ? 'pull_on' : listExtracts().some((e) => e.source === 'osm') ? 'extract_loaded' : 'off';
    case 'maps_scraper': return !process.env.OPS_MAPS_SCRAPER_URL?.trim() ? 'not_configured' : namedFlagOn(ctx.cfg, 'OPS_FLAG_LIE_MAPS_PULL') ? 'pull_on' : 'configured_flag_off';
    case 'browser_render': return ctx.providers.lie.browserAudit ? 'worker' : 'off';
    case 'google_places': return 'not_configured';
    default: return 'not_configured';
  }
}

// ── Preferences (standing, versioned) ───────────────────────────────────
export async function getPreferences(q: Queryable, m: Pick<MembershipRef, 'organizationId' | 'id'>) {
  const row = await one<{ version: number; prefs: Record<string, unknown> }>(q,
    `select version, prefs from ops.lie_preferences where organization_id=$1 and (membership_id=$2 or membership_id is null) order by (membership_id is null), version desc limit 1`, [m.organizationId, m.id]);
  return row ?? { version: 0, prefs: lie().preferences_default };
}
export async function savePreferences(ctx: Ctx, prefs: Record<string, unknown>) {
  const m = internal(ctx);
  return tx(ctx.db, async (c) => {
    await c.query('select pg_advisory_xact_lock(hashtext($1))', [`lie.prefs:${m.id}`]);
    const cur = await one<{ v: number }>(c, `select coalesce(max(version),0) as v from ops.lie_preferences where organization_id=$1 and membership_id=$2`, [m.organizationId, m.id]);
    const version = cur!.v + 1;
    await c.query(`insert into ops.lie_preferences (organization_id, membership_id, version, prefs, created_by) values ($1,$2,$3,$4,$2)`, [m.organizationId, m.id, version, JSON.stringify(prefs)]);
    await audit(c, ctx, { action: 'lie.preferences_save', subjectType: 'lie_preferences', subjectId: m.id, outcome: 'succeeded', version });
    return { version };
  });
}

// ── Campaigns ───────────────────────────────────────────────────────────
export interface CampaignInput {
  name: string; mode: (typeof MODES)[number]; territoryMode: 'user_selected' | 'agent_recommended'; state: string; counties: string[]; cities: string[];
  industries: string[]; problemFilters: string[]; forClientId?: string | null;
  /** MB-4.10: optional radius search around a point (miles). */
  radius?: Radius | null; signal?: { date: string; description: string; source_url: string; kind: 'weather_warning' | 'documented_impact' | 'opening' | 'expansion' | 'new_service' } | null;
}
export async function createCampaign(ctx: Ctx, i: CampaignInput) {
  const m = internal(ctx);
  const p = lie();
  for (const ind of i.industries) if (!p.industries[ind]) throw invalid(`Unknown industry: ${ind}`);
  for (const f of i.problemFilters) if (!p.recipes.some((r) => r.key === f)) throw invalid(`Unknown problem filter: ${f}`);
  if ((i.mode === 'high_demand' || i.mode === 'growth_signals') && !i.signal) throw invalid(i.mode === 'high_demand' ? 'High Demand needs a dated signal with its source.' : 'Growth Signals needs a dated opening, expansion or new service with its source.');
  if (i.mode === 'high_demand' && i.signal && !['weather_warning', 'documented_impact'].includes(i.signal.kind)) throw invalid('High Demand signals are a weather warning or a documented impact.');
  let recommendation = null;
  if (i.territoryMode === 'agent_recommended') recommendation = await recommendTerritory(ctx, { state: i.state, industries: i.industries });
  return tx(ctx.db, async (c) => {
    const row = (await one<{ id: string }>(c,
      `insert into ops.lie_campaigns (organization_id, name, for_client_id, mode, territory_mode, state, counties, cities, industries, problem_filters, signal, recommendation, created_by, radius)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning id`,
      [m.organizationId, i.name.trim(), i.forClientId ?? null, i.mode, i.territoryMode, i.state, i.counties, i.cities, i.industries, i.problemFilters,
        i.signal ? JSON.stringify(i.signal) : null, recommendation ? JSON.stringify(recommendation) : null, m.id, i.radius ? JSON.stringify(i.radius) : null]))!;
    await audit(c, ctx, { action: 'lie.campaign_create', subjectType: 'lie_campaign', subjectId: row.id, outcome: 'succeeded', metadata: { mode: i.mode, state: i.state, ...(i.radius ? { radius: i.radius } : {}) } });
    return { id: row.id, recommendation };
  });
}
export async function listCampaigns(ctx: Ctx) {
  const m = internal(ctx);
  return many(ctx.db, `select c.*, (select count(*)::int from ops.lie_opportunities o where o.campaign_id=c.id) as opportunities,
                         (select count(*)::int from ops.lie_runs r where r.campaign_id=c.id) as runs
                         from ops.lie_campaigns c where c.organization_id=$1 and c.archived_at is null order by c.created_at desc limit 200`, [m.organizationId]);
}

/** Territory comparison from this org's own history: sample size, active
 *  and qualified counts, prior contacts and outcomes per city. */
export async function recommendTerritory(ctx: Ctx, f: { state: string; industries: string[] }) {
  const m = internal(ctx);
  const rows = await many<{ territory: string; checked: number; active: number; qualified: number; prior_contacts: number; meetings: number; wins: number }>(ctx.db,
    `select coalesce(b.hq_city,'Unknown') as territory,
            count(distinct b.id)::int as checked,
            count(distinct b.id) filter (where b.activity='active')::int as active,
            count(distinct o.id) filter (where o.status not in ('held'))::int as qualified,
            count(distinct a.opportunity_id)::int as prior_contacts,
            count(distinct o.id) filter (where o.status in ('booked','meeting_held','proposal','won'))::int as meetings,
            count(distinct o.id) filter (where o.status='won')::int as wins
       from ops.lie_businesses b
       left join ops.lie_opportunities o on o.business_id=b.id
       left join ops.lie_call_attempts a on a.opportunity_id=o.id
      where b.organization_id=$1 and b.state=$2 and ($3::text[] = '{}' or b.industry = any($3))
      group by 1`, [m.organizationId, f.state, f.industries]);
  // Cities in the seed list with no history are listed as zero samples.
  const seen = new Set(rows.map((r) => r.territory));
  for (const cities of Object.values(lie().places_seed[f.state]?.counties ?? {})) for (const c of cities) if (!seen.has(c)) rows.push({ territory: c, checked: 0, active: 0, qualified: 0, prior_contacts: 0, meetings: 0, wins: 0 });
  return rankTerritories(rows);
}

// ── Runs ────────────────────────────────────────────────────────────────
export interface RunInput { target?: number; file: string; limits?: Partial<RunLimits>; overrides?: Record<string, unknown>; idempotencyKey: string }
export async function createRun(ctx: Ctx, campaignId: string, i: RunInput) {
  return createRunFor(ctx, internal(ctx), campaignId, i);
}
/** The run itself, for a named member. `createRun` is the signed-in
 *  caller; lead autopilot passes the person who switched it on and a
 *  `startOffset`, so a daily run continues where the last one stopped in
 *  the extract and nothing is researched twice. */
export async function createRunFor(ctx: Ctx, m: Pick<MembershipRef, 'organizationId' | 'id'>, campaignId: string, i: RunInput & { startOffset?: number }) {
  const p = lie();
  const rows = readExtract(i.file);
  const prefs = await getPreferences(ctx.db, m);
  const limits: RunLimits = { ...p.run_limits_default, ...(i.limits ?? {}) };
  for (const [k, v] of Object.entries(limits)) if (!Number.isInteger(v) || v < 0 || v > 100_000) throw invalid(`Limit ${k} must be a whole number from 0 to 100000.`);
  if (limits.per_page < 1 || limits.per_page > 500) throw invalid('Page size is 1 to 500.');
  const target = i.target ?? (prefs.prefs.default_candidate_count as number) ?? 300;
  if (target < 1 || target > 30_000) throw invalid('Batch size is 1 to 30,000.');
  const first = rows[0];
  const startOffset = i.startOffset ?? 0;
  if (!Number.isInteger(startOffset) || startOffset < 0 || startOffset > rows.length) throw invalid('Start position is outside the extract.');
  return tx(ctx.db, async (c) => {
    const camp = await one<{ id: string }>(c, `select id from ops.lie_campaigns where id=$1 and organization_id=$2 and archived_at is null`, [campaignId, m.organizationId]);
    if (!camp) throw notFound('campaign');
    const dup = await one<{ id: string }>(c, `select id from ops.lie_runs where organization_id=$1 and idempotency_key=$2`, [m.organizationId, i.idempotencyKey]);
    if (dup) return { id: dup.id, replayed: true };
    const attribution = [...new Set(rows.slice(0, 2000).flatMap((r) => (r.attribution ?? []).map((a) => JSON.stringify({ dataset: a.dataset, license: a.license }))))].map((s) => JSON.parse(s));
    const run = (await one<{ id: string }>(c,
      `insert into ops.lie_runs (organization_id, campaign_id, status, target, source_kind, source_release, source_attribution, cursor, limits, preferences_version, overrides, idempotency_key, created_by, started_at)
       values ($1,$2,'running',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, now()) returning id`,
      [m.organizationId, campaignId, target, sourceKindOf(first?.source), first?.release ?? 'unknown',
        JSON.stringify(attribution), JSON.stringify({ file: basename(i.file), offset: startOffset, step: 0, total: rows.length }), JSON.stringify(limits), prefs.version,
        JSON.stringify({ ...(i.overrides ?? {}), package_version: p.version }), i.idempotencyKey, m.id]))!;
    await enqueueStep(c, m.organizationId, run.id, 0, ctx.correlationId);
    await audit(c, ctx, { action: 'lie.run_create', subjectType: 'lie_run', subjectId: run.id, outcome: 'succeeded', metadata: { target, file: basename(i.file), limits } });
    return { id: run.id, replayed: false };
  });
}
/** lie_runs.source_kind for an extract's first record. */
export function sourceKindOf(source: string | undefined): 'overture' | 'osm' | 'gmaps' | 'fixture' {
  const f = source ? sourceFamily(source) : '';
  return f === 'overture' ? 'overture' : f === 'osm' ? 'osm' : f === 'gmaps' ? 'gmaps' : 'fixture';
}
const enqueueStep = (q: Queryable, orgId: string, runId: string, step: number, correlationId: string, runAfter?: Date) =>
  enqueue(q, { organizationId: orgId, kind: 'lie.run_step', dedupeKey: `lie.run:${runId}:${step}`, payload: { runId }, correlationId, runAfter, maxAttempts: 5 });

interface RunRow { id: string; organization_id: string; campaign_id: string; status: string; target: number; cursor: { file: string; offset: number; step: number; total: number }; limits: RunLimits; usage: { pages: number; browser_seconds: number; tokens: number; cash_cents: number }; stage_counts: Record<string, number>; failures: Array<Record<string, unknown>> }
interface CampaignRow { id: string; mode: string; state: string; counties: string[]; cities: string[]; industries: string[]; problem_filters: string[]; signal: Record<string, string> | null; radius?: Radius | null }

export async function setRunStatus(ctx: Ctx, runId: string, action: 'pause' | 'resume' | 'cancel') {
  const m = internal(ctx);
  return tx(ctx.db, async (c) => {
    const r = await one<RunRow>(c, `select * from ops.lie_runs where id=$1 and organization_id=$2 for update`, [runId, m.organizationId]);
    if (!r) throw notFound('run');
    const next = action === 'pause' ? 'paused' : action === 'cancel' ? 'cancelled' : 'running';
    const from: Record<string, string[]> = { pause: ['running', 'queued'], cancel: ['running', 'queued', 'paused', 'failed'], resume: ['paused', 'failed'] };
    if (!from[action].includes(r.status)) {
      if (r.status === next) return { status: r.status, replayed: true };
      throw conflict('bad_state', `This run is ${r.status}.`);
    }
    const cursor = { ...r.cursor, step: r.cursor.step + 1 };
    await c.query(`update ops.lie_runs set status=$2, cursor=$3, last_error=null, updated_at=now(), finished_at=case when $2 in ('cancelled') then now() else null end where id=$1`, [runId, next, JSON.stringify(cursor)]);
    if (action === 'resume') await enqueueStep(c, r.organization_id, runId, cursor.step, ctx.correlationId);
    await audit(c, ctx, { action: `lie.run_${action}`, subjectType: 'lie_run', subjectId: runId, outcome: 'succeeded' });
    return { status: next, replayed: false };
  });
}

async function suppressed(q: Queryable, orgId: string, phone: string | null, domain: string | null, businessId: string | null) {
  return Boolean(await one(q, `select 1 from ops.lie_suppressions where organization_id=$1 and lifted_at is null and ((phone_e164 is not null and phone_e164=$2) or (website_domain is not null and website_domain=$3) or (business_id is not null and business_id=$4)) limit 1`,
    [orgId, phone, domain, businessId]));
}

async function upsertBusiness(c: Tx, orgId: string, r: RawCandidate, state: string, county: string | null) {
  const phone = normalizePhone(r.phones?.[0]);
  const website = r.websites?.find((w) => ownDomain(w)) ?? null;
  const key = businessKey({ name: r.name, website, phone, city: r.address?.locality });
  const src = { source: r.source, release: r.release, source_id: r.source_id, attribution: r.attribution ?? [] };
  const b = (await one<{ id: string; created: boolean }>(c,
    `insert into ops.lie_businesses (organization_id, dedupe_key, name, normalized_name, parent, website, website_domain, phone_e164, hq_city, hq_county, state, timezone, industry, independence, activity, sources)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
     on conflict (organization_id, dedupe_key) do update set sources = case when ops.lie_businesses.sources @> $16 then ops.lie_businesses.sources else ops.lie_businesses.sources || $16 end, updated_at=now()
     returning id, (xmax = 0) as created`,
    [orgId, key, r.name.trim(), normalizeName(r.name), r.brand ?? null, website, ownDomain(website), phone, canonCity(r.address?.locality), county, state, timezoneFor(state), r.industry,
      r.brand ? 'corporate' : 'unknown', r.operating_status === 'open' ? 'active' : r.operating_status === 'permanently_closed' ? 'closed' : 'unknown', JSON.stringify([src])]))!;
  const ak = addressKey(r.address ?? {});
  const br = await one<{ id: string; created: boolean }>(c,
    `insert into ops.lie_branches (organization_id, business_id, address_key, address, city, county, phone_e164, lat, lon, source_ids)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,array[$10]) on conflict (organization_id, business_id, address_key)
     do update set source_ids = case when $10 = any(ops.lie_branches.source_ids) then ops.lie_branches.source_ids else ops.lie_branches.source_ids || $10 end
     returning id, (xmax = 0) as created`,
    [orgId, b.id, ak, JSON.stringify(r.address ?? {}), canonCity(r.address?.locality), county, phone, r.lat ?? null, r.lon ?? null, r.source_id]);
  return { businessId: b.id, branchId: br!.id, businessCreated: b.created, branchCreated: br!.created, phone, domain: ownDomain(website), website };
}

const countyOf = (state: string, city: string | null | undefined) => {
  if (!city) return null;
  const want = canonCity(city);
  for (const [county, cities] of Object.entries(lie().places_seed[state]?.counties ?? {})) if (cities.some((c) => canonCity(c) === want)) return county;
  // Any state: the Census places file, when imported, knows the county.
  return allPlaces().places.find((p) => p.state === state && p.county && p.name === want)?.county ?? null;
};

/** Links on the home page worth one more fetch (contact, booking, quote). */
export function followLinks(home: Page, max: number): Array<{ url: string; label: string }> {
  if (!home.html || max <= 0) return [];
  const out: Array<{ url: string; label: string; rank: number }> = [];
  const base = home.finalUrl ?? home.url;
  for (const m of home.html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi)) {
    const label = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    // Contact and booking pages first (findings need them); About/Team pages
    // (#79: where owners are named) only with pages to spare.
    const rank = /\b(contact|book|schedule|quote|estimate|appointment|request)\b/i.test(label) ? 0 : /\b(about|team|our story|meet)\b/i.test(label) ? 1 : -1;
    if (rank < 0) continue;
    let u: URL;
    try { u = new URL(m[1], base); } catch { continue; }
    if (!/^https?:$/.test(u.protocol) || u.href === base || out.some((o) => o.url === u.href)) continue;
    out.push({ url: u.href, label: label.slice(0, 60), rank });
  }
  return out.sort((a, b) => a.rank - b.rank).slice(0, max).map(({ url, label }) => ({ url, label }));
}

/** One bounded step of a run (outbox job `lie.run_step`). Idempotent: the
 *  cursor only advances in the same transaction that records the page, and
 *  candidates are unique per (run, source id). */
export async function runStep(ctx: Ctx, runId: string): Promise<'continued' | 'done' | 'idle'> {
  const r0 = await one<RunRow>(ctx.db, `select * from ops.lie_runs where id=$1`, [runId]);
  if (!r0 || r0.status !== 'running') return 'idle';
  const camp = (await one<CampaignRow>(ctx.db, `select * from ops.lie_campaigns where id=$1`, [r0.campaign_id]))!;
  // Towns of the chosen counties from the seed list and, when imported, the Census places file.
  const scopeCities = [...new Set([...territoryCities(lie(), camp.state, camp.counties ?? [], camp.cities ?? []), ...fileTownsOf(camp.state, camp.counties ?? [])])];
  const rows = readExtract(r0.cursor.file);
  const slice = rows.slice(r0.cursor.offset, r0.cursor.offset + r0.limits.per_page);
  const orgId = r0.organization_id;
  const counts: Record<string, number> = { ...r0.stage_counts };
  const bump = (k: string, n = 1) => { counts[k] = (counts[k] ?? 0) + n; };
  const usage = { ...r0.usage };
  const failures = [...r0.failures];
  let processed = 0;
  let limitHit: string | null = null;
  for (const raw of slice) {
    // Evidence fetches happen outside a transaction (network), then the
    // candidate is recorded in one.
    if (usage.pages >= r0.limits.pages && ctx.providers.lie.fetchMode !== 'off') { limitHit = 'page ceiling reached'; break; }
    processed++;
    bump('scanned');
    const sc = screen(raw, { industries: camp.industries, cities: scopeCities });
    if (sc.stage === 'rejected' && (sc.reason === 'industry_not_selected' || sc.reason === 'outside_territory')) { bump('out_of_scope'); continue; }
    // Radius search: outside the circle, or no coordinates to place it, is out of scope.
    if (camp.radius && !inRadius(camp.radius, raw)) { bump('out_of_scope'); bump('outside_radius'); continue; }
    const pre = await tx(ctx.db, async (c) => {
      const exists = await one<{ id: string }>(c, `select id from ops.lie_candidates where run_id=$1 and source_id=$2`, [runId, raw.source_id]);
      if (exists) return null;
      const county = countyOf(camp.state, raw.address?.locality);
      const b = await upsertBusiness(c, orgId, raw, camp.state, county);
      let stage: string = sc.stage, reason: string | null = sc.stage === 'raw' ? null : sc.reason;
      if (await suppressed(c, orgId, b.phone, b.domain, b.businessId)) { stage = 'suppressed'; reason = 'do_not_contact'; }
      else if (stage === 'raw') {
        const opp = await one(c, `select 1 from ops.lie_opportunities where organization_id=$1 and business_id=$2 and campaign_id=$3`, [orgId, b.businessId, camp.id]);
        const seenInRun = await one(c, `select 1 from ops.lie_candidates where run_id=$1 and business_id=$2 and stage <> 'duplicate'`, [runId, b.businessId]);
        if (opp || seenInRun) { stage = 'duplicate'; reason = b.branchCreated ? 'additional_branch_of_known_business' : 'same_business'; }
      }
      const cand = (await one<{ id: string }>(c, `insert into ops.lie_candidates (organization_id, run_id, source_id, raw, stage, reason, business_id, branch_id) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
        [orgId, runId, raw.source_id, JSON.stringify(raw), stage, reason, b.businessId, b.branchId]))!;
      // #79: the Google profile owner field, when the listing has one (unverified).
      if (b.businessId && raw.google_owner) {
        const g = ownerFromGoogleProfile(raw.google_owner, raw.name, raw.google_link ?? null);
        if (g) await saveFoundOwner(c, b.businessId, g, ctx.now());
      }
      return { candId: cand.id, stage, reason, ...b };
    });
    if (!pre) { bump('already_recorded'); continue; }
    bump(pre.stage);
    if (pre.stage !== 'raw') continue;
    if (raw.rating != null || raw.review_count != null) await recordCheck(ctx.db, orgId, pre.businessId, runId, 'listed_rating', 'observed', { rating: raw.rating ?? null, review_count: raw.review_count ?? null, source: sourceFamily(raw.source) }, ctx.now());
    if (!pre.website) {
      // An empty directory website field is not evidence of no website: it is
      // 'observed' from one source. Two independent sources (or the owner)
      // make it 'confirmed', which Quick Wins accepts as its gap (#76 §4).
      const presence = await websiteEvidence(ctx, orgId, pre.businessId, runId);
      let stage = 'held', reason = presence.state === 'not_applicable' ? 'website_listed_elsewhere_needs_review' : `website_${presence.state}_needs_verification`;
      if (camp.mode === 'quick_wins' && presence.state === 'confirmed') {
        const q = await requalify(ctx.db, orgId, pre.businessId, camp, runId);
        if (q.status === 'qualified') { stage = 'qualified'; reason = q.rule; } else reason = q.reason;
      }
      await ctx.db.query(`update ops.lie_candidates set stage=$2, reason=$3, updated_at=now() where id=$1`, [pre.candId, stage, reason]);
      bump('raw', -1); bump(stage);
      continue;
    }
    const ev = await reviewBusiness(ctx, { orgId, runId, businessId: pre.businessId, website: pre.website, industry: raw.industry, listingPhone: pre.phone, limits: r0.limits, usage });
    if (ev.failure) failures.push({ source_id: raw.source_id, at: new Date().toISOString(), ...ev.failure });
    const q = await requalify(ctx.db, orgId, pre.businessId, camp, runId);
    const stage = ev.retry ? 'retry' : q.status === 'qualified' ? 'qualified' : ev.skipped ? 'checked' : 'held';
    const reason = ev.retry ? ev.reasonText : q.status === 'qualified' ? q.rule : ev.skipped ? 'awaiting_verification_research_off' : q.reason;
    await ctx.db.query(`update ops.lie_candidates set stage=$2, reason=$3, updated_at=now() where id=$1`, [pre.candId, stage, reason]);
    bump('raw', -1); bump(stage);
  }
  // Record progress atomically with the cursor.
  return tx(ctx.db, async (c) => {
    const r = await one<RunRow>(c, `select * from ops.lie_runs where id=$1 for update`, [runId]);
    if (!r || r.status !== 'running' || r.cursor.offset !== r0.cursor.offset) return 'idle' as const;
    const offset = r.cursor.offset + processed;
    const qualified = (await one<{ n: number }>(c, `select count(*)::int as n from ops.lie_candidates where run_id=$1 and stage='qualified'`, [runId]))!.n;
    const step = r.cursor.step + 1;
    const cursor = { ...r.cursor, offset, step };
    let status = 'running', shortfall: string | null = null;
    if (qualified >= r.target) status = 'completed';
    else if (limitHit) status = 'paused';
    else if (offset >= rows.length) {
      status = 'shortfall';
      shortfall = `Pool exhausted: ${qualified} of ${r.target} qualified after ${offset} records. No duplicates or weak leads were added to fill the gap.`;
    }
    await c.query(`update ops.lie_runs set status=$2, cursor=$3, stage_counts=$4, usage=$5, failures=$6, shortfall_reason=$7, last_error=$8, updated_at=now(),
                   finished_at=case when $2 in ('completed','shortfall') then now() else null end where id=$1`,
      [runId, status, JSON.stringify(cursor), JSON.stringify(counts), JSON.stringify(usage), JSON.stringify(failures.slice(-200)), shortfall, limitHit]);
    if (status === 'running') await enqueueStep(c, orgId, runId, step, ctx.correlationId);
    return status === 'running' ? 'continued' as const : 'done' as const;
  });
}

// ── Evidence checks (#76 §4) ────────────────────────────────────────────
async function recordCheck(q: Queryable, orgId: string, businessId: string, runId: string | null, key: string, state: EvidenceState, detail: Record<string, unknown>, at: Date) {
  await q.query(`insert into ops.lie_evidence (organization_id, business_id, run_id, kind, outcome, check_key, state, detail, checked_at) values ($1,$2,$3,'check','ok',$4,$5,$6,$7)`,
    [orgId, businessId, runId, key, state, JSON.stringify(detail), at]);
}

/** Website presence across every directory record of this business (and
 *  any record with the same phone), recorded as a check. When confirmed,
 *  the sourced `no_website` finding is written; an owner can also confirm
 *  it by hand (a no_website finding with basis owner_confirmed). */
async function websiteEvidence(ctx: Ctx, orgId: string, businessId: string, runId: string | null) {
  const rows = await many<{ source: string; website: string | null; checked: Date }>(ctx.db,
    `select c.raw->>'source' as source, coalesce(b.website, (select w from jsonb_array_elements_text(coalesce(c.raw->'websites','[]'::jsonb)) as w limit 1)) as website, c.created_at as checked
       from ops.lie_candidates c join ops.lie_businesses b on b.id=c.business_id
      where c.organization_id=$1 and (c.business_id=$2 or (b.phone_e164 is not null and b.phone_e164=(select phone_e164 from ops.lie_businesses where id=$2)))`, [orgId, businessId]);
  const owner = await one(ctx.db, `select 1 from ops.lie_findings where business_id=$1 and recipe='no_website' and basis='owner_confirmed' and status<>'dismissed'`, [businessId]);
  const presence = websitePresence(rows.map((r) => ({ source: r.source ?? 'unknown', website: r.website })), !!owner);
  const now = ctx.now();
  await recordCheck(ctx.db, orgId, businessId, runId, 'website_presence', presence.state, { sources: presence.sources, listings: rows.length }, now);
  if (presence.state === 'confirmed' && !owner) {
    const r = lie().recipes.find((x) => x.key === 'no_website')!;
    const dates = [...new Set(rows.map((x) => new Date(x.checked).toISOString().slice(0, 10)))].join(', ');
    const observed = r.observed_template.replace('{sources}', presence.sources.map(sourceLabel).join(' and ')).replace('{dates}', dates || now.toISOString().slice(0, 10));
    await ctx.db.query(`insert into ops.lie_findings (organization_id, business_id, recipe, recipe_version, finding_key, customer_task, observed, hypothesis, alternative, discovery_line, simple_service, technical_scope, source_url, path_inspected, checked_at, strength, basis)
                        values ($1,$2,'no_website',$3,'no_website',$4,$5,$6,$7,$8,$9,$10,null,$11,$12,$13,'observed')
                        on conflict (organization_id, business_id, finding_key) do update set observed=excluded.observed, checked_at=excluded.checked_at, path_inspected=excluded.path_inspected, updated_at=now()
                        where ops.lie_findings.status not in ('corrected','dismissed','confirmed')`,
      [orgId, businessId, r.version, r.customer_task, observed, r.hypothesis, r.alternative, r.discovery_line, r.simple_service, r.technical_scope, `directory listings: ${presence.sources.join(', ')}`, now, r.strength]);
  }
  return presence;
}

/** Deterministic checks of the fetched pages. A page that did not load is
 *  'unavailable' (never proof the site is missing); a skipped fetch is
 *  'unknown'. */
export function siteChecks(pages: Page[]): Array<{ check_key: string; state: EvidenceState; detail: Record<string, unknown> }> {
  const home = pages.find((p) => !p.via);
  if (!home) return [];
  if (home.outcome === 'skipped') return [{ check_key: 'site_reachable', state: 'unknown', detail: { reason: 'research_off' } }];
  if (home.outcome !== 'ok') return [{ check_key: 'site_reachable', state: 'unavailable', detail: { outcome: home.outcome, status: home.status ?? null } }];
  const ok = pages.filter((p) => p.outcome === 'ok' && p.html);
  const html = ok.map((p) => p.html!).join('\n');
  const text = ok.map((p) => visibleText(p.html!)).join(' ');
  const finalUrl = home.finalUrl ?? home.url;
  const platforms = bookingPlatforms(html);
  const socials = [...new Set([...html.matchAll(/href\s*=\s*["']https?:\/\/(?:www\.)?(facebook|instagram|tiktok|youtube|linkedin|nextdoor|yelp)\.com/gi)].map((m) => m[1].toLowerCase()))];
  return [
    { check_key: 'site_reachable', state: 'observed', detail: { status: home.status ?? null, final_url: finalUrl } },
    { check_key: 'https', state: 'observed', detail: { https: finalUrl.startsWith('https://') } },
    { check_key: 'mobile_viewport', state: 'observed', detail: { present: /<meta[^>]+name\s*=\s*["']viewport["']/i.test(home.html ?? '') } },
    { check_key: 'tap_to_call', state: 'observed', detail: { present: /href\s*=\s*["']tel:/i.test(html) } },
    { check_key: 'online_booking', state: 'observed', detail: { platforms, form: /<form[\s>]/i.test(html), present: platforms.length > 0 || /<form[\s>]/i.test(html) } },
    { check_key: 'socials', state: 'observed', detail: { present: socials.length > 0, networks: socials } },
    { check_key: 'hours', state: 'observed', detail: { present: /\b(\d{1,2}(:\d{2})?\s*(am|a\.m\.)\s*(-|–|to)\s*\d{1,2}(:\d{2})?\s*(pm|p\.m\.)|open 24 hours|hours)\b/i.test(text) } },
  ];
}

/** Gated browser audit (#76 §0, §4): Lighthouse and a screenshot come only
 *  from a separate worker (OPS_BROWSER_AUDIT_URL, OPS_FLAG_LIE_BROWSER_AUDIT),
 *  never Chromium inside this container, and only within the run's
 *  browser_seconds ceiling (0 by default, so nothing runs unless raised). */
async function browserAudit(ctx: Ctx, i: { orgId: string; runId: string; businessId: string; url: string; limits: RunLimits; usage: RunRow['usage']; now: Date }) {
  const prov = ctx.providers.lie;
  if (!prov.browserAudit || i.usage.browser_seconds >= i.limits.browser_seconds) return;
  const r = await prov.browserAudit(i.url).catch(() => null);
  if (!r) { await recordCheck(ctx.db, i.orgId, i.businessId, i.runId, 'browser_audit', 'unavailable', { url: i.url }, i.now); return; }
  i.usage.browser_seconds += Math.max(1, Math.ceil(r.seconds ?? 30));
  await ctx.db.query(`insert into ops.lie_evidence (organization_id, business_id, run_id, kind, url, outcome, state, detail, checked_at) values ($1,$2,$3,'lighthouse',$4,'ok','observed',$5,$6)`,
    [i.orgId, i.businessId, i.runId, i.url, JSON.stringify({ scores: r.scores, provider: prov.browserAuditProvider ?? 'worker' }), i.now]);
  if (r.screenshotUrl) await ctx.db.query(`insert into ops.lie_evidence (organization_id, business_id, run_id, kind, url, outcome, state, detail, checked_at) values ($1,$2,$3,'screenshot',$4,'ok','observed',$5,$6)`,
    [i.orgId, i.businessId, i.runId, i.url, JSON.stringify({ image_url: r.screenshotUrl, viewport: r.viewport ?? null }), i.now]);
}

async function reviewBusiness(ctx: Ctx, i: { orgId: string; runId: string; businessId: string; website: string; industry: string; listingPhone: string | null; limits: RunLimits; usage: RunRow['usage'] }) {
  const now = ctx.now();
  const prov = ctx.providers.lie;
  const home = await prov.fetchPage(i.website, now);
  if (home.outcome !== 'skipped') i.usage.pages++;
  const pages: Page[] = [home];
  if (home.outcome === 'ok') {
    for (const l of followLinks(home, Math.min(i.limits.pages_per_business - 1, i.limits.pages - i.usage.pages))) {
      const p = await prov.fetchPage(l.url, now);
      i.usage.pages++;
      pages.push({ ...p, via: { label: l.label, from: home.finalUrl ?? home.url } });
    }
  }
  const prior = (await one<{ n: number }>(ctx.db, `select count(*)::int as n from ops.lie_evidence where business_id=$1 and kind='website' and outcome in ('not_found','error')`, [i.businessId]))!.n;
  const det = detect(pages, { phone: i.listingPhone, source: 'discovery record' }, i.industry, lie(), prior);
  await tx(ctx.db, async (c) => {
    for (const p of pages) {
      await c.query(`insert into ops.lie_evidence (organization_id, business_id, run_id, kind, url, final_url, outcome, http_status, frame_allowed, capture, checked_at)
                     values ($1,$2,$3,'website',$4,$5,$6,$7,$8,$9,$10)`,
        [i.orgId, i.businessId, i.runId, p.url, p.finalUrl ?? null, p.outcome, p.status ?? null, p.frameAllowed ?? null,
          JSON.stringify({ title: /<title[^>]*>([^<]{0,140})/i.exec(p.html ?? '')?.[1]?.trim() ?? null, via: p.via ?? null, viewport: '1280x800', text_bytes: p.html?.length ?? 0 }), p.checkedAt]);
    }
    for (const f of det.findings) {
      // Never overwrite an owner correction or dismissal: they are kept for later research.
      await c.query(`insert into ops.lie_findings (organization_id, business_id, recipe, recipe_version, finding_key, customer_task, observed, hypothesis, alternative, discovery_line, simple_service, technical_scope, source_url, path_inspected, checked_at, strength, basis)
                     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
                     on conflict (organization_id, business_id, finding_key) do update set observed=excluded.observed, checked_at=excluded.checked_at, source_url=excluded.source_url,
                       path_inspected=excluded.path_inspected, updated_at=now(), status=case when ops.lie_findings.status='recheck' then 'open' else ops.lie_findings.status end
                     where ops.lie_findings.status not in ('corrected','dismissed','confirmed')`,
        [i.orgId, i.businessId, f.recipe, f.recipe_version, f.finding_key, f.customer_task, f.observed, f.hypothesis, f.alternative, f.discovery_line, f.simple_service, f.technical_scope, f.source_url, f.path_inspected, f.checked_at, f.strength, f.basis]);
    }
  });
  // #79: the owner's name and any extra numbers on the business's own pages.
  const biz = (await one<{ name: string; phone_e164: string | null }>(ctx.db, `select name, phone_e164 from ops.lie_businesses where id=$1`, [i.businessId]))!;
  const owner = extractOwner(pages, biz.name);
  if (owner) await saveFoundOwner(ctx.db, i.businessId, owner, now);
  else if (pages.some((p) => p.outcome === 'ok' && p.html)) await clearSiteOwner(ctx.db, i.businessId);
  await saveFoundPhones(ctx.db, i.orgId, i.businessId, extraPhones(pages, [biz.phone_e164, i.listingPhone]));
  const skipped = home.outcome === 'skipped';
  for (const ch of siteChecks(pages)) await recordCheck(ctx.db, i.orgId, i.businessId, i.runId, ch.check_key, ch.state, ch.detail, now);
  if (home.outcome === 'ok') await browserAudit(ctx, { ...i, url: home.finalUrl ?? home.url, now });
  return { retry: det.retry, skipped, reasonText: det.unknowns[0]?.reason ?? null, failure: !skipped && home.outcome !== 'ok' ? { outcome: home.outcome, status: home.status ?? null, retry_after: home.retryAfterSeconds ?? null } : null };
}

/** Re-evaluate the rubric for a business and create/update its
 *  opportunity in this campaign. */
export async function requalify(q: Queryable, orgId: string, businessId: string, camp: CampaignRow, runId: string | null, exception?: { findingId: string; rationale: string }) {
  const b = (await one<{ name: string; industry: string | null; activity: string; independence: string; owner_contact: { attribution?: string } | null }>(q, `select name, industry, activity, independence, owner_contact from ops.lie_businesses where id=$1`, [businessId]))!;
  const fs = await many<{ id: string; recipe: string; customer_task: string; strength: number; basis: string; status: string; observed: string; discovery_line: string; simple_service: string }>(q,
    `select id, recipe, customer_task, strength, basis, status, observed, discovery_line, simple_service from ops.lie_findings where business_id=$1`, [businessId]);
  let quali = camp.mode === 'quick_wins' && !exception ? qualifyQuickWin(fs) : qualify(fs, lie(), exception);
  if (quali.status === 'qualified' && camp.problem_filters.length && !fs.some((f) => camp.problem_filters.includes(f.recipe) && f.status !== 'dismissed'))
    quali = { status: 'held', reason: 'problem_filter_not_matched', rubric_version: quali.rubric_version, count: 0 };
  if (quali.status === 'qualified' && b.activity === 'closed') quali = { status: 'rejected', reason: 'permanently_closed', rubric_version: quali.rubric_version, count: 0 };
  // Package v2: the latest listed rating and review count (Google Maps
  // pulls only; absent means unknown). A tiny known count holds a Free
  // scrape lead as too new to judge unless the owner made an exception.
  const listed = (await one<{ detail: ListedRating | null }>(q, `select detail from ops.lie_evidence where business_id=$1 and kind='check' and check_key='listed_rating' order by checked_at desc limit 1`, [businessId]))?.detail ?? null;
  if (quali.status === 'qualified' && !exception && tooNewToJudge(camp.mode, listed))
    quali = { status: 'held', reason: 'too_few_reviews_to_judge', rubric_version: quali.rubric_version, count: quali.finding_ids.length };
  if (quali.status !== 'qualified') {
    await q.query(`update ops.lie_opportunities set status='held', qualification=$3, updated_at=now() where business_id=$1 and campaign_id=$2 and status='qualified'`, [businessId, camp.id, JSON.stringify(quali)]);
    return quali;
  }
  const offer = recommendOffer(b.industry, fs);
  const picked = fs.filter((f) => quali.status === 'qualified' && quali.finding_ids.includes(f.id));
  const card = callCard(b, picked, offer);
  const lead_score = leadScore({ industry: b.industry, strengths: picked.map((f) => f.strength), listed, ownerKnown: contactType(b.owner_contact) === 'owner_direct' });
  await q.query(
    `insert into ops.lie_opportunities (organization_id, business_id, campaign_id, run_id, status, qualification, recommended_offer, why_call, opening_offer, best_question)
     values ($1,$2,$3,$4,'qualified',$5,$6,$7,$8,$9)
     on conflict (organization_id, campaign_id, business_id) do update set qualification=excluded.qualification, recommended_offer=excluded.recommended_offer,
       why_call=excluded.why_call, opening_offer=excluded.opening_offer, best_question=excluded.best_question,
       status=case when ops.lie_opportunities.status='held' then 'qualified' else ops.lie_opportunities.status end, updated_at=now()`,
    [orgId, businessId, camp.id, runId, JSON.stringify({ ...quali, contact_type: contactType(b.owner_contact), lead_score }), offer.key, card.why_call, card.opening_offer, card.best_question]);
  return quali;
}

// ── Views ───────────────────────────────────────────────────────────────
export async function runView(ctx: Ctx, runId: string) {
  const m = internal(ctx);
  const r = await one<RunRow & { shortfall_reason: string | null; last_error: string | null; source_release: string; source_kind: string; source_attribution: unknown; created_at: Date; finished_at: Date | null }>(ctx.db,
    `select * from ops.lie_runs where id=$1 and organization_id=$2`, [runId, m.organizationId]);
  if (!r) throw notFound('run');
  const qualified = await many(ctx.db,
    `select o.id, o.status, o.why_call, o.recommended_offer, b.name, b.hq_city, b.industry, o.created_at
       from ops.lie_opportunities o join ops.lie_businesses b on b.id=o.business_id where o.run_id=$1 order by o.created_at desc limit 100`, [runId]);
  const awaiting = (await one<{ n: number }>(ctx.db, `select count(*)::int as n from ops.lie_candidates where run_id=$1 and stage in ('checked','retry','held')`, [runId]))!.n;
  return { ...r, progress: { offset: r.cursor.offset, total: r.cursor.total }, research: ctx.providers.lie.fetchMode, qualified, awaiting_verification: awaiting };
}
export async function listRuns(ctx: Ctx, campaignId?: string) {
  const m = internal(ctx);
  return many(ctx.db, `select r.id, r.campaign_id, c.name as campaign, r.status, r.target, r.stage_counts, r.usage, r.limits, r.cursor, r.source_release, r.shortfall_reason, r.created_at, r.finished_at
                         from ops.lie_runs r join ops.lie_campaigns c on c.id=r.campaign_id where r.organization_id=$1 and ($2::uuid is null or r.campaign_id=$2) order by r.created_at desc limit 100`, [m.organizationId, campaignId ?? null]);
}

// ── Findings: owner corrections and manual research ─────────────────────
export async function correctFinding(ctx: Ctx, findingId: string, i: { action: 'confirm' | 'correct' | 'dismiss' | 'recheck'; text?: string }) {
  const m = internal(ctx);
  return tx(ctx.db, async (c) => {
    const f = await one<{ id: string; business_id: string; status: string; observed: string; history: unknown[] }>(c, `select * from ops.lie_findings where id=$1 and organization_id=$2 for update`, [findingId, m.organizationId]);
    if (!f) throw notFound('finding');
    if (i.action === 'correct' && !i.text?.trim()) throw invalid('Write what the owner said.');
    const status = { confirm: 'confirmed', correct: 'corrected', dismiss: 'dismissed', recheck: 'recheck' }[i.action];
    const entry = { at: ctx.now().toISOString(), by: m.id, action: i.action, from: f.status, text: i.text?.trim() ?? null, observed_before: f.observed };
    await c.query(`update ops.lie_findings set status=$2, basis=case when $2 in ('confirmed','corrected') then 'owner_confirmed' else basis end, owner_correction=coalesce($3, owner_correction),
                   history=history || $4::jsonb, updated_at=now() where id=$1`, [findingId, status, i.text?.trim() ?? null, JSON.stringify([entry])]);
    // Re-evaluate every open opportunity for this business.
    const camps = await many<CampaignRow & { opp_id: string }>(c, `select c.*, o.id as opp_id from ops.lie_opportunities o join ops.lie_campaigns c on c.id=o.campaign_id where o.business_id=$1`, [f.business_id]);
    for (const cp of camps) await requalify(c, m.organizationId, f.business_id, cp, null);
    await audit(c, ctx, { action: `lie.finding_${i.action}`, subjectType: 'lie_finding', subjectId: findingId, outcome: 'succeeded' });
    return { status };
  });
}

export async function addManualFinding(ctx: Ctx, businessId: string, i: { recipe: string; observed: string; sourceUrl: string }) {
  const m = internal(ctx);
  const r = lie().recipes.find((x) => x.key === i.recipe);
  if (!r) throw invalid('Unknown recipe.');
  if (!/^https?:\/\//.test(i.sourceUrl)) throw invalid('Give the page where you saw it.');
  return tx(ctx.db, async (c) => {
    const b = await one(c, `select 1 from ops.lie_businesses where id=$1 and organization_id=$2`, [businessId, m.organizationId]);
    if (!b) throw notFound('business');
    const row = await one<{ id: string }>(c,
      `insert into ops.lie_findings (organization_id, business_id, recipe, recipe_version, finding_key, customer_task, observed, hypothesis, alternative, discovery_line, simple_service, technical_scope, source_url, path_inspected, checked_at, strength, basis, history)
       values ($1,$2,$3,$4,$3,$5,$6,$7,$8,$9,$10,$11,$12,'manual check by caller',$13,$14,'observed',$15)
       on conflict (organization_id, business_id, finding_key) do nothing returning id`,
      [m.organizationId, businessId, r.key, r.version, r.customer_task, i.observed.trim(), r.hypothesis.replace(/\{\w+\}/g, '…'), r.alternative, r.discovery_line.replace(/\{\w+\}/g, '…'), r.simple_service, r.technical_scope, i.sourceUrl, ctx.now(), r.strength,
        JSON.stringify([{ at: ctx.now().toISOString(), by: m.id, action: 'manual_add' }])]);
    if (!row) throw conflict('exists', 'That issue is already recorded for this business.');
    const camps = await many<CampaignRow>(c, `select c.* from ops.lie_opportunities o join ops.lie_campaigns c on c.id=o.campaign_id where o.business_id=$1`, [businessId]);
    for (const cp of camps) await requalify(c, m.organizationId, businessId, cp, null);
    await audit(c, ctx, { action: 'lie.finding_manual', subjectType: 'lie_finding', subjectId: row.id, outcome: 'succeeded' });
    return row;
  });
}

/** Qualify a held business into a campaign on a single strong issue with a
 *  written rationale (the explicit exception). */
export async function qualifyException(ctx: Ctx, businessId: string, campaignId: string, i: { findingId: string; rationale: string }) {
  const m = requireRole(ctx, 'owner', 'manager', 'staff');
  return tx(ctx.db, async (c) => {
    const camp = await one<CampaignRow>(c, `select * from ops.lie_campaigns where id=$1 and organization_id=$2`, [campaignId, m.organizationId]);
    if (!camp) throw notFound('campaign');
    const q = await requalify(c, m.organizationId, businessId, camp, null, i);
    if (q.status !== 'qualified') throw invalid(`Not qualified: ${q.reason.replace(/_/g, ' ')}.`);
    await audit(c, ctx, { action: 'lie.qualify_exception', subjectType: 'lie_business', subjectId: businessId, outcome: 'succeeded', metadata: { rationale: i.rationale } });
    return q;
  });
}

export async function businessView(ctx: Ctx, businessId: string) {
  const m = internal(ctx);
  const b = await one(ctx.db, `select * from ops.lie_businesses where id=$1 and organization_id=$2`, [businessId, m.organizationId]);
  if (!b) throw notFound('business');
  const [branches, evidence, findings] = await Promise.all([
    many(ctx.db, `select id, address, city, county, phone_e164 from ops.lie_branches where business_id=$1 order by created_at`, [businessId]),
    many(ctx.db, `select id, kind, url, final_url, outcome, http_status, frame_allowed, profile_match, capture, reviews, checked_at from ops.lie_evidence where business_id=$1 order by checked_at desc limit 30`, [businessId]),
    many(ctx.db, `select * from ops.lie_findings where business_id=$1 order by strength desc, created_at`, [businessId]),
  ]);
  return { business: b, branches, evidence, findings };
}

/** A manually entered prospect goes through the same opportunity path. */
export async function manualProspect(ctx: Ctx, i: { name: string; phone: string; website?: string | null; city?: string | null; state: string; industry?: string | null; campaignId?: string | null }) {
  const m = internal(ctx);
  const phone = normalizePhone(i.phone);
  if (!phone) throw invalid('Enter a US phone number.');
  return tx(ctx.db, async (c) => {
    let campaignId = i.campaignId ?? null;
    if (!campaignId) {
      campaignId = (await one<{ id: string }>(c, `select id from ops.lie_campaigns where organization_id=$1 and name='Manual prospects' and archived_at is null order by created_at limit 1`, [m.organizationId]))?.id ?? null;
      if (!campaignId) campaignId = (await one<{ id: string }>(c, `insert into ops.lie_campaigns (organization_id, name, mode, state, created_by) values ($1,'Manual prospects','free_scrape',$2,$3) returning id`, [m.organizationId, i.state, m.id]))!.id;
    }
    const raw: RawCandidate = { source: 'manual', release: 'manual', source_id: `manual:${phone}`, name: i.name, industry: i.industry ?? 'home_services', phones: [phone], websites: i.website ? [i.website] : [], address: { locality: i.city ?? null } };
    const b = await upsertBusiness(c, m.organizationId, raw, i.state, countyOf(i.state, i.city));
    if (await suppressed(c, m.organizationId, b.phone, b.domain, b.businessId)) throw conflict('suppressed', 'This business asked not to be contacted.');
    const opp = await one<{ id: string }>(c,
      `insert into ops.lie_opportunities (organization_id, business_id, campaign_id, status, qualification, why_call, best_question, approval_status, approval_by, approval_at)
       values ($1,$2,$3,'qualified',$4,'Manually entered prospect: research not yet attached.','How do most new customers reach you today?','approved',$5,now())
       on conflict (organization_id, campaign_id, business_id) do update set updated_at=now() returning id`,
      [m.organizationId, b.businessId, campaignId, JSON.stringify({ status: 'qualified', rule: 'manual_entry', finding_ids: [], rubric_version: lie().rubric.version }), m.id]);
    await audit(c, ctx, { action: 'lie.manual_prospect', subjectType: 'lie_opportunity', subjectId: opp!.id, outcome: 'succeeded' });
    return { opportunityId: opp!.id, businessId: b.businessId };
  });
}
