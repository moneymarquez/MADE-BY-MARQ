import { useState } from 'react';
import { Badge, Field, View, post, useAction, useResource, when } from './lib';
import { deliveryState } from './delivery-state';
import './project-updates.css';

// "Client updates" on the project page (issue #63). Owner only. The owner
// writes an update, previews exactly what will be sent (From, Reply-To,
// To, subject, body), then sends it with a separate click. Changing the
// message after a preview needs a new preview: Send carries the preview's
// hash and the server refuses any other. Nothing here sends on its own.

/* eslint-disable @typescript-eslint/no-explicit-any */
type Composer = {
  project: { id: string; name: string; status: string };
  recipients: Array<{ id: string; full_name: string; email: string; primary: boolean }>;
  progress: string;
  deliverables: Array<{ version_id: string; title: string; version: number; released_at: string; link: string }>;
  sender: { from: string | null; replyTo: string | null; studio: boolean; note: string | null };
  emailOn: boolean;
};
type Preview = { id: string; payloadHash: string; preview: { from: string | null; replyTo: string | null; to: string; toName: string; subject: string; text: string }; senderNote: string | null; emailOn: boolean };

export function ClientUpdates({ projectId }: { projectId: string }) {
  const [comp, reloadComp] = useResource<Composer>(`/api/projects/${projectId}/updates/composer`);
  const [hist, reloadHist] = useResource<any[]>(`/api/projects/${projectId}/updates`);
  return (
    <section className="card wide pu" aria-labelledby="pu-h">
      <h2 id="pu-h">Client updates</h2>
      <p className="muted small">Write a status update for this client, preview exactly what they will get, then send it. Nothing is sent automatically.</p>
      <View r={comp} retry={reloadComp}>{(c) => <Compose c={c} projectId={projectId} onSent={reloadHist} />}</View>
      <h3>Sent and drafted updates</h3>
      <View r={hist} retry={reloadHist}>
        {(rows) => rows.length ? (
          <ul className="pu-hist" aria-label="Client update history">
            {rows.map((d) => (
              <li key={d.id}>
                <div className="pu-hist-top"><strong>{d.subject}</strong><Badge v={d.status} /></div>
                <div className="small">{when(d.sent_at ?? d.created_at)} · To {d.to_name ?? 'contact'} ({d.to_email})</div>
                <div className="small muted">From {d.sender_from ?? 'the default sender'} · {deliveryState(d)}</div>
              </li>
            ))}
          </ul>
        ) : <p className="muted small">No updates yet.</p>}
      </View>
    </section>
  );
}

function Compose({ c, projectId, onSent }: { c: Composer; projectId: string; onSent: () => void }) {
  const a = useAction();
  const first = c.recipients[0]?.id ?? '';
  const [f, setF] = useState({ contact: first, subject: '', body: '', includeProgress: true, links: [] as string[] });
  const [pv, setPv] = useState<Preview | null>(null);
  const [replaces, setReplaces] = useState<string | null>(null);
  if (!c.recipients.length) return <p className="muted small">This client has no contact with an email address. Add one on the client record to send updates.</p>;

  const preview = () => void a.run(async () => {
    const r = await post<Preview>(`/api/projects/${projectId}/updates`, {
      contactId: f.contact || first, subject: f.subject, body: f.body, includeProgress: f.includeProgress, deliverableVersionIds: f.links,
      idempotencyKey: `ui-${crypto.randomUUID()}`, replaces,
    });
    setPv(r);
    setReplaces(r.id);
    onSent();
  });
  const send = (p: Preview) => void a.run(async () => {
    const r = await post<{ status: string; note: string | null }>(`/api/projects/${projectId}/updates/${p.id}/send`, { payloadHash: p.payloadHash });
    setPv(null);
    setReplaces(null);
    setF({ ...f, subject: '', body: '', links: [] });
    onSent();
    a.setMsg(r.status === 'approved'
      ? { ok: true, text: `Approved, not sent. ${r.note ?? 'Email sending is off.'}` }
      : { ok: true, text: `Approved and queued to send to ${p.preview.toName}.` });
  });
  const discard = (p: Preview) => void a.run(async () => {
    await post(`/api/projects/${projectId}/updates/${p.id}/discard`, {});
    setPv(null);
    setReplaces(null);
    onSent();
  }, 'Draft discarded.');

  if (pv) {
    const m = pv.preview;
    return (
      <div className="pu-preview" role="region" aria-label="Preview of the update">
        <h3>Preview</h3>
        {pv.senderNote ? <p className="note warn">{pv.senderNote}</p> : null}
        {!pv.emailOn ? <p className="note warn">Email sending is off (OPS_FLAG_EMAIL). Sending records your approval; nothing is emailed until sending is turned on.</p> : null}
        <dl className="pu-dl">
          <dt>From</dt><dd>{m.from ?? 'Not set (OPS_EMAIL_FROM)'}</dd>
          <dt>Reply-To</dt><dd>{m.replyTo ?? 'Same as From'}</dd>
          <dt>To</dt><dd>{m.toName} ({m.to})</dd>
          <dt>Subject</dt><dd>{m.subject}</dd>
        </dl>
        <div className="pu-body prewrap" aria-label="Message">{m.text}</div>
        <div className="row wrap">
          <button type="button" disabled={a.busy} onClick={() => send(pv)}>{pv.emailOn ? `Send to ${m.toName}` : 'Approve (sending is off)'}</button>
          <button type="button" className="secondary" disabled={a.busy} onClick={() => setPv(null)}>Edit</button>
          <button type="button" className="secondary" disabled={a.busy} onClick={() => discard(pv)}>Discard</button>
        </div>
        {a.node}
      </div>
    );
  }

  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); preview(); }}>
      {c.sender.note ? <p className="note warn">{c.sender.note}</p> : <p className="small muted">Sent from {c.sender.from}.</p>}
      <Field label="To">
        <select value={f.contact || first} onChange={(e) => setF({ ...f, contact: e.target.value })}>
          {c.recipients.map((r) => <option key={r.id} value={r.id}>{r.full_name} ({r.email}){r.primary ? ', primary contact' : ''}</option>)}
        </select>
      </Field>
      <Field label="Subject"><input required maxLength={200} value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></Field>
      <Field label="Message"><textarea required rows={5} maxLength={10000} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
      <label className="pu-check"><input type="checkbox" checked={f.includeProgress} onChange={(e) => setF({ ...f, includeProgress: e.target.checked })} /> Include progress</label>
      {f.includeProgress ? <pre className="pu-progress small" aria-label="Progress that will be included">{c.progress}</pre> : null}
      {c.deliverables.length ? (
        <fieldset className="pu-links">
          <legend>Link released deliverables (portal links; the client signs in to open them)</legend>
          {c.deliverables.map((d) => (
            <label key={d.version_id} className="pu-check">
              <input type="checkbox" checked={f.links.includes(d.version_id)} onChange={(e) => setF({ ...f, links: e.target.checked ? [...f.links, d.version_id] : f.links.filter((x) => x !== d.version_id) })} />
              {' '}{d.title} (version {d.version})
            </label>
          ))}
        </fieldset>
      ) : <p className="small muted">No released deliverables to link yet.</p>}
      <button type="submit" disabled={a.busy}>Preview</button>
      {a.node}
    </form>
  );
}
