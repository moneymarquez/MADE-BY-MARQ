import { useState, type FormEvent } from 'react';
import { Dialog, Field, View, day, label, post, useAction, useAsk, useResource, when } from '../lib';
import { DialingPermissions } from './Permissions';
import { Bars, Pill, initials, statusText } from './ui';
import { MyCalendar, MyChecklist, Profile, type TeamMe } from './legacy';
import { CompensationPanel } from './Compensation';

// Team → People: counts, invite, every person with status, and an
// expandable profile (profile, availability, work, permissions,
// performance, training, agreements, compensation, activity) built from
// existing records. Staff see only themselves.

interface Person { id: string; email: string; displayName: string | null; role: string; status: string; stage?: string; track?: string | null; documents?: { total: number; done: number } }
interface SalesRow { membership_id: string; calls: number; conversations: number; interested: number; meetings: number }
interface Directory {
  self: string; canManage: boolean;
  counts: { total: number; active: number; onboarding: number; suspended: number; invitations: number } | null;
  people: Person[]; invitations?: Array<{ id: string; email: string; role: string; track: string | null; expires_at: string }>;
  sales: { days: number; reps: SalesRow[] | null; reason: string | null };
}

const TRACKS = [['sales', 'Sales (calling)'], ['design', 'Design'], ['development', 'Development'], ['marketing', 'Marketing'], ['operations', 'Operations']] as const;
const DOCS = [['nda', 'Confidentiality agreement (NDA)'], ['contractor_agreement', 'Independent contractor agreement'], ['employee_agreement', 'Employment agreement'], ['tax_form', 'Tax form (W-9 or W-8BEN)']] as const;
export const nameOf = (p: { displayName?: string | null; display_name?: string | null; email: string }) => p.displayName ?? p.display_name ?? p.email.split('@')[0]!;

export function PeopleTab({ me, refresh }: { me: TeamMe; refresh: () => void }) {
  const [r, reload] = useResource<Directory>('/api/team/directory');
  const [inviting, setInviting] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <View r={r} retry={reload}>
        {(d) => {
          const names = new Map(d.people.map((p) => [p.id, nameOf(p)]));
          const reps = (d.sales.reps ?? []).filter((x) => names.has(x.membership_id));
          return (
            <>
              <section className="tm-card" aria-labelledby="tm-people-h">
                <div className="tm-head">
                  <div>
                    <h2 id="tm-people-h">People</h2>
                    {d.counts ? (
                      <p className="tm-counts" style={{ marginTop: 8 }}>
                        <span><strong>{d.counts.total}</strong> people</span><span><strong>{d.counts.active}</strong> active</span>
                        <span><strong>{d.counts.onboarding}</strong> onboarding</span><span><strong>{d.counts.invitations}</strong> open invitations</span>
                        {d.counts.suspended ? <span><strong>{d.counts.suspended}</strong> suspended</span> : null}
                      </p>
                    ) : <p className="tm-sub">Your profile, work and permissions.</p>}
                  </div>
                  {d.canManage ? <button type="button" className="tm-btn" onClick={() => setInviting(true)}>Invite</button> : null}
                </div>
                <ul className="tm-people">
                  {d.people.map((p) => {
                    const expanded = open === p.id;
                    return (
                      <li key={p.id}>
                        <button type="button" className="tm-person-row" aria-expanded={expanded} aria-controls={`tm-p-${p.id}`} onClick={() => setOpen(expanded ? null : p.id)}>
                          <span className="tm-avatar" aria-hidden="true">{initials(nameOf(p))}</span>
                          <span>
                            <span className="tm-person-name">{nameOf(p)}{p.id === d.self ? ' (you)' : ''}</span>
                            <span className="tm-person-meta" style={{ display: 'block' }}>{label(p.role)}{p.track ? ` · ${p.track}` : ''} · {p.email}</span>
                          </span>
                          <span className="tm-row" style={{ gap: 8 }}>
                            <Pill v={p.status === 'active' && p.stage && p.stage !== 'active' ? p.stage : p.status} />
                            <span className="tm-chev" aria-hidden="true">›</span>
                          </span>
                        </button>
                        {expanded ? <div id={`tm-p-${p.id}`}><PersonDetail person={p} owner={d.canManage} self={p.id === d.self} sales={reps.find((x) => x.membership_id === p.id) ?? null} days={d.sales.days} onChanged={reload} /></div> : null}
                      </li>
                    );
                  })}
                </ul>
              </section>

              <section className="tm-card" aria-labelledby="tm-sales-h">
                <h2 id="tm-sales-h">Sales, last {d.sales.days} days</h2>
                <p className="tm-sub">From recorded calls and booked meetings. {d.canManage || d.counts ? 'One row per person who called.' : 'Your own numbers.'}</p>
                {d.sales.reps === null ? <p className="tm-sub">Not available: {d.sales.reason}</p>
                  : reps.length === 0 ? <p className="tm-sub">No calls recorded in this period yet.</p>
                    : <Bars label={`Calls and meetings per person, last ${d.sales.days} days`} series={[{ name: 'Calls' }, { name: 'Meetings', gold: true }]}
                        rows={reps.map((x) => ({ name: names.get(x.membership_id)!, values: [x.calls, x.meetings] }))} />}
              </section>

              {d.invitations?.length ? (
                <section className="tm-card" aria-labelledby="tm-inv-h">
                  <h2 id="tm-inv-h">Open invitations</h2>
                  <ul className="tm-kv">{d.invitations.map((i) => <li key={i.id}><span>{i.email} · {label(i.role)}{i.track ? ` · ${i.track}` : ''}</span><span>expires {when(i.expires_at)}</span></li>)}</ul>
                </section>
              ) : null}
            </>
          );
        }}
      </View>
      <div className="tm-cols">
        <MyChecklist />
        <MyCalendar />
        <Profile me={me} refresh={refresh} />
      </div>
      {inviting ? <Invite onClose={() => setInviting(false)} onDone={reload} /> : null}
    </>
  );
}

function Invite({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ email: '', role: 'staff', track: 'sales', paperwork: ['nda', 'contractor_agreement'] as string[] });
  const [link, setLink] = useState<string | null>(null);
  const a = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => {
      const r = await post<{ claimUrl: string }>('/api/team/onboarding/invitations', f);
      setLink(r.claimUrl);
      onDone();
    }, 'Invitation created. Nothing was emailed: copy the link and share it privately.');
  };
  return (
    <Dialog open title="Invite someone" onClose={onClose}>
      {link ? (
        <div className="stack">
          <p>One-time link (expires; works only for {f.email}):</p>
          <p className="tm-code">{link}</p>
          <div className="row"><button type="button" onClick={() => void navigator.clipboard?.writeText(link)}>Copy link</button><button type="button" className="secondary" onClick={onClose}>Done</button></div>
          {a.node}
        </div>
      ) : (
        <form className="stack" onSubmit={submit}>
          <Field label="Email"><input type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="Access"><select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}><option value="staff">Staff (scoped)</option><option value="manager">Manager</option></select></Field>
          <Field label="Role track" hint="Decides which onboarding questions and training they get."><select value={f.track} onChange={(e) => setF({ ...f, track: e.target.value })}>{TRACKS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          <fieldset className="tm-fieldset">
            <legend>Paperwork they need (prepared in DocuSeal; nothing is sent from here)</legend>
            {DOCS.map(([k, l]) => (
              <label key={k} className="tm-check"><input type="checkbox" checked={f.paperwork.includes(k)} onChange={(e) => setF({ ...f, paperwork: e.target.checked ? [...f.paperwork, k] : f.paperwork.filter((x) => x !== k) })} /> {l}</label>
            ))}
          </fieldset>
          <div className="row wrap"><button type="submit" disabled={a.busy}>Create invitation link</button><button type="button" className="secondary" onClick={onClose}>Cancel</button></div>
          {a.node}
        </form>
      )}
    </Dialog>
  );
}

function PersonDetail({ person, owner, self, sales, days, onChanged }: { person: Person; owner: boolean; self: boolean; sales: SalesRow | null; days: number; onChanged: () => void }) {
  const [pp, reloadPP] = useResource<any>(`/api/team/people/${person.id}`);
  const [ob] = useResource<any>(owner || !self ? `/api/team/onboarding/${person.id}` : '/api/team/onboarding/me');
  const a = useAction();
  const q = useAsk();
  const name = nameOf(person);
  const setStatus = async (status: 'active' | 'suspended') => {
    const v = await q.ask({ title: `${status === 'active' ? 'Activate' : 'Suspend'} ${name}`, body: status === 'suspended' ? 'They are signed out everywhere at once.' : 'Activating from here skips any unfinished onboarding step (recorded as an override).', fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true }], confirmLabel: status === 'active' ? 'Activate' : 'Suspend', danger: status === 'suspended' });
    if (v) await a.run(async () => { await post(`/api/team/members/${person.id}/status`, { status, reason: v.reason }); onChanged(); reloadPP(); }, status === 'active' ? 'Activated.' : 'Suspended; sessions ended.');
  };
  const setRole = async () => {
    const v = await q.ask({ title: `Change ${name}'s access level`, body: 'Type manager or staff. They are signed out so the change applies at once.', fields: [{ name: 'role', label: 'New access level', required: true, initial: person.role === 'manager' ? 'staff' : 'manager' }], confirmLabel: 'Change' });
    if (v && (v.role === 'manager' || v.role === 'staff')) await a.run(async () => { await post(`/api/team/members/${person.id}/role`, { role: v.role }); onChanged(); }, 'Access level changed.');
  };
  return (
    <div className="tm-person-body">
      <View r={pp} retry={reloadPP}>
        {(d) => (
          <>
            <section className="tm-section" aria-labelledby={`pr-${person.id}`}>
              <h3 id={`pr-${person.id}`}>Profile</h3>
              <ul className="tm-kv">
                <li><span>Email</span><span>{d.person.email}</span></li>
                <li><span>Access level</span><span>{label(d.person.role)}</span></li>
                <li><span>Status</span><span><Pill v={d.person.status} /></span></li>
                <li><span>Since</span><span>{day(d.person.createdAt)}</span></li>
                {ob.state === 'ready' && ob.data.profile?.timezone ? <li><span>Time zone</span><span>{ob.data.profile.timezone}</span></li> : null}
              </ul>
              <p className="tm-small" style={{ marginTop: 8 }}><a href={`/app/team/person/${person.id}`}>Open the full person page</a></p>
            </section>
            <section className="tm-section" aria-labelledby={`av-${person.id}`}>
              <h3 id={`av-${person.id}`}>Availability</h3>
              {ob.state === 'ready' && ob.data.profile?.availability && Object.keys(ob.data.profile.availability).length
                ? <ul className="tm-kv">{Object.entries(ob.data.profile.availability as Record<string, string[]>).map(([k, v]) => <li key={k}><span>{k[0]!.toUpperCase() + k.slice(1)}</span><span>{v.join(', ')}</span></li>)}</ul>
                : <p className="tm-sub" style={{ marginTop: 0 }}>Not shared yet (it is part of their onboarding profile).</p>}
            </section>
            <section className="tm-section" aria-labelledby={`wk-${person.id}`}>
              <h3 id={`wk-${person.id}`}>Work</h3>
              {d.tasks.length ? <ul className="tm-kv">{d.tasks.slice(0, 6).map((t: any) => <li key={t.id}><span><a href={`/app/projects/${t.project_id}`}>{t.title}</a></span><span>{t.client_name}</span></li>)}</ul> : <p className="tm-sub" style={{ marginTop: 0 }}>No open tasks.</p>}
              <p className="tm-sub">{d.grants.length ? `Company access: ${d.grants.map((g: any) => g.name).join(', ')}.` : d.person.role === 'staff' ? 'No company access granted.' : `The ${d.person.role} role sees every company.`}</p>
            </section>
            <section className="tm-section" aria-labelledby={`pf-${person.id}`}>
              <h3 id={`pf-${person.id}`}>Performance</h3>
              {sales ? <Bars label={`${name}, last ${days} days`} series={[{ name: 'Calls' }, { name: 'Conversations' }, { name: 'Interested' }, { name: 'Meetings', gold: true }]} rows={[{ name: `Last ${days} days`, values: [sales.calls, sales.conversations, sales.interested, sales.meetings] }]} />
                : <p className="tm-sub" style={{ marginTop: 0 }}>No recorded calls in the last {days} days.</p>}
            </section>
            {person.role !== 'owner' ? (
              <section className="tm-section span" aria-labelledby={`pm-${person.id}`}>
                <h3 id={`pm-${person.id}`}>Permissions</h3>
                <DialingPermissions membershipId={person.id} name={name} />
              </section>
            ) : null}
            <section className="tm-section" aria-labelledby={`tr-${person.id}`}>
              <h3 id={`tr-${person.id}`}>Training</h3>
              {ob.state === 'ready' ? (
                <ul className="tm-steps">{ob.data.training.map((t: any) => <li key={t.key}><span className={`tm-tick ${t.doneAt ? 'done' : ''}`} aria-hidden="true">{t.doneAt ? '✓' : ''}</span><span>{t.title}<span className="sr-only">{t.doneAt ? ' (done)' : ' (not yet)'}</span></span></li>)}</ul>
              ) : <p className="tm-sub" style={{ marginTop: 0 }}>Loading…</p>}
              <p className="tm-sub">Checklist: {d.checklist.filter((c: any) => c.done).length} of {d.checklist.length} done.</p>
            </section>
            <section className="tm-section" aria-labelledby={`ag-${person.id}`}>
              <h3 id={`ag-${person.id}`}>Agreements</h3>
              {ob.state === 'ready' && ob.data.documents.length
                ? <ul className="tm-kv">{ob.data.documents.map((x: any) => <li key={x.id}><span>{x.title}</span><span><Pill v={x.status} /></span></li>)}</ul>
                : <p className="tm-sub" style={{ marginTop: 0 }}>No paperwork on file in the app.</p>}
            </section>
            <section className="tm-section" aria-labelledby={`cp-${person.id}`}>
              <h3 id={`cp-${person.id}`}>Compensation</h3>
              <ul className="tm-kv">
                <li><span>Their expectation</span><span>{ob.state === 'ready' && ob.data.answers?.comp_expectation ? `${ob.data.answers.comp_expectation}${ob.data.answers.comp_model ? ` (${ob.data.answers.comp_model})` : ''}` : 'Not given'}</span></li>
              </ul>
              {owner || self ? <CompensationPanel membershipId={person.id} idPrefix={`cp-${person.id}`} /> : <p className="tm-sub">Agreed pay and commission are visible to the owner and to the person only.</p>}
            </section>
            <section className="tm-section span" aria-labelledby={`ac-${person.id}`}>
              <h3 id={`ac-${person.id}`}>Activity</h3>
              {d.activity.length ? <ul className="tm-kv tm-scroll">{d.activity.slice(0, 12).map((x: any, i: number) => <li key={i}><span>{x.action}</span><span>{when(x.occurred_at)} · {statusText(x.outcome)}</span></li>)}</ul> : <p className="tm-sub" style={{ marginTop: 0 }}>No recorded activity yet.</p>}
            </section>
            {owner && !self && person.role !== 'owner' ? (
              <div className="tm-row span">
                {person.status !== 'active' && person.status !== 'offboarded' ? <button type="button" className="tm-btn secondary" disabled={a.busy} onClick={() => void setStatus('active')}>Activate</button> : null}
                {person.status === 'active' ? <button type="button" className="tm-btn secondary" disabled={a.busy} onClick={() => void setStatus('suspended')}>Suspend</button> : null}
                {person.status !== 'offboarded' ? <button type="button" className="tm-btn secondary" disabled={a.busy} onClick={() => void setRole()}>Change access level</button> : null}
                <a className="tm-btn danger" href={`/app/team/person/${person.id}`}>Offboard…</a>
              </div>
            ) : null}
            {a.node}
            {q.node}
          </>
        )}
      </View>
    </div>
  );
}
