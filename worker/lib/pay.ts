// Same-origin broker for the private payment page (#/pay/<token>).
//
// The browser posts its link token to this site's own /api/pay/* routes.
// This handler forwards it, server to server, to the billing upstream, which
// owns the agreement, the price, the Stripe secret key, the webhook, and the
// billing state. The response comes back here, gets checked, and only the
// fields the page needs are passed through.
//
// Two upstreams speak the same contract (docs/PAYMENTS.md, v1), chosen by
// PAY_UPSTREAM:
//   - `ecodemarq` (default): EcoDeMarq's /api/billing/embed/{summary,session}
//   - `ops`: the Made by Marq operations app's /api/pay/{summary,session}
//     (issue #14). Pay links are then issued from the ops CRM.
//
// What never happens here:
//   - the browser supplies an amount, a term, a mode or a session ID: the
//     only input accepted is the token;
//   - the token appears in a URL or a log line (it rides in POST bodies; the
//     page carries it in the URL fragment, which browsers don't send);
//   - a test-mode response is shown on a live site or vice versa: a mismatch
//     between PAY_STRIPE_MODE and the response's livemode, publishable key
//     or client secret prefix answers `unavailable`.
//
// Shared by both runtimes (server/app.ts and worker/index.ts).

export type StripeMode = 'test' | 'live';

export type PayUpstream = 'ecodemarq' | 'ops';

export interface PayConfig {
  upstream: PayUpstream;
  /** Billing upstream origin for this environment (EcoDeMarq or the ops app). */
  upstreamUrl: string;
  brokerSecret: string;
  /** This site's own origin, sent as X-Embed-Origin. */
  publicOrigin: string;
  stripeMode: StripeMode;
}

export type PayState =
  | 'payable'
  | 'processing'
  | 'paid'
  | 'not_signed'
  | 'expired'
  | 'closed'
  | 'not_found'
  | 'unavailable';

const STATES: ReadonlySet<string> = new Set<PayState>([
  'payable',
  'processing',
  'paid',
  'not_signed',
  'expired',
  'closed',
  'not_found',
  'unavailable',
]);

export interface ScheduleItem {
  label: string;
  amountCents: number;
  due: string | null;
}

export interface PaySummary {
  projectLabel: string;
  currency: 'usd';
  kind: 'installment_plan' | 'one_time' | 'retainer';
  dueTodayCents: number;
  totalCents: number | null;
  schedule: ScheduleItem[];
  livemode: boolean;
}

export interface SummaryResponse {
  state: PayState;
  summary?: PaySummary;
}

export interface SessionResponse {
  state: PayState;
  clientSecret?: string;
  publishableKey?: string;
  livemode?: boolean;
  expiresAt?: string;
}

/** The pay token: 32 random bytes, base64url, no padding. */
export const PAY_TOKEN = /^[A-Za-z0-9_-]{43}$/;

const UPSTREAM_TIMEOUT_MS = 10_000;

export type PayLog = (msg: Record<string, unknown>) => void;

// ── Configuration ──────────────────────────────────────────────────────────

type RawEnv = Record<string, string | undefined>;

const UPSTREAM_VARS: Record<PayUpstream, readonly [string, string]> = {
  ecodemarq: ['ECODEMARQ_BILLING_URL', 'ECODEMARQ_BROKER_SECRET'],
  ops: ['OPS_BILLING_URL', 'OPS_BROKER_SECRET'],
};

const UPSTREAM_PATH: Record<PayUpstream, string> = {
  ecodemarq: '/api/billing/embed',
  ops: '/api/pay',
};

function opt(raw: RawEnv, name: string): string | undefined {
  const v = raw[name]?.trim();
  return v ? v : undefined;
}

function origin(value: string, name: string, problems: string[]): string {
  try {
    const u = new URL(value);
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new Error();
    if (u.pathname !== '/' || u.search || u.hash) throw new Error();
    return u.origin;
  } catch {
    problems.push(`${name} must be a bare https origin, e.g. https://example.com (http only for localhost)`);
    return '';
  }
}

/** All four variables for the chosen upstream, or none. Partial
 *  configuration is an error rather than a quiet "payments off", so a lost
 *  variable fails the deploy. PAY_UPSTREAM defaults to `ecodemarq`. */
export function parsePayConfig(raw: RawEnv, problems: string[]): PayConfig | null {
  const upstreamRaw = (opt(raw, 'PAY_UPSTREAM') ?? 'ecodemarq').toLowerCase();
  if (upstreamRaw !== 'ecodemarq' && upstreamRaw !== 'ops') {
    problems.push('PAY_UPSTREAM must be ecodemarq or ops');
    return null;
  }
  const upstream = upstreamRaw as PayUpstream;
  const [urlVar, secretVar] = UPSTREAM_VARS[upstream];
  const vars = [urlVar, secretVar, 'PAY_PUBLIC_ORIGIN', 'PAY_STRIPE_MODE'];
  const set = vars.filter((n) => opt(raw, n) !== undefined);
  if (set.length === 0) {
    if (opt(raw, 'PAY_UPSTREAM')) problems.push(`PAY_UPSTREAM=${upstream} needs ${vars.join(', ')}`);
    return null;
  }
  if (set.length < vars.length) {
    const missing = vars.filter((n) => !set.includes(n));
    problems.push(`private payments need all of ${vars.join(', ')} (missing: ${missing.join(', ')})`);
    return null;
  }
  const upstreamUrl = origin(opt(raw, urlVar)!, urlVar, problems);
  const publicOrigin = origin(opt(raw, 'PAY_PUBLIC_ORIGIN')!, 'PAY_PUBLIC_ORIGIN', problems);
  const brokerSecret = opt(raw, secretVar)!;
  if (brokerSecret.length < 32) problems.push(`${secretVar} must be at least 32 characters`);
  const mode = opt(raw, 'PAY_STRIPE_MODE')!.toLowerCase();
  if (mode !== 'test' && mode !== 'live') problems.push('PAY_STRIPE_MODE must be test or live');
  if (problems.length) return null;
  return { upstream, upstreamUrl, brokerSecret, publicOrigin, stripeMode: mode as StripeMode };
}

// ── Rate limiting ──────────────────────────────────────────────────────────

/** Fixed-window limiter per client. Every broker call reaches the upstream
 *  from this one server, so the upstream can't tell visitors apart: the per-visitor
 *  limit has to live here. */
export class RateLimiter {
  private hits = new Map<string, { count: number; reset: number }>();
  private limit: number;
  private windowMs: number;

  constructor(limit = 20, windowMs = 60_000) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  allow(key: string, now = Date.now()): boolean {
    const entry = this.hits.get(key);
    if (!entry || entry.reset <= now) {
      if (this.hits.size > 10_000) this.hits.clear();
      this.hits.set(key, { count: 1, reset: now + this.windowMs });
      return true;
    }
    entry.count += 1;
    return entry.count <= this.limit;
  }
}

// ── Response validation ────────────────────────────────────────────────────

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isDate = (v: unknown): v is string | null => v === null || (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v));
const KINDS = new Set(['installment_plan', 'one_time', 'retainer']);

function cleanSummary(raw: unknown, mode: StripeMode): PaySummary | 'mismatch' | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  if (typeof s.livemode !== 'boolean') return null;
  if (s.livemode !== (mode === 'live')) return 'mismatch';
  if (typeof s.projectLabel !== 'string' || !s.projectLabel.trim()) return null;
  if (s.currency !== 'usd') return null;
  if (typeof s.kind !== 'string' || !KINDS.has(s.kind)) return null;
  if (!isInt(s.dueTodayCents)) return null;
  if (!(s.totalCents === null || isInt(s.totalCents))) return null;
  if (!Array.isArray(s.schedule) || s.schedule.length > 104) return null;
  const schedule: ScheduleItem[] = [];
  for (const item of s.schedule) {
    if (!item || typeof item !== 'object') return null;
    const i = item as Record<string, unknown>;
    if (typeof i.label !== 'string' || !isInt(i.amountCents) || !isDate(i.due)) return null;
    schedule.push({ label: i.label.slice(0, 80), amountCents: i.amountCents, due: i.due });
  }
  return {
    projectLabel: s.projectLabel.slice(0, 120),
    currency: 'usd',
    kind: s.kind as PaySummary['kind'],
    dueTodayCents: s.dueTodayCents,
    totalCents: s.totalCents as number | null,
    schedule,
    livemode: s.livemode,
  };
}

function cleanState(v: unknown): PayState | null {
  return typeof v === 'string' && STATES.has(v) ? (v as PayState) : null;
}

const WITH_SUMMARY: ReadonlySet<PayState> = new Set(['payable', 'processing', 'paid']);

export function validateSummary(body: unknown, mode: StripeMode, log: PayLog): SummaryResponse {
  const b = (body ?? {}) as Record<string, unknown>;
  const state = cleanState(b.state);
  if (!state) {
    log({ msg: 'pay upstream returned an unknown state' });
    return { state: 'unavailable' };
  }
  if (!WITH_SUMMARY.has(state)) return { state };
  const summary = cleanSummary(b.summary, mode);
  if (summary === 'mismatch') {
    log({ msg: 'pay mode mismatch', expected: mode });
    return { state: 'unavailable' };
  }
  if (!summary) {
    log({ msg: 'pay upstream returned a malformed summary' });
    return { state: 'unavailable' };
  }
  return { state, summary };
}

export function validateSession(body: unknown, mode: StripeMode, log: PayLog): SessionResponse {
  const b = (body ?? {}) as Record<string, unknown>;
  const state = cleanState(b.state);
  if (!state) {
    log({ msg: 'pay upstream returned an unknown state' });
    return { state: 'unavailable' };
  }
  if (state !== 'payable') return { state };
  const live = mode === 'live';
  const { clientSecret, publishableKey, livemode, expiresAt } = b;
  if (
    typeof clientSecret !== 'string' ||
    typeof publishableKey !== 'string' ||
    typeof livemode !== 'boolean' ||
    (expiresAt !== undefined && typeof expiresAt !== 'string')
  ) {
    log({ msg: 'pay upstream returned a malformed session' });
    return { state: 'unavailable' };
  }
  const keyPrefix = live ? 'pk_live_' : 'pk_test_';
  const secretPrefix = live ? 'cs_live_' : 'cs_test_';
  if (livemode !== live || !publishableKey.startsWith(keyPrefix) || !clientSecret.startsWith(secretPrefix)) {
    log({ msg: 'pay mode mismatch', expected: mode });
    return { state: 'unavailable' };
  }
  if (!/^[A-Za-z0-9_]+$/.test(publishableKey) || !/^cs_(test|live)_[A-Za-z0-9_]+$/.test(clientSecret)) {
    log({ msg: 'pay upstream returned a malformed session' });
    return { state: 'unavailable' };
  }
  return { state, clientSecret, publishableKey, livemode, expiresAt: expiresAt as string | undefined };
}

// ── Handler ────────────────────────────────────────────────────────────────

function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex, nofollow',
      'referrer-policy': 'no-referrer',
    },
  });
}

export interface PayDeps {
  fetch: typeof fetch;
  limiter: RateLimiter;
  log: PayLog;
}

export async function handlePay(
  request: Request,
  cfg: PayConfig | null,
  clientKey: string,
  deps: PayDeps,
): Promise<Response> {
  const path = new URL(request.url).pathname;
  const action = path === '/api/pay/summary' ? 'summary' : path === '/api/pay/session' ? 'session' : null;
  if (!action) return reply({ error: 'Not found' }, 404);
  if (request.method !== 'POST') return reply({ error: 'Method not allowed' }, 405);

  // Same-origin only. Browsers send Sec-Fetch-Site on every request they
  // make; another site's page posting here is refused outright.
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return reply({ error: 'Forbidden' }, 403);

  if (!cfg) return reply({ state: 'unavailable' }, 503);
  if (!deps.limiter.allow(clientKey)) return reply({ state: 'unavailable', error: 'Too many requests' }, 429);

  let token: unknown;
  try {
    token = ((await request.json()) as { token?: unknown })?.token;
  } catch {
    return reply({ error: 'Bad request' }, 400);
  }
  // A malformed token can't match anything; answer without asking upstream.
  if (typeof token !== 'string' || !PAY_TOKEN.test(token)) return reply({ state: 'not_found' });

  let upstream: Response;
  try {
    upstream = await deps.fetch(`${cfg.upstreamUrl}${UPSTREAM_PATH[cfg.upstream]}/${action}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${cfg.brokerSecret}`,
        'x-embed-origin': cfg.publicOrigin,
      },
      body: JSON.stringify({ token }),
      redirect: 'error',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (err) {
    deps.log({ msg: 'pay upstream unreachable', action, error: err instanceof Error ? err.name : 'error' });
    return reply({ state: 'unavailable' });
  }

  if (!upstream.ok) {
    // 404 here means the upstream refused the broker (feature off, wrong
    // secret or origin). That's a configuration problem, not the visitor's.
    deps.log({ msg: 'pay upstream refused', action, status: upstream.status });
    return reply({ state: 'unavailable' });
  }

  let body: unknown;
  try {
    body = await upstream.json();
  } catch {
    deps.log({ msg: 'pay upstream returned non-JSON', action });
    return reply({ state: 'unavailable' });
  }

  return reply(
    action === 'summary'
      ? validateSummary(body, cfg.stripeMode, deps.log)
      : validateSession(body, cfg.stripeMode, deps.log),
  );
}
