import { useState, type FormEvent } from 'react';
import { post, put, timeOnly, useAction, useAsk, useResource, View } from './api';
import { CHANNELS, POST_FORMATS, badgeClass, cap, type Any } from './util';

// Organic content calendar: scheduled posts, draft → approved, week and
// month views as day lists (readable by screen readers and on a phone).
// Nothing is published from here.

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const monday = (d: Date) => addDays(new Date(d.getFullYear(), d.getMonth(), d.getDate()), -((d.getDay() + 6) % 7));
const dayLabel = (d: Date) => new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).format(d);
const toLocalInput = (iso: string) => { const d = new Date(iso); return `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };

export function ContentTab({ projectId, campaigns, canApprove }: { projectId: string; campaigns: Any[]; canApprove: boolean }) {
  const [view, setView] = useState<'week' | 'month'>('week');
  const [anchor, setAnchor] = useState(() => new Date());
  const [adding, setAdding] = useState(false);
  const start = view === 'week' ? monday(anchor) : new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const end = view === 'week' ? addDays(start, 6) : new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
  // One day of margin each side: the server reads whole UTC days.
  const [r, reload] = useResource<Any>(`/api/studio-tools/marketing/projects/${projectId}/posts?from=${ymd(addDays(start, -1))}&to=${ymd(addDays(end, 1))}`);
  const title = view === 'week' ? `Week of ${new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric', year: 'numeric' }).format(start)}` : new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(start);
  const move = (dir: number) => setAnchor(view === 'week' ? addDays(anchor, 7 * dir) : new Date(anchor.getFullYear(), anchor.getMonth() + dir, 1));
  return (
    <>
      <div className="mk-head">
        <h3>Content calendar</h3>
        {!adding ? <button type="button" className="secondary sm" onClick={() => setAdding(true)}>Plan a post</button> : null}
      </div>
      <p className="ws-note">Posts are planned and approved here. Publishing is not connected: nothing is posted to any account.</p>
      {adding ? <PostForm projectId={projectId} campaigns={campaigns} onDone={() => { setAdding(false); reload(); }} onCancel={() => setAdding(false)} /> : null}
      <div className="ws-tabs" role="group" aria-label="Calendar view">
        <button type="button" aria-pressed={view === 'week'} onClick={() => setView('week')}>Week</button>
        <button type="button" aria-pressed={view === 'month'} onClick={() => setView('month')}>Month</button>
      </div>
      <div className="mk-head" style={{ marginTop: 12 }}>
        <button type="button" className="secondary sm" onClick={() => move(-1)}>Previous {view}</button>
        <h4 className="ws-h3" aria-live="polite">{title}</h4>
        <button type="button" className="secondary sm" onClick={() => move(1)}>Next {view}</button>
      </div>
      <View r={r} retry={reload} loading="Loading posts">
        {(d) => {
          const days: Date[] = [];
          for (let x = new Date(start); x <= end; x = addDays(x, 1)) days.push(x);
          const byDay = days.map((x) => ({ day: x, posts: d.posts.filter((p: Any) => ymd(new Date(p.scheduledFor)) === ymd(x)) }));
          const shown = view === 'week' ? byDay : byDay.filter((x) => x.posts.length);
          return (
            <div className="ws-card" style={{ marginTop: 12 }}>
              {shown.length ? shown.map(({ day, posts }) => (
                <section key={ymd(day)} className="mk-day" aria-label={dayLabel(day)}>
                  <h4>{dayLabel(day)} {posts.length ? <span className="ws-muted">· {posts.length} {posts.length === 1 ? 'post' : 'posts'}</span> : null}</h4>
                  {posts.length ? <ul>{posts.map((p: Any) => <PostItem key={p.id} p={p} campaigns={campaigns} canApprove={canApprove} reload={reload} />)}</ul> : <p className="ws-note" style={{ marginTop: 4 }}>Nothing planned.</p>}
                </section>
              )) : <p className="ws-note" style={{ margin: 0 }}>Nothing planned this month.</p>}
            </div>
          );
        }}
      </View>
    </>
  );
}

function PostForm({ projectId, campaigns, p, onDone, onCancel }: { projectId: string; campaigns: Any[]; p?: Any; onDone: () => void; onCancel: () => void }) {
  const [f, setF] = useState({ channel: p?.channel ?? 'instagram', format: p?.format ?? 'feed', when: p ? toLocalInput(p.scheduledFor) : '', caption: p?.caption ?? '', campaignId: p?.campaignId ?? '' });
  const a = useAction();
  const set = (x: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [x]: e.target.value });
  const valid = f.when && f.caption.trim();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    const body = { channel: f.channel, format: f.format, scheduledFor: new Date(f.when).toISOString(), caption: f.caption.trim(), campaignId: f.campaignId || null };
    void a.run(() => (p ? put(`/api/studio-tools/marketing/posts/${p.id}`, { ...body, expectedVersion: p.version }) : post(`/api/studio-tools/marketing/projects/${projectId}/posts`, body))).then((r) => { if (r) onDone(); });
  };
  const id = p ? `mk-pf-${p.id}` : 'mk-pf-new';
  return (
    <form className="mk-form ws-card" onSubmit={submit} aria-labelledby={id} style={{ marginTop: 12 }}>
      <h4 id={id} className="ws-h3">{p ? 'Edit post' : 'Plan a post'}</h4>
      {p?.status === 'approved' ? <p className="ws-note" style={{ marginTop: 0 }}>Saving returns this post to draft; it needs approval again.</p> : null}
      <div className="two">
        <label className="ws-field">Channel<select value={f.channel} onChange={set('channel')}>{Object.entries(CHANNELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label className="ws-field">Format<select value={f.format} onChange={set('format')}>{POST_FORMATS.map((x) => <option key={x} value={x}>{cap(x)}</option>)}</select></label>
        <label className="ws-field">Planned for<input type="datetime-local" value={f.when} onChange={set('when')} required /></label>
        <label className="ws-field">Campaign<select value={f.campaignId} onChange={set('campaignId')}><option value="">No campaign</option>{campaigns.map((c: Any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      </div>
      <label className="ws-field">Caption<textarea rows={3} value={f.caption} onChange={set('caption')} maxLength={2200} required /></label>
      <div className="ws-actions" style={{ marginTop: 0 }}>
        <button type="submit" disabled={a.busy || !valid}>{p ? 'Save post' : 'Save as draft'}</button>
        <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
      </div>
      {a.node}
    </form>
  );
}

function PostItem({ p, campaigns, canApprove, reload }: { p: Any; campaigns: Any[]; canApprove: boolean; reload: () => void }) {
  const [editing, setEditing] = useState(false);
  const a = useAction();
  const q = useAsk();
  const what = `${CHANNELS[p.channel]} ${p.format} at ${timeOnly(p.scheduledFor)}`;
  const remove = async () => {
    if (!(await q.ask({ title: 'Delete this planned post?', confirmLabel: 'Delete', danger: true }))) return;
    await a.run(() => post(`/api/studio-tools/marketing/posts/${p.id}/delete`, { expectedVersion: p.version }), 'Deleted.');
    reload();
  };
  if (editing) return <li><PostForm projectId="" campaigns={campaigns} p={p} onDone={() => { setEditing(false); reload(); }} onCancel={() => setEditing(false)} /></li>;
  return (
    <li className="mk-post">
      <div className="mk-head">
        <span className="ws-row-title" style={{ fontSize: 15 }}>{timeOnly(p.scheduledFor)} · {CHANNELS[p.channel]} · {cap(p.format)}</span>
        <span className={badgeClass(p.status)}>{p.status === 'approved' ? 'Approved' : 'Draft'}</span>
      </div>
      <p>{p.caption}</p>
      <div className="ws-actions" style={{ marginTop: 8 }}>
        {canApprove && p.status === 'draft' ? <button type="button" className="sm" disabled={a.busy} onClick={() => void a.run(() => post(`/api/studio-tools/marketing/posts/${p.id}/approve`, { expectedVersion: p.version }), 'Approved. It is not published.').then(reload)}>Approve<span className="visually-hidden"> — {what}</span></button> : null}
        <button type="button" className="secondary sm" onClick={() => setEditing(true)}>Edit<span className="visually-hidden"> — {what}</span></button>
        {canApprove ? <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void remove()}>Delete<span className="visually-hidden"> — {what}</span></button> : null}
      </div>
      {a.node}{q.node}
    </li>
  );
}
