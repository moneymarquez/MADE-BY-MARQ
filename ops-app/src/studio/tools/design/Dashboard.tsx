import { useState } from 'react';
import { Empty, View, navigate, post, useAction, useResource } from '../../../lib';
import { Row, shortDate } from '../../parts';
import { KIND_LABEL, STATUS_LABEL } from './doc';

// Design documents across clients (global dashboard, no projectId) or for
// one client project, with real counts only: status, open feedback and the
// revision queue. "New mockup" builds a draft from the client's own
// onboarding answers with a deterministic template.

interface ListData {
  project: { id: string } | null;
  documents: Array<{ id: string; kind: string; title: string; status: string; head_version: number; updated_at: string; client_name: string; open_feedback: number; assigned_to_me: number; resolved_feedback: number }>;
  totals: { documents: number; draft: number; inReview: number; approved: number; openFeedback: number; assignedToMe: number };
  templates: Record<string, Array<{ key: string; label: string; needsAnswers: boolean }>>;
}
interface Source { engagement_id: string; title: string; client_id: string; client_name: string; project_id: string | null; has_answers: boolean }

export const openHref = (id: string) => `${window.location.pathname}?design=${id}`;

export function DesignDashboard({ projectId }: { projectId?: string }) {
  const [status, setStatus] = useState('');
  const qs = new URLSearchParams({ ...(projectId ? { projectId } : {}), ...(status ? { status } : {}) }).toString();
  const [r, reload] = useResource<ListData>(`/api/studio-tools/design/documents${qs ? `?${qs}` : ''}`);
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  return (
    <section className="ws-section dz" aria-labelledby="dz-h">
      <h2 id="dz-h">{projectId ? 'Designs for this client' : 'Design documents'}</h2>
      <View r={r} retry={reload} loading="Loading designs">
        {(d) => (
          <>
            <p className="dz-summary">
              {d.totals.documents
                ? <>{plural(d.totals.documents, 'design')}{projectId ? '' : ' across your clients'}: <b>{d.totals.draft}</b> draft, <b>{d.totals.inReview}</b> in review, <b>{d.totals.approved}</b> approved. <b>{plural(d.totals.openFeedback, 'open revision')}</b> in the revision queue{d.totals.assignedToMe ? <>, <b>{d.totals.assignedToMe}</b> assigned to you</> : null}.</>
                : 'No design documents yet.'}
            </p>
            {d.totals.documents ? (
              <div className="ws-tabs" role="group" aria-label="Filter designs by status">
                {[['', 'All'], ['draft', 'Draft'], ['in_review', 'In review'], ['approved', 'Approved']].map(([k, l]) => <button key={k} type="button" aria-pressed={status === k} onClick={() => setStatus(k!)}>{l}</button>)}
              </div>
            ) : null}
            {d.documents.length ? (
              <ul className="ws-rows ws-card" style={{ marginTop: 12 }} aria-label="Designs">
                {d.documents.map((x) => (
                  <li key={x.id}>
                    <Row href={openHref(x.id)} title={x.title}
                      support={[projectId ? null : x.client_name, KIND_LABEL[x.kind], `Version ${x.head_version}`, x.open_feedback ? `${plural(x.open_feedback, 'open revision')}${x.assigned_to_me ? ` (${x.assigned_to_me} yours)` : ''}` : 'No open revisions', `Updated ${shortDate(x.updated_at)}`].filter(Boolean).join(' · ')}
                      end={<span className={`ws-badge ${x.status === 'approved' ? 'ok' : x.status === 'in_review' ? 'info' : ''}`}>{STATUS_LABEL[x.status]}</span>} />
                  </li>
                ))}
              </ul>
            ) : d.totals.documents ? <p className="ws-note">No designs match this filter.</p> : (
              <Empty title="No designs yet." why="Create a website, logo, social or ad mockup from a client’s onboarding answers below. It starts as a draft for internal review." />
            )}
            <NewMockup projectId={projectId} templates={d.templates} />
          </>
        )}
      </View>
    </section>
  );
}

function NewMockup({ projectId, templates }: { projectId?: string; templates: ListData['templates'] }) {
  const [r] = useResource<Source[]>(`/api/studio-tools/design/sources${projectId ? `?projectId=${projectId}` : ''}`);
  const [engagementId, setEngagementId] = useState('');
  const [kind, setKind] = useState('website');
  const [template, setTemplate] = useState('');
  const [title, setTitle] = useState('');
  const a = useAction();
  const sources = r.state === 'ready' ? r.data : [];
  const src = sources.find((s) => s.engagement_id === engagementId) ?? (sources.length === 1 ? sources[0] : undefined);
  const list = templates[kind] ?? [];
  const tpl = list.find((t) => t.key === template);
  const blocked = tpl?.needsAnswers && src && !src.has_answers;
  const create = async () => {
    if (!src || !tpl) return;
    const res = await a.run(() => post<{ id: string }>('/api/studio-tools/design/documents', { engagementId: src.engagement_id, kind, template: tpl.key, title: title.trim() || null }));
    if (res) navigate(openHref(res.id));
  };
  return (
    <details className="dz-new ws-card">
      <summary><span className="ws-h3">New mockup</span><span className="ws-note" style={{ display: 'block', marginTop: 4 }}>Website, logo and brand kit, social profile and posts, or ad creatives, from the client’s own answers.</span></summary>
      {r.state === 'error' ? <p className="note err" role="alert">{r.failure.message}</p> : r.state === 'loading' ? <p className="ws-note" role="status">Loading clients…</p> : !sources.length ? (
        <p className="ws-note">No client profiles are available to you. Mockups are made for a client profile (onboarding) or a client project you can access.</p>
      ) : (
        <form className="ws-form" style={{ marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); void create(); }}>
          {sources.length > 1 ? (
            <label>Client
              <select value={engagementId} required onChange={(e) => setEngagementId(e.target.value)}>
                <option value="">Choose a client</option>
                {sources.map((s) => <option key={s.engagement_id} value={s.engagement_id}>{s.client_name}{s.has_answers ? '' : ' (no onboarding answers yet)'}</option>)}
              </select>
            </label>
          ) : <p className="ws-note" style={{ margin: 0 }}>Client: <b>{sources[0]!.client_name}</b>{sources[0]!.has_answers ? '' : ' (no onboarding answers yet)'}</p>}
          <label>What to design
            <select value={kind} onChange={(e) => { setKind(e.target.value); setTemplate(''); }}>
              {Object.keys(templates).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
            </select>
          </label>
          <fieldset className="ws-fieldset">
            <legend>Template</legend>
            {list.map((t) => (
              <label key={t.key} className="ws-choice"><input type="radio" name="dz-template" value={t.key} checked={template === t.key} onChange={() => setTemplate(t.key)} /> {t.label}{t.needsAnswers ? '' : ' (no answers needed)'}</label>
            ))}
          </fieldset>
          <label>Title (optional)<input value={title} maxLength={160} onChange={(e) => setTitle(e.target.value)} /></label>
          {blocked ? <p className="ws-note" role="note">This template is built from the client’s onboarding answers, and none are submitted yet. Complete the questionnaire in the client’s onboarding profile, or choose a template that needs no answers.</p> : null}
          <div><button type="submit" disabled={a.busy || !src || !tpl || Boolean(blocked)}>Create draft mockup</button></div>
          {a.node}
        </form>
      )}
    </details>
  );
}
