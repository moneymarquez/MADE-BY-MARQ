// The front-door quiz (issue #19, DEV-051): Candidate A from
// docs/crm/plan/03-functional-spec.md §9.2, owner-approved under D-16.
//
// One definition shared by the website page (src/pages/Quiz.tsx), the site
// broker (worker/lib/intake.ts) and the ops intake route, so the segment and
// the result the visitor sees are the ones ops records. Ops recomputes them
// from the raw answers; it never trusts a segment sent by the browser.
//
// Result copy rule (D-16): name the bottleneck and the reason from the
// visitor's own answers. No percentages, no "businesses like yours", no
// guarantees. Every sentence below quotes an answer back.

export const QUIZ_VERSION = 'quiz-a-v1';

export interface QuizOption {
  id: string;
  label: string;
}

export interface QuizQuestion {
  id: 'challenge' | 'source' | 'response' | 'urgency';
  prompt: string;
  options: readonly QuizOption[];
}

export const QUIZ: readonly QuizQuestion[] = [
  {
    id: 'challenge',
    prompt: "What's holding the business back most right now?",
    options: [
      { id: 'customers', label: 'Not enough new customers' },
      { id: 'not_buying', label: "People inquire but don't buy" },
      { id: 'doing_everything', label: "I'm doing everything myself" },
      { id: 'undersells', label: 'Our online presence undersells us' },
    ],
  },
  {
    id: 'source',
    prompt: 'Where do most new customers find you?',
    options: [
      { id: 'word_of_mouth', label: 'Word of mouth' },
      { id: 'google', label: 'Google search / Maps' },
      { id: 'social', label: 'Social media' },
      { id: 'paid_ads', label: 'Paid ads' },
      { id: 'not_sure', label: 'Not sure' },
    ],
  },
  {
    id: 'response',
    prompt: 'When someone reaches out, how fast do they usually hear back?',
    options: [
      { id: 'hour', label: 'Within an hour' },
      { id: 'same_day', label: 'Same day' },
      { id: 'day_plus', label: 'A day or more' },
      { id: 'untracked', label: 'It depends / not tracked' },
    ],
  },
  {
    id: 'urgency',
    prompt: 'How soon do you want this fixed?',
    options: [
      { id: 'this_month', label: 'This month' },
      { id: 'one_to_three', label: 'In 1–3 months' },
      { id: 'exploring', label: 'Just exploring' },
    ],
  },
];

export type QuizAnswers = Record<QuizQuestion['id'], string>;

export type Segment = 'lead_gap' | 'conversion_gap' | 'capacity_gap' | 'presence_gap';
export type NextStep = 'book' | 'book_or_whatsapp' | 'email';

export interface QuizResult {
  segment: Segment;
  /** Short label stored on the intake session and shown in ops. */
  bottleneck: string;
  headline: string;
  /** Each sentence restates one of the visitor's answers. */
  reasons: string[];
  nextStep: NextStep;
}

/** Null unless every question has one of its own options. */
export function parseAnswers(raw: unknown): QuizAnswers | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (Object.keys(r).length !== QUIZ.length) return null;
  const out: Partial<QuizAnswers> = {};
  for (const q of QUIZ) {
    const v = r[q.id];
    if (typeof v !== 'string' || !q.options.some((o) => o.id === v)) return null;
    out[q.id] = v;
  }
  return out as QuizAnswers;
}

const SEGMENT_BY_CHALLENGE: Record<string, Segment> = {
  customers: 'lead_gap',
  not_buying: 'conversion_gap',
  doing_everything: 'capacity_gap',
  undersells: 'presence_gap',
};

const COPY: Record<Segment, { bottleneck: string; headline: string; reason: string }> = {
  lead_gap: {
    bottleneck: 'Not enough new customers',
    headline: 'Your bottleneck: not enough new customers are finding you',
    reason: 'You said finding new customers is what holds the business back most.',
  },
  conversion_gap: {
    bottleneck: 'Inquiries not turning into customers',
    headline: 'Your bottleneck: interested people are not becoming customers',
    reason: "You said people inquire but don't buy.",
  },
  capacity_gap: {
    bottleneck: 'Everything runs through the owner',
    headline: 'Your bottleneck: everything runs through you',
    reason: "You said you're doing everything yourself.",
  },
  presence_gap: {
    bottleneck: 'Online presence undersells the business',
    headline: 'Your bottleneck: your online presence undersells the business',
    reason: 'You said your online presence undersells you.',
  },
};

const NOT_SURE = "You said you're not sure where new customers find you, so it's hard to know what to do more of.";
const SLOW = 'You said replies usually take a day or more. Slow replies lose interested buyers.';
const UNTRACKED = "You said reply times depend or aren't tracked, so slow replies can go unnoticed.";

/** The segment comes from question 1; questions 2 and 3 add reasons. */
export function scoreQuiz(a: QuizAnswers): QuizResult {
  const segment = SEGMENT_BY_CHALLENGE[a.challenge];
  const c = COPY[segment];
  const reasons = [c.reason];
  if (a.source === 'not_sure') reasons.push(NOT_SURE);
  if (a.response === 'day_plus') reasons.push(SLOW);
  else if (a.response === 'untracked') reasons.push(UNTRACKED);
  const nextStep: NextStep = a.urgency === 'this_month' ? 'book' : a.urgency === 'one_to_three' ? 'book_or_whatsapp' : 'email';
  return { segment, bottleneck: c.bottleneck, headline: c.headline, reasons, nextStep };
}

// ── WhatsApp consent ───────────────────────────────────────────────────────
//
// Shown next to a separate, unticked checkbox. The exact text is versioned:
// ops stores the version with the consent, and a wording change needs a new
// version so old consents keep the words the person agreed to. Counsel
// review (OT-LEGAL-01) gates turning WhatsApp sending on, not this text.

export const WHATSAPP_CONSENT_VERSION = 'wa-consent-v1';
export const WHATSAPP_CONSENT_TEXT =
  'Made by Marq may message me on WhatsApp at the number above about my result and booking a call. ' +
  'I can reply STOP at any time to stop these messages.';

export const CONSENT_TEXTS: Readonly<Record<string, string>> = {
  [WHATSAPP_CONSENT_VERSION]: WHATSAPP_CONSENT_TEXT,
};

// ── Contact details ────────────────────────────────────────────────────────

/** Normalizes a phone number to E.164. Numbers without a leading + are read
 *  as US/Canada (+1) when they have 10 digits, or 11 starting with 1.
 *  Anything else is refused rather than guessed. */
export function toE164(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^[+\d\s().-]+$/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, '');
  if (trimmed.startsWith('+')) {
    if (!/^[1-9]\d{7,14}$/.test(digits)) return null;
    return `+${digits}`;
  }
  if (/^[2-9]\d{2}[2-9]\d{6}$/.test(digits)) return `+1${digits}`;
  if (/^1[2-9]\d{2}[2-9]\d{6}$/.test(digits)) return `+${digits}`;
  return null;
}

export const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;
