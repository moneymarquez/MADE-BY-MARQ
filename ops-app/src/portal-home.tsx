import { useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, Field, View, day, label, money, post, useAction, useResource, when } from './lib';
import wordmarkUrl from './ui/assets/wordmark-charcoal.png';
import './portal-home.css';
import { Tour } from './ui/tour';
import { openTour } from './ui/tour-open';

// Client portal (§10; interface v3): Overview, My project, Results, Billing
// and Support (formerly Home, Progress, Numbers and Help; the old addresses
// still open the same tab), with a bottom tab
// bar on phones. Everything comes from /api/portal/v2, which is scoped to
// the signed-in client's own company; the owner can open the same screens
// read-only with "View as client" (#/view/<clientId>). Numbers show only
// verified records, otherwise "Not available".

export type PortalTab = 'home' | 'project' | 'results' | 'billing' | 'support';
const TABS: Array<[PortalTab, string]> = [['home', 'Overview'], ['project', 'My project'], ['results', 'Results'], ['billing', 'Billing'], ['support', 'Support']];

const toBase64 = async (file: File) => {
  if (file.size > 5 * 1024 * 1024) throw new ApiError({ kind: 'invalid', message: 'Files must be 5 MB or smaller.' });
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  const filename = file.name.replace(/[^\w.-]+/g, '-').slice(-120) || 'file';
  return { filename, mime: file.type, base64: btoa(bin) };
};

export function PortalFrame({ tab, base, viewAs, billing, setup }: { tab: PortalTab; base: string; viewAs: string | null; billing: ReactNode; setup: ReactNode }) {
  const [period, setPeriod] = useState('30');
  const q = new URLSearchParams({ period, ...(viewAs ? { as: viewAs } : {}) });
  const [r, reload] = useResource<any>(`/api/portal/v2?${q.toString()}`);
  const asQ = viewAs ? `?as=${viewAs}` : '';
  return (
    <div className="pv">
      <a className="pv-skip" href="#main">Skip to content</a>
      <header className="pv-top">
        <img src={wordmarkUrl} width={640} height={148} alt="Made by Marq" className="pv-logo" />
        {viewAs
          ? <a className="pv-btn secondary" href={`/app/outreach/client/${viewAs}`}>Back to the CRM</a>
          : <span className="pv-row">
            <button type="button" className="pv-btn secondary" onClick={openTour}>Guide</button>
            <button type="button" className="pv-btn secondary" onClick={() => post('/api/auth/logout').finally(() => window.location.reload())}>Sign out</button>
          </span>}
      </header>
      {viewAs ? <p className="pv-viewas" role="status">Viewing as the client. Read-only: nothing you do here is sent or saved.</p> : null}
      <nav className="pv-tabs" aria-label="Portal sections">
        {TABS.map(([k, l]) => <a key={k} href={`#${base}${k === 'home' ? '' : `/${k}`}`} aria-current={tab === k ? 'page' : undefined}><TabIcon k={k} /><span>{l}</span></a>)}
      </nav>
      <main id="main" tabIndex={-1} className="pv-main">
        <View r={r} retry={reload} loading="Opening your portal">
          {(d) => (
            <>
              {tab === 'home' ? <HomeTab d={d} readOnly={!!viewAs} asQ={asQ} reload={reload} billingHref={`#${base}/billing`} /> : null}
              {tab === 'project' ? <ProgressTab d={d} viewAs={viewAs} setup={setup} /> : null}
              {tab === 'results' ? <NumbersTab d={d} period={period} setPeriod={setPeriod} /> : null}
              {tab === 'billing' ? <BillingTab readOnly={!!viewAs} billing={billing} /> : null}
              {tab === 'support' ? <HelpTab d={d} readOnly={!!viewAs} asQ={asQ} reload={reload} /> : null}
            </>
          )}
        </View>
      </main>
      {viewAs ? null : <Tour variant="portal" />}
    </div>
  );
}

/** Billing: proposals, agreements, payments and getting-started items
 *  (shown to the signed-in client; the owner's read-only view omits them). */
function BillingTab({ readOnly, billing }: { readOnly: boolean; billing: ReactNode }) {
  return (
    <div className="pv-stack">
      <div>
        <h1>Billing</h1>
        <p className="pv-sub">Your proposals, agreements and payments.</p>
      </div>
      {readOnly ? <section className="pv-card"><p className="pv-sub">Proposals, agreements and payments are shown to the signed-in client only. Open them from the client record in the CRM.</p></section> : billing}
    </div>
  );
}

function TabIcon({ k }: { k: PortalTab }) {
  const paths: Record<PortalTab, string> = {
    home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
    project: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
    results: 'M3 17l6-6 4 4 8-8M15 7h6v6',
    billing: 'M3 6.5h18v11H3zM3 10h18M7 14.5h4',
    support: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17.5v.01',
  };
  return <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[k]} /></svg>;
}

const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; };

function HomeTab({ d, readOnly, asQ, reload, billingHref }: { d: any; readOnly: boolean; asQ: string; reload: () => void; billingHref: string }) {
  return (
    <div className="pv-stack">
      <div>
        <h1>{d.client.name}</h1>
        <p className="pv-sub">{readOnly ? 'What the client sees on their home screen.' : `${greeting()}${d.greetingName ? `, ${d.greetingName}` : ''}. Here is where things stand.`}</p>
      </div>
      <section className="pv-card" aria-labelledby="pv-team">
        <h2 id="pv-team">Your growth team</h2>
        <p className="pv-sub">{d.phase === 'performance' ? 'Your site is live. We are now working on growth.' : 'We are building your project.'}</p>
        {d.team.projects.length ? (
          <ul className="pv-list">{d.team.projects.map((p: any) => <li key={p.name}><span>{p.name}</span><span className="pv-muted">{p.workInProgress} in progress · {p.finishedThisWeek} finished this week</span></li>)}</ul>
        ) : <p className="pv-muted">No active projects yet.</p>}
        <p className="pv-small"><span className="pv-ai">AI</span> {d.team.growthManager.note}</p>
      </section>
      <section className="pv-card" aria-labelledby="pv-appr">
        <h2 id="pv-appr">Waiting for your approval</h2>
        {d.approvals.length ? d.approvals.map((x: any) => <Approval key={x.id} x={x} readOnly={readOnly} asQ={asQ} onDone={reload} />) : <p className="pv-sub">Nothing needs your approval right now.</p>}
      </section>
      <section className="pv-card" aria-labelledby="pv-prog">
        <h2 id="pv-prog">Progress</h2>
        {d.progress.overall === null ? <p className="pv-sub">Not available yet: progress appears once your project plan is approved.</p> : <>
          <div className="pv-bar" role="progressbar" aria-label="Overall progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={d.progress.overall}><span style={{ width: `${d.progress.overall}%` }} /></div>
          <p className="pv-small">{d.progress.overall}% complete</p>
          <ul className="pv-list">{d.progress.milestones.map((m: any) => <li key={m.key}><span>{m.done ? '✓ ' : ''}{m.title}</span><span className="pv-muted">{m.done ? 'Done' : `${m.progress}%`}{m.dueAt ? ` · ${day(m.dueAt)}` : ''}</span></li>)}</ul>
        </>}
      </section>
      <section className="pv-card" aria-labelledby="pv-week">
        <h2 id="pv-week">This week</h2>
        {d.weeklyUpdate ? <><p className="pv-small pv-muted">Week of {day(d.weeklyUpdate.weekOf)}</p><p className="pv-pre">{d.weeklyUpdate.body}</p></> : <p className="pv-sub">Your weekly update will appear here.</p>}
      </section>
      <section className="pv-card" aria-labelledby="pv-billing-link">
        <h2 id="pv-billing-link">Proposals and payments</h2>
        <p className="pv-sub">{readOnly ? 'The client sees their proposals, agreements and payments on the Billing tab.' : 'Review proposals and pay on the Billing tab. Getting-started steps are under My project.'}</p>
        <div className="pv-row"><a className="pv-btn secondary" href={billingHref}>Open Billing</a></div>
      </section>
    </div>
  );
}

function Approval({ x, readOnly, asQ, onDone }: { x: any; readOnly: boolean; asQ: string; onDone: () => void }) {
  const [changes, setChanges] = useState(false);
  const [f, setF] = useState({ want: '', avoid: '', prefer: '', element: '' });
  const a = useAction();
  const file = `/api/portal/v2/reviews/${x.id}/file${asQ}`;
  const decide = (decision: 'approve' | 'changes') => void a.run(async () => {
    await post(`/api/portal/v2/reviews/${x.id}`, decision === 'approve' ? { decision, artifactVersionId: x.artifactVersionId } : { decision, artifactVersionId: x.artifactVersionId, want: f.want, avoid: f.avoid, prefer: f.prefer, element: f.element || null });
    onDone();
  }, decision === 'approve' ? 'Approved. Thank you.' : 'Sent. We will make the changes and ask you again.');
  const submit = (e: FormEvent) => { e.preventDefault(); decide('changes'); };
  return (
    <article className="pv-approval" aria-labelledby={`ap-${x.id}`}>
      <h3 id={`ap-${x.id}`}>{x.title}</h3>
      <p className="pv-small pv-muted">{x.deliverable}, version {x.version} · sent {day(x.requestedAt)}</p>
      {x.note ? <p className="pv-small">{x.note}</p> : null}
      {x.mime?.startsWith('image/') ? <img className="pv-preview" src={file} alt={`Preview of ${x.title}, version ${x.version}`} /> : null}
      <p className="pv-small"><a href={file} target="_blank" rel="noopener">Open {x.previewable ? 'the preview' : 'the file'}</a></p>
      {readOnly ? null : changes ? (
        <form className="pv-form" onSubmit={submit}>
          <Field label="What do you want?"><textarea required rows={2} value={f.want} onChange={(e) => setF({ ...f, want: e.target.value })} /></Field>
          <Field label="What should we avoid?"><textarea required rows={2} value={f.avoid} onChange={(e) => setF({ ...f, avoid: e.target.value })} /></Field>
          <Field label="What would you prefer instead?"><textarea required rows={2} value={f.prefer} onChange={(e) => setF({ ...f, prefer: e.target.value })} /></Field>
          <Field label="Which part (optional)" hint="For example: the headline on the home page."><input value={f.element} maxLength={300} onChange={(e) => setF({ ...f, element: e.target.value })} /></Field>
          <div className="pv-row"><button type="submit" className="pv-btn" disabled={a.busy}>Send change request</button><button type="button" className="pv-btn secondary" onClick={() => setChanges(false)}>Cancel</button></div>
        </form>
      ) : (
        <div className="pv-row">
          <button type="button" className="pv-btn" disabled={a.busy} onClick={() => decide('approve')}>Approve version {x.version}</button>
          <button type="button" className="pv-btn secondary" disabled={a.busy} onClick={() => setChanges(true)}>Request changes</button>
        </div>
      )}
      {a.node}
    </article>
  );
}

function ProgressTab({ d, viewAs, setup }: { d: any; viewAs: string | null; setup: ReactNode }) {
  return (
    <div className="pv-stack">
      <h1>My project</h1>
      {setup}
      <section className="pv-card" aria-labelledby="pv-log">
        <h2 id="pv-log">What changed</h2>
        {d.changelog.length ? <ul className="pv-list">{d.changelog.map((c: any) => <li key={c.id}><span><strong>{c.what}</strong>{c.why ? <><br /><span className="pv-muted pv-small">Why: {c.why}</span></> : null}</span><span className="pv-muted">{day(c.happened_on)}</span></li>)}</ul> : <p className="pv-sub">Changes we make will be listed here.</p>}
      </section>
      <section className="pv-card" aria-labelledby="pv-files">
        <h2 id="pv-files">Your files</h2>
        {d.deliverables.length ? <ul className="pv-list">{d.deliverables.map((f: any) => <li key={f.id}><span>{f.title} (v{f.version})</span>{viewAs ? <span className="pv-muted">{day(f.released_at)}</span> : <a href={`/api/portal/files/${f.artifact_version_id}`} download>Download</a>}</li>)}</ul> : <p className="pv-sub">No files have been released to you yet.</p>}
      </section>
      {d.decided.length ? (
        <section className="pv-card" aria-labelledby="pv-dec">
          <h2 id="pv-dec">Your decisions</h2>
          <ul className="pv-list">{d.decided.map((x: any) => <li key={x.id}><span>{x.title} (v{x.version})</span><span className="pv-muted">{x.status === 'approved' ? 'Approved' : 'Changes requested'} · {day(x.decidedAt)}</span></li>)}</ul>
        </section>
      ) : null}
      <section className="pv-card" aria-labelledby="pv-res">
        <h2 id="pv-res">Guides and resources</h2>
        {d.resources.length ? <ul className="pv-list">{d.resources.map((x: any) => <li key={x.id}><a href={x.url} target="_blank" rel="noopener noreferrer">{x.title}</a><span className="pv-muted">{label(x.kind)}</span></li>)}</ul> : <p className="pv-sub">Guides for your site will appear here.</p>}
      </section>
    </div>
  );
}

const METRICS: Array<[string, string, boolean]> = [['inquiries', 'Inquiries', false], ['appointments', 'Appointments', false], ['revenueMinor', 'Revenue', true]];

function NumbersTab({ d, period, setPeriod }: { d: any; period: string; setPeriod: (p: string) => void }) {
  return (
    <div className="pv-stack">
      <h1>Results</h1>
      <fieldset className="pv-seg">
        <legend>Period</legend>
        {[['7', '7 days'], ['30', '30 days'], ['90', '90 days'], ['365', '12 months']].map(([k, l]) => (
          <label key={k} className={period === k ? 'on' : ''}><input type="radio" name="pv-period" value={k} checked={period === k} onChange={() => setPeriod(k!)} />{l}</label>
        ))}
      </fieldset>
      {METRICS.map(([k, l, isMoney]) => {
        const s = d.numbers[k];
        const max = Math.max(1, ...s.points.map((p: any) => p.value));
        return (
          <section key={k} className="pv-card" aria-labelledby={`pv-n-${k}`}>
            <h2 id={`pv-n-${k}`}>{l}</h2>
            {s.total === null ? <p className="pv-sub">{s.reason}</p> : <>
              <p className="pv-big">{isMoney ? money(s.total) : s.total}</p>
              <ul className="pv-bars" aria-label={`${l} by period`}>
                {s.points.map((p: any) => <li key={p.periodStart}><span className="pv-bars-l">{day(p.periodStart)}</span><span className="pv-bars-t"><span style={{ width: `${(p.value / max) * 100}%` }} /></span><span className="pv-bars-v">{isMoney ? money(p.value) : p.value}</span></li>)}
              </ul>
              <p className="pv-small pv-muted">Source: {s.source}</p>
            </>}
          </section>
        );
      })}
    </div>
  );
}

function HelpTab({ d, readOnly, asQ, reload }: { d: any; readOnly: boolean; asQ: string; reload: () => void }) {
  return (
    <div className="pv-stack">
      <h1>Support</h1>
      <section className="pv-card" aria-labelledby="pv-gm">
        <h2 id="pv-gm">Growth Manager <span className="pv-ai">AI</span></h2>
        <p className="pv-sub">{d.team.growthManager.note}</p>
      </section>
      {readOnly ? null : <NewTicket onDone={reload} />}
      <section className="pv-card" aria-labelledby="pv-tk">
        <h2 id="pv-tk">Your requests</h2>
        {d.tickets.length ? d.tickets.map((t: any) => <Ticket key={t.id} t={t} readOnly={readOnly} asQ={asQ} onDone={reload} />) : <p className="pv-sub">No requests yet.</p>}
      </section>
    </div>
  );
}

function NewTicket({ onDone }: { onDone: () => void }) {
  const empty = { kind: 'help', title: '', body: '', want: '', avoid: '', prefer: '', element: '', escalate: false };
  const [f, setF] = useState(empty);
  const [file, setFile] = useState<File | null>(null);
  const [formKey, setFormKey] = useState(0);
  const a = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => {
      const change = f.kind === 'change_request';
      await post('/api/portal/v2/tickets', {
        kind: f.kind, title: f.title, body: f.body, escalate: f.escalate,
        ...(change ? { want: f.want, avoid: f.avoid, prefer: f.prefer, element: f.element || null } : {}),
        attachment: file ? await toBase64(file) : null,
      });
      setF(empty); setFile(null); setFormKey((k) => k + 1);
      onDone();
    }, 'Sent. A person at Made by Marq will reply here.');
  };
  return (
    <section className="pv-card" aria-labelledby="pv-new">
      <h2 id="pv-new">Ask for help</h2>
      <form key={formKey} className="pv-form" onSubmit={submit}>
        <Field label="What is it about?"><select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="help">A question</option><option value="change_request">A change to my site</option><option value="bug">Something is broken</option></select></Field>
        <Field label="Subject"><input required maxLength={200} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="Details"><textarea required rows={3} maxLength={4000} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
        {f.kind === 'change_request' ? <>
          <Field label="What do you want?"><textarea required rows={2} value={f.want} onChange={(e) => setF({ ...f, want: e.target.value })} /></Field>
          <Field label="What should we avoid?"><textarea required rows={2} value={f.avoid} onChange={(e) => setF({ ...f, avoid: e.target.value })} /></Field>
          <Field label="What would you prefer instead?"><textarea required rows={2} value={f.prefer} onChange={(e) => setF({ ...f, prefer: e.target.value })} /></Field>
          <Field label="Which part (optional)"><input value={f.element} maxLength={300} onChange={(e) => setF({ ...f, element: e.target.value })} /></Field>
        </> : null}
        <Field label="Attach a file (optional: PDF, PNG, JPEG or text, up to 5 MB)"><input type="file" accept="application/pdf,image/png,image/jpeg,text/plain" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
        <label className="pv-check"><input type="checkbox" checked={f.escalate} onChange={(e) => setF({ ...f, escalate: e.target.checked })} /> I want to talk to a person</label>
        <button type="submit" className="pv-btn" disabled={a.busy}>Send</button>
      </form>
      {a.node}
    </section>
  );
}

function Ticket({ t, readOnly, asQ, onDone }: { t: any; readOnly: boolean; asQ: string; onDone: () => void }) {
  const [body, setBody] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [formKey, setFormKey] = useState(0);
  const a = useAction();
  const reply = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => {
      await post(`/api/portal/v2/tickets/${t.id}/messages`, { body, attachment: file ? await toBase64(file) : null });
      setBody(''); setFile(null); setFormKey((k) => k + 1); onDone();
    }, 'Sent.');
  };
  return (
    <details className="pv-ticket">
      <summary><span><strong>{t.title}</strong><br /><span className="pv-small pv-muted">{label(t.kind)} · updated {when(t.updated_at)}{t.escalated ? ' · a person will reply' : ''}</span></span><span className={`pv-pill ${t.status}`}>{t.status === 'open' ? 'Open' : t.status === 'answered' ? 'Answered' : 'Resolved'}</span></summary>
      <ol className="pv-msgs">
        {t.messages.map((m: any) => (
          <li key={m.id} className={m.author === 'You' ? 'me' : ''}>
            <p className="pv-small pv-muted">{m.author} · {when(m.created_at)}</p>
            <p className="pv-pre">{m.body}</p>
            {m.attachment_name ? <p className="pv-small"><a href={`/api/portal/v2/messages/${m.id}/file${asQ}`}>{m.attachment_name}</a></p> : null}
          </li>
        ))}
      </ol>
      {!readOnly && t.status !== 'resolved' ? (
        <form key={formKey} className="pv-form" onSubmit={reply}>
          <Field label="Reply"><textarea required rows={2} maxLength={4000} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
          <Field label="Attach a file (optional)"><input type="file" accept="application/pdf,image/png,image/jpeg,text/plain" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
          <div className="pv-row">
            <button type="submit" className="pv-btn" disabled={a.busy}>Send reply</button>
            <button type="button" className="pv-btn secondary" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/portal/v2/tickets/${t.id}/resolve`, {}); onDone(); }, 'Marked as resolved.')}>Mark resolved</button>
          </div>
        </form>
      ) : null}
      {a.node}
    </details>
  );
}
