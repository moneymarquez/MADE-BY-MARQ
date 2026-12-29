import { useState, type FormEvent } from 'react';
import { Field, View, money, post, put, useAction, useAsk, useResource, when } from '../lib';
import { Crumbs } from '../outreach/ui';
import { CHANNEL_TITLE } from './ceo';
import './growth.css';

// Autonomy (advanced controls, growth brief §2–§3): the global pause, each
// capability's desired and effective mode with the exact reason, the trust
// record, limits, sender details, spend ceilings, the optional second
// reviewer and the change history. Lowering or pausing is easy; raising
// anything is the owner's, with a fresh step-up (the server enforces it).

/* eslint-disable @typescript-eslint/no-explicit-any */
const MODE_TEXT: Record<string, string> = { off: 'Off', prepare: 'Prepare', auto: 'Auto' };

export function AutonomyPage({ owner }: { owner: boolean }) {
  const [r, reload] = useResource<any>('/api/growth/autonomy');
  return (
    <div className="ge">
      <Crumbs items={[['Outreach', '/app/outreach'], ['Autonomy', null]]} />
      <p className="muted">Off: nothing runs. Prepare: agents prepare and review; you approve anything that leaves. Auto: allowed internal work runs within its limits. First contact, publishing, ads, hiring, prices and money always need you.</p>
      <View r={r} retry={reload} loading="Loading Autonomy">
        {(d) => (
          <div className="ge-stack">
            <Global d={d} owner={owner} reload={reload} />
            <Sender d={d} owner={owner} reload={reload} />
            <Spend d={d} owner={owner} reload={reload} />
            {Object.keys(CHANNEL_TITLE).map((ch) => <ChannelBlock key={ch} ch={ch} d={d} owner={owner} reload={reload} />)}
            <History h={d.history} />
          </div>
        )}
      </View>
    </div>
  );
}

function Global({ d, owner, reload }: { d: any; owner: boolean; reload: () => void }) {
  const a = useAction();
  const { ask, node } = useAsk();
  const s = d.settings;
  const pause = async () => {
    const v = await ask({ title: 'Pause all growth work', body: <p>No new work starts and nothing approved is sent. Ads already running on a provider must be paused there.</p>, fields: [{ name: 'reason', label: 'Reason', required: true }], confirmLabel: 'Pause everything', danger: true });
    if (v) await a.run(() => post('/api/growth/pause', { paused: true, reason: String(v.reason), expectedVersion: s.version }), (x: any) => `Paused.${x.held ? ` ${x.held} approved item${x.held === 1 ? ' was' : 's were'} held back.` : ''}`);
    reload();
  };
  const resume = async () => { await a.run(() => post('/api/growth/pause', { paused: false, expectedVersion: s.version }), 'Resumed. Held items still need a fresh approval.'); reload(); };
  const autorun = async (on: boolean) => { await a.run(() => put('/api/growth/settings', { autorun: on, expectedVersion: s.version }), on ? 'Scheduled runs are on: agents prepare work on their own schedule.' : 'Scheduled runs are off.'); reload(); };
  return (
    <section className="ge-card" aria-labelledby="ge-g-h">
      <h2 id="ge-g-h">All growth work</h2>
      <dl className="ge-facts">
        <div><dt>State</dt><dd>{s.paused ? <span className="ge-bad">Paused{s.paused_reason ? `: ${s.paused_reason}` : ''}</span> : 'Running'}</dd></div>
        <div><dt>Scheduled runs</dt><dd>{s.autorun ? 'On (hourly inquiries, daily prospecting and recruitment, weekly content and referrals)' : 'Off: agents run only when you or a manager starts them'}</dd></div>
        <div><dt>Sending</dt><dd>{d.sending.outreach && d.sending.email ? 'Email sending is on' : `Off (${[!d.sending.outreach && 'OPS_FLAG_OUTREACH', !d.sending.email && 'OPS_FLAG_EMAIL'].filter(Boolean).join(', ')})`} · providers: {d.sending.providerMode}</dd></div>
      </dl>
      <div className="row wrap">
        {s.paused ? <button type="button" disabled={a.busy || !owner} onClick={() => void resume()}>Resume</button> : <button type="button" className="danger" disabled={a.busy} onClick={() => void pause()}>Pause everything</button>}
        {owner ? <button type="button" className="secondary" disabled={a.busy} onClick={() => void autorun(!s.autorun)}>{s.autorun ? 'Turn scheduled runs off' : 'Turn scheduled runs on'}</button> : null}
      </div>
      {!owner && s.paused ? <p className="muted small">Only the owner can resume.</p> : null}
      {a.node}{node}
    </section>
  );
}

function Sender({ d, owner, reload }: { d: any; owner: boolean; reload: () => void }) {
  const s = d.settings;
  const [v, setV] = useState({ name: s.sender?.name ?? '', business: s.sender?.business ?? '', address: s.sender?.address ?? '', reply_to: s.sender?.reply_to ?? '' });
  const [boxes, setBoxes] = useState<string>((s.sender?.mailboxes ?? []).join('\n'));
  const [perBox, setPerBox] = useState<string>(String(s.sender?.per_mailbox_daily ?? 20));
  const a = useAction();
  const list = boxes.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
  const firstCap = (d.capabilities ?? []).find((c: any) => c.key === 'prospecting.first_contact');
  const perDay = Number(firstCap?.limits?.per_day ?? 20);
  const room = list.length ? list.length * (Number(perBox) || 0) : perDay;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    await a.run(() => put('/api/growth/settings', { sender: { ...v, mailboxes: list, per_mailbox_daily: Math.max(1, Math.min(50, Math.round(Number(perBox) || 20))) }, expectedVersion: s.version }), 'Saved. Drafts waiting on these details are prepared again on the next run.');
    reload();
  };
  const missing = !s.sender?.business || !s.sender?.address;
  return (
    <section className="ge-card" aria-labelledby="ge-s-h">
      <h2 id="ge-s-h">Sender details</h2>
      <p className="muted">Every email carries your business name, a postal address and a way to opt out. {missing ? <strong>Not set yet: email drafts are held until it is.</strong> : null}</p>
      <form className="stack" onSubmit={submit}>
        <Field label="Your name"><input value={v.name} disabled={!owner} maxLength={100} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
        <Field label="Business name"><input value={v.business} disabled={!owner} maxLength={120} required onChange={(e) => setV({ ...v, business: e.target.value })} /></Field>
        <Field label="Postal address" hint="A valid physical postal address."><textarea value={v.address} disabled={!owner} maxLength={300} rows={2} required onChange={(e) => setV({ ...v, address: e.target.value })} /></Field>
        <Field label="Reply-to email (optional)"><input type="email" value={v.reply_to} disabled={!owner} maxLength={200} onChange={(e) => setV({ ...v, reply_to: e.target.value })} /></Field>
        <Field label="Sending mailboxes (optional)" hint="One per line, up to 10, on a domain verified with the email provider (for example a separate outreach domain). First emails rotate across them, least used first.">
          <textarea value={boxes} disabled={!owner} rows={4} maxLength={2100} onChange={(e) => setBoxes(e.target.value)} />
        </Field>
        <Field label="First emails a day per mailbox" hint="20 is a common safe level for a warmed-up mailbox."><input type="number" min={1} max={50} value={perBox} disabled={!owner} onChange={(e) => setPerBox(e.target.value)} /></Field>
        <p className="muted small" role="status">
          {list.length ? `${list.length} ${list.length === 1 ? 'mailbox' : 'mailboxes'} × ${Number(perBox) || 0} a day = room for ${room} a day. ` : 'No mailboxes listed: first emails go from the default sender. '}
          The daily limit for first emails is {perDay}{list.length && perDay > room ? `, so ${room} go out a day` : ''}. Over the limit, approved emails wait for the next free slot.
        </p>
        {owner ? <div className="row"><button type="submit" disabled={a.busy}>Save sender details</button></div> : <p className="muted small">Only the owner changes these.</p>}
      </form>
      {a.node}
    </section>
  );
}

function Spend({ d, owner, reload }: { d: any; owner: boolean; reload: () => void }) {
  const s = d.settings;
  const [daily, setDaily] = useState(String(Number(s.daily_cap_minor) / 100));
  const [monthly, setMonthly] = useState(String(Number(s.monthly_cap_minor) / 100));
  const a = useAction();
  const save = async (e: FormEvent) => {
    e.preventDefault();
    await a.run(() => put('/api/growth/settings', { dailyCapMinor: Math.round(Number(daily) * 100), monthlyCapMinor: Math.round(Number(monthly) * 100), expectedVersion: s.version }), 'Saved.');
    reload();
  };
  const review = async (mode: string) => { await a.run(() => put('/api/growth/settings', { secondReview: mode, expectedVersion: s.version }), 'Saved.'); reload(); };
  return (
    <section className="ge-card" aria-labelledby="ge-sp-h">
      <h2 id="ge-sp-h">AI spending</h2>
      <p role="status">{d.ai?.connected ? `AI is on: ${d.ai.model}${d.ai.routine && d.ai.routine !== d.ai.model ? `, ${d.ai.routine} for routine work` : ''}.` : d.ai?.reason ?? 'AI is off.'}</p>
      <p>Today: {money(d.spend.todayMinor)}{d.spend.dailyCapMinor ? ` of ${money(d.spend.dailyCapMinor)}` : ''} · This month: {money(d.spend.monthMinor)}{d.spend.monthlyCapMinor ? ` of ${money(d.spend.monthlyCapMinor)}` : ''}</p>
      <p className="muted small">These ceilings cover every paid AI call: agent runs, lead research, outreach drafts and the second reviewer. Each call reserves its worst case before it runs, so calls running at the same time can't pass the ceiling together. With no ceiling, no paid calls are made and drafts use the rule-based templates.</p>
      <form className="row wrap" onSubmit={save}>
        <Field label="Daily ceiling (USD)"><input type="number" min={0} max={1000} step="0.01" value={daily} disabled={!owner} onChange={(e) => setDaily(e.target.value)} /></Field>
        <Field label="Monthly ceiling (USD)"><input type="number" min={0} max={10000} step="0.01" value={monthly} disabled={!owner} onChange={(e) => setMonthly(e.target.value)} /></Field>
        {owner ? <button type="submit" disabled={a.busy}>Save ceilings</button> : null}
        {owner ? <button type="button" className="secondary" disabled={a.busy} onClick={() => { setDaily('5'); setMonthly('75'); }}>Use $75 a month, $5 a day</button> : null}
      </form>
      <h3>Second reviewer (optional)</h3>
      <p className="muted small">{d.secondReviewer.connected ? 'Connected.' : `Not connected: ${d.secondReviewer.reason}`} Settings: {d.secondReviewer.variables.join(', ')}.</p>
      <div className="ge-seg" role="group" aria-label="Second review">
        {['off', 'shadow', 'on'].map((m) => (
          <button key={m} type="button" className={s.second_review === m ? '' : 'secondary'} aria-pressed={s.second_review === m} disabled={!owner || a.busy || (m !== 'off' && !d.secondReviewer.connected)} onClick={() => void review(m)}>
            {m === 'off' ? 'Off' : m === 'shadow' ? 'Shadow (record only)' : 'On (must agree)'}
          </button>
        ))}
      </div>
      {a.node}
    </section>
  );
}

function ChannelBlock({ ch, d, owner, reload }: { ch: string; d: any; owner: boolean; reload: () => void }) {
  const c = d.channels.find((x: any) => x.channel === ch);
  const caps = d.capabilities.filter((x: any) => x.channel === ch);
  const a = useAction();
  const { ask, node } = useAsk();
  const toggle = async () => {
    if (!c.paused) {
      const v = await ask({ title: `Pause ${CHANNEL_TITLE[ch]}`, fields: [{ name: 'reason', label: 'Reason', required: true }], confirmLabel: 'Pause', danger: true });
      if (!v) return;
      await a.run(() => put(`/api/growth/channels/${ch}`, { paused: true, reason: String(v.reason), expectedVersion: c.version }), 'Paused.');
    } else await a.run(() => put(`/api/growth/channels/${ch}`, { paused: false, expectedVersion: c.version }), 'Resumed.');
    reload();
  };
  return (
    <section className="ge-card" aria-labelledby={`ge-ch-${ch}`}>
      <div className="ge-card-head">
        <h2 id={`ge-ch-${ch}`}><a href={`/app/outreach/channel/${ch}`}>{CHANNEL_TITLE[ch]}</a></h2>
        <button type="button" className={c.paused ? '' : 'secondary'} disabled={a.busy || (c.paused && !owner)} onClick={() => void toggle()}>{c.paused ? 'Resume' : 'Pause'}</button>
      </div>
      {c.paused ? <p className="ge-bad">Paused{c.paused_reason ? `: ${c.paused_reason}` : ''}</p> : null}
      <ul className="ge-caps">{caps.map((cap: any) => <Capability key={cap.key} cap={cap} owner={owner} reload={reload} />)}</ul>
      {a.node}{node}
    </section>
  );
}

function Capability({ cap, owner, reload }: { cap: any; owner: boolean; reload: () => void }) {
  const a = useAction();
  const { ask, node } = useAsk();
  const set = async (mode: string) => {
    const lowering = (mode === 'off') || (mode === 'prepare' && cap.desired_mode === 'auto');
    const v = await ask({ title: `${cap.title}: ${MODE_TEXT[mode]}`, fields: [{ name: 'reason', label: lowering ? 'Reason' : 'Reason (optional)', required: lowering }], confirmLabel: `Set to ${MODE_TEXT[mode]}` });
    if (!v) return;
    await a.run(() => put(`/api/growth/capabilities/${cap.key}/policy`, { mode, reason: String(v.reason) || null, expectedVersion: cap.version }), 'Saved. Waiting approvals made under the old policy were withdrawn.');
    reload();
  };
  const clear = async () => { await a.run(() => put(`/api/growth/capabilities/${cap.key}/policy`, { clearCritical: true, reason: 'Cleared by the owner', expectedVersion: cap.version }), 'Cleared.'); reload(); };
  const modes = cap.owner_always ? ['off', 'prepare'] : ['off', 'prepare', 'auto'];
  const [perDay, setPerDay] = useState<string>(cap.limits?.per_day != null ? String(cap.limits.per_day) : '');
  const saveLimit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Math.round(Number(perDay));
    const lowering = n < Number(cap.limits?.per_day ?? 0);
    const v = await ask({ title: `${cap.title}: ${n} a day`, fields: [{ name: 'reason', label: lowering ? 'Reason' : 'Reason (optional)', required: lowering }], confirmLabel: 'Save limit' });
    if (!v) return;
    await a.run(() => put(`/api/growth/capabilities/${cap.key}/policy`, { limits: { per_day: n }, reason: String(v.reason) || null, expectedVersion: cap.version }), 'Saved. Waiting approvals made under the old policy were withdrawn.');
    reload();
  };
  return (
    <li className="ge-cap">
      <div className="ge-cap-t">
        <strong>{cap.title}</strong>
        <span className="muted small">{cap.what}</span>
        <span className="small">Effective: <strong>{MODE_TEXT[cap.effective]}</strong>{cap.effective !== cap.desired_mode ? ` (set to ${MODE_TEXT[cap.desired_mode]})` : ''}{cap.effective_reason ? ` · ${cap.effective_reason}` : ''}</span>
        <span className="muted small">{cap.owner_always ? 'Always needs your approval' : `${cap.audit_streak} unchanged approval${cap.audit_streak === 1 ? '' : 's'} in a row`}{!cap.connected && cap.connection_reason ? ` · ${cap.connection_reason}` : ''}{cap.demoted_reason ? ` · Lowered: ${cap.demoted_reason}` : ''}</span>
        {!cap.owner_always && cap.desired_mode !== 'auto' && cap.promotion_blockers.length ? <span className="muted small">Before Auto: {cap.promotion_blockers.join('; ')}</span> : null}
        {cap.critical_at ? <span className="ge-bad small">Stopped {when(cap.critical_at)}: {cap.critical_reason}</span> : null}
      </div>
      <div className="ge-seg" role="group" aria-label={`${cap.title} mode`}>
        {modes.map((m) => <button key={m} type="button" className={cap.desired_mode === m ? '' : 'secondary'} aria-pressed={cap.desired_mode === m} disabled={a.busy || cap.desired_mode === m} onClick={() => void set(m)}>{MODE_TEXT[m]}</button>)}
        {cap.critical_at && owner ? <button type="button" className="secondary" disabled={a.busy} onClick={() => void clear()}>Clear stop</button> : null}
      </div>
      {cap.limits?.per_day != null ? (
        <form className="ge-limit row" onSubmit={(e) => void saveLimit(e)}>
          <Field label="Most a day"><input type="number" min={0} max={500} value={perDay} disabled={!owner || a.busy} onChange={(e) => setPerDay(e.target.value)} /></Field>
          {owner ? <button type="submit" className="secondary" disabled={a.busy || perDay === '' || Number(perDay) === Number(cap.limits.per_day)}>Save limit</button> : null}
        </form>
      ) : null}
      {a.node}{node}
    </li>
  );
}

function History({ h }: { h: any[] }) {
  return (
    <section className="ge-card" aria-labelledby="ge-h-h">
      <h2 id="ge-h-h">Change history</h2>
      {h.length ? (
        <ul className="ge-hist">
          {h.map((x, i) => <li key={i}><span>{when(x.occurred_at)} · {x.actor ?? x.actor_kind}</span><span>{x.scope}{x.scope_key && x.scope_key !== x.scope ? ` · ${x.scope_key}` : ''}{x.reason ? ` · ${x.reason}` : ''}</span></li>)}
        </ul>
      ) : <p className="muted">No changes yet.</p>}
    </section>
  );
}
