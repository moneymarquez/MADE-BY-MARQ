import { StrictMode, useCallback, useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/fraunces/opsz.css';
import '@fontsource-variable/inter/index.css';
import './styles.css';
import { SignIn } from './signin';
import { LieQuestionnaire } from './lie-guest';
import { PortalFrame, type PortalTab } from './portal-home';
import { ApiError, Failure, Field, Loading, View, day, get, label, money, post, useAction, useHashRoute, useResource, type ApiFailure } from './lib';

// Client portal: a projection of the signed-in client's own company only, in four tabs (portal-home.tsx)
// (proposals to accept, payment links, onboarding items, released files),
// plus the public questionnaire at #/q/<token>, which needs no account.

function App() {
  const [route] = useHashRoute();
  const q = /^\/q\/([A-Za-z0-9_-]{20,100})$/.exec(route)?.[1];
  if (q) return <OldQuestionnaireLink token={q} />;
  const lq = /^\/lq\/([A-Za-z0-9_-]{20,100})$/.exec(route)?.[1];
  if (lq) return <LieQuestionnaire token={lq} />;
  return <Portal route={route} />;
}

// #/ Overview, #/project, #/results, #/billing, #/support; the owner's
// read-only "View as client" is #/view/<clientId>[/<tab>]. The addresses
// before interface v3 (#/progress, #/numbers, #/help) open the same tabs.
const OLD_TABS: Record<string, PortalTab> = { progress: 'project', numbers: 'results', help: 'support' };
const tabOf = (t: string | undefined): PortalTab => (t ? OLD_TABS[t] ?? t as PortalTab : 'home');
const parseRoute = (route: string): { tab: PortalTab; viewAs: string | null; base: string } => {
  const m = /^\/view\/([0-9a-f-]{36})(?:\/(project|results|billing|support|progress|numbers|help))?$/i.exec(route);
  if (m) return { viewAs: m[1]!, tab: tabOf(m[2]), base: `/view/${m[1]}` };
  const t = /^\/(project|results|billing|support|progress|numbers|help)$/.exec(route)?.[1];
  return { viewAs: null, tab: tabOf(t), base: '' };
};

function Portal({ route }: { route: string }) {
  const { tab, viewAs, base } = parseRoute(route);
  const [state, setState] = useState<'loading' | 'signin' | 'ready' | { failure: ApiFailure }>('loading');
  const check = useCallback(() => {
    get('/api/me').then(
      (me: { membership: { role: string } | null }) => {
        // The owner may open the read-only client view; any other team member goes back to the app.
        if (me.membership && me.membership.role !== 'client' && !(me.membership.role === 'owner' && viewAs)) window.location.replace('/');
        else setState('ready');
      },
      (e: unknown) => setState(e instanceof ApiError && e.failure.kind === 'unauthenticated' ? 'signin' : { failure: e instanceof ApiError ? e.failure : { kind: 'unavailable', message: 'Could not reach the server.' } }),
    );
  }, [viewAs]);
  useEffect(check, [check]);
  if (state === 'loading') return <main id="main" className="center"><Loading label="Opening your portal" /></main>;
  if (state === 'signin') return <SignIn onDone={check} title="Client portal" identifierLabel="Email" />;
  if (typeof state === 'object') return <main id="main" className="center"><Failure failure={state.failure} retry={check} /></main>;
  return <PortalFrame tab={tab} base={base} viewAs={viewAs} billing={viewAs ? null : <Commercial part="billing" />} setup={viewAs ? null : <Commercial part="setup" />} />;
}

/** Proposals, payments and getting-started items (the original portal),
 *  for the signed-in client only: proposals and payments on the Billing tab,
 *  getting-started items on My project. */
function Commercial({ part }: { part: 'billing' | 'setup' }) {
  const [r, reload] = useResource<any>('/api/portal');
  const a = useAction();
  return (
    <View r={r} retry={reload}>
      {(d) => (
        <>
          <div className="grid">
            {part === 'billing' && !d.proposals.length && !d.installments.length ? <section className="card wide"><p>No proposals or payments yet. When your team sends a proposal, it appears here.</p></section> : null}
            {part === 'billing' && d.proposals.length ? (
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
            {part === 'billing' && d.installments.length ? (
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
            {part === 'setup' && d.onboarding.length ? (
              <section className="card" aria-labelledby="p-onb">
                <h2 id="p-onb">Getting started</h2>
                <ul className="checklist">{d.onboarding.map((it: any) => <OnboardingItem key={it.id} it={it} onDone={reload} />)}</ul>
              </section>
            ) : null}
          </div>
          {a.node}
        </>
      )}
    </View>
  );
}

/** A proposal with options (DEV-132): the client reads each option and picks
 *  one to accept. Totals are the server's; the browser sends only the
 *  option's key and the version hash it was shown. */
/** One proposal line as the client sees it: price, any discount, the fee
 *  type, and the package's deliverables, exclusions, turnaround and revisions. */
function PortalLine({ l, currency }: { l: any; currency: string }) {
  const t0 = l.terms;
  const t = t0 && (t0.summary || t0.deliverables?.length || t0.exclusions?.length || t0.turnaroundMinDays != null || t0.revisionRounds != null) ? t0 : null;
  const per = l.feeType === 'recurring' ? ` a ${l.interval ?? 'month'}` : l.feeType === 'setup' ? ' setup' : '';
  return (
    <li>
      {l.name} × {l.quantity} — {money(l.amountMinor, currency)}{per}{l.discountMinor ? <span className="small"> (includes a {money(l.discountMinor, currency)} discount)</span> : null}
      {t ? (
        <details>
          <summary>What’s included</summary>
          {t.summary ? <p className="small">{t.summary}</p> : null}
          {t.deliverables?.length ? <><p className="small"><strong>Included</strong></p><ul className="small">{t.deliverables.map((x: string) => <li key={x}>{x}</li>)}</ul></> : null}
          {t.exclusions?.length ? <><p className="small"><strong>Not included</strong></p><ul className="small">{t.exclusions.map((x: string) => <li key={x}>{x}</li>)}</ul></> : null}
          {t.turnaroundMinDays != null ? <p className="small">Turnaround: {t.turnaroundMinDays}{t.turnaroundMaxDays != null && t.turnaroundMaxDays !== t.turnaroundMinDays ? `–${t.turnaroundMaxDays}` : ''} days</p> : null}
          {t.revisionRounds != null ? <p className="small">Revisions: {t.revisionRounds} round{t.revisionRounds === 1 ? '' : 's'}</p> : null}
        </details>
      ) : null}
    </li>
  );
}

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
          <ul>{o.lines.map((l: any, i: number) => <PortalLine key={i} l={l} currency={p.currency} />)}</ul>
          {o.recurring?.length ? <p className="small">Then {o.recurring.map((r: any) => `${money(r.amountMinor, p.currency)} a ${r.interval}`).join(' and ')}, billed separately once your project is live.</p> : null}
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

// ── Questionnaire links made before the one-question-at-a-time page ─────
// Older links point at portal.html#/q/<token>; the same token opens the new
// page (questionnaire.html), so nothing the client already typed is lost.
function OldQuestionnaireLink({ token }: { token: string }) {
  useEffect(() => { window.location.replace(`/questionnaire.html#/q/${token}`); }, [token]);
  return <main className="portal"><p>Opening your questionnaire…</p></main>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
