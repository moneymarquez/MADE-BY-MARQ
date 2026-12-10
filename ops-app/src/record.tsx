import { useState, type ReactNode } from 'react';
import { Badge, Dialog, Field, Table, View, day, label, navigate, patch, post, useAction, useResource, when } from './lib';

// Client-record editing (DEV-005) and the Outbound panel (DEV-004). Every
// rule shown here is enforced again by the server: who may reassign, who may
// approve outreach, suppression checks at send time.

type Role = 'owner' | 'manager' | 'staff';

/** datetime-local value → ISO, or null when empty. */
const toIso = (v: string) => (v ? new Date(v).toISOString() : null);
/** ISO → datetime-local value in the browser's zone. */
const toLocal = (iso: string | null | undefined) => {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** A dialog holding one form, with its own status line. */
function FormIn({ open, title, submit, busy, onClose, onSubmit, children, node, danger }: {
  open: boolean; title: string; submit: string; busy: boolean; onClose: () => void; onSubmit: () => void; children?: ReactNode; node: ReactNode; danger?: boolean;
}) {
  return (
    <Dialog open={open} title={title} onClose={onClose}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
        {children}
        {node}
        <div className="row wrap">
          <button type="submit" className={danger ? 'danger' : undefined} disabled={busy}>{submit}</button>
          <button type="button" className="secondary" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Dialog>
  );
}

function useMembers(enabled: boolean) {
  const [r] = useResource<Array<{ id: string; display_name: string | null; email: string; role: string }>>(enabled ? '/api/team/assignable' : null);
  return r.state === 'ready' ? r.data : [];
}

// ── Companies ───────────────────────────────────────────────────────────

export function NewCompany() {
  const a = useAction();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ name: '', domain: '' });
  const close = () => { setOpen(false); a.setMsg(null); };
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Add company</button>
      <FormIn open={open} title="Add company" submit="Create company" busy={a.busy} onClose={close} node={a.node}
        onSubmit={() => void a.run(async () => {
          const c = await post<{ id: string }>('/api/clients', { name: f.name, domain: f.domain || null });
          setOpen(false); setF({ name: '', domain: '' });
          navigate(`/app/outreach/client/${c.id}`);
        })}>
        <Field label="Company name"><input required maxLength={200} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Website" hint="Optional, for example example.com"><input value={f.domain} onChange={(e) => setF({ ...f, domain: e.target.value })} /></Field>
      </FormIn>
    </>
  );
}

export function EditCompany({ client, role, onSaved }: { client: any; role: Role; onSaved: () => void }) {
  const a = useAction();
  const [open, setOpen] = useState(false);
  const canReassign = role !== 'staff';
  const members = useMembers(open && canReassign);
  const [f, setF] = useState({ name: '', domain: '', status: 'prospect', owner: '' });
  const start = () => { setF({ name: client.name, domain: client.domain ?? '', status: client.status, owner: client.owner_membership_id ?? '' }); a.setMsg(null); setOpen(true); };
  return (
    <>
      <button type="button" className="secondary" onClick={start}>Edit company</button>
      <FormIn open={open} title="Edit company" submit="Save company" busy={a.busy} onClose={() => setOpen(false)} node={a.node}
        onSubmit={() => void a.run(async () => {
          const body: Record<string, unknown> = { expectedVersion: client.version, name: f.name, domain: f.domain || null, status: f.status };
          if (canReassign && f.owner && f.owner !== client.owner_membership_id) body.ownerMembershipId = f.owner;
          await patch(`/api/clients/${client.id}`, body);
          setOpen(false); onSaved();
        })}>
        <Field label="Company name"><input required maxLength={200} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Website"><input value={f.domain} onChange={(e) => setF({ ...f, domain: e.target.value })} /></Field>
        <Field label="Status">
          <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
            {['prospect', 'active', 'former'].map((s) => <option key={s} value={s}>{label(s)}</option>)}
          </select>
        </Field>
        {canReassign ? (
          <Field label="Company owner">
            <select value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value })}>
              <option value="">Unassigned</option>
              {members.map((m) => <option key={m.id} value={m.id}>{m.display_name ?? m.email}</option>)}
            </select>
          </Field>
        ) : null}
      </FormIn>
    </>
  );
}

// ── Contacts ────────────────────────────────────────────────────────────

const blankContact = { id: '', version: 0, fullName: '', email: '', phone: '', title: '', isPrimary: false };

export function ContactsCard({ clientId, contacts, engagements, onChange }: { clientId: string; contacts: any[]; engagements: any[]; onChange: () => void }) {
  const a = useAction();
  const [edit, setEdit] = useState<typeof blankContact | null>(null);
  const [archive, setArchive] = useState<any | null>(null);
  const live = contacts.filter((c) => !c.archived_at);
  const archived = contacts.length - live.length;
  const openEngagements = engagements.filter((e) => e.status === 'open' || e.status === 'paused');

  /** Marks the contact primary on the company and on its open engagements,
   *  which is what the lifecycle checks before the questionnaire. */
  const makePrimary = async (c: { id: string; version: number; fullName: string; email: string | null; phone: string | null; title: string | null }) => {
    await post(`/api/clients/${clientId}/contacts`, { id: c.id, expectedVersion: c.version, fullName: c.fullName, email: c.email || null, phone: c.phone || null, title: c.title || null, isPrimary: true });
    for (const e of openEngagements) if (e.primary_contact_id !== c.id) await patch(`/api/engagements/${e.id}`, { expectedVersion: e.version, primaryContactId: c.id });
  };

  const save = () => void a.run(async () => {
    const e = edit!;
    if (e.id) {
      if (e.isPrimary) await makePrimary({ id: e.id, version: e.version, fullName: e.fullName, email: e.email, phone: e.phone, title: e.title });
      else await post(`/api/clients/${clientId}/contacts`, { id: e.id, expectedVersion: e.version, fullName: e.fullName, email: e.email || null, phone: e.phone || null, title: e.title || null });
    } else {
      const r = await post<{ id: string; version: number }>(`/api/clients/${clientId}/contacts`, { fullName: e.fullName, email: e.email || null, phone: e.phone || null, title: e.title || null, isPrimary: e.isPrimary || undefined });
      if (e.isPrimary) for (const g of openEngagements) await patch(`/api/engagements/${g.id}`, { expectedVersion: g.version, primaryContactId: r.id });
    }
    setEdit(null); onChange();
  }, 'Contact saved.');

  return (
    <section className="card" aria-labelledby="cd-c">
      <h2 id="cd-c">Contacts</h2>
      <Table empty="No contacts yet." rows={live} cols={[
        ['Name', (c) => <>{c.full_name}{c.is_primary ? <> <Badge v="primary" /></> : null}{c.title ? <><br /><span className="muted small">{c.title}</span></> : null}</>],
        ['Email', (c) => c.email ?? '—'],
        ['Actions', (c) => (
          <div className="row wrap">
            {!c.is_primary ? (
              <button type="button" className="secondary" disabled={a.busy} aria-label={`Make ${c.full_name} the primary contact`}
                onClick={() => void a.run(async () => { await makePrimary({ id: c.id, version: c.version, fullName: c.full_name, email: c.email, phone: c.phone, title: c.title }); onChange(); }, `${c.full_name} is now the primary contact.`)}>Make primary</button>
            ) : null}
            <button type="button" className="secondary" aria-label={`Edit ${c.full_name}`}
              onClick={() => { a.setMsg(null); setEdit({ id: c.id, version: c.version, fullName: c.full_name, email: c.email ?? '', phone: c.phone ?? '', title: c.title ?? '', isPrimary: c.is_primary }); }}>Edit</button>
            <button type="button" className="secondary" aria-label={`Archive ${c.full_name}`} onClick={() => { a.setMsg(null); setArchive(c); }}>Archive</button>
          </div>
        )],
      ]} />
      {archived ? <p className="muted small">{archived} archived {archived === 1 ? 'contact' : 'contacts'} hidden.</p> : null}
      <button type="button" onClick={() => { a.setMsg(null); setEdit({ ...blankContact }); }}>Add contact</button>
      {!edit && !archive ? a.node : null}
      <FormIn open={Boolean(edit)} title={edit?.id ? 'Edit contact' : 'Add contact'} submit="Save contact" busy={a.busy} onClose={() => setEdit(null)} node={a.node} onSubmit={save}>
        {edit ? (
          <>
            <Field label="Contact name"><input required maxLength={200} value={edit.fullName} onChange={(e) => setEdit({ ...edit, fullName: e.target.value })} /></Field>
            <Field label="Email"><input type="email" value={edit.email} onChange={(e) => setEdit({ ...edit, email: e.target.value })} /></Field>
            <Field label="Phone"><input type="tel" maxLength={40} value={edit.phone} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} /></Field>
            <Field label="Job title"><input maxLength={100} value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></Field>
            <label className="check"><input type="checkbox" checked={edit.isPrimary} onChange={(e) => setEdit({ ...edit, isPrimary: e.target.checked })} /> Primary contact for this company and its open engagements</label>
          </>
        ) : null}
      </FormIn>
      <FormIn open={Boolean(archive)} title="Archive contact" submit="Archive contact" danger busy={a.busy} onClose={() => setArchive(null)} node={a.node}
        onSubmit={() => void a.run(async () => { await post(`/api/clients/${clientId}/contacts/${archive.id}/archive`, {}); setArchive(null); onChange(); }, 'Contact archived.')}>
        <p>{archive?.full_name} will be hidden from the record and no messages will be sent to them. Their history stays.</p>
      </FormIn>
    </section>
  );
}

// ── Engagement details ──────────────────────────────────────────────────

export function EngagementDetails({ e, contacts, role, onChange }: { e: any; contacts: any[]; role: Role; onChange: () => void }) {
  const a = useAction();
  const [open, setOpen] = useState(false);
  const canReassign = role !== 'staff';
  const members = useMembers(open && canReassign);
  const [f, setF] = useState({ nextAction: '', due: '', contact: '', owner: '' });
  const start = () => { setF({ nextAction: e.next_action ?? '', due: toLocal(e.next_action_due), contact: e.primary_contact_id ?? '', owner: e.owner_membership_id ?? '' }); a.setMsg(null); setOpen(true); };
  return (
    <>
      <p className="small">Next action: {e.next_action ?? 'none'}{e.next_action_due ? ` · due ${when(e.next_action_due)}` : ''}</p>
      <button type="button" className="secondary" onClick={start}>Edit next action and owner</button>
      {!open ? a.node : null}
      <FormIn open={open} title={`Edit ${e.title}`} submit="Save engagement" busy={a.busy} onClose={() => setOpen(false)} node={a.node}
        onSubmit={() => void a.run(async () => {
          const body: Record<string, unknown> = { expectedVersion: e.version, nextAction: f.nextAction.trim() || null, nextActionDue: toIso(f.due), primaryContactId: f.contact || null };
          if (canReassign && f.owner && f.owner !== e.owner_membership_id) body.ownerMembershipId = f.owner;
          await patch(`/api/engagements/${e.id}`, body);
          setOpen(false); onChange();
        }, 'Engagement saved.')}>
        <Field label="Next action"><input maxLength={300} value={f.nextAction} onChange={(x) => setF({ ...f, nextAction: x.target.value })} /></Field>
        <Field label="Due"><input type="datetime-local" value={f.due} onChange={(x) => setF({ ...f, due: x.target.value })} /></Field>
        <Field label="Primary contact">
          <select value={f.contact} onChange={(x) => setF({ ...f, contact: x.target.value })}>
            <option value="">None</option>
            {contacts.filter((c) => !c.archived_at).map((c) => <option key={c.id} value={c.id}>{c.full_name}{c.email ? ` (${c.email})` : ' (no email)'}</option>)}
          </select>
        </Field>
        {canReassign ? (
          <Field label="Engagement owner">
            <select value={f.owner} onChange={(x) => setF({ ...f, owner: x.target.value })}>
              <option value="">Unassigned</option>
              {members.map((m) => <option key={m.id} value={m.id}>{m.display_name ?? m.email}</option>)}
            </select>
          </Field>
        ) : null}
      </FormIn>
    </>
  );
}

// ── Follow-ups ──────────────────────────────────────────────────────────

export function FollowUpsCard({ clientId, rows, onChange }: { clientId: string; rows: any[]; onChange: () => void }) {
  const a = useAction();
  const [f, setF] = useState({ title: '', due: '' });
  const open = rows.filter((r) => !r.done_at);
  const done = rows.length - open.length;
  return (
    <section className="card" aria-labelledby="cd-fu">
      <h2 id="cd-fu">Follow-ups</h2>
      <Table empty="No open follow-ups." rows={open} cols={[
        ['Follow-up', (r) => r.title],
        ['Due', (r) => when(r.due_at)],
        ['Assigned to', (r) => r.assignee_name ?? '—'],
        ['', (r) => <button type="button" className="secondary" disabled={a.busy} aria-label={`Mark ${r.title} done`}
          onClick={() => void a.run(async () => { await post(`/api/clients/${clientId}/follow-ups/${r.id}/done`, {}); onChange(); }, 'Follow-up done.')}>Mark done</button>],
      ]} />
      {done ? <p className="muted small">{done} done.</p> : null}
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void a.run(async () => { await post(`/api/clients/${clientId}/follow-ups`, { title: f.title, dueAt: toIso(f.due) }); setF({ title: '', due: '' }); onChange(); }, 'Follow-up added.'); }}>
        <Field label="Follow-up"><input required maxLength={200} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="Due"><input required type="datetime-local" value={f.due} onChange={(e) => setF({ ...f, due: e.target.value })} /></Field>
        <button type="submit" disabled={a.busy}>Add follow-up</button>
      </form>
      {a.node}
    </section>
  );
}

// ── Consent and suppression ─────────────────────────────────────────────

export function ConsentCard({ contacts, consents, role, onChange }: { contacts: any[]; consents: any[]; role: Role; onChange: () => void }) {
  const a = useAction();
  const emails = [...new Set(contacts.filter((c) => c.email && !c.archived_at).map((c) => c.email as string))];
  const [f, setF] = useState({ email: '', channel: 'email', kind: 'consent', reason: '' });
  const [lift, setLift] = useState<any | null>(null);
  const canLift = role !== 'staff';
  return (
    <section className="card wide" aria-labelledby="cd-cs">
      <h2 id="cd-cs">Consent and suppression</h2>
      <Table empty="No consent or suppression recorded for these contacts." rows={consents} cols={[
        ['Email', (s) => s.email],
        ['Record', (s) => <>{label(s.kind)} · {label(s.channel)}</>],
        ['Reason', (s) => s.reason],
        ['State', (s) => s.lifted_at ? `Lifted ${day(s.lifted_at)}` : s.kind === 'suppression' ? 'In force: no messages are sent' : `Recorded ${day(s.created_at)}`],
        ['', (s) => s.kind === 'suppression' && !s.lifted_at && canLift
          ? <button type="button" className="secondary" aria-label={`Lift suppression for ${s.email}`} onClick={() => { a.setMsg(null); setLift(s); }}>Lift</button> : null],
      ]} />
      {emails.length ? (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void a.run(async () => { await post('/api/consents', { email: f.email || emails[0], channel: f.channel, kind: f.kind, reason: f.reason, source: 'ops_client_record' }); setF({ ...f, reason: '' }); onChange(); }, 'Recorded.'); }}>
          <Field label="Contact email">
            <select value={f.email || emails[0]} onChange={(e) => setF({ ...f, email: e.target.value })}>{emails.map((x) => <option key={x} value={x}>{x}</option>)}</select>
          </Field>
          <Field label="Record">
            <select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
              <option value="consent">Consent given</option>
              <option value="suppression">Do not contact (suppression)</option>
            </select>
          </Field>
          <Field label="Channel">
            <select value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}>{['email', 'sms', 'phone', 'all'].map((x) => <option key={x} value={x}>{label(x)}</option>)}</select>
          </Field>
          <Field label="Reason or evidence" hint="For example: asked by phone on this date"><input required maxLength={300} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
          <button type="submit" disabled={a.busy}>Record</button>
        </form>
      ) : <p className="muted small">Add a contact with an email address to record consent.</p>}
      {!lift ? a.node : null}
      <FormIn open={Boolean(lift)} title="Lift suppression" submit="Lift suppression" danger busy={a.busy} onClose={() => setLift(null)} node={a.node}
        onSubmit={() => void a.run(async () => { await post(`/api/consents/${lift.id}/lift`, {}); setLift(null); onChange(); }, 'Suppression lifted.')}>
        <p>Messages to {lift?.email} will be allowed again. Only lift a suppression when the person has asked to hear from you. This is recorded in the audit log.</p>
      </FormIn>
    </section>
  );
}

// ── Outbound messages (DEV-004) ─────────────────────────────────────────

const deliveryState = (d: any): string => {
  switch (d.status) {
    case 'draft': return 'Draft, waiting for approval';
    case 'approved': return d.last_error ? `Approved, not sent. ${d.last_error}` : 'Approved, not sent yet';
    case 'queued': return 'Approved, queued to send';
    case 'sent': return 'Handed to the email provider';
    case 'provider_confirmed': return 'Delivered (confirmed by the email provider)';
    case 'failed': return `Failed${d.last_error ? `: ${d.last_error}` : ''}`;
    case 'blocked': return `Blocked${d.last_error ? `: ${d.last_error}` : ''}`;
    case 'cancelled': return 'Cancelled';
    default: return label(d.status);
  }
};

export function OutboundPanel({ clientId, contacts, role, flags }: { clientId: string; contacts: any[]; role: Role; flags: Record<string, boolean> }) {
  const [r, reload] = useResource<any[]>(`/api/clients/${clientId}/deliveries`);
  const a = useAction();
  const owner = role === 'owner';
  const reachable = contacts.filter((c) => c.email && !c.archived_at);
  const [f, setF] = useState({ contact: '', subject: '', text: '' });
  const sendsEmail = (kind: string) => flags.email && (kind !== 'outreach' || flags.outreach);
  const approve = (d: any) => void a.run(async () => {
    const res = await post<{ status: string; note: string | null }>(`/api/deliveries/${d.id}/approve`, { payloadHash: d.payload_hash });
    reload();
    a.setMsg(res.status === 'approved'
      ? { ok: true, text: `Approved, not sent. ${res.note ?? 'Sending is off.'}` }
      : { ok: true, text: 'Approved and queued to send.' });
  });
  return (
    <section className="card wide" aria-labelledby="cd-out">
      <h2 id="cd-out">Outbound</h2>
      {!flags.email ? (
        <p className="note warn">Email sending is off (OPS_FLAG_EMAIL). Approving a message records the approval, but nothing is sent until sending is turned on.</p>
      ) : !flags.outreach ? (
        <p className="note warn">Outreach sending is off (OPS_FLAG_OUTREACH). Other messages can be sent; outreach waits after approval.</p>
      ) : null}
      <View r={r} retry={reload}>
        {(rows) => (
          <Table empty="No messages drafted for this company." rows={rows} cols={[
            ['Created', (d) => when(d.created_at)],
            ['To', (d) => d.contact_name],
            ['Message', (d) => <details><summary>{label(d.kind)}: {d.payload?.subject}</summary><p className="prewrap small">{d.payload?.text}</p></details>],
            ['Status', (d) => <><Badge v={d.status} /><br /><span className="small">{deliveryState(d)}</span></>],
            ['Actions', (d) => (
              <div className="row wrap">
                {d.status === 'draft' || d.status === 'approved' ? (
                  d.kind === 'outreach' && !owner
                    ? <span className="muted small">Outreach is approved by the owner.</span>
                    : <button type="button" disabled={a.busy} onClick={() => approve(d)} aria-label={`Approve ${d.payload?.subject}`}>{sendsEmail(d.kind) ? 'Approve and send' : 'Approve (sending is off)'}</button>
                ) : null}
                {d.status === 'failed' ? <button type="button" className="secondary" disabled={a.busy} aria-label={`Retry ${d.payload?.subject}`} onClick={() => void a.run(async () => { await post(`/api/deliveries/${d.id}/retry`, {}); reload(); }, 'Queued to retry.')}>Retry</button> : null}
                {['draft', 'approved', 'queued', 'failed'].includes(d.status) ? <button type="button" className="secondary" disabled={a.busy} aria-label={`Cancel ${d.payload?.subject}`} onClick={() => void a.run(async () => { await post(`/api/deliveries/${d.id}/cancel`, {}); reload(); }, 'Message cancelled.')}>Cancel</button> : null}
              </div>
            )],
          ]} />
        )}
      </View>
      {a.node}
      <h3>Draft an outreach message</h3>
      {reachable.length ? (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void a.run(async () => {
          await post(`/api/clients/${clientId}/deliveries`, { contactId: f.contact || reachable[0].id, kind: 'outreach', subject: f.subject, text: f.text, idempotencyKey: `ui-${crypto.randomUUID()}` });
          setF({ ...f, subject: '', text: '' }); reload();
        }, owner ? 'Draft saved. Review and approve it above.' : 'Draft saved. The owner approves outreach before it is sent.'); }}>
          <Field label="To">
            <select value={f.contact || reachable[0].id} onChange={(e) => setF({ ...f, contact: e.target.value })}>{reachable.map((c) => <option key={c.id} value={c.id}>{c.full_name} ({c.email})</option>)}</select>
          </Field>
          <Field label="Subject"><input required maxLength={200} value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></Field>
          <Field label="Message"><textarea required rows={4} maxLength={20000} value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} /></Field>
          <button type="submit" disabled={a.busy}>Save draft</button>
        </form>
      ) : <p className="muted small">Add a contact with an email address to draft a message.</p>}
    </section>
  );
}
