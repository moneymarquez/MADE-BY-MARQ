import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { autosave, fetchQuestions, resumeSession, submitAudit, ApiError } from '../api';
import type { AuditQuestion } from '../api';
import { navigate } from '../hooks';
import { emptyDraft, getDraft, getSessionToken, saveDraft, saveResult, setSessionToken } from '../auditStore';
import type { Draft } from '../auditStore';
import { CONTACT_EMAIL } from '../config';

// The conversational audit: one question per screen, mobile-first,
// autosaving as you type.

const field: CSSProperties = {
  borderRadius: 12,
  padding: '10px 16px',
  background: 'var(--color-surface)',
  borderColor: 'var(--color-divider)',
};

const label: CSSProperties = { fontSize: 14, color: 'var(--t4)', marginBottom: 8 };

/** How long typing has to pause before a save fires. Long enough that a
 *  normal sentence is one request, short enough that closing the tab
 *  mid-thought doesn't lose it. */
const AUTOSAVE_DEBOUNCE_MS = 800;

/** Whether a draft holds anything worth a round trip. Guards against
 *  creating a server-side session for a visitor who only opened the page. */
function hasContent(d: Draft): boolean {
  return (
    Object.values(d.answers).some((v) => v.trim()) ||
    Object.values(d.contact).some((v) => v.trim()) ||
    Object.keys(d.confidence).length > 0
  );
}

export default function Audit() {
  const [questions, setQuestions] = useState<AuditQuestion[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [draft, setDraft] = useState<Draft>(() => getDraft() ?? emptyDraft);
  const [savedNote, setSavedNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');

  // The newest draft, readable from the unmount flush below without making
  // that effect re-subscribe on every keystroke. Written in an effect, never
  // during render.
  const draftRef = useRef(draft);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { questions: qs } = await fetchQuestions();
        if (cancelled) return;
        setQuestions(qs);

        // A server-side draft beats the local one: it's the copy that
        // survives clearing this browser, and it's what the CRM would show.
        const token = getSessionToken();
        if (token) {
          try {
            const remote = await resumeSession(token);
            if (!cancelled && remote && !remote.submitted_audit_id) {
              setDraft({
                answers: remote.answers ?? {},
                confidence: remote.answer_confidence ?? {},
                contact: {
                  name: remote.contact?.name ?? '',
                  email: remote.contact?.email ?? '',
                  phone: remote.contact?.phone ?? '',
                },
                step: remote.step ?? 0,
              });
              setSavedNote('Picked up where you left off.');
            }
          } catch {
            // A stale or unknown token just means we start from the local
            // draft — never a reason to block the questionnaire.
          }
        }
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof ApiError ? err.message : 'Could not load the questions.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Persistence is driven off the draft itself rather than fired from each
  // handler: every change lands here exactly once, and the debounce cleans
  // itself up on the next change. The local copy is written immediately —
  // it costs nothing and it's what survives a crash before the debounce
  // elapses. The network save is what the debounce is for.
  useEffect(() => {
    draftRef.current = draft;
    saveDraft(draft);

    // Don't mint a server-side session for someone who merely opened the
    // page — that would put an empty row in the CRM's funnel view for
    // every bounce.
    if (!hasContent(draft)) return;

    const timer = window.setTimeout(async () => {
      try {
        const res = await autosave({
          sessionToken: getSessionToken(),
          answers: draft.answers,
          confidence: draft.confidence,
          contact: draft.contact,
          step: draft.step,
        });
        if (res.sessionToken) setSessionToken(res.sessionToken);
        setSavedNote(`Saved ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
      } catch {
        // The local draft already has it; say so rather than alarming
        // someone mid-questionnaire over a blip.
        setSavedNote('Saved on this device.');
      }
    }, AUTOSAVE_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [draft]);

  // Navigating away between a keystroke and the debounce would otherwise
  // drop that last edit, so unmount flushes whatever the ref is holding.
  useEffect(() => {
    return () => {
      const d = draftRef.current;
      if (!hasContent(d)) return;
      autosave({
        sessionToken: getSessionToken(),
        answers: d.answers,
        confidence: d.confidence,
        contact: d.contact,
        step: d.step,
      }).catch(() => undefined);
    };
  }, []);

  const setAnswer = (key: string, value: string) =>
    setDraft((prev) => ({ ...prev, answers: { ...prev.answers, [key]: value } }));

  const setConfidence = (key: string, value: string) =>
    setDraft((prev) => ({ ...prev, confidence: { ...prev.confidence, [key]: value } }));

  const setContact = (key: keyof Draft['contact'], value: string) =>
    setDraft((prev) => ({ ...prev, contact: { ...prev.contact, [key]: value } }));

  const move = (delta: number) => {
    setDraft((prev) => ({
      ...prev,
      step: Math.min(questions.length - 1, Math.max(0, prev.step + delta)),
    }));
    window.scrollTo(0, 0);
  };

  const submit = async () => {
    setSubmitting(true);
    setSubmitError('');
    try {
      const result = await submitAudit({
        sessionToken: getSessionToken(),
        answers: draft.answers,
        confidence: draft.confidence,
        contact: draft.contact,
      });
      saveResult(result);
      navigate('/results');
    } catch (err) {
      setSubmitError(err instanceof ApiError ? err.message : 'Something went wrong — try again in a moment.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <main style={{ maxWidth: 760, margin: '0 auto', padding: '80px 16px', color: 'var(--t5)' }}>Loading…</main>
    );
  }

  if (loadError || questions.length === 0) {
    return (
      <main style={{ maxWidth: 760, margin: '0 auto', padding: '80px 16px' }}>
        <h1 style={{ fontSize: 28, margin: '0 0 12px' }}>Couldn't load the questionnaire</h1>
        <p style={{ color: 'var(--t4)' }}>{loadError || 'Try refreshing the page.'}</p>
        <p style={{ color: 'var(--t4)' }}>
          You can still start a project by email: <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
        </p>
      </main>
    );
  }

  const step = Math.min(draft.step, questions.length - 1);
  const q = questions[step];
  const prevCategory = step > 0 ? questions[step - 1].category : null;
  const showNote = q.note && q.category !== prevCategory;
  const isLast = step === questions.length - 1;
  const answer = draft.answers[q.key] ?? '';
  const conf = draft.confidence[q.key];

  const toggleStyle = (active: boolean): CSSProperties => ({
    minHeight: 44,
    padding: '0 16px',
    fontSize: 14,
    fontFamily: 'var(--font-body)',
    cursor: 'pointer',
    background: active ? 'var(--accent-wash)' : 'transparent',
    color: active ? 'var(--color-accent)' : 'var(--t4)',
    border: 0,
  });

  return (
    <main
      style={{
        maxWidth: 760,
        margin: '0 auto',
        padding: '0 16px 72px',
        minHeight: 'calc(100vh - 78px)',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <div style={{ padding: '28px 0 8px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 12 }}>
          <div
            style={{
              fontSize: 12,
              letterSpacing: '0.18em',
              textTransform: 'uppercase',
              color: 'var(--label)',
              fontWeight: 600,
            }}
          >
            {q.category}
          </div>
          <div style={{ fontSize: 13, color: 'var(--t5)' }}>
            Question {step + 1} of {questions.length}
          </div>
        </div>
        <div
          style={{ height: 4, background: 'var(--color-divider)', borderRadius: 99, overflow: 'hidden' }}
          role="progressbar"
          aria-valuenow={step + 1}
          aria-valuemin={1}
          aria-valuemax={questions.length}
          aria-label="Audit progress"
        >
          <div
            style={{
              height: '100%',
              background: 'var(--color-accent)',
              borderRadius: 99,
              transition: 'width .3s ease',
              width: `${Math.round(((step + 1) / questions.length) * 100)}%`,
            }}
          />
        </div>
        <div style={{ fontSize: 13, color: 'var(--t7)', marginTop: 10 }} aria-live="polite">
          {savedNote || 'Every answer saves as you type. You can close this and come back.'}
        </div>
      </div>

      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: '26px 0' }}>
        {showNote && (
          <div
            style={{
              fontSize: 15,
              color: 'var(--label)',
              background: 'color-mix(in oklab, var(--label) 10%, transparent)',
              border: '1px solid color-mix(in oklab, var(--label) 30%, transparent)',
              borderRadius: 10,
              padding: '12px 16px',
              marginBottom: 24,
            }}
          >
            {q.note}
          </div>
        )}

        {/* Keyed on the question so React remounts the field between
            steps — without it, moving from one text question to the next
            reuses the same input and carries the cursor/scroll state over. */}
        <div key={q.key}>
          <h2 style={{ fontSize: 'clamp(26px,4.4cqw,40px)', lineHeight: 1.14, margin: '0 0 28px' }}>
            <label htmlFor={`q-${q.key}`}>{q.prompt}</label>
          </h2>

          {q.type === 'text' && (
            <input
              id={`q-${q.key}`}
              className="input"
              autoFocus
              style={{ ...field, minHeight: 66, fontSize: 21, padding: '10px 18px' }}
              value={answer}
              onChange={(e) => setAnswer(q.key, e.target.value)}
              placeholder={q.placeholder ?? ''}
            />
          )}

          {q.type === 'long' && (
            <textarea
              id={`q-${q.key}`}
              className="input"
              autoFocus
              style={{ ...field, minHeight: 170, fontSize: 19, lineHeight: 1.5, padding: '16px 18px', resize: 'vertical' }}
              value={answer}
              onChange={(e) => setAnswer(q.key, e.target.value)}
              placeholder={q.placeholder ?? ''}
            />
          )}

          {q.type === 'number' && (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 14, maxWidth: 340 }}>
                {q.prefix && (
                  <span style={{ fontFamily: 'var(--font-heading)', fontSize: 28, color: 'var(--t7)' }} aria-hidden="true">
                    {q.prefix}
                  </span>
                )}
                <input
                  id={`q-${q.key}`}
                  className="input"
                  type="number"
                  inputMode="decimal"
                  autoFocus
                  style={{
                    ...field,
                    minHeight: 66,
                    fontSize: 26,
                    fontFamily: 'var(--font-heading)',
                    fontWeight: 600,
                    padding: '10px 18px',
                  }}
                  value={answer}
                  onChange={(e) => setAnswer(q.key, e.target.value)}
                  placeholder={q.placeholder ?? ''}
                />
              </div>
              {/* The confidence tag. Optional on purpose — an owner who
                  doesn't know their COGS shouldn't be blocked, and the
                  analysis treats untagged as estimated anyway. */}
              <div style={{ marginTop: 26, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 13, color: 'var(--t6)' }}>Optional:</span>
                <div
                  style={{
                    display: 'inline-flex',
                    border: '1px solid var(--color-divider)',
                    borderRadius: 10,
                    overflow: 'hidden',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setConfidence(q.key, 'confirmed')}
                    aria-pressed={conf === 'confirmed'}
                    style={toggleStyle(conf === 'confirmed')}
                  >
                    Tracked
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfidence(q.key, 'estimated')}
                    aria-pressed={conf === 'estimated'}
                    style={{ ...toggleStyle(conf === 'estimated'), borderLeft: '1px solid var(--color-divider)' }}
                  >
                    Rough guess
                  </button>
                </div>
              </div>
            </div>
          )}

          {q.type === 'choice' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {(q.options ?? []).map((opt) => {
                const selected = answer === opt;
                return (
                  <button
                    key={opt}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      setAnswer(q.key, opt);
                      // Auto-advance, but only forward and only off the
                      // last question's guard — picking an option is a
                      // complete answer, so stopping to press Next is
                      // friction with no purpose.
                      if (!isLast) window.setTimeout(() => move(1), 180);
                    }}
                    style={{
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
                    }}
                  >
                    {opt}
                  </button>
                );
              })}
            </div>
          )}

          {q.type === 'contact' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              {(
                [
                  ['name', 'Your name', 'text', 'Cristopher Marquez'],
                  ['email', 'Email', 'email', 'you@yourbusiness.com'],
                  ['phone', 'Phone', 'tel', '(801) 555-0134'],
                ] as const
              ).map(([key, text, type, placeholder]) => (
                <div key={key}>
                  <div style={label}>
                    <label htmlFor={`contact-${key}`}>{text}</label>
                  </div>
                  <input
                    id={`contact-${key}`}
                    className="input"
                    type={type}
                    inputMode={type === 'email' ? 'email' : type === 'tel' ? 'tel' : undefined}
                    autoComplete={key === 'name' ? 'name' : key === 'email' ? 'email' : 'tel'}
                    style={{ ...field, minHeight: 60, fontSize: 19 }}
                    value={draft.contact[key]}
                    onChange={(e) => setContact(key, e.target.value)}
                    placeholder={placeholder}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div style={{ display: 'flex', gap: 14, alignItems: 'center', paddingTop: 12, borderTop: '1px solid var(--color-divider)' }}>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => (step === 0 ? navigate('/') : move(-1))}
          style={{ minHeight: 56, padding: '0 20px', fontSize: 16, fontFamily: 'var(--font-body)', borderRadius: 12 }}
        >
          Back
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => (isLast ? submit() : move(1))}
          disabled={submitting}
          style={{
            flex: 1,
            fontFamily: 'var(--font-heading)',
            fontWeight: 700,
            fontSize: 18,
            minHeight: 56,
            borderRadius: 12,
            opacity: submitting ? 0.6 : 1,
          }}
        >
          {submitting ? 'Reading your answers…' : isLast ? 'See what I found' : 'Next'}
        </button>
      </div>
      {submitError && <div style={{ fontSize: 14, color: '#c47a7a', marginTop: 12 }}>{submitError}</div>}
      <div style={{ fontSize: 13, color: 'var(--t7)', marginTop: 14 }}>
        Skip anything you'd rather not answer. Nothing here is a demand.
      </div>
    </main>
  );
}
