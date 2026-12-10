// Same-origin broker for the quiz intake (issue #19, DEV-051; D-17).
//
// The quiz page posts the visitor's answers and contact details to this
// site's own POST /api/intake. This handler checks them, adds consent
// evidence the browser can't be trusted to supply (a keyed hash of the
// client IP, the user agent), and forwards them server to server to the
// operations app's POST /api/intake/quiz. Ops creates or matches the lead
// and records consent; nothing is stored here.
//
// D-17 turns the site backend on narrowly: this route and the pay routes
// reach ops; everything else stays disabled. It works with
// BACKEND_MODE=disabled because main.ts allows outbound requests to the
// configured ops origin only.
//
// What never happens here:
//   - a raw IP, email, phone or name in a log line;
//   - a segment or result taken from the browser (ops recomputes it);
//   - a WhatsApp consent recorded without a phone number and the exact,
//     versioned consent text the page showed.
//
// Shared by both runtimes (server/app.ts and worker/index.ts).

import { RateLimiter } from './pay';
import { CONSENT_TEXTS, EMAIL_RE, parseAnswers, toE164 } from './quiz';

export interface IntakeConfig {
  /** Operations app origin. */
  opsUrl: string;
  brokerSecret: string;
  /** This site's own origin, sent as X-Embed-Origin. */
  publicOrigin: string;
}

type RawEnv = Record<string, string | undefined>;

export const INTAKE_VARS = ['INTAKE_OPS_URL', 'INTAKE_BROKER_SECRET', 'INTAKE_PUBLIC_ORIGIN'] as const;

const UPSTREAM_TIMEOUT_MS = 10_000;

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

/** All three variables or none: a partial setup fails the deploy instead of
 *  quietly turning intake off. */
export function parseIntakeConfig(raw: RawEnv, problems: string[]): IntakeConfig | null {
  const set = INTAKE_VARS.filter((n) => opt(raw, n) !== undefined);
  if (set.length === 0) return null;
  if (set.length < INTAKE_VARS.length) {
    const missing = INTAKE_VARS.filter((n) => !set.includes(n));
    problems.push(`quiz intake needs all of ${INTAKE_VARS.join(', ')} (missing: ${missing.join(', ')})`);
    return null;
  }
  const before = problems.length;
  const opsUrl = origin(opt(raw, 'INTAKE_OPS_URL')!, 'INTAKE_OPS_URL', problems);
  const publicOrigin = origin(opt(raw, 'INTAKE_PUBLIC_ORIGIN')!, 'INTAKE_PUBLIC_ORIGIN', problems);
  const brokerSecret = opt(raw, 'INTAKE_BROKER_SECRET')!;
  if (brokerSecret.length < 32) problems.push('INTAKE_BROKER_SECRET must be at least 32 characters');
  if (problems.length > before) return null;
  return { opsUrl, brokerSecret, publicOrigin };
}

// ── Validation ─────────────────────────────────────────────────────────────

export interface IntakeSubmission {
  /** Random per quiz run (the page makes it), so a double submit or a
   *  retry lands on the same lead instead of a second one. */
  submissionId: string;
  answers: Record<string, string>;
  startedAt: string | null;
  contact: { name: string; email: string; businessName: string; phone: string | null };
  whatsapp: { consent: boolean; textVersion: string | null };
  utm: Record<string, string>;
  referrer: string | null;
  landingPath: string | null;
}

const str = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length > 0 && t.length <= max ? t : null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const UTM_KEYS = ['source', 'medium', 'campaign', 'term', 'content'] as const;

export type ParseResult = { ok: true; value: IntakeSubmission } | { ok: false; field: string } | { ok: 'spam' };

/** Strict: unknown shapes are refused, never coerced. The `website` field
 *  is a honeypot the page hides from people; a filled one is dropped
 *  silently. */
export function parseSubmission(raw: unknown): ParseResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, field: 'body' };
  const b = raw as Record<string, unknown>;
  if (typeof b.website === 'string' && b.website.trim()) return { ok: 'spam' };

  const submissionId = typeof b.submissionId === 'string' && UUID.test(b.submissionId) ? b.submissionId.toLowerCase() : null;
  if (!submissionId) return { ok: false, field: 'submissionId' };

  const answers = parseAnswers(b.answers);
  if (!answers) return { ok: false, field: 'answers' };

  const c = (b.contact ?? {}) as Record<string, unknown>;
  const name = str(c.name, 120);
  if (!name) return { ok: false, field: 'name' };
  const email = str(c.email, 254)?.toLowerCase() ?? null;
  if (!email || !EMAIL_RE.test(email)) return { ok: false, field: 'email' };
  const businessName = str(c.businessName, 160);
  if (!businessName) return { ok: false, field: 'businessName' };
  let phone: string | null = null;
  if (typeof c.phone === 'string' && c.phone.trim()) {
    phone = c.phone.length <= 32 ? toE164(c.phone) : null;
    if (!phone) return { ok: false, field: 'phone' };
  }

  const w = (b.whatsapp ?? {}) as Record<string, unknown>;
  if (w.consent !== undefined && typeof w.consent !== 'boolean') return { ok: false, field: 'whatsapp' };
  const consent = w.consent === true;
  let textVersion: string | null = null;
  if (consent) {
    // Consent is only meaningful with a number to message and the exact
    // words the visitor saw.
    if (!phone) return { ok: false, field: 'phone' };
    if (typeof w.textVersion !== 'string' || !(w.textVersion in CONSENT_TEXTS)) return { ok: false, field: 'whatsapp' };
    textVersion = w.textVersion;
  }

  let startedAt: string | null = null;
  if (typeof b.startedAt === 'string' && b.startedAt.length <= 40 && !Number.isNaN(Date.parse(b.startedAt))) {
    startedAt = new Date(b.startedAt).toISOString();
  }

  const utm: Record<string, string> = {};
  const u = (b.utm ?? {}) as Record<string, unknown>;
  for (const k of UTM_KEYS) {
    const v = str(u[k], 120);
    if (v) utm[k] = v;
  }
  const referrer = str(b.referrer, 500);
  const landing = str(b.landingPath, 300);

  return {
    ok: true,
    value: {
      submissionId,
      answers,
      startedAt,
      contact: { name, email, businessName, phone },
      whatsapp: { consent, textVersion },
      utm,
      referrer,
      landingPath: landing && landing.startsWith('/') ? landing : null,
    },
  };
}

// ── Evidence ───────────────────────────────────────────────────────────────

/** A keyed hash, so the stored value can't be reversed into an IP by
 *  hashing the IPv4 space. Keyed with the broker secret, which ops shares. */
export async function hashIp(ip: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`ip:${ip}`)));
  return Array.from(sig, (x) => x.toString(16).padStart(2, '0')).join('');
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

export type IntakeLog = (msg: Record<string, unknown>) => void;

export interface IntakeDeps {
  fetch: typeof fetch;
  limiter: RateLimiter;
  log: IntakeLog;
}

/** A visitor submits once; a few retries are fine, a loop is not. */
export const intakeLimiter = () => new RateLimiter(5, 10 * 60_000);

export async function handleIntake(request: Request, cfg: IntakeConfig | null, clientKey: string, deps: IntakeDeps): Promise<Response> {
  if (new URL(request.url).pathname !== '/api/intake') return reply({ error: 'Not found' }, 404);
  if (request.method !== 'POST') return reply({ error: 'Method not allowed' }, 405);

  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return reply({ error: 'Forbidden' }, 403);
  if (!(request.headers.get('content-type') ?? '').startsWith('application/json')) return reply({ error: 'Send JSON.' }, 415);

  if (!cfg) return reply({ state: 'unavailable' }, 503);
  if (!deps.limiter.allow(clientKey)) return reply({ state: 'unavailable', error: 'Too many requests' }, 429);

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return reply({ error: 'Bad request' }, 400);
  }
  const parsed = parseSubmission(raw);
  // A bot that filled the honeypot gets the same answer as a person.
  if (parsed.ok === 'spam') {
    deps.log({ msg: 'intake honeypot filled' });
    return reply({ ok: true });
  }
  if (!parsed.ok) return reply({ error: 'Check the highlighted field.', field: parsed.field }, 400);

  const userAgent = (request.headers.get('user-agent') ?? '').slice(0, 300) || null;
  const body = {
    ...parsed.value,
    evidence: { ipHash: await hashIp(clientKey, cfg.brokerSecret), userAgent, page: '/#/quiz' },
  };

  let upstream: Response;
  try {
    upstream = await deps.fetch(`${cfg.opsUrl}/api/intake/quiz`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${cfg.brokerSecret}`,
        'x-embed-origin': cfg.publicOrigin,
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch (err) {
    deps.log({ msg: 'intake upstream unreachable', error: err instanceof Error ? err.name : 'error' });
    return reply({ state: 'unavailable' }, 503);
  }
  if (upstream.status === 400) return reply({ error: 'Check your answers and details.' }, 400);
  if (!upstream.ok) {
    // 404 means ops refused the broker (intake off, wrong secret or origin).
    deps.log({ msg: 'intake upstream refused', status: upstream.status });
    return reply({ state: 'unavailable' }, 503);
  }
  return reply({ ok: true });
}
