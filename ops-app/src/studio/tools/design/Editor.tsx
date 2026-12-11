import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, View, patch, post, useAction, useAsk, useResource } from '../../../lib';
import { shortDate } from '../../parts';
import { KIND_LABEL, STATUS_LABEL, edit, find, describe as describeFound, idMaker, sameDoc, stable, type DesignDoc } from './doc';
import { DEVICES, PreviewFrame, type DeviceKey } from './Preview';
import { Inspector, Structure, type Asset } from './Inspector';
import { AssetUpload } from './Assets';

// The Design Studio editor for one design document (master brief §7):
// preview at mobile / tablet / desktop widths, an edit-mode switch, click
// or keyboard selection of any element / layer, manual edits through form
// controls (never a model call, never credits), undo / redo in this
// session, save as an immutable version, history with restore-as-new,
// compare two versions or a reference image, targeted feedback attached
// to an element with a revision queue, and internal approval (owner or
// manager) before it is "ready to send to the client". Nothing is sent.

type Tab = 'inspect' | 'feedback' | 'history' | 'compare';

interface Data {
  document: { id: string; kind: string; title: string; status: string; headVersion: number; reviewVersion: number | null; approvedVersion: number | null; approvedAt: string | null; approvedBy: string | null;
    submittedAt: string | null; submittedBy: string | null; clientName: string; projectId: string | null };
  doc: DesignDoc;
  versions: Array<{ version: number; source: string; restored_from: number | null; note: string | null; created_at: string; created_by_name: string | null }>;
  feedback: Array<{ id: string; version: number; element_id: string; element_label: string; body: string; status: string; assignee_membership_id: string | null; assignee_name: string | null;
    resolution: string | null; task_id: string | null; task_status: string | null; row_version: number; created_at: string; created_by_name: string | null }>;
  assets: Asset[];
  upload: { mimes: string[]; maxBytes: number };
  members: Array<{ id: string; name: string; role: string }>;
  canApprove: boolean; canRequestAiRevision: boolean; aiRevisionNote: string | null;
}

const SOURCE: Record<string, string> = { template: 'Created from a template', blank: 'Created blank', manual: 'Manual edit', restore: 'Restored' };

export function DesignEditor({ id, onClose }: { id: string; onClose: () => void }) {
  const [r, reload] = useResource<Data>(`/api/studio-tools/design/documents/${id}`);
  return (
    <section className="ws-section dz" aria-labelledby="dz-ed-h">
      <View r={r} retry={reload} loading="Loading the design">
        {(d) => <Editor key={d.document.id} data={d} reload={reload} onClose={onClose} />}
      </View>
    </section>
  );
}

function Editor({ data, reload, onClose }: { data: Data; reload: () => void; onClose: () => void }) {
  const doc0 = data.doc;
  const [working, setWorking] = useState<DesignDoc>(doc0);
  const [base, setBase] = useState<{ version: number; doc: DesignDoc }>({ version: data.document.headVersion, doc: doc0 });
  const [past, setPast] = useState<DesignDoc[]>([]);
  const [future, setFuture] = useState<DesignDoc[]>([]);
  const last = useRef<{ key: string; at: number } | null>(null);
  const [device, setDevice] = useState<DeviceKey>('desktop');
  const [editMode, setEditMode] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [part, setPart] = useState<string | null>(doc0.kind === 'website' ? doc0.pages[0]!.id : null);
  const [tab, setTab] = useState<Tab>('inspect');
  const [cmp, setCmp] = useState<Cmp>({ left: '', right: 'working' });
  const [html, setHtml] = useState<string | null>(null);
  const [renderErr, setRenderErr] = useState<string | null>(null);
  const a = useAction();
  const q = useAsk();
  const head = useRef<HTMLHeadingElement>(null);

  // A newer saved version arrived (save, restore, another person): adopt it
  // when this window has no unsaved changes.
  useEffect(() => {
    if (data.document.headVersion === base.version) return;
    if (data.document.status === 'draft') a.setMsg(null);
    if (sameDoc(working, base.doc)) { setWorking(data.doc); setBase({ version: data.document.headVersion, doc: data.doc }); }
  }, [data.document.headVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { head.current?.focus(); }, []);

  const dirty = !sameDoc(working, base.doc);
  const behind = data.document.headVersion !== base.version;

  const apply = useCallback((next: DesignDoc, key: string) => {
    const now = Date.now();
    const coalesce = last.current && last.current.key === key && now - last.current.at < 1200;
    last.current = { key, at: now };
    setWorking((cur) => { if (!coalesce) setPast((p) => [...p.slice(-99), cur]); return next; });
    setFuture([]);
  }, []);
  const undo = () => { const prev = past.at(-1); if (!prev) return; setPast(past.slice(0, -1)); setFuture([working, ...future]); setWorking(prev); last.current = null; };
  const redo = () => { const nxt = future[0]; if (!nxt) return; setFuture(future.slice(1)); setPast([...past, working]); setWorking(nxt); last.current = null; };

  // Deterministic server render of the working copy (debounced).
  const key = stable(working);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      post<{ html: string }>(`/api/studio-tools/design/documents/${data.document.id}/render`, { doc: working, part: working.kind === 'website' ? part : null })
        .then((x) => { if (live) { setHtml(x.html); setRenderErr(null); } }, (e: unknown) => { if (live) setRenderErr(e instanceof ApiError ? e.failure.message : 'The preview could not be rendered.'); });
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [key, part]); // eslint-disable-line react-hooks/exhaustive-deps

  const select = (sid: string | null) => {
    setSelected(sid);
    if (sid && working.kind !== 'website' && part) { const f = find(working, sid); if (f && (f.kind === 'frame' || f.kind === 'layer') && f.frame.id !== part) setPart(null); }
    if (sid) setTab('inspect');
  };

  const save = async () => {
    const v = await q.ask({ title: 'Save a new version', body: `Saves version ${base.version + 1}. Saved versions never change; you can restore any of them later as a new version.${data.document.status !== 'draft' ? ' Saving returns this design to draft: the review or approval was for the earlier version.' : ''}`,
      fields: [{ name: 'note', label: 'What changed? (optional)', type: 'text' }], confirmLabel: 'Save version' });
    if (!v) return;
    const res = await a.run(() => post<{ version: number; unchanged: boolean }>(`/api/studio-tools/design/documents/${data.document.id}/versions`, { expectedVersion: base.version, doc: working, note: String(v.note || '') || null }),
      (x) => (x.unchanged ? 'No changes to save: this is the same as the current version.' : `Saved version ${x.version}.`));
    if (res && !res.unchanged) { setBase({ version: res.version, doc: working }); reload(); }
  };
  const reloadLatest = () => { setWorking(data.doc); setBase({ version: data.document.headVersion, doc: data.doc }); setPast([]); setFuture([]); };

  const submit = () => void a.run(() => post(`/api/studio-tools/design/documents/${data.document.id}/submit`, { expectedVersion: base.version }), 'Submitted for internal review.').then(reload);
  const approve = async () => {
    const ok = await q.ask({ title: `Approve version ${base.version}`, body: 'Marks this version as ready to send to the client. Nothing is sent from here. The approval is recorded in the audit log.', confirmLabel: 'Approve' });
    if (ok) void a.run(() => post(`/api/studio-tools/design/documents/${data.document.id}/decision`, { expectedVersion: base.version, approve: true }), 'Approved: ready to send to the client. Nothing was sent.').then(reload);
  };
  const requestChanges = async () => {
    const v = await q.ask({ title: 'Request changes', fields: [{ name: 'reason', label: 'What needs to change?', type: 'textarea', required: true }], confirmLabel: 'Return to draft' });
    if (v) void a.run(() => post(`/api/studio-tools/design/documents/${data.document.id}/decision`, { expectedVersion: base.version, approve: false, reason: v.reason }), 'Returned to draft.').then(reload);
  };

  const doc = working;
  const sel = find(doc, selected);
  const openFb = data.feedback.filter((f) => f.status === 'open');
  const st = data.document.status;
  const parts = doc.kind === 'website' ? doc.pages.map((p) => [p.id, p.name] as const) : doc.frames.map((f) => [f.id, f.name] as const);

  return (
    <>
      <div className="ws-head-row">
        <div>
          <p className="ws-crumb"><button type="button" className="link" onClick={onClose}>All designs</button> / {data.document.clientName}</p>
          <h2 id="dz-ed-h" className="ws-h2" ref={head} tabIndex={-1} style={{ marginBottom: 0 }}>{doc.title}</h2>
          <span className="ws-sub">{KIND_LABEL[data.document.kind]} · Version {base.version}{dirty ? ' · Unsaved changes' : ''} · <span className={`ws-badge ${st === 'approved' ? 'ok' : st === 'in_review' ? 'info' : ''}`}>{STATUS_LABEL[st]}</span>{doc.draft ? ' · Draft mockup' : ''}</span>
        </div>
        <div className="ws-actions">
          <button type="button" onClick={() => void save()} disabled={a.busy || !dirty || behind}>Save version</button>
          <button type="button" className="secondary" onClick={onClose}>Close</button>
        </div>
      </div>
      {behind ? (
        <div className="dz-warn" role="alert">
          <p>Version {data.document.headVersion} was saved by someone else while you were editing. Your changes are still here, but they cannot be saved over the newer version.</p>
          <button type="button" className="secondary sm" onClick={reloadLatest}>Load version {data.document.headVersion} (discards my unsaved changes)</button>
        </div>
      ) : null}
      {a.node}

      <div className="dz-review" aria-label="Internal review">
        {st === 'approved' ? (
          <p className="ws-note">Approved version {data.document.approvedVersion}{data.document.approvedBy ? ` by ${data.document.approvedBy}` : ''}{data.document.approvedAt ? ` on ${shortDate(data.document.approvedAt)}` : ''}: ready to send to the client. Nothing has been sent from the Design Studio.</p>
        ) : st === 'in_review' ? (
          <>
            <p className="ws-note">Version {data.document.reviewVersion} is in internal review{data.document.submittedBy ? ` (submitted by ${data.document.submittedBy})` : ''}.{openFb.length ? ` ${openFb.length} open revision${openFb.length === 1 ? '' : 's'} must be resolved before approval.` : ''}{data.canApprove ? '' : ' The owner or a manager approves it.'}</p>
            {data.canApprove ? (
              <div className="ws-actions">
                <button type="button" onClick={() => void approve()} disabled={a.busy || dirty || openFb.length > 0}>Approve as ready for the client</button>
                <button type="button" className="secondary" onClick={() => void requestChanges()} disabled={a.busy}>Request changes</button>
              </div>
            ) : null}
          </>
        ) : (
          <div className="ws-actions" style={{ marginTop: 0 }}>
            <button type="button" className="secondary" onClick={submit} disabled={a.busy || dirty}>Submit for internal review</button>
            <span className="ws-note" style={{ margin: 0 }}>{dirty ? 'Save your changes first.' : 'The owner or a manager approves it before it can go to the client.'}</span>
          </div>
        )}
      </div>

      <div className="dz-toolbar">
        <div className="ws-tabs" role="group" aria-label="Preview size" style={{ margin: 0 }}>
          {DEVICES.map((x) => <button key={x.key} type="button" aria-pressed={device === x.key} onClick={() => setDevice(x.key)}>{x.label} {x.width}</button>)}
        </div>
        <div className="dz-switchrow">
          <span id="dz-edit-l">Edit mode</span>
          <button type="button" role="switch" className="dz-switch" aria-labelledby="dz-edit-l" aria-checked={editMode} onClick={() => setEditMode(!editMode)} />
        </div>
        <div className="ws-actions" style={{ marginTop: 0 }}>
          <button type="button" className="secondary sm" onClick={undo} disabled={!past.length}>Undo</button>
          <button type="button" className="secondary sm" onClick={redo} disabled={!future.length}>Redo</button>
        </div>
        <label className="dz-f dz-part">{doc.kind === 'website' ? 'Page' : 'Show'}
          <select value={part ?? ''} onChange={(e) => setPart(e.target.value || null)}>
            {doc.kind !== 'website' ? <option value="">All frames</option> : null}
            {parts.map(([pid, name]) => <option key={pid} value={pid}>{name}</option>)}
          </select>
        </label>
        {doc.kind === 'website' && doc.pages.length < 10 ? (
          <button type="button" className="secondary sm" onClick={() => {
            const next = edit(doc, (d) => {
              if (d.kind !== 'website') return;
              const nid = idMaker(d);
              const nav = d.pages[0]!.sections.find((s) => s.elements.some((e) => e.type === 'nav'));
              const navCopy = nav ? { ...JSON.parse(JSON.stringify(nav)), id: nid('section'), elements: nav.elements.map((e) => ({ ...JSON.parse(JSON.stringify(e)), id: nid(e.type) })) } : null;
              const pid = nid('page');
              d.pages.push({ id: pid, name: `Page ${d.pages.length + 1}`, slug: `page-${d.pages.length + 1}`, sections: [...(navCopy ? [navCopy] : []), { id: nid('section'), name: 'Hero', layout: 'stack', style: { padY: 64 }, elements: [{ id: nid('headline'), type: 'headline', level: 1, text: 'New page', style: {} }] }] });
            });
            apply(next, 'add-page');
            if (next.kind === 'website') { setPart(next.pages.at(-1)!.id); setSelected(next.pages.at(-1)!.id); }
          }}>Add page</button>
        ) : null}
      </div>

      <div className="dz-body">
        <div className="dz-previewcol">
          <p className="ws-note" style={{ marginTop: 0 }}>{tab === 'compare' ? 'Comparing side by side.' : editMode ? 'Edit mode: click an element in the preview, or use the structure list, to select it.' : 'Preview mode: links and forms do nothing in a mockup.'}</p>
          {renderErr ? <p className="note err" role="alert">{renderErr}</p> : null}
          {tab === 'compare' ? <Compare data={data} cmp={cmp} setCmp={setCmp} device={device} workingHtml={html} />
            : <PreviewFrame html={html} device={device} title={`${doc.title} preview, ${device}`} editMode={editMode} selectedId={selected} feedbackIds={openFb.map((f) => f.element_id)} onSelect={select} />}
          {doc.provenance ? (
            <details className="dz-prov">
              <summary>What this mockup was built from</summary>
              <p className="ws-note">From the client’s own answers and uploads. Nothing was invented; a section is left out when its answer is missing.</p>
              {doc.provenance.used.length ? <><h4>Used</h4><ul>{doc.provenance.used.map((u) => <li key={u}>{u}</li>)}</ul></> : null}
              {doc.provenance.missing.length ? <><h4>Missing</h4><ul>{doc.provenance.missing.map((u) => <li key={u}>{u}</li>)}</ul></> : null}
            </details>
          ) : null}
        </div>
        <div className="dz-side">
          <div className="ws-tabs" role="group" aria-label="Editor panels" style={{ marginTop: 0 }}>
            {([['inspect', 'Edit'], ['feedback', `Feedback (${openFb.length})`], ['history', 'History'], ['compare', 'Compare']] as Array<[Tab, string]>).map(([k, l]) =>
              <button key={k} type="button" aria-pressed={tab === k} onClick={() => setTab(k)}>{l}</button>)}
          </div>
          <div className="dz-panel">
            {tab === 'inspect' ? (
              <>
                <h3 className="ws-h3">Structure</h3>
                <Structure doc={doc} part={part} selected={selected} onSelect={select} />
                <div style={{ marginTop: 16 }}>
                  <Inspector doc={doc} selected={selected} apply={apply} assets={data.assets} onSelect={select} />
                </div>
                <div style={{ marginTop: 20 }}>
                  <AssetUpload documentId={data.document.id} assets={data.assets} limits={data.upload} onUploaded={reload} />
                </div>
              </>
            ) : null}
            {tab === 'feedback' ? <Feedback data={data} version={base.version} selected={sel ? { id: selected!, label: describeFound(sel) } : null} onSelect={select} reload={reload} dirty={dirty} /> : null}
            {tab === 'history' ? <History data={data} head={base.version} dirty={dirty} onCompare={(v) => { setCmp({ left: `v:${v}`, right: 'working' }); setTab('compare'); }} reload={reload} /> : null}
            {tab === 'compare' ? <p className="ws-note" style={{ marginTop: 0 }}>The comparison replaces the live preview while this panel is open. Choose what to compare above the two previews; pick the Edit panel to go back to editing.</p> : null}
          </div>
        </div>
      </div>
      {q.node}
    </>
  );
}

type Cmp = { left: string; right: string };

function Feedback({ data, version, selected, onSelect, reload, dirty }: { data: Data; version: number; selected: { id: string; label: string } | null; onSelect: (id: string) => void; reload: () => void; dirty: boolean }) {
  const a = useAction();
  const q = useAsk();
  const [show, setShow] = useState<'open' | 'resolved'>('open');
  const [body, setBody] = useState('');
  const [assignee, setAssignee] = useState('');
  const items = data.feedback.filter((f) => f.status === show);
  const add = async () => {
    if (!selected) return;
    const r = await a.run(() => post(`/api/studio-tools/design/documents/${data.document.id}/feedback`, { version, elementId: selected.id, body, assigneeId: assignee || null }), 'Feedback added to the revision queue.');
    if (r) { setBody(''); reload(); }
  };
  const setStatus = async (f: Data['feedback'][number], status: 'open' | 'resolved') => {
    let resolution: string | null = null;
    if (status === 'resolved') {
      const v = await q.ask({ title: 'Resolve this revision', body: f.element_label, fields: [{ name: 'resolution', label: 'What was done? (optional)', type: 'textarea' }], confirmLabel: 'Resolve' });
      if (!v) return;
      resolution = String(v.resolution || '') || null;
    }
    void a.run(() => patch(`/api/studio-tools/design/feedback/${f.id}`, { expectedRowVersion: f.row_version, status, resolution }), status === 'resolved' ? 'Resolved.' : 'Reopened.').then(reload);
  };
  const assign = (f: Data['feedback'][number], id: string) => void a.run(() => patch(`/api/studio-tools/design/feedback/${f.id}`, { expectedRowVersion: f.row_version, assigneeId: id || null }), 'Assignee updated.').then(reload);
  const aiTask = (f: Data['feedback'][number]) => void a.run(() => post<{ taskId: string }>(`/api/studio-tools/design/feedback/${f.id}/ai-task`, {}),
    'Revision task created in the design jobs. An agent works on it only if someone runs it through the Task Desk (certification, budget and switches apply); its result is a draft you apply here.').then(reload);
  return (
    <div className="dz-fb">
      <h3 className="ws-h3">Comment on an element</h3>
      {selected ? (
        <form className="ws-form" style={{ marginTop: 8 }} onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <p className="ws-note" style={{ margin: 0 }}>On: <b>{selected.label}</b> (version {version}){dirty ? '. Comments attach to the saved version; save first if this element is new.' : ''}</p>
          <label>Feedback<textarea value={body} maxLength={2000} required onChange={(e) => setBody(e.target.value)} /></label>
          <label>Assign to
            <select value={assignee} onChange={(e) => setAssignee(e.target.value)}><option value="">Unassigned</option>{data.members.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.role})</option>)}</select>
          </label>
          <div><button type="submit" disabled={a.busy || !body.trim()}>Add to revision queue</button></div>
        </form>
      ) : <p className="ws-note">Select an element first (Edit tab or click it in the preview with edit mode on).</p>}
      {a.node}
      <h3 className="ws-h3" style={{ marginTop: 20 }}>Revision queue</h3>
      <div className="ws-tabs" role="group" aria-label="Revision status" style={{ marginTop: 8 }}>
        <button type="button" aria-pressed={show === 'open'} onClick={() => setShow('open')}>Open ({data.feedback.filter((f) => f.status === 'open').length})</button>
        <button type="button" aria-pressed={show === 'resolved'} onClick={() => setShow('resolved')}>Resolved ({data.feedback.filter((f) => f.status === 'resolved').length})</button>
      </div>
      {items.length ? (
        <ul className="ws-rows" aria-label={`${show === 'open' ? 'Open' : 'Resolved'} revisions`}>
          {items.map((f) => (
            <li key={f.id} className="dz-fbitem">
              <p className="ws-row-title">{f.element_label}</p>
              <p className="dz-fbbody">{f.body}</p>
              <p className="ws-row-support">Version {f.version} · {f.created_by_name ?? 'Someone'} · {shortDate(f.created_at)}{f.resolution ? ` · Resolution: ${f.resolution}` : ''}{f.task_id ? ` · Revision task ${f.task_status ? f.task_status.replace(/_/g, ' ') : ''}` : ''}</p>
              <div className="ws-actions">
                <button type="button" className="secondary sm" onClick={() => onSelect(f.element_id)}>Select element</button>
                <label className="dz-inline">Assignee
                  <select value={f.assignee_membership_id ?? ''} onChange={(e) => assign(f, e.target.value)} disabled={a.busy}>
                    <option value="">Unassigned</option>{data.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                  </select>
                </label>
                {f.status === 'open' ? <button type="button" className="secondary sm" onClick={() => void setStatus(f, 'resolved')} disabled={a.busy}>Resolve</button>
                  : <button type="button" className="secondary sm" onClick={() => void setStatus(f, 'open')} disabled={a.busy}>Reopen</button>}
                {f.status === 'open' && !f.task_id && data.canRequestAiRevision ? <button type="button" className="secondary sm" onClick={() => aiTask(f)} disabled={a.busy}>Queue AI revision task</button> : null}
                {f.task_id && data.document.projectId ? <a className="button secondary sm" href={`/app/studio/project/${data.document.projectId}/design`}>Open design jobs</a> : null}
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="ws-note">{show === 'open' ? 'No open revisions.' : 'No resolved revisions yet.'}</p>}
      {data.aiRevisionNote && data.canApprove ? <p className="ws-note">{data.aiRevisionNote}</p> : null}
      {q.node}
    </div>
  );
}

function History({ data, head, dirty, onCompare, reload }: { data: Data; head: number; dirty: boolean; onCompare: (v: number) => void; reload: () => void }) {
  const a = useAction();
  const q = useAsk();
  const restore = async (v: number) => {
    const ok = await q.ask({ title: `Restore version ${v}`, body: `Writes version ${head + 1} with the content of version ${v}. Every existing version stays as it is.${dirty ? ' Your unsaved changes in this window are not included.' : ''}`, confirmLabel: 'Restore as new version' });
    if (ok) void a.run(() => post<{ version: number }>(`/api/studio-tools/design/documents/${data.document.id}/restore`, { expectedVersion: head, fromVersion: v }), (x) => `Restored as version ${x.version}.`).then(reload);
  };
  return (
    <div>
      <h3 className="ws-h3">Saved versions</h3>
      <p className="ws-note">Undo and redo work on this window’s unsaved edits. Saved versions never change.</p>
      {a.node}
      <ul className="ws-rows">
        {data.versions.map((v) => (
          <li key={v.version} className="dz-fbitem">
            <p className="ws-row-title">Version {v.version}{v.version === head ? ' (current)' : ''}</p>
            <p className="ws-row-support">{SOURCE[v.source] ?? v.source}{v.restored_from ? ` from version ${v.restored_from}` : ''}{v.note ? ` · ${v.note}` : ''} · {v.created_by_name ?? 'Someone'} · {shortDate(v.created_at)}</p>
            <div className="ws-actions">
              <button type="button" className="secondary sm" onClick={() => onCompare(v.version)}>Compare with working copy</button>
              {v.version !== head ? <button type="button" className="secondary sm" onClick={() => void restore(v.version)} disabled={a.busy}>Restore as new version</button> : null}
            </div>
          </li>
        ))}
      </ul>
      {q.node}
    </div>
  );
}

function Compare({ data, cmp: c, setCmp, device, workingHtml }: { data: Data; cmp: Cmp; setCmp: (v: Cmp) => void; device: DeviceKey; workingHtml: string | null }) {
  const left = c.left || `v:${data.document.headVersion}`;
  const right = c.right || 'working';
  const opts = [
    ['working', 'Unsaved working copy'],
    ...data.versions.map((v) => [`v:${v.version}`, `Version ${v.version}`]),
    ...data.assets.map((x) => [`ref:${x.id}`, `Reference: ${x.filename}`]),
  ] as Array<[string, string]>;
  return (
    <div>
      <h3 className="ws-h3">Compare side by side</h3>
      <div className="dz-cmpsel">
        <label className="dz-f">Left<select value={left} onChange={(e) => setCmp({ left: e.target.value, right })}>{opts.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="dz-f">Right<select value={right} onChange={(e) => setCmp({ left, right: e.target.value })}>{opts.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      </div>
      <p className="ws-note">References are the client’s uploaded images and images uploaded here by the team. The comparison below uses the {device} width.</p>
      <div className="dz-cmp">
        <CmpPane id={data.document.id} what={left} device={device} workingHtml={workingHtml} label={opts.find(([k]) => k === left)?.[1] ?? left} />
        <CmpPane id={data.document.id} what={right} device={device} workingHtml={workingHtml} label={opts.find(([k]) => k === right)?.[1] ?? right} />
      </div>
    </div>
  );
}

function CmpPane({ id, what, device, workingHtml, label }: { id: string; what: string; device: DeviceKey; workingHtml: string | null; label: string }) {
  const path = what.startsWith('v:') ? `/api/studio-tools/design/documents/${id}/versions/${what.slice(2)}/render` : what.startsWith('ref:') ? `/api/studio-tools/design/documents/${id}/references/${what.slice(4)}/render` : null;
  const [r] = useResource<{ html: string }>(path);
  const html = what === 'working' ? workingHtml : r.state === 'ready' ? r.data.html : null;
  return (
    <figure className="dz-cmppane">
      <figcaption>{label}</figcaption>
      {r.state === 'error' && what !== 'working' ? <p className="note err" role="alert">{r.failure.message}</p> : <PreviewFrame html={html} device={what.startsWith('ref:') ? 'desktop' : device} title={`Compare: ${label}`} maxHeight={1600} />}
    </figure>
  );
}
