import { useState, type FormEvent, type ReactNode } from 'react';
import { Badge, Dialog, Empty, Field, Table, View, label, post, useAction, useAsk, useResource, when } from './lib';
import { RegistryFacts } from './registry';
import './taskdesk.css';

// Task Desk: the owner's Automation Field Guide as workflows on the
// Service Catalog. Departments → groups → workflows; a detail sheet with
// everything needed to do the work ("how to do this"); and three ways to
// start it: Do it myself, Delegate, Assign to agent. Every run creates or
// links one ordinary project task, so it shows up on the project too.
// Provider links are plain links (rel=noopener); nothing is fetched.

type Role = 'owner' | 'manager' | 'staff';
interface Who { role: Role; membershipId: string }

const IMPL_LABEL: Record<string, string> = {
  description_only: 'Description only', fixture: 'Fixture', implemented: 'Implemented', verified_staging: 'Verified on staging', verified_production: 'Verified in production', unknown: 'Status unknown',
};
const MODE_LABEL: Record<string, string> = { owner_manual: 'Owner manual', human_delegate: 'Delegate', ai_agent: 'AI agent' };

/** Status chip: text always says the state; drafts and unbuilt work use the outlined style. */
function Chip({ kind, children }: { kind: 'ok' | 'draft' | 'info' | 'warn'; children: ReactNode }) {
  return <span className={`chip chip-${kind}`}>{children}</span>;
}
const implChip = (s: string) => <Chip kind={s === 'implemented' || s.startsWith('verified') ? 'ok' : s === 'fixture' ? 'warn' : 'draft'}>{IMPL_LABEL[s] ?? label(s)}</Chip>;
const stateChip = (s: string) => (s === 'approved' ? <Chip kind="ok">Approved</Chip> : <Chip kind="draft">Draft, not reviewed</Chip>);
const audienceChip = (a: string) => (a === 'internal_build' ? <Chip kind="info">Made by Marq build</Chip> : <Chip kind="info">Client service</Chip>);

const clientParam = () => new URLSearchParams(window.location.search).get('client');

export function TaskDesk({ rest, who }: { rest: string[]; who: Who }) {
  return rest[0] ? <WorkflowDetail code={decodeURIComponent(rest[0])} who={who} /> : <Desk who={who} />;
}

// ── The desk: search, filter chips, departments → groups → workflows ────
const FILTERS: Array<{ key: string; label: string; param: string }> = [
  { key: 'client_service', label: 'Client services', param: 'audience=client_service' },
  { key: 'internal_build', label: 'Made by Marq build', param: 'audience=internal_build' },
  { key: 'approved', label: 'Approved', param: 'state=approved' },
  { key: 'draft', label: 'Drafts', param: 'state=draft' },
  { key: 'ai_agent', label: 'Agent-capable', param: 'mode=ai_agent' },
  { key: 'implemented', label: 'Implemented', param: 'implementation=implemented' },
  { key: 'fixture', label: 'Fixture', param: 'implementation=fixture' },
  { key: 'description_only', label: 'Description only', param: 'implementation=description_only' },
];
const GROUPS = [['client_service', 'internal_build'], ['approved', 'draft'], ['ai_agent'], ['implemented', 'fixture', 'description_only']];

function Desk({ who }: { who: Who }) {
  const [q, setQ] = useState('');
  const [on, setOn] = useState<string[]>([]);
  const params = [q.trim() ? `q=${encodeURIComponent(q.trim())}` : '', ...on.map((k) => FILTERS.find((f) => f.key === k)!.param)].filter(Boolean).join('&');
  const [r, reload] = useResource<any>(`/api/task-desk${params ? `?${params}` : ''}`);
  const client = clientParam();
  const toggle = (k: string) => {
    const group = GROUPS.find((g) => g.includes(k)) ?? [k];
    setOn((cur) => (cur.includes(k) ? cur.filter((x) => x !== k) : [...cur.filter((x) => !group.includes(x)), k]));
  };
  return (
    <div className="stack taskdesk">
      {client ? <p className="note">Choose a workflow to run for this company. The company is filled in for you.</p> : null}
      <div className="row filters">
        <Field label="Search workflows"><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Code, name, group or department" /></Field>
      </div>
      <div className="chips" role="group" aria-label="Filters">
        {FILTERS.map((f) => <button key={f.key} type="button" className="filter-chip" aria-pressed={on.includes(f.key)} onClick={() => toggle(f.key)}>{f.label}</button>)}
      </div>
      <View r={r} retry={reload}>
        {(d) => (
          <>
            <p className="muted small" role="status">
              Showing {d.counts.shown} of {d.counts.total} workflows · {d.counts.state.approved ?? 0} approved · {d.counts.state.draft ?? 0} drafts · {d.counts.audience.internal_build ?? 0} Made by Marq builds
            </p>
            {who.role === 'owner' ? <ImportPanel onDone={reload} empty={d.counts.total === 0} /> : null}
            {d.departments.length ? d.departments.map((dep: any, i: number) => (
              <details key={dep.name} className="card dept" open={i === 0 || Boolean(q.trim()) || on.length > 0}>
                <summary><span className="dept-name">{dep.name}</span> <span className="muted small">{dep.count} workflow{dep.count === 1 ? '' : 's'}</span></summary>
                {dep.groups.map((g: any) => (
                  <section key={g.name} aria-label={`${dep.name}: ${g.name}`}>
                    <h3>{g.name}</h3>
                    <ul className="wf-list">
                      {g.workflows.map((w: any) => (
                        <li key={w.code}>
                          <a href={`/app/taskdesk/${w.code}${client ? `?client=${client}` : ''}`}><span className="mono">{w.code}</span> {w.name}</a>
                          <span className="row chips-inline">{stateChip(w.state)}{implChip(w.implementation_status)}{w.audience === 'internal_build' ? audienceChip(w.audience) : null}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </details>
            )) : <Empty title={d.counts.total ? 'No workflow matches these filters.' : 'No workflows yet.'}>{!d.counts.total && who.role !== 'owner' ? <p>The owner imports the field guide first.</p> : null}</Empty>}
          </>
        )}
      </View>
    </div>
  );
}

function ImportPanel({ onDone, empty }: { onDone: () => void; empty: boolean }) {
  const a = useAction();
  const [dry, setDry] = useState<any>(null);
  return (
    <details className="card" open={empty}>
      <summary>Import field guide</summary>
      <p className="small">A dry run checks all 137 workflows and changes nothing. Apply creates <strong>drafts only</strong>: nothing is approved, and no price, cost or time is set. You approve each workflow later in the approval queue.</p>
      <div className="row">
        <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => { const r = await post('/api/task-desk/import-field-guide', { mode: 'dry_run' }); setDry(r); return r; }, 'Dry run finished. Nothing was changed.')}>Dry run</button>
        {dry && dry.status === 'dry_run' && dry.manifest.accepted > 0 ? (
          <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { const r = await post<any>('/api/task-desk/import-field-guide', { mode: 'apply', batchId: dry.batchId }); setDry(null); onDone(); return r; },
            (r) => (r?.replayed ? 'This import was already applied.' : `Applied: ${r?.created ?? 0} new workflows and ${r?.versions ?? 0} draft versions. Nothing was approved.`))}>Apply (drafts only)</button>
        ) : null}
      </div>
      {dry ? (
        <dl className="facts">
          <dt>Workflows in the file</dt><dd>{dry.manifest.total}</dd>
          <dt>New workflows</dt><dd>{dry.manifest.creates}</dd>
          <dt>New draft versions</dt><dd>{dry.manifest.new_versions}</dd>
          <dt>Unchanged</dt><dd>{dry.manifest.unchanged.length}</dd>
          <dt>Refused</dt><dd>{dry.manifest.rejected.length}</dd>
          {dry.status === 'applied' ? <><dt>Status</dt><dd>Already applied</dd></> : null}
        </dl>
      ) : null}
      {dry?.manifest.rejected.length ? <ul className="small">{dry.manifest.rejected.slice(0, 20).map((x: any) => <li key={x.line}>{x.code ?? `line ${x.line}`}: {x.reason}</li>)}</ul> : null}
      {a.node}
    </details>
  );
}

// ── Workflow detail sheet ───────────────────────────────────────────────
function Items({ title, items, ordered }: { title: string; items: string[] | undefined; ordered?: boolean }) {
  if (!items?.length) return null;
  const L = ordered ? 'ol' : 'ul';
  return <><h3>{title}</h3><L className="wf-items">{items.map((x, i) => <li key={i}>{x}</li>)}</L></>;
}

function WorkflowDetail({ code, who }: { code: string; who: Who }) {
  const [r, reload] = useResource<any>(`/api/task-desk/${encodeURIComponent(code)}`);
  const [start, setStart] = useState<null | 'self' | 'delegate' | 'agent'>(null);
  const client = clientParam();
  return (
    <View r={r} retry={reload}>
      {(d) => {
        const c = d.version?.content ?? {};
        const selfMode = who.role === 'owner' ? 'owner_manual' : 'human_delegate';
        const btn = (k: 'self' | 'delegate' | 'agent', text: string, mode: string) => {
          const m = d.modes[mode];
          return (
            <div key={k} className="mode-btn">
              <button type="button" className={k === 'self' ? undefined : 'secondary'} disabled={!m.available} aria-describedby={m.available ? undefined : `why-${k}`} onClick={() => setStart(k)}>{text}</button>
              {m.available ? null : <span id={`why-${k}`} className="muted small">{m.reason}</span>}
            </div>
          );
        };
        return (
          <div className="grid taskdesk">
            <section className="card wide" aria-labelledby="wf-h">
              <p className="small"><a href={`/app/taskdesk${client ? `?client=${client}` : ''}`}>All workflows</a> · {d.item.department} · {d.item.group_name}</p>
              <h2 id="wf-h"><span className="mono">{d.item.code}</span> {d.item.name}</h2>
              <p className="row chips-inline" aria-label="Status">
                {stateChip(d.state)}{implChip(c.implementationStatus ?? 'unknown')}
                <Chip kind={c.verificationStatus && c.verificationStatus !== 'unverified' ? 'ok' : 'draft'}>{c.verificationStatus && c.verificationStatus !== 'unverified' ? label(c.verificationStatus) : 'Not verified'}</Chip>
                {audienceChip(d.item.audience)}
              </p>
              {d.item.source_id ? <p className="muted small">Source: Automation Field Guide v1, {d.item.source_id}{d.version?.source_ref ? ` (${d.version.source_ref})` : ''}. Version {d.version?.version} ({d.version?.status}).</p> : null}
              {who.role !== 'staff' ? (
                <div className="row wrap mode-row">
                  {btn('self', 'Do it myself', selfMode)}
                  {btn('delegate', 'Delegate', 'human_delegate')}
                  {btn('agent', 'Assign to agent', 'ai_agent')}
                </div>
              ) : <p className="muted small">An owner or manager starts runs. Your assigned runs appear on the project and below.</p>}
              {start ? <StartRun d={d} who={who} kind={start} presetClient={client} onClose={() => setStart(null)} onDone={reload} /> : null}
            </section>

            <section className="card wide" aria-labelledby="wf-g">
              <h2 id="wf-g">How to do this {d.guide.badge ? <Chip kind="draft">{d.guide.badge}</Chip> : null}</h2>
              {d.guide.answers.length ? d.guide.answers.map((x: any) => (
                <div key={x.n} className="answer">
                  <h3>{x.n}. {x.question}{x.live ? <span className="muted small"> (live)</span> : null}</h3>
                  <ul className="wf-items">{x.items.map((t: string, i: number) => <li key={i}>{t}</li>)}</ul>
                </div>
              )) : <Empty title="No guide content yet." />}
            </section>

            <section className="card" aria-labelledby="wf-f">
              <h2 id="wf-f">Workflow details</h2>
              <Items title="Applies to" items={c.applicability} />
              <Items title="Information you need" items={c.requiredInformation} />
              <Items title="Prerequisites" items={c.prerequisites} />
              <Items title="Do it yourself" items={c.manualInstructions} ordered />
              <Items title="Workflow steps" items={(c.workflow ?? []).map(String)} ordered />
              <Items title="AI instructions (bot workflow)" items={c.aiInstructions} />
              <Items title="Approval requirements" items={c.approvalRequirements} />
              <Items title="Completion evidence" items={c.completionEvidence} />
              <Items title="Acceptance criteria" items={(c.acceptanceCriteria ?? []).map(String)} />
              <Items title="Training requirements" items={c.trainingRequirements} />
              <Items title="Known gaps" items={c.knownGaps} />
              <Items title="References" items={c.sopRefs} />
              <h3>Execution modes</h3>
              <p className="row chips-inline">{(c.executionModes ?? []).map((m: string) => <Chip key={m} kind="info">{MODE_LABEL[m] ?? label(m)}</Chip>)}</p>
              {c.sourceClassification ? <p className="small">Guide classification: {c.sourceClassification}</p> : null}
              <p className="small">Price, cost and time: {d.version?.content.priceMinMinor == null ? 'not set (the owner sets these)' : 'set'} · {d.version?.price_status === 'approved' ? 'approved' : 'unapproved'}.</p>
            </section>

            <section className="card" aria-labelledby="wf-p">
              <h2 id="wf-p">Providers</h2>
              {(c.providers ?? []).length ? (
                <ul className="wf-items">
                  {c.providers.map((p: any, i: number) => (
                    <li key={i}>
                      <strong>{p.name}</strong> <Chip kind={p.verified ? 'ok' : 'draft'}>{p.verified ? 'Verified' : 'Unverified'}</Chip>
                      <br /><span className="small">API: {label(p.apiAvailability ?? 'unverified')}{p.requiresOwnerApproval ? ', with owner approval' : ''}{p.authRequirements ? ` · Access: ${p.authRequirements}` : ''}{p.limitations ? ` · ${p.limitations}` : ''}</span>
                      {p.websiteUrl || p.docsUrl ? (
                        <span className="row small">
                          {p.websiteUrl ? <a href={p.websiteUrl} target="_blank" rel="noopener noreferrer">Open {p.name}<span className="sr"> (opens in a new tab)</span></a> : null}
                          {p.docsUrl ? <a href={p.docsUrl} target="_blank" rel="noopener noreferrer">Documentation<span className="sr"> for {p.name} (opens in a new tab)</span></a> : null}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : <Empty title="No providers listed." />}
            </section>

            <div className="card wide"><RegistryFacts kind="workflow" subjectKey={d.item.code} title="Registry facts for this workflow" /></div>

            <section className="card wide" aria-labelledby="wf-r">
              <h2 id="wf-r">Runs</h2>
              <RunsTable rows={d.runs} who={who} onDone={reload} showWorkflow={false} />
            </section>
          </div>
        );
      }}
    </View>
  );
}

/** Plain words for the execution gate's answer. */
function authWords(a: any): string {
  if (!a) return '';
  if (a.decision === 'allowed') return `Allowed${a.postReview ? '; a person reviews the result afterwards' : ''}. ${(a.reasons ?? []).join(' ')}`;
  if (a.decision === 'needs_approval') return `Waiting for the owner's approval. ${(a.reasons ?? []).join(' ')}`;
  return `Not allowed. ${(a.reasons ?? []).join(' ')}`;
}

type Kind = 'self' | 'delegate' | 'agent';
const KINDS: Array<[Kind, string]> = [['self', 'Do it myself'], ['delegate', 'Delegate'], ['agent', 'Assign to agent']];
const modeOf = (kind: Kind, who: Who) => (kind === 'agent' ? 'ai_agent' : kind === 'delegate' ? 'human_delegate' : who.role === 'owner' ? 'owner_manual' : 'human_delegate');

/** A task from an approved generated plan, run with the Task Desk. */
export interface LinkedTask { id: string; title: string; projectId: string; clientId: string; projectName?: string }

function StartRun({ d, who, kind: initial, presetClient, linked, onClose, onDone }: { d: any; who: Who; kind: Kind; presetClient: string | null; linked?: LinkedTask; onClose: () => void; onDone: () => void }) {
  const internal = d.item.audience === 'internal_build';
  const [kind, setKind] = useState<Kind>(initial);
  const [clients] = useResource<any[]>(internal ? null : '/api/clients');
  const [projects] = useResource<any[]>('/api/projects');
  const [people] = useResource<any[]>(kind === 'delegate' ? '/api/team/assignable' : null);
  const [acad] = useResource<any>(kind === 'agent' ? '/api/academy' : null);
  const [f, setF] = useState({ clientId: linked?.clientId ?? presetClient ?? '', projectId: linked?.projectId ?? '', assignee: '' });
  const [result, setResult] = useState<any>(null);
  const a = useAction();
  const mode = modeOf(kind, who);
  const projectRows = projects.state === 'ready' ? projects.data.filter((p) => internal || !f.clientId || p.client_id === f.clientId) : [];
  const agents: any[] = acad.state === 'ready' ? acad.data.folders.flatMap((x: any) => x.agents) : [];
  const onProject = acad.state === 'ready' ? acad.data.assignments.filter((x: any) => x.project_id === f.projectId) : [];
  const projectAgents = agents.filter((ag) => onProject.some((x: any) => x.agent_id === ag.id));
  const title = linked ? 'Do this with Task Desk' : KINDS.find(([k]) => k === kind)![1];
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const assignee = kind === 'delegate' ? { kind: 'membership', id: f.assignee } : kind === 'agent' ? { kind: 'agent', id: f.assignee } : mode === 'human_delegate' ? { kind: 'membership', id: who.membershipId } : null;
    void a.run(async () => {
      const r = await post<any>(`/api/task-desk/${d.item.code}/runs`, { mode, clientId: internal ? null : f.clientId, projectId: f.projectId, ...(linked ? { taskId: linked.id } : {}), assignee, idempotencyKey: `ui-${crypto.randomUUID()}` });
      setResult(r.run);
      onDone();
      return r;
    }, (r) => (r?.run.status === 'awaiting_approval' ? { ok: true, text: 'Started. It waits for the owner’s approval in the approval queue.' } : { ok: true, text: linked ? 'Started on the existing task.' : 'Started. A task was added to the project.' }));
  };
  return (
    <Dialog open title={`${title}: ${d.item.code}`} onClose={onClose}>
      {result ? (
        <div className="stack">
          <p>Run started: <Badge v={result.status} /></p>
          <p className="small">Task “{result.task_title}” on <a href={`/app/projects/${result.project_id}`}>{result.project_name}</a>.</p>
          {result.authorization ? <p className="note">{authWords(result.authorization)}</p> : null}
          <button type="button" onClick={onClose}>Close</button>
        </div>
      ) : (
        <form className="stack" onSubmit={submit}>
          {d.state !== 'approved' ? <p className="note warn">This workflow is a draft, not reviewed by the owner.</p> : null}
          {linked ? (
            <>
              <p className="small">Workflow <span className="mono">{d.item.code}</span> {d.item.name}. The run is linked to the task “{linked.title}”; no new task is created.</p>
              <fieldset className="stack">
                <legend>How</legend>
                {KINDS.map(([k, text]) => {
                  const m = d.modes[modeOf(k, who)];
                  return (
                    <label key={k}>
                      <input type="radio" name="td-kind" value={k} checked={kind === k} disabled={!m.available} onChange={() => { setKind(k); setF({ ...f, assignee: '' }); }} /> {text}
                      {m.available ? null : <span className="muted small"> ({m.reason})</span>}
                    </label>
                  );
                })}
              </fieldset>
            </>
          ) : null}
          {internal ? <p className="small">A Made by Marq build: it runs on an internal project, never for a client.</p> : (
            <Field label="Company">
              <select required disabled={Boolean(linked)} value={f.clientId} onChange={(e) => setF({ ...f, clientId: e.target.value, projectId: '' })}>
                <option value="">Choose a company</option>
                {clients.state === 'ready' ? clients.data.map((x) => <option key={x.id} value={x.id}>{x.name}</option>) : null}
              </select>
            </Field>
          )}
          <Field label="Project" hint="The work becomes a task on this project.">
            <select required disabled={Boolean(linked)} value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })}>
              <option value="">Choose a project</option>
              {projectRows.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.client_name})</option>)}
            </select>
          </Field>
          {kind === 'delegate' ? (
            <Field label="Person">
              <select required value={f.assignee} onChange={(e) => setF({ ...f, assignee: e.target.value })}>
                <option value="">Choose a person</option>
                {people.state === 'ready' ? people.data.filter((p) => p.role !== 'owner').map((p) => <option key={p.id} value={p.id}>{p.display_name ?? p.email} ({p.role})</option>) : null}
              </select>
            </Field>
          ) : null}
          {kind === 'agent' ? (
            <>
              <Field label="Agent" hint="Only agents with access to the chosen project are listed.">
                <select required value={f.assignee} onChange={(e) => setF({ ...f, assignee: e.target.value })}>
                  <option value="">Choose an agent</option>
                  {projectAgents.map((ag) => <option key={ag.id} value={ag.id}>{ag.name} ({ag.status})</option>)}
                </select>
              </Field>
              <p className="small">The execution gate checks the agent’s grant, certification and budget. If the grant needs the owner’s approval, the run waits in the approval queue. The agent only drafts; a person reviews.</p>
            </>
          ) : null}
          {kind === 'self' && who.role !== 'owner' ? <p className="small">You are assigned the task yourself.</p> : null}
          {linked ? <Field label="Task"><input readOnly value={linked.title} /></Field> : null}
          <div className="row wrap">
            <button type="submit" disabled={a.busy || (linked && !d.modes[mode].available)}>Start</button>
            <button type="button" className="secondary" onClick={onClose}>Cancel</button>
          </div>
        </form>
      )}
      {a.node}
    </Dialog>
  );
}

/** "Do this with Task Desk" on a task from an approved generated plan: the
 *  run dialog with the item, company, project and task chosen for you, and
 *  all three modes (each subject to the same gates as on the Task Desk). */
export function TaskDeskRunDialog({ code, task, who, onClose, onDone }: { code: string; task: LinkedTask; who: Who; onClose: () => void; onDone: () => void }) {
  const [r, reload] = useResource<any>(`/api/task-desk/${encodeURIComponent(code)}`);
  if (r.state !== 'ready') {
    return <Dialog open title={`Do this with Task Desk: ${code}`} onClose={onClose}><View r={r} retry={reload}>{() => null}</View><button type="button" className="secondary" onClick={onClose}>Close</button></Dialog>;
  }
  const d = r.data;
  const first = KINDS.map(([k]) => k).find((k) => d.modes[modeOf(k, who)].available) ?? 'self';
  return <StartRun d={d} who={who} kind={first} presetClient={task.clientId} linked={task} onClose={onClose} onDone={onDone} />;
}

// ── Runs (also on the project page) ─────────────────────────────────────
function RunsTable({ rows, who, onDone, showWorkflow }: { rows: any[]; who: Who; onDone: () => void; showWorkflow: boolean }) {
  const a = useAction();
  const q = useAsk();
  const manager = who.role !== 'staff';
  const evidence = (x: any, complete: boolean) => void (async () => {
    const v = await q.ask({
      title: `${complete ? 'Complete' : 'Add evidence'}: ${x.code}`,
      body: x.completion_evidence?.length ? <p className="small">Expected: {x.completion_evidence.join('; ')}</p> : undefined,
      fields: [{ name: 'note', label: 'Evidence note', type: 'textarea', required: !complete }, { name: 'fileRef', label: 'File or link reference (optional)' }],
      confirmLabel: complete ? 'Complete' : 'Add evidence',
    });
    if (!v) return;
    const body = { note: String(v.note || '') || null, fileRef: String(v.fileRef || '') || null };
    await a.run(async () => { await post(`/api/workflow-runs/${x.id}/${complete ? 'complete' : 'evidence'}`, body); onDone(); }, complete ? 'Completed.' : 'Evidence added.');
  })();
  const cancel = (x: any) => void (async () => {
    const v = await q.ask({ title: `Cancel run: ${x.code}`, fields: [{ name: 'reason', label: 'Reason (recorded)', type: 'textarea', required: true }], confirmLabel: 'Cancel run', danger: true });
    if (v) await a.run(async () => { await post(`/api/workflow-runs/${x.id}/cancel`, { reason: String(v.reason) }); onDone(); }, 'Run cancelled.');
  })();
  const mine = (x: any) => x.assignee_kind === 'membership' && x.assignee_id === who.membershipId;
  const working = (x: any) => ['in_progress', 'needs_review', 'blocked'].includes(x.status);
  return (
    <>
      <Table empty="No runs yet." rows={rows} cols={[
        ...(showWorkflow ? [['Workflow', (x: any) => <a href={`/app/taskdesk/${x.code}`}><span className="mono">{x.code}</span> {x.workflow_name}</a>] as [string, (x: any) => ReactNode]] : []),
        ['Mode', (x) => MODE_LABEL[x.mode] ?? label(x.mode)],
        ['Who', (x) => x.assignee_name ?? '—'],
        ['Project', (x) => <a href={`/app/projects/${x.project_id}`}>{x.project_name}</a>],
        ['Status', (x) => <><Badge v={x.status} /> <span className="muted small">task {label(x.task_status)}</span></>],
        ['Started', (x) => when(x.created_at)],
        ['Action', (x) => working(x) && (manager || mine(x)) ? (
          <div className="row">
            <button type="button" className="secondary" disabled={a.busy} onClick={() => evidence(x, false)}>Add evidence</button>
            <button type="button" disabled={a.busy} onClick={() => evidence(x, true)}>Complete</button>
            {manager && (x.mode !== 'owner_manual' || who.role === 'owner') ? <button type="button" className="secondary" disabled={a.busy} onClick={() => cancel(x)}>Cancel</button> : null}
          </div>
        ) : x.status === 'awaiting_approval' && manager ? <button type="button" className="secondary" disabled={a.busy} onClick={() => cancel(x)}>Cancel</button> : '—'],
      ]} />
      {a.node}
      {q.node}
    </>
  );
}

/** Project page: the project's workflow runs (each is one of its tasks). */
export function ProjectWorkflowRuns({ projectId, who }: { projectId: string; who: Who }) {
  const [r, reload] = useResource<any[]>(`/api/projects/${projectId}/workflow-runs`);
  return (
    <section className="card wide" aria-labelledby="pj-wf">
      <h2 id="pj-wf">Workflow runs</h2>
      <p className="small muted">Started from the <a href="/app/taskdesk">Task Desk</a>. Each run is one of this project’s tasks.</p>
      <View r={r} retry={reload}>{(rows) => <RunsTable rows={rows} who={who} onDone={reload} showWorkflow />}</View>
    </section>
  );
}

/** Client record: the entry point to run a workflow for this company. */
export function RunWorkflowCard({ clientId }: { clientId: string }) {
  return (
    <section className="card" aria-labelledby="cd-wf">
      <h2 id="cd-wf">Run a workflow</h2>
      <p className="small">Pick one of the field-guide workflows and do it yourself, delegate it, or assign it to an agent. The work becomes a task on this company’s project.</p>
      <a className="button" href={`/app/taskdesk?client=${clientId}`}>Open the Task Desk</a>
    </section>
  );
}
