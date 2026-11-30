import { resolve } from 'node:path';
import type { Env } from '../worker/lib/supabase';
import { DEFAULT_BOOKING_TIMEZONE } from '../worker/lib/scheduling';

// Runtime configuration for the Node.js server.
//
// Every credential comes from the process environment, which Dokploy sets
// from the application's Environment tab. Nothing here has a baked-in
// secret, the Docker image contains none, and no value is ever sent to the
// browser — the frontend bundle only ever calls same-origin /api/* paths.
//
// Missing REQUIRED values fail the process at startup, on purpose: a
// container that boots without its database credentials would pass a naive
// health check and then fail every audit submission. Failing fast makes
// Dokploy mark the deployment as failed instead.

export interface ServerConfig {
  port: number;
  host: string;
  /** Directory holding the compiled Vite frontend (index.html, assets/). */
  staticDir: string;
  /** Upper bound on an /api request body. The largest legitimate payload
   *  (23 answers capped at 2,000 chars each) is well under this. */
  maxBodyBytes: number;
  /** The same shape the Worker received as its `env` binding. */
  env: Env;
}

export class ConfigError extends Error {}

type RawEnv = Record<string, string | undefined>;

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
  if (!supabaseUrlRaw) problems.push('SUPABASE_URL is required');
  if (!serviceKey) problems.push('SUPABASE_SERVICE_ROLE_KEY is required');

  let supabaseUrl = '';
  if (supabaseUrlRaw) {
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

  if (problems.length) {
    throw new ConfigError(`Invalid configuration:\n  - ${problems.join('\n  - ')}`);
  }

  return {
    port,
    host: opt(raw, 'HOST') ?? '0.0.0.0',
    staticDir: resolve(opt(raw, 'STATIC_DIR') ?? 'dist'),
    maxBodyBytes,
    env: {
      SUPABASE_URL: supabaseUrl,
      SUPABASE_SERVICE_ROLE_KEY: serviceKey as string,
      ANTHROPIC_API_KEY: opt(raw, 'ANTHROPIC_API_KEY'),
      RESEND_API_KEY: opt(raw, 'RESEND_API_KEY'),
      RESEND_FROM_EMAIL: opt(raw, 'RESEND_FROM_EMAIL'),
      NOTIFY_EMAIL: opt(raw, 'NOTIFY_EMAIL'),
      BOOKING_TIMEZONE: bookingTz,
    },
  };
}
