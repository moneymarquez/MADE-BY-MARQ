import { launchLabel, parseLaunch, parseNewsletter, LAUNCH_OPEN_IDS, LAUNCH_CHOICE_IDS } from '../lib/launch';
import { OPEN, CHOICES } from '../../src/launchQuestions';
import { headers, json, sendEmail, type Env } from '../lib/supabase';

// The site's two public sign-up forms (#78), on the same path as audits:
// save the row in Supabase first, then tell Cristopher by email through
// Resend. Saving comes first because a lead that saved but didn't notify is
// recoverable; a lead lost to a mail outage is not.
//
// Nothing is sent to the visitor: no confirmation email, no newsletter
// issue. Those stay manual. Nothing personal is logged.

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

/** Inserts one row, or nothing when the unique key already exists. Returns
 *  the inserted rows (empty for a repeat), or null when Supabase refused. */
async function insertOnce(env: Env, table: string, conflict: string, row: unknown): Promise<unknown[] | null> {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${table}?on_conflict=${conflict}`, {
    method: 'POST',
    headers: { ...headers(env), Prefer: 'resolution=ignore-duplicates,return=representation' },
    body: JSON.stringify(row),
  }).catch(() => null);
  if (!res?.ok) return null;
  return (await res.json().catch(() => [])) as unknown[];
}

const notifyTo = (env: Env) => env.NOTIFY_EMAIL || env.RESEND_FROM_EMAIL || '';

// ── POST /api/launch ──────────────────────────────────────────────────────
export async function launchSubmit(request: Request, env: Env): Promise<Response> {
  const parsed = parseLaunch(await readJson(request));
  // A bot that filled the honeypot gets the same answer as a person.
  if (parsed.ok === 'spam') return json({ ok: true });
  if (!parsed.ok) return json({ error: 'Some answers are missing or not valid.', field: parsed.field }, 400);
  const s = parsed.value;

  const inserted = await insertOnce(env, 'launch_submissions', 'submission_id', {
    submission_id: s.submissionId,
    answers: s.answers,
    contact_name: s.name,
    contact_email: s.email,
    contact_phone: s.phone,
  });
  if (!inserted) return json({ error: 'Your answers couldn’t be sent right now. They’re saved on this device; try again or send them by email.' }, 500);

  // A retry of the same submission is already saved and already notified.
  if (inserted.length) {
    const rows = [
      ...OPEN.filter((o) => LAUNCH_OPEN_IDS.includes(o.id)).map((o) => [o.q, s.answers[o.id]] as const),
      ...CHOICES.filter((c) => LAUNCH_CHOICE_IDS.includes(c.id)).map((c) => [c.q, launchLabel(c.id, s.answers[c.id])] as const),
    ].map(([q, a]) => `<p style="margin:0 0 10px"><strong>${esc(q)}</strong><br/>${esc(a)}</p>`);
    await sendEmail(
      env,
      notifyTo(env),
      `New launch idea: ${s.name.slice(0, 80)}`,
      `<p><strong>${esc(s.name)}</strong> · ${esc(s.email)} · ${esc(s.phone)}</p><hr/>${rows.join('')}`,
    );
  }
  return json({ ok: true });
}

// ── POST /api/newsletter ──────────────────────────────────────────────────
export async function newsletterSignup(request: Request, env: Env): Promise<Response> {
  const parsed = parseNewsletter(await readJson(request));
  if (parsed.ok === 'spam') return json({ ok: true });
  if (!parsed.ok) return json({ error: 'That email doesn’t look right. Check it and try again.', field: parsed.field }, 400);

  const inserted = await insertOnce(env, 'newsletter_signups', 'email', { email: parsed.value.email, source: 'learn' });
  if (!inserted) return json({ error: 'Signup isn’t working right now. Try again in a little while.' }, 500);
  // Signing up twice is not an error, and doesn't notify twice.
  if (inserted.length) await sendEmail(env, notifyTo(env), 'New newsletter signup', `<p>${esc(parsed.value.email)} joined The Dispatch list from the Learn page.</p>`);
  return json({ ok: true });
}
