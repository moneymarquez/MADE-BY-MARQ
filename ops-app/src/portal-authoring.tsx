import { useState } from 'react';
import { Badge, Empty, Field, View, label, post, put, useAction, useResource, when } from './lib';
import { Toggle } from './outreach/ui';
import './portal-authoring.css';

// Portal authoring on the client record (MB-10.8). Everything the client
// sees in the portal's Home, Progress, Numbers and Help tabs is published
// from here through the team-side APIs under /api/clients/:id/portal*.
// The server decides who may do what: owner and managers publish; staff
// with access to the client read the requests and reply; revenue needs
// the owner and a fresh confirmation (the app's step-up dialog opens on
// its own when the server asks for it). Only what was entered is shown.

/* eslint-disable @typescript-eslint/no-explicit-any */
const today = () => new Date().toISOString().slice(0, 10);
/** Monday of the current week (local), as YYYY-MM-DD. */
function mondayOf(d = new Date()) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}
const METRICS: Array<[string, string]> = [['inquiries', 'Inquiries'], ['appointments', 'Appointments'], ['revenue_minor', 'Revenue']];
const metricLabel = (k: string) => METRICS.find(([m]) => m === k)?.[1] ?? label(k);
const metricValue = (k: string, v: string) => (k === 'revenue_minor' ? `$${(Number(v) / 100).toLocaleString(undefined, { minimumFractionDigits: 2 })}` : Number(v).toLocaleString());

export function PortalAuthoring({ clientId }: { clientId: string }) {
  const [r, reload] = useResource<any>(`/api/clients/${clientId}/portal`);
  return (
    <section className="card wide portal-authoring" aria-labelledby="pa-h">
      <h2 id="pa-h">Client portal</h2>
      <p className="muted small">What you publish here appears in this client's portal. Nothing is emailed or sent from this card.</p>
      <View r={r} retry={reload} loading="Loading the client portal">
        {(d) => (
          <div className="stack">
            {d.canPublish ? <>
              <Reviews clientId={clientId} d={d} reload={reload} />
              <WeeklyUpdate clientId={clientId} d={d} reload={reload} />
              <ChangeLog clientId={clientId} d={d} reload={reload} />
              <Resources clientId={clientId} d={d} reload={reload} />
              <Numbers clientId={clientId} d={d} reload={reload} />
            </> : <p className="note">Only the owner and managers publish to the client portal. You can read and answer this client's requests below.</p>}
            <Tickets clientId={clientId} d={d} reload={reload} />
          </div>
        )}
      </View>
    </section>
  );
}

function Reviews({ clientId, d, reload }: { clientId: string; d: any; reload: () => void }) {
  const a = useAction();
  const [f, setF] = useState({ version: '', title: '', note: '' });
  const versions: any[] = d.versions;
  return (
    <div className="pa-part">
      <h3>Priority approvals</h3>
      {d.reviews.length ? (
        <ul className="pa-list" aria-label="Approval requests">
          {d.reviews.map((x: any) => <li key={x.id}><span><strong>{x.title}</strong> · {x.deliverable} v{x.version}</span> <Badge v={x.status} /> <span className="muted small">asked {when(x.requested_at)}{x.decision_note ? ` · “${x.decision_note}”` : ''}</span></li>)}
        </ul>
      ) : <p className="muted small">No approval requests yet.</p>}
      {versions.length ? (
        <form className="stack" aria-label="Ask the client to approve a deliverable" onSubmit={(e) => {
          e.preventDefault();
          void a.run(async () => { await post(`/api/clients/${clientId}/portal/reviews`, { artifactVersionId: f.version, title: f.title, note: f.note || null }); setF({ version: '', title: '', note: '' }); reload(); }, 'Sent to the client portal for approval.');
        }}>
          <Field label="Deliverable version">
            <select required value={f.version} onChange={(e) => { const v = versions.find((x) => x.id === e.target.value); setF({ ...f, version: e.target.value, title: f.title || (v?.title ?? '') }); }}>
              <option value="">Choose a version</option>
              {versions.map((v) => <option key={v.id} value={v.id}>{v.title} · v{v.version} ({label(v.status)})</option>)}
            </select>
          </Field>
          <Field label="Title the client sees"><input required maxLength={200} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
          <Field label="Note for the client (optional)"><textarea rows={2} maxLength={2000} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
          <button type="submit" disabled={a.busy || !f.version || !f.title.trim()}>Ask for approval</button>
        </form>
      ) : <Empty title="No deliverable to send for approval." why="Upload a deliverable version for this client in Studio first; it then appears here." />}
      {a.node}
    </div>
  );
}

function WeeklyUpdate({ clientId, d, reload }: { clientId: string; d: any; reload: () => void }) {
  const a = useAction();
  const [f, setF] = useState({ weekOf: mondayOf(), body: '' });
  const latest = d.updates[0];
  return (
    <div className="pa-part">
      <h3>Weekly update</h3>
      {latest ? <p className="small"><span className="muted">Showing now (week of {latest.week_of}):</span> {latest.body}</p> : <p className="muted small">No weekly update published yet.</p>}
      <form className="stack" aria-label="Weekly update" onSubmit={(e) => {
        e.preventDefault();
        void a.run(async () => { await put(`/api/clients/${clientId}/portal/weekly-update`, { weekOf: f.weekOf, body: f.body }); setF({ ...f, body: '' }); reload(); }, 'Weekly update published.');
      }}>
        <Field label="Week of" hint="Publishing again for the same week replaces that week's update."><input type="date" required value={f.weekOf} onChange={(e) => setF({ ...f, weekOf: e.target.value })} /></Field>
        <Field label="Update for the client"><textarea required rows={3} maxLength={4000} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
        <button type="submit" disabled={a.busy || !f.body.trim() || !f.weekOf}>Publish weekly update</button>
      </form>
      {a.node}
    </div>
  );
}

function ChangeLog({ clientId, d, reload }: { clientId: string; d: any; reload: () => void }) {
  const a = useAction();
  const [f, setF] = useState({ what: '', why: '', on: today(), visible: true });
  return (
    <div className="pa-part">
      <h3>Change log</h3>
      {d.changelog.length ? (
        <ul className="pa-list" aria-label="Change log entries">
          {d.changelog.slice(0, 10).map((c: any) => <li key={c.id}><span><strong>{c.what}</strong>{c.why ? ` · ${c.why}` : ''}</span> <span className="muted small">{c.happened_on}{c.visible_to_client ? '' : ' · team only'}</span></li>)}
        </ul>
      ) : <p className="muted small">No changes recorded yet.</p>}
      <form className="stack" aria-label="Add a change log entry" onSubmit={(e) => {
        e.preventDefault();
        void a.run(async () => { await post(`/api/clients/${clientId}/portal/changelog`, { what: f.what, why: f.why || null, happenedOn: f.on || null, visible: f.visible }); setF({ what: '', why: '', on: today(), visible: true }); reload(); }, f.visible ? 'Added to the change log the client sees.' : 'Added for the team only.');
      }}>
        <Field label="What changed"><input required maxLength={500} value={f.what} onChange={(e) => setF({ ...f, what: e.target.value })} /></Field>
        <Field label="Why (optional)"><textarea rows={2} maxLength={2000} value={f.why} onChange={(e) => setF({ ...f, why: e.target.value })} /></Field>
        <Field label="Date"><input type="date" value={f.on} onChange={(e) => setF({ ...f, on: e.target.value })} /></Field>
        <Toggle on={f.visible} onChange={(v) => setF({ ...f, visible: v })} label="Visible to the client" />
        <button type="submit" disabled={a.busy || !f.what.trim()}>Add change</button>
      </form>
      {a.node}
    </div>
  );
}

function Resources({ clientId, d, reload }: { clientId: string; d: any; reload: () => void }) {
  const a = useAction();
  const [f, setF] = useState({ kind: 'guide', title: '', url: '' });
  return (
    <div className="pa-part">
      <h3>Guides and resources</h3>
      {d.resources.length ? (
        <ul className="pa-list" aria-label="Resources">
          {d.resources.map((x: any) => <li key={x.id}><span><strong>{x.title}</strong> <span className="muted small">{label(x.kind)}</span></span> <a href={x.url} target="_blank" rel="noopener noreferrer">Open<span className="mbm-visually-hidden"> {x.title}</span> ↗</a></li>)}
        </ul>
      ) : <p className="muted small">No guides or resources shared yet.</p>}
      <form className="stack" aria-label="Add a resource" onSubmit={(e) => {
        e.preventDefault();
        void a.run(async () => { await post(`/api/clients/${clientId}/portal/resources`, f); setF({ kind: f.kind, title: '', url: '' }); reload(); }, 'Resource added to the portal.');
      }}>
        <Field label="Kind"><select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="guide">Guide</option><option value="video">Video walkthrough</option><option value="link">Link</option></select></Field>
        <Field label="Title"><input required maxLength={200} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="Link" hint="Must start with https://"><input required type="url" inputMode="url" maxLength={1000} pattern="https://.+" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} /></Field>
        <button type="submit" disabled={a.busy || !f.title.trim() || !f.url.trim()}>Add resource</button>
      </form>
      {a.node}
    </div>
  );
}

function Numbers({ clientId, d, reload }: { clientId: string; d: any; reload: () => void }) {
  const a = useAction();
  const [f, setF] = useState({ metric: 'inquiries', period: mondayOf(), value: '', source: '' });
  const options = METRICS.filter(([k]) => k !== 'revenue_minor' || d.canRecordRevenue);
  const revenue = f.metric === 'revenue_minor';
  const toValue = () => (revenue ? Math.round(Number(f.value) * 100) : Number(f.value));
  const valid = f.value !== '' && Number.isFinite(Number(f.value)) && Number(f.value) >= 0 && (revenue || Number.isInteger(Number(f.value))) && f.source.trim() && f.period;
  const rows: any[] = d.metrics ?? [];
  return (
    <div className="pa-part">
      <h3>Verified numbers</h3>
      {rows.length ? (
        <ul className="pa-list" aria-label="Recorded numbers">
          {rows.slice(0, 12).map((m: any) => <li key={`${m.metric}-${m.period_start}`}><span><strong>{metricLabel(m.metric)}</strong> {metricValue(m.metric, m.value)}</span> <span className="muted small">period from {m.period_start} · source {m.source}</span></li>)}
        </ul>
      ) : <p className="muted small">No verified numbers recorded. The client's Numbers tab says “Not available” until you record one.</p>}
      <form className="stack" aria-label="Record a verified number" onSubmit={(e) => {
        e.preventDefault();
        void a.run(async () => { await put(`/api/clients/${clientId}/portal/metrics`, { metric: f.metric, periodStart: f.period, value: toValue(), source: f.source }); setF({ ...f, value: '' }); reload(); }, 'Number recorded.');
      }}>
        <Field label="Number"><select value={f.metric} onChange={(e) => setF({ ...f, metric: e.target.value })}>{options.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field>
        <Field label="Period starting"><input type="date" required value={f.period} onChange={(e) => setF({ ...f, period: e.target.value })} /></Field>
        <Field label={revenue ? 'Revenue in dollars' : 'Count'}><input required inputMode={revenue ? 'decimal' : 'numeric'} value={f.value} onChange={(e) => setF({ ...f, value: e.target.value.trim() })} /></Field>
        <Field label="Where this number comes from" hint="For example: Google Business Profile, booking calendar, the client's bank statement."><input required maxLength={200} value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} /></Field>
        {revenue ? <p className="muted small">Revenue is recorded by the owner. You will be asked to confirm with your password and code.</p> : null}
        {!d.canRecordRevenue ? <p className="muted small">Revenue is recorded by the owner.</p> : null}
        <button type="submit" disabled={a.busy || !valid}>Record number</button>
      </form>
      {a.node}
    </div>
  );
}

function Tickets({ clientId, d, reload }: { clientId: string; d: any; reload: () => void }) {
  return (
    <div className="pa-part">
      <h3>Requests from the client</h3>
      {d.tickets.length ? (
        <ul className="pa-list pa-tickets" aria-label="Client requests">
          {d.tickets.map((t: any) => <Ticket key={t.id} clientId={clientId} t={t} reload={reload} />)}
        </ul>
      ) : <p className="muted small">No requests from this client yet.</p>}
    </div>
  );
}

function Ticket({ clientId, t, reload }: { clientId: string; t: any; reload: () => void }) {
  const a = useAction();
  const [body, setBody] = useState('');
  return (
    <li>
      <details>
        <summary><strong>{t.title}</strong> <Badge v={t.status} /> <span className="muted small">{label(t.kind)}{t.escalated ? ' · asked for a person' : ''} · {when(t.updated_at)}</span></summary>
        {t.kind === 'change_request' ? (
          <dl className="pa-cr">
            {t.want ? <div><dt>Wants</dt><dd>{t.want}</dd></div> : null}
            {t.avoid ? <div><dt>Avoid</dt><dd>{t.avoid}</dd></div> : null}
            {t.prefer ? <div><dt>Prefers</dt><dd>{t.prefer}</dd></div> : null}
            {t.element ? <div><dt>Element</dt><dd>{t.element}</dd></div> : null}
          </dl>
        ) : null}
        <ol className="pa-thread" aria-label={`Messages in ${t.title}`}>
          {t.messages.map((m: any) => <li key={m.id}><span className="muted small">{m.author_kind === 'client' ? 'Client' : 'Made by Marq'} · {when(m.created_at)}</span><br />{m.body}{m.attachment_name ? <span className="muted small"> · attachment {m.attachment_name}</span> : null}</li>)}
        </ol>
        <form className="stack" onSubmit={(e) => {
          e.preventDefault();
          void a.run(async () => { await post(`/api/clients/${clientId}/portal/tickets/${t.id}/messages`, { body }); setBody(''); reload(); }, 'Reply sent to the client portal.');
        }}>
          <Field label={`Reply to ${t.title}`}><textarea required rows={2} maxLength={4000} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
          <button type="submit" disabled={a.busy || !body.trim()}>Send reply</button>
        </form>
        {a.node}
      </details>
    </li>
  );
}
