import { useId, useState, type FormEvent } from 'react';
import { View, put, useAction, useResource } from '../../../lib';
import { Row } from '../../parts';
import { dt, fmtMs, usd } from '../automation/fmt';

// Backend Studio "Client development" view (master brief §7 Backend; run 2
// WS-L): the project's files and deliverables, agent activity on the
// project, and the repository as recorded. Records only: nothing here calls
// GitHub or any live API, so there are no commits or pull requests to show,
// and every empty list says why it is empty.

const STAGE: Record<string, string> = { queued: 'Queued', running: 'Running', awaiting_review: 'Awaiting review', accepted: 'Accepted', rejected: 'Rejected', cancelled: 'Cancelled', failed: 'Failed', refused: 'Refused' };
const ART_STATUS: Record<string, string> = { draft: 'Draft', in_review: 'In review', approved: 'Approved', released: 'Released', rejected: 'Rejected', superseded: 'Superseded' };
const stageBadge = (s: string) => (s === 'accepted' ? 'ok' : s === 'failed' || s === 'refused' || s === 'rejected' ? 'et-badge-bad' : s === 'running' || s === 'queued' || s === 'awaiting_review' ? 'info' : '');
const size = (n: number | null) => (n == null ? '' : n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`);

export function ClientDevelopment({ projectId }: { projectId: string }) {
  const [r, reload] = useResource<any>(`/api/studio-tools/backend/projects/${projectId}/development`);
  return (
    <section className="ws-section" aria-labelledby="be-dev">
      <h2 id="be-dev">Client development</h2>
      <p className="ws-note" style={{ marginTop: 0 }}>Files, repository and agent activity for this project, from what is recorded here. Nothing on this panel calls GitHub or another outside service.</p>
      <View r={r} retry={reload} loading="Loading client development">
        {(d) => (
          <>
            <Repository repo={d.repository} projectId={projectId} reload={reload} />
            <Files files={d.files} />
            <Agents a={d.agentActivity} />
          </>
        )}
      </View>
    </section>
  );
}

function Repository({ repo, projectId, reload }: { repo: any; projectId: string; reload: () => void }) {
  const [edit, setEdit] = useState<string | null>(null);
  const a = useAction();
  const urlId = useId();
  const helpId = useId();
  const save = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => { await put(`/api/studio-tools/backend/projects/${projectId}/repository`, { url: (edit ?? '').trim() }); setEdit(null); reload(); }, 'Repository recorded.');
  };
  const clear = () => void a.run(async () => { await put(`/api/studio-tools/backend/projects/${projectId}/repository`, { url: null }); reload(); }, 'Repository cleared.');
  return (
    <article className="ws-card" aria-labelledby="dev-repo" style={{ marginTop: 12 }}>
      <h3 id="dev-repo" style={{ margin: 0 }}>Repository</h3>
      {repo.url ? (
        <dl className="et-kv">
          <dt>Address</dt><dd><a href={repo.url} target="_blank" rel="noreferrer noopener">{repo.url}</a></dd>
          <dt>Recorded</dt><dd>{repo.recordedBy ? `${repo.recordedBy}, ` : ''}{dt(repo.recordedAt)}</dd>
        </dl>
      ) : <p className="et-sentence">{repo.message}</p>}
      <p className="ws-note">{repo.connector.note} {repo.activity}</p>
      {repo.canRecord ? (
        <>
          <div className="ws-actions">
            <button type="button" className="secondary sm" onClick={() => { setEdit(edit === null ? repo.url ?? '' : null); a.setMsg(null); }}>{edit !== null ? 'Cancel' : repo.url ? 'Change repository' : 'Record repository'}</button>
            {repo.url && edit === null ? <button type="button" className="secondary sm" disabled={a.busy} onClick={clear}>Clear repository</button> : null}
          </div>
          {edit !== null ? (
            <form className="ws-form" onSubmit={save} style={{ marginTop: 12 }} aria-label="Repository address">
              <label htmlFor={urlId}>Repository address (https)</label>
              <input id={urlId} type="url" required pattern="https://.+" placeholder="https://github.com/owner/repo" maxLength={500} aria-describedby={helpId} value={edit} onChange={(e) => setEdit(e.target.value)} />
              <p className="ws-note" id={helpId} style={{ margin: 0 }}>Public https address only, with no sign-in details or tokens in it.</p>
              <div><button type="submit" disabled={a.busy}>Save repository</button></div>
            </form>
          ) : null}
        </>
      ) : <p className="ws-note">Only the owner or a manager records the repository.</p>}
      {a.node}
    </article>
  );
}

function Files({ files }: { files: any }) {
  const none = !files.artifacts.length && !files.designAssets.length && !files.questionnaireFiles.length;
  return (
    <article className="ws-card" aria-labelledby="dev-files" style={{ marginTop: 12 }}>
      <h3 id="dev-files" style={{ margin: 0 }}>Files and deliverables</h3>
      {none ? <p className="ws-note">No files recorded for this project yet: no deliverables have been saved on the project, no design images uploaded and no questionnaire files.</p> : null}
      {files.artifacts.length ? (
        <>
          <h4>Deliverables</h4>
          <ul className="ws-rows" aria-label="Deliverables">{files.artifacts.map((x: any) => (
            <li key={x.id}><Row title={x.title} support={`${x.kind} · ${x.latestVersion ? `version ${x.latestVersion} of ${x.versions}` : 'no version saved'}${x.mime ? ` · ${x.mime}` : ''}${x.size != null ? ` · ${size(x.size)}` : ''}${x.by === 'agent' ? ' · written by an agent' : ''} · ${dt(x.at)}`}
              end={x.status ? <span className={`ws-badge ${x.status === 'released' || x.status === 'approved' ? 'ok' : x.status === 'rejected' ? 'et-badge-bad' : ''}`}>{ART_STATUS[x.status] ?? x.status}</span> : null} /></li>
          ))}</ul>
        </>
      ) : null}
      {files.designAssets.length ? (
        <>
          <h4>Design images</h4>
          <ul className="ws-rows" aria-label="Design images">{files.designAssets.map((x: any) => (
            <li key={x.id}><Row title={x.filename} support={`${size(x.size)}${x.by ? ` · ${x.by}` : ''} · ${dt(x.at)}${x.note ? ` · ${x.note}` : ''}`} end={<a className="ws-small" href={x.href} download={x.filename} aria-label={`Download ${x.filename}`}>Download</a>} /></li>
          ))}</ul>
        </>
      ) : null}
      {files.questionnaireFiles.length ? (
        <>
          <h4>Questionnaire uploads</h4>
          <ul className="ws-rows" aria-label="Questionnaire uploads">{files.questionnaireFiles.map((x: any) => (
            <li key={x.id}><Row title={x.filename} support={`${x.questionKey} · ${size(x.size)} · ${dt(x.at)}`} end={<a className="ws-small" href={x.href} download={x.filename} aria-label={`Download ${x.filename}`}>Download</a>} /></li>
          ))}</ul>
        </>
      ) : null}
    </article>
  );
}

function Agents({ a }: { a: any }) {
  return (
    <article className="ws-card" aria-labelledby="dev-agents" style={{ marginTop: 12 }}>
      <h3 id="dev-agents" style={{ margin: 0 }}>Agent activity</h3>
      {a.runs.length ? (
        <>
          <p className="et-sentence">{a.total.runs} recorded run{a.total.runs === 1 ? '' : 's'}, {usd(a.total.costMinor)} recorded cost.</p>
          <p className="ws-note">{a.note}</p>
          <ul className="ws-rows" aria-label="Agent runs">{a.runs.map((r: any) => (
            <li key={r.id}><Row title={`${r.agent}: ${r.taskTitle ?? r.capability}`}
              support={`${dt(r.createdAt)} · cost ${usd(r.costMinor)}${r.durationMs != null ? ` · ran ${fmtMs(r.durationMs)}` : ''} · ${r.model}${r.refusalReason ? ` · ${r.refusalReason}` : ''}`}
              end={<span className={`ws-badge ${stageBadge(r.stage)}`}>{STAGE[r.stage] ?? r.stage}</span>} /></li>
          ))}</ul>
        </>
      ) : <p className="ws-note">No agent has run on this project. Agent runs are recorded when someone runs a job through the Task Desk.</p>}
    </article>
  );
}
