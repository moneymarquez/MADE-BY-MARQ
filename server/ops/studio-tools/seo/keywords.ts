import type { Ctx } from '../../context';
import { many, one, tx, type Queryable } from '../../db';
import { audit } from '../../audit';
import { conflict, invalid } from '../../errors';
import { fixtureAllowed, iso, projectOf, seoProject } from './access';
import { sites } from './audits';
import { chooseKeywords } from './providers';
import { LIMITS } from './rules';

// Keywords, observations and competitors (SEO Studio → Keywords,
// Competitors). Volume and rank are only ever read from seo_observations,
// each with its source and date; without one the screen says "Not measured".

export const INTENTS = ['informational', 'commercial', 'transactional', 'navigational', 'local'] as const;
export const OBS_KINDS = ['keyword_volume', 'keyword_rank', 'geo_rank', 'search_performance', 'analytics_organic', 'listing_performance', 'index_coverage'] as const;
export type ObsKind = (typeof OBS_KINDS)[number];

export async function addKeyword(ctx: Ctx, projectId: string, i: { keyword: string; intent: (typeof INTENTS)[number]; location?: string | null; targetUrl?: string | null; note?: string | null }) {
  const { p, m } = await seoProject(ctx.db, ctx, projectId);
  try {
    const r = (await one<{ id: string }>(ctx.db, `insert into ops.seo_keywords (organization_id, client_id, project_id, keyword, intent, location, target_url, note, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
      [m.organizationId, p.client_id, p.id, i.keyword.trim(), i.intent, i.location?.trim() || null, i.targetUrl || null, i.note ?? null, m.id]))!;
    await audit(ctx.db, ctx, { action: 'seo.keyword_add', subjectType: 'seo_keyword', subjectId: r.id, outcome: 'succeeded', scope: { project_id: p.id } });
    return r;
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw conflict('exists', 'This keyword (and location) is already tracked.');
    throw e;
  }
}

export async function editKeyword(ctx: Ctx, keywordId: string, i: { intent?: (typeof INTENTS)[number]; targetUrl?: string | null; note?: string | null; expectedVersion: number }) {
  const projectId = await projectOf(ctx.db, ctx, 'seo_keywords', keywordId);
  const { m } = await seoProject(ctx.db, ctx, projectId);
  return tx(ctx.db, async (c) => {
    const k = (await one<{ version: number; intent: string; target_url: string | null; note: string | null }>(c, `select version, intent, target_url, note from ops.seo_keywords where id=$1 and organization_id=$2 for update`, [keywordId, m.organizationId]))!;
    if (k.version !== i.expectedVersion) throw conflict('stale', 'This keyword changed. Reload and try again.');
    await c.query(`update ops.seo_keywords set intent=$2, target_url=$3, note=$4, version=version+1, updated_at=now() where id=$1`,
      [keywordId, i.intent ?? k.intent, i.targetUrl === undefined ? k.target_url : i.targetUrl, i.note === undefined ? k.note : i.note]);
    await audit(c, ctx, { action: 'seo.keyword_edit', subjectType: 'seo_keyword', subjectId: keywordId, outcome: 'succeeded', version: k.version + 1, scope: { project_id: projectId } });
    return { version: k.version + 1 };
  });
}

export async function removeKeyword(ctx: Ctx, keywordId: string) {
  const projectId = await projectOf(ctx.db, ctx, 'seo_keywords', keywordId);
  const { m } = await seoProject(ctx.db, ctx, projectId);
  const n = await one<{ n: number }>(ctx.db, `select count(*)::int n from ops.seo_observations where keyword_id=$1`, [keywordId]);
  if (n && n.n > 0) throw conflict('has_history', 'This keyword has recorded observations; it is kept so the history stays verifiable.');
  await ctx.db.query(`delete from ops.seo_keywords where id=$1 and organization_id=$2`, [keywordId, m.organizationId]);
  await audit(ctx.db, ctx, { action: 'seo.keyword_remove', subjectType: 'seo_keyword', subjectId: keywordId, outcome: 'succeeded', scope: { project_id: projectId } });
  return { ok: true };
}

export interface ObservationInput {
  kind: ObsKind; keywordId?: string | null; siteId?: string | null; listingId?: string | null; location?: string | null;
  periodStart?: string | null; periodEnd?: string | null; observedOn: string; value: Record<string, number | null>; source: string;
}

/** A person records what they measured elsewhere (for example a Search
 *  Console export), with its source. Append-only. */
export async function recordObservation(ctx: Ctx, projectId: string, i: ObservationInput) {
  const { p, m } = await seoProject(ctx.db, ctx, projectId);
  if (i.observedOn > iso(ctx.now())) throw invalid('An observation cannot be dated in the future.');
  const r = await insertObservation(ctx, { orgId: m.organizationId, clientId: p.client_id, projectId: p.id, by: m.id }, { ...i, sourceKind: 'owner_entry', providerMode: null });
  await audit(ctx.db, ctx, { action: 'seo.observation_record', subjectType: 'seo_observation', subjectId: r.id, outcome: 'succeeded', scope: { project_id: p.id }, metadata: { kind: i.kind, source: i.source } });
  return r;
}

export async function insertObservation(ctx: Ctx, w: { orgId: string; clientId: string; projectId: string; by: string | null },
  i: ObservationInput & { sourceKind: 'provider' | 'owner_entry'; providerMode: 'fixture' | 'live' | null }, q: Queryable = ctx.db) {
  try {
    return (await one<{ id: string }>(q, `insert into ops.seo_observations (organization_id, client_id, project_id, kind, keyword_id, site_id, listing_id, location, period_start, period_end, observed_on, value, source_kind, source, provider_mode, recorded_by)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) returning id`,
      [w.orgId, w.clientId, w.projectId, i.kind, i.keywordId ?? null, i.siteId ?? null, i.listingId ?? null, i.location ?? null, i.periodStart ?? null, i.periodEnd ?? null, i.observedOn, JSON.stringify(i.value), i.sourceKind, i.source.trim(), i.providerMode, w.by]))!;
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === '23503') throw invalid('The keyword, site or listing is not on this project.');
    if (code === '23514') throw invalid('This observation is missing a required field for its kind (keyword, location or period).');
    throw e;
  }
}

/** Volume and rank from the keyword data provider. Only the test provider
 *  exists, and it answers only for test sites or practice clients. */
export async function checkKeywords(ctx: Ctx, projectId: string, i: { geoLocations?: string[] }) {
  const { p, m } = await seoProject(ctx.db, ctx, projectId);
  const ss = await sites(ctx.db, m.organizationId, p.id);
  const own = ss.filter((s) => s.role === 'client');
  const kp = chooseKeywords(ctx, fixtureAllowed(p, ss.map((s) => s.url)));
  if (!kp.provider) throw conflict('not_configured', kp.reason);
  if (!own.length) throw conflict('no_site', 'Add the client’s website first: rank is measured for a site.');
  const kws = await many<{ id: string; keyword: string; location: string | null }>(ctx.db, `select id, keyword, location from ops.seo_keywords where organization_id=$1 and project_id=$2 order by created_at`, [m.organizationId, p.id]);
  if (!kws.length) throw conflict('no_keywords', 'Add keywords first.');
  const on = iso(ctx.now());
  const w = { orgId: m.organizationId, clientId: p.client_id, projectId: p.id, by: m.id };
  const src = { sourceKind: 'provider' as const, providerMode: 'fixture' as const, source: 'Test provider (fixture)', observedOn: on };
  let n = 0;
  await tx(ctx.db, async (c) => {
    for (const k of kws) {
      const vol = await kp.provider!.volume(k.keyword, k.location);
      await insertObservation(ctx, w, { ...src, kind: 'keyword_volume', keywordId: k.id, location: k.location, value: { volume: vol } }, c); n++;
      for (const s of ss) {
        const r = await kp.provider!.rank(s.url, k.keyword, k.location);
        await insertObservation(ctx, w, { ...src, kind: 'keyword_rank', keywordId: k.id, siteId: s.id, location: k.location, value: { rank: r.rank, depth: r.depth } }, c); n++;
      }
      for (const loc of i.geoLocations ?? []) {
        const r = await kp.provider!.rank(own[0].url, k.keyword, loc);
        await insertObservation(ctx, w, { ...src, kind: 'geo_rank', keywordId: k.id, siteId: own[0].id, location: loc, value: { rank: r.rank, depth: r.depth } }, c); n++;
      }
    }
    await audit(c, ctx, { action: 'seo.keywords_check', subjectType: 'project', subjectId: p.id, outcome: 'succeeded', metadata: { observations: n, provider: 'fixture' } });
  });
  return { observations: n, provider: 'fixture' };
}

type Obs = { id: string; kind: ObsKind; keyword_id: string | null; site_id: string | null; listing_id: string | null; location: string | null; period_start: string | null; period_end: string | null; observed_on: string; value: Record<string, number | null>; source_kind: string; source: string; provider_mode: string | null; created_at: Date };
export async function observations(ctx: Ctx, orgId: string, projectId: string, kinds: ObsKind[]) {
  return many<Obs>(ctx.db, `select id, kind, keyword_id, site_id, listing_id, location, to_char(period_start,'YYYY-MM-DD') period_start, to_char(period_end,'YYYY-MM-DD') period_end,
      to_char(observed_on,'YYYY-MM-DD') observed_on, value, source_kind, source, provider_mode, created_at
     from ops.seo_observations where organization_id=$1 and project_id=$2 and kind = any($3::text[]) order by observed_on desc, created_at desc limit 2000`, [orgId, projectId, kinds]);
}
export const obsOut = (o: Obs | undefined) => (o ? { id: o.id, value: o.value, observedOn: o.observed_on, periodStart: o.period_start, periodEnd: o.period_end, source: o.source, sourceKind: o.source_kind, providerMode: o.provider_mode, location: o.location } : null);

/** Opportunity from measured volume and rank only; the reason says why. */
export function opportunity(volume: number | null | undefined, rank: { rank: number | null; depth: number } | null) {
  if (volume == null || !rank) return { level: 'not_measured', reason: 'Needs both a measured volume and a measured rank.' };
  if (rank.rank != null && rank.rank <= 3) return { level: 'hold', reason: `Already in the top 3 (position ${rank.rank}); protect it.` };
  if (rank.rank != null && rank.rank <= 20 && volume >= 100) return { level: 'high', reason: `Position ${rank.rank} with ${volume} searches a month: within reach of the top 3.` };
  if (rank.rank == null && volume >= 100) return { level: 'medium', reason: `Not in the first ${rank.depth} results, ${volume} searches a month: map or create a page for it.` };
  return { level: 'low', reason: rank.rank == null ? `Not in the first ${rank.depth} results and under 100 searches a month.` : `Position ${rank.rank}, ${volume} searches a month.` };
}

export async function keywordsView(ctx: Ctx, projectId: string) {
  const { p, m } = await seoProject(ctx.db, ctx, projectId);
  const [ss, kws, obs, lastRun] = await Promise.all([
    sites(ctx.db, m.organizationId, p.id),
    many<{ id: string; keyword: string; intent: string; location: string | null; target_url: string | null; note: string | null; version: number }>(ctx.db,
      `select id, keyword, intent, location, target_url, note, version from ops.seo_keywords where organization_id=$1 and project_id=$2 order by created_at`, [m.organizationId, p.id]),
    observations(ctx, m.organizationId, p.id, ['keyword_volume', 'keyword_rank', 'geo_rank']),
    one<{ pages: Array<{ url: string; title: string | null }> }>(ctx.db, `select r.pages from ops.seo_audit_runs r join ops.seo_sites s on s.id=r.site_id where r.organization_id=$1 and r.project_id=$2 and s.role='client' and r.status='completed' order by r.created_at desc limit 1`, [m.organizationId, p.id]),
  ]);
  const own = ss.find((s) => s.role === 'client');
  const kp = chooseKeywords(ctx, fixtureAllowed(p, ss.map((s) => s.url)));
  return {
    sites: ss.map((s) => ({ id: s.id, role: s.role, url: s.url, name: s.name })),
    provider: { available: Boolean(kp.provider), reason: kp.reason },
    keywords: kws.map((k) => {
      const vol = obs.find((o) => o.kind === 'keyword_volume' && o.keyword_id === k.id);
      const ranks = own ? obs.filter((o) => o.kind === 'keyword_rank' && o.keyword_id === k.id && o.site_id === own.id) : [];
      const rank = ranks[0];
      const prevRank = ranks.find((o) => o !== rank && o.source === rank?.source);
      const page = k.target_url ? (lastRun?.pages ?? []).find((x) => x.url.replace(/\/$/, '') === k.target_url!.replace(/\/$/, '')) : undefined;
      return {
        id: k.id, keyword: k.keyword, intent: k.intent, location: k.location, targetUrl: k.target_url, note: k.note, version: k.version,
        volume: obsOut(vol), rank: obsOut(rank), previousRank: obsOut(prevRank),
        opportunity: opportunity(vol?.value.volume ?? null, rank ? { rank: rank.value.rank ?? null, depth: rank.value.depth ?? 0 } : null),
        mapping: !k.target_url ? { state: 'unmapped', text: 'No page mapped' } : page ? { state: 'audited', text: page.title ? `Audited page: “${page.title}”` : 'Audited page (no title)' } : { state: 'not_audited', text: 'Mapped page not in the latest audit' },
        geo: obs.filter((o) => o.kind === 'geo_rank' && o.keyword_id === k.id).map(obsOut),
      };
    }),
    intents: INTENTS,
    titleGuide: { min: LIMITS.titleMin, max: LIMITS.titleMax },
  };
}

/** Competitor gaps from recorded observations and comparable audits only. */
export async function competitorsView(ctx: Ctx, projectId: string) {
  const { p, m } = await seoProject(ctx.db, ctx, projectId);
  const ss = await sites(ctx.db, m.organizationId, p.id);
  const own = ss.find((s) => s.role === 'client');
  const comps = ss.filter((s) => s.role === 'competitor');
  const [kws, ranks, runs] = await Promise.all([
    many<{ id: string; keyword: string; location: string | null }>(ctx.db, `select id, keyword, location from ops.seo_keywords where organization_id=$1 and project_id=$2 order by created_at`, [m.organizationId, p.id]),
    observations(ctx, m.organizationId, p.id, ['keyword_rank']),
    many<{ id: string; site_id: string; method_key: string; score: number; pages: Array<{ url: string; lcpMs: number | null }>; created_at: Date }>(ctx.db,
      `select distinct on (site_id, method_key) id, site_id, method_key, score, pages, created_at from ops.seo_audit_runs where organization_id=$1 and project_id=$2 and status='completed' order by site_id, method_key, created_at desc`, [m.organizationId, p.id]),
  ]);
  const DAY = 86_400_000;
  const gaps: Array<{ kind: 'keyword' | 'audit'; competitorId: string; title: string; detail: string; evidence: Record<string, unknown> }> = [];
  const notComparable: string[] = [];
  for (const c of comps) {
    for (const k of kws) {
      const mine = own ? ranks.find((o) => o.keyword_id === k.id && o.site_id === own.id) : undefined;
      const theirs = ranks.find((o) => o.keyword_id === k.id && o.site_id === c.id);
      if (!theirs || !mine) continue;
      if (mine.source !== theirs.source || Math.abs(Date.parse(mine.observed_on) - Date.parse(theirs.observed_on)) > 7 * DAY) { notComparable.push(`${k.keyword}: ${c.name} and the client were observed by different sources or more than 7 days apart.`); continue; }
      const a = mine.value.rank ?? null, b = theirs.value.rank ?? null;
      if (b != null && (a == null || a > b)) gaps.push({ kind: 'keyword', competitorId: c.id, title: `${c.name} outranks the client for “${k.keyword}”${k.location ? ` (${k.location})` : ''}`, detail: `${c.name} position ${b}; client ${a == null ? `not in the first ${mine.value.depth ?? '?'}` : `position ${a}`}.`, evidence: { source: mine.source, observedOn: mine.observed_on, competitorObservedOn: theirs.observed_on } });
    }
    if (own) {
      for (const cr of runs.filter((r) => r.site_id === c.id)) {
        const or = runs.find((r) => r.site_id === own.id && r.method_key === cr.method_key);
        if (!or) { notComparable.push(`${c.name}: no client audit measured the same way (${cr.method_key}).`); continue; }
        if (cr.score > or.score) gaps.push({ kind: 'audit', competitorId: c.id, title: `${c.name} has a higher technical score`, detail: `${c.name} ${cr.score} vs client ${or.score} (${cr.method_key}).`, evidence: { competitorRun: cr.id, clientRun: or.id } });
        const cl = cr.pages[0]?.lcpMs, ol = or.pages[0]?.lcpMs;
        if (cl != null && ol != null && cl < ol) gaps.push({ kind: 'audit', competitorId: c.id, title: `${c.name}’s home page loads faster (LCP)`, detail: `${(cl / 1000).toFixed(1)} s vs client ${(ol / 1000).toFixed(1)} s (${cr.method_key}).`, evidence: { competitorRun: cr.id, clientRun: or.id } });
      }
    }
  }
  return {
    clientSite: own ? { id: own.id, url: own.url, name: own.name } : null,
    competitors: comps.map((c) => ({ id: c.id, url: c.url, name: c.name, note: c.note, audited: runs.some((r) => r.site_id === c.id), rankObservations: ranks.filter((o) => o.site_id === c.id).length })),
    gaps, notComparable,
    canRemove: m.role === 'owner' || m.role === 'manager',
  };
}

