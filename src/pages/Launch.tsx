import { useState, type FormEvent } from 'react';
import { CONTACT_EMAIL } from '../config';
import './Launch.css';

// Idea to Launch questionnaire: for people with an idea or a product and no
// business around it yet (the "Create a Business" offer). Three questions in
// their own words, four multiple choice to scope a basic mockup and game
// plan, then contact details for the call.
//
// PREVIEW: there is no API endpoint for these answers yet. On submit the
// answers are kept on this device and the visitor gets an email fallback
// with everything filled in. Wire submitLaunch() to a real endpoint (for
// example POST /api/launch, saved like audits) before this ships.

type Choice = { id: string; label: string; hint?: string };

const OPEN = [
  { id: 'idea', q: 'What’s the idea or product?', help: 'Explain it in plain words, even if it’s rough.', rows: 4 },
  { id: 'buyer', q: 'Who would buy this, and what does it do for them?', help: 'The problem it solves or the want it meets.', rows: 3 },
  { id: 'look', q: 'What makes your version different?', help: 'Or name brands and sites you love the look of. It helps me design your mockup.', rows: 3 },
] as const;

const CHOICES: { id: string; q: string; options: Choice[] }[] = [
  {
    id: 'selling',
    q: 'What are you selling?',
    options: [
      { id: 'physical', label: 'A physical product' },
      { id: 'local', label: 'A local service' },
      { id: 'digital', label: 'A digital product or course' },
      { id: 'booking', label: 'A booking-based service' },
      { id: 'unsure', label: 'Still figuring it out' },
    ],
  },
  {
    id: 'stage',
    q: 'Where are you right now?',
    options: [
      { id: 'idea', label: 'Just an idea in my head' },
      { id: 'no-brand', label: 'I have a product or skill, no brand or site yet' },
      { id: 'some-sales', label: 'Already making a few sales on social or word of mouth' },
    ],
  },
  {
    id: 'firstSale',
    q: 'How should customers buy or book first?',
    options: [
      { id: 'store', label: 'Online storefront' },
      { id: 'call', label: 'Book a call or appointment' },
      { id: 'quote', label: 'Request a quote' },
      { id: 'waitlist', label: 'Waitlist or pre-order' },
    ],
  },
  {
    id: 'timeline',
    q: 'When do you want to launch?',
    options: [
      { id: 'asap', label: 'As soon as possible', hint: 'Next 2–4 weeks' },
      { id: 'quarter', label: 'In 1–3 months' },
      { id: 'exploring', label: 'Just exploring what’s possible' },
    ],
  },
];

const TOTAL = OPEN.length + CHOICES.length + 1;
const STORE_KEY = 'mbm-launch-answers';

type Answers = Record<string, string>;

function submitLaunch(a: Answers) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ ...a, at: new Date().toISOString() }));
  } catch {
    /* storage can be unavailable; the email fallback still works */
  }
}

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
  const [sent, setSent] = useState(false);
  const set = (k: string, v: string) => setA((prev) => ({ ...prev, [k]: v }));

  const answered = [...OPEN.map((o) => o.id), ...CHOICES.map((c) => c.id)].filter((k) => (a[k] ?? '').trim()).length + (a.name && a.email ? 1 : 0);

  function submit(e: FormEvent) {
    e.preventDefault();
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
    submitLaunch(a);
    setSent(true);
    window.scrollTo({ top: 0 });
  }

  if (sent) {
    return (
      <main className="page launch">
        <div className="wrap launch__wrap">
          <p className="eyebrow">Idea to launch</p>
          <h1>Got it, {a.name?.split(' ')[0]}.</h1>
          <p className="lede">
            Your answers are saved on this device. To make sure they reach me, send them by email with one tap. I’ll put
            together a basic mockup and game plan, then call you at {a.phone} to walk you through it.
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

          {errors.length > 0 && <p className="launch-error" role="alert">A few answers are missing. They’re marked above.</p>}

          <div className="launch-submit">
            <button type="submit" className="launch-btn">
              Send my idea
              <svg viewBox="0 0 28 18" fill="none" aria-hidden="true"><path d="M1 9h25M18 1.5L26 9l-8 7.5" stroke="currentColor" strokeWidth="2.2" /></svg>
            </button>
            <p>Already running a business? <a href="#/quiz">Find your bottleneck instead</a>.</p>
          </div>
        </form>
      </div>
    </main>
  );
}
