import { useState } from 'react';
import { View, put, useAction, useResource, when } from '../lib';
import { Toggle } from './ui';

// Lead autopilot card on Find leads. Each saved search can refill itself
// once a day: it finds and scores leads (the same bounded run as "Find
// leads"), and the leads wait in Approvals. When its data runs out it pulls
// fresh OpenStreetMap data itself (bounded). It never contacts anyone.

interface Last { at: string; action: string; waiting: number; detail?: string }
interface Search { id: string; name: string; state: string; enabled: boolean; batch: number; floor: number; approveMin: number | null; waiting: number; last: Last | null }

const ACTION: Record<string, string> = {
  started: 'Started a search',
  already_ran: 'Already ran today',
  enough: 'Enough leads waiting',
  running: 'A search is still running',
  no_extract: 'No extract for this state',
  extract_used_up: 'Extract used up',
  owner_inactive: 'Stopped',
  pulling: 'Pulling fresh leads',
  pull_waiting: 'Fresh data used up',
  pull_failed: 'Fresh pull failed',
  off: 'Off',
};
const NEEDS_YOU = new Set(['no_extract', 'extract_used_up', 'owner_inactive', 'pull_waiting', 'pull_failed']);

function Row({ s, canChange, reload }: { s: Search; canChange: boolean; reload: () => void }) {
  const [batch, setBatch] = useState(String(s.batch));
  const [floor, setFloor] = useState(String(s.floor));
  // Blank = every lead waits for a person.
  const [approve, setApprove] = useState(s.approveMin == null ? '' : String(s.approveMin));
  const approveMin = approve.trim() === '' ? null : Number(approve);
  const a = useAction();
  const save = (enabled: boolean) => void a.run(async () => {
    await put(`/api/lie/searches/${s.id}/autopilot`, { enabled, batch: Number(batch), floor: Number(floor), approveMin });
    reload();
  }, enabled ? 'Autopilot is on. Today\'s check is running; new leads will wait in Approvals.' : 'Autopilot is off for this search.');
  const changed = Number(batch) !== s.batch || Number(floor) !== s.floor || approveMin !== s.approveMin;
  const valid = Number.isInteger(Number(batch)) && Number(batch) >= 1 && Number(batch) <= 300 && Number.isInteger(Number(floor)) && Number(floor) >= 1 && Number(floor) <= 500
    && (approveMin === null || (Number.isInteger(approveMin) && approveMin >= 1 && approveMin <= 100));
  return (
    <li className="or-auto-row">
      <div className="or-auto-head">
        <strong>{s.name}</strong>
        <Toggle on={s.enabled} onChange={save} label={s.enabled ? 'On' : 'Off'} disabled={!canChange || a.busy || !valid} />
      </div>
      <p className="or-muted small">{s.waiting} waiting for you{s.last ? <> · last check {when(s.last.at)}: <span className={NEEDS_YOU.has(s.last.action) ? 'or-auto-warn' : undefined}>{ACTION[s.last.action] ?? s.last.action}</span></> : null}</p>
      {s.last?.detail && NEEDS_YOU.has(s.last.action) ? <p className="note err small">{s.last.detail}</p> : null}
      {canChange ? (
        <div className="or-auto-fields">
          <label className="or-field"><span>Leads to find a day</span><input type="number" inputMode="numeric" min={1} max={300} value={batch} onChange={(e) => setBatch(e.target.value)} /></label>
          <label className="or-field"><span>Refill when fewer than</span><input type="number" inputMode="numeric" min={1} max={500} value={floor} onChange={(e) => setFloor(e.target.value)} /></label>
          <label className="or-field"><span>Approve by itself at lead score</span><input type="number" inputMode="numeric" min={1} max={100} placeholder="Off" value={approve} onChange={(e) => setApprove(e.target.value)} /></label>
          {s.enabled && changed ? <button type="button" className="secondary sm" disabled={a.busy || !valid} onClick={() => save(true)}>Save</button> : null}
        </div>
      ) : null}
      {canChange ? <p className="or-muted small">{s.approveMin == null
        ? 'Every lead waits for your approval. Enter a lead score (1 to 100) to send the best ones straight to the call queue.'
        : `New leads scoring ${s.approveMin} or more, with a phone number and not on the do-not-contact list, go straight to the call queue. The rest wait for you.`}</p> : null}
      {a.node}
    </li>
  );
}

export function Autopilot() {
  const [r, reload] = useResource<{ canChange: boolean; searches: Search[] }>('/api/lie/autopilot');
  return (
    <details className="or-card or-more or-auto" open>
      <summary><strong>Autopilot</strong> <span className="or-muted small">refill a saved search once a day</span></summary>
      <p className="or-muted small">When fewer leads are waiting than the number you set, autopilot searches for more and scores them. It only finds leads and never contacts anyone. Leads wait for your approval unless you set a score for it to approve by itself.</p>
      <View r={r} retry={reload} loading="Loading autopilot">
        {(d) => d.searches.length ? (
          <ul className="or-auto-list">{d.searches.map((s) => <Row key={s.id} s={s} canChange={d.canChange} reload={reload} />)}</ul>
        ) : <p className="or-muted small">No saved searches yet. Run a search above, then switch autopilot on for it here.</p>}
      </View>
    </details>
  );
}
