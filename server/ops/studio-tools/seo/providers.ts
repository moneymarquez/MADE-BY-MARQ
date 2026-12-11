import { createHash } from 'node:crypto';
import type { Ctx } from '../../context';
import { namedFlagOn } from '../../config';
import { publicDestination } from '../../lie-providers';
import { connectorDefinition } from '../../connectors/catalog';
import { isFixtureHost, type PageMeasure } from './rules';

// SEO Studio providers (master brief §7 SEO Studio). Everything external
// sits behind an interface:
//
//   SiteAuditProvider   crawler / lab measurement (fixture; PageSpeed
//                       Insights live adapter behind OPS_FLAG_SEO_PAGESPEED
//                       and OPS_PAGESPEED_API_KEY)
//   KeywordDataProvider search volume, rank and geo rank (fixture only; no
//                       live vendor is chosen or verified yet)
//
// The fixture answers ONLY for reserved test hosts (.example, .test,
// .invalid, example.com/.net/.org) or practice (is_demo) clients, so no real
// business ever gets made-up numbers. In tests, fixture mode or with the
// flag/credential missing, the live adapter is never constructed.

export type Strategy = 'mobile' | 'desktop';
export type AuditOutcome =
  | { status: 'completed'; provider: 'fixture' | 'pagespeed'; methodKey: string; pages: PageMeasure[]; source: string }
  | { status: 'not_measured' | 'failed'; provider: 'fixture' | 'pagespeed' | 'none'; methodKey: string; reason: string };

export interface SiteAuditProvider {
  readonly name: 'fixture' | 'pagespeed';
  audit(siteUrl: string, strategy: Strategy): Promise<AuditOutcome>;
}

export interface KeywordDataProvider {
  readonly name: 'fixture';
  /** Monthly search volume; null = the provider has no figure. */
  volume(keyword: string, location: string | null): Promise<number | null>;
  /** Organic position of `siteUrl` for the keyword (1-based) within the
   *  first `depth` results; null = not found within `depth`. */
  rank(siteUrl: string, keyword: string, location: string | null): Promise<{ rank: number | null; depth: number }>;
}

// ── Fixture world (one per Providers object, like the connector fixtures) ──
export interface FixturePage extends Omit<PageMeasure, 'url' | 'links'> { path: string; links: string[] }
export class SeoFixtureWorld {
  /** host → path → overrides, so tests can model a fix or a regression. */
  private overrides = new Map<string, Map<string, Partial<FixturePage>>>();
  private rankOverrides = new Map<string, number | null>();
  audits: string[] = [];
  patch(host: string, path: string, p: Partial<FixturePage>) {
    const m = this.overrides.get(host) ?? new Map<string, Partial<FixturePage>>();
    m.set(path, { ...(m.get(path) ?? {}), ...p });
    this.overrides.set(host, m);
  }
  setRank(host: string, keyword: string, location: string | null, rank: number | null) { this.rankOverrides.set(`${host}|${keyword.toLowerCase()}|${location ?? ''}`, rank); }
  rankOverride(host: string, keyword: string, location: string | null) {
    const k = `${host}|${keyword.toLowerCase()}|${location ?? ''}`;
    return this.rankOverrides.has(k) ? { hit: true, rank: this.rankOverrides.get(k)! } : { hit: false, rank: null };
  }
  override(host: string, path: string) { return this.overrides.get(host)?.get(path) ?? {}; }
}
const worlds = new WeakMap<object, SeoFixtureWorld>();
export function seoFixtureWorld(owner: object): SeoFixtureWorld {
  let w = worlds.get(owner);
  if (!w) { w = new SeoFixtureWorld(); worlds.set(owner, w); }
  return w;
}

const seed = (...p: string[]) => createHash('sha256').update(p.join('|')).digest('hex');
const seedInt = (s: string, i: number, mod: number) => parseInt(s.slice(i * 4, i * 4 + 6), 16) % mod;

/** The deterministic fixture site: five pages with a known set of defects
 *  (one slow page, a layout shift, a missing description, a noindex page in
 *  the sitemap, a broken link, a duplicate title, images without alt). */
export function fixtureSite(host: string, world: SeoFixtureWorld): FixturePage[] {
  const s = seed('seo-fixture', host);
  const base: FixturePage[] = [
    { path: '/', status: 200, https: true, title: 'Home', metaDescription: 'Family-run service with same-week appointments, clear prices and friendly people. Book online today.', h1Count: 1, canonical: '/', noindex: false, inSitemap: true,
      lcpMs: 2700 + seedInt(s, 0, 800), cls: 0.05, tbtMs: 150, imagesWithoutAlt: 0, links: ['/services', '/about', '/contact', '/old-offers'], contentHash: seed(host, '/', 'v1').slice(0, 16) },
    { path: '/services', status: 200, https: true, title: 'Services and prices for homes and small businesses', metaDescription: null, h1Count: 1, canonical: '/services', noindex: false, inSitemap: true,
      lcpMs: 2100, cls: 0.18, tbtMs: 250, imagesWithoutAlt: 0, links: ['/', '/contact'], contentHash: seed(host, '/services', 'v1').slice(0, 16) },
    { path: '/about', status: 200, https: true, title: 'About our team, our story and our local promise', metaDescription: 'Meet the people behind the business, how we started and how we look after every customer in town.', h1Count: 1, canonical: '/about', noindex: false, inSitemap: true,
      lcpMs: 1900, cls: 0.02, tbtMs: 120, imagesWithoutAlt: 2, links: ['/'], contentHash: seed(host, '/about', 'v1').slice(0, 16) },
    { path: '/contact', status: 200, https: true, title: 'Contact us for a free quote and same-week booking', metaDescription: 'Call, email or book online. We answer within one business day and confirm every appointment in writing.', h1Count: 1, canonical: '/contact', noindex: true, inSitemap: true,
      lcpMs: 1800, cls: 0.01, tbtMs: 90, imagesWithoutAlt: 0, links: ['/'], contentHash: seed(host, '/contact', 'v1').slice(0, 16) },
    { path: '/blog/getting-started', status: 200, https: true, title: 'About our team, our story and our local promise', metaDescription: 'A short guide to getting started: what to prepare, what it costs and how long the first visit takes.', h1Count: 0, canonical: '/blog/getting-started', noindex: false, inSitemap: true,
      lcpMs: 2300, cls: 0.04, tbtMs: 180, imagesWithoutAlt: 0, links: ['/', '/services'], contentHash: seed(host, '/blog/getting-started', 'v1').slice(0, 16) },
  ];
  return base.map((p) => ({ ...p, ...world.override(host, p.path) }));
}

export class FixtureAuditor implements SiteAuditProvider {
  readonly name = 'fixture' as const;
  private world: SeoFixtureWorld;
  constructor(world: SeoFixtureWorld) { this.world = world; }
  async audit(siteUrl: string, strategy: Strategy): Promise<AuditOutcome> {
    const methodKey = `fixture:${strategy}:fixture-lab-1`;
    if (!isFixtureHost(siteUrl)) return { status: 'not_measured', provider: 'fixture', methodKey, reason: 'The test provider only measures reserved test hosts.' };
    const u = new URL(siteUrl);
    this.world.audits.push(u.host);
    const pages = fixtureSite(u.host, this.world);
    const statusOf = (path: string) => pages.find((p) => p.path === path)?.status ?? 404;
    const abs = (path: string) => new URL(path, u.origin).href;
    // Desktop lab runs are faster; the same factor every time (deterministic).
    const k = strategy === 'desktop' ? 0.6 : 1;
    return {
      status: 'completed', provider: 'fixture', methodKey, source: `Test provider (fixture), ${strategy}`,
      pages: pages.map((p) => ({
        url: abs(p.path), status: p.status, https: p.https, title: p.title, metaDescription: p.metaDescription, h1Count: p.h1Count,
        canonical: p.canonical == null ? '' : abs(p.canonical), noindex: p.noindex, inSitemap: p.inSitemap,
        lcpMs: p.lcpMs == null ? null : Math.round(p.lcpMs * k), cls: p.cls, tbtMs: p.tbtMs == null ? null : Math.round(p.tbtMs * k), imagesWithoutAlt: p.imagesWithoutAlt,
        links: p.links.map((l) => ({ url: abs(l), status: statusOf(l) })), contentHash: p.contentHash,
      })),
    };
  }
}

export class FixtureKeywords implements KeywordDataProvider {
  readonly name = 'fixture' as const;
  private world: SeoFixtureWorld;
  constructor(world: SeoFixtureWorld) { this.world = world; }
  async volume(keyword: string, location: string | null) {
    const s = seed('vol', keyword.toLowerCase(), location ?? '');
    return 10 * (1 + seedInt(s, 0, 240));
  }
  async rank(siteUrl: string, keyword: string, location: string | null) {
    const host = new URL(siteUrl).host;
    const o = this.world.rankOverride(host, keyword, location);
    if (o.hit) return { rank: o.rank, depth: 30 };
    const s = seed('rank', host, keyword.toLowerCase(), location ?? '');
    return { rank: seedInt(s, 1, 5) === 0 ? null : 1 + seedInt(s, 0, 30), depth: 30 };
  }
}

// ── Live PageSpeed Insights adapter (OFF unless flag + key; never in tests) ──
export const PAGESPEED_FLAG = 'OPS_FLAG_SEO_PAGESPEED';
export const PAGESPEED_KEY = 'OPS_PAGESPEED_API_KEY';
const PSI = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';

/** Maps a PageSpeed Insights v5 response (Lighthouse result) to one measured
 *  page. Only the audited URL is measured (PSI does not crawl). */
export function pageFromLighthouse(url: string, lr: any): PageMeasure { // eslint-disable-line @typescript-eslint/no-explicit-any
  const a = lr?.audits ?? {};
  const num = (k: string) => (typeof a[k]?.numericValue === 'number' ? a[k].numericValue as number : null);
  const pass = (k: string) => (typeof a[k]?.score === 'number' ? a[k].score === 1 : null);
  const finalUrl = String(lr?.finalDisplayedUrl ?? lr?.finalUrl ?? url);
  const altFails = Array.isArray(a['image-alt']?.details?.items) ? a['image-alt'].details.items.length : null;
  return {
    url: finalUrl, status: typeof a['http-status-code']?.numericValue === 'number' ? a['http-status-code'].numericValue : null, https: finalUrl.startsWith('https://'),
    title: pass('document-title') === false ? '' : null, metaDescription: pass('meta-description') === false ? '' : null, h1Count: null,
    canonical: pass('canonical') === false ? '' : null, noindex: pass('is-crawlable') == null ? null : !pass('is-crawlable'), inSitemap: null,
    lcpMs: num('largest-contentful-paint'), cls: num('cumulative-layout-shift'), tbtMs: num('total-blocking-time'),
    imagesWithoutAlt: altFails, links: [], contentHash: null,
  };
}

export class PageSpeedAuditor implements SiteAuditProvider {
  readonly name = 'pagespeed' as const;
  private key: string;
  private fetchImpl: typeof fetch;
  constructor(key: string, fetchImpl: typeof fetch = globalThis.fetch) { this.key = key; this.fetchImpl = fetchImpl; }
  async audit(siteUrl: string, strategy: Strategy): Promise<AuditOutcome> {
    const dest = await publicDestination(siteUrl);
    if (!dest) return { status: 'failed', provider: 'pagespeed', methodKey: `pagespeed:${strategy}:unknown`, reason: 'The site address is not a public http(s) URL.' };
    const q = new URLSearchParams({ url: dest.href, strategy, key: this.key });
    for (const c of ['performance', 'seo']) q.append('category', c);
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 60_000);
    try {
      const r = await this.fetchImpl(`${PSI}?${q}`, { signal: ac.signal, headers: { accept: 'application/json' } });
      if (!r.ok) return { status: 'failed', provider: 'pagespeed', methodKey: `pagespeed:${strategy}:unknown`, reason: `PageSpeed Insights answered HTTP ${r.status}.` };
      const body = await r.json() as { lighthouseResult?: { lighthouseVersion?: string } };
      const lr = body.lighthouseResult;
      if (!lr) return { status: 'failed', provider: 'pagespeed', methodKey: `pagespeed:${strategy}:unknown`, reason: 'PageSpeed Insights returned no Lighthouse result.' };
      return { status: 'completed', provider: 'pagespeed', methodKey: `pagespeed:${strategy}:lighthouse-${lr.lighthouseVersion ?? 'unknown'}`, source: `PageSpeed Insights (Lighthouse ${lr.lighthouseVersion ?? '?'}), ${strategy}`, pages: [pageFromLighthouse(dest.href, lr)] };
    } catch (e) {
      return { status: 'failed', provider: 'pagespeed', methodKey: `pagespeed:${strategy}:unknown`, reason: (e as Error).name === 'AbortError' ? 'PageSpeed Insights timed out.' : 'PageSpeed Insights could not be reached.' };
    } finally { clearTimeout(t); }
  }
}

export interface AuditorChoice { auditor: SiteAuditProvider | null; mode: 'fixture' | 'live' | 'none'; reason: string }

/** Which provider may audit this site. Fixture hosts always use the
 *  fixture. A real site uses PageSpeed only when the providers are not in
 *  fixture mode, the environment is not test, the flag is on and the key is
 *  set; otherwise nothing measures it and the reason says what to do. */
export function chooseAuditor(ctx: Pick<Ctx, 'cfg' | 'providers'>, siteUrl: string, env: Record<string, string | undefined> = process.env): AuditorChoice {
  const world = seoFixtureWorld(ctx.providers);
  if (isFixtureHost(siteUrl)) return { auditor: new FixtureAuditor(world), mode: 'fixture', reason: 'Reserved test host: measured by the test provider.' };
  const step = `Owner step: verify PageSpeed Insights (Google Cloud project, API key restricted to the PageSpeed API), set ${PAGESPEED_KEY} and turn on ${PAGESPEED_FLAG}.`;
  if (ctx.cfg.environment === 'test' || ctx.cfg.providerMode === 'fixture') return { auditor: null, mode: 'none', reason: `Not measured: providers are in fixture mode, which only measures test sites. ${step}` };
  if (!namedFlagOn(ctx.cfg, PAGESPEED_FLAG)) return { auditor: null, mode: 'none', reason: `Not measured: ${PAGESPEED_FLAG} is off. ${step}` };
  const key = env[PAGESPEED_KEY];
  if (!key) return { auditor: null, mode: 'none', reason: `Not measured: ${PAGESPEED_KEY} is not set. ${step}` };
  return { auditor: new PageSpeedAuditor(key), mode: 'live', reason: 'PageSpeed Insights (flag on, key set).' };
}

/** Keyword data: fixture only, and only for test sites or practice clients. */
export function chooseKeywords(ctx: Pick<Ctx, 'cfg' | 'providers'>, allowed: boolean): { provider: KeywordDataProvider | null; reason: string } {
  if (!allowed) return { provider: null, reason: 'Not measured: no keyword data provider is connected for real sites. Owner step: choose and verify a provider (for example Google Ads Keyword Planner through an Ads account, or a rank-tracking API), then add its adapter. Until then, record observations by hand with their source.' };
  return { provider: new FixtureKeywords(seoFixtureWorld(ctx.providers)), reason: 'Test provider (fixture) for a test site or practice client.' };
}

const connectorFlag = (ctx: Pick<Ctx, 'cfg'>, key: string) => {
  const flag = connectorDefinition(key)?.flagName ?? null;
  return { flag, flagOn: namedFlagOn(ctx.cfg, flag) };
};

/** The provider list shown in SEO Studio (verification is an owner step). */
export function providerStatus(ctx: Pick<Ctx, 'cfg'>, env: Record<string, string | undefined> = process.env) {
  const psiOn = namedFlagOn(ctx.cfg, PAGESPEED_FLAG);
  return [
    { key: 'pagespeed', name: 'PageSpeed Insights / Lighthouse', use: 'Lab performance (LCP, CLS, TBT) and basic SEO checks of one URL', adapter: 'built, off', flag: PAGESPEED_FLAG, flagOn: psiOn, credentials: [{ name: PAGESPEED_KEY, present: Boolean(env[PAGESPEED_KEY]) }], verified: false },
    { key: 'search_console', name: 'Google Search Console', use: 'Impressions, clicks, CTR, index coverage', adapter: 'connector fixture (coverage only); performance by owner entry', ...connectorFlag(ctx, 'google_search_console'), credentials: [], verified: false },
    { key: 'analytics', name: 'Google Analytics 4', use: 'Organic sessions and conversions', adapter: 'connector fixture', ...connectorFlag(ctx, 'google_analytics'), credentials: [], verified: false },
    { key: 'business_profile', name: 'Google Business Profile', use: 'Listing facts, reviews, profile performance', adapter: 'connector fixture (listing and reviews)', ...connectorFlag(ctx, 'google_business_profile'), credentials: [], verified: false },
    { key: 'keywords', name: 'Keyword volume and rank data', use: 'Search volume, organic and local (geo) rank', adapter: 'fixture only; no vendor chosen', flag: null, flagOn: false, credentials: [], verified: false },
    { key: 'rich_results', name: 'Rich Results Test / Trends', use: 'Structured data checks, interest over time', adapter: 'not built (manual tools)', flag: null, flagOn: false, credentials: [], verified: false },
  ];
}
