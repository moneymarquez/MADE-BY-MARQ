import { useState, type FormEvent } from 'react';
import { View, navigate, post, useAction, useAsk, useResource } from '../lib';
import { Bar, Mark, Row, deptLabel, shortDate, statusLabel } from './parts';
import { DeliveryTargets } from './targets';

// Scaling Map for one project (master brief §8, W2): Roadmap, Live
// execution, Dependencies and War Room over the same records (approved
// plan, real tasks and dependencies, the project's War Room thread). The
// server computes every figure; nothing is simulated here.

const VIEWS = [
  { key: 'roadmap', label: 'Roadmap' },
  { key: 'live', label: 'Live execution' },
  { key: 'dependencies', label: 'Dependencies' },
  { key: 'war-room', label: 'War Room' },
] as const;

export function ProjectMap({ id, view, owner }: { id: string; view?: string; owner: boolean }) {
  const current = VIEWS.find((v) => v.key === view)?.key ?? 'roadmap';
  const [r, reload] = useResource<any>(`/api/studio/projects/${id}/map`);
  return (
    <div className="ws">
      <p className="ws-crumb"><a href="/app/studio">Studio</a> / <a href={`/app/studio/project/${id}`}>Project</a> / Scaling Map</p>
      <View r={r} retry={reload} loading="Loading the Scaling Map">
        {(d) => (
          <>
            <h2 className="ws-title">{d.header.clientName}</h2>
            <span className="ws-sub">{d.header.service} · {d.header.status}{d.header.activatedAt ? ` · activated ${shortDate(d.header.activatedAt)}` : ' · not activated'}{d.header.targetDate ? ` · last due date ${shortDate(d.header.targetDate)}` : ''}</span>
            <div className="ws-card ws-section">
              <div className="ws-big"><span className="ws-muted">Verified progress</span><strong>{d.header.progress.percent == null ? 'Not available' : `${d.header.progress.percent}%`}</strong></div>
              <Bar percent={d.header.progress.percent} label="Verified progress" />
              <p className="ws-note">{d.header.progress.total ? `${d.header.progress.done} of ${d.header.progress.total} tasks done; ${d.header.progress.verified} with the evidence they require.` : 'No tasks yet: the roadmap fills in once the owner approves the scaling plan.'}</p>
            </div>
            {current === 'roadmap' && d.header.delivery ? <DeliveryTargets projectId={id} dv={d.header.delivery} reload={reload} /> : null}
            <nav className="ws-tabs" aria-label="Scaling Map views">
              {VIEWS.map((v) => <a key={v.key} href={`/app/scaling-map/project/${id}/${v.key}`} aria-current={v.key === current ? 'page' : undefined}>{v.label}</a>)}
            </nav>
            <div className="ws-section">
              {current === 'roadmap' ? <Roadmap d={d} />
                : current === 'live' ? <Live d={d} id={id} owner={owner} reload={reload} />
                  : current === 'dependencies' ? <Dependencies d={d} />
                    : <WarRoom d={d} reload={reload} />}
            </div>
          </>
        )}
      </View>
    </div>
  );
}

function TaskLine({ t }: { t: any }) {
  return <Row icon={<Mark state={t.status === 'done' ? 'done' : t.status === 'in_progress' || t.status === 'in_review' ? 'current' : 'pending'} className="ws-icon" />} title={t.title} support={`${deptLabel(t.department)} · ${statusLabel(t.status)}${t.assignee ? ` · ${t.assignee.name}` : ''}`} />;
}

function Roadmap({ d }: { d: any }) {
  const rm = d.roadmap;
  const res = rm.resources ?? {};
  return (
    <div className="ws-cols">
      <section aria-labelledby="rm-obj">
        <h2 id="rm-obj" className="ws-h2">Objectives and success measures</h2>
        <div className="ws-card">
          {rm.plan ? (
            <>
              <p className="ws-note" style={{ marginTop: 0 }}>Scaling plan version {rm.plan.version} · {rm.plan.status}{rm.plan.approvedAt ? ` ${shortDate(rm.plan.approvedAt)}` : ''}</p>
              {rm.plan.objectives.length ? <ul className="ws-rows">{rm.plan.objectives.map((o: string, i: number) => <li key={i}><Row title={o} /></li>)}</ul> : <p className="ws-note">No objectives written in the plan.</p>}
              {rm.plan.successMeasures.length ? <ul className="ws-rows">{rm.plan.successMeasures.map((m: any, i: number) => <li key={i}><Row title={m.kpi} support={`${m.from != null ? `from ${m.from} ` : ''}to ${m.to}${m.by ? ` by ${m.by}` : ''} (target, not a promise)`} /></li>)}</ul> : <p className="ws-note">No success measures written in the plan.</p>}
            </>
          ) : <p className="ws-note" style={{ marginTop: 0 }}>No scaling plan yet. It is generated from the approved business plan, questionnaire and contracted services, then approved by the owner.</p>}
        </div>
        <h2 className="ws-h2" style={{ marginTop: 24 }}>Resources</h2>
        <ul className="ws-rows ws-card">
          {[['business_plan', 'Business plan'], ['questionnaire', 'Questionnaire answers'], ['proposal', 'Accepted proposal'], ['agreement', 'Signed agreement']].map(([k, l]) => <li key={k}><Row title={l} support={res[k] ? 'On file' : 'Not available'} /></li>)}
        </ul>
      </section>
      <section aria-labelledby="rm-ms">
        <h2 id="rm-ms" className="ws-h2">Milestones and tasks</h2>
        {rm.milestones.length ? (
          <ul className="ws-rows ws-card">
            {rm.milestones.map((m: any) => (
              <li key={m.key}>
                <details className="ws-details">
                  <summary className="ws-row"><Mark state={m.task?.status === 'done' ? 'done' : m.task && m.task.status !== 'todo' ? 'current' : 'pending'} className="ws-icon" />
                    <span className="ws-row-text"><span className="ws-row-title">{m.title}</span><span className="ws-row-support">{m.task ? `${deptLabel(m.task.department)} · ${statusLabel(m.task.status)}` : 'No task yet (plan not approved)'}{m.dueAt ? ` · due ${shortDate(m.dueAt)}` : ''}</span></span></summary>
                  <p className="ws-note" style={{ marginTop: 0, paddingBottom: 12 }}>{m.dependsOn.length ? `After: ${m.dependsOn.join(', ')}` : 'No prerequisites.'}</p>
                </details>
              </li>
            ))}
          </ul>
        ) : <p className="ws-note" style={{ marginTop: 0 }}>No milestones in the plan.</p>}
        {rm.otherWork.map((g: any) => (
          <div key={g.key} style={{ marginTop: 16 }}>
            <h3 className="ws-h3" style={{ marginBottom: 8 }}>{g.label}</h3>
            <ul className="ws-rows ws-card">{g.tasks.map((t: any) => <li key={t.id}><TaskLine t={t} /></li>)}</ul>
          </div>
        ))}
      </section>
    </div>
  );
}

function Live({ d, id, owner, reload }: { d: any; id: string; owner: boolean; reload: () => void }) {
  const a = useAction();
  const q = useAsk();
  const [noteFor, setNoteFor] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const takeOver = async (t: any) => {
    const v = await q.ask({ title: `Take over: ${t.title}`, body: 'The job is paused, its current version is kept and you become the assignee until you return it.', fields: [{ name: 'reason', label: 'Why are you taking this over?', type: 'textarea', required: true }], confirmLabel: 'Take over' });
    if (!v) return;
    const r = await a.run(() => post<{ takeoverId: string }>(`/api/studio/tasks/${t.id}/takeover`, { reason: v.reason }));
    if (r) navigate(`/app/studio/takeover/${r.takeoverId}`);
  };
  const setDept = async (t: any) => {
    const v = await q.ask({ title: `Department for ${t.title}`, fields: [{ name: 'department', label: 'design, marketing, seo, backend or automation', required: true, initial: t.department ?? '' }], confirmLabel: 'Save' });
    if (!v) return;
    await a.run(async () => { await post(`/api/studio/tasks/${t.id}/department`, { department: String(v.department).toLowerCase() }); reload(); }, 'Department saved.');
  };
  const saveNote = (e: FormEvent, taskId: string) => { e.preventDefault(); void a.run(async () => { await post(`/api/studio/tasks/${taskId}/notes`, { body: note }); setNote(''); setNoteFor(null); reload(); }, 'Note saved.'); };
  if (!d.live.length) return <p className="ws-note">No open work. {d.header.progress.total ? 'Every task is done.' : 'Tasks appear when the plan is approved.'}</p>;
  return (
    <section aria-label="Live execution">
      <p className="ws-note" style={{ marginTop: 0 }}>Ordered by how much other work each task unlocks, then by due date.</p>
      <ul className="ws-rows ws-card" style={{ marginTop: 12 }}>
        {d.live.map((t: any) => (
          <li key={t.id}>
            <details className="ws-details">
              <summary className="ws-row">
                <span className="ws-row-text"><span className="ws-row-title">{t.title}</span>
                  <span className="ws-row-support">{deptLabel(t.department)} · {t.activity}{t.unlocks ? ` · unlocks ${t.unlocks}` : ''}{t.dueAt ? ` · due ${shortDate(t.dueAt)}` : ''}</span></span>
                <span className="ws-row-end">{statusLabel(t.status)}</span>
              </summary>
              <div style={{ paddingBottom: 14 }}>
                <h3 className="ws-h3">Guidance</h3>
                <p className="ws-note" style={{ whiteSpace: 'pre-wrap', maxHeight: 240, overflow: 'auto' }}>{t.guidance || 'No instructions written for this task yet.'}</p>
                <h3 className="ws-h3" style={{ marginTop: 12 }}>Saved notes</h3>
                {t.notes.length ? <ul className="ws-rows">{t.notes.map((n: any, i: number) => <li key={i}><Row title={n.body} support={`${n.author ?? 'Team'} · ${shortDate(n.created_at)}`} /></li>)}</ul> : <p className="ws-note">None.</p>}
                {noteFor === t.id ? (
                  <form className="ws-form" onSubmit={(e) => saveNote(e, t.id)} style={{ marginTop: 8 }}>
                    <label>Note<textarea required maxLength={4000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
                    <div className="ws-actions" style={{ marginTop: 0 }}><button type="submit" disabled={a.busy}>Save note</button><button type="button" className="secondary" onClick={() => setNoteFor(null)}>Cancel</button></div>
                  </form>
                ) : null}
                <div className="ws-actions">
                  {noteFor !== t.id ? <button type="button" className="secondary sm" onClick={() => { setNoteFor(t.id); setNote(''); }}>Add note</button> : null}
                  {t.takeoverId ? <a className="button secondary sm" href={`/app/studio/takeover/${t.takeoverId}`}>Open takeover</a> : owner ? <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void takeOver(t)}>Take over</button> : null}
                  {owner ? <button type="button" className="secondary sm" onClick={() => void setDept(t)}>Set department</button> : null}
                  <a className="button secondary sm" href={`/app/projects/${id}`}>Open task list</a>
                </div>
              </div>
            </details>
          </li>
        ))}
      </ul>
      {a.node}
      {q.node}
    </section>
  );
}

function Dependencies({ d }: { d: any }) {
  const nodes: any[] = d.dependencies.nodes;
  if (!nodes.length) return <p className="ws-note">No tasks, so no dependencies yet.</p>;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const levels = Math.max(...nodes.map((n) => n.depth)) + 1;
  return (
    <>
      <section aria-labelledby="dp-graph">
        <h2 id="dp-graph" className="ws-h2">Graph</h2>
        <p className="ws-note" style={{ marginTop: 0 }}>Columns run left to right: a task waits for the tasks named under it.</p>
        <div className="ws-layers" style={{ marginTop: 12 }}>
          {Array.from({ length: levels }, (_, lvl) => (
            <div key={lvl} className="ws-layer">
              <h3>{lvl === 0 ? 'Can start first' : `Step ${lvl + 1}`}</h3>
              {nodes.filter((n) => n.depth === lvl).map((n) => (
                <div key={n.id} className={`ws-node st-${n.status}`}>
                  <span className="ws-row-title" style={{ fontSize: 15 }}>{n.title}</span>
                  <span className="ws-row-support">{deptLabel(n.department)} · {statusLabel(n.status)}</span>
                  {n.dependsOn.length ? <span className="ws-row-support">Waits for: {n.dependsOn.map((x: string) => byId.get(x)?.title).join(', ')}</span> : null}
                </div>
              ))}
            </div>
          ))}
        </div>
      </section>
      <div className="ws-cols ws-section">
        <section aria-labelledby="dp-block">
          <h2 id="dp-block" className="ws-h2">Blocking other work</h2>
          {d.dependencies.blockers.length ? (
            <ul className="ws-rows ws-card">{d.dependencies.blockers.map((b: any) => <li key={b.task.id}><Row title={b.task.title} support={`Responsible: ${b.responsible ?? 'unassigned'} · holds up ${b.affected.map((x: any) => x.title).join(', ')}`} /></li>)}</ul>
          ) : <p className="ws-note" style={{ marginTop: 0 }}>Nothing open is holding up other work.</p>}
        </section>
        <section aria-labelledby="dp-ind">
          <h2 id="dp-ind" className="ws-h2">Independent work (can continue now)</h2>
          {d.dependencies.independent.length ? <ul className="ws-rows ws-card">{d.dependencies.independent.map((t: any) => <li key={t.id}><TaskLine t={t} /></li>)}</ul> : <p className="ws-note" style={{ marginTop: 0 }}>None.</p>}
        </section>
      </div>
    </>
  );
}

function WarRoom({ d, reload }: { d: any; reload: () => void }) {
  const w = d.warRoom;
  const a = useAction();
  const [body, setBody] = useState('');
  if (!w.threadId) return <p className="ws-note">{w.note}</p>;
  const send = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => { await post(`/api/ai/threads/${w.threadId}/messages`, { body, idempotencyKey: `wr-${crypto.randomUUID()}` }); setBody(''); reload(); });
  };
  return (
    <div className="ws-cols">
      <section aria-labelledby="wr-log">
        <h2 id="wr-log" className="ws-h2">Coordination</h2>
        <p className="ws-note" style={{ marginTop: 0 }}>Mode: efficient. {w.note}</p>
        {w.messages.length ? (
          <ul className="ws-msgs" style={{ marginTop: 12 }}>
            {w.messages.map((m: any) => <li key={m.id} className={m.author_kind}><span className="who">{m.author_kind === 'system' ? 'Status note' : m.author_kind === 'membership' ? 'Team' : m.author_kind} · {shortDate(m.created_at)}</span>{m.body}</li>)}
          </ul>
        ) : <p className="ws-note">No messages yet.</p>}
        <form className="ws-form" onSubmit={send} style={{ marginTop: 12 }}>
          <label>Message the War Room<textarea required maxLength={8000} value={body} onChange={(e) => setBody(e.target.value)} /></label>
          <div className="ws-actions" style={{ marginTop: 0 }}><button type="submit" disabled={a.busy}>Post</button></div>
          {a.node}
        </form>
      </section>
      <section aria-labelledby="wr-who">
        <h2 id="wr-who" className="ws-h2">Participants</h2>
        <ul className="ws-rows ws-card">{w.participants.map((p: any, i: number) => <li key={i}><Row title={p.name ?? 'Unknown'} support={p.kind === 'agent' ? `Agent · ${p.status === 'active' ? 'active' : `${p.status}, no model running`}` : p.kind === 'orchestrator' ? 'Orchestrator · runs only when agent actions are allowed' : 'Team member'} /></li>)}</ul>
        <p className="ws-note">Deep collaboration and manual agent selection need certified agents and a budget; until then the War Room records event notes only.</p>
      </section>
    </div>
  );
}
