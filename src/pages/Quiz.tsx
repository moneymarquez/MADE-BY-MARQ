import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  EMAIL_RE,
  QUIZ,
  WHATSAPP_CONSENT_TEXT,
  WHATSAPP_CONSENT_VERSION,
  scoreQuiz,
  toE164,
  type QuizAnswers,
} from '../../worker/lib/quiz';
import { CONTACT_EMAIL } from '../config';

// The front-door quiz (issue #19, DEV-051; D-16 Candidate A). Four taps,
// then a result built only from the visitor's own answers. Contact details
// are optional to see the result; they're asked for to send it and set up
// a next step. WhatsApp consent is its own unticked box (D-10).

type Stage = 'questions' | 'result' | 'sent';

const choiceStyle = (selected: boolean) =>
  ({
    textAlign: 'left',
    minHeight: 64,
    padding: '16px 20px',
    fontSize: 18,
    fontFamily: 'var(--font-body)',
    cursor: 'pointer',
    borderRadius: 12,
    background: selected ? 'var(--accent-wash)' : 'var(--color-surface)',
    color: selected ? 'var(--color-accent)' : 'var(--color-text)',
    border: `1px solid ${selected ? 'var(--color-accent)' : 'var(--color-divider)'}`,
  }) as const;

/** Shown on the result screen, before any details are sent. */
const OFFER_COPY = {
  book: 'You want this fixed this month. The next step is a free 20-minute walkthrough of this result.',
  book_or_whatsapp: 'You’re planning for the next one to three months. A free 20-minute walkthrough of this result is a good place to start.',
  email: 'You’re just exploring, so there’s no call to book. Leave your details and we’ll send this result to you by email.',
} as const;

/** Shown once the details are in ops. A person follows up; nothing here is
 *  sent automatically. */
const FOLLOW_UP_COPY = {
  book: 'We’ll reply by email to set a time for your 20-minute walkthrough.',
  book_or_whatsapp: 'We’ll follow up by email, or on WhatsApp if you ticked the box, to set up your 20-minute walkthrough.',
  email: 'We’ll follow up by email with your result. No call unless you ask for one.',
} as const;

function utmFromLocation(): Record<string, string> {
  const out: Record<string, string> = {};
  const params = new URLSearchParams(window.location.search);
  for (const k of ['source', 'medium', 'campaign', 'term', 'content']) {
    const v = params.get(`utm_${k}`);
    if (v) out[k] = v.slice(0, 120);
  }
  return out;
}

export default function Quiz() {
  const [stage, setStage] = useState<Stage>('questions');
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<Partial<QuizAnswers>>({});
  const [startedAt] = useState(() => new Date().toISOString());
  // One id per run: a double submit lands on the same lead in ops; changing
  // the answers starts a new run.
  const [submissionId, setSubmissionId] = useState(() => crypto.randomUUID());
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    heading.current?.focus();
  }, [stage, step]);

  const complete = QUIZ.every((q) => answers[q.id]);
  const result = useMemo(() => (complete ? scoreQuiz(answers as QuizAnswers) : null), [complete, answers]);

  if (stage === 'questions') {
    const q = QUIZ[step];
    return (
      <main className="page">
        <div className="wrap" style={{ maxWidth: 720 }}>
          <div className="eyebrow">Find your bottleneck</div>
          <p style={{ fontSize: 13, color: 'var(--t5)', margin: '0 0 8px' }}>
            Question {step + 1} of {QUIZ.length}
          </p>
          <div
            style={{ height: 4, background: 'var(--color-divider)', borderRadius: 99, overflow: 'hidden', marginBottom: 28 }}
            role="progressbar"
            aria-valuenow={step + 1}
            aria-valuemin={1}
            aria-valuemax={QUIZ.length}
            aria-label="Quiz progress"
          >
            <div style={{ height: '100%', background: 'var(--color-accent)', width: `${((step + 1) / QUIZ.length) * 100}%` }} />
          </div>
          <h1 ref={heading} tabIndex={-1} style={{ outline: 'none', fontSize: 'clamp(26px,3.2vw,38px)' }}>
            {q.prompt}
          </h1>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 24 }}>
            {q.options.map((o) => {
              const selected = answers[q.id] === o.id;
              return (
                <button
                  key={o.id}
                  type="button"
                  aria-pressed={selected}
                  style={choiceStyle(selected)}
                  onClick={() => {
                    setAnswers({ ...answers, [q.id]: o.id });
                    if (step < QUIZ.length - 1) setStep(step + 1);
                    else setStage('result');
                  }}
                >
                  {o.label}
                </button>
              );
            })}
          </div>
          {step > 0 && (
            <button type="button" className="btn btn-ghost" style={{ marginTop: 24, padding: '10px 18px' }} onClick={() => setStep(step - 1)}>
              Back
            </button>
          )}
        </div>
      </main>
    );
  }

  if (!result) return null;

  if (stage === 'sent') {
    return (
      <main className="page">
        <div className="wrap" style={{ maxWidth: 720 }}>
          <div className="eyebrow">Sent</div>
          <h1 ref={heading} tabIndex={-1} style={{ outline: 'none' }}>
            Thanks, we’ve got your answers.
          </h1>
          <p className="lede">{FOLLOW_UP_COPY[result.nextStep]}</p>
          <p style={{ marginTop: 24 }}>
            Want the full picture first? <a href="#/audit">Take the full audit</a> (about 10 minutes).
          </p>
        </div>
      </main>
    );
  }

  return (
    <main className="page">
      <div className="wrap" style={{ maxWidth: 720 }}>
        <div className="eyebrow">Your result</div>
        <h1 ref={heading} tabIndex={-1} style={{ outline: 'none', fontSize: 'clamp(28px,3.4vw,42px)' }}>
          {result.headline}
        </h1>
        <ul className="ticks" style={{ marginTop: 20 }}>
          {result.reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
        <p className="lede" style={{ marginTop: 20 }}>
          {OFFER_COPY[result.nextStep]}
        </p>
        <p>
          Want the full picture? <a href="#/audit">Take the full audit</a> (about 10 minutes).
        </p>
        <ContactForm
          answers={answers as QuizAnswers}
          startedAt={startedAt}
          submissionId={submissionId}
          onSent={() => setStage('sent')}
        />
        <button
          type="button"
          className="btn btn-ghost"
          style={{ marginTop: 24, padding: '10px 18px' }}
          onClick={() => {
            setStage('questions');
            setStep(0);
            setSubmissionId(crypto.randomUUID());
          }}
        >
          Change my answers
        </button>
      </div>
    </main>
  );
}

type Field = 'name' | 'email' | 'businessName' | 'phone' | 'whatsapp';

const FIELD_ERRORS: Record<Field, string> = {
  name: 'Add your name.',
  email: 'Check the email address.',
  businessName: 'Add the business name.',
  phone: 'Check the phone number, including the country code if you’re outside the US or Canada.',
  whatsapp: 'To hear from us on WhatsApp, add a phone number.',
};

function ContactForm(props: { answers: QuizAnswers; startedAt: string; submissionId: string; onSent: () => void }) {
  const [f, setF] = useState({ name: '', email: '', businessName: '', phone: '', website: '' });
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<{ field?: Field; message: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const check = (): Field | null => {
    if (!f.name.trim()) return 'name';
    if (!EMAIL_RE.test(f.email.trim().toLowerCase())) return 'email';
    if (!f.businessName.trim()) return 'businessName';
    if (f.phone.trim() && !toE164(f.phone)) return 'phone';
    if (consent && !f.phone.trim()) return 'whatsapp';
    return null;
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const bad = check();
    if (bad) {
      setError({ field: bad, message: FIELD_ERRORS[bad] });
      document.getElementById(`quiz-${bad}`)?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/intake', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        body: JSON.stringify({
          submissionId: props.submissionId,
          answers: props.answers,
          startedAt: props.startedAt,
          contact: { name: f.name, email: f.email, businessName: f.businessName, phone: f.phone || null },
          whatsapp: { consent, textVersion: consent ? WHATSAPP_CONSENT_VERSION : null },
          utm: utmFromLocation(),
          referrer: document.referrer ? document.referrer.slice(0, 500) : null,
          landingPath: '/#/quiz',
          website: f.website,
        }),
      });
      if (res.ok) {
        props.onSent();
        return;
      }
      const body = (await res.json().catch(() => null)) as { field?: string } | null;
      const field = body?.field as Field | undefined;
      if (res.status === 400 && field && field in FIELD_ERRORS) setError({ field, message: FIELD_ERRORS[field] });
      else
        setError({
          message: `We couldn’t send this just now. Nothing was saved. Try again in a minute, or email ${CONTACT_EMAIL}.`,
        });
    } catch {
      setError({ message: `We couldn’t send this just now. Nothing was saved. Try again in a minute, or email ${CONTACT_EMAIL}.` });
    } finally {
      setBusy(false);
    }
  };

  const input = (key: 'name' | 'email' | 'businessName' | 'phone', label: string, type: string, auto: string, hint?: string) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <label htmlFor={`quiz-${key}`} style={{ fontWeight: 600 }}>
        {label}
      </label>
      {hint && (
        <span id={`quiz-${key}-hint`} style={{ fontSize: 14, color: 'var(--t5)' }}>
          {hint}
        </span>
      )}
      <input
        id={`quiz-${key}`}
        className="input"
        style={{ minHeight: 52, fontSize: 18, padding: '10px 14px' }}
        type={type}
        autoComplete={auto}
        value={f[key]}
        aria-invalid={error?.field === key || undefined}
        aria-describedby={[hint ? `quiz-${key}-hint` : '', error?.field === key ? 'quiz-error' : ''].filter(Boolean).join(' ') || undefined}
        onChange={(e) => setF({ ...f, [key]: e.target.value })}
      />
    </div>
  );

  return (
    <form onSubmit={submit} noValidate style={{ marginTop: 32, display: 'flex', flexDirection: 'column', gap: 18 }} aria-labelledby="quiz-form-title">
      <h2 id="quiz-form-title" style={{ fontSize: 'clamp(22px,2.4vw,28px)', margin: 0 }}>
        Send us your result
      </h2>
      {input('name', 'Your name', 'text', 'name')}
      {input('email', 'Email', 'email', 'email')}
      {input('businessName', 'Business name', 'text', 'organization')}
      {input('phone', 'Phone (optional)', 'tel', 'tel', 'Only needed if you’d like to hear from us on WhatsApp.')}
      {/* Honeypot: hidden from people and screen readers; bots fill it. */}
      <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }}>
        <label htmlFor="quiz-website">Website</label>
        <input id="quiz-website" tabIndex={-1} autoComplete="off" value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} />
      </div>
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
        <input
          id="quiz-whatsapp"
          type="checkbox"
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
          aria-invalid={error?.field === 'whatsapp' || undefined}
          aria-describedby={error?.field === 'whatsapp' ? 'quiz-error' : undefined}
          style={{ marginTop: 5, width: 20, height: 20, flex: 'none' }}
        />
        <label htmlFor="quiz-whatsapp" style={{ fontSize: 15 }}>
          {WHATSAPP_CONSENT_TEXT}
        </label>
      </div>
      {error && (
        <p id="quiz-error" role="alert" className="pay__notice" style={{ margin: 0 }}>
          {error.message}
        </p>
      )}
      <div>
        <button type="submit" className="btn btn-primary" disabled={busy} style={{ padding: '14px 26px', fontSize: 17 }}>
          {busy ? 'Sending…' : 'Send my result'}
        </button>
      </div>
      <p className="note" style={{ margin: 0 }}>
        We use these details only to follow up on this result. Ticking the WhatsApp box is optional.
      </p>
    </form>
  );
}
