// SEO Studio rules (master brief §7 SEO Studio). Pure functions: findings
// from measured pages, a transparent technical score, SERP snippet checks
// and before/after comparisons. No I/O, no clock.

export type Severity = 'critical' | 'high' | 'medium' | 'low';
export type Category = 'performance' | 'indexing' | 'links' | 'content' | 'meta' | 'security';

/** What a provider measured for one page. null = not measured by this provider. */
export interface PageMeasure {
  url: string;
  status: number | null;
  https: boolean;
  title: string | null;
  metaDescription: string | null;
  h1Count: number | null;
  canonical: string | null;
  noindex: boolean | null;
  inSitemap: boolean | null;
  lcpMs: number | null;
  cls: number | null;
  tbtMs: number | null;
  imagesWithoutAlt: number | null;
  /** Links found on the page (absolute URLs) and the status each returned. */
  links: Array<{ url: string; status: number | null }>;
  contentHash: string | null;
}

export interface Evidence { url: string; metric: string; observed: string; threshold: string; source: string }
export interface Finding {
  fingerprint: string;
  rule: string;
  category: Category;
  severity: Severity;
  title: string;
  url: string;
  evidence: Evidence;
  fix: string;
  successMetric: string;
  guide: string[];
  /** Whether an agent can draft the fix (it still goes to review). */
  agentDraftable: boolean;
}

/** Points taken off 100 per finding of each severity (shown on screen). */
export const SEVERITY_POINTS: Record<Severity, number> = { critical: 20, high: 10, medium: 5, low: 2 };
/** One rule never takes more than this many points, so a site-wide pattern
 *  (for example many missing alt texts) does not hide everything else. */
export const RULE_CAP = 30;

// Thresholds. Core Web Vitals "good" limits (LCP 2.5 s, CLS 0.1) and their
// "poor" limits (4 s, 0.25); TBT is Lighthouse's lab proxy for
// interactivity (200 ms good, 600 ms poor). Title 30-60 and description
// 70-160 characters are the usual snippet-length guides, not Google limits.
export const LIMITS = {
  lcpGood: 2500, lcpPoor: 4000, clsGood: 0.1, clsPoor: 0.25, tbtGood: 200, tbtPoor: 600,
  titleMin: 30, titleMax: 60, metaMin: 70, metaMax: 160,
} as const;

const f = (n: number, digits = 0) => n.toFixed(digits);

export function findingsOf(pages: PageMeasure[], source: string): Finding[] {
  const out: Finding[] = [];
  const add = (x: Omit<Finding, 'fingerprint' | 'evidence'> & { metric: string; observed: string; threshold: string; key?: string }) => {
    const { metric, observed, threshold, key, ...rest } = x;
    out.push({ ...rest, fingerprint: `${x.rule}|${x.url}${key ? `|${key}` : ''}`, evidence: { url: x.url, metric, observed, threshold, source } });
  };
  const titles = new Map<string, string[]>();
  for (const p of pages) {
    if (p.status != null && p.status >= 400) {
      add({ rule: 'page_error', category: 'links', severity: 'high', title: `Page returns HTTP ${p.status}`, url: p.url, metric: 'HTTP status', observed: String(p.status), threshold: 'below 400',
        fix: 'Restore the page or redirect it (301) to the closest live page, then update links that point to it.', successMetric: 'The URL returns 200 or a single 301 in the next audit.',
        guide: ['Open the URL and confirm the error.', 'If the page moved, add a 301 redirect to its new address in the site or host settings.', 'If it is gone for good, remove links to it from the site.', 'Run the audit again to verify.'], agentDraftable: false });
      continue;
    }
    if (!p.https) add({ rule: 'no_https', category: 'security', severity: 'critical', title: 'Page is served without HTTPS', url: p.url, metric: 'Protocol', observed: 'http', threshold: 'https',
      fix: 'Serve the site over HTTPS and redirect every http URL to its https version.', successMetric: 'Every audited URL is https in the next audit.',
      guide: ['Turn on a TLS certificate at the host or CDN.', 'Add a site-wide redirect from http to https.', 'Run the audit again.'], agentDraftable: false });
    if (p.noindex && p.inSitemap) add({ rule: 'noindex_in_sitemap', category: 'indexing', severity: 'critical', title: 'Page is in the sitemap but blocked from indexing (noindex)', url: p.url, metric: 'robots meta', observed: 'noindex', threshold: 'indexable (page is listed in the sitemap)',
      fix: 'Remove the noindex directive if the page should appear in search, or remove it from the sitemap if it should not.', successMetric: 'No sitemap URL carries noindex in the next audit; Search Console coverage shows it indexed.',
      guide: ['Decide whether the page should be found in search.', 'If yes: remove the noindex meta tag or header in the page settings.', 'If no: remove the URL from the sitemap.', 'Run the audit again.'], agentDraftable: false });
    if (p.title == null || !p.title.trim()) add({ rule: 'title_missing', category: 'meta', severity: 'high', title: 'Page has no title', url: p.url, metric: 'Title length', observed: '0 characters', threshold: `${LIMITS.titleMin}-${LIMITS.titleMax} characters`,
      fix: 'Write a unique title that names the service and place.', successMetric: `A ${LIMITS.titleMin}-${LIMITS.titleMax} character title in the next audit.`,
      guide: ['Open Pages in SEO Studio and draft a title for this URL.', 'Get it approved.', 'Apply it in the site editor and publish.', 'Run the audit again.'], agentDraftable: true });
    else {
      const n = p.title.trim().length;
      if (n < LIMITS.titleMin || n > LIMITS.titleMax) add({ rule: 'title_length', category: 'meta', severity: 'low', title: n < LIMITS.titleMin ? 'Title is short' : 'Title may be cut off in results', url: p.url, metric: 'Title length', observed: `${n} characters`, threshold: `${LIMITS.titleMin}-${LIMITS.titleMax} characters`,
        fix: 'Rewrite the title to fit the snippet length and name the main service.', successMetric: `Title is ${LIMITS.titleMin}-${LIMITS.titleMax} characters in the next audit.`,
        guide: ['Open Pages and draft a new title with the preview.', 'Get it approved, apply it in the site editor, publish.', 'Run the audit again.'], agentDraftable: true });
      const k = p.title.trim().toLowerCase();
      titles.set(k, [...(titles.get(k) ?? []), p.url]);
    }
    if (p.metaDescription == null || !p.metaDescription.trim()) add({ rule: 'meta_missing', category: 'meta', severity: 'medium', title: 'Page has no meta description', url: p.url, metric: 'Description length', observed: '0 characters', threshold: `${LIMITS.metaMin}-${LIMITS.metaMax} characters`,
      fix: 'Write a description that says what the page offers and invites the click.', successMetric: `A ${LIMITS.metaMin}-${LIMITS.metaMax} character description in the next audit.`,
      guide: ['Open Pages and draft a description with the preview.', 'Get it approved, apply it in the site editor, publish.', 'Run the audit again.'], agentDraftable: true });
    else {
      const n = p.metaDescription.trim().length;
      if (n < LIMITS.metaMin || n > LIMITS.metaMax) add({ rule: 'meta_length', category: 'meta', severity: 'low', title: n < LIMITS.metaMin ? 'Meta description is short' : 'Meta description may be cut off', url: p.url, metric: 'Description length', observed: `${n} characters`, threshold: `${LIMITS.metaMin}-${LIMITS.metaMax} characters`,
        fix: 'Rewrite the description to fit the snippet length.', successMetric: `Description is ${LIMITS.metaMin}-${LIMITS.metaMax} characters in the next audit.`,
        guide: ['Open Pages and draft a new description.', 'Get it approved, apply it, publish.', 'Run the audit again.'], agentDraftable: true });
    }
    if (p.h1Count === 0) add({ rule: 'h1_missing', category: 'content', severity: 'medium', title: 'Page has no main heading (H1)', url: p.url, metric: 'H1 count', observed: '0', threshold: '1',
      fix: 'Add one H1 that states the page topic.', successMetric: 'Exactly one H1 in the next audit.', guide: ['Edit the page and make the main heading an H1.', 'Publish and run the audit again.'], agentDraftable: true });
    if (p.canonical === '') add({ rule: 'canonical_missing', category: 'indexing', severity: 'low', title: 'Page has no canonical URL', url: p.url, metric: 'Canonical link', observed: 'none', threshold: 'self-referencing canonical',
      fix: 'Add a canonical link pointing to the preferred URL of the page.', successMetric: 'Canonical present in the next audit.', guide: ['Turn on canonical tags in the site’s SEO settings, or add the link tag to the page head.', 'Run the audit again.'], agentDraftable: false });
    if (p.lcpMs != null && p.lcpMs > LIMITS.lcpGood) add({ rule: 'lcp_slow', category: 'performance', severity: p.lcpMs > LIMITS.lcpPoor ? 'high' : 'medium', title: 'Largest content loads slowly (LCP)', url: p.url, metric: 'Largest Contentful Paint (lab)', observed: `${f(p.lcpMs / 1000, 1)} s`, threshold: `at most ${f(LIMITS.lcpGood / 1000, 1)} s`,
      fix: 'Compress and size the hero image, preload it, and cut render-blocking scripts and fonts.', successMetric: `LCP at most ${f(LIMITS.lcpGood / 1000, 1)} s in an audit measured the same way.`,
      guide: ['Find the largest element (usually the hero image).', 'Serve it as WebP/AVIF at the displayed size and preload it.', 'Defer scripts that are not needed for first paint.', 'Run the audit again with the same provider and device.'], agentDraftable: true });
    if (p.cls != null && p.cls > LIMITS.clsGood) add({ rule: 'cls_high', category: 'performance', severity: p.cls > LIMITS.clsPoor ? 'high' : 'medium', title: 'Layout shifts while loading (CLS)', url: p.url, metric: 'Cumulative Layout Shift (lab)', observed: f(p.cls, 2), threshold: `at most ${LIMITS.clsGood}`,
      fix: 'Give images, embeds and ad slots fixed dimensions; avoid inserting content above existing content.', successMetric: `CLS at most ${LIMITS.clsGood} in an audit measured the same way.`,
      guide: ['Set width and height on images and embeds.', 'Reserve space for banners and late content.', 'Run the audit again with the same provider and device.'], agentDraftable: true });
    if (p.tbtMs != null && p.tbtMs > LIMITS.tbtGood) add({ rule: 'tbt_high', category: 'performance', severity: p.tbtMs > LIMITS.tbtPoor ? 'high' : 'medium', title: 'Main thread is blocked (TBT)', url: p.url, metric: 'Total Blocking Time (lab)', observed: `${f(p.tbtMs)} ms`, threshold: `at most ${LIMITS.tbtGood} ms`,
      fix: 'Remove or defer heavy third-party scripts and split large bundles.', successMetric: `TBT at most ${LIMITS.tbtGood} ms in an audit measured the same way.`,
      guide: ['List third-party scripts on the page.', 'Remove unused ones; load the rest after interaction.', 'Run the audit again with the same provider and device.'], agentDraftable: true });
    if (p.imagesWithoutAlt != null && p.imagesWithoutAlt > 0) add({ rule: 'img_alt_missing', category: 'content', severity: 'low', title: 'Images without alt text', url: p.url, metric: 'Images without alt', observed: String(p.imagesWithoutAlt), threshold: '0',
      fix: 'Describe each meaningful image in its alt text; mark decorative ones as decorative.', successMetric: 'No image without alt text in the next audit.', guide: ['Open the page in the site editor.', 'Add alt text to each image listed.', 'Publish and run the audit again.'], agentDraftable: true });
    for (const l of p.links) {
      if (l.status != null && l.status >= 400) add({ rule: 'broken_link', key: l.url, category: 'links', severity: 'high', title: 'Broken link', url: p.url, metric: `Link to ${l.url}`, observed: `HTTP ${l.status}`, threshold: 'below 400',
        fix: `Point the link to a live page or remove it (target ${l.url}).`, successMetric: 'The link target returns 200 in the next audit.',
        guide: [`Open ${p.url} in the site editor.`, `Find the link to ${l.url}.`, 'Change it to the right page or remove it, then publish.', 'Run the audit again.'], agentDraftable: false });
    }
  }
  for (const [, urls] of titles) {
    if (urls.length < 2) continue;
    for (const u of urls) add({ rule: 'title_duplicate', category: 'meta', severity: 'medium', title: 'Title is used on more than one page', url: u, metric: 'Pages with this title', observed: String(urls.length), threshold: '1',
      fix: 'Give each page its own title.', successMetric: 'Each audited page has a unique title in the next audit.', guide: ['Open Pages and draft a distinct title for this URL.', 'Get it approved, apply it, publish.', 'Run the audit again.'], agentDraftable: true });
  }
  return out;
}

export interface Deduction { rule: string; severity: Severity; count: number; points: number; capped: boolean }

/** Score = 100 minus the points per finding (SEVERITY_POINTS), each rule
 *  capped at RULE_CAP, floored at 0. The deductions are returned so the
 *  screen can show exactly where every point went. */
export function scoreOf(findings: Finding[]): { score: number; deductions: Deduction[] } {
  const by = new Map<string, Deduction>();
  for (const x of findings) {
    const k = `${x.rule}|${x.severity}`;
    const d = by.get(k) ?? { rule: x.rule, severity: x.severity, count: 0, points: 0, capped: false };
    d.count += 1;
    by.set(k, d);
  }
  const perRule = new Map<string, number>();
  const deductions = [...by.values()].sort((a, b) => SEVERITY_POINTS[b.severity] - SEVERITY_POINTS[a.severity] || a.rule.localeCompare(b.rule));
  for (const d of deductions) {
    const raw = d.count * SEVERITY_POINTS[d.severity];
    const used = perRule.get(d.rule) ?? 0;
    d.points = Math.min(raw, Math.max(0, RULE_CAP - used));
    d.capped = d.points < raw;
    perRule.set(d.rule, used + d.points);
  }
  const total = deductions.reduce((s, d) => s + d.points, 0);
  return { score: Math.max(0, 100 - total), deductions };
}

/** SERP snippet checks for a title and description draft. */
export function snippetCheck(title: string, meta: string) {
  const t = title.trim().length;
  const m = meta.trim().length;
  const cut = (s: string, n: number) => (s.trim().length > n ? `${s.trim().slice(0, n - 1).trimEnd()}…` : s.trim());
  return {
    title: { length: t, ok: t >= LIMITS.titleMin && t <= LIMITS.titleMax, guide: `${LIMITS.titleMin}-${LIMITS.titleMax} characters`, preview: cut(title, LIMITS.titleMax) },
    meta: { length: m, ok: m >= LIMITS.metaMin && m <= LIMITS.metaMax, guide: `${LIMITS.metaMin}-${LIMITS.metaMax} characters`, preview: cut(meta, LIMITS.metaMax) },
  };
}

export interface RunForCompare { id: string; status: string; methodKey: string; score: number | null; createdAt: string; pages: PageMeasure[] }
const METRICS = [['lcpMs', 'LCP (ms)', 'lower'], ['cls', 'CLS', 'lower'], ['tbtMs', 'TBT (ms)', 'lower']] as const;

/** Before/after between two runs, only when both completed and were
 *  measured the same way (same provider, device and tool version). */
export function compareRuns(before: RunForCompare, after: RunForCompare) {
  if (before.status !== 'completed' || after.status !== 'completed') return { comparable: false as const, reason: 'Both audits must have completed measurements.' };
  if (before.methodKey !== after.methodKey) return { comparable: false as const, reason: `Not comparable: measured differently (${before.methodKey} vs ${after.methodKey}).` };
  const rows: Array<{ url: string; metric: string; before: number; after: number; change: number; better: boolean }> = [];
  for (const a of after.pages) {
    const b = before.pages.find((x) => x.url === a.url);
    if (!b) continue;
    for (const [k, label] of METRICS) {
      const bv = b[k], av = a[k];
      if (bv == null || av == null) continue;
      rows.push({ url: a.url, metric: label, before: bv, after: av, change: Number((av - bv).toFixed(3)), better: av < bv });
    }
  }
  return { comparable: true as const, methodKey: after.methodKey, score: { before: before.score, after: after.score }, rows };
}

/** Performance regressions between two comparable runs (used by monitors). */
export function regressions(before: RunForCompare, after: RunForCompare) {
  const c = compareRuns(before, after);
  if (!c.comparable) return [];
  const out: Array<{ url: string; metric: string; before: number; after: number }> = [];
  for (const r of c.rows) {
    const limit = r.metric.startsWith('LCP') ? LIMITS.lcpGood : r.metric.startsWith('CLS') ? LIMITS.clsGood : LIMITS.tbtGood;
    // A regression: worse by more than 20% and now over the "good" limit.
    if (r.after > r.before * 1.2 && r.after > limit) out.push({ url: r.url, metric: r.metric, before: r.before, after: r.after });
  }
  return out;
}

/** NAP consistency of recorded listings against the business facts. */
export function normPhone(s: string | null | undefined) { return (s ?? '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''); }
export function normText(s: string | null | undefined) {
  return (s ?? '').toLowerCase().replace(/[.,#]/g, ' ')
    .replace(/\bstreet\b/g, 'st').replace(/\bavenue\b/g, 'ave').replace(/\broad\b/g, 'rd').replace(/\bsuite\b/g, 'ste').replace(/\bboulevard\b/g, 'blvd')
    .replace(/\s+/g, ' ').trim();
}
export function napCheck(facts: { business_name: string | null; address: string | null; phone: string | null; categories: string[]; primary_category: string | null } | null,
  l: { name: string | null; address: string | null; phone: string | null; categories: string[] }) {
  const field = (key: 'name' | 'address' | 'phone', expected: string | null, actual: string | null, eq: (a: string, b: string) => boolean) => {
    if (!expected) return { key, state: 'no_reference' as const, expected, actual };
    if (!actual) return { key, state: 'missing' as const, expected, actual };
    return { key, state: eq(expected, actual) ? 'match' as const : 'mismatch' as const, expected, actual };
  };
  const fields = [
    field('name', facts?.business_name ?? null, l.name, (a, b) => normText(a) === normText(b)),
    field('address', facts?.address ?? null, l.address, (a, b) => normText(a) === normText(b)),
    field('phone', facts?.phone ?? null, l.phone, (a, b) => normPhone(a) === normPhone(b) && normPhone(a).length > 0),
  ];
  const primary = facts?.primary_category ?? null;
  const category = !primary ? { state: 'no_reference' as const } : l.categories.some((c) => normText(c) === normText(primary)) ? { state: 'match' as const } : { state: l.categories.length ? 'mismatch' as const : 'missing' as const };
  return { fields, category, consistent: fields.every((x) => x.state === 'match') && category.state === 'match' };
}

/** Reserved names that never point at a real business (RFC 2606/6761). */
export function isFixtureHost(url: string): boolean {
  let h: string;
  try { h = new URL(url).hostname.toLowerCase(); } catch { return false; }
  return /(^|\.)(example|test|invalid)$/.test(h) || /(^|\.)example\.(com|net|org)$/.test(h);
}
