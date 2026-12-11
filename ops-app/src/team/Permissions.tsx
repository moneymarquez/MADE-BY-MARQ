import { useState } from 'react';
import { Field, View, put, useAction, useAsk, useResource } from '../lib';
import { Switch } from './ui';

// §13 Dialing permissions, edited by the owner with switches (never
// checkboxes). The server enforces every switch on every lead-outreach
// request (server/ops/dialing.ts); this screen only edits the policy. Turning
// on a sensitive switch, or any save, asks for confirmation and a fresh
// authenticator code (step-up) on the server.

type Caps = Record<string, boolean>;
interface Policy {
  source: 'owner' | 'manager' | 'policy' | 'default' | 'inactive'; inactiveReason: string | null;
  scopes: Record<'assigned_leads' | 'neighborhoods' | 'shared_pool', boolean>; dailyCallGoal: number; capabilities: Caps;
  discountLimitPercent: number | null; territories: string[]; industries: string[]; campaignIds: string[]; clientIds: string[]; version: number;
}
interface Data { policy: Policy; canEdit: boolean; catalog: { capabilities: Array<{ key: string; label: string; help: string; sensitive: boolean }>; scopes: Array<{ key: keyof Policy['scopes']; label: string; sensitive: boolean }> } }

const SOURCE: Record<Policy['source'], string> = {
  owner: 'The owner is never limited by dialing permissions.',
  manager: 'Managers have every calling capability; sending proposals and discounts follow the switches below.',
  policy: 'Set by the owner.',
  default: 'Basic calling preset (nothing saved yet).',
  inactive: 'Nothing is allowed right now.',
};

export function DialingPermissions({ membershipId, name }: { membershipId: string; name: string }) {
  const [r, reload] = useResource<Data>(`/api/team/dialing/${membershipId}`);
  // The result message lives here so it survives the editor remounting on the new version.
  const a = useAction();
  return <>
    <View r={r} retry={reload}>{(d) => <Editor key={d.policy.version} d={d} name={name} membershipId={membershipId} onSaved={reload} a={a} />}</View>
    {a.node}
  </>;
}

const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

function Editor({ d, name, membershipId, onSaved, a }: { d: Data; name: string; membershipId: string; onSaved: () => void; a: ReturnType<typeof useAction> }) {
  const [p, setP] = useState<Policy>(d.policy);
  const [terr, setTerr] = useState(d.policy.territories.join(', '));
  const [ind, setInd] = useState(d.policy.industries.join(', '));
  const q = useAsk();
  const edit = d.canEdit;
  const on = d.catalog.capabilities.filter((c) => p.capabilities[c.key]).length;
  const dirty = JSON.stringify({ ...p, territories: list(terr), industries: list(ind) }) !== JSON.stringify(d.policy);

  const save = async () => {
    const turnedOn = [
      ...d.catalog.capabilities.filter((c) => c.sensitive && p.capabilities[c.key] && !d.policy.capabilities[c.key]).map((c) => c.label),
      ...d.catalog.scopes.filter((s) => s.sensitive && p.scopes[s.key] && !d.policy.scopes[s.key]).map((s) => s.label),
    ];
    const ok = await q.ask({
      title: `Save dialing permissions for ${name}`,
      body: turnedOn.length
        ? <><p>You are switching on:</p><ul>{turnedOn.map((t) => <li key={t}>{t}</li>)}</ul><p>These take effect on their next request. The change is recorded in the audit log.</p></>
        : <p>The change takes effect on their next request and is recorded in the audit log.</p>,
      confirmLabel: 'Save permissions',
    });
    if (!ok) return;
    await a.run(async () => {
      await put(`/api/team/dialing/${membershipId}`, {
        expectedVersion: d.policy.source === 'policy' ? d.policy.version : 0,
        scopes: p.scopes, dailyCallGoal: p.dailyCallGoal, capabilities: p.capabilities,
        discountLimitPercent: p.capabilities.offer_discounts ? p.discountLimitPercent : null,
        territories: list(terr), industries: list(ind), campaignIds: p.campaignIds, clientIds: p.clientIds,
      });
      onSaved();
    }, 'Saved. The new permissions apply on their next request.');
  };

  return (
    <div className="tm-section" aria-label={`Dialing permissions for ${name}`} role="group">
      <p className="tm-sub" style={{ marginTop: 0 }}>{p.source === 'inactive' && p.inactiveReason ? p.inactiveReason : SOURCE[p.source]}</p>
      <h4 className="tm-small" style={{ margin: '16px 0 4px' }}>Lead access</h4>
      {d.catalog.scopes.map((s) => (
        <Switch key={s.key} label={s.label} checked={p.scopes[s.key]} disabled={!edit} onChange={(v) => setP({ ...p, scopes: { ...p.scopes, [s.key]: v } })} />
      ))}
      <div className="tm-field" style={{ marginTop: 12 }}>
        <span id={`goal-${membershipId}`}>Daily call goal</span>
        <div className="tm-goal">
          <input type="range" min={0} max={150} step={1} value={Math.min(p.dailyCallGoal, 150)} disabled={!edit} aria-labelledby={`goal-${membershipId}`}
            onChange={(e) => setP({ ...p, dailyCallGoal: Number(e.target.value) })} />
          <input type="number" min={0} max={500} value={p.dailyCallGoal} disabled={!edit} aria-label="Daily call goal (number)"
            onChange={(e) => setP({ ...p, dailyCallGoal: Math.max(0, Math.min(500, Math.round(Number(e.target.value) || 0))) })} />
        </div>
      </div>
      <h4 className="tm-small" style={{ margin: '16px 0 4px' }}>Enabled capabilities</h4>
      {d.catalog.capabilities.map((c) => (
        <Switch key={c.key} label={c.label} help={c.help} checked={Boolean(p.capabilities[c.key])} disabled={!edit}
          onChange={(v) => setP({ ...p, capabilities: { ...p.capabilities, [c.key]: v }, discountLimitPercent: c.key === 'offer_discounts' && v && !p.discountLimitPercent ? 5 : p.discountLimitPercent })} />
      ))}
      {p.capabilities.offer_discounts ? (
        <Field label="Discount limit (percent)" hint="The largest discount they may offer. The server refuses anything above it.">
          <input type="number" min={1} max={50} value={p.discountLimitPercent ?? ''} disabled={!edit} onChange={(e) => setP({ ...p, discountLimitPercent: e.target.value ? Math.round(Number(e.target.value)) : null })} />
        </Field>
      ) : null}
      <div className="tm-cols" style={{ marginTop: 12, gap: 12 }}>
        <Field label="Territories" hint="Comma separated, for example UT/Salt Lake County. Empty: no territory limit.">
          <input value={terr} disabled={!edit} onChange={(e) => setTerr(e.target.value)} />
        </Field>
        <Field label="Industries" hint="Comma separated. Empty: no industry limit.">
          <input value={ind} disabled={!edit} onChange={(e) => setInd(e.target.value)} />
        </Field>
      </div>
      <p className="tm-sub">{on} of {d.catalog.capabilities.length} capabilities on · no billing or admin access from these switches.</p>
      {edit ? (
        <div className="tm-row" style={{ marginTop: 12 }}>
          <button type="button" className="tm-btn" disabled={a.busy || !dirty} onClick={() => void save()}>Save permissions</button>
          {dirty ? <button type="button" className="tm-btn secondary" onClick={() => { setP(d.policy); setTerr(d.policy.territories.join(', ')); setInd(d.policy.industries.join(', ')); }}>Undo changes</button> : null}
        </div>
      ) : <p className="tm-sub">Only the owner changes these.</p>}
      {q.node}
    </div>
  );
}
