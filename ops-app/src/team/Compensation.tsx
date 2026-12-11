import { useState } from 'react';
import { View, money, post, useAction, useResource } from '../lib';

// Compensation plans (owner only to change; owner or the person to read).
// Plans are versioned with an effective date and every change needs the
// owner's recent sign-in (step-up) and is audited. Earned commission is
// computed from ledger payments of clients credited to the person; the app
// never pays anyone, payouts are only records of money already paid.

const BASES = [['none', 'No base pay'], ['hourly', 'Hourly'], ['weekly', 'Weekly'], ['monthly', 'Monthly'], ['annual', 'Annual']] as const;
const PER: Record<string, string> = { hourly: 'an hour', weekly: 'a week', monthly: 'a month', annual: 'a year' };
const todayLocal = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10); };

interface Plan { version: number; base_kind: string; base_minor: string | null; commission_percent_bp: number; effective_from: string; note: string | null }
interface Plans { person: { id: string; name: string }; canEdit: boolean; current: Plan | null; upcoming: Plan[]; history: Plan[]; latestVersion: number }

export const describePlan = (p: Plan) =>
  `${p.base_kind === 'none' || p.base_minor == null ? 'No base pay' : `${money(p.base_minor)} ${PER[p.base_kind] ?? ''}`} · ${p.commission_percent_bp / 100}% commission`;

/** One person's plan, history and earned-commission statement. */
export function CompensationPanel({ membershipId, idPrefix }: { membershipId: string; idPrefix: string }) {
  const [r, reload] = useResource<Plans>(`/api/compensation/${membershipId}`);
  const [s, reloadS] = useResource<any>(`/api/compensation/${membershipId}/statement?days=90`);
  const [editing, setEditing] = useState(false);
  return (
    <div className="stack" data-testid="compensation">
      <View r={r} retry={reload}>
        {(d) => (
          <>
            <ul className="tm-kv">
              <li><span>Current plan</span><span>{d.current ? `${describePlan(d.current)} (from ${d.current.effective_from})` : 'No plan recorded in the app'}</span></li>
              {d.upcoming.map((u) => <li key={u.version}><span>Starts {u.effective_from}</span><span>{describePlan(u)}</span></li>)}
            </ul>
            {d.history.length > 1 ? (
              <details className="tm-sub">
                <summary>Plan history ({d.history.length} versions)</summary>
                <ul className="tm-kv">{d.history.map((h) => <li key={h.version}><span>v{h.version} from {h.effective_from}</span><span>{describePlan(h)}{h.note ? ` · ${h.note}` : ''}</span></li>)}</ul>
              </details>
            ) : null}
            {d.canEdit ? (editing
              ? <PlanForm id={`${idPrefix}-plan`} membershipId={membershipId} plan={d.current} expectedVersion={d.latestVersion} onDone={() => { setEditing(false); reload(); reloadS(); }} onCancel={() => setEditing(false)} />
              : <div className="tm-row"><button type="button" className="tm-btn secondary" onClick={() => setEditing(true)}>{d.history.length ? 'Change plan' : 'Record plan'}</button></div>) : null}
          </>
        )}
      </View>
      <View r={s} retry={reloadS}>
        {(d) => (
          <>
            <ul className="tm-kv" aria-label="Commission statement">
              <li><span>Credited clients</span><span>{d.creditedClients}</span></li>
              <li><span>Commission earned, last 90 days</span><span>{money(d.periodEarnedMinor)}</span></li>
              <li><span>Earned (all time)</span><span>{money(d.earnedMinor)}</span></li>
              <li><span>Payouts recorded</span><span>{money(d.paidMinor)}</span></li>
              <li><span>Owed</span><span>{money(d.owedMinor)}</span></li>
            </ul>
            {d.lines.length ? (
              <ul className="tm-kv">{d.lines.map((l: any) => <li key={l.paymentId}><span>{d.clients[l.clientId] ?? 'Client'} · {l.day}</span><span>{money(l.commissionMinor)} ({l.rule})</span></li>)}</ul>
            ) : null}
            <p className="tm-sub">{d.note} Reported from {d.reportedMode} payments.</p>
          </>
        )}
      </View>
    </div>
  );
}

function PlanForm({ id, membershipId, plan, expectedVersion, onDone, onCancel }: { id: string; membershipId: string; plan: Plan | null; expectedVersion: number; onDone: () => void; onCancel: () => void }) {
  const [f, setF] = useState({
    baseKind: plan?.base_kind ?? 'none',
    base: plan?.base_minor != null ? String(Number(plan.base_minor) / 100) : '',
    percent: String((plan?.commission_percent_bp ?? 0) / 100),
    from: todayLocal(), note: '',
  });
  const a = useAction();
  return (
    <form className="stack" aria-label="Compensation plan" onSubmit={(e) => { e.preventDefault(); void a.run(async () => {
      await post(`/api/compensation/${membershipId}/plans`, {
        baseKind: f.baseKind, baseMinor: f.baseKind === 'none' ? null : Math.round(Number(f.base) * 100),
        commissionPercent: Number(f.percent), effectiveFrom: f.from, note: f.note.trim() || null, expectedVersion,
      });
      onDone();
    }); }}>
      <label className="tm-field" htmlFor={`${id}-kind`}><span>Base pay</span>
        <select id={`${id}-kind`} value={f.baseKind} onChange={(e) => setF({ ...f, baseKind: e.target.value })}>{BASES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
      </label>
      {f.baseKind !== 'none' ? (
        <label className="tm-field" htmlFor={`${id}-base`}><span>Base amount (USD {PER[f.baseKind]})</span>
          <input id={`${id}-base`} type="number" min={0} step="0.01" required value={f.base} onChange={(e) => setF({ ...f, base: e.target.value })} />
        </label>
      ) : null}
      <label className="tm-field" htmlFor={`${id}-pct`}><span>Commission on payments from credited clients (%)</span>
        <input id={`${id}-pct`} type="number" min={0} max={100} step="0.1" required value={f.percent} onChange={(e) => setF({ ...f, percent: e.target.value })} />
      </label>
      <label className="tm-field" htmlFor={`${id}-from`}><span>Effective from</span>
        <input id={`${id}-from`} type="date" required value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
      </label>
      <label className="tm-field" htmlFor={`${id}-note`}><span>Note (optional)</span>
        <input id={`${id}-note`} maxLength={1000} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
      </label>
      <p className="tm-sub">Saving adds a new version; earlier versions stay on record. You may be asked to confirm your sign-in.</p>
      <div className="tm-row">
        <button type="submit" className="tm-btn" disabled={a.busy}>Save plan</button>
        <button type="button" className="tm-btn secondary" onClick={onCancel}>Cancel</button>
      </div>
      {a.node}
    </form>
  );
}
