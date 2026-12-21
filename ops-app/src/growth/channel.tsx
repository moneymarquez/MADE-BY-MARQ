import { View, label, post, useAction, useAsk, useResource, when } from '../lib';
import './growth.css';

// The growth work inside each Lead generation channel (brief §1.4): Work
// (runs and prepared drafts), Approvals (exact batches waiting), Activity
// (what was sent, blocked or cancelled) and Settings (this channel's
// capabilities and modes). The channel's Overview stays the existing
// performance dashboard.

/* eslint-disable @typescript-eslint/no-explicit-any */
export const PREPARE_CAPABILITY: Record<string, string> = {
  business_prospecting: 'prospecting.outreach_draft', website_inquiries: 'inquiries.triage', organic_marketing: 'organic.plan',
  referrals: 'referrals.prepare', paid_advertising: 'paid.analyze', recruitment: 'recruitment.plan',
};
export const CHANNEL_VIEWS = [['overview', 'Overview'], ['work', 'Work'], ['approvals', 'Approvals'], ['activity', 'Activity'], ['settings', 'Settings']] as const;
const MODE_TEXT: Record<string, string> = { off: 'Off', prepare: 'Prepare', auto: 'Auto' };
const key = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);

export function ChannelGrowth({ channel, view }: { channel: string; view: string }) {
  const [r, reload] = useResource<any>(`/api/growth/channels/${channel}`);
  return (
    <View r={r} retry={reload} loading="Loading growth work">
      {(d) => view === 'work' ? <Work d={d} channel={channel} reload={reload} />
        : view === 'approvals' ? <Approvals d={d} />
          : view === 'activity' ? <Activity d={d} />
            : <Settings d={d} />}
    </View>
  );
}

function Work({ d, channel, reload }: { d: any; channel: string; reload: () => void }) {
  const a = useAction();
  const { ask, node } = useAsk();
  const cap = PREPARE_CAPABILITY[channel];
  const prep = d.capabilities.find((c: any) => c.key === cap);
  const run = async () => {
    let input: Record<string, unknown> = {};
    if (channel === 'paid_advertising') {
      const v = await ask({ title: 'Draft a paused campaign', body: <p>It drafts a paused campaign with a stop rule for your approval. Nothing launches: no ad account is connected.</p>, confirmLabel: 'Draft it',
        fields: [{ name: 'trade', label: 'Trade', required: true }, { name: 'town', label: 'Town' }, { name: 'total', label: 'Total budget (USD)', type: 'number', min: 1, max: 10000, required: true }, { name: 'days', label: 'Days', type: 'number', min: 1, max: 90, required: true }] });
      if (!v) return;
      input = { trade: String(v.trade), town: String(v.town) || null, total_minor: Math.round(Number(v.total) * 100), days: Number(v.days) };
    }
    await a.run(() => post<any>('/api/growth/runs', { channel, capability: cap, input, idempotencyKey: key() }),
      (j) => j.state === 'paused' ? { ok: false, text: `Not started: ${j.blocker}` } : 'Started. Drafts are reviewed before anything reaches you.');
    reload();
  };
  const retry = async (id: string) => { await a.run(() => post<any>(`/api/growth/runs/${id}/retry`), 'Started again.'); reload(); };
  return (
    <div className="ge-stack">
      <section className="ge-card">
        <div className="ge-card-head">
          <h3>{prep?.title ?? 'Prepare'}</h3>
          <button type="button" disabled={a.busy || d.paused || d.channel?.paused} onClick={() => void run()}>Run now</button>
        </div>
        <p className="muted small">{prep?.what} · Effective mode: {MODE_TEXT[prep?.effective] ?? '—'}{prep?.effective_reason ? ` (${prep.effective_reason})` : ''}</p>
        <p className="small">Last 30 days: {d.counts.internal} prepared and approved by review · {d.counts.pending} waiting for you · {d.counts.confirmed} sent and confirmed · {d.counts.blocked} blocked · {d.counts.escalated} exceptions</p>
        {a.node}{node}
      </section>
      <section className="ge-card">
        <h3>Runs</h3>
        {d.jobs.length ? (
          <ul className="ge-hist">
            {d.jobs.map((j: any) => (
              <li key={j.id}>
                <span>{when(j.created_at)} · {label(j.trigger)} · <strong>{label(j.state)}</strong></span>
                <span>{j.result?.summary ?? j.blocker ?? ''}{j.state === 'failed' ? <> · <button type="button" className="link" onClick={() => void retry(j.id)}>Retry</button></> : null}</span>
              </li>
            ))}
          </ul>
        ) : <p className="muted">No runs yet.</p>}
      </section>
      <section className="ge-card">
        <h3>Prepared work</h3>
        {d.artifacts.length ? (
          <ul className="ge-hist">
            {d.artifacts.map((x: any) => (
              <li key={x.id}>
                <span><strong>{label(x.kind)}</strong>{x.content?.business ? ` · ${x.content.business}` : x.content?.title ? ` · ${x.content.title}` : ''}{x.synthetic ? ' · sandbox' : ''}</span>
                <span>{['escalated', 'held', 'blocked'].includes(x.status) ? <a href={`/app/overview/decision/artifact:${x.id}`}>{label(x.status)}</a> : label(x.status)}{x.validation?.why ? ` · ${x.validation.why}` : ''} · v{x.version}</span>
              </li>
            ))}
          </ul>
        ) : <p className="muted">Nothing prepared yet.</p>}
      </section>
    </div>
  );
}

function Approvals({ d }: { d: any }) {
  return (
    <section className="ge-card">
      <h3>Waiting for the owner</h3>
      {d.approvals.length ? (
        <ul className="ge-hist">
          {d.approvals.map((x: any) => <li key={x.approval_id}><a href={`/app/overview/decision/approval:${x.approval_id}`}>{x.title}</a><span className="muted">{x.n} item{x.n === 1 ? '' : 's'} · {when(x.requested_at)}</span></li>)}
        </ul>
      ) : <p className="muted">Nothing is waiting.</p>}
    </section>
  );
}

function Activity({ d }: { d: any }) {
  return (
    <section className="ge-card">
      <h3>What happened</h3>
      {d.activity.length ? (
        <ul className="ge-hist">
          {d.activity.map((x: any) => <li key={x.id}><span>{x.business ?? label(x.kind)}{x.synthetic ? ' · sandbox' : ''}</span><span>{label(x.state)}{x.blocked_reason ? `: ${x.blocked_reason}` : ''} · {when(x.updated_at)}</span></li>)}
        </ul>
      ) : <p className="muted">No activity yet.</p>}
    </section>
  );
}

function Settings({ d }: { d: any }) {
  return (
    <section className="ge-card">
      <h3>Capabilities</h3>
      <ul className="ge-caps">
        {d.capabilities.map((c: any) => (
          <li key={c.key} className="ge-cap"><div className="ge-cap-t">
            <strong>{c.title}</strong><span className="muted small">{c.what}</span>
            <span className="small">Effective: <strong>{MODE_TEXT[c.effective]}</strong>{c.effective !== c.desired_mode ? ` (set to ${MODE_TEXT[c.desired_mode]})` : ''}{c.effective_reason ? ` · ${c.effective_reason}` : ''}</span>
          </div></li>
        ))}
      </ul>
      <p><a href="/app/outreach/autonomy">Change modes, limits and sender details in Autonomy</a></p>
    </section>
  );
}

/** The first line of the Lead generation list (the six rows stay as they are): one honest line about growth work. */
export function LeadGenStatus() {
  const [r] = useResource<any>('/api/growth/overview');
  if (r.state !== 'ready') return null;
  const d = r.data;
  const waiting = (d.departments as any[]).reduce((n, x) => n + x.pending, 0);
  return (
    <li className={`ge-leadgen${d.paused ? ' paused' : ''}`}>
      <span>{d.paused ? `Growth work is paused${d.pausedReason ? `: ${d.pausedReason}` : ''}` : waiting ? `${waiting} prepared item${waiting === 1 ? '' : 's'} waiting for approval` : 'Agents prepare; you approve anything that leaves'}</span>
      <a href="/app/outreach/autonomy">Autonomy</a>
    </li>
  );
}
