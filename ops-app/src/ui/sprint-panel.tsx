import { useCallback, useEffect, useRef, useState } from 'react';
import { post, useAction, useAsk, useResource } from '../lib';
import './sprint-panel.css';

// The owner's 90-day sprint panel on Home (docs/sprint-90). One next action
// with its reason, the day, cash collected since Start, the two calling
// lanes and close-out. Every number comes from /api/sprint/today, which
// reads the CRM's own records; this panel never sends or calls anything.
// Hidden unless OPS_FLAG_SPRINT is on and the person is the owner.

/* eslint-disable @typescript-eslint/no-explicit-any */
type Lane = { lane: 'quick_wins' | 'growth'; cap: number; ready: number; contactedToday: number; gap: number; remaining: number };
type Item = { kind: string; sourceType: string; sourceId: string; title: string; reason: string; dueAt: string | null; href: string; lane?: string; deferrable: boolean };
type Mode = 'sales' | 'delivery' | 'commitments';

const usd = (minor: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: minor % 100 ? 2 : 0 }).format(minor / 100);
const MODE_LABEL: Record<Mode, string> = { sales: 'Sales day', delivery: 'Delivery only', commitments: 'Commitments only' };
const LANE_LABEL = { quick_wins: 'Quick Wins · Booking Boost $300', growth: 'Growth · Acquisition System $2,500 + $750/mo' } as const;
const key = () => `sprint-${crypto.randomUUID()}`;
const dateLabel = (d: string, tz: string) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(`${d}T12:00:00Z`)) + (tz === 'America/Denver' ? ' · Denver' : '');
const timeLabel = (iso: string, tz: string) => new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
const addDay = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function Meter({ value, max, label }: { value: number; max: number; label: string }) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return (
    <div className="sp-meter" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={Math.min(value, max)}>
      <span style={{ transform: `scaleX(${pct / 100})` }} />
    </div>
  );
}

export function SprintPanel() {
  const [r, reload] = useResource<any>('/api/sprint/today');
  const act = useAction();
  const { ask, node: askNode } = useAsk();
  const [offline, setOffline] = useState(typeof navigator !== 'undefined' && !navigator.onLine);
  const lastDate = useRef<string | null>(null);

  // Recompute on return to the tab, reconnect and local midnight.
  useEffect(() => {
    const again = () => { if (document.visibilityState === 'visible') reload(); };
    const on = () => { setOffline(false); reload(); };
    const offl = () => setOffline(true);
    document.addEventListener('visibilitychange', again);
    window.addEventListener('focus', again);
    window.addEventListener('online', on);
    window.addEventListener('offline', offl);
    window.addEventListener('mbm:refresh', reload);
    const tick = window.setInterval(() => {
      const tz = r.state === 'ready' ? r.data.timezone : 'America/Denver';
      const d = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
      if (lastDate.current && d !== lastDate.current) reload();
    }, 60_000);
    return () => {
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('focus', again);
      window.removeEventListener('online', on);
      window.removeEventListener('offline', offl);
      window.removeEventListener('mbm:refresh', reload);
      window.clearInterval(tick);
    };
  }, [reload, r]);
  useEffect(() => { if (r.state === 'ready' && r.data.enabled) lastDate.current = r.data.localDate; }, [r]);

  const change = useCallback(async (path: string, body: Record<string, unknown>, ok: string) => {
    if (r.state !== 'ready' || !r.data.sprint) return;
    // A refused stale revision means another device changed the sprint:
    // the message says so, and the refresh shows the current state.
    await act.run(() => post(path, { idempotencyKey: key(), expectedRevision: r.data.sprint.revision, ...body }), ok);
    reload();
  }, [r, act, reload]);

  if (r.state === 'loading') {
    return <section className="mbm-glass sp-panel sp-loading" aria-label="90-day sprint" aria-busy="true"><p className="sp-muted">Loading today’s plan…</p></section>;
  }
  if (r.state === 'error') {
    // Not the owner, or the sprint is off: show nothing and keep Home as it was.
    if (r.failure.kind === 'denied' || r.failure.kind === 'not_found') return null;
    return (
      <section className="mbm-glass sp-panel" aria-label="90-day sprint" role="alert">
        <p><strong>{offline ? 'You’re offline.' : 'Today’s plan couldn’t load.'}</strong></p>
        <p className="sp-muted">{offline ? 'Nothing is sent or replayed while offline. It refreshes when you reconnect.' : r.failure.message}</p>
        <button type="button" className="mbm-btn" onClick={reload}>Try again</button>
      </section>
    );
  }
  const d = r.data;
  if (!d.enabled) return null;

  if (!d.sprint) {
    const start = async () => {
      const ok = await ask({ title: 'Start the 90-day sprint?', confirmLabel: 'Start day 1', body: <p>Day 1 is today, {dateLabel(d.localDate, d.timezone)}. The plan counts Denver calendar days. Nothing is sent or called when you start.</p> });
      if (!ok) return;
      await act.run(() => post('/api/sprint/start', { idempotencyKey: key() }), 'Day 1 started.');
      reload();
    };
    return (
      <section className="mbm-glass sp-panel" aria-labelledby="sp-h">
        <p className="sp-eyebrow">Owner · 90-day sprint</p>
        <h2 id="sp-h">Your guided sales day</h2>
        <p className="sp-muted">One next action at a time, from your real callbacks, client work and call lists. Goals: first {usd(d.policy.firstCashMinor)} collected, then {d.policy.targets.filter((t: any) => t.day > 7).map((t: any) => `${usd(t.minor)} by day ${t.day}`).join(', ')}. Weekdays aim for {d.policy.caps.quick_wins} Quick Wins and {d.policy.caps.growth} Growth first contacts; weekends cover commitments only.</p>
        <div className="sp-row"><button type="button" className="mbm-btn primary" onClick={start} disabled={act.busy}>Start day 1</button></div>
        {act.node}
        {askNode}
      </section>
    );
  }

  const s = d.sprint;
  const lanes: Lane[] = d.lanes;
  const next: Item | null = d.next;
  const queue: Item[] = d.queue;
  const mode: Mode = d.day.mode;
  const money = d.money;

  const defer = async (it: Item) => {
    const v = await ask({
      title: `Defer “${it.title}”?`, confirmLabel: 'Defer',
      fields: [{ name: 'until', label: 'Bring it back on', type: 'date', required: true, initial: addDay(d.localDate, 1) }, { name: 'reason', label: 'Why', type: 'textarea', required: true }],
    });
    if (v) await change('/api/sprint/defer', { sourceType: it.sourceType, sourceId: it.sourceId, until: String(v.until), reason: String(v.reason) }, 'Deferred.');
  };
  const setMode = async (m: Mode) => {
    if (m === mode) return;
    let reason: string | undefined;
    if (m !== d.day.suggestedMode) {
      const v = await ask({ title: `Switch to ${MODE_LABEL[m].toLowerCase()}?`, confirmLabel: 'Switch', body: <p>The suggestion for today is {MODE_LABEL[d.day.suggestedMode as Mode].toLowerCase()}. Promises and due client work stay in view either way.</p>, fields: [{ name: 'reason', label: 'Why', type: 'textarea', required: true }] });
      if (!v) return;
      reason = String(v.reason);
    }
    await change('/api/sprint/day', { mode: m, reason }, `Switched to ${MODE_LABEL[m].toLowerCase()}.`);
  };
  const close = async () => {
    const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: d.timezone, hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
    const early = hour < 17;
    const v = await ask({
      title: 'Close out today?', confirmLabel: 'Close the day',
      body: <p>{early ? 'It’s before 5 PM, so note what’s blocking you and your next action.' : 'Every open deal should have a dated next step in Pipeline.'} Promised work stays due.</p>,
      fields: [{ name: 'blocker', label: 'Blocker', type: 'textarea', required: early, initial: d.day.blocker ?? '' }, { name: 'nextAction', label: 'Next action', type: 'textarea', required: early, initial: d.day.nextAction ?? '' }],
    });
    if (v) await change('/api/sprint/close', { blocker: String(v.blocker) || null, nextAction: String(v.nextAction) || null }, 'Day closed.');
  };
  const finish = async () => {
    const v = await ask({ title: 'Finish this sprint?', confirmLabel: 'Finish', danger: true, body: <p>The report freezes as of today. Deals, callbacks and client work stay open in the CRM. A new sprint starts only when you press Start.</p>, fields: [{ name: 'reason', label: 'Why', type: 'textarea', required: true }] });
    if (v) await change('/api/sprint/finish', { reason: String(v.reason) }, 'Sprint finished.');
  };
  const startNew = async () => {
    const ok = await ask({ title: 'Start a new 90-day sprint?', confirmLabel: 'Start day 1', body: <p>The finished sprint’s report stays as it was. Day 1 of the new one is today.</p> });
    if (!ok) return;
    await act.run(() => post('/api/sprint/start', { idempotencyKey: key() }), 'Day 1 started.');
    reload();
  };

  const toFirst = Math.max(0, money.firstCashMinor - money.netMinor);
  return (
    <section className="mbm-glass sp-panel" aria-labelledby="sp-h">
      <div className="sp-head">
        <div>
          <p className="sp-eyebrow">90-day sprint · {dateLabel(d.localDate, d.timezone)}</p>
          <h2 id="sp-h">{s.frozen ? `Sprint report · as of day ${Math.min(s.day, s.days)}` : `Day ${s.day} of ${s.days}`}</h2>
        </div>
        {s.frozen ? null : <span className={`mbm-pill sp-mode ${mode}`}>{MODE_LABEL[mode]}</span>}
      </div>
      <Meter value={Math.min(s.day, s.days)} max={s.days} label={`Day ${Math.min(s.day, s.days)} of ${s.days}`} />

      <div className="sp-money">
        <p><b>{usd(money.netMinor)}</b> collected since Start{money.refundsMinor ? <> · {usd(money.refundsMinor)} refunded</> : null}{money.livemode ? null : <span className="sp-muted"> · test mode</span>}</p>
        <p className="sp-muted">{toFirst > 0 ? `${usd(toFirst)} to your first ${usd(money.firstCashMinor)}.` : `First ${usd(money.firstCashMinor)} reached.`} Goal by day {money.target.day}: {usd(money.target.minor)} total. Your {usd(money.personalMonthlyMinor)} monthly personal goal is tracked separately from business receipts.</p>
      </div>

      {s.frozen ? (
        <div className="sp-frozen">
          <p>The sprint is closed for reporting. Callbacks, deals and client work are still open in their own pages.</p>
          <div className="sp-row"><a className="mbm-btn" href="/app/overview/sprint">Final report</a><button type="button" className="mbm-btn primary" onClick={startNew} disabled={act.busy}>Start a new sprint</button></div>
        </div>
      ) : (
        <>
          {d.day.closedAt ? (
            <div className="sp-closed" role="status">
              <p><b>Closed at {timeLabel(d.day.closedAt, d.timezone)}.</b>{d.day.nextAction ? ` Next: ${d.day.nextAction}` : ''}</p>
              <button type="button" className="mbm-btn" onClick={() => change('/api/sprint/reopen', {}, 'Day reopened.')} disabled={act.busy}>Reopen</button>
            </div>
          ) : null}

          {next ? (
            <article className="sp-next" aria-labelledby="sp-next-h">
              <p className="sp-eyebrow">Next</p>
              <h3 id="sp-next-h">{next.title}</h3>
              <p>{next.reason}</p>
              {next.dueAt ? <p className="sp-muted">Due {timeLabel(next.dueAt, d.timezone)}</p> : null}
              <div className="sp-row">
                <a className="mbm-btn primary sp-go" href={next.href}>Open</a>
                {next.deferrable ? <button type="button" className="mbm-btn" onClick={() => defer(next)} disabled={act.busy}>Defer</button> : null}
              </div>
            </article>
          ) : (
            <div className="sp-next sp-empty" role="status">
              <h3>Nothing left in today’s queue.</h3>
              <p className="sp-muted">{mode === 'sales' ? 'No promises, due work or ready leads right now. Find leads or close out the day.' : 'Promises and due work are handled.'}</p>
            </div>
          )}

          {mode === 'sales' ? (
            <ul className="sp-lanes" aria-label="Calling lanes">
              {lanes.map((l) => (
                <li key={l.lane}>
                  <div className="sp-lane-top"><b>{LANE_LABEL[l.lane]}</b><span>{l.contactedToday} / {l.cap}</span></div>
                  <Meter value={l.contactedToday} max={l.cap} label={`${l.lane === 'quick_wins' ? 'Quick Wins' : 'Growth'} first contacts today`} />
                  <p className="sp-muted">{l.ready} ready{l.gap > 0 ? ` · ${l.gap} short` : ''}</p>
                </li>
              ))}
            </ul>
          ) : null}

          <ul className="sp-counts" aria-label="Today’s counts">
            <li><b>{d.counts.promises}</b><span>Promised</span></li>
            <li><b>{d.counts.deliveryOverdue + d.counts.deliveryDue}</b><span>Client work due</span></li>
            <li><b>{d.counts.routine}</b><span>Follow-ups</span></li>
            <li><b>{d.counts.pendingApproval}</b><span>To approve</span></li>
          </ul>

          {queue.length > 1 ? (
            <details className="sp-queue">
              <summary>Up next ({queue.length - 1})</summary>
              <ol>
                {queue.slice(1).map((it) => (
                  <li key={`${it.sourceType}:${it.sourceId}`}><a href={it.href}><b>{it.title}</b><span className="sp-muted">{it.reason}</span></a></li>
                ))}
              </ol>
            </details>
          ) : null}

          {d.blockers.length ? (
            <ul className="sp-blockers" aria-label="Blockers">{d.blockers.map((b: string) => <li key={b}>{b}</li>)}</ul>
          ) : null}

          <details className="sp-plan">
            <summary>Today’s plan</summary>
            {d.weekend ? <p className="sp-muted">Weekend: commitments and due client work only.</p> : null}
            <ol>{d.policy.blocks.map((b: any) => <li key={b.at}><span>{b.at}</span>{b.label}</li>)}</ol>
            <p className="sp-muted">Display only. Times never send or call anything. Market: {d.policy.market}.</p>
            <div className="sp-row" role="group" aria-label="Day mode">
              {(['sales', 'delivery', 'commitments'] as Mode[]).map((m) => (
                <button key={m} type="button" className="mbm-btn" aria-pressed={mode === m} onClick={() => setMode(m)} disabled={act.busy}>{MODE_LABEL[m]}</button>
              ))}
            </div>
          </details>

          <div className="sp-row sp-foot">
            {d.day.closedAt ? null : <button type="button" className="mbm-btn" onClick={close} disabled={act.busy}>Close out the day</button>}
            {s.day >= s.days ? <button type="button" className="mbm-btn" onClick={finish} disabled={act.busy}>Finish sprint</button> : null}
            <a className="mbm-btn" href="/app/overview/sprint">Results</a>
          </div>
        </>
      )}
      {offline ? <p className="sp-muted" role="status">Offline. Showing the last plan; nothing is replayed.</p> : null}
      {act.node}
      {askNode}
    </section>
  );
}

