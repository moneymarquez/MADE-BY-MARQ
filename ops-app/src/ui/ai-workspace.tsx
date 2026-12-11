import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import './ai.css';
import { Empty, View, get, post, useAction, useAsk, useResource, when } from '../lib';
import { WarRoomPanel } from '../studio/war-room';
import { reviewDraft } from '../studio/review-draft';
import { NotificationsSection, TeamSection, TeamThread, NewTeamGroup } from './team-chat';
import { VoiceDelegation } from './voice-delegation';

// Global AI workspace (brief §6), opened from the header bot icon. History is
// persistent on the server (/api/ai/*). Agents never "reply" from here: work
// goes through Delegate, which runs the existing supervised runner with all
// of its gates, and every agent draft waits for a person's review.

/* eslint-disable @typescript-eslint/no-explicit-any */
const newKey = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const STATUS: Record<string, { label: string; tone: 'ok' | 'warn' | 'idle' }> = {
  active: { label: 'Active', tone: 'ok' }, pending: { label: 'Pending', tone: 'warn' }, paused: { label: 'Paused', tone: 'idle' },
};
const KIND: Record<string, string> = { direct: 'Direct', orchestrator: 'Orchestrator', group: 'Group', project: 'Project' };
const PROVIDER: Record<string, string> = { anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', mistral: 'Mistral', fixture: 'Test model', unknown: 'Unknown provider' };

function Svg({ children }: { children: ReactNode }) {
  return <svg className="ai-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{children}</svg>;
}
const BotIcon = () => <Svg><rect x="4.5" y="8" width="15" height="11" rx="3.5" /><path d="M12 4.5V8M9.3 13.2h.01M14.7 13.2h.01M2.5 13v2M21.5 13v2" /><circle cx="12" cy="3.8" r=".9" /></Svg>;
const SparkIcon = () => <Svg><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" /><path d="M19 16l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z" /></Svg>;
const ChatIcon = () => <Svg><path d="M5 5h14a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 16h-7l-4.5 3.5V16H5a1.5 1.5 0 0 1-1.5-1.5v-8A1.5 1.5 0 0 1 5 5z" /></Svg>;
const Chevron = () => <svg className="ai-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="M9.5 6l6 6-6 6" /></svg>;
const Back = () => <svg className="ai-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="M14.5 6l-6 6 6 6" /></svg>;
const Close = () => <svg className="ai-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18" /></svg>;

function Status({ s }: { s: string }) {
  const v = STATUS[s] ?? { label: s, tone: 'idle' as const };
  return <span className={`ai-status ${v.tone}`}><span className="dot" aria-hidden="true" />{v.label}</span>;
}

export function AiWorkspace({ open, onClose, initialAgentId = null }: { open: boolean; onClose: () => void; initialAgentId?: string | null }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [thread, setThread] = useState<string | null>(null);
  const [group, setGroup] = useState(false);
  // War Rooms and team conversations open in the same pane (run 2 WS-B).
  const [room, setRoom] = useState<string | null>(null);
  const [team, setTeam] = useState<string | null>(null);
  const [teamGroup, setTeamGroup] = useState(false);
  const reset = () => { setThread(null); setGroup(false); setRoom(null); setTeam(null); setTeamGroup(false); };
  const nav = {
    open: (t: string) => { reset(); setThread(t); }, newGroup: () => { reset(); setGroup(true); },
    room: (p: string) => { reset(); setRoom(p); }, team: (t: string) => { reset(); setTeam(t); }, newTeamGroup: () => { reset(); setTeamGroup(true); },
  };
  const inside = Boolean(thread || group || room || team || teamGroup);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  // Opened from a workforce row: go straight to that agent's direct thread.
  // The server reuses an existing direct thread, so this is idempotent.
  useEffect(() => {
    if (!open || !initialAgentId) return;
    let live = true;
    post<{ id: string }>('/api/ai/threads', { kind: 'direct', agentIds: [initialAgentId], idempotencyKey: newKey() })
      .then((t) => { if (live) setThread(t.id); }, () => { /* the workspace home still shows the agent list */ });
    return () => { live = false; };
  }, [open, initialAgentId]);
  const close = () => { reset(); onClose(); };
  const wide = useWide();
  return (
    <dialog ref={ref} className={wide ? 'mbm ai-sheet wide' : 'mbm ai-sheet'} aria-labelledby="ai-title" onClose={close} onCancel={(e) => { e.preventDefault(); close(); }}>
      {open ? (
        <div className="ai-inner">
          <header className="ai-head">
            {!wide && inside ? <button type="button" className="ai-iconbtn" onClick={reset} aria-label="Back to the workspace"><Back /></button> : <span className="ai-iconbtn-gap" />}
            <h2 id="ai-title">{wide ? 'AI workspace' : thread || team ? 'Conversation' : room ? 'War Room' : group ? 'New group conversation' : teamGroup ? 'New team group' : 'AI workspace'}</h2>
            <button type="button" className="ai-iconbtn" onClick={close} aria-label="Close the AI workspace"><Close /></button>
          </header>
          <VoiceDelegation wide={wide} />
          {wide ? (
            // Desktop command center: conversations on the left, the open one beside them.
            <div className="ai-split">
              <div className="ai-body ai-pane-list"><Home nav={nav} /></div>
              <div className="ai-body ai-pane-main">
                <Pane thread={thread} group={group} room={room} team={team} teamGroup={teamGroup} nav={nav}
                  empty={<p className="ai-sub ai-pick">Choose a conversation, a War Room, a teammate or an agent on the left, or start a group conversation.</p>} />
              </div>
            </div>
          ) : (
            <div className="ai-body">
              <Pane thread={thread} group={group} room={room} team={team} teamGroup={teamGroup} nav={nav} empty={<Home nav={nav} />} />
            </div>
          )}
        </div>
      ) : null}
    </dialog>
  );
}

function useWide() {
  const q = '(min-width: 1000px)';
  const [w, setW] = useState(() => window.matchMedia(q).matches);
  useEffect(() => { const m = window.matchMedia(q); const f = () => setW(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);
  return w;
}

type Nav = { open: (id: string) => void; newGroup: () => void; room: (projectId: string) => void; team: (id: string) => void; newTeamGroup: () => void };

function Pane({ thread, group, room, team, teamGroup, nav, empty }: { thread: string | null; group: boolean; room: string | null; team: string | null; teamGroup: boolean; nav: Nav; empty: ReactNode }) {
  if (thread) return <Thread key={thread} id={thread} />;
  if (group) return <NewGroup onCreated={nav.open} />;
  if (room) return <WarRoomPanel key={room} projectId={room} compact />;
  if (team) return <TeamThread key={team} id={team} />;
  if (teamGroup) return <NewTeamGroup onCreated={nav.team} />;
  return <>{empty}</>;
}

function Home({ nav }: { nav: Nav }) {
  const { newGroup } = nav;
  const [rooms] = useResource<any[]>('/api/war-rooms');
  const roomByThread = new Map((rooms.state === 'ready' ? rooms.data : []).map((x: any) => [x.threadId, x.projectId]));
  const open = (id: string) => (roomByThread.has(id) ? nav.room(roomByThread.get(id)!) : nav.open(id));
  const [r, reload] = useResource<any>('/api/ai/workspace');
  const a = useAction();
  const start = (body: Record<string, unknown>) => a.run(async () => {
    const t = await post<{ id: string }>('/api/ai/threads', { ...body, idempotencyKey: newKey() });
    open(t.id);
  });
  return (
    <View r={r} retry={reload} loading="Loading the AI workspace">
      {(d) => (
        <>
          {a.node}
          {!d.flags.agentActions ? <p className="ai-note" role="note">Agent actions are switched off, so agents do not run. Conversations are still saved.</p> : null}
          <NotificationsSection />
          <section aria-labelledby="ai-rooms-h">
            <h3 id="ai-rooms-h" className="ai-h">War Rooms</h3>
            {rooms.state !== 'ready' ? null : rooms.data.length === 0 ? <Empty title="No War Rooms yet." why="A War Room opens when the owner activates a client project." /> : (
              <ul className="ai-card ai-list">
                {rooms.data.map((w: any) => (
                  <li key={w.projectId}>
                    <button type="button" className="ai-row" onClick={() => nav.room(w.projectId)}>
                      <ChatIcon />
                      <span className="ai-text"><strong>{w.clientName}</strong>
                        <span className="ai-sub">{w.mode === 'deep' ? 'Deep collaboration' : w.mode === 'manual' ? 'Manual' : 'Efficient'}{w.paused ? ' · agents paused' : ''} · {w.openAssignments} open assignment(s){w.lastMessage ? ` · ${w.lastMessage}` : ''}</span></span>
                      <Chevron />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <TeamSection openThread={nav.team} newGroup={nav.newTeamGroup} />
          <section aria-labelledby="ai-agents-h">
            <h3 id="ai-agents-h" className="ai-h">Agents</h3>
            {d.agents.length === 0 ? <Empty title="No agents yet." why="Create one in Team → Academy." /> : (
              <ul className="ai-card ai-list">
                {d.agents.map((ag: any) => (
                  <li key={ag.id}>
                    <button type="button" className="ai-row" disabled={a.busy} onClick={() => start({ kind: 'direct', agentIds: [ag.id] })}>
                      <BotIcon />
                      <span className="ai-text"><strong>{ag.name}</strong><span className="ai-sub">{ag.role} · {PROVIDER[ag.provider] ?? ag.provider}{ag.model ? ` (${ag.model})` : ''}</span></span>
                      <Status s={ag.status} />
                      <Chevron />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section aria-labelledby="ai-orch-h">
            <h3 id="ai-orch-h" className="ai-h">Orchestrator</h3>
            <div className="ai-card">
              <button type="button" className="ai-row" disabled={a.busy} onClick={() => start({ kind: 'orchestrator', agentIds: [] })}>
                <SparkIcon />
                <span className="ai-text"><strong>Ask the orchestrator</strong><span className="ai-sub">{d.orchestrator.reason}</span></span>
                <Status s={d.orchestrator.available ? 'active' : 'paused'} />
                <Chevron />
              </button>
            </div>
          </section>
          <section aria-labelledby="ai-conv-h">
            <div className="ai-h-row"><h3 id="ai-conv-h" className="ai-h">Conversations</h3>
              <button type="button" className="ai-link" onClick={newGroup} disabled={d.agents.length < 2}>New group</button></div>
            {d.threads.length === 0 ? <Empty title="No conversations yet." why="Pick an agent above to start one." /> : (
              <ul className="ai-card ai-list">
                {d.threads.map((t: any) => (
                  <li key={t.id}>
                    <button type="button" className="ai-row" onClick={() => open(t.id)}>
                      <ChatIcon />
                      <span className="ai-text"><strong>{t.title}</strong>
                        <span className="ai-sub">{KIND[t.kind]}{t.projectName ? ` · ${t.projectName}` : ''}{t.lastMessage ? ` · ${t.lastMessage.body}` : ''}</span></span>
                      <Chevron />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </View>
  );
}

function NewGroup({ onCreated }: { onCreated: (id: string) => void }) {
  const [r, reload] = useResource<any>('/api/ai/workspace');
  const [projects] = useResource<any[]>('/api/projects');
  const [picked, setPicked] = useState<string[]>([]);
  const [project, setProject] = useState('');
  const [title, setTitle] = useState('');
  const a = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => {
      const body = project
        ? { kind: 'project', agentIds: [], projectId: project, title: title || null }
        : { kind: 'group', agentIds: picked, title: title || null };
      const t = await post<{ id: string }>('/api/ai/threads', { ...body, idempotencyKey: newKey() });
      onCreated(t.id);
    });
  };
  return (
    <View r={r} retry={reload}>
      {(d) => (
        <form className="ai-form" onSubmit={submit}>
          <fieldset className="ai-card ai-fieldset">
            <legend className="ai-h">Agents (pick two or more)</legend>
            {d.agents.map((ag: any) => (
              <label key={ag.id} className="ai-check">
                <input type="checkbox" checked={picked.includes(ag.id)} disabled={Boolean(project)}
                  onChange={(e) => setPicked((p) => (e.target.checked ? [...p, ag.id] : p.filter((x) => x !== ag.id)))} />
                <span>{ag.name}</span><Status s={ag.status} />
              </label>
            ))}
          </fieldset>
          <label className="ai-field"><span>Or a project conversation (its assigned agents join)</span>
            <select value={project} onChange={(e) => setProject(e.target.value)}>
              <option value="">No project</option>
              {projects.state === 'ready' ? projects.data.map((p: any) => <option key={p.id} value={p.id}>{p.client_name}: {p.name}</option>) : null}
            </select>
          </label>
          <label className="ai-field"><span>Title (optional)</span><input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} /></label>
          <button type="submit" className="ai-primary" disabled={a.busy || (!project && picked.length < 2)}>Start conversation</button>
          {a.node}
        </form>
      )}
    </View>
  );
}

function Thread({ id }: { id: string }) {
  const [r, reload] = useResource<any>(`/api/ai/threads/${id}`);
  const [text, setText] = useState('');
  const a = useAction();
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { if (r.state === 'ready') end.current?.scrollIntoView({ block: 'end' }); }, [r]);
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    void a.run(async () => { await post(`/api/ai/threads/${id}/messages`, { body: text.trim(), idempotencyKey: newKey() }); setText(''); reload(); });
  };
  const q = useAsk();
  const reviewIt = (mid: string, decision: 'accepted' | 'rejected') => reviewDraft(q.ask, a.run, mid, decision, reload);
  return (
    <View r={r} retry={reload}>
      {(d) => (
        <div className="ai-thread">
          <div className="ai-thread-head">
            <strong>{d.thread.title}</strong>
            <span className="ai-sub">{KIND[d.thread.kind]}{d.thread.projectName ? ` · ${d.thread.projectName}` : ''} · {d.participants.filter((p: any) => p.kind !== 'membership').map((p: any) => p.name).join(', ') || 'no agents'}</span>
          </div>
          <ol className="ai-messages" aria-label="Messages">
            {d.messages.length === 0 ? <li className="ai-msg system">No messages yet.</li> : d.messages.map((m: any) => (
              <li key={m.id} className={`ai-msg ${m.author_kind === 'system' ? 'system' : m.author_kind === 'membership' ? 'me' : 'agent'} k-${m.kind}`}>
                {m.author_kind !== 'system' ? (
                  <span className="ai-meta"><strong>{m.author_name}</strong>{m.provider ? <span className="ai-badge">{PROVIDER[m.provider] ?? m.provider}</span> : null}
                    <span className="ai-time">{when(m.created_at)}</span></span>
                ) : null}
                <span className="ai-msg-body">{m.body}</span>
                {m.kind === 'agent_output' ? (
                  m.review ? <span className="ai-sub">Review: {m.review}</span>
                    : d.canDelegate ? <span className="ai-actions"><button type="button" className="ai-secondary" disabled={a.busy} onClick={() => reviewIt(m.id, 'accepted')}>Accept</button>
                      <button type="button" className="ai-secondary" disabled={a.busy} onClick={() => reviewIt(m.id, 'rejected')}>Reject</button></span> : <span className="ai-sub">Waiting for review.</span>
                ) : null}
              </li>
            ))}
          </ol>
          <div ref={end} />
          {a.node}
          {q.node}
          {d.canDelegate ? <Delegate threadId={id} thread={d.thread} agents={d.participants.filter((p: any) => p.kind === 'agent')} onDone={reload} /> : null}
          <form className="ai-composer" onSubmit={send}>
            <label className="sr-only" htmlFor={`ai-msg-${id}`}>Message</label>
            <textarea id={`ai-msg-${id}`} rows={2} maxLength={8000} value={text} placeholder="Write a message" onChange={(e) => setText(e.target.value)} />
            <button type="submit" className="ai-primary" disabled={a.busy || !text.trim()}>Send</button>
          </form>
        </div>
      )}
    </View>
  );
}

function Delegate({ threadId, thread, agents, onDone }: { threadId: string; thread: any; agents: any[]; onDone: () => void }) {
  const [openForm, setOpen] = useState(false);
  const [projects] = useResource<any[]>(openForm && !thread.projectId ? '/api/projects' : null);
  const [project, setProject] = useState<string>(thread.projectId ?? '');
  const [loaded, setLoaded] = useState<{ project: string; tasks: any[] } | null>(null);
  const [agent, setAgent] = useState(agents[0]?.id ?? '');
  const [task, setTask] = useState('');
  const a = useAction();
  useEffect(() => {
    if (!openForm || !project) return;
    let live = true;
    get<any>(`/api/projects/${project}/progress`).then((p) => { if (live) setLoaded({ project, tasks: (p.tasks ?? []).filter((t: any) => !['done', 'cancelled'].includes(t.status)) }); },
      () => { if (live) setLoaded({ project, tasks: [] }); });
    return () => { live = false; };
  }, [openForm, project]);
  const tasks = openForm && project && loaded?.project === project ? loaded.tasks : null;
  if (!agents.length) return null;
  if (!openForm) return <button type="button" className="ai-link ai-delegate-open" onClick={() => setOpen(true)}>Delegate a task</button>;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run(() => post<any>(`/api/ai/threads/${threadId}/delegate`, { agentId: agent, taskId: task, idempotencyKey: newKey() }),
      (res) => (res.status === 'proposed' ? { ok: true, text: 'Draft ready for review.' } : { ok: false, text: `Not run: ${res.reason ?? res.status}` })).then(() => onDone());
  };
  return (
    <form className="ai-card ai-form ai-delegate" onSubmit={submit} aria-label="Delegate a task">
      <label className="ai-field"><span>Agent</span>
        <select value={agent} onChange={(e) => setAgent(e.target.value)}>{agents.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
      {!thread.projectId ? (
        <label className="ai-field"><span>Project</span>
          <select value={project} onChange={(e) => { setProject(e.target.value); setTask(''); }}>
            <option value="">Choose a project</option>
            {projects.state === 'ready' ? projects.data.map((p: any) => <option key={p.id} value={p.id}>{p.client_name}: {p.name}</option>) : null}
          </select></label>
      ) : null}
      <label className="ai-field"><span>Task</span>
        <select value={task} onChange={(e) => setTask(e.target.value)} disabled={!tasks}>
          <option value="">{tasks && tasks.length === 0 ? 'No open tasks' : 'Choose a task'}</option>
          {(tasks ?? []).map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
        </select></label>
      <p className="ai-sub">The agent drafts only. Certification, budget and project assignment are checked, and the draft waits for review.</p>
      <span className="ai-actions"><button type="submit" className="ai-primary" disabled={a.busy || !agent || !task}>Delegate</button>
        <button type="button" className="ai-secondary" onClick={() => setOpen(false)}>Cancel</button></span>
      {a.node}
    </form>
  );
}
