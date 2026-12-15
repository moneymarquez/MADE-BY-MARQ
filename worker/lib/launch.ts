// Checks the two public sign-up forms added with the site redesign (#78):
//
//   POST /api/launch      the #/launch idea questionnaire
//   POST /api/newsletter  the Learn page's newsletter box
//
// Pure functions only, so both runtimes (server/app.ts and the Worker) and
// the tests share them. Strict: unknown shapes are refused, never coerced.
// `website` is a honeypot the pages hide from people; a filled one is
// dropped silently.

import { CHOICES, OPEN } from '../../src/launchQuestions';
import { EMAIL_RE, toE164 } from './quiz';

export const LAUNCH_OPEN_IDS = OPEN.map((o) => o.id);
export const LAUNCH_CHOICE_IDS = CHOICES.map((c) => c.id);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const str = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t.length > 0 && t.length <= max ? t : null;
};

export interface LaunchSubmission {
  /** Random per visit (the page makes it), so a double submit or a retry
   *  lands on the same row instead of a second one. */
  submissionId: string;
  /** Open answers keyed by question id, then choice ids keyed by question id. */
  answers: Record<string, string>;
  name: string;
  email: string;
  phone: string;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; field: string } | { ok: 'spam' };

export function parseLaunch(raw: unknown): Parsed<LaunchSubmission> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, field: 'body' };
  const b = raw as Record<string, unknown>;
  if (typeof b.website === 'string' && b.website.trim()) return { ok: 'spam' };

  const submissionId = typeof b.submissionId === 'string' && UUID.test(b.submissionId) ? b.submissionId.toLowerCase() : null;
  if (!submissionId) return { ok: false, field: 'submissionId' };

  const a = b.answers;
  if (!a || typeof a !== 'object' || Array.isArray(a)) return { ok: false, field: 'answers' };
  const given = a as Record<string, unknown>;
  const known = new Set<string>([...LAUNCH_OPEN_IDS, ...LAUNCH_CHOICE_IDS]);
  for (const k of Object.keys(given)) if (!known.has(k)) return { ok: false, field: k };

  const answers: Record<string, string> = {};
  for (const id of LAUNCH_OPEN_IDS) {
    const v = str(given[id], 2000);
    if (!v) return { ok: false, field: id };
    answers[id] = v;
  }
  for (const c of CHOICES) {
    const v = given[c.id];
    if (typeof v !== 'string' || !c.options.some((o) => o.id === v)) return { ok: false, field: c.id };
    answers[c.id] = v;
  }

  const name = str(b.name, 120);
  if (!name) return { ok: false, field: 'name' };
  const email = str(b.email, 254)?.toLowerCase() ?? null;
  if (!email || !EMAIL_RE.test(email)) return { ok: false, field: 'email' };
  const phone = typeof b.phone === 'string' && b.phone.length <= 32 ? toE164(b.phone) : null;
  if (!phone) return { ok: false, field: 'phone' };

  return { ok: true, value: { submissionId, answers, name, email, phone } };
}

/** The label a visitor picked, for the notification email. */
export function launchLabel(questionId: string, optionId: string): string {
  return CHOICES.find((c) => c.id === questionId)?.options.find((o) => o.id === optionId)?.label ?? optionId;
}

export interface NewsletterSignup {
  email: string;
}

export function parseNewsletter(raw: unknown): Parsed<NewsletterSignup> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, field: 'body' };
  const b = raw as Record<string, unknown>;
  if (typeof b.website === 'string' && b.website.trim()) return { ok: 'spam' };
  const email = str(b.email, 254)?.toLowerCase() ?? null;
  if (!email || !EMAIL_RE.test(email)) return { ok: false, field: 'email' };
  return { ok: true, value: { email } };
}
