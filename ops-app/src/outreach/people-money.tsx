import { useState, type FormEvent } from 'react';
import { View, day, label, money, patch, post, useAction, useAsk, useResource, when } from '../lib';

// Recruitment pipeline and referral partners (MB-4.6) on their channel
// dashboards. Owner and manager; commission rules, earned commission and
// payout records are owner only (the server refuses everyone else and the
// screen does not offer them). Nothing here sends invitations, schedules a
// calendar or pays anyone.

/* eslint-disable @typescript-eslint/no-explicit-any */
const NEXT: Record<string, string> = { applied: 'screened', screened: 'interviewed', interviewed: 'offered', offered: 'hired' };
const SOURCES = ['referral', 'job_board', 'social', 'website', 'outreach', 'agency', 'other'];
const pct = (r: any) => (r && r.rate !== null ? `${r.rate}%` : '—');
const hrs = (h: number | null) => (h === null ? '—' : h < 48 ? `${h} h` : `${Math.round(h / 2.4) / 10} days`);
const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

// ── Recruitment ──────────────────────────────────────────────────────────
export function RecruitmentPanel() {
  const [an, reloadAn] = useResource<any>('/api/recruitment/analytics?days=90');
  const [list, reloadList] = useResource<any[]>('/api/recruitment/candidates');
  const [team] = useResource<any[]>('/api/team/assignable');
  const reload = () => { reloadAn(); reloadList(); };
  const a = useAction();
  const { ask, node } = useAsk();
  const [f, setF] = useState({ fullName: '', email: '', role: '', source: 'referral' });
  const add = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => { const x = await post('/api/recruitment/candidates', { fullName: f.fullName, email: f.email || null, role: f.role, source: f.source }); setF({ ...f, fullName: '', email: '' }); reload(); return x; }, 'Candidate added.');
  };
  const move = (c: any, to: string) => void a.run(async () => {
    let reason: string | null = null;
    if (to === 'declined') {
      const v = await ask({ title: `Decline ${c.full_name}`, fields: [{ name: 'reason', label: 'Why?', type: 'textarea', required: true }], confirmLabel: 'Decline', danger: true });
      if (!v) return null;
      reason = String(v.reason);
    }
    const x = await post(`/api/recruitment/candidates/${c.id}/move`, { to, reason, expectedVersion: c.version });
    reload();
    return x;
  }, (x) => (x ? `Moved to ${label(to)}.` : null));
  return (
    <div className="or-pm" data-testid="recruitment-panel">
      <div className="or-pm-grid">
        <section className="or-card" aria-labelledby="rc-funnel">
          <h3 id="rc-funnel">Hiring funnel (last 90 days)</h3>
          <View r={an} retry={reloadAn}>
            {(d) => d.applied === 0 ? <p className="or-muted">No candidate applied in this period.</p> : (
              <>
                <ul className="or-plain">
                  {d.stages.map((s: any) => <li key={s.stage}><span>{label(s.stage)}</span><span><strong>{s.candidates}</strong>{s.fromPrevious ? <span className="or-muted"> · {pct(s.fromPrevious)} of previous</span> : null}</span></li>)}
                  <li><span>Declined</span><span><strong>{d.declined}</strong></span></li>
                </ul>
                <p className="small">Hire rate {pct(d.hireRate)} ({d.hired} of {d.applied}). Interviews in the period: {d.interviews.scheduled} ({d.interviews.completed} completed, {d.interviews.no_show} no-show).</p>
                <h4>Time in stage (median)</h4>
                <ul className="or-plain">{d.timeInStage.map((t: any) => <li key={t.stage}><span>{label(t.stage)}</span><span>{hrs(t.medianHours)} <span className="or-muted">· {t.completedStays} moved on</span></span></li>)}</ul>
                <h4>By source</h4>
                <ul className="or-plain">{d.bySource.map((s: any) => <li key={s.key}><span>{label(s.key)}</span><span>{s.hired} hired of {s.applied} · {pct(s.hireRate)}</span></li>)}</ul>
                <p className="or-muted small">{d.definitions.cohort} {d.definitions.timeInStage}</p>
              </>
            )}
          </View>
        </section>
        <section className="or-card" aria-labelledby="rc-add">
          <h3 id="rc-add">Add a candidate</h3>
          <form className="or-inline" onSubmit={add}>
            <label className="or-field"><span>Name</span><input required maxLength={200} value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} /></label>
            <label className="or-field"><span>Email (optional)</span><input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
            <label className="or-field"><span>Role</span><input required maxLength={100} value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })} placeholder="Sales representative" /></label>
            <label className="or-field"><span>Source</span><select value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })}>{SOURCES.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select></label>
            <button type="submit" disabled={a.busy}>Add candidate</button>
          </form>
          <p className="or-muted small">Only a name, an optional email, the role and where they came from are kept. Archiving removes the email and notes.</p>
        </section>
      </div>
      {a.node}
      <section className="or-card" aria-labelledby="rc-list">
        <h3 id="rc-list">Candidates</h3>
        <View r={list} retry={reloadList}>
          {(rows) => rows.length ? (
            <ul className="or-plain">
              {rows.map((c) => (
                <li key={c.id}>
                  <span><strong>{c.full_name}</strong> <span className="or-muted">· {c.role} · {label(c.source)} · {label(c.stage)} since {day(c.stage_changed_at)}{c.next_interview ? ` · interview ${when(c.next_interview)}` : ''}</span></span>
                  <span className="or-row-actions">
                    {NEXT[c.stage] ? <button type="button" className="secondary sm" disabled={a.busy} onClick={() => move(c, NEXT[c.stage])}>Move to {label(NEXT[c.stage])}</button> : null}
                    {NEXT[c.stage] ? <button type="button" className="secondary sm" disabled={a.busy} onClick={() => move(c, 'declined')}>Decline</button> : null}
                    <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/recruitment/candidates/${c.id}/archive`, {}); reload(); }, 'Archived. Email and notes removed.')}>Archive</button>
                  </span>
                  <Interviews c={c} team={team.state === 'ready' ? team.data : []} onChange={reload} />
                </li>
              ))}
            </ul>
          ) : <p className="or-muted">No candidates yet. Add one above; people join the team through a Team invitation once hired.</p>}
        </View>
      </section>
      {node}
    </div>
  );
}

function Interviews({ c, team, onChange }: { c: any; team: any[]; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [r, reload] = useResource<any[]>(open ? `/api/recruitment/candidates/${c.id}/interviews` : null);
  const [f, setF] = useState({ at: localInput(new Date(Date.now() + 86_400_000)), minutes: 30, format: 'video', interviewerId: '' });
  const a = useAction();
  const done = () => { reload(); onChange(); };
  const open_ = c.stage !== 'hired' && c.stage !== 'declined';
  return (
    <details className="or-full" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>Interviews ({c.interviews})</summary>
      {open ? <View r={r} retry={reload}>
        {(rows) => (
          <div className="stack">
            {rows.length ? <ul className="or-plain">{rows.map((i) => (
              <li key={i.id}><span>{when(i.scheduled_at)} · {i.minutes} min · {label(i.format)}{i.interviewer ? ` · ${i.interviewer}` : ''} · <strong>{label(i.status)}</strong></span>
                {i.status === 'scheduled' ? <span className="or-row-actions">{(['completed', 'no_show', 'cancelled'] as const).map((s) => (
                  <button key={s} type="button" className="secondary sm" disabled={a.busy} onClick={() => void a.run(async () => { await patch(`/api/recruitment/interviews/${i.id}`, { status: s, expectedVersion: i.version }); done(); }, 'Saved.')}>{label(s)}</button>
                ))}</span> : null}</li>
            ))}</ul> : <p className="or-muted small">No interview recorded.</p>}
            {open_ ? (
              <form className="or-inline" onSubmit={(e) => { e.preventDefault(); void a.run(async () => { await post(`/api/recruitment/candidates/${c.id}/interviews`, { scheduledAt: new Date(f.at).toISOString(), minutes: Number(f.minutes), format: f.format, interviewerId: f.interviewerId || null }); done(); }, 'Interview recorded. No calendar invitation was sent.'); }}>
                <label className="or-field"><span>When</span><input type="datetime-local" required value={f.at} onChange={(e) => setF({ ...f, at: e.target.value })} /></label>
                <label className="or-field"><span>Minutes</span><input type="number" min={10} max={240} value={f.minutes} onChange={(e) => setF({ ...f, minutes: Number(e.target.value) })} /></label>
                <label className="or-field"><span>Format</span><select value={f.format} onChange={(e) => setF({ ...f, format: e.target.value })}><option value="phone">Phone</option><option value="video">Video</option><option value="in_person">In person</option></select></label>
                <label className="or-field"><span>Interviewer</span><select value={f.interviewerId} onChange={(e) => setF({ ...f, interviewerId: e.target.value })}><option value="">Not set</option>{team.map((t) => <option key={t.id} value={t.id}>{t.display_name ?? t.email}</option>)}</select></label>
                <button type="submit" className="secondary" disabled={a.busy}>Record interview</button>
              </form>
            ) : null}
            {a.node}
          </div>
        )}
      </View> : null}
    </details>
  );
}

// ── Referrals ────────────────────────────────────────────────────────────
export function ReferralsPanel({ owner }: { owner: boolean }) {
  const [r, reload] = useResource<any>('/api/referrals/partners');
  const [att, reloadAtt] = useResource<any[]>('/api/referrals/attributions');
  const [leads] = useResource<any[]>('/api/leads');
  const [clients] = useResource<any[]>('/api/clients');
  const [team] = useResource<any[]>(owner ? '/api/team/assignable' : null);
  const a = useAction();
  const { ask, node } = useAsk();
  const [f, setF] = useState({ name: '', kind: 'partner', email: '' });
  const [cr, setCr] = useState({ payee: '', target: '' });
  const all = () => { reload(); reloadAtt(); };
  const partners: any[] = r.state === 'ready' ? r.data.partners : [];
  const credit = (e: FormEvent) => {
    e.preventDefault();
    const [pk, pid] = cr.payee.split(':');
    const [tk, tid] = cr.target.split(':');
    void a.run(async () => {
      const x = await post('/api/referrals/attributions', { ...(pk === 'p' ? { partnerId: pid } : { membershipId: pid }), ...(tk === 'l' ? { leadId: tid } : { clientId: tid }) });
      setCr({ payee: '', target: '' });
      all();
      return x;
    }, 'Credit recorded.');
  };
  return (
    <div className="or-pm" data-testid="referrals-panel">
      <div className="or-pm-grid">
        <section className="or-card" aria-labelledby="rf-add">
          <h3 id="rf-add">Add a partner or referrer</h3>
          <form className="or-inline" onSubmit={(e) => { e.preventDefault(); void a.run(async () => { const x = await post('/api/referrals/partners', { name: f.name, kind: f.kind, email: f.email || null }); setF({ ...f, name: '', email: '' }); reload(); return x; }, 'Partner added.'); }}>
            <label className="or-field"><span>Name</span><input required maxLength={200} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
            <label className="or-field"><span>Kind</span><select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="partner">Partner</option><option value="client_referrer">Client referrer</option><option value="affiliate">Affiliate</option></select></label>
            <label className="or-field"><span>Email (optional)</span><input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
            <button type="submit" disabled={a.busy}>Add partner</button>
          </form>
        </section>
        <section className="or-card" aria-labelledby="rf-credit">
          <h3 id="rf-credit">Credit a referral</h3>
          <form className="or-inline" onSubmit={credit}>
            <label className="or-field"><span>Referred by</span>
              <select required value={cr.payee} onChange={(e) => setCr({ ...cr, payee: e.target.value })}>
                <option value="">Choose…</option>
                <optgroup label="Partners">{partners.filter((p) => p.status === 'active').map((p) => <option key={p.id} value={`p:${p.id}`}>{p.name}</option>)}</optgroup>
                {owner && team.state === 'ready' ? <optgroup label="Team members (owner)">{team.data.map((t) => <option key={t.id} value={`m:${t.id}`}>{t.display_name ?? t.email}</option>)}</optgroup> : null}
              </select></label>
            <label className="or-field"><span>Lead or client</span>
              <select required value={cr.target} onChange={(e) => setCr({ ...cr, target: e.target.value })}>
                <option value="">Choose…</option>
                <optgroup label="Leads">{(leads.state === 'ready' ? leads.data : []).filter((l) => l.status !== 'duplicate').slice(0, 200).map((l) => <option key={l.id} value={`l:${l.id}`}>{l.business_name}</option>)}</optgroup>
                <optgroup label="Clients">{(clients.state === 'ready' ? clients.data : []).slice(0, 200).map((c) => <option key={c.id} value={`c:${c.id}`}>{c.name}</option>)}</optgroup>
              </select></label>
            <button type="submit" className="secondary" disabled={a.busy}>Record credit</button>
          </form>
          <p className="or-muted small">One credit per lead or client. Commission is earned only on payments recorded in the ledger{owner ? '' : ' (amounts are owner only)'}.</p>
        </section>
      </div>
      {a.node}
      <section className="or-card" aria-labelledby="rf-list">
        <h3 id="rf-list">Partners</h3>
        <View r={r} retry={reload}>
          {(d) => d.partners.length ? (
            <ul className="or-plain">
              {d.partners.map((p: any) => (
                <li key={p.id}>
                  <span><strong>{p.name}</strong> <span className="or-muted">· {label(p.kind)} · {p.status} · {p.leads} leads, {p.clients} clients credited{owner ? ` · ${p.rule ? `${p.rule.describe} from ${p.rule.effective_from} (v${p.rule.version})` : 'no commission rule'}` : ''}</span></span>
                  <span className="or-row-actions">
                    <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void a.run(async () => { await patch(`/api/referrals/partners/${p.id}`, { status: p.status === 'active' ? 'inactive' : 'active', expectedVersion: p.version }); reload(); }, 'Saved.')}>{p.status === 'active' ? 'Mark inactive' : 'Reactivate'}</button>
                  </span>
                  {owner ? <PartnerMoney p={p} onChange={reload} ask={ask} /> : null}
                </li>
              ))}
            </ul>
          ) : <p className="or-muted">No partners yet.</p>}
        </View>
      </section>
      <section className="or-card" aria-labelledby="rf-att">
        <h3 id="rf-att">Credited referrals</h3>
        <View r={att} retry={reloadAtt}>
          {(rows) => rows.length ? (
            <ul className="or-plain">{rows.map((x) => (
              <li key={x.id}><span>{x.partner ?? x.member} → <strong>{x.client ?? x.lead ?? 'Lead'}</strong> <span className="or-muted">· {day(x.attributed_at)}{x.voided_at ? ` · voided: ${x.void_reason}` : ''}</span></span>
                {owner && !x.voided_at ? <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void a.run(async () => {
                  const v = await ask({ title: 'Void this credit', fields: [{ name: 'reason', label: 'Why?', type: 'textarea', required: true }], confirmLabel: 'Void', danger: true });
                  if (!v) return null;
                  await post(`/api/referrals/attributions/${x.id}/void`, { reason: String(v.reason) }); all(); return true;
                }, (ok) => (ok ? 'Credit voided.' : null))}>Void</button> : null}</li>
            ))}</ul>
          ) : <p className="or-muted">No referral credited yet.</p>}
        </View>
      </section>
      {node}
    </div>
  );
}

function PartnerMoney({ p, onChange, ask }: { p: any; onChange: () => void; ask: ReturnType<typeof useAsk>['ask'] }) {
  const [open, setOpen] = useState(false);
  const [s, reload] = useResource<any>(open ? `/api/referrals/partners/${p.id}/statement?days=90` : null);
  const today = localInput(new Date()).slice(0, 10);
  const [rule, setRule] = useState({ kind: 'percentage', percent: 10, flat: 100, from: today });
  const a = useAction();
  return (
    <details className="or-full" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>Commission and payouts</summary>
      {open ? (
        <div className="stack">
          <form className="or-inline" onSubmit={(e) => { e.preventDefault(); void a.run(async () => {
            await post(`/api/referrals/partners/${p.id}/rules`, { kind: rule.kind, percent: rule.kind === 'percentage' ? Number(rule.percent) : null, flatMinor: rule.kind === 'flat' ? Math.round(Number(rule.flat) * 100) : null, effectiveFrom: rule.from, expectedVersion: p.rule?.version ?? 0 });
            onChange(); reload();
          }, 'New commission rule saved (versioned).'); }}>
            <label className="or-field"><span>Rule</span><select value={rule.kind} onChange={(e) => setRule({ ...rule, kind: e.target.value })}><option value="percentage">Percentage of each payment</option><option value="flat">Flat, on the first payment</option></select></label>
            {rule.kind === 'percentage'
              ? <label className="or-field"><span>Percent</span><input type="number" min={0} max={100} step="0.1" value={rule.percent} onChange={(e) => setRule({ ...rule, percent: Number(e.target.value) })} /></label>
              : <label className="or-field"><span>Amount (USD)</span><input type="number" min={0} step="0.01" value={rule.flat} onChange={(e) => setRule({ ...rule, flat: Number(e.target.value) })} /></label>}
            <label className="or-field"><span>Effective from</span><input type="date" required value={rule.from} onChange={(e) => setRule({ ...rule, from: e.target.value })} /></label>
            <button type="submit" className="secondary" disabled={a.busy}>Save rule</button>
          </form>
          {p.rules?.length ? <p className="or-muted small">History: {p.rules.map((x: any) => `v${x.version} ${x.describe} from ${x.effective_from}`).join('; ')}</p> : null}
          <View r={s} retry={reload}>
            {(d) => (
              <>
                <ul className="or-plain">
                  <li><span>Earned (all time)</span><strong>{money(d.earnedMinor)}</strong></li>
                  <li><span>Earned, last 90 days</span><span>{money(d.periodEarnedMinor)}</span></li>
                  <li><span>Payouts recorded</span><span>{money(d.paidMinor)}</span></li>
                  <li><span>Owed</span><strong>{money(d.owedMinor)}</strong></li>
                </ul>
                {d.lines.length ? <ul className="or-plain">{d.lines.map((l: any) => <li key={l.paymentId} className="small"><span>{d.clients[l.clientId] ?? 'Client'} · {l.day} · {label(l.kind)} {money(l.basisMinor)} · {l.rule}</span><strong>{money(l.commissionMinor)}</strong></li>)}</ul>
                  : <p className="or-muted small">{d.rulesRecorded ? 'No payment from a credited client in this period.' : 'No commission rule yet, so nothing is earned.'} ({d.reportedMode} payments)</p>}
                <button type="button" className="secondary sm" disabled={a.busy} onClick={() => void a.run(async () => {
                  const v = await ask({ title: `Record a payout to ${p.name}`, body: 'Record money you already paid outside the app. Nothing is paid from here.',
                    fields: [{ name: 'amount', label: 'Amount (USD)', type: 'number', required: true, min: 0.01 }, { name: 'paidOn', label: 'Paid on (YYYY-MM-DD)', required: true, initial: today }, { name: 'reference', label: 'Reference (check number, transfer id)' }], confirmLabel: 'Record payout' });
                  if (!v) return null;
                  await post('/api/commission-payouts', { partnerId: p.id, amountMinor: Math.round(Number(v.amount) * 100), paidOn: String(v.paidOn), reference: v.reference ? String(v.reference) : null });
                  reload(); return true;
                }, (ok) => (ok ? 'Payout recorded (nothing was paid from the app).' : null))}>Record payout</button>
                {d.payouts.length ? <ul className="or-plain">{d.payouts.map((x: any) => <li key={x.id} className="small"><span>{x.paid_on} · {x.reference ?? 'no reference'}{x.voided_at ? ` · voided: ${x.void_reason}` : ''}</span><span>{money(x.amount_minor)}</span></li>)}</ul> : null}
              </>
            )}
          </View>
          {a.node}
        </div>
      ) : null}
    </details>
  );
}
