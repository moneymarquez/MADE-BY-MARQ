// Thin PostgREST helpers.
//
// The Worker talks to Supabase over its REST API with raw fetch rather than
// @supabase/supabase-js: the client pulls in a Realtime/WebSocket layer as a
// side effect of createClient() that this Worker never uses, and raw fetch
// keeps the bundle small and the behaviour obvious.
//
// Every call uses the SERVICE-ROLE key, which bypasses RLS. That is the
// design: there are no Supabase Auth users in this project, every visitor is
// anonymous, and the tables enable RLS with no policies so nothing else can
// reach them. The consequence is that this file is the only thing standing
// between the public internet and the leads table — which is why each
// handler selects explicit columns rather than `*`.

export interface Env {
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  ANTHROPIC_API_KEY?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  /** Where lead notifications go. Falls back to RESEND_FROM_EMAIL. */
  NOTIFY_EMAIL?: string;
  BOOKING_TIMEZONE?: string;
}

export function headers(env: Env): Record<string, string> {
  return {
    apikey: env.SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    'content-type': 'application/json',
  };
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

export async function pgGet<T>(env: Env, path: string): Promise<T[] | null> {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, { headers: headers(env) });
  if (!res.ok) return null;
  return (await res.json()) as T[];
}

export async function pgInsert<T>(env: Env, table: string, row: unknown): Promise<{ rows: T[] | null; status: number }> {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${table}`, {
    method: 'POST',
    headers: { ...headers(env), Prefer: 'return=representation' },
    body: JSON.stringify(row),
  });
  if (!res.ok) return { rows: null, status: res.status };
  return { rows: (await res.json()) as T[], status: res.status };
}

export async function pgPatch(env: Env, path: string, patch: unknown): Promise<boolean> {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    method: 'PATCH',
    headers: headers(env),
    body: JSON.stringify(patch),
  });
  return res.ok;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Trims and caps free text from an anonymous caller. Every answer ends up
 *  inside a Claude prompt, so an unbounded string is both a cost problem and
 *  an injection surface. */
export function clean(value: unknown, max = 2000): string {
  if (value == null) return '';
  return String(value).slice(0, max).trim();
}

/** Best-effort email. Never blocks or fails a request — a lead that saved
 *  but didn't notify is recoverable; a lead lost to a mail outage is not. */
export async function sendEmail(
  env: Env,
  to: string,
  subject: string,
  html: string,
): Promise<void> {
  if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL || !to) return;
  await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: env.RESEND_FROM_EMAIL, reply_to: env.RESEND_FROM_EMAIL, to: [to], subject, html }),
  }).catch(() => undefined);
}
