import { useState, type FormEvent } from 'react';
import { ApiError, Dialog, Field, View, day, label, post, put, useAction, useAsk, useResource, when } from '../lib';
import { Pill } from './ui';
import { nameOf } from './People';

// §13 Human onboarding. Owner side: the pipeline and the review. Person
// side (MyOnboarding): paperwork status, the resumable profile, the
// adaptive role assessment, corrections, role training and the welcome
// walkthrough. Every step is saved on the server; nothing advances in the
// browser alone.

const TRACKS = ['sales', 'design', 'development', 'marketing', 'operations'];
const STAGE_ORDER = ['paperwork', 'profile', 'assessment', 'submitted', 'corrections', 'training', 'active', 'declined', 'offboarded'];
const STAGE_TITLE: Record<string, string> = {
  paperwork: 'Paperwork', profile: 'Profile', assessment: 'Role assessment', submitted: 'Ready for your review', corrections: 'Corrections requested',
  training: 'Role training', active: 'Active', declined: 'Declined', offboarded: 'Offboarded',
};

export function OnboardingTab({ canDecide, selfId }: { canDecide: boolean; selfId: string }) {
  const [r, reload] = useResource<any>('/api/team/onboarding');
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <View r={r} retry={reload}>
        {(d) => {
          const inFlight = d.people.filter((p: any) => !['active', 'offboarded', 'declined'].includes(p.stage));
          return (
            <section className="tm-card" aria-labelledby="tm-ob-h">
              <h2 id="tm-ob-h">Onboarding pipeline</h2>
              <p className="tm-sub">Private invitation → account and authenticator → paperwork → profile → role assessment → your review → role training → scoped access.</p>
              {inFlight.length === 0 && d.invitations.length === 0 ? <p className="tm-sub">Nobody is onboarding right now. Use Invite on the People tab to start.</p> : null}
              <div className="tm-stage-list">
                {d.invitations.length ? (
                  <div>
                    <h3>Invited, not joined yet</h3>
                    <ul className="tm-kv" style={{ marginTop: 8 }}>{d.invitations.map((i: any) => <li key={i.id}><span>{i.email}{i.track ? ` · ${i.track}` : ''}</span><span>expires {when(i.expires_at)}</span></li>)}</ul>
                  </div>
                ) : null}
                {STAGE_ORDER.filter((s) => inFlight.some((p: any) => p.stage === s)).map((s) => (
                  <div key={s}>
                    <h3>{STAGE_TITLE[s]}</h3>
                    <ul className="tm-people" style={{ marginTop: 8 }}>
                      {inFlight.filter((p: any) => p.stage === s).map((p: any) => (
                        <li key={p.id}>
                          <button type="button" className="tm-person-row" aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? null : p.id)}>
                            <span className="tm-avatar" aria-hidden="true">{nameOf(p).slice(0, 1).toUpperCase()}</span>
                            <span><span className="tm-person-name">{nameOf(p)}</span><span className="tm-person-meta" style={{ display: 'block' }}>{p.track ?? 'no track yet'} · paperwork {p.documents.done}/{p.documents.total} · updated {day(p.updatedAt)}</span></span>
                            <span className="tm-row" style={{ gap: 8 }}><Pill v={p.stage} /><span className="tm-chev" aria-hidden="true">›</span></span>
                          </button>
                          {open === p.id ? <Review id={p.id} name={nameOf(p)} canDecide={canDecide && p.id !== selfId} onChanged={reload} /> : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </section>
          );
        }}
      </View>
      <section className="tm-card" aria-labelledby="tm-my-ob">
        <h2 id="tm-my-ob">Your onboarding</h2>
        <MyOnboarding embedded />
      </section>
    </>
  );
}

function Review({ id, name, canDecide, onChanged }: { id: string; name: string; canDecide: boolean; onChanged: () => void }) {
  const [r, reload] = useResource<any>(`/api/team/onboarding/${id}`);
  const a = useAction();
  const q = useAsk();
  const [doc, setDoc] = useState<any | null>(null);
  const done = () => { reload(); onChanged(); };
  const decide = async (decision: 'approve' | 'corrections' | 'decline', version: number) => {
    const text = { approve: `Approve ${name}`, corrections: `Ask ${name} for corrections`, decline: `Decline ${name}` }[decision];
    const v = await q.ask({
      title: text,
      body: decision === 'approve' ? 'Their account becomes active for role training. Dialing and scoped work stay off until you activate them after training.'
        : decision === 'decline' ? 'Their access ends now and they are signed out.' : 'They can edit their answers and submit again.',
      fields: decision === 'approve' ? [{ name: 'note', label: 'Note to them (optional)', type: 'textarea' }] : [{ name: 'note', label: decision === 'decline' ? 'Reason' : 'What needs to change', type: 'textarea', required: true }],
      confirmLabel: decision === 'approve' ? 'Approve' : decision === 'decline' ? 'Decline' : 'Send back', danger: decision === 'decline',
    });
    if (v) await a.run(async () => { await post(`/api/team/onboarding/${id}/decision`, { decision, note: (v.note as string) || null, expectedVersion: version }); done(); }, decision === 'approve' ? 'Approved. Role training is next.' : decision === 'decline' ? 'Declined; access ended.' : 'Sent back for corrections.');
  };
  return (
    <div className="tm-person-body">
      <View r={r} retry={reload}>
        {(d) => (
          <>
            <section className="tm-section" aria-labelledby={`rv-doc-${id}`}>
              <h3 id={`rv-doc-${id}`}>Paperwork</h3>
              {d.documents.length ? (
                <ul className="tm-kv">{d.documents.map((x: any) => (
                  <li key={x.id}><span>{x.title}{x.provider_ref ? ` · ${x.provider_ref}` : ''}</span><span className="tm-row"><Pill v={x.status} />{canDecide && x.status !== 'signed' && x.status !== 'waived' ? <button type="button" className="tm-btn secondary" style={{ minHeight: 36 }} onClick={() => setDoc(x)}>Record</button> : null}</span></li>
                ))}</ul>
              ) : <p className="tm-sub" style={{ marginTop: 0 }}>No paperwork required.</p>}
            </section>
            <section className="tm-section" aria-labelledby={`rv-pr-${id}`}>
              <h3 id={`rv-pr-${id}`}>Profile</h3>
              <ul className="tm-kv">
                <li><span>Preferred name</span><span>{d.profile.preferredName ?? '—'}</span></li>
                <li><span>Time zone</span><span>{d.profile.timezone ?? 'Not given yet'}</span></li>
                <li><span>Hours per week</span><span>{d.profile.hoursPerWeek ?? '—'}</span></li>
                <li><span>Role track</span><span>{d.track ?? 'Not set'}</span></li>
              </ul>
              {canDecide && !['active', 'declined', 'offboarded'].includes(d.stage) ? (
                <Field label="Set role track">
                  <select value={d.track ?? ''} disabled={a.busy} onChange={(e) => { const track = e.target.value; if (track) void a.run(async () => { await post(`/api/team/onboarding/${id}/track`, { track }); done(); }, 'Role track saved.'); }}>
                    <option value="">Choose…</option>{TRACKS.map((t) => <option key={t} value={t}>{label(t)}</option>)}
                  </select>
                </Field>
              ) : null}
            </section>
            <section className="tm-section span" aria-labelledby={`rv-as-${id}`}>
              <h3 id={`rv-as-${id}`}>Role assessment</h3>
              {d.questions.length ? <ul className="tm-kv">{d.questions.map((qq: any) => <li key={qq.key}><span>{qq.prompt}</span><span>{fmt(d.answers[qq.key])}</span></li>)}</ul> : <p className="tm-sub" style={{ marginTop: 0 }}>Set a role track first.</p>}
              {d.submittedAt ? <p className="tm-sub">Submitted {when(d.submittedAt)}.</p> : null}
            </section>
            {d.stage === 'training' || d.stage === 'active' ? (
              <section className="tm-section span" aria-labelledby={`rv-tr-${id}`}>
                <h3 id={`rv-tr-${id}`}>Role training</h3>
                <ul className="tm-steps">{d.training.map((t: any) => (
                  <li key={t.key}><span className={`tm-tick ${t.doneAt ? 'done' : ''}`} aria-hidden="true">{t.doneAt ? '✓' : ''}</span>
                    <span>{t.title}{t.who === 'owner' && canDecide ? <> <button type="button" className="tm-btn secondary" style={{ minHeight: 36, marginLeft: 8 }} disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/team/onboarding/${id}/certify`, { key: t.key, done: !t.doneAt }); done(); })}>{t.doneAt ? 'Undo certification' : 'Certify'}</button></> : null}<span className="sr-only">{t.doneAt ? ' (done)' : ' (not yet)'}</span></span></li>
                ))}</ul>
              </section>
            ) : null}
            {canDecide ? (
              <div className="tm-row span">
                {d.stage === 'submitted' ? <>
                  <button type="button" className="tm-btn" disabled={a.busy} onClick={() => void decide('approve', d.version)}>Approve</button>
                  <button type="button" className="tm-btn secondary" disabled={a.busy} onClick={() => void decide('corrections', d.version)}>Request corrections</button>
                </> : null}
                {d.stage === 'training' ? <button type="button" className="tm-btn" disabled={a.busy || !d.trainingComplete} onClick={() => void (async () => { if (await q.ask({ title: `Activate ${name}`, body: 'Their scoped access starts now. A sales rep gets the basic calling permissions unless you already set others.', confirmLabel: 'Activate' })) await a.run(async () => { await post(`/api/team/onboarding/${id}/activate`, {}); done(); }, 'Activated.'); })()}>Activate scoped access</button> : null}
                {!['active', 'declined', 'offboarded'].includes(d.stage) ? <button type="button" className="tm-btn danger" disabled={a.busy} onClick={() => void decide('decline', d.version)}>Decline</button> : null}
              </div>
            ) : null}
            {doc ? <RecordDocument doc={doc} onClose={() => setDoc(null)} onDone={() => { setDoc(null); done(); }} /> : null}
            {a.node}
            {q.node}
          </>
        )}
      </View>
    </div>
  );
}

const fmt = (v: unknown) => (v === undefined || v === null || v === '' ? '—' : Array.isArray(v) ? v.join(', ') : String(v));

function RecordDocument({ doc, onClose, onDone }: { doc: any; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ status: 'signed', providerRef: doc.provider_ref ?? '', note: '' });
  const a = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => { await post(`/api/team/documents/${doc.id}`, { status: f.status, providerRef: f.providerRef || null, note: f.note || null }); onDone(); });
  };
  return (
    <Dialog open title={`Record: ${doc.title}`} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <p>Prepare and send the document from DocuSeal yourself; this app does not send it. Record what you verified there.</p>
        <Field label="Status"><select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="prepared">Prepared in DocuSeal</option><option value="signed">Signed (verified in DocuSeal)</option><option value="waived">Not needed</option></select></Field>
        <Field label="DocuSeal submission number or name" hint="A reference only, never a signing link."><input value={f.providerRef} onChange={(e) => setF({ ...f, providerRef: e.target.value })} /></Field>
        {f.status === 'waived' ? <Field label="Why it is not needed"><textarea required rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field> : null}
        <div className="row wrap"><button type="submit" disabled={a.busy}>Save</button><button type="button" className="secondary" onClick={onClose}>Cancel</button></div>
        {a.node}
      </form>
    </Dialog>
  );
}

// ── The person's own onboarding ──────────────────────────────────────────

const DAYS = [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday']] as const;
const zones = (): string[] => { try { return (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf('timeZone'); } catch { return ['America/Denver', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'UTC']; } };

/** Mount this for a person waiting for review (the shell's "Waiting for
 *  owner review" gate) and in Team → Onboarding. */
export function MyOnboarding({ embedded = false }: { embedded?: boolean }) {
  const [r, reload] = useResource<any>('/api/team/onboarding/me');
  return (
    <div className={embedded ? '' : 'tm'}>
      <View r={r} retry={reload} loading="Loading your onboarding">{(d) => <MySteps d={d} reload={reload} />}</View>
    </div>
  );
}

function MySteps({ d, reload }: { d: any; reload: () => void }) {
  const steps = ['paperwork', 'profile', 'assessment', 'submitted', 'training', 'active'];
  const at = d.stage === 'corrections' ? steps.indexOf('assessment') : steps.indexOf(d.stage);
  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <ol className="tm-steps" aria-label="Your onboarding steps">
        {steps.map((s, i) => {
          // A step before the current one is done, except Role training: it
          // is done only when every training item is. Someone who was already
          // active when onboarding started (the owner, early members) is at
          // "active" with training unfinished; ticking it by position would
          // contradict the checklist below.
          const unfinished = s === 'training' && i < at && !d.trainingComplete;
          const done = i < at && !unfinished;
          return <li key={s} aria-current={i === at ? 'step' : undefined}><span className={`tm-tick ${done ? 'done' : ''}`} aria-hidden="true">{done ? '✓' : ''}</span><span>{STAGE_TITLE[s === 'submitted' ? 'submitted' : s] === 'Ready for your review' ? 'Owner review' : STAGE_TITLE[s]}{done ? <span className="sr-only"> (done)</span> : unfinished ? <strong> · to finish</strong> : i === at ? <strong> · now</strong> : null}</span></li>;
        })}
      </ol>
      {d.stage === 'paperwork' ? (
        <div>
          <h3>Paperwork</h3>
          <p className="tm-sub">The owner sends these from DocuSeal. Sign them there; this page updates once the owner has verified each one.</p>
          <ul className="tm-kv" style={{ marginTop: 8 }}>{d.documents.map((x: any) => <li key={x.id}><span>{x.title}</span><span><Pill v={x.status} /></span></li>)}</ul>
        </div>
      ) : null}
      {d.stage === 'profile' || d.stage === 'assessment' || d.stage === 'corrections' ? <ProfileForm d={d} reload={reload} /> : null}
      {d.stage === 'assessment' || d.stage === 'corrections' ? <Assessment d={d} reload={reload} /> : null}
      {d.stage === 'submitted' ? <p className="tm-note">Thank you. The owner is reviewing your answers; you will see the next step here.</p> : null}
      {d.stage === 'training' || d.stage === 'active' ? <Training d={d} reload={reload} /> : null}
      {d.stage === 'active' ? <Welcome d={d} /> : null}
    </div>
  );
}

function ProfileForm({ d, reload }: { d: any; reload: () => void }) {
  const [f, setF] = useState(() => ({ preferredName: d.profile.preferredName ?? '', timezone: d.profile.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, hoursPerWeek: d.profile.hoursPerWeek ?? '', availability: (d.profile.availability ?? {}) as Record<string, string[]> }));
  const a = useAction();
  const save = (finish: boolean) => void a.run(async () => {
    await put('/api/team/onboarding/me/profile', { expectedVersion: d.version, finish, preferredName: f.preferredName, timezone: f.timezone, availability: f.availability, hoursPerWeek: f.hoursPerWeek === '' ? null : Number(f.hoursPerWeek) });
    reload();
  }, finish ? 'Profile saved. Next: a few questions about your role.' : 'Saved. You can come back and finish later.');
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); save(d.stage === 'profile'); }} aria-labelledby="my-prof-h">
      <h3 id="my-prof-h">Your profile</h3>
      <Field label="Preferred name"><input value={f.preferredName} maxLength={60} onChange={(e) => setF({ ...f, preferredName: e.target.value })} /></Field>
      <Field label="Time zone"><select value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })}>{zones().map((z) => <option key={z}>{z}</option>)}</select></Field>
      <Field label="Hours per week (optional)"><input type="number" min={1} max={80} value={f.hoursPerWeek} onChange={(e) => setF({ ...f, hoursPerWeek: e.target.value })} /></Field>
      <fieldset className="tm-fieldset">
        <legend>When can you work? (for example 09:00-17:00; leave a day empty if not)</legend>
        {DAYS.map(([k, l]) => (
          <Field key={k} label={l}><input value={(f.availability[k] ?? []).join(', ')} placeholder="09:00-17:00" onChange={(e) => { const v = e.target.value.split(',').map((x) => x.trim()).filter(Boolean); const next = { ...f.availability }; if (v.length) next[k] = v; else delete next[k]; setF({ ...f, availability: next }); }} /></Field>
        ))}
      </fieldset>
      <div className="row wrap">
        {d.stage === 'profile' ? <button type="submit" disabled={a.busy}>Save and continue</button> : null}
        <button type="button" className="secondary" disabled={a.busy} onClick={() => save(false)}>Save for later</button>
      </div>
      {a.node}
    </form>
  );
}

function Assessment({ d, reload }: { d: any; reload: () => void }) {
  const [answers, setAnswers] = useState<Record<string, unknown>>(d.answers ?? {});
  const [questions, setQuestions] = useState<any[]>(d.questions);
  const a = useAction();
  const send = (submit: boolean) => void a.run(async () => {
    const r = await put('/api/team/onboarding/me/assessment', { expectedVersion: d.version, submit, answers });
    setQuestions(r.questions);
    reload();
  }, submit ? 'Submitted for the owner’s review.' : 'Saved.');
  const set = (k: string, v: unknown) => setAnswers({ ...answers, [k]: v });
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); send(true); }} aria-labelledby="my-as-h">
      <h3 id="my-as-h">About your role</h3>
      {d.reviewNote && d.stage === 'corrections' ? <p className="tm-note">The owner asked: {d.reviewNote}</p> : null}
      {!d.track ? <p className="tm-note">The owner has not chosen your role track yet. Ask them to set it.</p> : null}
      {questions.map((q) => (
        q.type === 'multi' ? (
          <fieldset key={q.key} className="tm-fieldset"><legend>{q.prompt}{q.required ? ' (required)' : ''}</legend>
            {q.options.map((o: string) => { const cur = (answers[q.key] as string[] | undefined) ?? []; return <label key={o} className="tm-check"><input type="checkbox" checked={cur.includes(o)} onChange={(e) => set(q.key, e.target.checked ? [...cur, o] : cur.filter((x) => x !== o))} /> {o}</label>; })}
          </fieldset>
        ) : q.type === 'choice' ? (
          <fieldset key={q.key} className="tm-fieldset"><legend>{q.prompt}{q.required ? ' (required)' : ''}</legend>
            {q.options.map((o: string) => <label key={o} className="tm-check"><input type="radio" name={q.key} checked={answers[q.key] === o} onChange={() => { set(q.key, o); }} /> {o}</label>)}
          </fieldset>
        ) : (
          <Field key={q.key} label={`${q.prompt}${q.required ? ' (required)' : ''}`} hint={q.hint}>
            {q.type === 'long' ? <textarea rows={4} value={(answers[q.key] as string) ?? ''} onChange={(e) => set(q.key, e.target.value)} />
              : <input type={q.type === 'number' ? 'number' : q.type === 'url' ? 'url' : 'text'} value={(answers[q.key] as string) ?? ''} onChange={(e) => set(q.key, q.type === 'number' ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value)} />}
          </Field>
        )
      ))}
      <p className="tm-sub">Some questions appear only after an earlier answer makes them relevant. Save to see them.</p>
      <div className="row wrap"><button type="button" className="secondary" disabled={a.busy} onClick={() => send(false)}>Save</button><button type="submit" disabled={a.busy || !d.track}>Submit for review</button></div>
      {a.node}
    </form>
  );
}

function Training({ d, reload }: { d: any; reload: () => void }) {
  const a = useAction();
  return (
    <div>
      <h3>Role training</h3>
      <p className="tm-sub">Mark each item when you have finished it. The owner certifies the practical. Your scoped access starts once the owner activates it.</p>
      <ul className="tm-steps" style={{ marginTop: 8 }}>
        {d.training.map((t: any) => (
          <li key={t.key}><span className={`tm-tick ${t.doneAt ? 'done' : ''}`} aria-hidden="true">{t.doneAt ? '✓' : ''}</span>
            <span>{t.title}{t.doneAt ? <span className="sr-only"> (done)</span> : t.who === 'self'
              ? <> <button type="button" className="tm-btn secondary" style={{ minHeight: 36, marginLeft: 8 }} disabled={a.busy} onClick={() => void a.run(async () => { await post('/api/team/onboarding/me/training', { key: t.key }); reload(); })}>Mark done</button></>
              : <span className="tm-muted"> · the owner certifies this</span>}</span></li>
        ))}
      </ul>
      <p className="tm-sub"><a href="/app/team/academy">Open the Academy</a></p>
      {a.node}
    </div>
  );
}

const WELCOME: Record<string, { title: string; body: string }> = {
  install: { title: 'Add Made by Marq to your home screen', body: 'On iPhone: Safari → Share → Add to Home Screen. On a computer: the install icon in the address bar.' },
  walkthrough: { title: 'A one-minute tour', body: 'The menu has five tabs: Home, Leads, Clients, Marketing and Admin. The black bot icon opens the AI workspace. Your profile holds settings and integrations.' },
  how_it_works: { title: 'How Made by Marq works', body: 'Clients only ever see Made by Marq. Anything a client will see goes to the owner first. Keep notes and messages inside the app.' },
  start_here: { title: 'Start here', body: 'Read your role SOP in the Academy, then open your assigned work from the Overview.' },
};

/** Welcome walkthrough. A step counts only after the server saved it; a
 *  failed load or save shows the error and keeps the step open (never a
 *  false "all done"). */
export function Welcome({ d }: { d: any }) {
  const [steps, setSteps] = useState<Array<{ step: string; status: string | null }>>(d.welcome);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const next = steps.find((s) => !s.status);
  const record = async (status: 'done' | 'skipped') => {
    if (!next) return;
    setBusy(true); setError(null);
    try {
      const r = await post<{ welcome: typeof steps; complete: boolean }>('/api/team/onboarding/me/welcome', { step: next.step, status });
      setSteps(r.welcome);
    } catch (e) {
      setError(e instanceof ApiError ? e.failure.message : 'Could not save. Try again.');
    } finally { setBusy(false); }
  };
  if (!next) return <p className="tm-note ok" role="status">Welcome complete.</p>;
  const w = WELCOME[next.step]!;
  return (
    <div aria-labelledby="tm-welcome-h">
      <p className="tm-small tm-muted">Welcome · step {steps.indexOf(next) + 1} of {steps.length}</p>
      <h3 id="tm-welcome-h">{w.title}</h3>
      <p className="tm-sub">{w.body}</p>
      {error ? <p className="note err" role="alert">{error}</p> : null}
      <div className="tm-row" style={{ marginTop: 12 }}>
        <button type="button" className="tm-btn" disabled={busy} onClick={() => void record('done')}>Done</button>
        <button type="button" className="tm-btn secondary" disabled={busy} onClick={() => void record('skipped')}>Skip for now</button>
      </div>
    </div>
  );
}

