import { useId, useState, type FormEvent } from 'react';
import { View, label, money, post, put, useAction, useResource } from './lib';
import './taskguide.css';

// Explain and Guided Mode for one task (master brief §7, §9). The same
// panel on the Task Desk inbox and on Studio task rows. Explain: objective,
// why, what done looks like, evidence. Guided: the exact steps with links,
// progress saved for you, evidence per step, and the bot alternative only
// when a certified agent exists. Details: department, takeover, API limits,
// modes, estimates, verification evidence, dependencies and owner
// authorizations (Verify resumes the authorized work). The panel scrolls
// inside itself (max 240px / 32vh).

type Tab = 'explain' | 'guided' | 'details';
const NR = 'Not recorded';

export function TaskGuide({ taskId, onChanged }: { taskId: string; onChanged?: () => void }) {
  const [r, reload] = useResource<any>(`/api/tasks/${taskId}/guide`);
  const [tab, setTab] = useState<Tab>('explain');
  const uid = useId().replace(/:/g, '');
  const refresh = () => { reload(); onChanged?.(); };
  return (
    <div className="tg">
      <View r={r} retry={reload} loading="Loading the guide">
        {(g) => (
          <>
            <div className="tg-tabs" role="tablist" aria-label={`Guide for ${g.task.title}`}>
              {(['explain', 'guided', 'details'] as Tab[]).map((t) => (
                <button key={t} type="button" role="tab" id={`${uid}-${t}`} aria-selected={tab === t} aria-controls={`${uid}-panel`} tabIndex={tab === t ? 0 : -1}
                  onClick={() => setTab(t)}
                  onKeyDown={(e) => {
                    const order: Tab[] = ['explain', 'guided', 'details'];
                    const i = order.indexOf(tab);
                    const next = e.key === 'ArrowRight' ? order[(i + 1) % 3] : e.key === 'ArrowLeft' ? order[(i + 2) % 3] : null;
                    if (next) { e.preventDefault(); setTab(next); document.getElementById(`${uid}-${next}`)?.focus(); }
                  }}>
                  {t === 'explain' ? 'Explain' : t === 'guided' ? `Guided${g.guided.steps.length ? ` · ${g.guided.progress.done}/${g.guided.progress.total}` : ''}` : 'Details'}
                </button>
              ))}
            </div>
            <div className="tg-panel" id={`${uid}-panel`} role="tabpanel" aria-labelledby={`${uid}-${tab}`} tabIndex={0}>
              {tab === 'explain' ? <Explain g={g} /> : tab === 'guided' ? <Guided g={g} taskId={taskId} onChanged={refresh} /> : <Details g={g} taskId={taskId} onChanged={refresh} />}
            </div>
          </>
        )}
      </View>
    </div>
  );
}

function List({ items }: { items: string[] }) {
  return <ul className="tg-list">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>;
}

function Explain({ g }: { g: any }) {
  const e = g.explain;
  return (
    <>
      {g.source.kind === 'workflow' ? (
        <p className="tg-src">From the Task Desk workflow <a href={g.source.href}>{g.source.code} {g.source.name}</a>{g.source.sourceId ? ` (field guide ${g.source.sourceId})` : ''}{e.draft ? <span className="tg-chip">Draft, not reviewed</span> : null}</p>
      ) : <p className="tg-src">Written on the task itself (no Task Desk workflow is linked).</p>}
      <h4>Objective</h4><p>{e.objective}</p>
      <h4>Why it matters</h4><List items={e.why} />
      <h4>What done looks like</h4><List items={e.doneLooksLike} />
      <h4>Evidence required</h4><List items={e.evidenceRequired} />
    </>
  );
}

function Guided({ g, taskId, onChanged }: { g: any; taskId: string; onChanged: () => void }) {
  const a = useAction();
  const [adding, setAdding] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [fileRef, setFileRef] = useState('');
  const toggle = (s: any) => void a.run(async () => { await put(`/api/tasks/${taskId}/guide/steps/${s.key}`, { done: !s.done, expectedVersion: s.version }); onChanged(); });
  const addEvidence = (e: FormEvent, s: any) => {
    e.preventDefault();
    void a.run(async () => { await post(`/api/tasks/${taskId}/guide/steps/${s.key}/evidence`, { note: note || null, fileRef: fileRef || null }); setNote(''); setFileRef(''); setAdding(null); onChanged(); }, 'Evidence saved.');
  };
  const bot = g.guided.bot;
  return (
    <>
      {g.guided.steps.length ? (
        <>
          <p className="tg-src">{g.guided.progress.done} of {g.guided.progress.total} steps done (your progress).</p>
          <ol className="tg-steps">
            {g.guided.steps.map((s: any, i: number) => (
              <li key={s.key} className={s.done ? 'done' : undefined}>
                <div className="tg-step">
                  <button type="button" className="tg-done" aria-pressed={s.done} disabled={a.busy} onClick={() => toggle(s)}>
                    <span aria-hidden="true">{s.done ? '✓' : ''}</span><span className="sr">Step {i + 1} done</span>
                  </button>
                  <span className="tg-step-text">{s.text}
                    {s.links.length ? <span className="tg-links">{s.links.map((l: any) => <a key={l.url} href={l.url} target="_blank" rel="noopener noreferrer">{l.label}{l.verified ? '' : ' (unverified)'}<span className="sr"> (opens in a new tab)</span></a>)}</span> : null}
                    {s.evidence.length ? <span className="tg-ev">{s.evidence.length} evidence: {s.evidence.map((x: any) => x.fileRef ?? x.note).join(' · ')}</span> : null}
                  </span>
                  <button type="button" className="tg-link-btn" aria-expanded={adding === s.key} onClick={() => setAdding(adding === s.key ? null : s.key)}>Evidence</button>
                </div>
                {adding === s.key ? (
                  <form className="tg-form" onSubmit={(e) => addEvidence(e, s)}>
                    <label>Note<input value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} /></label>
                    <label>File reference<input value={fileRef} maxLength={500} onChange={(e) => setFileRef(e.target.value)} /></label>
                    <button type="submit" className="sm" disabled={a.busy || (!note.trim() && !fileRef.trim())}>Save evidence</button>
                  </form>
                ) : null}
              </li>
            ))}
          </ol>
        </>
      ) : <p>No written steps yet. Add them to the task or link a Task Desk workflow.</p>}
      {g.guided.links.length ? (
        <>
          <h4>Links</h4>
          <ul className="tg-list">{g.guided.links.map((l: any) => <li key={l.url}><a href={l.url} target="_blank" rel="noopener noreferrer">{l.label}<span className="sr"> (opens in a new tab)</span></a>{l.verified ? '' : ' · unverified'}</li>)}</ul>
        </>
      ) : null}
      <h4>Bot alternative</h4>
      {bot.available ? (
        <>
          <p>A certified agent can draft this for review: {bot.certifiedAgents.join(', ')}. Assign it from the Task Desk workflow; nothing is sent or published by the agent.</p>
          {bot.instructions.length ? <List items={bot.instructions} /> : null}
        </>
      ) : (
        <p>Not available: {bot.reasons.join(' ')}{bot.instructions.length ? ` What an agent would do once certified: ${bot.instructions.join(' ')}` : ''}</p>
      )}
      {a.node}
    </>
  );
}

const mins = (t: any) => (t ? `${t.minMinutes ?? '?'}–${t.maxMinutes ?? '?'} minutes${t.approved ? '' : ' (unapproved estimate)'}` : NR);

function Details({ g, taskId, onChanged }: { g: any; taskId: string; onChanged: () => void }) {
  const d = g.details;
  const a = useAction();
  const verify = (id: string) => void a.run(async () => {
    const r = await post<any>(`/api/task-authorizations/${id}/verify`, {});
    onChanged();
    return r;
  }, 'Verification recorded.');
  return (
    <>
      <dl className="tg-kv">
        <dt>Department</dt><dd>{d.department ? label(d.department) : NR}</dd>
        <dt>Takeover</dt><dd>{d.takeover.activeId ? <a href={d.takeover.href}>Open the takeover</a> : d.takeover.canTakeOver ? <a href={d.takeover.href}>Take over from the Studio project</a> : 'Only the owner takes over a job.'}</dd>
        <dt>API</dt><dd>{d.api.providers.length ? d.api.providers.map((p: any) => `${p.name}: ${label(p.availability)}${p.limits ? `, ${p.limits}` : ''}${p.verified ? '' : ' (unverified)'}`).join(' · ') : NR}</dd>
        <dt>Limits</dt><dd>{d.api.limits ? <>{d.api.limits.value} {d.api.limits.sourceUrl ? <a href={d.api.limits.sourceUrl} target="_blank" rel="noopener noreferrer">source<span className="sr"> (opens in a new tab)</span></a> : null}{d.api.limits.verified ? '' : ' (unverified)'}</> : NR}</dd>
        {d.api.classification ? <><dt>Classification</dt><dd>{d.api.classification.label}</dd></> : null}
        <dt>Manual</dt><dd>{d.modes.manual.available ? 'Available' : d.modes.manual.reason}</dd>
        <dt>Assisted</dt><dd>{d.modes.assisted.available ? 'Available (agent drafts, a person reviews)' : `Not available: ${d.modes.assisted.reason}`}</dd>
        <dt>Autonomous</dt><dd>{d.modes.autonomous.reason}</dd>
        <dt>Time</dt><dd>{mins(d.estimates.time)}</dd>
        <dt>AI credits</dt><dd>Estimate: {NR}. Spent so far: {d.estimates.credits.runs ? `${money(d.estimates.credits.spentMinor)} over ${d.estimates.credits.runs} agent run(s)` : 'none'}.</dd>
        <dt>External cost</dt><dd>{d.estimates.externalCost ? `${money(d.estimates.externalCost.minor, d.estimates.externalCost.currency)}${d.estimates.externalCost.approved ? '' : ' (unapproved)'}` : NR}{d.estimates.pricing ? ` · Pricing: ${d.estimates.pricing.value}${d.estimates.pricing.verified ? '' : ' (unverified)'}` : ''}</dd>
        <dt>Waiting on</dt><dd>{d.dependencies.waitingOn.length ? d.dependencies.waitingOn.map((x: any) => x.title).join(', ') : 'Nothing'}</dd>
        <dt>Unlocks</dt><dd>{d.dependencies.unlocks.length ? d.dependencies.unlocks.map((x: any) => x.title).join(', ') : 'Nothing'}</dd>
      </dl>
      <h4>Verification evidence</h4>
      {d.verification.length ? <ul className="tg-list">{d.verification.map((v: any, i: number) => <li key={i}>{v.label}: {v.ref} <span className="tg-muted">({v.source})</span></li>)}</ul> : <p>{NR}</p>}
      {d.authorizations.length ? (
        <>
          <h4>Owner authorizations</h4>
          <ul className="tg-auth">
            {d.authorizations.map((x: any) => (
              <li key={x.id}>
                <strong>{x.connector_name}</strong> <span className="tg-chip">{x.status === 'verified' ? 'Verified' : x.status === 'failed' ? 'Check failed' : 'Waiting for the owner'}</span>
                {x.status !== 'verified' ? (
                  <>
                    <ol className="tg-list">{x.guide.steps.map((s: string, i: number) => <li key={i}>{s}</li>)}</ol>
                    {x.guide.links.length ? <span className="tg-links">{x.guide.links.map((l: any) => <a key={l.url} href={l.url} target="_blank" rel="noopener noreferrer">{l.label}<span className="sr"> (opens in a new tab)</span></a>)}</span> : null}
                    {x.guide.manual ? <p className="tg-muted">By hand meanwhile: {x.guide.manual}</p> : null}
                    {(x.checks ?? []).length ? <p className="tg-muted">Last check: {x.checks[x.checks.length - 1].checks.map((c: any) => c.detail).join(' ')}</p> : null}
                    {g.canManage ? <button type="button" className="sm" disabled={a.busy} onClick={() => verify(x.id)}>Verify</button> : null}
                  </>
                ) : <p className="tg-muted">Verified {new Date(x.verified_at).toLocaleString()}{x.resumed_to ? ` · this task went to ${label(x.resumed_to)}` : ''}.</p>}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {g.canManage && d.authorizationOptions?.length ? <RequireAuthorization taskId={taskId} options={d.authorizationOptions} onChanged={onChanged} /> : null}
      {a.node}
    </>
  );
}

/** Owner or manager: mark this task as waiting on the owner connecting one of
 *  the company's bound connectors. The task is blocked until Verify passes. */
function RequireAuthorization({ taskId, options, onChanged }: { taskId: string; options: any[]; onChanged: () => void }) {
  const [pick, setPick] = useState('');
  const a = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const o = options[Number(pick)];
    if (!o) return;
    void a.run(async () => { const r = await post<any>(`/api/tasks/${taskId}/authorizations`, { installationId: o.installationId, connectorKey: o.connectorKey }); setPick(''); onChanged(); return r; },
      (r: any) => (r.linked ? 'This task now waits for that authorization.' : 'This task already waits for that authorization.'));
  };
  return (
    <form className="tg-auth-form" onSubmit={submit}>
      <h4>Waiting on an authorization</h4>
      <label>Connector the owner must connect
        <select value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="">Choose a connector</option>
          {options.map((o, i) => <option key={`${o.installationId}-${o.connectorKey}`} value={String(i)}>{o.connectorName} ({label(o.module)})</option>)}
        </select>
      </label>
      <button type="submit" className="sm secondary" disabled={!pick || a.busy}>Mark as waiting</button>
      <p className="tg-muted">The task is blocked until the owner connects it and Verify passes.</p>
      {a.node}
    </form>
  );
}
