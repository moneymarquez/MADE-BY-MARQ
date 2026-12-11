import { useState, type FormEvent } from 'react';
import { post, shortDateOr, useAction, useAsk } from './api';
import { FORMATS, badgeClass, cap, isHttps, type Any } from './util';

// Creatives: versions with rationale and approval. A Design Studio
// document can be referenced by id with a preview link; nothing depends on
// Design Studio existing.

const STATUS: Record<string, string> = { in_review: 'In review', approved: 'Approved', changes_requested: 'Changes requested', superseded: 'Superseded' };

export function CreativesTab({ d, reload }: { d: Any; reload: () => void }) {
  const [adding, setAdding] = useState(false);
  return (
    <>
      <div className="mk-head">
        <h3>Creatives</h3>
        {!adding ? <button type="button" className="secondary sm" onClick={() => setAdding(true)}>New creative</button> : null}
      </div>
      <p className="ws-note">Feed, stories, reels, landing and organic. Each version carries its rationale; the owner or a manager approves it. Visual editing happens in Design Studio; link its document here.</p>
      {adding ? <CreativeForm d={d} onDone={() => { setAdding(false); reload(); }} onCancel={() => setAdding(false)} /> : null}
      {d.creatives.length ? d.creatives.map((k: Any) => <CreativeCard key={k.id} k={k} d={d} reload={reload} />)
        : !adding ? <p className="ws-note">No creatives yet.</p> : null}
    </>
  );
}

function CreativeForm({ d, k, onDone, onCancel }: { d: Any; k?: Any; onDone: () => void; onCancel: () => void }) {
  const cur = k?.current;
  const [f, setF] = useState({ title: '', format: 'feed', campaignId: '', headline: cur?.headline ?? '', body: cur?.body ?? '', callToAction: cur?.callToAction ?? '', rationale: '', designRef: cur?.designRef ?? '', previewUrl: cur?.previewUrl ?? '' });
  const a = useAction();
  const set = (x: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [x]: e.target.value });
  const urlOk = !f.previewUrl.trim() || isHttps(f.previewUrl);
  const valid = (k || f.title.trim()) && f.headline.trim() && f.rationale.trim() && urlOk;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    const v = { headline: f.headline.trim(), body: f.body, callToAction: f.callToAction.trim() || null, rationale: f.rationale.trim(), designRef: f.designRef.trim() || null, previewUrl: f.previewUrl.trim() || null };
    void a.run(() => (k ? post(`/api/studio-tools/marketing/creatives/${k.id}/versions`, { ...v, basedOnVersion: cur.version })
      : post(`/api/studio-tools/marketing/projects/${d.project.id}/creatives`, { ...v, title: f.title.trim(), format: f.format, campaignId: f.campaignId || null }))).then((r) => { if (r) onDone(); });
  };
  const id = k ? `mk-kf-${k.id}` : 'mk-kf-new';
  return (
    <form className="mk-form ws-card" onSubmit={submit} aria-labelledby={id} style={{ marginTop: 12 }}>
      <h4 id={id} className="ws-h3">{k ? `New version of ${k.title}` : 'New creative'}</h4>
      {!k ? <>
        <label className="ws-field">Title<input value={f.title} onChange={set('title')} maxLength={160} required /></label>
        <div className="two">
          <label className="ws-field">Format<select value={f.format} onChange={set('format')}>{FORMATS.map((x) => <option key={x} value={x}>{cap(x)}</option>)}</select></label>
          <label className="ws-field">Campaign<select value={f.campaignId} onChange={set('campaignId')}><option value="">No campaign</option>{d.campaigns.map((c: Any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        </div>
      </> : null}
      <label className="ws-field">Headline<input value={f.headline} onChange={set('headline')} maxLength={200} required /></label>
      <label className="ws-field">Primary text<textarea rows={3} value={f.body} onChange={set('body')} maxLength={4000} /></label>
      <div className="two">
        <label className="ws-field">Call to action<input value={f.callToAction} onChange={set('callToAction')} maxLength={80} /></label>
        <label className="ws-field">Design Studio document id (optional)<input value={f.designRef} onChange={set('designRef')} maxLength={120} /></label>
      </div>
      <label className="ws-field">Preview link (https://, optional)<input type="url" value={f.previewUrl} onChange={set('previewUrl')} aria-invalid={!urlOk} /></label>
      <label className="ws-field">Rationale (why this should work; required)<textarea rows={3} value={f.rationale} onChange={set('rationale')} maxLength={2000} required /></label>
      {!urlOk ? <p className="note err" role="alert">The preview must be an https:// link.</p> : null}
      <div className="ws-actions" style={{ marginTop: 0 }}>
        <button type="submit" disabled={a.busy || !valid}>{k ? `Save version ${cur.version + 1}` : 'Create and send to review'}</button>
        <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
      </div>
      {a.node}
    </form>
  );
}

function CreativeCard({ k, d, reload }: { k: Any; d: Any; reload: () => void }) {
  const [editing, setEditing] = useState(false);
  const a = useAction();
  const q = useAsk();
  const v = k.current;
  const decide = async (approve: boolean) => {
    let note: string | null = null;
    if (!approve) {
      const x = await q.ask({ title: `Request changes: ${k.title}`, fields: [{ name: 'note', label: 'What should change?', type: 'textarea', required: true }], confirmLabel: 'Request changes' });
      if (!x) return;
      note = String(x.note);
    }
    await a.run(() => post(`/api/studio-tools/marketing/creatives/${k.id}/decide`, { version: v.version, approve, note }), approve ? 'Approved.' : 'Changes requested.');
    reload();
  };
  return (
    <article className="ws-card" aria-labelledby={`mk-k-${k.id}`} style={{ marginTop: 12 }}>
      <div className="mk-head">
        <h3 id={`mk-k-${k.id}`}>{k.title}</h3>
        <span className={badgeClass(v.status)}>{STATUS[v.status] ?? v.status}</span>
      </div>
      <p className="ws-note">{cap(k.format)} · version {v.version}{k.campaignName ? ` · ${k.campaignName}` : ''} · {v.createdBy ?? ''} {shortDateOr(v.createdAt)}</p>
      <p className="mk-quote"><b>{v.headline}</b>{v.body ? `\n${v.body}` : ''}{v.callToAction ? `\n→ ${v.callToAction}` : ''}</p>
      {v.previewUrl ? <p className="ws-note"><a href={v.previewUrl} target="_blank" rel="noreferrer noopener">Open the preview<span className="visually-hidden"> of {k.title}</span></a></p> : <p className="ws-note">No preview linked.</p>}
      {v.designRef ? <p className="ws-note">Design Studio document: {v.designRef}</p> : null}
      <p className="ws-note"><b>Rationale:</b> {v.rationale}</p>
      {v.decisionNote ? <p className="ws-note"><b>{v.status === 'approved' ? 'Approval note' : 'Requested changes'}:</b> {v.decisionNote}{v.decidedBy ? ` (${v.decidedBy})` : ''}</p> : null}
      {editing ? <CreativeForm d={d} k={k} onDone={() => { setEditing(false); reload(); }} onCancel={() => setEditing(false)} /> : null}
      <div className="ws-actions">
        {d.can.decide && v.status === 'in_review' ? <>
          <button type="button" disabled={a.busy} onClick={() => void decide(true)}>Approve version {v.version}<span className="visually-hidden"> of {k.title}</span></button>
          <button type="button" className="secondary" disabled={a.busy} onClick={() => void decide(false)}>Request changes<span className="visually-hidden"> — {k.title}</span></button>
        </> : null}
        {!editing ? <button type="button" className="secondary sm" onClick={() => setEditing(true)}>New version<span className="visually-hidden"> of {k.title}</span></button> : null}
      </div>
      {k.versions.length > 1 ? (
        <details style={{ marginTop: 12 }}>
          <summary>Version history ({k.versions.length})</summary>
          <ul className="ws-rows">
            {k.versions.map((x: Any) => <li key={x.id}><div className="ws-row"><span className="ws-row-text"><span className="ws-row-title">Version {x.version} · {STATUS[x.status] ?? x.status}</span><span className="ws-row-support">{x.headline} · {x.rationale}{x.decisionNote ? ` · “${x.decisionNote}”` : ''}</span></span></div></li>)}
          </ul>
        </details>
      ) : null}
      {a.node}{q.node}
    </article>
  );
}
