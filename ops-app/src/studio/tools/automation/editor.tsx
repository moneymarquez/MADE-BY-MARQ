import { useMemo, useState, type FormEvent } from 'react';
import { View, post, put, useAction, useAsk, useResource } from '../../../lib';
import { Canvas, ListView } from './canvas';
import { TYPE_TEXT, type GNode, type Graph, type NodeType } from './graph';
import { StateBadge } from './ui';
import { CATEGORY_TEXT, dt, fmtMs, newKey, usd } from './fmt';

// One workflow: canvas or list view of the SAME graph, a node inspector
// (instructions and settings), the node's revision queue, pause/resume,
// owner takeover/return, mark running, test runs on the deterministic
// simulator, execution history, time-saving estimate (owner assumptions
// only) and the services the workflow would use.

const OPS = [['set_field', 'Set a field (runs in tests)'], ['send_message', 'Send a message'], ['create_record', 'Create a record'], ['update_record', 'Update a record'], ['book_appointment', 'Book an appointment'],
  ['notify_team', 'Notify the team'], ['http_request', 'Call an external service'], ['charge_payment', 'Charge a payment']] as const;
const CONDS = [['equals', 'equals'], ['not_equals', 'does not equal'], ['contains', 'contains'], ['exists', 'has a value'], ['gt', 'is greater than'], ['lt', 'is less than']] as const;
const DEFAULTS: Record<NodeType, Record<string, unknown>> = {
  trigger: { event: 'Describe what starts this workflow' }, condition: { field: 'input', op: 'exists', value: null },
  action: { operation: 'send_message', service: '', field: null, value: null }, ai_step: { outputField: 'ai_output', fixtureOutput: '', agentId: null, code: null },
  wait: { minutes: 60 }, human_approval: { approver: 'owner', question: 'Approve this?' },
};
const OUTCOME: Record<string, string> = { ran: 'Ran', would_do: 'Would do', ai_output: 'AI output', approved: 'Approved', rejected: 'Rejected', waiting_approval: 'Waits for approval', error: 'Error' };
const RUN: Record<string, string> = { passed: 'Passed', failed: 'Failed', stopped: 'Stopped at an approval' };
const parseScalar = (s: string): string | number | boolean | null => (s === '' ? null : s === 'true' ? true : s === 'false' ? false : /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : s);

export function WorkflowEditor({ id, onChanged }: { id: string; onChanged: () => void }) {
  const [r, reload] = useResource<any>(`/api/studio-tools/automation/workflows/${id}`);
  // The editor remounts on every new version (a test run records one), so the
  // last test result is kept here and survives it.
  const last = useState<any>(null);
  return <View r={r} retry={reload} loading="Loading workflow">{(d) => <Editor key={`${d.id}-${d.version}`} d={d} last={last} reload={() => { reload(); onChanged(); }} />}</View>;
}

type LastRun = [any, (v: any) => void];

function Editor({ d, reload, last }: { d: any; reload: () => void; last: LastRun }) {
  const [g, setG] = useState<Graph>(() => structuredClone(d.graph));
  const [dirty, setDirty] = useState(false);
  const [sel, setSel] = useState<string | null>(d.graph.nodes[0]?.key ?? null);
  const [mode, setMode] = useState<'canvas' | 'list'>('canvas');
  const [note, setNote] = useState('');
  const a = useAction();
  const q = useAsk();
  const readOnly = !d.can.edit;
  const edit = (fn: (x: Graph) => Graph) => { setG((x) => fn(structuredClone(x))); setDirty(true); };
  const flagged = useMemo(() => new Set<string>(d.revisions.filter((x: any) => x.status === 'open').map((x: any) => x.node_key)), [d.revisions]);
  const node = g.nodes.find((n) => n.key === sel) ?? null;

  const save = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => {
      const res = await put(`/api/studio-tools/automation/workflows/${d.id}/graph`, { graph: g, expectedVersion: d.version, note: note || null });
      reload();
      return res;
    }, (res: any) => (res.unchanged ? 'Nothing changed.' : `Saved as version ${res.currentVersion}.${res.state === 'testing' && d.state === 'running' ? ' It changed while running, so it is back in testing.' : ''}`));
  };
  const state = async (action: string, title?: string, fieldLabel?: string) => {
    let reason: string | null = null;
    if (title) {
      const v = await q.ask({ title, fields: [{ name: 'reason', label: fieldLabel ?? 'Reason', type: 'textarea', required: true }], confirmLabel: title });
      if (!v) return;
      reason = String(v.reason);
    }
    await a.run(async () => { await post(`/api/studio-tools/automation/workflows/${d.id}/state`, { action, reason, expectedVersion: d.version }); reload(); }, 'Updated.');
  };
  const takeover = async () => {
    if (d.takeover) {
      const v = await q.ask({ title: 'Return the workflow', fields: [{ name: 'note', label: 'What you changed', type: 'textarea', required: true }], confirmLabel: 'Return' });
      if (v) await a.run(async () => { await post(`/api/studio-tools/automation/workflows/${d.id}/return`, { note: v.note }); reload(); }, 'Returned. It is back in the state it was taken in.');
      return;
    }
    const v = await q.ask({ title: 'Take over this workflow', body: 'It is paused while you work on it; only you can edit it until you return it.', fields: [{ name: 'reason', label: 'Why', type: 'textarea', required: true }], confirmLabel: 'Take over' });
    if (v) await a.run(async () => { await post(`/api/studio-tools/automation/workflows/${d.id}/takeover`, { reason: v.reason }); reload(); }, 'You took the workflow over.');
  };

  return (
    <section className="ws-card" aria-labelledby={`wf-${d.id}`} style={{ marginTop: 16 }}>
      <div className="ws-head-row">
        <div>
          <h3 id={`wf-${d.id}`} style={{ margin: 0 }}>{d.name}</h3>
          <span className="ws-row-support">{CATEGORY_TEXT[d.category]} · Version {d.currentVersion}</span>
        </div>
        <StateBadge state={d.state} blocked={d.blocked} />
      </div>
      {d.blocked ? <p className="ws-note" role="note">Blocked: {d.blocked}</p> : null}
      {d.state === 'paused' ? <p className="ws-note">Paused: {d.pausedReason}</p> : null}
      {d.state === 'running' ? <p className="ws-note">Running: {d.runningNote}. Marked by the owner after a passing test; this app does not execute it.</p> : null}
      {d.takeover ? <p className="ws-note" role="note">{d.takeover.byYou ? 'You took this over' : 'The owner took this over'} on {dt(d.takeover.at)}: {d.takeover.reason}{d.takeover.byYou ? '' : ' Editing is locked until it is returned.'}</p> : null}
      <div className="ws-actions">
        {d.state === 'draft' ? <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void state('start_testing')}>Start testing</button> : null}
        {d.can.pause && d.state !== 'paused' ? <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void state('pause', 'Pause workflow', 'Why it is paused')}>Pause</button> : null}
        {d.can.pause && d.state === 'paused' && !d.takeover ? <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void state('resume')}>Resume</button> : null}
        {d.can.markRunning && d.state === 'testing' && !d.takeover ? (
          <button type="button" className="secondary sm" disabled={a.busy || !!d.canMarkRunning} aria-describedby={d.canMarkRunning ? `mr-${d.id}` : undefined}
            onClick={() => void state('mark_running', 'Mark as running', 'Where it runs (the deployment Backend set up)')}>Mark running</button>
        ) : null}
        {d.blockedReason ? <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void state('unblock')}>Clear block</button>
          : <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void state('block', 'Mark blocked', 'What blocks it')}>Mark blocked</button>}
        {d.can.takeover ? <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void takeover()}>{d.takeover ? 'Return' : 'Take over'}</button> : null}
      </div>
      {d.can.markRunning && d.state === 'testing' && d.canMarkRunning ? <p id={`mr-${d.id}`} className="ws-note">{d.canMarkRunning}</p> : null}
      {a.node}
      {q.node}

      <div className="ws-tabs" role="group" aria-label="Workflow view">
        <button type="button" aria-pressed={mode === 'canvas'} onClick={() => setMode('canvas')}>Canvas</button>
        <button type="button" aria-pressed={mode === 'list'} onClick={() => setMode('list')}>List</button>
      </div>
      <div className="et-grid two" style={{ marginTop: 12 }}>
        <div>
          {mode === 'canvas'
            ? <Canvas graph={g} selected={sel} onSelect={setSel} readOnly={readOnly} flagged={flagged}
                onMove={(k, x, y) => edit((x0) => { const n = x0.nodes.find((n) => n.key === k)!; n.x = x; n.y = y; return x0; })}
                onConnect={(from, to) => edit((x0) => connect(x0, from, to, null))} />
            : <ListView graph={g} selected={sel} onSelect={setSel} />}
          {!readOnly ? <AddNode g={g} onAdd={(n) => { edit((x0) => { x0.nodes.push(n); if (sel && x0.nodes.some((m) => m.key === sel) && n.type !== 'trigger') connectInPlace(x0, sel, n.key); return x0; }); setSel(n.key); }} after={sel} /> : null}
          {!readOnly ? (
            <form className="et-inline" onSubmit={save} style={{ marginTop: 12 }} aria-label="Save workflow">
              <label className="ws-field">Version note (optional)<input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></label>
              <button type="submit" disabled={a.busy || !dirty}>Save version</button>
              {dirty ? <button type="button" className="secondary" onClick={() => { setG(structuredClone(d.graph)); setDirty(false); }}>Discard changes</button> : null}
            </form>
          ) : null}
          {dirty ? <p className="ws-note" role="status">Unsaved changes. Tests run the saved version.</p> : null}
          {d.problems.length ? <p className="ws-note">{d.problems.join(' ')}</p> : null}
        </div>
        <div>
          {node ? <Inspector key={node.key} g={g} n={node} readOnly={readOnly} agents={d.agents} edit={edit} onDeleted={() => setSel(null)} />
            : <p className="ws-note">Select a step to change its instructions and settings.</p>}
          {node ? <Revisions d={d} nodeKey={node.key} label={node.label} reload={reload} /> : null}
        </div>
      </div>

      <TestRun d={d} graph={d.graph} disabled={dirty} reload={reload} last={last} />
      <History d={d} />
      <TimeSaving d={d} reload={reload} />
      <h4>Connected services</h4>
      {d.connectedServices.length ? (
        <ul className="ws-rows">{d.connectedServices.map((s: any) => <li key={s.name}><div className="ws-row"><span className="ws-row-text"><span className="ws-row-title">{s.name}</span><span className="ws-row-support">{s.status}: {s.why}</span></span></div></li>)}</ul>
      ) : <p className="ws-note" style={{ marginTop: 0 }}>No step reaches an outside service.</p>}
      <details style={{ marginTop: 12 }}>
        <summary>Versions ({d.versions.length})</summary>
        <ul className="ws-rows">{d.versions.map((v: any) => <li key={v.version}><div className="ws-row"><span className="ws-row-text"><span className="ws-row-title">Version {v.version}</span><span className="ws-row-support">{dt(v.created_at)} · {v.by_name ?? 'Team member'}{v.note ? ` · ${v.note}` : ''}</span></span></div></li>)}</ul>
      </details>
    </section>
  );
}

function connectInPlace(g: Graph, from: string, to: string) {
  const a = g.nodes.find((n) => n.key === from);
  if (!a || a.type === 'condition') return; // a condition's branch is chosen in the inspector
  if (!g.edges.some((e) => e.from === from && e.to === to)) g.edges.push({ from, to, branch: null });
}
function connect(g: Graph, from: string, to: string, branch: 'true' | 'false' | null): Graph {
  const a = g.nodes.find((n) => n.key === from);
  const b = g.nodes.find((n) => n.key === to);
  if (!a || !b || b.type === 'trigger' || from === to) return g;
  const br = a.type === 'condition' ? branch ?? (g.edges.some((e) => e.from === from && e.branch === 'true') ? 'false' : 'true') : null;
  if (!g.edges.some((e) => e.from === from && e.to === to && e.branch === br)) g.edges.push({ from, to, branch: br });
  return g;
}

function AddNode({ g, onAdd, after }: { g: Graph; onAdd: (n: GNode) => void; after: string | null }) {
  const [type, setType] = useState<NodeType>('action');
  const [label, setLabel] = useState('');
  const hasTrigger = g.nodes.some((n) => n.type === 'trigger');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const base = type.replace('_', '-');
    let i = 1;
    while (g.nodes.some((n) => n.key === `${base}-${i}`)) i += 1;
    const prev = g.nodes.find((n) => n.key === after);
    const x = prev ? prev.x + 220 : Math.max(40, ...g.nodes.map((n) => n.x + 220));
    const y = prev ? prev.y : 120;
    onAdd({ key: `${base}-${i}`, label: label.trim() || TYPE_TEXT[type], type, x, y, instructions: '', config: structuredClone(DEFAULTS[type]) as Record<string, any> });
    setLabel('');
  };
  return (
    <form className="et-inline" onSubmit={submit} style={{ marginTop: 12 }} aria-label="Add a step">
      <label className="ws-field">Step type
        <select value={type} onChange={(e) => setType(e.target.value as NodeType)}>
          {(Object.keys(TYPE_TEXT) as NodeType[]).filter((t) => t !== 'trigger' || !hasTrigger).map((t) => <option key={t} value={t}>{TYPE_TEXT[t]}</option>)}
        </select>
      </label>
      <label className="ws-field">Step name<input value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} placeholder={TYPE_TEXT[type]} /></label>
      <button type="submit" className="secondary">Add step</button>
    </form>
  );
}

function Inspector({ g, n, readOnly, agents, edit, onDeleted }: { g: Graph; n: GNode; readOnly: boolean; agents: Array<{ id: string; name: string }>; edit: (fn: (x: Graph) => Graph) => void; onDeleted: () => void }) {
  const set = (fn: (m: GNode) => void) => edit((x) => { fn(x.nodes.find((m) => m.key === n.key)!); return x; });
  const cfg = n.config;
  const [to, setTo] = useState('');
  const [branch, setBranch] = useState<'true' | 'false'>('true');
  const targets = g.nodes.filter((m) => m.key !== n.key && m.type !== 'trigger');
  const out = g.edges.map((e, i) => ({ e, i })).filter((x) => x.e.from === n.key);
  const name = (k: string) => g.nodes.find((m) => m.key === k)?.label ?? k;
  return (
    <fieldset className="ws-form" disabled={readOnly} style={{ border: 0, padding: 0, margin: 0 }} aria-label={`Step settings: ${n.label}`}>
      <h4 style={{ marginTop: 0 }}>{TYPE_TEXT[n.type]} settings</h4>
      <label>Step name<input value={n.label} maxLength={80} onChange={(e) => set((m) => { m.label = e.target.value; })} /></label>
      <label>Instructions{n.type === 'action' ? ' (the payload; {{field}} inserts a value)' : ''}<textarea value={n.instructions} maxLength={4000} onChange={(e) => set((m) => { m.instructions = e.target.value; })} /></label>
      {n.type === 'trigger' ? <label>What starts it<input value={cfg.event} maxLength={120} onChange={(e) => set((m) => { m.config.event = e.target.value; })} /></label> : null}
      {n.type === 'condition' ? (
        <div className="et-pair">
          <label>Field<input value={cfg.field} onChange={(e) => set((m) => { m.config.field = e.target.value; })} /></label>
          <label>Test<select value={cfg.op} onChange={(e) => set((m) => { m.config.op = e.target.value; })}>{CONDS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>
          {cfg.op !== 'exists' ? <label>Value<input value={cfg.value === null ? '' : String(cfg.value)} onChange={(e) => set((m) => { m.config.value = parseScalar(e.target.value); })} /></label> : null}
        </div>
      ) : null}
      {n.type === 'action' ? (
        <div className="et-pair">
          <label>Does<select value={cfg.operation} onChange={(e) => set((m) => { m.config.operation = e.target.value; })}>{OPS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>
          {cfg.operation === 'set_field' ? <>
            <label>Field<input value={cfg.field ?? ''} onChange={(e) => set((m) => { m.config.field = e.target.value || null; })} /></label>
            <label>Value<input value={cfg.value ?? ''} maxLength={500} onChange={(e) => set((m) => { m.config.value = e.target.value; })} /></label>
          </> : <label>Service<input value={cfg.service} maxLength={60} onChange={(e) => set((m) => { m.config.service = e.target.value; })} placeholder="For example CRM, SMS, Calendar" /></label>}
        </div>
      ) : null}
      {n.type === 'ai_step' ? <>
        <label>Store the answer in<input value={cfg.outputField} onChange={(e) => set((m) => { m.config.outputField = e.target.value; })} /></label>
        <label>Fixture output for tests<textarea value={cfg.fixtureOutput} maxLength={4000} onChange={(e) => set((m) => { m.config.fixtureOutput = e.target.value; })} /></label>
        <div className="et-pair">
          <label>Agent (through the agent gate)<select value={cfg.agentId ?? ''} onChange={(e) => set((m) => { m.config.agentId = e.target.value || null; })}>
            <option value="">No agent: use the fixture output</option>{agents.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select></label>
          <label>Catalog or module code<input value={cfg.code ?? ''} onChange={(e) => set((m) => { m.config.code = e.target.value.toUpperCase() || null; })} placeholder="For example AUTO-RECEPT" /></label>
        </div>
        <p className="ws-note" style={{ margin: 0 }}>Tests use the agent only when the gate allows it (current certification and grant); otherwise the fixture output, labelled.</p>
      </> : null}
      {n.type === 'wait' ? <label>Minutes<input type="number" min={0} max={43200} value={cfg.minutes} onChange={(e) => set((m) => { m.config.minutes = Math.max(0, Math.min(43200, Math.round(Number(e.target.value) || 0))); })} /></label> : null}
      {n.type === 'human_approval' ? (
        <div className="et-pair">
          <label>Who approves<select value={cfg.approver} onChange={(e) => set((m) => { m.config.approver = e.target.value; })}>{['owner', 'manager', 'staff', 'client'].map((x) => <option key={x} value={x}>{x[0].toUpperCase() + x.slice(1)}</option>)}</select></label>
          <label>Question<input value={cfg.question} maxLength={500} onChange={(e) => set((m) => { m.config.question = e.target.value; })} /></label>
        </div>
      ) : null}
      <h4>Leads to</h4>
      {out.length ? (
        <ul className="ws-rows">{out.map(({ e, i }) => (
          <li key={i}><div className="ws-row"><span className="ws-row-text"><span className="ws-row-title">{name(e.to)}</span>{e.branch ? <span className="ws-row-support">When {e.branch === 'true' ? 'yes' : 'no'}</span> : null}</span>
            <span className="ws-row-end"><button type="button" className="secondary sm" aria-label={`Remove connection to ${name(e.to)}`} onClick={() => edit((x) => { x.edges.splice(i, 1); return x; })}>Remove</button></span></div></li>
        ))}</ul>
      ) : <p className="ws-note" style={{ marginTop: 0 }}>This is a last step.</p>}
      {targets.length ? (
        <div className="et-inline">
          <label className="ws-field">Connect to<select value={to} onChange={(e) => setTo(e.target.value)}><option value="">Choose a step</option>{targets.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}</select></label>
          {n.type === 'condition' ? <label className="ws-field">When<select value={branch} onChange={(e) => setBranch(e.target.value as 'true' | 'false')}><option value="true">Yes</option><option value="false">No</option></select></label> : null}
          <button type="button" className="secondary" disabled={!to} onClick={() => { edit((x) => connect(x, n.key, to, n.type === 'condition' ? branch : null)); setTo(''); }}>Connect</button>
        </div>
      ) : null}
      {n.type !== 'trigger' ? <div className="ws-actions"><button type="button" className="danger sm" onClick={() => { edit((x) => ({ nodes: x.nodes.filter((m) => m.key !== n.key), edges: x.edges.filter((e) => e.from !== n.key && e.to !== n.key) })); onDeleted(); }}>Delete step</button></div> : null}
    </fieldset>
  );
}

function Revisions({ d, nodeKey, label, reload }: { d: any; nodeKey: string; label: string; reload: () => void }) {
  const [body, setBody] = useState('');
  const a = useAction();
  const list = d.revisions.filter((x: any) => x.node_key === nodeKey);
  const open = list.filter((x: any) => x.status === 'open');
  const inGraph = d.graph.nodes.some((n: any) => n.key === nodeKey);
  return (
    <section aria-label={`Revisions for ${label}`}>
      <h4>Revision queue ({open.length} open)</h4>
      {list.length ? (
        <ul className="ws-rows">{list.map((x: any) => (
          <li key={x.id}><div className="ws-row"><span className="ws-row-text"><span className="ws-row-title">{x.body}</span><span className="ws-row-support">{x.by_name ?? 'Team member'} · {dt(x.created_at)}{x.status !== 'open' ? ` · ${x.status === 'done' ? 'Done' : 'Dismissed'}${x.resolution_note ? `: ${x.resolution_note}` : ''}` : ''}</span></span>
            {x.status === 'open' ? <span className="ws-row-end">
              <button type="button" className="secondary sm" disabled={a.busy} aria-label={`Mark done: ${x.body}`} onClick={() => void a.run(async () => { await post(`/api/studio-tools/automation/workflows/${d.id}/revisions/${x.id}/resolve`, { status: 'done', note: null }); reload(); }, 'Revision done.')}>Done</button>
              <button type="button" className="secondary sm" disabled={a.busy} aria-label={`Dismiss: ${x.body}`} onClick={() => void a.run(async () => { await post(`/api/studio-tools/automation/workflows/${d.id}/revisions/${x.id}/resolve`, { status: 'dismissed', note: null }); reload(); }, 'Revision dismissed.')}>Dismiss</button>
            </span> : null}</div></li>
        ))}</ul>
      ) : null}
      {inGraph ? (
        <form className="ws-form" onSubmit={(e) => { e.preventDefault(); void a.run(async () => { await post(`/api/studio-tools/automation/workflows/${d.id}/revisions`, { nodeKey, body }); setBody(''); reload(); }, 'Revision requested.'); }}>
          <label>Request a revision<textarea value={body} maxLength={2000} required onChange={(e) => setBody(e.target.value)} /></label>
          <div><button type="submit" className="secondary" disabled={a.busy || !body.trim()}>Add to queue</button></div>
        </form>
      ) : <p className="ws-note">Save the step first to request revisions on it.</p>}
      {a.node}
    </section>
  );
}

function TestRun({ d, graph, disabled, reload, last }: { d: any; graph: Graph; disabled: boolean; reload: () => void; last: LastRun }) {
  const approvals = graph.nodes.filter((n) => n.type === 'human_approval');
  const [input, setInput] = useState(d.category === 'receptionists' ? '{\n  "caller": { "name": "Test caller", "phone": "+15555550123" },\n  "qualified": true\n}' : '{\n  \n}');
  const [dec, setDec] = useState<Record<string, string>>({});
  const [res, setRes] = last;
  const a = useAction();
  const run = (e: FormEvent) => {
    e.preventDefault();
    let data: unknown;
    try { data = JSON.parse(input || '{}'); } catch { a.setMsg({ ok: false, text: 'The test input is not valid JSON.' }); return; }
    if (!data || typeof data !== 'object' || Array.isArray(data)) { a.setMsg({ ok: false, text: 'The test input is a JSON object, like { "caller": { "name": "Ana" } }.' }); return; }
    const ap = Object.fromEntries(Object.entries(dec).filter(([, v]) => v).map(([k, v]) => [k, v === 'approve']));
    setRes(null);
    void a.run(async () => { const r = await post(`/api/studio-tools/automation/workflows/${d.id}/test-runs`, { data, approvals: ap, idempotencyKey: newKey() }); setRes(r); reload(); return r; });
  };
  return (
    <section aria-labelledby={`tr-${d.id}`}>
      <h4 id={`tr-${d.id}`}>Test run</h4>
      <p className="ws-note" style={{ marginTop: 0 }}>Runs version {d.currentVersion} on the simulator. Conditions, set-field actions and waits run; outside actions are only recorded as “would do”; nothing is sent, booked or charged.</p>
      <form className="ws-form" onSubmit={run}>
        <label>Test input (JSON)<textarea value={input} rows={5} spellCheck={false} onChange={(e) => setInput(e.target.value)} style={{ fontFamily: 'ui-monospace, monospace', fontSize: 14 }} /></label>
        {approvals.map((n) => (
          <label key={n.key}>Decision for “{n.label}”<select value={dec[n.key] ?? ''} onChange={(e) => setDec({ ...dec, [n.key]: e.target.value })}>
            <option value="">No decision (the test stops here)</option><option value="approve">Approve</option><option value="reject">Reject</option></select></label>
        ))}
        <div><button type="submit" disabled={a.busy || disabled}>Run test</button></div>
      </form>
      {a.node}
      {res ? <p className={res.status !== 'failed' ? 'note ok' : 'note err'} role={res.status !== 'failed' ? 'status' : 'alert'}>{`Test ${RUN[res.status].toLowerCase()} in ${fmtMs(res.durationMs)}.`}</p> : null}
      {res ? <RunSteps r={res} /> : null}
    </section>
  );
}

function RunSteps({ r }: { r: any }) {
  return (
    <div style={{ marginTop: 12 }}>
      <p className="ws-note" style={{ marginTop: 0 }}>{RUN[r.status]} · {fmtMs(r.durationMs)} · Cost {usd(r.costMinor)} ({r.costLabel}){r.error ? ` · ${r.error}` : ''}</p>
      <ol className="et-steps" aria-label="Test steps">
        {r.steps.map((s: any, i: number) => (
          <li key={i}>
            <div className="head"><span className="title">{s.label}</span><span className={`ws-badge ${s.outcome === 'error' || s.outcome === 'rejected' ? 'et-badge-bad' : s.outcome === 'would_do' ? 'warn' : s.outcome === 'waiting_approval' ? 'info' : 'ok'}`}>{OUTCOME[s.outcome] ?? s.outcome}</span></div>
            <span className="detail">{s.detail}{s.source ? ` · ${s.source}` : ''} · {fmtMs(s.durationMs)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function History({ d }: { d: any }) {
  return (
    <section aria-labelledby={`hi-${d.id}`}>
      <h4 id={`hi-${d.id}`}>Execution history</h4>
      <p className="ws-note" style={{ marginTop: 0 }}>{d.history.runs ? `${d.history.runs} test run(s), ${d.history.failed} failed, average ${fmtMs(d.history.averageMs)}, recorded cost ${usd(d.history.costMinor)}.` : 'No test runs yet.'} {d.history.note}</p>
      {d.runs.length ? (
        <ul className="ws-rows">{d.runs.map((r: any) => (
          <li key={r.id}>
            <details>
              <summary>{RUN[r.status]} · version {r.version} · {dt(r.at)}</summary>
              <RunSteps r={r} />
            </details>
          </li>
        ))}</ul>
      ) : null}
    </section>
  );
}

function TimeSaving({ d, reload }: { d: any; reload: () => void }) {
  const t = d.timeSaving;
  const [f, setF] = useState({ minutes: String(t?.minutesSavedPerRun ?? ''), runs: String(t?.runsPerMonth ?? ''), note: t?.note ?? '' });
  const a = useAction();
  return (
    <section aria-labelledby={`ts-${d.id}`}>
      <h4 id={`ts-${d.id}`}>Time-saving estimate</h4>
      <p className="ws-note" style={{ marginTop: 0 }}>{t ? `About ${t.hoursPerMonth} hours a month (${t.minutesSavedPerRun} minutes × ${t.runsPerMonth} runs). ${t.basis}${t.note ? ` ${t.note}` : ''}` : 'Not estimated: the owner has not entered assumptions. Nothing is measured until the workflow runs live.'}</p>
      {d.can.assumptions ? (
        <form className="et-inline" onSubmit={(e) => { e.preventDefault(); void a.run(async () => { await put(`/api/studio-tools/automation/workflows/${d.id}/assumptions`, { assumptions: { minutesSavedPerRun: Number(f.minutes), runsPerMonth: Math.round(Number(f.runs)), note: f.note || null } }); reload(); }, 'Assumptions saved.'); }} aria-label="Time-saving assumptions">
          <label className="ws-field">Minutes saved per run<input type="number" min={0} max={1440} step="0.5" required value={f.minutes} onChange={(e) => setF({ ...f, minutes: e.target.value })} /></label>
          <label className="ws-field">Runs per month<input type="number" min={0} max={1000000} required value={f.runs} onChange={(e) => setF({ ...f, runs: e.target.value })} /></label>
          <label className="ws-field">Note<input maxLength={500} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
          <button type="submit" className="secondary" disabled={a.busy}>Save assumptions</button>
        </form>
      ) : null}
      {a.node}
    </section>
  );
}
