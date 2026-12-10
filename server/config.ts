import { resolve } from 'node:path';
import type { Env } from '../worker/lib/supabase';
import { DEFAULT_BOOKING_TIMEZONE } from '../worker/lib/scheduling';
import { parsePayConfig, type PayConfig } from '../worker/lib/pay';
import { parseIntakeConfig, type IntakeConfig } from '../worker/lib/intake';

// Runtime configuration for the Node.js server.
//
// Every credential comes from the process environment, which Dokploy sets
// from the application's Environment tab. Nothing here has a baked-in
// secret, the Docker image contains none, and no value is ever sent to the
// browser — the frontend bundle only ever calls same-origin /api/* paths.
//
// ── Backend mode ─────────────────────────────────────────────────────────
// BACKEND_MODE decides whether the API talks to any outside service:
//
//   auto (default)  `live` when SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY
//                   are both set, `disabled` when neither is. Setting only
//                   one of them is a configuration error, not a quiet
//                   downgrade.
//   live            Supabase is required; the process exits at startup if
//                   either value is missing. Use this on production so a
//                   lost variable fails the deploy instead of silently
//                   turning the audit off.
//   disabled        No database, no AI diagnosis, no email. Every
//                   credential is ignored even if present, and the server
//                   blocks all outbound HTTP (see outbound.ts) — so a
//                   staging container cannot reach any production service,
//                   whatever its environment holds. The site itself, and
//                   the audit question set, still work.

export type BackendMode = 'live' | 'disabled';

export interface ServerConfig {
  port: number;
  host: string;
  /** Directory holding the compiled Vite frontend (index.html, assets/). */
  staticDir: string;
  /** Upper bound on an /api request body. The largest legitimate payload
   *  (23 answers capped at 2,000 chars each) is well under this. */
  maxBodyBytes: number;
  backendMode: BackendMode;
  /** Names (never values) of credentials present but ignored because the
   *  backend is disabled — logged at startup so it isn't a surprise. */
  ignoredCredentials: string[];
  /** The same shape the Worker received as its `env` binding. Empty
   *  credentials when the backend is disabled. */
  env: Env;
  /** Private payment page broker (worker/lib/pay.ts). Null when not
   *  configured, which makes /api/pay/* answer 503 and the page show a
   *  contact fallback. Independent of BACKEND_MODE. */
  pay: PayConfig | null;
  /** Quiz intake broker (worker/lib/intake.ts, D-17). Null when not
   *  configured, which makes /api/intake answer 503. */
  intake: IntakeConfig | null;
}

export class ConfigError extends Error {}

type RawEnv = Record<string, string | undefined>;

const CREDENTIAL_NAMES = [
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'ANTHROPIC_API_KEY',
  'RESEND_API_KEY',
  'RESEND_FROM_EMAIL',
  'NOTIFY_EMAIL',
] as const;

/** Treats unset and blank the same, so an empty field in Dokploy's
 *  Environment tab means "not configured" rather than "configured as ''". */
function opt(raw: RawEnv, name: string): string | undefined {
  const v = raw[name]?.trim();
  return v ? v : undefined;
}

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function loadConfig(raw: RawEnv = process.env): ServerConfig {
  const problems: string[] = [];

  const supabaseUrlRaw = opt(raw, 'SUPABASE_URL');
  const serviceKey = opt(raw, 'SUPABASE_SERVICE_ROLE_KEY');

  const modeRaw = (opt(raw, 'BACKEND_MODE') ?? 'auto').toLowerCase();
  let backendMode: BackendMode = 'live';
  if (modeRaw === 'disabled') {
    backendMode = 'disabled';
  } else if (modeRaw === 'live') {
    if (!supabaseUrlRaw) problems.push('SUPABASE_URL is required when BACKEND_MODE=live');
    if (!serviceKey) problems.push('SUPABASE_SERVICE_ROLE_KEY is required when BACKEND_MODE=live');
  } else if (modeRaw === 'auto') {
    if (!supabaseUrlRaw && !serviceKey) backendMode = 'disabled';
    else if (!supabaseUrlRaw || !serviceKey) {
      problems.push(
        `${supabaseUrlRaw ? 'SUPABASE_SERVICE_ROLE_KEY' : 'SUPABASE_URL'} is missing — set both Supabase ` +
          'variables to enable the backend, or neither (or BACKEND_MODE=disabled) to run without it',
      );
    }
  } else {
    problems.push(`BACKEND_MODE must be auto, live or disabled (got "${modeRaw}")`);
  }

  let supabaseUrl = '';
  if (backendMode === 'live' && supabaseUrlRaw) {
    try {
      const u = new URL(supabaseUrlRaw);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error();
      // Handlers build `${SUPABASE_URL}/rest/v1/...`; a trailing slash
      // would produce `//rest`, so normalise it away here.
      supabaseUrl = supabaseUrlRaw.replace(/\/+$/, '');
    } catch {
      problems.push('SUPABASE_URL must be a full URL, e.g. https://xxxx.supabase.co');
    }
  }

  const bookingTz = opt(raw, 'BOOKING_TIMEZONE') ?? DEFAULT_BOOKING_TIMEZONE;
  if (!isValidTimeZone(bookingTz)) {
    problems.push(`BOOKING_TIMEZONE "${bookingTz}" is not a valid IANA zone name (e.g. America/Denver)`);
  }

  const port = Number(opt(raw, 'PORT') ?? 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) problems.push('PORT must be an integer 0-65535');

  const maxBodyBytes = Number(opt(raw, 'MAX_BODY_BYTES') ?? 256 * 1024);
  if (!Number.isInteger(maxBodyBytes) || maxBodyBytes <= 0) problems.push('MAX_BODY_BYTES must be a positive integer');

  const pay = parsePayConfig(raw, problems);
  const intake = parseIntakeConfig(raw, problems);

  if (problems.length) {
    throw new ConfigError(`Invalid configuration:\n  - ${problems.join('\n  - ')}`);
  }

  const live = backendMode === 'live';
  return {
    port,
    host: opt(raw, 'HOST') ?? '0.0.0.0',
    staticDir: resolve(opt(raw, 'STATIC_DIR') ?? 'dist'),
    maxBodyBytes,
    backendMode,
    ignoredCredentials: live ? [] : CREDENTIAL_NAMES.filter((n) => opt(raw, n) !== undefined),
    env: {
      SUPABASE_URL: live ? supabaseUrl : '',
      SUPABASE_SERVICE_ROLE_KEY: live ? (serviceKey as string) : '',
      ANTHROPIC_API_KEY: live ? opt(raw, 'ANTHROPIC_API_KEY') : undefined,
      RESEND_API_KEY: live ? opt(raw, 'RESEND_API_KEY') : undefined,
      RESEND_FROM_EMAIL: live ? opt(raw, 'RESEND_FROM_EMAIL') : undefined,
      NOTIFY_EMAIL: live ? opt(raw, 'NOTIFY_EMAIL') : undefined,
      BOOKING_TIMEZONE: bookingTz,
    },
    pay,
    intake,
  };
}
