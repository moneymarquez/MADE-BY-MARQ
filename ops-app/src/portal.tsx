import { StrictMode, useCallback, useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/fraunces/opsz.css';
import '@fontsource-variable/inter/index.css';
import './styles.css';
import { SignIn } from './signin';
import { LieQuestionnaire } from './lie-guest';
import { ApiError, Empty, Failure, Field, Loading, View, day, get, label, money, post, useAction, useHashRoute, useResource, type ApiFailure } from './lib';

// Client portal: a projection of the signed-in client's own company only
// (proposals to accept, payment links, onboarding items, released files),
// plus the public questionnaire at #/q/<token>, which needs no account.

function App() {
  const [route] = useHashRoute();
  const q = /^\/q\/([A-Za-z0-9_-]{20,100})$/.exec(route)?.[1];
  if (q) return <Questionnaire token={q} />;
  const lq = /^\/lq\/([A-Za-z0-9_-]{20,100})$/.exec(route)?.[1];
  if (lq) return <LieQuestionnaire token={lq} />;
  return <Portal />;
}

function Portal() {
  const [state, setState] = useState<'loading' | 'signin' | 'ready' | { failure: ApiFailure }>('loading');
  const check = useCallback(() => {
    get('/api/me').then(
      (me: { membership: { role: string } | null }) => {
        if (me.membership && me.membership.role !== 'client') window.location.replace('/');
        else setState('ready');
      },
      (e: unknown) => setState(e instanceof ApiError && e.failure.kind === 'unauthenticated' ? 'signin' : { failure: e instanceof ApiError ? e.failure : { kind: 'unavailable', message: 'Could not reach the server.' } }),
    );
  }, []);
  useEffect(check, [check]);
  if (state === 'loading') return <main id="main" className="center"><Loading label="Opening your portal" /></main>;
  if (state === 'signin') return <SignIn onDone={check} title="Client portal" identifierLabel="Email" />;
  if (typeof state === 'object') return <main id="main" className="center"><Failure failure={state.failure} retry={check} /></main>;
  return <Home />;
}

function Home() {
  const [r, reload] = useResource<any>('/api/portal');
  const a = useAction();
  return (
    <div className="portal">
      <a className="skip" href="#main">Skip to content</a>
      <header className="topbar">
        <span className="brand">Made by Marq</span>
        <button type="button" className="secondary" onClick={() => post('/api/auth/logout').finally(() => window.location.reload())}>Sign out</button>
      </header>
      <main id="main" tabIndex={-1}>
        <View r={r} retry={reload}>
          {(d) => (
            <>
              <h1>{d.client}</h1>
              {d.engagements.length === 0 ? <Empty title="Nothing to show yet.">We will let you know when there is something for you here.</Empty> : null}
              <div className="grid">
                {d.proposals.length ? (
                  <section className="card wide" aria-labelledby="p-prop">
                    <h2 id="p-prop">Proposals</h2>
                    {d.proposals.map((p: any) => Array.isArray(p.options) ? <OptionsProposal key={p.id} p={p} onDone={reload} /> : (
                      <article key={p.id} className="engagement">
                        <h3>Version {p.version} — {money(p.total_minor, p.currency)} <span className={`badge b-${p.status}`}>{label(p.status)}</span></h3>
                        <p className="prewrap">{p.scope}</p>
                        <ul>{(Array.isArray(p.lineItems) ? p.lineItems : []).map((li: any, i: number) => <li key={i}>{li.description} × {li.quantity} — {money(li.unitMinor * li.quantity, p.currency)}</li>)}</ul>
                        {Array.isArray(p.paymentPlan) && p.paymentPlan.length ? (
                          <>
                            <h4>Payment plan</h4>
                            <ul>{p.paymentPlan.map((s: any, i: number) => <li key={i}>{s.label}: {s.percent}%{s.dueDays ? `, due ${s.dueDays} days after you sign the agreement` : ''}</li>)}</ul>
                          </>
                        ) : null}
                        {p.expires_at ? <p className="small muted">Valid until {day(p.expires_at)}</p> : null}
                        {p.status !== 'accepted' ? (
                          <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/portal/proposals/${p.id}/accept`, { contentHash: p.content_hash }); reload(); }, 'Thank you — accepted. We will send the agreement next.')}>
                            Accept this proposal
                          </button>
                        ) : null}
                      </article>
                    ))}
                  </section>
                ) : null}
                {d.installments.length ? (
                  <section className="card" aria-labelledby="p-pay">
                    <h2 id="p-pay">Payments</h2>
                    <ul className="kv">
                      {d.installments.map((i: any) => (
                        <li key={i.id}>
                          <span>Payment {i.sequence} · {money(i.amount_minor, i.currency)} · due {day(i.due_at)}</span>
                          {i.payable ? (
                            <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { const r = await post<{ url: string }>(`/api/portal/installments/${i.id}/pay-link`, {}); window.location.assign(r.url); })}>Pay securely</button>
                          ) : <span className={`badge b-${i.status}`}>{label(i.status)}</span>}
                        </li>
                      ))}
                    </ul>
                    <p className="small muted">A payment shows as paid only after the payment provider confirms it.</p>
                  </section>
                ) : null}
                {d.onboarding.length ? (
                  <section className="card" aria-labelledby="p-onb">
                    <h2 id="p-onb">Getting started</h2>
                    <ul className="checklist">{d.onboarding.map((it: any) => <OnboardingItem key={it.id} it={it} onDone={reload} />)}</ul>
                  </section>
                ) : null}
                <section className="card" aria-labelledby="p-files">
                  <h2 id="p-files">Your files</h2>
                  {d.releases.length ? (
                    <ul className="kv">{d.releases.map((f: any) => <li key={f.id}><span>{f.title} (v{f.version})</span><a href={`/api/portal/files/${f.artifact_version_id}`} download>Download</a></li>)}</ul>
                  ) : <Empty title="No files have been released to you yet." />}
                </section>
              </div>
              {a.node}
            </>
          )}
        </View>
      </main>
    </div>
  );
}

/** A proposal with options (DEV-132): the client reads each option and picks
 *  one to accept. Totals are the server's; the browser sends only the
 *  option's key and the version hash it was shown. */
function OptionsProposal({ p, onDone }: { p: any; onDone: () => void }) {
  const a = useAction();
  const [choice, setChoice] = useState<string>('');
  const accepted = p.status === 'accepted';
  const picked = p.options.find((o: any) => o.key === choice);
  return (
    <article className="engagement" aria-labelledby={`prop-${p.id}`}>
      <h3 id={`prop-${p.id}`}>Version {p.version} <span className={`badge b-${p.status}`}>{label(p.status)}</span></h3>
      <p className="prewrap">{p.scope}</p>
      {p.options.map((o: any) => (
        <section key={o.key} className="card" aria-labelledby={`opt-${p.id}-${o.key}`}>
          <h4 id={`opt-${p.id}-${o.key}`}>{o.name} — {money(o.totalMinor, p.currency)}{accepted && p.accepted_option === o.key ? <> <span className="badge b-accepted">your choice</span></> : null}</h4>
          {o.summary ? <p>{o.summary}</p> : null}
          <ul>{o.lines.map((l: any, i: number) => <li key={i}>{l.name} × {l.quantity} — {money(l.amountMinor, p.currency)}</li>)}</ul>
          <p className="small">Payments: {o.installments.map((s: any) => `${s.label} ${money(s.amountMinor, p.currency)}${s.dueDays ? ` (${s.dueDays} days after you sign)` : ''}`).join(' · ')}</p>
        </section>
      ))}
      {p.expires_at ? <p className="small muted">Valid until {day(p.expires_at)}</p> : null}
      {!accepted ? (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); if (!picked) return; void a.run(async () => { await post(`/api/portal/proposals/${p.id}/accept`, { contentHash: p.content_hash, option: picked.key }); onDone(); }, `Thank you — you accepted ${picked.name}. We will send the agreement next.`); }}>
          <fieldset>
            <legend>Choose one option to accept</legend>
            {p.options.map((o: any) => (
              <label key={o.key} className="check"><input type="radio" name={`choice-${p.id}`} value={o.key} checked={choice === o.key} onChange={() => setChoice(o.key)} /> {o.name} ({money(o.totalMinor, p.currency)})</label>
            ))}
          </fieldset>
          <button type="submit" disabled={a.busy || !picked}>{picked ? `Accept ${picked.name}` : 'Choose an option to accept'}</button>
        </form>
      ) : null}
      {a.node}
    </article>
  );
}

function OnboardingItem({ it, onDone }: { it: any; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const a = useAction();
  const closed = it.status === 'accepted' || it.status === 'waived';
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => {
      let payload: { filename: string; mime: string; base64: string } | null = null;
      if (file) {
        if (file.size > 5 * 1024 * 1024) throw new ApiError({ kind: 'invalid', message: 'Files must be 5 MB or smaller.' });
        const buf = new Uint8Array(await file.arrayBuffer());
        let bin = '';
        for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        payload = { filename: file.name, mime: file.type, base64: btoa(bin) };
      }
      await post(`/api/portal/onboarding-items/${it.id}`, { note: note || undefined, file: payload });
      onDone();
    }, 'Sent. We will review it.');
  };
  return (
    <li>
      <strong>{it.title}</strong> <span className={`badge b-${it.status}`}>{label(it.status)}</span>
      {it.note ? <p className="small">{it.note}</p> : null}
      {!closed ? (
        <form className="stack" onSubmit={submit}>
          <Field label="Note"><textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <Field label="File (PDF, PNG, JPEG or text)"><input type="file" accept="application/pdf,image/png,image/jpeg,text/plain" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
          <button type="submit" disabled={a.busy || (!note && !file)}>Send</button>
        </form>
      ) : null}
      {a.node}
    </li>
  );
}

// ── Questionnaire (public, token-scoped) ────────────────────────────────
interface Q { key: string; prompt: string; type: 'text' | 'long' | 'number' | 'choice' | 'contact'; options?: string[]; required?: boolean; category?: string }

function Questionnaire({ token }: { token: string }) {
  const [r, reload] = useResource<{ questions: Q[]; answers: Record<string, string>; status: string; expiresAt: string }>(`/api/q/${token}`);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const a = useAction();
  useEffect(() => { if (r.state === 'ready') setAnswers(r.data.answers ?? {}); }, [r]);
  // Autosave a moment after typing stops; the server keeps only known questions.
  useEffect(() => {
    if (r.state !== 'ready' || r.data.status !== 'draft' || done) return;
    const t = setTimeout(() => {
      post(`/api/q/${token}/autosave`, { answers }).then(() => setSaved(new Date().toLocaleTimeString()), () => setSaved(null));
    }, 1200);
    return () => clearTimeout(t);
  }, [answers, r, token, done]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => { await post(`/api/q/${token}/submit`, { answers }); setDone(true); });
  };
  return (
    <main id="main" className="center narrow">
      <p className="brand">Made by Marq</p>
      <h1>Business questionnaire</h1>
      <View r={r} retry={reload} loading="Loading your questionnaire">
        {(d) => done || d.status === 'submitted' ? (
          <div className="note ok" role="status"><p className="state-title">Thank you — your answers are in.</p><p>We will review them before we meet. You can close this page.</p></div>
        ) : (
          <form onSubmit={submit} className="stack">
            <p className="muted small">Your answers save automatically{saved ? ` (last saved ${saved})` : ''}. This link expires {day(d.expiresAt)}.</p>
            {d.questions.map((q) => (
              <Field key={q.key} label={`${q.prompt}${q.required ? ' (required)' : ''}`}>
                {q.type === 'long' ? <textarea rows={4} required={q.required} value={answers[q.key] ?? ''} onChange={(e) => setAnswers({ ...answers, [q.key]: e.target.value })} />
                  : q.type === 'choice' ? (
                    <select required={q.required} value={answers[q.key] ?? ''} onChange={(e) => setAnswers({ ...answers, [q.key]: e.target.value })}>
                      <option value="">Choose…</option>
                      {(q.options ?? []).map((o) => <option key={o}>{o}</option>)}
                    </select>
                  ) : <input type={q.type === 'number' ? 'number' : 'text'} required={q.required} value={answers[q.key] ?? ''} onChange={(e) => setAnswers({ ...answers, [q.key]: e.target.value })} />}
              </Field>
            ))}
            <button type="submit" disabled={a.busy}>{a.busy ? 'Sending…' : 'Submit answers'}</button>
          </form>
        )}
      </View>
      {a.node}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
