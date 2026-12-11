import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { ApiError, View, day, post, useResource } from './lib';
import wordmarkUrl from './ui/assets/wordmark-charcoal.png';
import './questionnaire-flow.css';

// One clear question at a time (master brief §6, G1 / MB-6.7): progress,
// Back / Next, server-side autosave with the resume position, a review step
// and the same submit as before. Used by the client's private link page and
// by team entry on the onboarding profile (MB-6.6). The server validates
// everything again (questionnaires.ts); this file never decides.

export interface FlowQuestion { key: string; prompt: string; type: string; options?: string[]; required?: boolean; category?: string; help?: string }
export interface FlowFile { id: string; questionKey: string; filename: string; mime: string; size: number }
type Answers = Record<string, string>;

const REVIEW = 'review';
const UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'];
const MAX_BYTES = 5_000_000;
const MAX_FILES = 6;

export function QuestionFlow({ questions, initialAnswers, initialAt, files: initialFiles, save, upload, submit, submitLabel, fileHref, intro, headingLevel = 2 }: {
  questions: FlowQuestion[];
  initialAnswers: Answers;
  initialAt: string | null;
  files: FlowFile[];
  save: (answers: Answers, at: string) => Promise<unknown>;
  upload: (questionKey: string, file: File) => Promise<FlowFile>;
  submit: (answers: Answers) => Promise<unknown>;
  submitLabel: string;
  fileHref?: (f: FlowFile) => string;
  intro?: ReactNode;
  /** 2 on the client's own page; 4 when nested inside a profile section. */
  headingLevel?: 2 | 4;
}) {
  const H = headingLevel === 4 ? 'h4' : 'h2';
  const n = questions.length;
  const startAt = useMemo(() => {
    if (initialAt === REVIEW) return n;
    const i = initialAt ? questions.findIndex((q) => q.key === initialAt) : -1;
    if (i >= 0) return i;
    const firstEmpty = questions.findIndex((q) => !initialAnswers[q.key]);
    return Object.keys(initialAnswers).length && firstEmpty >= 0 ? firstEmpty : 0;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [resumed, setResumed] = useState(startAt > 0);
  const [index, setIndex] = useState(startAt);
  const [answers, setAnswers] = useState<Answers>(initialAnswers);
  const latest = useRef(answers);
  const update = (fn: (a: Answers) => Answers) => { const nx = fn(latest.current); latest.current = nx; setAnswers(nx); return nx; };
  const [files, setFiles] = useState<FlowFile[]>(initialFiles);
  const [status, setStatus] = useState<{ text: string; bad?: boolean }>({ text: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const atKey = (i: number) => (i >= n ? REVIEW : questions[i]!.key);
  // What the server already holds: the answers, and answers + position.
  const savedAnswers = useRef(JSON.stringify(initialAnswers));
  const savedKey = useRef(JSON.stringify([initialAnswers, atKey(startAt)]));
  const heading = useRef<HTMLHeadingElement | null>(null);
  const moved = useRef(false);

  const persist = useCallback(async (a: Answers, i: number) => {
    const key = JSON.stringify([a, atKey(i)]);
    if (key === savedKey.current) return true;
    setStatus({ text: 'Saving…' });
    try {
      await save(a, atKey(i));
      savedKey.current = key;
      savedAnswers.current = JSON.stringify(a);
      setStatus({ text: `Saved at ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` });
      return true;
    } catch (e) {
      setStatus({ text: e instanceof ApiError ? e.failure.message : 'Not saved. Check your connection and try again.', bad: true });
      return false;
    }
  }, [save]); // eslint-disable-line react-hooks/exhaustive-deps

  // Autosave a moment after typing stops; a position-only change (moving
  // through questions) rides on the same pause, so quick Next presses
  // cost one save, not one per question.
  useEffect(() => {
    const t = setTimeout(() => { void persist(answers, index); }, 1200);
    return () => clearTimeout(t);
  }, [answers, index, persist]);

  // Move focus to the new question's heading (not on first paint).
  useEffect(() => {
    if (!moved.current) return;
    heading.current?.focus();
  }, [index]);

  const go = async (to: number) => {
    setError(null);
    // Changed answers are saved before moving (with the new position), so
    // nothing typed is lost; a failed save keeps the person where they are.
    if (JSON.stringify(answers) !== savedAnswers.current) {
      setBusy(true);
      const ok = await persist(answers, to);
      setBusy(false);
      if (!ok) return;
    }
    moved.current = true;
    setResumed(false);
    setIndex(to);
  };
  const setAnswer = (key: string, v: string) => { setError(null); update((a) => { const next = { ...a }; if (v) next[key] = v; else delete next[key]; return next; }); };

  const q = index < n ? questions[index]! : null;
  const next = (e?: FormEvent) => {
    e?.preventDefault();
    if (!q) return;
    if (q.required && !answers[q.key]) { setError('This question needs an answer before you continue.'); heading.current?.focus(); return; }
    void go(index + 1);
  };
  const back = () => { if (index > 0) void go(index - 1); };
  const ctrlEnter = (e: KeyboardEvent) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); next(); } };

  const missing = questions.filter((x) => x.required && !answers[x.key]);
  const doSubmit = async () => {
    setError(null);
    if (missing.length) { setError(`Answer the required questions first: ${missing.map((x) => x.prompt).join('; ')}`); return; }
    setBusy(true);
    try {
      await persist(answers, n);
      await submit(answers);
    } catch (e) {
      setError(e instanceof ApiError ? e.failure.message : 'Could not submit. Your answers are saved; try again.');
    } finally { setBusy(false); }
  };

  const answered = questions.filter((x) => answers[x.key]).length;
  const pos = Math.min(index + 1, n);
  const ids = { title: 'qf-title', help: 'qf-help', err: 'qf-err' };
  const describedBy = [q?.help ? ids.help : null, error ? ids.err : null].filter(Boolean).join(' ') || undefined;

  return (
    <div className="qf-flow">
      {intro}
      {resumed ? <p className="qf-note">Welcome back. Your saved answers are here; you are on {index >= n ? 'the review step' : `question ${pos} of ${n}`}.</p> : null}
      <div className="qf-progress">
        <p className="qf-progress-text"><span>{index >= n ? 'Review your answers' : `Question ${pos} of ${n}`}</span><span>{answered} answered</span></p>
        <div className="qf-bar" role="progressbar" aria-label="Questionnaire progress" aria-valuemin={0} aria-valuemax={n} aria-valuenow={index >= n ? n : index} aria-valuetext={index >= n ? `Review step, ${answered} of ${n} answered` : `Question ${pos} of ${n}`}>
          <span style={{ width: `${Math.round(((index >= n ? n : index) / Math.max(n, 1)) * 100)}%` }} />
        </div>
      </div>
      {q ? (
        <form className="qf-card" onSubmit={next} noValidate>
          <div className="qf-title-wrap">
            {q.category ? <p className="qf-eyebrow">{q.category}</p> : null}
            <H id={ids.title} className="qf-q" tabIndex={-1} ref={heading}>{q.prompt}{q.required ? <span className="qf-req"> (required)</span> : null}</H>
            {q.help ? <p id={ids.help} className="qf-help">{q.help}</p> : null}
          </div>
          <Input key={q.key} q={q} value={answers[q.key] ?? ''} onChange={(v) => setAnswer(q.key, v)} describedBy={describedBy} invalid={Boolean(error)} onCtrlEnter={ctrlEnter}
            files={files.filter((f) => f.questionKey === q.key)} fileHref={fileHref}
            onUpload={async (file) => {
              const f = await upload(q.key, file);
              setFiles((all) => [...all, f]);
              const nextAnswers = update((cur) => ({ ...cur, [q.key]: [...(cur[q.key] ? cur[q.key]!.split(',') : []), f.id].join(',') }));
              await persist(nextAnswers, index);
            }} />
          {error ? <p id={ids.err} className="qf-err" role="alert">{error}</p> : null}
          <div className="qf-actions">
            <button type="button" className="qf-btn secondary" onClick={back} disabled={busy || index === 0}>Back</button>
            <button type="submit" className="qf-btn" disabled={busy}>{index === n - 1 ? 'Review answers' : 'Next'}</button>
          </div>
          <p className={`qf-status${status.bad ? ' bad' : ''}`} aria-live="polite">{status.text}</p>
        </form>
      ) : (
        <section className="qf-card" aria-labelledby={ids.title}>
          <div className="qf-title-wrap">
            <H id={ids.title} className="qf-q" tabIndex={-1} ref={heading}>Check your answers</H>
            <p className="qf-help">Edit anything before you send. {missing.length ? `${missing.length} required ${missing.length === 1 ? 'question still needs' : 'questions still need'} an answer.` : 'Everything required is answered.'}</p>
          </div>
          <ol className="qf-review">
            {questions.map((x, i) => (
              <li key={x.key}>
                <span className="qf-review-text">
                  <span className="qf-review-q">{x.prompt}</span>
                  <span className={`qf-review-a${x.required && !answers[x.key] ? ' missing' : ''}`}>{summary(x, answers[x.key], files)}</span>
                </span>
                <button type="button" className="qf-btn secondary sm" disabled={busy} onClick={() => void go(i)}>Edit<span className="qf-sr"> answer: {x.prompt}</span></button>
              </li>
            ))}
          </ol>
          {error ? <p id={ids.err} className="qf-err" role="alert">{error}</p> : null}
          <div className="qf-actions">
            <button type="button" className="qf-btn secondary" onClick={back} disabled={busy}>Back</button>
            <button type="button" className="qf-btn" onClick={() => void doSubmit()} disabled={busy}>{busy ? 'Sending…' : submitLabel}</button>
          </div>
          <p className={`qf-status${status.bad ? ' bad' : ''}`} aria-live="polite">{status.text}</p>
        </section>
      )}
    </div>
  );
}

function summary(q: FlowQuestion, v: string | undefined, files: FlowFile[]): string {
  if (!v) return q.required ? 'Not answered (required)' : 'Not answered';
  if (q.type === 'upload') {
    const names = v.split(',').map((id) => files.find((f) => f.id === id)?.filename).filter(Boolean);
    return names.length ? names.join(', ') : `${v.split(',').length} file(s)`;
  }
  if (q.type === 'palette') return v === NOT_SURE ? 'Not sure yet' : v.split(/,\s*/).map((h) => `${nameOf(h)} ${h}`).join(', ');
  if (q.type === 'contact' && v.startsWith('{')) {
    try { return Object.values(JSON.parse(v) as Record<string, string>).filter(Boolean).join(', '); } catch { return v; }
  }
  return v;
}

function Input({ q, value, onChange, describedBy, invalid, onCtrlEnter, files, onUpload, fileHref }: {
  q: FlowQuestion; value: string; onChange: (v: string) => void; describedBy?: string; invalid: boolean; onCtrlEnter: (e: KeyboardEvent) => void;
  files: FlowFile[]; onUpload: (f: File) => Promise<void>; fileHref?: (f: FlowFile) => string;
}) {
  const common = { 'aria-labelledby': 'qf-title', 'aria-describedby': describedBy, 'aria-invalid': invalid || undefined, 'aria-required': q.required || undefined } as const;
  if (q.type === 'long') return <textarea {...common} value={value} maxLength={4000} onChange={(e) => onChange(e.target.value)} onKeyDown={onCtrlEnter} />;
  if (q.type === 'choice') {
    return (
      <div className="qf-options" role="radiogroup" {...common}>
        {(q.options ?? []).map((o) => (
          <label key={o} className="qf-option"><input type="radio" name={`qf-${q.key}`} value={o} checked={value === o} onChange={() => onChange(o)} /> <span>{o}</span></label>
        ))}
        {value ? <button type="button" className="qf-btn quiet" onClick={() => onChange('')}>Clear my choice</button> : null}
      </div>
    );
  }
  if (q.type === 'palette') return <Palette value={value} onChange={onChange} describedBy={describedBy} />;
  if (q.type === 'upload') return <Upload files={files} value={value} onChange={onChange} onUpload={onUpload} describedBy={describedBy} fileHref={fileHref} />;
  let shown = value;
  if (q.type === 'contact' && value.startsWith('{')) {
    try { shown = Object.values(JSON.parse(value) as Record<string, string>).filter(Boolean).join(', '); } catch { /* keep the raw text */ }
  }
  return (
    <>
      <input {...common} type={q.type === 'number' ? 'number' : 'text'} inputMode={q.type === 'number' ? 'decimal' : undefined} value={shown} maxLength={q.type === 'contact' ? 300 : 4000}
        autoComplete={q.type === 'contact' ? 'off' : undefined} onChange={(e) => onChange(e.target.value)} />
      {q.type === 'contact' ? <p className="qf-help">A phone number or an email address is enough.</p> : null}
    </>
  );
}

// ── Palette ─────────────────────────────────────────────────────────────
const NOT_SURE = 'Not sure';
const PRESETS: Array<[string, string]> = [
  ['Charcoal', '#2B2B2B'], ['White', '#FFFFFF'], ['Cream', '#F5EBDD'], ['Gold', '#D4A017'],
  ['Red', '#C0392B'], ['Coral', '#FF6F61'], ['Orange', '#E67E22'], ['Yellow', '#F1C40F'],
  ['Green', '#2E7D32'], ['Sage', '#9CAF88'], ['Teal', '#138D90'], ['Sky blue', '#5DADE2'],
  ['Blue', '#1F5FAD'], ['Navy', '#1B2A4A'], ['Purple', '#6C3483'], ['Pink', '#E91E63'], ['Brown', '#7B4B2A'],
];
const nameOf = (hex: string) => PRESETS.find(([, h]) => h === hex)?.[0] ?? 'Custom color';

function hexToHsl(hex: string): [number, number, number] {
  const r = parseInt(hex.slice(1, 3), 16) / 255, g = parseInt(hex.slice(3, 5), 16) / 255, b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
function hslToHex(h: number, s: number, l: number): string {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return `#${[f(0), f(8), f(4)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}
const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
};
/** Black or white text, whichever contrasts more (always at least 4.5:1). */
const textOn = (hex: string) => ((lum(hex) + 0.05) / 0.05 >= 1.05 / (lum(hex) + 0.05) ? '#000000' : '#FFFFFF');

/** Compatible combinations computed from the chosen color (no stock data). */
function suggestions(hex: string): Array<{ name: string; colors: string[] }> {
  const [h, s, l] = hexToHsl(hex);
  const sat = Math.max(s, 0.25);
  return [
    { name: 'Calm with neutrals', colors: [hex, hslToHex(h, Math.min(sat, 0.35), 0.94), '#2B2B2B'] },
    { name: 'Bold contrast', colors: [hex, hslToHex((h + 180) % 360, sat, Math.min(Math.max(l, 0.35), 0.55)), '#FFFFFF'] },
    { name: 'Same family', colors: [hex, hslToHex((h + 30) % 360, sat, Math.min(l + 0.15, 0.8)), hslToHex((h + 330) % 360, sat, Math.max(l - 0.15, 0.2))] },
  ];
}

function Palette({ value, onChange, describedBy }: { value: string; onChange: (v: string) => void; describedBy?: string }) {
  const notSure = value === NOT_SURE;
  const chosen = !value || notSure ? [] : value.split(/,\s*/).filter(Boolean);
  const [code, setCode] = useState('#');
  const [codeErr, setCodeErr] = useState<string | null>(null);
  const setList = (list: string[]) => onChange([...new Set(list)].slice(0, 8).join(', '));
  const toggle = (hex: string) => setList(chosen.includes(hex) ? chosen.filter((x) => x !== hex) : [...chosen, hex]);
  const addCode = () => {
    const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(code.trim());
    if (!m) { setCodeErr('Type a color code like #1F2937.'); return; }
    const hex = `#${(m[1]!.length === 3 ? m[1]!.split('').map((c) => c + c).join('') : m[1]!).toUpperCase()}`;
    if (chosen.length >= 8 && !chosen.includes(hex)) { setCodeErr('You can choose up to 8 colors.'); return; }
    setCodeErr(null);
    setList([...chosen, hex]);
    setCode('#');
  };
  const last = chosen[chosen.length - 1];
  const sample = chosen[0];
  return (
    <div className="qf-options" role="group" aria-labelledby="qf-title" aria-describedby={describedBy}>
      <ul className="qf-swatches" aria-label="Brand colors to choose from">
        {PRESETS.map(([name, hex]) => {
          const on = chosen.includes(hex);
          return (
            <li key={hex}>
              <button type="button" className="qf-swatch" aria-pressed={on} disabled={!on && chosen.length >= 8} onClick={() => toggle(hex)}>
                <span className="qf-chip" style={{ background: hex }} aria-hidden="true" />
                <span>{on ? <span className="qf-check" aria-hidden="true">✓ </span> : null}{name}<span className="qf-sr"> {hex}</span></span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="qf-custom">
        <label className="qf-field">
          <span className="qf-sr">Pick a custom color</span>
          <input type="color" value={/^#[0-9a-f]{6}$/i.test(code) ? code : '#000000'} onChange={(e) => { setCode(e.target.value.toUpperCase()); setCodeErr(null); }} />
        </label>
        <label className="qf-field">Your own color code
          <input type="text" value={code} maxLength={7} autoComplete="off" spellCheck={false} aria-invalid={codeErr ? true : undefined} aria-describedby={codeErr ? 'qf-code-err' : undefined}
            onChange={(e) => { setCode(e.target.value); setCodeErr(null); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCode(); } }} />
        </label>
        <button type="button" className="qf-btn secondary sm" onClick={addCode}>Add color</button>
      </div>
      {codeErr ? <p id="qf-code-err" className="qf-err" role="alert">{codeErr}</p> : null}
      <label className="qf-option"><input type="checkbox" checked={notSure} onChange={(e) => onChange(e.target.checked ? NOT_SURE : '')} /> <span>Not sure yet: suggest colors for me</span></label>
      {chosen.length ? (
        <>
          <p className="qf-sub">Your colors ({chosen.length} of 8)</p>
          <ul className="qf-chosen">
            {chosen.map((hex) => (
              <li key={hex}>
                <span className="qf-chip sm" style={{ background: hex }} aria-hidden="true" />
                <span>{nameOf(hex)} <span className="qf-help" style={{ display: 'inline' }}>{hex}</span></span>
                <button type="button" className="qf-btn quiet" onClick={() => toggle(hex)}>Remove<span className="qf-sr"> {nameOf(hex)} {hex}</span></button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {last ? (
        <div className="qf-suggest">
          <p className="qf-sub">Goes well with {nameOf(last)} {last}</p>
          {suggestions(last).map((s) => (
            <div key={s.name} className="qf-title-wrap">
              <p className="qf-help">{s.name}</p>
              <ul className="qf-suggest-row" aria-label={`${s.name}: ${s.colors.join(', ')}`}>
                {s.colors.map((c, i) => <li key={`${c}-${i}`}><span className="qf-chip sm" style={{ background: c }} aria-hidden="true" />{c}</li>)}
              </ul>
              <button type="button" className="qf-btn secondary sm" disabled={chosen.length >= 8} onClick={() => setList([...chosen, ...s.colors])}>Add these colors<span className="qf-sr">: {s.name}</span></button>
            </div>
          ))}
        </div>
      ) : null}
      {sample ? (
        <figure className="qf-title-wrap" style={{ margin: 0 }}>
          <figcaption className="qf-help">A quick sample with your first color</figcaption>
          <div className="qf-sample" style={{ background: hslToHex(hexToHsl(sample)[0], Math.min(hexToHsl(sample)[1], 0.35), 0.96) }}>
            <strong style={{ color: '#1B1B1B' }}>Your business name</strong>
            <span style={{ color: '#3A3731' }}>A short line about what you do.</span>
            <span className="qf-sample-btn" style={{ background: sample, color: textOn(sample) }}>Book now</span>
          </div>
        </figure>
      ) : null}
    </div>
  );
}

// ── Upload ──────────────────────────────────────────────────────────────
const kb = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`);

function Upload({ files, value, onChange, onUpload, describedBy, fileHref }: { files: FlowFile[]; value: string; onChange: (v: string) => void; onUpload: (f: File) => Promise<void>; describedBy?: string; fileHref?: (f: FlowFile) => string }) {
  const attached = value ? value.split(',').map((id) => files.find((f) => f.id === id)).filter((f): f is FlowFile => Boolean(f)) : [];
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement | null>(null);
  const pick = async (list: FileList | null) => {
    if (!list?.length) return;
    setBusy(true);
    let count = attached.length;
    for (const f of Array.from(list)) {
      if (count >= MAX_FILES) { setMsg({ text: `Up to ${MAX_FILES} files per question.`, bad: true }); break; }
      if (!UPLOAD_TYPES.includes(f.type)) { setMsg({ text: `${f.name}: upload a PNG, JPEG or WebP image, or a PDF.`, bad: true }); continue; }
      if (f.size === 0 || f.size > MAX_BYTES) { setMsg({ text: `${f.name}: files must be 5 MB or smaller.`, bad: true }); continue; }
      setMsg({ text: `Uploading ${f.name}…` });
      try {
        await onUpload(f);
        count += 1;
        setMsg({ text: `${f.name} uploaded.` });
      } catch (e) {
        setMsg({ text: `${f.name}: ${e instanceof ApiError ? e.failure.message : 'could not upload. Try again.'}`, bad: true });
      }
    }
    setBusy(false);
    if (input.current) input.current.value = '';
  };
  return (
    <div className="qf-options" role="group" aria-labelledby="qf-title" aria-describedby={describedBy}>
      <label className="qf-field">Choose files
        <input ref={input} className="qf-file-input" type="file" accept={UPLOAD_TYPES.join(',')} multiple disabled={busy || attached.length >= MAX_FILES} onChange={(e) => void pick(e.target.files)} />
      </label>
      <p className={msg?.bad ? 'qf-err' : 'qf-status'} role={msg?.bad ? 'alert' : 'status'}>{msg?.text ?? ''}</p>
      {attached.length ? (
        <ul className="qf-files" aria-label="Attached files">
          {attached.map((f) => (
            <li key={f.id}>
              <span>{fileHref ? <a href={fileHref(f)}>{f.filename}</a> : f.filename} · {kb(f.size)}</span>
              <button type="button" className="qf-btn quiet" onClick={() => onChange(attached.filter((x) => x.id !== f.id).map((x) => x.id).join(','))}>Remove<span className="qf-sr"> {f.filename}</span></button>
            </li>
          ))}
        </ul>
      ) : <p className="qf-help">No files attached yet.</p>}
    </div>
  );
}

export async function fileToBase64(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(bin);
}

// ── The client's private link page (portal.html#/q/<token>) ────────────
interface GuestData { questions: FlowQuestion[]; answers: Answers; status: string; expiresAt: string; resumeKey: string | null; files: FlowFile[] }

export function GuestQuestionnaire({ token }: { token: string }) {
  const [r, reload] = useResource<GuestData>(`/api/q/${token}`);
  const [done, setDone] = useState(false);
  const save = useCallback((answers: Answers, at: string) => post(`/api/q/${token}/save`, { answers, at }), [token]);
  const upload = useCallback(async (questionKey: string, file: File) => post<FlowFile>(`/api/q/${token}/files`, { questionKey, filename: file.name, mime: file.type, base64: await fileToBase64(file) }), [token]);
  const submit = useCallback(async (answers: Answers) => { await post(`/api/q/${token}/submit`, { answers }); setDone(true); }, [token]);
  return (
    <div className="qf">
      <header className="qf-top"><img src={wordmarkUrl} width={640} height={148} alt="Made by Marq" className="qf-logo" /></header>
      <main id="main" className="qf-main">
        <div>
          <h1>Business questionnaire</h1>
          <p className="qf-support">One question at a time. Your answers save as you go, so you can stop and come back with this same link.</p>
        </div>
        <View r={r} retry={reload} loading="Loading your questionnaire">
          {(d) => done || d.status === 'submitted' ? (
            <div className="qf-done" role="status"><p className="qf-done-title">Thank you — your answers are in.</p><p>We will review them before we meet. You can close this page.</p></div>
          ) : d.questions.length ? (
            <QuestionFlow questions={d.questions} initialAnswers={d.answers ?? {}} initialAt={d.resumeKey} files={d.files ?? []} save={save} upload={upload} submit={submit} submitLabel="Submit answers"
              intro={<p className="qf-help">This private link expires {day(d.expiresAt)}.</p>} />
          ) : <p className="qf-note">This questionnaire has no questions yet. Reply to our message and we will send the right one.</p>}
        </View>
      </main>
    </div>
  );
}
