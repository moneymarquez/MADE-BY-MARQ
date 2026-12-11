import { useState } from 'react';
import { View, money, post, put, useAction, useAsk, useResource, when } from '../lib';
import { Pill, Switch } from './ui';

// Team → AI workforce: agent runs (lifecycle, cancel, review), budget caps
// with spent and remaining, and pausing an agent on one project. Every
// figure comes from the server's records (agent-runtime.ts); nothing is
// estimated here.

const STAGE_TEXT: Record<string, string> = {
  queued: 'Queued', running: 'Running', awaiting_review: 'Awaiting review', accepted: 'Accepted', rejected: 'Rejected', cancelled: 'Cancelled', failed: 'Failed', refused: 'Refused',
};
const STAGE_TONE: Record<string, string> = { queued: 'pending', running: 'pending', awaiting_review: 'pending', accepted: 'active', rejected: 'declined', cancelled: 'offboarded', failed: 'suspended', refused: 'suspended' };
const StagePill = ({ s }: { s: string }) => <Pill v={STAGE_TONE[s] ?? s}>{STAGE_TEXT[s] ?? s}</Pill>;

interface Run {
  id: string; agent_name: string; task_title: string | null; project_id: string | null; project_name: string | null; client_name: string | null; practice: boolean; capability: string;
  stage: string; refusal_reason: string | null; model: string; provider: string | null; cost_minor: string; estimate_minor: string; input_tokens: number | null; output_tokens: number | null;
  price_verified: boolean | null; queued_at: string; started_at: string | null; finished_at: string | null; reviewed_at: string | null; review_reason: string | null; cancel_requested_at: string | null;
  version: number; practical: boolean; created_at: string; artifact_version_id: string | null; triggered_by_name: string | null; reviewed_by_name: string | null;
}
interface RunList { runs: Run[]; counts: Record<string, number>; gateway: { provider: string; model: string }; flags: { agentActions: boolean } }

export function RunsPanel({ onChange }: { onChange?: () => void }) {
  const [stage, setStage] = useState('');
  const [r, reload] = useResource<RunList>(`/api/agent-runs${stage ? `?stage=${stage}` : ''}`);
  const [gw] = useResource<any>('/api/agent-runtime/gateway');
  const [open, setOpen] = useState<string | null>(null);
  const done = () => { reload(); onChange?.(); };
  return (
    <section className="tm-card" aria-labelledby="tm-runs-h">
      <div className="tm-head">
        <h2 id="tm-runs-h">Agent runs</h2>
        <label className="tm-field" style={{ minWidth: 180 }}>
          <span className="sr-only">Show runs</span>
          <select value={stage} onChange={(e) => setStage(e.target.value)} aria-label="Show runs">
            <option value="">All runs</option>
            {Object.entries(STAGE_TEXT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
      </div>
      <p className="tm-sub">
        Every run is a draft for review: queued, running, then awaiting review until a person accepts or rejects it. Runs are refused before the model is called when the agent is not certified, not assigned, paused, or a budget cap would be exceeded.
        {gw.state === 'ready' ? <> Model: <strong>{gw.data.active.provider}</strong> ({gw.data.active.model}). Live model: {gw.data.live.configured ? 'configured' : `not configured. ${gw.data.live.reason}`}</> : null}
      </p>
      <View r={r} retry={reload}>
        {(d) => (
          <>
            <p className="tm-counts" aria-label="Runs by stage">
              {Object.keys(STAGE_TEXT).filter((k) => d.counts[k]).map((k) => <span key={k}><strong>{d.counts[k]}</strong> {STAGE_TEXT[k]!.toLowerCase()}</span>)}
              {!Object.keys(d.counts).length ? <span>No agent has run yet.</span> : null}
            </p>
            {d.runs.length ? (
              <ul className="tm-people">
                {d.runs.map((x) => (
                  <li key={x.id}>
                    <button type="button" className="tm-person-row tm-run-row" aria-expanded={open === x.id} onClick={() => setOpen(open === x.id ? null : x.id)}>
                      <span>
                        <span className="tm-person-name">{x.task_title ?? 'Task'}</span>
                        <span className="tm-person-meta" style={{ display: 'block' }}>{x.agent_name} · {x.client_name ?? '—'}{x.practice ? ' (practice)' : ''} · {when(x.created_at)} · {money(x.cost_minor)}</span>
                      </span>
                      <StagePill s={x.stage} />
                    </button>
                    {open === x.id ? <RunBody run={x} onDone={done} /> : null}
                  </li>
                ))}
              </ul>
            ) : <p className="tm-muted">No runs{stage ? ' in this stage' : ''}.</p>}
          </>
        )}
      </View>
    </section>
  );
}

function RunBody({ run, onDone }: { run: Run; onDone: () => void }) {
  const [r] = useResource<any>(`/api/agent-runs/${run.id}`);
  const a = useAction();
  const q = useAsk();
  const [rej, setRej] = useState({ reason: '', scope: 'client' });
  const reviewable = run.stage === 'awaiting_review' && !run.practical;
  const cancellable = (run.stage === 'queued' || run.stage === 'running') && !run.cancel_requested_at;
  return (
    <div className="tm-person-body">
      <div className="tm-section">
        <h3>Run</h3>
        <ul className="tm-kv">
          <li><span>Capability</span><span>{run.capability.replace(/_/g, ' ')}</span></li>
          <li><span>Model</span><span>{run.provider ?? '—'} · {run.model}{run.price_verified === false ? ' (price unconfirmed)' : ''}</span></li>
          <li><span>Cost</span><span>{money(run.cost_minor)} of {money(run.estimate_minor)} estimated</span></li>
          <li><span>Tokens</span><span>{run.input_tokens === null ? 'Not recorded' : `${run.input_tokens} in · ${run.output_tokens ?? 0} out`}</span></li>
          <li><span>Started by</span><span>{run.triggered_by_name ?? '—'}</span></li>
          {run.reviewed_by_name ? <li><span>Reviewed by</span><span>{run.reviewed_by_name} · {when(run.reviewed_at)}</span></li> : null}
        </ul>
        {run.practical && run.stage === 'awaiting_review' ? <p className="tm-small tm-muted" style={{ marginTop: 8 }}>A practical run: a person verifies it on the practical attempt in the Academy.</p> : null}
        {run.refusal_reason ? <p className="tm-note" style={{ marginTop: 8 }}>{run.refusal_reason}</p> : null}
        {run.review_reason ? <p className="tm-small" style={{ marginTop: 8 }}>Review note: {run.review_reason}</p> : null}
        {run.artifact_version_id && run.project_id ? <p className="tm-small" style={{ marginTop: 8 }}><a href={`/app/projects/${run.project_id}`}>Open the draft in {run.project_name}</a></p> : null}
      </div>
      <div className="tm-section">
        <h3>Evidence</h3>
        <View r={r}>
          {(d) => (
            <>
              <ol className="tm-ol">
                {(d.step_log as Array<{ at: string; step: string; reason?: string; cost_minor?: number; documents?: number; redactions?: number }>).map((s, i) => (
                  <li key={i}>{STAGE_TEXT[s.step] ?? s.step.replace(/_/g, ' ')} · {when(s.at)}{s.documents !== undefined ? ` · ${s.documents} document(s), ${s.redactions ?? 0} credential(s) redacted` : ''}{s.reason ? ` · ${s.reason}` : ''}</li>
                ))}
              </ol>
              {d.context_refs.length ? <p className="tm-small tm-muted" style={{ marginTop: 8 }}>Context given (all as untrusted data): {d.context_refs.map((c: any) => c.kind.replace(/_/g, ' ')).join(', ')}.</p> : null}
            </>
          )}
        </View>
      </div>
      {reviewable || cancellable ? (
        <div className="tm-section span">
          {cancellable ? (
            <button type="button" className="tm-btn danger" disabled={a.busy} onClick={() => void (async () => {
              const v = await q.ask({ title: 'Cancel this run?', fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true }], confirmLabel: 'Cancel run', danger: true });
              if (v) await a.run(async () => post(`/api/agent-runs/${run.id}/cancel`, { reason: v.reason }), (x: any) => (x.cancelRequested ? 'Cancel requested; the run stops at its next checkpoint and any draft is discarded.' : 'Run cancelled.')).then(onDone);
            })()}>Cancel run</button>
          ) : null}
          {reviewable ? (
            <div className="tm-stage-list">
              <div className="tm-row">
                <button type="button" className="tm-btn" disabled={a.busy} onClick={() => void a.run(async () => post(`/api/agent-runs/${run.id}/review`, { decision: 'accepted', expectedVersion: run.version }), 'Accepted. The draft is now the task’s evidence.').then(onDone)}>Accept draft</button>
              </div>
              <form className="tm-stage-list" onSubmit={(e) => { e.preventDefault(); void a.run(async () => post(`/api/agent-runs/${run.id}/review`, { decision: 'rejected', reason: rej.reason, lessonScope: rej.scope, expectedVersion: run.version }),
                (x: any) => (x.revoked ? { ok: true, text: 'Rejected. The reason is now a lesson candidate. The rejection rate crossed the limit, so this capability was revoked.' } : 'Rejected. The reason is now a lesson candidate in the Academy.')).then(onDone); }}>
                <label className="tm-field"><span>Why reject it</span><textarea required minLength={5} maxLength={4000} value={rej.reason} onChange={(e) => setRej({ ...rej, reason: e.target.value })} /></label>
                <label className="tm-field"><span>Lesson applies to</span>
                  <select value={rej.scope} onChange={(e) => setRej({ ...rej, scope: e.target.value })}>
                    <option value="client">This client</option><option value="department">This department</option><option value="agency">The whole agency</option>
                  </select>
                </label>
                <div className="tm-row"><button type="submit" className="tm-btn secondary" disabled={a.busy}>Reject draft</button></div>
              </form>
            </div>
          ) : null}
        </div>
      ) : null}
      {a.node}
      {q.node}
    </div>
  );
}

interface CapRow { capMinor: number | null; spentMinor: number; reservedMinor: number; remainingMinor: number | null }
interface Budgets {
  note: string;
  agents: Array<CapRow & { id: string; name: string; status: string; runs: number }>;
  projects: Array<CapRow & { id: string; name: string; clientName: string; practice: boolean; runs: number; version: number }>;
  tasks: Array<CapRow & { id: string; title: string; projectName: string; runs: number; version: number }>;
}

const capText = (c: CapRow) => c.capMinor === null
  ? `${money(c.spentMinor)} spent · no cap`
  : `${money(c.spentMinor)} spent${c.reservedMinor ? ` · ${money(c.reservedMinor)} reserved` : ''} of ${money(c.capMinor)} · ${money(c.remainingMinor ?? 0)} left`;

export function BudgetsPanel({ owner }: { owner: boolean }) {
  const [r, reload] = useResource<Budgets>('/api/agent-budgets');
  const a = useAction();
  const q = useAsk();
  const setCap = (scope: 'agent' | 'project' | 'task', id: string, name: string, cur: number | null, version: number) => void (async () => {
    const v = await q.ask({ title: `Budget cap: ${name}`, body: 'In US dollars. Runs that would go over it are refused before they start.', fields: [{ name: 'cap', label: 'Cap (USD)', type: 'number', min: 0, required: true, initial: cur === null ? '' : cur / 100 }], confirmLabel: 'Save cap' });
    if (v) await a.run(async () => put('/api/agent-budgets', { scope, id, capMinor: Math.round(Number(v.cap) * 100), expectedVersion: version }), 'Cap saved.').then(reload);
  })();
  const clearCap = (scope: 'project' | 'task', id: string, version: number) => void a.run(async () => put('/api/agent-budgets', { scope, id, capMinor: null, expectedVersion: version }), 'Cap removed.').then(reload);
  const rows = (title: string, items: Array<CapRow & { id: string; label: string; meta: string; version: number }>, scope: 'agent' | 'project' | 'task') => (
    <div className="tm-section">
      <h3>{title}</h3>
      {items.length ? (
        <ul className="tm-kv">
          {items.map((x) => (
            <li key={x.id} className="tm-wrap">
              <span><strong style={{ color: 'var(--m-ink)' }}>{x.label}</strong><br />{x.meta}</span>
              <span>{capText(x)}{owner ? (
                <span className="tm-row" style={{ justifyContent: 'flex-end', marginTop: 4 }}>
                  <button type="button" className="tm-btn secondary" disabled={a.busy} onClick={() => setCap(scope, x.id, x.label, x.capMinor, x.version)}>{x.capMinor === null ? 'Set cap' : 'Change cap'}</button>
                  {scope !== 'agent' && x.capMinor !== null ? <button type="button" className="tm-btn secondary" disabled={a.busy} onClick={() => clearCap(scope, x.id, x.version)}>Remove cap</button> : null}
                </span>
              ) : null}</span>
            </li>
          ))}
        </ul>
      ) : <p className="tm-muted tm-small">None yet.</p>}
    </div>
  );
  return (
    <section className="tm-card" aria-labelledby="tm-budgets-h">
      <h2 id="tm-budgets-h">Budgets</h2>
      <p className="tm-sub">Caps per agent, project and task. Spent is what recorded runs cost; reserved is held by runs still in progress. {owner ? 'Changing a cap asks for your authenticator code.' : 'The owner sets caps.'}</p>
      <View r={r} retry={reload}>
        {(d) => (
          <>
            <p className="tm-small tm-muted">{d.note}</p>
            {rows('Agents', d.agents.map((x) => ({ ...x, label: x.name, meta: `${x.runs} run(s)`, version: 0 })), 'agent')}
            {rows('Projects', d.projects.map((x) => ({ ...x, label: x.name, meta: `${x.clientName}${x.practice ? ' (practice)' : ''} · ${x.runs} run(s)` })), 'project')}
            {rows('Tasks', d.tasks.map((x) => ({ ...x, label: x.title, meta: `${x.projectName} · ${x.runs} run(s)` })), 'task')}
          </>
        )}
      </View>
      {a.node}
      {q.node}
    </section>
  );
}

/** One switch per project assignment: on = the agent works there. */
export function AssignmentSwitches({ assignments, onDone }: { assignments: Array<{ agent_id: string; project_id: string; agent_name: string; project_name: string; paused_at: string | null; pause_reason: string | null }>; onDone: () => void }) {
  const a = useAction();
  if (!assignments.length) return null;
  return (
    <section className="tm-card" aria-labelledby="tm-assign-h">
      <h2 id="tm-assign-h">Assignments</h2>
      <p className="tm-sub">Turn an agent off on one project to pause it there. Its queued runs are cancelled and running ones stop at their next checkpoint.</p>
      <div>
        {assignments.map((x) => (
          <Switch key={`${x.agent_id}:${x.project_id}`} label={`${x.agent_name} on ${x.project_name}`} help={x.paused_at ? `Paused ${when(x.paused_at)}${x.pause_reason ? `: ${x.pause_reason}` : ''}` : 'Working'}
            checked={!x.paused_at} disabled={a.busy}
            onChange={(on) => void a.run(async () => post(`/api/agents/${x.agent_id}/projects/${x.project_id}/pause`, { paused: !on }), on ? 'Resumed.' : 'Paused on this project.').then(onDone)} />
        ))}
      </div>
      {a.node}
    </section>
  );
}
