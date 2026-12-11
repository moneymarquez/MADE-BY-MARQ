import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { View, money, post, put, useAction, useResource, when } from '../lib';
import { Row, deptLabel, shortDate, statusLabel } from './parts';
import './collab.css';

// War Room for one client project (master brief §8, §14; run 2 WS-B).
// Everything shown comes from /api/war-rooms/:id: event notes written by
// the server (no model), people's messages, @mentions that create tracked
// assignments, agent drafts the supervised runner recorded, and usage from
// agent_runs. Agents never "reply" here: a run either leaves a draft to
// review or a note saying exactly why it did not run.

/* eslint-disable @typescript-eslint/no-explicit-any */
const newKey = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const MODES = [
  { key: 'efficient', label: 'Efficient', help: 'Event notes only. Agents run only when someone presses Run on an assignment.' },
  { key: 'deep', label: 'Deep collaboration', help: 'The specialists you choose run as soon as they are assigned, within the spend cap. Every run still passes the agent gate.' },
  { key: 'manual', label: 'Manual', help: 'Pick the agents for each message; they run when it is sent, through the agent gate.' },
] as const;
const EVENT: Record<string, string> = {
  status_changed: 'Status', handoff: 'Handoff', dependency_unblocked: 'Unblocked', review_requested: 'Review requested', run_proposed: 'Draft ready', run_refused: 'Did not run',
  run_accepted: 'Accepted', run_rejected: 'Rejected', assignment_created: 'Assignment', mention: 'Mention', mode_changed: 'Mode', paused: 'Paused', resumed: 'Resumed', finding: 'Check', opportunity: 'Opportunity',
};

export function Switch({ label, help, checked, onChange, disabled }: { label: ReactNode; help?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="cb-switch-row">
      <span id={`${id}-l`} className="cb-switch-label">{label}{help ? <span className="cb-switch-help" id={`${id}-h`}>{help}</span> : null}</span>
      <button type="button" role="switch" className="cb-switch" aria-checked={checked} aria-labelledby={`${id}-l`} aria-describedby={help ? `${id}-h` : undefined}
        aria-disabled={disabled || undefined} onClick={() => { if (!disabled) onChange(!checked); }} />
    </div>
  );
}

export function WarRoomPanel({ projectId, compact = false }: { projectId: string; compact?: boolean }) {
  const [r, reload] = useResource<any>(`/api/war-rooms/${projectId}`);
  return (
    <View r={r} retry={reload} loading="Loading the War Room">
      {(d) => !d.threadId ? <p className="ws-note">{d.note}</p> : (
        <div className={compact ? 'cb-room compact' : 'cb-room'}>
          <ModeBar d={d} reload={reload} />
          <div className="cb-grid">
            <section aria-labelledby={`wr-log-${projectId}`} className="cb-main">
              <h2 id={`wr-log-${projectId}`} className="ws-h2">Coordination</h2>
              <Messages d={d} reload={reload} />
              <Composer d={d} reload={reload} />
            </section>
            <aside className="cb-side" aria-label="Assignments, usage and summary">
              <Assignments d={d} reload={reload} />
              <Usage d={d} />
              <Summary projectId={projectId} />
              <section aria-labelledby={`wr-who-${projectId}`}>
                <h2 id={`wr-who-${projectId}`} className="ws-h2">Participants</h2>
                <ul className="ws-rows ws-card">{d.participants.map((p: any, i: number) => <li key={i}><Row title={p.name ?? 'Unknown'} support={p.kind === 'agent' ? `Agent · ${p.status === 'active' ? 'active' : `${p.status}, no model running`}` : p.kind === 'orchestrator' ? 'Orchestrator · runs only through the agent gate' : 'Team member'} /></li>)}</ul>
              </section>
            </aside>
          </div>
        </div>
      )}
    </View>
  );
}

function ModeBar({ d, reload }: { d: any; reload: () => void }) {
  const s = d.settings;
  const a = useAction();
  const [edit, setEdit] = useState(false);
  const pause = () => a.run(async () => { await post(`/api/war-rooms/${d.projectId}/pause`, { paused: !s.paused, reason: null }); reload(); }, s.paused ? 'Agent activity resumed.' : 'Agent activity paused.');
  return (
    <div className="ws-card cb-modebar">
      <div className="cb-modebar-row">
        <div>
          <span className="ws-row-title">{s.modeLabel}{s.paused ? <span className="ws-badge warn cb-gap">Paused</span> : null}</span>
          <span className="ws-row-support">{MODES.find((m) => m.key === s.mode)?.help}{s.paused && s.pausedReason ? ` Paused: ${s.pausedReason}` : ''}</span>
          {!d.agentActions ? <span className="ws-row-support">Agent actions are switched off for this workspace, so every run is refused by the gate until the owner turns them on.</span> : null}
        </div>
        <div className="ws-actions cb-modebar-actions">
          {d.canPause ? <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void pause()}>{s.paused ? 'Resume agents' : 'Pause agents'}</button> : null}
          {d.canConfigure ? <button type="button" className="secondary sm" aria-expanded={edit} onClick={() => setEdit(!edit)}>Mode and budget</button> : null}
        </div>
      </div>
      {a.node}
      {edit ? <Settings d={d} onDone={() => { setEdit(false); reload(); }} /> : null}
    </div>
  );
}

function Settings({ d, onDone }: { d: any; onDone: () => void }) {
  const s = d.settings;
  const [mode, setMode] = useState<string>(s.mode);
  const [specialists, setSpecialists] = useState<string[]>(s.specialists);
  const [cap, setCap] = useState(s.budgetCapMinor == null ? '' : (s.budgetCapMinor / 100).toFixed(2));
  const a = useAction();
  const agents = d.mentionable.filter((x: any) => x.kind === 'agent');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const capMinor = cap.trim() === '' ? null : Math.round(Number(cap) * 100);
    if (capMinor != null && (!Number.isFinite(capMinor) || capMinor < 0)) { a.setMsg({ ok: false, text: 'Enter the cap in dollars, or leave it empty for no cap.' }); return; }
    void a.run(async () => { await put(`/api/war-rooms/${d.projectId}/settings`, { mode, specialists: mode === 'deep' ? specialists : [], budgetCapMinor: capMinor, expectedVersion: s.version }); onDone(); }, 'Saved.');
  };
  return (
    <form className="ws-form cb-settings" onSubmit={submit} aria-label="War Room mode and budget">
      <div className="ws-tabs" role="group" aria-label="Mode">
        {MODES.map((m) => <button key={m.key} type="button" aria-pressed={mode === m.key} onClick={() => setMode(m.key)}>{m.label}</button>)}
      </div>
      <p className="ws-note">{MODES.find((m) => m.key === mode)?.help}</p>
      {mode === 'deep' ? (
        <fieldset className="ws-fieldset"><legend>Specialists</legend>
          {agents.length ? agents.map((ag: any) => <Switch key={ag.id} label={ag.name} help={`${ag.role}${ag.assigned ? '' : ' · not assigned to this project, so the gate refuses its runs'}`}
            checked={specialists.includes(ag.id)} onChange={(v) => setSpecialists((x) => (v ? [...x, ag.id] : x.filter((y) => y !== ag.id)))} />) : <p className="ws-note">No agents exist yet. Create them in Team → Academy.</p>}
        </fieldset>
      ) : null}
      <label>War Room agent spend cap (USD, empty for none)<input inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value)} /></label>
      <p className="ws-note">Spent so far on this project: {money(d.usage.spentMinor)}. Changing the cap asks for your authenticator code.</p>
      <div className="ws-actions"><button type="submit" disabled={a.busy}>Save</button></div>
      {a.node}
    </form>
  );
}

function Messages({ d, reload }: { d: any; reload: () => void }) {
  const a = useAction();
  const reviewIt = (id: string, decision: 'accepted' | 'rejected') => a.run(async () => { await post(`/api/ai/messages/${id}/review`, { decision }); reload(); }, decision === 'accepted' ? 'Accepted.' : 'Rejected.');
  if (!d.messages.length) return <p className="ws-note">No messages yet.</p>;
  return (
    <>
      <ol className="ws-msgs cb-msgs" aria-label="War Room messages" tabIndex={0}>
        {d.messages.map((m: any) => (
          <li key={m.id} className={m.author_kind}>
            <span className="who">{m.author_kind === 'system' ? (EVENT[m.event_kind] ?? 'Status note') : m.author_name}{m.kind === 'agent_output' ? ' · draft from the agent runner' : ''} · {when(m.created_at)}</span>
            <span className="cb-body">{m.body}</span>
            {m.mentions?.length ? <span className="cb-chips">{m.mentions.map((x: any) => <span key={`${x.kind}${x.id}`} className="ws-badge info">@{x.name}{x.assignmentId ? ' · assigned' : ''}</span>)}</span> : null}
            {m.attachments?.length ? <span className="cb-chips">{m.attachments.map((x: any) => <span key={x.id} className="ws-badge">{x.kind === 'task' ? 'Task' : 'File'}: {x.label}</span>)}</span> : null}
            {m.kind === 'agent_output' ? (m.review ? <span className="ws-row-support">Review: {m.review}</span>
              : d.canRun ? <span className="ws-actions"><button type="button" className="secondary sm" disabled={a.busy} onClick={() => void reviewIt(m.id, 'accepted')}>Accept draft</button>
                <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void reviewIt(m.id, 'rejected')}>Reject draft</button></span> : <span className="ws-row-support">Waiting for review.</span>) : null}
          </li>
        ))}
      </ol>
      {a.node}
    </>
  );
}

function Composer({ d, reload }: { d: any; reload: () => void }) {
  const [body, setBody] = useState('');
  const [mentions, setMentions] = useState<Array<{ kind: string; id: string; name: string; assign: boolean }>>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [atts, setAtts] = useState<Array<{ kind: string; id: string; label: string }>>([]);
  const [who, setWho] = useState('');
  const [what, setWhat] = useState('');
  const a = useAction();
  const uid = useId();
  const manual = d.settings.mode === 'manual';
  const addMention = () => {
    const x = d.mentionable.find((y: any) => `${y.kind}:${y.id}` === who);
    if (!x || mentions.some((y) => y.kind === x.kind && y.id === x.id)) return;
    setMentions([...mentions, { kind: x.kind, id: x.id, name: x.name, assign: x.kind === 'agent' }]);
    setBody((b) => `${b}${b && !b.endsWith(' ') ? ' ' : ''}@${x.name} `);
    setWho('');
  };
  const addAtt = () => {
    const x = d.attachable.find((y: any) => `${y.kind}:${y.id}` === what);
    if (x && !atts.some((y) => y.id === x.id)) setAtts([...atts, x]);
    setWhat('');
  };
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (!body.trim()) return;
    void a.run(() => post<any>(`/api/war-rooms/${d.projectId}/messages`, {
      body: body.trim(), mentions: mentions.map(({ kind, id, assign }) => ({ kind, id, assign })), agentIds: manual ? picked : [],
      attachments: atts.map(({ kind, id }) => ({ kind, id })), idempotencyKey: newKey(),
    }), (r) => {
      const runs = r.assignments.filter((x: any) => x.run);
      const refused = runs.filter((x: any) => x.run.status !== 'proposed');
      return refused.length ? { ok: false, text: `Posted. ${r.assignments.length} assignment(s) created; ${refused.length} run(s) did not start: ${refused[0].run.reason}` }
        : `Posted.${r.assignments.length ? ` ${r.assignments.length} assignment(s) created.` : ''}${runs.length ? ` ${runs.length} draft(s) ready for review.` : ''}`;
    }).then((r) => { if (r) { setBody(''); setMentions([]); setPicked([]); setAtts([]); reload(); } });
  };
  const agents = d.mentionable.filter((x: any) => x.kind === 'agent');
  return (
    <form className="ws-form cb-composer" onSubmit={send} aria-label="Message the War Room">
      <label htmlFor={`${uid}-body`}>Message</label>
      <textarea id={`${uid}-body`} required maxLength={8000} value={body} onChange={(e) => setBody(e.target.value)}
        placeholder={'@mention an agent or a person. Put acceptance criteria on lines starting with "- ".'} />
      <div className="cb-pick">
        <label>Mention
          <select value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">Choose an agent or a person</option>
            <optgroup label="Agents">{agents.map((x: any) => <option key={x.id} value={`agent:${x.id}`}>{x.name} · {x.role}</option>)}</optgroup>
            <optgroup label="People">{d.mentionable.filter((x: any) => x.kind === 'membership').map((x: any) => <option key={x.id} value={`membership:${x.id}`}>{x.name}</option>)}</optgroup>
          </select></label>
        <button type="button" className="secondary sm" onClick={addMention} disabled={!who}>Add mention</button>
      </div>
      {mentions.length ? (
        <div className="cb-mentions">
          {mentions.map((x) => (
            <div key={`${x.kind}${x.id}`} className="cb-mention">
              <Switch label={`Assign to @${x.name} as a task`} help={x.kind === 'agent' ? 'Creates a tracked task with the acceptance criteria. The agent runs only through the agent gate.' : 'Creates a task for this person and notifies them.'}
                checked={x.assign} onChange={(v) => setMentions(mentions.map((y) => (y === x ? { ...y, assign: v } : y)))} />
              <button type="button" className="secondary sm" onClick={() => setMentions(mentions.filter((y) => y !== x))}>Remove @{x.name}</button>
            </div>
          ))}
        </div>
      ) : null}
      {manual ? (
        <fieldset className="ws-fieldset"><legend>Send to agents (Manual mode)</legend>
          {agents.map((ag: any) => <Switch key={ag.id} label={ag.name} help={ag.role} checked={picked.includes(ag.id)} onChange={(v) => setPicked((x) => (v ? [...x, ag.id] : x.filter((y) => y !== ag.id)))} />)}
        </fieldset>
      ) : null}
      <div className="cb-pick">
        <label>Attach a project file or task
          <select value={what} onChange={(e) => setWhat(e.target.value)}>
            <option value="">{d.attachable.length ? 'Choose' : 'Nothing to attach yet'}</option>
            {d.attachable.map((x: any) => <option key={x.id} value={`${x.kind}:${x.id}`}>{x.kind === 'task' ? 'Task' : 'File'}: {x.label}</option>)}
          </select></label>
        <button type="button" className="secondary sm" onClick={addAtt} disabled={!what}>Attach</button>
      </div>
      {atts.length ? <span className="cb-chips">{atts.map((x) => <button key={x.id} type="button" className="ws-badge cb-chip-btn" onClick={() => setAtts(atts.filter((y) => y !== x))} aria-label={`Remove attachment ${x.label}`}>{x.label} ×</button>)}</span> : null}
      <div className="ws-actions"><button type="submit" disabled={a.busy || !body.trim()}>Post</button></div>
      {a.node}
    </form>
  );
}

function Assignments({ d, reload }: { d: any; reload: () => void }) {
  const a = useAction();
  const open = d.assignments.filter((x: any) => !['done', 'cancelled'].includes(x.task_status));
  const run = (id: string) => a.run(() => post<any>(`/api/war-room-assignments/${id}/run`, { idempotencyKey: newKey() }),
    (r) => (r.status === 'proposed' ? 'Draft ready for review.' : { ok: false, text: `Did not run: ${r.reason ?? r.status}` })).then(() => reload());
  return (
    <section aria-labelledby={`wr-as-${d.projectId}`}>
      <h2 id={`wr-as-${d.projectId}`} className="ws-h2">Open assignments</h2>
      {open.length ? (
        <ul className="ws-rows ws-card">
          {open.map((x: any) => (
            <li key={x.id}>
              <details className="ws-details">
                <summary className="ws-row"><span className="ws-row-text"><span className="ws-row-title">{x.title}</span>
                  <span className="ws-row-support">{x.target_name} · {deptLabel(x.department)} · {statusLabel(x.task_status)}{x.last_run_status ? ` · last run ${x.last_run_status}` : ''}</span></span></summary>
                <div className="cb-detail">
                  <h3 className="ws-h3">Acceptance criteria</h3>
                  <ul className="cb-list">{x.acceptance_criteria.map((c: string, i: number) => <li key={i}>{c}</li>)}</ul>
                  {x.last_run_reason ? <p className="ws-note">Last run: {x.last_run_reason}</p> : null}
                  {x.target_kind === 'agent' && d.canRun ? (
                    <div className="ws-actions"><button type="button" className="secondary sm" disabled={a.busy || d.settings.paused} onClick={() => void run(x.id)}>Run {x.target_name}</button>
                      {d.settings.paused ? <span className="ws-note">Resume agents to run.</span> : null}</div>
                  ) : null}
                </div>
              </details>
            </li>
          ))}
        </ul>
      ) : <p className="ws-note">None. @mention an agent or a person with a request to create one.</p>}
      {a.node}
    </section>
  );
}

function Usage({ d }: { d: any }) {
  const u = d.usage;
  return (
    <section aria-labelledby={`wr-use-${d.projectId}`}>
      <h2 id={`wr-use-${d.projectId}`} className="ws-h2">Usage and budget</h2>
      <div className="ws-card">
        <dl className="ws-kv" style={{ marginTop: 0 }}>
          <dt>Agent spend on this project</dt><dd>{money(u.spentMinor)}</dd>
          <dt>This month</dt><dd>{money(u.monthMinor)}</dd>
          <dt>War Room cap</dt><dd>{u.capMinor == null ? 'No cap' : `${money(u.capMinor)} (${money(u.remainingMinor)} left)`}</dd>
          <dt>Runs</dt><dd>{u.runs} ({u.proposed} drafts, {u.refused} refused, {u.failed} failed)</dd>
        </dl>
        {u.byAgent.length ? <ul className="ws-rows" style={{ marginTop: 12 }}>{u.byAgent.map((x: any) => <li key={x.agentId}><Row title={x.name} support={`${x.runs} run(s) · ${money(x.costMinor)} here · agent budget ${money(x.spentMinor)} of ${money(x.budgetMinor)} used`} /></li>)}</ul> : null}
        <p className="ws-note">{u.source}</p>
      </div>
    </section>
  );
}

function Summary({ projectId }: { projectId: string }) {
  const [days, setDays] = useState<7 | 30 | null>(null);
  const today = new Date();
  const from = days ? new Date(today.getTime() - days * 86400_000).toISOString().slice(0, 10) : null;
  const [r, reload] = useResource<any>(days ? `/api/war-rooms/${projectId}/summary?from=${from}&to=${today.toISOString().slice(0, 10)}` : null);
  return (
    <section aria-labelledby={`wr-sum-${projectId}`}>
      <h2 id={`wr-sum-${projectId}`} className="ws-h2">Summary</h2>
      <div className="ws-tabs" role="group" aria-label="Summary period">
        <button type="button" aria-pressed={days === 7} onClick={() => setDays(7)}>Last 7 days</button>
        <button type="button" aria-pressed={days === 30} onClick={() => setDays(30)}>Last 30 days</button>
      </div>
      {days ? (
        <View r={r} retry={reload}>
          {(s) => !s.available ? <p className="ws-note">{s.reason}</p> : (
            <div className="ws-card" style={{ marginTop: 12 }}>
              <dl className="ws-kv" style={{ marginTop: 0 }}>
                <dt>Status changes</dt><dd>{s.highlights.statusChanges}</dd>
                <dt>Handoffs</dt><dd>{s.highlights.handoffs}</dd>
                <dt>Work unblocked</dt><dd>{s.highlights.unblocked}</dd>
                <dt>Reviews requested</dt><dd>{s.highlights.reviewsRequested}</dd>
                <dt>Drafts accepted / rejected</dt><dd>{s.highlights.runsAccepted} / {s.highlights.runsRejected}</dd>
                <dt>Messages from people</dt><dd>{s.highlights.humanMessages}</dd>
                <dt>Assignments created</dt><dd>{s.highlights.assignmentsCreated}</dd>
                <dt>Agent runs</dt><dd>{s.runs.count} · {money(s.runs.costMinor)}</dd>
              </dl>
              <h3 className="ws-h3" style={{ marginTop: 16 }}>Decisions</h3>
              {s.decisions.length ? <ul className="cb-list">{s.decisions.map((x: any, i: number) => <li key={i}>{shortDate(x.at)} · {EVENT[x.kind] ?? x.kind}{x.task ? ` · ${x.task}` : ''}{x.text ? `: ${x.text}` : ''}</li>)}</ul> : <p className="ws-note">None in this period.</p>}
              <h3 className="ws-h3" style={{ marginTop: 16 }}>Open assignments</h3>
              {s.openAssignments.length ? <ul className="cb-list">{s.openAssignments.map((x: any) => <li key={x.id}>{x.title} · {x.assignee} · {statusLabel(x.status)}</li>)}</ul> : <p className="ws-note">None.</p>}
              <p className="ws-note">{s.method}</p>
            </div>
          )}
        </View>
      ) : <p className="ws-note">Choose a period for a digest of events, decisions and open assignments.</p>}
    </section>
  );
}
