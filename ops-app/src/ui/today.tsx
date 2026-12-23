import { HIcon } from './home-icons';
import type { DashboardData } from './dashboard';
import { label, useResource } from '../lib';

// Home "Today" block (issue #105, DESIGN-IOS26 §4): Today's progress rings,
// the queue status pill, Start Calling Queue, the cold email drafts row and
// the next lead in the queue. Every number comes from an existing endpoint
// (/api/dashboard, /api/lie/outreach, /api/lie/queue); a ring without a goal
// shows its value with an empty track instead of an invented target.

/* eslint-disable @typescript-eslint/no-explicit-any */
const usd = (minor: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(minor / 100);
const R = 27.5;
const C = 2 * Math.PI * R;

function Ring({ tone, pct, center, value, target, name }: { tone: 'green' | 'blue' | 'amber'; pct: number | null; center: string; value: string; target?: string; name: string }) {
  const p = pct == null ? 0 : Math.max(0, Math.min(1, pct));
  return (
    <li>
      <span className={`mbm-ring ${tone}`} role="img" aria-label={pct == null ? `${name}: ${value}` : `${name}: ${value}${target ? ` ${target}` : ''}, ${Math.round(p * 100)}%`}>
        <svg viewBox="0 0 62 62" aria-hidden="true">
          <circle className="trk" cx="31" cy="31" r={R} fill="none" strokeWidth="7" />
          {p > 0 ? <circle className="val" cx="31" cy="31" r={R} fill="none" strokeWidth="7" strokeDasharray={C} strokeDashoffset={C * (1 - p)} /> : null}
        </svg>
        <b aria-hidden="true">{center}</b>
      </span>
      <span className="mbm-ring-v" aria-hidden="true">{value}{target ? <small> {target}</small> : null}</span>
      <span className="mbm-ring-l" aria-hidden="true">{name}</span>
    </li>
  );
}

export function Today({ data }: { data: DashboardData }) {
  const [o] = useResource<any>('/api/lie/outreach');
  const [q] = useResource<any[]>('/api/lie/queue');
  const calls = data.metrics.callsDue;
  const rev = data.metrics.revenueMtd;
  const out = o.state === 'ready' ? o.data : null;
  const drafts: number | null = out?.channels?.business_prospecting?.count ?? null;
  const queued: number | null = out ? out.workspace.queue : null;
  const next = q.state === 'ready' ? q.data[0] : null;
  const callHref = out?.session ? `/app/outreach/call/${out.session.id}` : '/app/outreach/calls';
  const callPct = calls.made != null && calls.goal ? calls.made / calls.goal : null;
  return (
    <div className="mbm-today">
      <section className="mbm-glass mbm-rings" aria-labelledby="mbm-prog-h">
        <div className="mbm-rings-head">
          <h2 id="mbm-prog-h">Today’s progress</h2>
          <span className="mbm-livelbl"><span className="mbm-live-dot" aria-hidden="true" />Live</span>
        </div>
        <ul>
          <Ring tone="green" name="Calls" pct={callPct} center={callPct == null ? '—' : `${Math.round(callPct * 100)}%`} value={calls.made == null ? '—' : String(calls.made)} target={calls.made == null ? undefined : `/ ${calls.goal}`} />
          <Ring tone="blue" name="Email drafts" pct={null} center="Ready" value={drafts == null ? '—' : String(drafts)} />
          <Ring tone="amber" name="Revenue MTD" pct={null} center="MTD" value={rev.valueMinor == null ? '—' : usd(rev.valueMinor)} />
        </ul>
      </section>
      <a className="mbm-statuspill mbm-pressable" href="/app/outreach/calls">
        <span className="mbm-live-dot" aria-hidden="true" />
        <span>Call queue · {queued == null ? '…' : `${queued.toLocaleString()}${out?.workspace.queue_capped ? '+' : ''} queued`}</span>
        {data.metrics.newLeads.today ? <span className="mbm-right">+{data.metrics.newLeads.today} new</span> : null}
      </a>
      <a className="mbm-cta mbm-pressable" href={callHref}>
        <HIcon name="phone" size={22} stroke={2} />
        <span>{out?.session ? 'Continue Calling Queue' : 'Start Calling Queue'}</span>
        <HIcon name="arrowRight" size={20} stroke={2} className="mbm-cta-arrow" />
      </a>
      <a className="mbm-glass mbm-row-card mbm-pressable" href="/app/outreach/channel/business_prospecting">
        <span className="mbm-ico-tile" aria-hidden="true"><HIcon name="mail" size={24} stroke={1.9} /></span>
        <span className="t"><strong>Cold Email Drafts</strong><span>{drafts == null ? 'Owners and managers' : drafts ? `${drafts.toLocaleString()} ready to approve` : 'No drafts waiting'}</span></span>
        <HIcon name="chevron" size={18} stroke={2} className="chev" />
      </a>
      {next ? (
        <section aria-labelledby="mbm-next-h" className="mbm-next">
          <div className="mbm-rings-head"><h2 id="mbm-next-h">Up next in queue</h2><a href="/app/outreach/calls" className="mbm-seeall">See all</a></div>
          <a className="mbm-glass mbm-row-card mbm-pressable" href={`/app/outreach/call/lead/${next.id}`}>
            <span className="mbm-mono" aria-hidden="true">{String(next.name).split(/\s+/).slice(0, 2).map((w: string) => w[0]).join('').toUpperCase()}</span>
            <span className="t"><strong>{next.name}</strong><span>{[label(next.industry ?? ''), next.hq_city].filter(Boolean).join(' · ')}</span></span>
            {next.lead_score != null ? <span className={`mbm-score${Number(next.lead_score) >= 85 ? ' is-hot' : ''}`} aria-label={`Score ${Math.round(Number(next.lead_score))}`}>{Math.round(Number(next.lead_score))}</span> : null}
          </a>
        </section>
      ) : null}
    </div>
  );
}
