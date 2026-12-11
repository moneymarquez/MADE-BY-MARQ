import { useState } from 'react';
import { Badge, Field, Table, View, label, money, patch, post, useAction, useAsk, useResource, when } from '../lib';
import { AgentsPanel } from '../panels';

// Team panels that existed before the Team redesign, moved here unchanged
// from ops.tsx (W4): Google Calendar connection, audit log, system status,
// personal checklist, the original team table (roles, suspend, offboard,
// invitations, flagged tasks), the Academy and the profile form. The new
// Team section reorganizes them into tabs; nothing was removed.

export interface TeamMe { email: string; membership: { id: string; role: 'owner' | 'manager' | 'staff' | 'client'; displayName: string | null } | null }

const CALENDAR_RETURN: Record<string, string> = {
  connected: 'Google Calendar connected.',
  denied: 'Google Calendar was not connected: the consent screen was closed or declined.',
  scopes: 'Google Calendar was not connected: tick both calendar permissions on the consent screen and try again.',
  expired: 'That connection link expired. Start again.',
  error: 'Google did not complete the connection. Try again in a minute.',
};

/** Each member connects their own Google Calendar (issue #20). */
export function MyCalendar() {
  const [r, reload] = useResource<any>('/api/calendar/connection');
  const a = useAction();
  const [returned] = useState(() => new URLSearchParams(window.location.search).get('calendar'));
  const connect = () => void a.run(async () => { const res = await post<{ url: string }>('/api/calendar/connect', {}); window.location.assign(res.url); });
  return (
    <section className="card" aria-labelledby="tm-cal">
      <h2 id="tm-cal">Your Google Calendar</h2>
      {returned && CALENDAR_RETURN[returned] ? <p role="status">{CALENDAR_RETURN[returned]}</p> : null}
      <View r={r} retry={reload}>
        {(s) => {
          const c = s.connection;
          if (!s.available) return <p className="muted">Google Calendar isn't set up on this server yet (OT-CAL-01). Offered times use the CRM's own records.</p>;
          return (
            <div className="stack">
              {c && c.status === 'active' ? <p>Connected as <strong>{c.account_email ?? 'your Google account'}</strong>. Offered times are checked against it.</p>
                : c && c.status === 'needs_reconnect' ? <p>Google stopped accepting the saved access. Reconnect to keep booking.</p>
                  : <p>Not connected. Connect to offer times from your calendar and book calls with a Meet link.</p>}
              <p className="muted">{s.booking ? 'Booking is on: confirmed calls are added to your calendar and the client gets the Google invite.' : 'Booking is off (OPS_FLAG_CALENDAR): calls are recorded in the CRM only and no invite is sent.'}</p>
              <div className="row wrap">
                {c?.status === 'active'
                  ? <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => { await post('/api/calendar/disconnect', {}); reload(); }, 'Disconnected. The stored access was erased.')}>Disconnect</button>
                  : <button type="button" disabled={a.busy} onClick={connect}>{c ? 'Reconnect Google Calendar' : 'Connect Google Calendar'}</button>}
              </div>
            </div>
          );
        }}
      </View>
      {a.node}
    </section>
  );
}

const AUDIT_OUTCOMES = ['', 'denied', 'succeeded', 'error', 'allowed'] as const;

/** Owner-only audit log (DEV-006). Rows are shown as stored, already redacted. */
export function AuditLog() {
  const [f, setF] = useState({ outcome: '' as (typeof AUDIT_OUTCOMES)[number], action: '' });
  const [before, setBefore] = useState<string | null>(null);
  const qs = new URLSearchParams({ limit: '50', ...(f.outcome ? { outcome: f.outcome } : {}), ...(f.action ? { action: f.action } : {}), ...(before ? { before } : {}) });
  const [r, reload] = useResource<any>(`/api/audit?${qs.toString()}`);
  return (
    <section className="card wide" aria-labelledby="tm-au">
      <h2 id="tm-au">Audit</h2>
      <div className="row wrap">
        <Field label="Outcome">
          <select value={f.outcome} onChange={(e) => { setBefore(null); setF({ ...f, outcome: e.target.value as (typeof AUDIT_OUTCOMES)[number] }); }}>
            {AUDIT_OUTCOMES.map((o) => <option key={o} value={o}>{o ? label(o) : 'All outcomes'}</option>)}
          </select>
        </Field>
        <Field label="Action starts with" hint="For example auth., team. or client.">
          <input value={f.action} onChange={(e) => { setBefore(null); setF({ ...f, action: e.target.value.toLowerCase().replace(/[^a-z0-9_.]/g, '') }); }} />
        </Field>
      </div>
      <View r={r} retry={reload}>
        {(d) => (
          <>
            <Table empty="No audit events match." rows={d.events} cols={[
              ['When', (x) => when(x.occurred_at)],
              ['Who', (x) => x.actor_name ?? label(x.actor_kind)],
              ['Action', (x) => x.action],
              ['Outcome', (x) => <Badge v={x.outcome} />],
              ['Subject', (x) => x.subject_type ? label(x.subject_type) : '—'],
              ['Details', (x) => { const m = x.metadata && Object.keys(x.metadata).length ? JSON.stringify(x.metadata) : ''; return m ? <code className="small break">{m.length > 120 ? `${m.slice(0, 120)}…` : m}</code> : '—'; }],
            ]} />
            <div className="row wrap">
              {before ? <button type="button" className="secondary" onClick={() => setBefore(null)}>Newest</button> : null}
              {d.nextBefore ? <button type="button" className="secondary" onClick={() => setBefore(new Date(d.nextBefore).toISOString())}>Older</button> : null}
            </div>
          </>
        )}
      </View>
    </section>
  );
}

/** Owner-only system status (DEV-006): names and states, never secret values. */
export function SystemStatus() {
  const [r, reload] = useResource<any>('/api/system');
  return (
    <section className="card wide" aria-labelledby="tm-sys">
      <h2 id="tm-sys">System</h2>
      <View r={r} retry={reload}>
        {(d) => (
          <>
            <ul className="kv">
              <li><span>Environment</span><span>{d.environment} · version {d.version}</span></li>
              <li><span>Providers</span><span>{d.providerMode} · Stripe {d.stripeMode} · auth {d.authMode} · storage {d.storageMode}</span></li>
              <li><span>Migrations</span><span>{'error' in d.migrations ? 'Database unreachable' : `${d.migrations.applied} applied · ${d.migrations.pending.length} pending · ${d.migrations.drift.length} changed since applied`}</span></li>
              <li><span>Background queue</span><span>{d.queue.pending} waiting · {d.queue.dead} failed{d.queue.oldest_s ? ` · oldest ${Math.round(d.queue.oldest_s / 60)} min` : ''}</span></li>
            </ul>
            <h3>Switches</h3>
            <ul className="kv">{Object.entries(d.flags as Record<string, boolean>).map(([k, v]) => <li key={k}><span>{label(k)}</span><Badge v={v ? 'on' : 'off'} /></li>)}</ul>
            <h3>Provider webhooks</h3>
            <Table empty="No signed provider events received yet." rows={d.webhooks} cols={[
              ['Provider', (w) => w.provider],
              ['Environment', (w) => w.environment],
              ['Last received', (w) => when(w.last_received_at)],
              ['Rejected (30 days)', (w) => w.rejected_30d],
              ['Need reconciliation (30 days)', (w) => w.reconcile_30d],
            ]} />
          </>
        )}
      </View>
    </section>
  );
}

export function MyChecklist() {
  const [r, reload] = useResource<any>('/api/me/checklist');
  const a = useAction();
  return (
    <section className="card" aria-labelledby="tm-me">
      <h2 id="tm-me">My onboarding</h2>
      <View r={r} retry={reload}>
        {(d) => (
          <ul className="checklist">
            {d.items.map((i: any) => (
              <li key={i.key}>
                <label><input type="checkbox" checked={Boolean(i.doneAt)} disabled={Boolean(i.doneAt) || a.busy} onChange={() => void a.run(async () => { await post('/api/me/checklist', { key: i.key }); reload(); })} /> {i.title}</label>
              </li>
            ))}
          </ul>
        )}
      </View>
      {a.node}
    </section>
  );
}

export function TeamAdmin({ owner }: { owner: boolean }) {
  const [r, reload] = useResource<any>('/api/team');
  const a = useAction();
  const q = useAsk();
  const [inv, setInv] = useState({ email: '', role: 'staff' });
  const [link, setLink] = useState<string | null>(null);
  return (
    <section className="card wide" aria-labelledby="tm-t">
      <h2 id="tm-t">Team</h2>
      <View r={r} retry={reload}>
        {(d) => (
          <>
            <Table empty="No team members." rows={d.members} cols={[
              ['Person', (m) => <><a href={`/app/team/person/${m.id}`}>{m.display_name ?? m.email}</a><br /><span className="muted small">{m.email}</span></>],
              ['Role', (m) => m.role],
              ['Status', (m) => <Badge v={m.status} />],
              ['Readiness', (m) => `${m.readiness}%`],
              ['Open tasks', (m) => m.open_tasks],
              ['Access', (m) => owner && m.role !== 'owner' ? (
                <div className="row">
                  {m.status !== 'active' && m.status !== 'offboarded' ? <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/team/members/${m.id}/status`, { status: 'active', reason: 'owner review' }); reload(); }, 'Activated.')}>Activate</button> : null}
                  {m.status === 'active' ? <button type="button" className="secondary" disabled={a.busy} onClick={() => void (async () => { const v = await q.ask({ title: `Suspend ${m.display_name ?? m.email}`, fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true }], confirmLabel: 'Suspend', danger: true }); if (v) await a.run(async () => { await post(`/api/team/members/${m.id}/status`, { status: 'suspended', reason: v.reason }); reload(); }, 'Suspended; sessions ended.'); })()}>Suspend</button> : null}
                  {m.status !== 'offboarded' ? <button type="button" className="danger" disabled={a.busy} onClick={() => void (async () => { const v = await q.ask({ title: `Offboard ${m.display_name ?? m.email}`, body: 'This ends all of their access.', fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true }], confirmLabel: 'Offboard', danger: true }); if (v) await a.run(async () => { await post(`/api/team/members/${m.id}/status`, { status: 'offboarded', reason: v.reason }); reload(); }, 'Offboarded.'); })()}>Offboard</button> : null}
                </div>
              ) : '—'],
            ]} />
            {owner ? (
              <form className="row wrap" onSubmit={(e) => { e.preventDefault(); void a.run(async () => { const res = await post('/api/team/invitations', inv); setLink(res.claimUrl); setInv({ ...inv, email: '' }); reload(); }, 'Invitation created. Share the link privately.'); }}>
                <Field label="Invite by email"><input type="email" required value={inv.email} onChange={(e) => setInv({ ...inv, email: e.target.value })} /></Field>
                <Field label="Role"><select value={inv.role} onChange={(e) => setInv({ ...inv, role: e.target.value })}><option value="staff">staff</option><option value="manager">manager</option></select></Field>
                <button type="submit" disabled={a.busy}>Create invitation</button>
              </form>
            ) : null}
            {link ? <p className="mono small break">One-time link: {link}</p> : null}
            {d.flaggedTasks?.length ? (
              <>
                <h3>Tasks flagged after access removal</h3>
                <p className="muted small">Their assignee's access was removed and nobody has picked them up yet.</p>
                <Table empty="" rows={d.flaggedTasks} cols={[['Task', (t) => <a href={`/app/projects/${t.project_id}`}>{t.title}</a>], ['Company', (t) => t.client_name], ['Project', (t) => t.project_name]]} />
              </>
            ) : null}
            <h3>Invitations</h3>
            <Table empty="No invitations." rows={d.invitations} cols={[['Email', (i) => i.email], ['Role', (i) => i.role], ['State', (i) => <Badge v={i.state} />], ['Expires', (i) => when(i.expires_at)]]} />
          </>
        )}
      </View>
      {a.node}
      {q.node}
    </section>
  );
}

export function Academy({ owner }: { owner: boolean }) {
  const [r, reload] = useResource<any>('/api/academy');
  const a = useAction();
  return (
    <section className="card wide" aria-labelledby="tm-ac">
      <h2 id="tm-ac">Academy</h2>
      <p className="muted small">Imported instructions are candidates until the owner approves a version and a human accepts a passing evaluation. Agent actions are {r.state === 'ready' && r.data.flags.agentActions ? 'on' : 'off'}.</p>
      <View r={r} retry={reload}>
        {(d) => (
          <>
            <Table empty="No role folders." rows={d.folders} cols={[
              ['Role', (f) => <>{f.title}<br /><span className="muted small">{f.role_key} · {label(f.disposition)}</span></>],
              ['SOP versions', (f) => f.sops.length ? f.sops.map((s: any) => (
                <div key={s.id} className="row">
                  <span>v{s.version} <Badge v={s.status} /></span>
                  <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => { const ev = await post(`/api/academy/sops/${s.id}/evaluate`, {}); reload(); return ev; }, 'Evaluation recorded.')}>Evaluate</button>
                  {owner && s.status === 'draft' ? <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/academy/sops/${s.id}/approve`, {}); reload(); }, 'Approved.')}>Approve</button> : null}
                </div>
              )) : <span className="muted">none</span>],
              ['Agents', (f) => f.agents.length ? f.agents.map((x: any) => <div key={x.id}>{x.name} <Badge v={x.status} /> <span className="muted small">{money(x.spent_minor)} / {money(x.budget_minor)}</span></div>) : '—'],
            ]} />
            <h3>Evaluations</h3>
            <Table empty="No evaluations yet." rows={d.evaluations} cols={[
              ['When', (e) => when(e.created_at)],
              ['Result', (e) => <Badge v={e.status} />],
              ['Score', (e) => Number(e.score).toFixed(2)],
              ['Review', (e) => e.review_decision ? <Badge v={e.review_decision} /> : (
                <div className="row">
                  <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/academy/evaluations/${e.id}/review`, { decision: 'accepted' }); reload(); })}>Accept</button>
                  <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/academy/evaluations/${e.id}/review`, { decision: 'rejected' }); reload(); })}>Reject</button>
                </div>
              )],
            ]} />
            <AgentsPanel d={d} owner={owner} onDone={reload} />
          </>
        )}
      </View>
      {a.node}
    </section>
  );
}

export function Profile({ me, refresh }: { me: TeamMe; refresh: () => void }) {
  const [name, setName] = useState(me.membership!.displayName ?? '');
  const a = useAction();
  return (
    <section className="card" aria-labelledby="tm-p">
      <h2 id="tm-p">Profile</h2>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void a.run(async () => { await patch('/api/me/profile', { displayName: name }); refresh(); }, 'Saved.'); }}>
        <Field label="Display name"><input required value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <button type="submit" disabled={a.busy}>Save</button>
      </form>
      {a.node}
    </section>
  );
}
