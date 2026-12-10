import { useState, type FormEvent } from 'react';
import { Badge, Dialog, Field, Table, View, day, label, post, useAction, useResource, when } from './lib';

// DEV-062 + FG-133: Team → person. Role, status, company access, open work,
// recent activity and the onboarding checklist. The owner can remove access
// here (suspend, revoke grants, end sessions, hand over work) after a
// confirm dialog; the server enforces every rule again.

interface Summary { grantsRevoked: number; sessionsEnded: number; tasksReassigned: number; tasksUnassigned: number; invitationsRevoked: number; executionGrantsRevoked: number; workflowRunsCancelled: number; alreadyRemoved: boolean; changed: boolean }

export function PersonPage({ id }: { id: string }) {
  const [r, reload] = useResource<any>(`/api/team/people/${id}`);
  const a = useAction();
  const [removing, setRemoving] = useState(false);
  return (
    <View r={r} retry={reload}>
      {(d) => {
        const name = d.person.displayName ?? d.person.email;
        return (
          <div className="grid">
            <section className="card wide" aria-labelledby="pp-h">
              <p className="small"><a href="/app/team">← Team</a></p>
              <h2 id="pp-h">{name}{d.person.self ? ' (you)' : ''}</h2>
              <ul className="kv">
                <li><span>Email</span><span>{d.person.email}</span></li>
                <li><span>Role</span><span>{d.person.role}</span></li>
                <li><span>Status</span><Badge v={d.person.status} /></li>
                <li><span>Since</span><span>{day(d.person.createdAt)}</span></li>
              </ul>
              {d.can.removeAccess && d.person.status !== 'offboarded' ? (
                <div className="row wrap">
                  <button type="button" className="danger" onClick={() => setRemoving(true)}>Remove access</button>
                </div>
              ) : null}
              {a.node}
            </section>

            <section className="card" aria-labelledby="pp-ck">
              <h2 id="pp-ck">Onboarding checklist</h2>
              <p className="muted small">Ticks are worked out from records where possible; only “Role SOPs read” is confirmed by hand.</p>
              <ul className="checklist">
                {d.checklist.map((i: any) => (
                  <li key={i.key}>
                    {i.source === 'manual' && d.can.tick ? (
                      <label><input type="checkbox" checked={i.done} disabled={a.busy} onChange={() => void a.run(async () => { await post(`/api/team/people/${id}/checklist`, { key: i.key, done: !i.done }); reload(); })} /> {i.title}</label>
                    ) : (
                      <span>{i.title}: <strong>{i.done ? 'done' : 'not yet'}</strong></span>
                    )}
                    <br /><span className="muted small">{i.detail}{i.at ? ` · ${day(i.at)}` : ''}</span>
                    {i.key === 'sops_read' && d.can.academy ? <> <a className="small" href="/app/team#tm-ac">Open the Academy</a></> : null}
                  </li>
                ))}
              </ul>
            </section>

            <section className="card" aria-labelledby="pp-ac">
              <h2 id="pp-ac">Company access</h2>
              {d.person.role === 'owner' || d.person.role === 'manager' ? <p className="muted small">The {d.person.role} role sees every company.</p> : null}
              <Table empty="No company grants." rows={d.grants} cols={[['Company', (g) => g.name], ['Granted', (g) => day(g.granted_at)]]} />
            </section>

            <section className="card wide" aria-labelledby="pp-tk">
              <h2 id="pp-tk">Open tasks</h2>
              <Table empty="No open tasks assigned." rows={d.tasks} cols={[['Task', (t) => <a href={`/app/projects/${t.project_id}`}>{t.title}</a>], ['Company', (t) => t.client_name], ['Status', (t) => <Badge v={t.status} />], ['Due', (t) => day(t.due_at)]]} />
              {d.flaggedTasks.length ? (
                <>
                  <h3>Left unassigned when access was removed</h3>
                  <Table empty="" rows={d.flaggedTasks} cols={[['Task', (t) => t.title], ['Company', (t) => t.client_name], ['Project', (t) => t.project_name]]} />
                </>
              ) : null}
            </section>

            <section className="card wide" aria-labelledby="pp-au">
              <h2 id="pp-au">Recent activity</h2>
              <Table empty="No recorded activity yet." rows={d.activity} cols={[
                ['When', (x) => when(x.occurred_at)],
                ['Who', (x) => x.actor_name ?? '—'],
                ['Action', (x) => x.action],
                ['Outcome', (x) => <Badge v={x.outcome} />],
                ...(d.can.removeAccess || d.activity.some((x: any) => 'metadata' in x) ? [['Details', (x: any) => { const m = x.metadata && Object.keys(x.metadata).length ? JSON.stringify(x.metadata) : ''; return m ? <code className="small break">{m.length > 120 ? `${m.slice(0, 120)}…` : m}</code> : '—'; }] as [string, (x: any) => any]] : []),
              ]} />
            </section>

            {removing ? (
              <RemoveAccess id={id} name={name} onClose={() => setRemoving(false)} onDone={(s) => {
                setRemoving(false);
                a.setMsg({ ok: true, text: s.changed
                  ? `Access removed: ${s.grantsRevoked} grant(s) revoked, ${s.sessionsEnded} session(s) ended, ${s.tasksReassigned} task(s) reassigned, ${s.tasksUnassigned} left unassigned and flagged, ${s.executionGrantsRevoked} execution grant(s) revoked, ${s.workflowRunsCancelled} workflow run(s) cancelled.`
                  : 'Access was already removed; nothing left to revoke.' });
                reload();
              }} />
            ) : null}
          </div>
        );
      }}
    </View>
  );
}

function RemoveAccess({ id, name, onClose, onDone }: { id: string; name: string; onClose: () => void; onDone: (s: Summary) => void }) {
  const [people] = useResource<Array<{ id: string; display_name: string | null; email: string; role: string }>>('/api/team/assignable');
  const [to, setTo] = useState('');
  const [reason, setReason] = useState('');
  const [sure, setSure] = useState(false);
  const a = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => {
      const s = await post<Summary>(`/api/team/people/${id}/remove-access`, { reassignTo: to || null, reason });
      onDone(s);
    });
  };
  return (
    <Dialog open title={`Remove access for ${name}`} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <p>This suspends the membership, revokes every company grant and their execution grants, cancels the open workflow runs assigned to them and ends all of their sessions at once. It is recorded in the audit log.</p>
        <p><strong>Not touched:</strong> their accounts outside this app (Google Workspace, GitHub, Dokploy, Stripe, DocuSeal and WhatsApp). Remove those yourself in each service.</p>
        <Field label="Hand over their open tasks to" hint="Leave unassigned to flag the tasks for a manager to pick up.">
          <select value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Leave unassigned and flag</option>
            {people.state === 'ready' ? people.data.filter((p) => p.id !== id).map((p) => <option key={p.id} value={p.id}>{p.display_name ?? p.email} ({label(p.role)})</option>) : null}
          </select>
        </Field>
        <Field label="Reason">
          <textarea required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <label className="check"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> I understand this ends their access now</label>
        <div className="row wrap">
          <button type="submit" className="danger" disabled={!sure || a.busy}>Remove access</button>
          <button type="button" className="secondary" onClick={onClose}>Cancel</button>
        </div>
        {a.node}
      </form>
    </Dialog>
  );
}
