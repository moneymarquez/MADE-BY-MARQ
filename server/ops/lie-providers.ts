import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { FetchOutcome } from './lie-model';

// LIE research providers. Public pages are fetched with GET only, never a
// form submission. The live fetcher honours robots.txt, validates every
// destination (and every redirect hop) as a public host, keeps one request
// at a time per domain, and caps size and time. Fetched content is data.

export interface FetchedPage { url: string; finalUrl: string; outcome: FetchOutcome; status?: number; html?: string; frameAllowed?: boolean; checkedAt: string; retryAfterSeconds?: number }
export type DomainResult = 'available' | 'unavailable' | 'premium_or_restricted' | 'unknown';
export interface LieProviders {
  /** 'off' = research flag off: every fetch is `skipped` (no request). */
  readonly fetchMode: 'fixture' | 'live' | 'off';
  fetchPage(url: string, now: Date): Promise<FetchedPage>;
  readonly domainProvider: string;
  checkDomain(domain: string): Promise<DomainResult>;
  /** Gated browser audit (#76): a separate worker returns Lighthouse scores
   *  and an optional screenshot URL. Absent unless configured. */
  browserAudit?: (url: string) => Promise<BrowserAudit | null>;
  readonly browserAuditProvider?: string;
}
export interface BrowserAudit { scores: { performance?: number | null; accessibility?: number | null; best_practices?: number | null; seo?: number | null }; screenshotUrl?: string | null; viewport?: string | null; seconds?: number | null }
export interface LieFixtureState {
  /** url → page the fixture returns. Missing → not_found. */
  pages: Map<string, Omit<FetchedPage, 'checkedAt' | 'url'> & { delayMs?: number }>;
  domains: Map<string, DomainResult>;
  fetched: string[];
  /** url → audit the fixture worker returns; set `auditOn` to offer the audit. */
  audits?: Map<string, BrowserAudit>;
  auditOn?: boolean;
  audited?: string[];
}

export function fixtureLie(state: LieFixtureState): LieProviders {
  return {
    fetchMode: 'fixture',
    async fetchPage(url, now) {
      state.fetched.push(url);
      const p = state.pages.get(url);
      if (p?.delayMs) await new Promise((r) => setTimeout(r, p.delayMs));
      if (!p) return { url, finalUrl: url, outcome: 'not_found', status: 404, checkedAt: now.toISOString() };
      return { url, ...p, finalUrl: p.finalUrl ?? url, checkedAt: now.toISOString() };
    },
    domainProvider: state.domains.size ? 'fixture' : 'none',
    async checkDomain(d) { return state.domains.get(d) ?? 'unknown'; },
    get browserAudit() {
      if (!state.auditOn) return undefined;
      return async (url: string) => { (state.audited ??= []).push(url); return state.audits?.get(url) ?? null; };
    },
    get browserAuditProvider() { return state.auditOn ? 'fixture' : undefined; },
  };
}

/** Client for the separate browser-audit worker (OPS_BROWSER_AUDIT_URL):
 *  POST {url} → {scores, screenshot_url, viewport, seconds}. The worker owns
 *  Chromium, its memory cap and its concurrency; this container never
 *  launches a browser. Public destinations only; 90 s timeout. */
export function browserAuditClient(base: string, token: string | undefined, fetchImpl: typeof fetch = globalThis.fetch): (url: string) => Promise<BrowserAudit | null> {
  return async (url) => {
    if (!(await publicDestination(url))) return null;
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 90_000);
    try {
      const r = await fetchImpl(new URL('/audit', base), { method: 'POST', signal: ac.signal, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ url }) });
      if (!r.ok) return null;
      const j = (await r.json()) as { scores?: BrowserAudit['scores']; screenshot_url?: string | null; viewport?: string | null; seconds?: number | null };
      const num = (v: unknown) => (typeof v === 'number' && v >= 0 && v <= 1 ? Math.round(v * 100) / 100 : null);
      const sc = j.scores ?? {};
      const shot = typeof j.screenshot_url === 'string' && /^https:\/\//.test(j.screenshot_url) ? j.screenshot_url.slice(0, 500) : null;
      return { scores: { performance: num(sc.performance), accessibility: num(sc.accessibility), best_practices: num(sc.best_practices), seo: num(sc.seo) }, screenshotUrl: shot, viewport: typeof j.viewport === 'string' ? j.viewport.slice(0, 20) : null, seconds: typeof j.seconds === 'number' ? Math.min(600, j.seconds) : null };
    } catch { return null; } finally { clearTimeout(t); }
  };
}

export function offLie(): LieProviders {
  return {
    fetchMode: 'off',
    async fetchPage(url, now) { return { url, finalUrl: url, outcome: 'skipped', checkedAt: now.toISOString() }; },
    domainProvider: 'none',
    async checkDomain() { return 'unknown'; },
  };
}

// ── Live static fetcher ──────────────────────────────────────────────────
export const LIE_USER_AGENT = 'MadeByMarqResearch/1.0 (+https://madebymarquez.com; public-page check, no form submissions)';
const MAX_BYTES = 1_500_000;
const TIMEOUT_MS = 10_000;

export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('::ffff:') && isPrivateAddress(v.slice(7));
  }
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => Number.isNaN(n))) return true;
  return p[0] === 10 || p[0] === 127 || p[0] === 0 || (p[0] === 169 && p[1] === 254) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127) || p[0] >= 224;
}

/** Public http(s) URL on port 80/443 whose host resolves only to public addresses. */
export async function publicDestination(raw: string, resolve: (h: string) => Promise<string[]> = async (h) => (await lookup(h, { all: true })).map((a) => a.address)): Promise<URL | null> {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password || (u.port && u.port !== '80' && u.port !== '443')) return null;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return null;
  const addrs = isIP(host) ? [host] : await resolve(host).catch(() => []);
  if (!addrs.length || addrs.some(isPrivateAddress)) return null;
  return u;
}

/** Minimal robots.txt evaluation for our agent and `*` (longest match wins). */
export function robotsAllows(robots: string, path: string, agent = 'madebymarqresearch'): boolean {
  const groups: Array<{ agents: string[]; rules: Array<{ allow: boolean; path: string }> }> = [];
  let cur: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const line of robots.split(/\r?\n/)) {
    const l = line.replace(/#.*/, '').trim();
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(l);
    if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === 'user-agent') {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(v.toLowerCase()); lastWasAgent = true;
    } else if ((k === 'allow' || k === 'disallow') && cur) {
      lastWasAgent = false;
      if (v) cur.rules.push({ allow: k === 'allow', path: v });
    } else lastWasAgent = false;
  }
  const g = groups.find((x) => x.agents.some((a) => a !== '*' && agent.includes(a))) ?? groups.find((x) => x.agents.includes('*'));
  if (!g) return true;
  let best: { allow: boolean; path: string } | null = null;
  for (const r of g.rules) {
    const re = new RegExp('^' + r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
    if (re.test(path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return best ? best.allow : true;
}

export function frameAllowed(headers: Headers): boolean {
  const xfo = (headers.get('x-frame-options') ?? '').toLowerCase();
  if (xfo.includes('deny') || xfo.includes('sameorigin')) return false;
  const csp = (headers.get('content-security-policy') ?? '').toLowerCase();
  const fa = /frame-ancestors([^;]*)/.exec(csp);
  if (fa && !fa[1].includes('*')) return false;
  return true;
}

export function liveLie(fetchImpl: typeof fetch = globalThis.fetch, domainCheck?: (d: string) => Promise<DomainResult>, domainProvider = 'none'): LieProviders {
  const robotsCache = new Map<string, string>();
  const busy = new Map<string, Promise<unknown>>();
  const timed = async (url: URL) => {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), TIMEOUT_MS);
    try { return await fetchImpl(url, { method: 'GET', redirect: 'manual', signal: ac.signal, headers: { 'user-agent': LIE_USER_AGENT, accept: 'text/html,application/xhtml+xml' } }); }
    finally { clearTimeout(t); }
  };
  async function robotsFor(u: URL): Promise<string> {
    if (robotsCache.has(u.origin)) return robotsCache.get(u.origin)!;
    let body = '';
    try {
      const r = await timed(new URL('/robots.txt', u.origin));
      if (r.status === 200) body = (await r.text()).slice(0, 200_000);
      // 401/403 on robots.txt: treat the site as disallowed.
      else if (r.status === 401 || r.status === 403) body = 'User-agent: *\nDisallow: /';
    } catch { /* unreachable robots: allowed, the page fetch reports its own outcome */ }
    robotsCache.set(u.origin, body);
    return body;
  }
  async function one(url: string, now: Date): Promise<FetchedPage> {
    const checkedAt = now.toISOString();
    let u = await publicDestination(url);
    if (!u) return { url, finalUrl: url, outcome: 'blocked', checkedAt };
    for (let hop = 0; hop < 4; hop++) {
      if (!robotsAllows(await robotsFor(u), u.pathname + u.search)) return { url, finalUrl: u.href, outcome: 'robots_denied', checkedAt };
      let r: Response;
      try { r = await timed(u); } catch (e) { return { url, finalUrl: u.href, outcome: (e as Error).name === 'AbortError' ? 'timeout' : 'error', checkedAt }; }
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
        const next = await publicDestination(new URL(r.headers.get('location')!, u).href);
        if (!next) return { url, finalUrl: u.href, outcome: 'blocked', status: r.status, checkedAt };
        u = next; continue;
      }
      const retryAfter = Number(r.headers.get('retry-after')) || undefined;
      if (r.status === 404 || r.status === 410) return { url, finalUrl: u.href, outcome: 'not_found', status: r.status, checkedAt };
      if (r.status === 401 || r.status === 403 || r.status === 429) return { url, finalUrl: u.href, outcome: 'blocked', status: r.status, checkedAt, retryAfterSeconds: retryAfter };
      if (r.status >= 400) return { url, finalUrl: u.href, outcome: 'error', status: r.status, checkedAt, retryAfterSeconds: retryAfter };
      if (!(r.headers.get('content-type') ?? '').includes('html')) return { url, finalUrl: u.href, outcome: 'ok', status: r.status, html: '', frameAllowed: frameAllowed(r.headers), checkedAt };
      const buf = await r.arrayBuffer();
      return { url, finalUrl: u.href, outcome: 'ok', status: r.status, html: Buffer.from(buf.slice(0, MAX_BYTES)).toString('utf8'), frameAllowed: frameAllowed(r.headers), checkedAt };
    }
    return { url, finalUrl: u.href, outcome: 'error', checkedAt };
  }
  return {
    fetchMode: 'live',
    async fetchPage(url, now) {
      let host = url;
      try { host = new URL(url).host; } catch { /* invalid: one() reports blocked */ }
      // One request at a time per domain.
      const prev = busy.get(host) ?? Promise.resolve();
      const run = prev.then(() => one(url, now), () => one(url, now));
      busy.set(host, run.catch(() => undefined));
      return run;
    },
    domainProvider,
    async checkDomain(d) { return domainCheck ? domainCheck(d).catch(() => 'unknown' as const) : 'unknown'; },
  };
}
