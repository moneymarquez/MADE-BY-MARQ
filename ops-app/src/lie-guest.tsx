import { useEffect, useRef, useState, type FormEvent } from 'react';
import './lie.css';
import { Field, View, day, post, useAction, useResource, when } from './lib';

// The prospect's questionnaire (#/lq/<token>): one scoped, expiring form.
// Prefilled answers are shown as editable confirmations; "Not sure" is
// always allowed; it saves as they go. It never asks for passwords.

/* eslint-disable @typescript-eslint/no-explicit-any */
type Ans = Record<string, any>;
const NOT_SURE = 'Not sure';

export function LieQuestionnaire({ token }: { token: string }) {
  const [r, reload] = useResource<any>(`/api/lq/${token}`);
  const [ans, setAns] = useState<Ans>({});
  const [saved, setSaved] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [missing, setMissing] = useState<string[]>([]);
  const loaded = useRef(false);
  const a = useAction();
  useEffect(() => {
    if (r.state !== 'ready' || loaded.current) return;
    loaded.current = true;
    const init: Ans = { ...(r.data.answers ?? {}) };
    for (const f of r.data.all_fields) if (init[f.id] === undefined && f.prefill) init[f.id] = f.prefill.value;
    setAns(init);
  }, [r]);
  const dirty = useRef(false);
  useEffect(() => {
    if (!loaded.current || !dirty.current || done) return;
    const t = setTimeout(() => { post(`/api/lq/${token}/save`, { answers: ans }).then(() => setSaved(new Date().toLocaleTimeString()), () => setSaved(null)); }, 900);
    return () => clearTimeout(t);
  }, [ans, token, done]);
  const set = (id: string, v: unknown) => { dirty.current = true; setAns((x) => ({ ...x, [id]: v })); };
  return (
    <main id="main" className="center lie-guest">
      <p className="brand">Made by Marq</p>
      <View r={r} retry={reload} loading="Loading your questions">
        {(d) => {
          const shown = d.all_fields.filter((f: any) => !f.show_if || [].concat(ans[f.show_if.field] ?? []).some((v: any) => f.show_if.in.includes(v)));
          if (done || d.status === 'submitted') return <div className="note ok" role="status"><p className="state-title">Thank you — your answers are in.</p><p>We will use them to prepare for our meeting. You can close this page.</p></div>;
          const submit = (e: FormEvent) => {
            e.preventDefault();
            const miss = shown.filter((f: any) => f.required && empty(ans[f.id])).map((f: any) => f.prompt);
            setMissing(miss);
            if (miss.length) return;
            void a.run(async () => { await post(`/api/lq/${token}/submit`, { answers: ans }); setDone(true); });
          };
          return (
            <form className="stack" onSubmit={submit} noValidate>
              <h1>A few questions for {d.business || 'your business'}</h1>
              <p className="muted small">Answers save as you go{saved ? ` (saved ${saved})` : ''}. "Not sure" is fine. This private link works until {day(d.expires_at)}. We never ask for passwords.</p>
              {shown.map((f: any) => <Question key={f.id} f={f} v={ans[f.id]} set={(v) => set(f.id, v)} token={token} business={d.business} />)}
              {missing.length ? <div className="note err" role="alert">Please answer: {missing.join('; ')}</div> : null}
              <button type="submit" disabled={a.busy}>{a.busy ? 'Sending…' : 'Send answers'}</button>
              {a.node}
            </form>
          );
        }}
      </View>
    </main>
  );
}

const empty = (v: unknown) => v == null || v === '' || (Array.isArray(v) && !v.filter(Boolean).length) || (typeof v === 'object' && !Array.isArray(v) && !Object.values(v as object).some((x) => x));

function Question({ f, v, set, token, business }: { f: any; v: any; set: (v: unknown) => void; token: string; business: string }) {
  const title = `${f.prompt}${f.required ? ' (required)' : ''}`;
  const pre = f.prefill ? <span className="small muted">We found this — change it if it's wrong.</span> : null;
  switch (f.type) {
    case 'name_pair': {
      const x = typeof v === 'object' && v ? v : { trade: typeof v === 'string' ? v : '', legal: '', no_llc: false };
      return (
        <fieldset className="option"><legend>{title}</legend>{pre}
          <Field label="Name customers know"><input value={x.trade ?? ''} onChange={(e) => set({ ...x, trade: e.target.value })} /></Field>
          <Field label="Legal name (optional)"><input value={x.legal ?? ''} disabled={x.no_llc} onChange={(e) => set({ ...x, legal: e.target.value })} /></Field>
          <label className="check"><input type="checkbox" checked={Boolean(x.no_llc)} onChange={(e) => set({ ...x, no_llc: e.target.checked })} /> No LLC or separate legal name</label>
        </fieldset>
      );
    }
    case 'choice': case 'choice_text': case 'range_choice': {
      const x = typeof v === 'object' && v && !Array.isArray(v) ? v : { choice: typeof v === 'string' ? v : '', text: '' };
      const opts: string[] = [...(f.options ?? []), ...((f.options ?? []).includes(NOT_SURE) ? [] : [NOT_SURE])];
      return (
        <fieldset className="option"><legend>{title}</legend>{pre}
          {opts.map((o) => <label key={o} className="check"><input type="radio" name={f.id} checked={x.choice === o} onChange={() => set(f.type === 'choice' ? o : { ...x, choice: o })} /> {o}</label>)}
          {f.type !== 'choice' ? <Field label="Anything to add? (optional)"><input value={x.text ?? ''} onChange={(e) => set({ ...x, text: e.target.value })} /></Field> : null}
        </fieldset>
      );
    }
    case 'ranked': case 'multi_text': {
      const list: string[] = Array.isArray(v) ? v : typeof v === 'string' ? [v] : [];
      const three = [0, 1, 2].map((i) => list[i] ?? '');
      return (
        <fieldset className="option"><legend>{title}</legend>{pre}
          {three.map((t, i) => <Field key={i} label={f.type === 'ranked' ? `${i + 1}${i === 0 ? ' (most important)' : ''}` : `Item ${i + 1}`}><input value={t} onChange={(e) => { const n = [...three]; n[i] = e.target.value; set(n); }} /></Field>)}
        </fieldset>
      );
    }
    case 'yes_no_text': {
      const x = typeof v === 'object' && v ? v : { choice: '', text: '' };
      return (
        <fieldset className="option"><legend>{title}</legend>
          {['Yes', 'No', NOT_SURE].map((o) => <label key={o} className="check"><input type="radio" name={f.id} checked={x.choice === o} onChange={() => set({ ...x, choice: o })} /> {o}</label>)}
          <Field label="Details (optional)"><input value={x.text ?? ''} onChange={(e) => set({ ...x, text: e.target.value })} /></Field>
        </fieldset>
      );
    }
    case 'domain': return <DomainQ f={f} v={v} set={set} token={token} title={title} />;
    case 'palette': return <PaletteQ f={f} v={v} set={set} token={token} title={title} business={business} />;
    case 'upload':
      return (
        <fieldset className="option"><legend>{title}</legend>
          <p className="small">Files are not uploaded on this form yet. Reply to our email with photos or documents and we will attach them for you.</p>
          <Field label="Describe what you will send (optional)"><input value={typeof v === 'string' ? v : ''} onChange={(e) => set(e.target.value)} /></Field>
        </fieldset>
      );
    case 'url': return <Field label={title}><input type="url" inputMode="url" value={typeof v === 'string' ? v : ''} onChange={(e) => set(e.target.value)} />{pre}</Field>;
    default: return <Field label={title}><textarea rows={2} value={typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v)} onChange={(e) => set(e.target.value)} />{pre}</Field>;
  }
}

function DomainQ({ f, v, set, token, title }: { f: any; v: any; set: (v: unknown) => void; token: string; title: string }) {
  const x = typeof v === 'object' && v && !Array.isArray(v) ? v : { current: typeof v === 'string' ? v : '', candidates: ['', '', ''] };
  const [res, setRes] = useState<any>(null);
  const a = useAction();
  const cands: string[] = x.candidates ?? ['', '', ''];
  return (
    <fieldset className="option"><legend>{title}</legend>
      <Field label="Current domain (if you have one)"><input value={x.current ?? ''} onChange={(e) => set({ ...x, current: e.target.value })} /></Field>
      <p className="small">Or up to three you'd like:</p>
      {[0, 1, 2].map((i) => <Field key={i} label={`Choice ${i + 1}`}><input value={cands[i] ?? ''} onChange={(e) => { const n = [...cands]; n[i] = e.target.value; set({ ...x, candidates: n }); }} /></Field>)}
      <button type="button" className="secondary" disabled={a.busy || !cands.some(Boolean)} onClick={() => void a.run(async () => setRes(await post(`/api/lq/${token}/domains`, { domains: cands.filter(Boolean) })))}>Check availability</button>
      {res ? (
        <div className="note" role="status">
          <ul className="small">{res.results.map((d: any) => <li key={d.domain}><strong>{d.domain}</strong>: {d.result === 'unknown' ? 'unknown (not checked)' : d.result.replace(/_/g, ' ')} · checked {when(d.checked_at)} · {d.provider === 'none' ? 'no lookup service configured' : d.provider}</li>)}</ul>
          <p className="small muted">{res.note}</p>
        </div>
      ) : null}
      {a.node}
      <span className="small muted">{f.prefill ? 'We filled in the domain we found.' : ''}</span>
    </fieldset>
  );
}

function PaletteQ({ v, set, token, title, business }: { f: any; v: any; set: (v: unknown) => void; token: string; title: string; business: string }) {
  const [color, setColor] = useState('');
  const [pals, setPals] = useState<any[] | null>(null);
  const a = useAction();
  const chosen = v && typeof v === 'object' ? v : null;
  return (
    <fieldset className="option"><legend>{title}</legend>
      <div className="row nowrap">
        <Field label="A color word or hex (e.g. navy or #1F3A5F)"><input value={color} onChange={(e) => setColor(e.target.value)} /></Field>
        <button type="button" className="secondary" disabled={a.busy || !color.trim()} onClick={() => void a.run(async () => setPals((await post(`/api/lq/${token}/palette`, { color: color.trim() })).palettes))}>Show ideas</button>
      </div>
      {pals && !pals.length ? <p className="small">We didn't recognise that color. Try a common word or a hex code.</p> : null}
      <div className="lie-pals">
        {(pals ?? []).map((p) => (
          <div key={p.name} className={`lie-pal${chosen?.name === p.name ? ' on' : ''}`}>
            <div className="lie-swatch" style={{ background: p.background, color: p.text }} aria-hidden="true">
              <strong style={{ color: p.text }}>{business || 'Your business'}</strong>
              <span>Book a visit in minutes</span>
              <span className="lie-swbtn" style={{ background: p.accent, color: p.button_text }}>Request a quote</span>
            </div>
            <p className="small"><strong>{p.name}</strong></p>
            <ul className="small lie-checksum">{p.checks.map((c: any) => <li key={c.pair}>{c.pass ? '✓' : '✗'} {c.pair} ({Number(c.ratio).toFixed(1)}:1)</li>)}</ul>
            <button type="button" className={chosen?.name === p.name ? '' : 'secondary'} aria-pressed={chosen?.name === p.name} onClick={() => set({ name: p.name, accent: p.accent, background: p.background, text: p.text, button_text: p.button_text })}>{chosen?.name === p.name ? 'Chosen' : 'Use this'}</button>
          </div>
        ))}
      </div>
      {chosen ? <p className="small">Chosen: {chosen.name}</p> : null}
      <label className="check"><input type="checkbox" checked={v === NOT_SURE} onChange={(e) => set(e.target.checked ? NOT_SURE : null)} /> Not sure yet</label>
      {a.node}
    </fieldset>
  );
}
