import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Empty, View, navigate, post, useAction, useResource, when } from '../lib';
import '../studio/collab.css';

// Human team conversations and in-app notifications in the AI workspace
// sheet (master brief §14; run 2 WS-B). People only: clients never reach
// these routes, and each person sees only the conversations they are in.

/* eslint-disable @typescript-eslint/no-explicit-any */
const newKey = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const PeopleIcon = () => (
  <svg className="ai-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <circle cx="9" cy="8.5" r="3.2" /><path d="M3.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5" /><circle cx="16.8" cy="9.5" r="2.5" /><path d="M15.6 14.2c2.4.1 4.2 1.7 4.9 4.8" />
  </svg>
);
const Chevron = () => <svg className="ai-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="M9.5 6l6 6-6 6" /></svg>;

export function NotificationsSection() {
  const [r, reload] = useResource<any>('/api/notifications');
  const a = useAction();
  if (r.state !== 'ready' || !r.data.items.length) return null;
  const d = r.data;
  const openIt = (n: any) => a.run(async () => { if (!n.readAt) await post(`/api/notifications/${n.id}/read`, {}); reload(); if (n.href) navigate(n.href); });
  return (
    <section aria-labelledby="ai-notes-h">
      <div className="ai-h-row"><h3 id="ai-notes-h" className="ai-h">Mentions {d.unread ? <span className="ai-count" aria-label={`${d.unread} unread`}>{d.unread}</span> : null}</h3>
        {d.unread ? <button type="button" className="ai-link" onClick={() => void a.run(async () => { await post('/api/notifications/read-all', {}); reload(); })}>Mark all read</button> : null}</div>
      <ul className="ai-card ai-list">
        {d.items.slice(0, 6).map((n: any) => (
          <li key={n.id}>
            <button type="button" className="ai-row" onClick={() => void openIt(n)}>
              <span className="ai-text"><strong className={n.readAt ? '' : 'unread'}>{n.readAt ? '' : 'New: '}{n.title}</strong><span className="ai-sub">{when(n.createdAt)}{n.body ? ` · ${n.body}` : ''}</span></span>
              <Chevron />
            </button>
          </li>
        ))}
      </ul>
      {a.node}
    </section>
  );
}

export function TeamSection({ openThread, newGroup }: { openThread: (id: string) => void; newGroup: () => void }) {
  const [r, reload] = useResource<any>('/api/team-chat');
  const [person, setPerson] = useState('');
  const a = useAction();
  const dm = (e: FormEvent) => {
    e.preventDefault();
    if (!person) return;
    void a.run(async () => { const t = await post<{ id: string }>('/api/team-chat/threads', { kind: 'direct', memberIds: [person], idempotencyKey: newKey() }); setPerson(''); reload(); openThread(t.id); });
  };
  return (
    <section aria-labelledby="ai-team-h">
      <View r={r} retry={reload}>
        {(d) => (
          <>
            <div className="ai-h-row"><h3 id="ai-team-h" className="ai-h">Team {d.unreadTotal ? <span className="ai-count" aria-label={`${d.unreadTotal} unread`}>{d.unreadTotal}</span> : null}</h3>
              <button type="button" className="ai-link" onClick={newGroup} disabled={d.people.length < 2}>New team group</button></div>
            {d.threads.length ? (
              <ul className="ai-card ai-list">
                {d.threads.map((t: any) => (
                  <li key={t.id}>
                    <button type="button" className="ai-row" onClick={() => openThread(t.id)}>
                      <PeopleIcon />
                      <span className="ai-text"><strong>{t.title}</strong><span className="ai-sub">{t.kind === 'group' ? `${t.members.length} people` : 'Direct'}{t.lastMessage ? ` · ${t.lastMessage.author}: ${t.lastMessage.body}` : ' · no messages yet'}</span></span>
                      {t.unread ? <span className="ai-count" aria-label={`${t.unread} unread`}>{t.unread}</span> : null}
                      <Chevron />
                    </button>
                  </li>
                ))}
              </ul>
            ) : <Empty title="No team conversations yet." why="Message a teammate below." />}
            {d.people.length ? (
              <form className="ai-form" onSubmit={dm} style={{ marginTop: 10 }}>
                <label className="ai-field"><span>Message a teammate</span>
                  <select value={person} onChange={(e) => setPerson(e.target.value)}>
                    <option value="">Choose a person</option>
                    {d.people.map((p: any) => <option key={p.id} value={p.id}>{p.name} · {p.role}</option>)}
                  </select></label>
                <button type="submit" className="ai-secondary" disabled={a.busy || !person}>Open conversation</button>
              </form>
            ) : null}
            {a.node}
          </>
        )}
      </View>
    </section>
  );
}

export function NewTeamGroup({ onCreated }: { onCreated: (id: string) => void }) {
  const [r, reload] = useResource<any>('/api/team-chat');
  const [picked, setPicked] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const a = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => { const t = await post<{ id: string }>('/api/team-chat/threads', { kind: 'group', memberIds: picked, title, idempotencyKey: newKey() }); onCreated(t.id); });
  };
  return (
    <View r={r} retry={reload}>
      {(d) => (
        <form className="ai-form" onSubmit={submit}>
          <label className="ai-field"><span>Group name</span><input required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          <fieldset className="ai-card ai-fieldset">
            <legend className="ai-h">People (pick two or more)</legend>
            {d.people.map((p: any) => (
              <div key={p.id} className="cb-switch-row">
                <span id={`tg-${p.id}`} className="cb-switch-label">{p.name}<span className="cb-switch-help">{p.role}</span></span>
                <button type="button" role="switch" className="cb-switch" aria-checked={picked.includes(p.id)} aria-labelledby={`tg-${p.id}`}
                  onClick={() => setPicked((x) => (x.includes(p.id) ? x.filter((y) => y !== p.id) : [...x, p.id]))} />
              </div>
            ))}
          </fieldset>
          <button type="submit" className="ai-primary" disabled={a.busy || picked.length < 2 || !title.trim()}>Start group</button>
          {a.node}
        </form>
      )}
    </View>
  );
}

export function TeamThread({ id }: { id: string }) {
  const [r, reload] = useResource<any>(`/api/team-chat/threads/${id}`);
  const [text, setText] = useState('');
  const a = useAction();
  const end = useRef<HTMLDivElement>(null);
  const ready = r.state === 'ready';
  useEffect(() => {
    if (!ready) return;
    end.current?.scrollIntoView({ block: 'end' });
    void post(`/api/team-chat/threads/${id}/read`, {}).catch(() => undefined);
  }, [ready, r, id]);
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    void a.run(async () => { await post(`/api/team-chat/threads/${id}/messages`, { body: text.trim(), idempotencyKey: newKey() }); setText(''); reload(); });
  };
  return (
    <View r={r} retry={reload}>
      {(d) => (
        <div className="ai-thread">
          <div className="ai-thread-head">
            <strong>{d.thread.title}</strong>
            <span className="ai-sub">{d.thread.kind === 'group' ? 'Team group' : 'Direct'} · {d.members.map((m: any) => m.name).join(', ')} · only these people can read it</span>
          </div>
          <ol className="ai-messages" aria-label="Messages">
            {d.messages.length === 0 ? <li className="ai-msg system">No messages yet.</li> : d.messages.map((m: any) => (
              <li key={m.id} className={`ai-msg ${m.mine ? 'me' : 'agent'}`}>
                <span className="ai-meta"><strong>{m.author}</strong><span className="ai-time">{when(m.createdAt)}</span></span>
                <span className="ai-msg-body">{m.body}</span>
              </li>
            ))}
            <div ref={end} />
          </ol>
          {a.node}
          <form className="ai-composer" onSubmit={send}>
            <label className="sr-only" htmlFor={`tm-msg-${id}`}>Message</label>
            <textarea id={`tm-msg-${id}`} rows={2} maxLength={8000} value={text} placeholder="Write a message" onChange={(e) => setText(e.target.value)} />
            <button type="submit" className="ai-primary" disabled={a.busy || !text.trim()}>Send</button>
          </form>
        </div>
      )}
    </View>
  );
}
