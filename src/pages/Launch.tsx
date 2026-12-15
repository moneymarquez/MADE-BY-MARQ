import { useState, type FormEvent } from 'react';
import { CONTACT_EMAIL } from '../config';
import { CHOICES, OPEN } from '../launchQuestions';
import { newSubmissionId, sendSignup } from '../signupApi';
import './Launch.css';

// Idea to Launch questionnaire: for people with an idea or a product and no
// business around it yet (the "Create a Business" offer). Three questions in
// their own words, four multiple choice to scope a basic mockup and game
// plan, then contact details for the call.
//
// On submit the answers are kept on this device first, then sent to
// POST /api/launch (saved in Supabase, Cristopher is emailed). If the
// backend is off or unreachable, the visitor gets an email fallback with
// everything filled in, so nothing is lost.

const TOTAL = OPEN.length + CHOICES.length + 1;
const STORE_KEY = 'mbm-launch-answers';

type Answers = Record<string, string>;

function saveOnDevice(a: Answers) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ ...a, at: new Date().toISOString() }));
  } catch {
    /* storage can be unavailable; the send and the email fallback still work */
  }
}

const CONTACT_KEYS = ['name', 'email', 'phone'] as const;

function asEmail(a: Answers) {
  const label = (qid: string) => CHOICES.find((c) => c.id === qid)?.options.find((o) => o.id === a[qid])?.label ?? '';
  const lines = [
    ...OPEN.map((o) => o.q + '\n' + (a[o.id] ?? '')),
    ...CHOICES.map((c) => c.q + '\n' + label(c.id)),
    'Name: ' + (a.name ?? ''),
    'Email: ' + (a.email ?? ''),
    'Phone: ' + (a.phone ?? ''),
  ];
  return 'mailto:' + CONTACT_EMAIL + '?subject=' + encodeURIComponent('My idea: launch questionnaire') + '&body=' + encodeURIComponent(lines.join('\n\n'));
}

export default function Launch() {
  const [a, setA] = useState<Answers>({});
  const [errors, setErrors] = useState<string[]>([]);
  const [sent, setSent] = useState<'no' | 'sending' | 'sent' | 'fallback'>('no');
  const [sendError, setSendError] = useState('');
  const [submissionId] = useState(newSubmissionId);
  const [website, setWebsite] = useState('');
  const set = (k: string, v: string) => setA((prev) => ({ ...prev, [k]: v }));

  const answered = [...OPEN.map((o) => o.id), ...CHOICES.map((c) => c.id)].filter((k) => (a[k] ?? '').trim()).length + (a.name && a.email ? 1 : 0);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (sent === 'sending') return;
    const missing = [
      ...OPEN.filter((o) => !(a[o.id] ?? '').trim()).map((o) => o.id),
      ...CHOICES.filter((c) => !a[c.id]).map((c) => c.id),
      ...(['name', 'email', 'phone'] as const).filter((k) => !(a[k] ?? '').trim()),
    ];
    if (a.email && !/^\S+@\S+\.\S+$/.test(a.email)) missing.push('email');
    setErrors(missing);
    if (missing.length) {
      document.getElementById('q-' + missing[0])?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    saveOnDevice(a);
    setSendError('');
    setSent('sending');
    const answers = Object.fromEntries([...OPEN.map((o) => o.id), ...CHOICES.map((c) => c.id)].map((k) => [k, a[k] ?? '']));
    const r = await sendSignup('/api/launch', { submissionId, answers, name: a.name, email: a.email, phone: a.phone, website });
    if (r.ok) {
      setSent('sent');
      window.scrollTo({ top: 0 });
    } else if (r.kind === 'invalid') {
      // The server refused one answer: mark it, like a missing one.
      setSent('no');
      const field = r.field && [...OPEN.map((o) => o.id), ...CHOICES.map((c) => c.id), ...CONTACT_KEYS].includes(r.field) ? r.field : null;
      setErrors(field ? [field] : []);
      setSendError(r.error);
      if (field) document.getElementById('q-' + field)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else {
      setSendError(r.error);
      setSent('fallback');
      window.scrollTo({ top: 0 });
    }
  }

  if (sent === 'sent') {
    return (
      <main className="page launch">
        <div className="wrap launch__wrap">
          <p className="eyebrow">Idea to launch</p>
          <h1>Got it, {a.name?.split(' ')[0]}.</h1>
          <p className="lede" role="status">
            Your answers reached me. I’ll put together a basic mockup and game plan, then call you at {a.phone} to walk you
            through it.
          </p>
        </div>
      </main>
    );
  }

  if (sent === 'fallback') {
    return (
      <main className="page launch">
        <div className="wrap launch__wrap">
          <p className="eyebrow">Idea to launch</p>
          <h1>Almost there, {a.name?.split(' ')[0]}.</h1>
          <p className="lede" role="status">
            Your answers are saved on this device, but they couldn’t be sent online just now. Send them by email with one
            tap and I’ll put together a basic mockup and game plan, then call you at {a.phone} to walk you through it.
          </p>
          <a className="launch-btn" href={asEmail(a)}>Send my answers</a>
        </div>
      </main>
    );
  }

  const err = (k: string) => errors.includes(k);
  let n = 0;

  return (
    <main className="page launch">
      <div className="wrap launch__wrap">
        <header className="launch-head">
          <p className="eyebrow">Idea to launch</p>
          <h1>Let’s make your idea real.</h1>
          <p className="lede">
            Answer 8 quick questions and I’ll put together a basic website mockup and game plan to walk you through on a
            quick call. No business yet? That’s the point.
          </p>
          <div className="launch-progress" aria-hidden="true">
            <span style={{ width: (answered / TOTAL) * 100 + '%' }} />
          </div>
          <p className="launch-progress__label">{answered} of {TOTAL} answered</p>
        </header>

        <form className="launch-form" onSubmit={submit} noValidate>
          <p className="launch-part">In your own words</p>
          {OPEN.map((o) => {
            n += 1;
            return (
              <div key={o.id} id={'q-' + o.id} className={'launch-q' + (err(o.id) ? ' is-error' : '')}>
                <label htmlFor={'f-' + o.id}>
                  <span className="launch-q__n">{String(n).padStart(2, '0')}</span>
                  <span className="launch-q__text">{o.q}</span>
                </label>
                <p className="launch-q__help" id={'h-' + o.id}>{o.help}</p>
                <textarea
                  id={'f-' + o.id}
                  rows={o.rows}
                  value={a[o.id] ?? ''}
                  onChange={(e) => set(o.id, e.target.value)}
                  aria-describedby={'h-' + o.id}
                  aria-invalid={err(o.id) || undefined}
                />
              </div>
            );
          })}

          <p className="launch-part">Quick picks</p>
          {CHOICES.map((c) => {
            n += 1;
            return (
              <fieldset key={c.id} id={'q-' + c.id} className={'launch-q' + (err(c.id) ? ' is-error' : '')}>
                <legend>
                  <span className="launch-q__n">{String(n).padStart(2, '0')}</span>
                  <span className="launch-q__text">{c.q}</span>
                </legend>
                <div className="launch-opts">
                  {c.options.map((o) => (
                    <label key={o.id} className={'launch-opt' + (a[c.id] === o.id ? ' is-on' : '')}>
                      <input type="radio" name={c.id} value={o.id} checked={a[c.id] === o.id} onChange={() => set(c.id, o.id)} />
                      <span className="launch-opt__dot" aria-hidden="true" />
                      <span>
                        {o.label}
                        {o.hint && <small>{o.hint}</small>}
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            );
          })}

          <fieldset id="q-name" className={'launch-q' + (err('name') || err('email') || err('phone') ? ' is-error' : '')}>
            <legend>
              <span className="launch-q__n">{String(n + 1).padStart(2, '0')}</span>
              <span className="launch-q__text">Where should I send the mockup?</span>
            </legend>
            <p className="launch-q__help">I’ll call to walk you through it, so a phone number helps.</p>
            <div className="launch-contact">
              {([
                ['name', 'Name', 'text', 'name'],
                ['email', 'Email', 'email', 'email'],
                ['phone', 'Phone', 'tel', 'tel'],
              ] as const).map(([k, label, type, ac]) => (
                <label key={k} className={'launch-field' + (err(k) ? ' is-error' : '')}>
                  <span>{label}</span>
                  <input id={'q-' + k === 'q-name' ? undefined : 'q-' + k} type={type} autoComplete={ac} value={a[k] ?? ''} onChange={(e) => set(k, e.target.value)} aria-invalid={err(k) || undefined} />
                </label>
              ))}
            </div>
          </fieldset>

          {/* Hidden from people; bots fill it in. */}
          <div className="launch-hp" aria-hidden="true">
            <label>
              Website
              <input type="text" name="website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
            </label>
          </div>

          {sendError ? (
            <p className="launch-error" role="alert">{sendError}</p>
          ) : errors.length > 0 ? (
            <p className="launch-error" role="alert">A few answers are missing. They’re marked above.</p>
          ) : null}

          <div className="launch-submit">
            <button type="submit" className="launch-btn" disabled={sent === 'sending'} aria-busy={sent === 'sending' || undefined}>
              {sent === 'sending' ? 'Sending…' : 'Send my idea'}
              <svg viewBox="0 0 28 18" fill="none" aria-hidden="true"><path d="M1 9h25M18 1.5L26 9l-8 7.5" stroke="currentColor" strokeWidth="2.2" /></svg>
            </button>
            <p>Already running a business? <a href="#/quiz">Find your bottleneck instead</a>.</p>
          </div>
        </form>
      </div>
    </main>
  );
}
