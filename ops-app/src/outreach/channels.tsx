import { useState } from 'react';
import { View, day, label, useResource } from '../lib';
import type { OIconName } from './icons';
import { OIcon } from './icons';
import { Crumbs } from './ui';
import { RecruitmentPanel, ReferralsPanel } from './people-money';
import { CHANNEL_VIEWS, ChannelGrowth } from '../growth/channel';

// One full dashboard per lead generation channel (not a dropdown).
// Performance first: the period filter, then what the channel produced,
// then the records behind the numbers. A channel without a connected
// source shows "Not available" with the exact steps to connect it.

/* eslint-disable @typescript-eslint/no-explicit-any */
export const CHANNEL_META: Record<string, { title: string; sub: string; icon: OIconName }> = {
  business_prospecting: { title: 'Business prospecting', sub: 'Direct outreach & prospecting', icon: 'building' },
  paid_advertising: { title: 'Paid advertising', sub: 'Meta, Google & other platforms', icon: 'megaphone' },
  website_inquiries: { title: 'Website inquiries', sub: 'Inbound leads & appointments', icon: 'globe' },
  recruitment: { title: 'Recruitment', sub: 'Build your sales team', icon: 'users' },
  referrals: { title: 'Referrals', sub: 'Client & partner referrals', icon: 'handshake' },
  organic_marketing: { title: 'Organic marketing', sub: 'Content, social media & SEO', icon: 'share' },
};

const STATE_TEXT: Record<string, string> = {
  not_connected: 'Not connected', not_tracked: 'Not tracked yet', manual: 'Logged by hand', drafts_need_owner_approval: 'Drafts need owner approval',
  invitations: 'From Team invitations', team: 'In Team', below: 'Below on this page',
};

// Owners and managers see every channel's numbers. Staff see the two
// not-connected channels (no business data) and a plain note elsewhere; the
// server refuses the rest anyway.
const OPEN_TO_STAFF = new Set(['paid_advertising', 'organic_marketing']);

export function ChannelDashboard({ channel, role, view: rawView }: { channel: string; role: string; view?: string }) {
  const view = CHANNEL_VIEWS.some(([k]) => k === rawView) ? rawView! : 'overview';
  const meta = CHANNEL_META[channel];
  const allowed = role === 'owner' || role === 'manager' || OPEN_TO_STAFF.has(channel);
  const [days, setDays] = useState<7 | 30 | 90>(30);
  const [r, reload] = useResource<any>(allowed ? `/api/lie/outreach/channels/${channel}?days=${days}` : null);
  if (!allowed) {
    return (
      <div className="or">
        <Crumbs items={[['Outreach', '/app/outreach'], [meta.title, null]]} />
        <header className="or-head">
          <span className="or-ico lg"><OIcon name={meta.icon} size={26} /></span>
          <div><h2 className="or-title">{meta.title}</h2><p className="or-muted">{meta.sub}</p></div>
        </header>
        <p className="note">Channel numbers are for owners and managers. Ask an owner if you need them.</p>
      </div>
    );
  }
  return (
    <div className="or">
      <Crumbs items={[['Outreach', '/app/outreach'], [meta.title, null]]} />
      <header className="or-head">
        <span className="or-ico lg"><OIcon name={meta.icon} size={26} /></span>
        <div><h2 className="or-title">{meta.title}</h2><p className="or-muted">{meta.sub}</p></div>
      </header>
      {role === 'owner' || role === 'manager' ? (
        <nav className="or-seg ge-views" aria-label={`${meta.title} views`}>
          {CHANNEL_VIEWS.map(([k, t]) => <a key={k} href={k === 'overview' ? `/app/outreach/channel/${channel}` : `/app/outreach/channel/${channel}/${k}`} className={`button${view === k ? '' : ' secondary'}`} aria-current={view === k ? 'page' : undefined}>{t}</a>)}
        </nav>
      ) : null}
      {view !== 'overview' ? <ChannelGrowth channel={channel} view={view} /> : <>
      <div className="or-seg" role="group" aria-label="Period">
        {([7, 30, 90] as const).map((d) => <button key={d} type="button" className={days === d ? '' : 'secondary'} aria-pressed={days === d} onClick={() => setDays(d)}>Last {d} days</button>)}
      </div>
      <View r={r} retry={reload} loading={`Loading ${meta.title}`}>
        {(d) => (
          <div className="or-dash">
            <section className="or-card" aria-labelledby="ch-perf">
              <h3 id="ch-perf">Performance</h3>
              {!d.connected ? <p className="or-pill warn"><OIcon name="alert" size={16} /> Not connected</p> : null}
              <dl className="or-metrics">
                {d.metrics.map((m: any) => (
                  <div key={m.key}>
                    <dt>{m.label}</dt>
                    <dd>{m.value == null ? <span className="or-na">{m.reason ?? 'Not available'}</span> : <strong>{m.value.toLocaleString()}{m.of != null ? <span className="or-muted"> of {m.of.toLocaleString()}</span> : null}</strong>}</dd>
                  </div>
                ))}
              </dl>
              <p className="or-muted small">{day(d.period.from)} to {day(d.period.to)}</p>
            </section>
            {d.breakdown?.length ? (
              <section className="or-card" aria-labelledby="ch-bd">
                <h3 id="ch-bd">Breakdown</h3>
                <ul className="or-bars">
                  {d.breakdown.map((b: any) => {
                    const max = Math.max(...d.breakdown.map((x: any) => x.n), 1);
                    return <li key={b.label}><span>{label(b.label.replace(':', ' · '))}</span><span className="or-bar" aria-hidden="true"><span style={{ width: `${(b.n / max) * 100}%` }} /></span><strong>{b.n}</strong></li>;
                  })}
                </ul>
              </section>
            ) : null}
            {d.setup?.length ? (
              <section className="or-card" aria-labelledby="ch-setup">
                <h3 id="ch-setup">How to connect</h3>
                <ol className="or-steps">{d.setup.map((s: string, i: number) => <li key={i}>{s}</li>)}</ol>
              </section>
            ) : null}
            {d.sections?.length ? (
              <section className="or-card" aria-labelledby="ch-areas">
                <h3 id="ch-areas">Areas</h3>
                <ul className="or-plain">{d.sections.map((s: any) => <li key={s.label}><span>{s.label}</span><span className="or-muted">{STATE_TEXT[s.state] ?? label(s.state)}</span></li>)}</ul>
              </section>
            ) : null}
            {d.connected ? (
              <section className="or-card wide" aria-labelledby="ch-rows">
                <h3 id="ch-rows">Recent records</h3>
                {d.rows.length ? (
                  <ul className="or-plain">
                    {d.rows.map((x: any) => (
                      <li key={x.id}><span><strong>{x.business_name ?? x.company ?? x.name}</strong>{x.subject ? <span className="or-muted"> · {x.subject}</span> : null}{x.source ? <span className="or-muted"> · {label(x.source)}</span> : null}{x.role ? <span className="or-muted"> · {x.role}</span> : null}</span>
                        <span className="or-muted">{label(x.status)} · {day(x.received_at ?? x.created_at)}</span></li>
                    ))}
                  </ul>
                ) : <p className="or-muted">Nothing in this period.</p>}
              </section>
            ) : null}
            <ul className="or-notes">{d.notes.map((x: string) => <li key={x}>{x}</li>)}</ul>
          </div>
        )}
      </View>
      {channel === 'recruitment' ? <RecruitmentPanel /> : channel === 'referrals' ? <ReferralsPanel owner={role === 'owner'} /> : null}
      </>}
    </div>
  );
}
