import type { ReactNode } from 'react';
import { HIcon, type HomeIconName } from './home-icons';

// The home dashboard, exactly as the owner approved it (Dec 11): greeting,
// four metrics, Needs your attention, Your workforce beside Recent activity,
// Today's schedule and Active projects, in one continuous scroll. This file
// only draws; the data comes from GET /api/dashboard (or synthetic data in
// the preview), and nothing is invented when a value is missing.

export interface DashboardData {
  asOf: string;
  timezone: string;
  mode: string;
  metrics: {
    activeClients: { value: number | null; href: string | null; reason?: string };
    newLeads: { value: number | null; today?: number; href: string | null; reason?: string };
    callsDue: { value: number | null; made: number | null; goal: number; href: string; reason?: string };
    revenueMtd: { valueMinor: number | null; currency?: string; livemode?: boolean; changePct?: number | null; href: string | null; reason?: string };
  };
  attention: Array<{ kind: string; icon: 'document' | 'layers' | 'calendar' | 'alert' | 'check'; title: string; subject: string; href: string }>;
  workforce: Array<{ id: string; name: string; status: string }>;
  activity: Array<{ kind: string; title: string; subject: string | null; at: string; href: string | null }>;
  schedule: Array<{ id: string; startsAt: string; timezone: string; title: string; clientName: string; href: string }>;
  projects: Array<{ id: string; name: string; clientName: string; percent: number | null; total: number; done: number; href: string }>;
}

export function greeting(d = new Date()) {
  const h = d.getHours();
  return h < 5 ? 'Good evening' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

const usd = (minor: number) => {
  const dollars = minor / 100;
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: Number.isInteger(dollars) ? 0 : 2 }).format(dollars);
};

export function ago(at: string, now = Date.now()) {
  const s = Math.max(0, Math.round((now - new Date(at).getTime()) / 1000));
  if (s < 60) return 'Just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

const clock = (at: string, tz: string) => new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz }).format(new Date(at));

const AGENT_ICON = (name: string): HomeIconName => {
  const n = name.toLowerCase();
  return /sales|outreach|lead/.test(n) ? 'sparkle' : /support|service|reception/.test(n) ? 'headset' : /ops|operation|delivery|project/.test(n) ? 'gear' : /analytic|report|data|seo/.test(n) ? 'bars' : 'bot';
};
const STATUS: Record<string, { label: string; tone: 'ok' | 'warn' | 'idle' }> = {
  active: { label: 'Active', tone: 'ok' }, drafting: { label: 'Drafting', tone: 'warn' }, pending: { label: 'Pending', tone: 'idle' }, paused: { label: 'Paused', tone: 'idle' },
};
const ACTIVITY_ICON: Record<string, HomeIconName> = { lead: 'userPlus', payment: 'trend', proposal: 'document', agent_run: 'checkCircle', task: 'checkCircle' };

function Row({ href, icon, title, sub, trailing, className = '' }: { href: string | null; icon: ReactNode; title: ReactNode; sub?: ReactNode; trailing?: ReactNode; className?: string }) {
  const body = (
    <>
      <span className="mbm-row-icon">{icon}</span>
      <span className="mbm-row-text"><span className="mbm-row-title">{title}</span>{sub ? <span className="mbm-row-sub">{sub}</span> : null}</span>
      {trailing}
      {href ? <HIcon name="chevron" size={18} stroke={1.8} className="mbm-chev" /> : null}
    </>
  );
  return <li className={`mbm-row ${className}`}>{href ? <a href={href}>{body}</a> : <div>{body}</div>}</li>;
}

function Metric({ icon, label, value, extra, href, note }: { icon: HomeIconName; label: string; value: ReactNode; extra?: ReactNode; href: string | null; note?: string }) {
  const inner = (
    <>
      <HIcon name={icon} size={26} stroke={1.6} className="mbm-metric-icon" />
      <span className="mbm-metric-body">
        <span className="mbm-metric-label">{label}</span>
        <span className="mbm-metric-line"><span className="mbm-metric-value">{value}</span>{extra}</span>
        {note ? <span className="mbm-metric-note">{note}</span> : null}
      </span>
    </>
  );
  return href ? <a className="mbm-card mbm-metric" href={href}>{inner}</a> : <div className="mbm-card mbm-metric" aria-disabled="true">{inner}</div>;
}

/** `ceo` is the CEO home (growth engine) for owners and managers; it sits
 *  under the approved metrics and moves the approved sections down one row. */
export function Dashboard({ data, firstName, now = new Date(), ceo, today }: { data: DashboardData; firstName: string; now?: Date; ceo?: ReactNode; today?: ReactNode }) {
  const m = data.metrics;
  const rev = m.revenueMtd;
  return (
    <div className={`mbm-dash${ceo ? ' has-ceo' : ''}`}>
      <section className="mbm-hello" aria-labelledby="mbm-hello-h">
        <h1 id="mbm-hello-h" tabIndex={-1}>{greeting(now)},{' '}<br />{firstName}.</h1>
        <p>Here’s what’s happening in your business.</p>
      </section>

      {today}

      <section className="mbm-metrics" aria-label="Business metrics">
        <Metric icon="users" label="Active clients" value={m.activeClients.value ?? '—'} href={m.activeClients.href} note={m.activeClients.reason} />
        <Metric icon="userPlus" label="New leads" value={m.newLeads.value ?? '—'} href={m.newLeads.href} note={m.newLeads.value == null ? 'Owner and managers' : undefined}
          extra={m.newLeads.value != null && m.newLeads.today ? <span className="mbm-pill ok">+{m.newLeads.today} today</span> : null} />
        <Metric icon="phone" label="Calls due" value={m.callsDue.value ?? '—'} href={m.callsDue.href} note={m.callsDue.value == null ? m.callsDue.reason : undefined}
          extra={m.callsDue.value == null ? null : <span className="mbm-pill gold" title={`${m.callsDue.made} of ${m.callsDue.goal} calls made today`}>{m.callsDue.value === 0 ? 'Goal met' : 'Daily Goal'}</span>} />
        <Metric icon="trend" label="Revenue (MTD)" value={rev.valueMinor == null ? '—' : usd(rev.valueMinor)} href={rev.href}
          note={rev.valueMinor == null ? 'Owner and managers' : rev.livemode === false && rev.valueMinor > 0 ? 'Test payments' : undefined}
          extra={rev.changePct != null ? <span className={`mbm-pill ${rev.changePct >= 0 ? 'ok' : 'down'} mbm-pill-under`}>{rev.changePct >= 0 ? '+' : ''}{rev.changePct}%</span> : null} />
      </section>

      {ceo}

      <section className="mbm-section mbm-attention" aria-labelledby="mbm-att-h">
        <h2 id="mbm-att-h">Needs your attention</h2>
        <ul className="mbm-card mbm-list">
          {data.attention.length ? data.attention.map((a, i) => (
            <Row key={`${a.kind}-${i}`} href={a.href} icon={<HIcon name={a.icon === 'check' ? 'checkCircle' : a.icon} size={26} />} title={a.title} sub={a.subject} />
          )) : <Row href={null} icon={<HIcon name="checkCircle" size={26} />} title="You’re all caught up" sub="Approvals and blockers will show here." className="mbm-empty" />}
        </ul>
      </section>

      <div className="mbm-pair">
        <section className="mbm-section" aria-labelledby="mbm-wf-h">
          <h2 id="mbm-wf-h" className="mbm-h-sm">Your workforce</h2>
          <ul className="mbm-card mbm-list mbm-compact">
            {data.workforce.length ? data.workforce.map((a) => {
              const st = STATUS[a.status] ?? { label: a.status, tone: 'idle' as const };
              return <Row key={a.id} href={`/app/home?agent=${a.id}`} icon={<HIcon name={AGENT_ICON(a.name)} size={22} />} title={a.name}
                trailing={<span className={`mbm-status ${st.tone}`}><i aria-hidden="true" />{st.label}</span>} />;
            }) : <Row href="/app/team" icon={<HIcon name="bot" size={22} />} title="No agents yet" sub="Set them up in Team → Academy." className="mbm-empty" />}
          </ul>
        </section>
        <section className="mbm-section" aria-labelledby="mbm-ra-h">
          <h2 id="mbm-ra-h" className="mbm-h-sm">Recent activity</h2>
          <ul className="mbm-card mbm-list mbm-compact">
            {data.activity.length ? data.activity.map((a, i) => (
              <Row key={`${a.kind}-${i}`} href={a.href} icon={<HIcon name={ACTIVITY_ICON[a.kind] ?? 'checkCircle'} size={22} />} title={a.title} sub={ago(a.at, now.getTime())} />
            )) : <Row href={null} icon={<HIcon name="checkCircle" size={22} />} title="No activity yet" sub="New leads, payments and finished work show here." className="mbm-empty" />}
          </ul>
        </section>
      </div>

      <section className="mbm-section" aria-labelledby="mbm-sch-h">
        <h2 id="mbm-sch-h">Today’s schedule</h2>
        <ul className="mbm-card mbm-list mbm-tall">
          {data.schedule.length ? data.schedule.map((s) => (
            <Row key={s.id} href={s.href} icon={<HIcon name="calendar" size={26} />} title={s.title} sub={<>{clock(s.startsAt, data.timezone)} · {s.clientName}</>} />
          )) : <Row href="/app/overview/calendar" icon={<HIcon name="calendar" size={26} />} title="Nothing scheduled today" sub="Booked calls and meetings show here." className="mbm-empty" />}
        </ul>
      </section>

      <section className="mbm-section" aria-labelledby="mbm-prj-h">
        <h2 id="mbm-prj-h">Active projects</h2>
        <ul className="mbm-card mbm-list mbm-projects">
          {data.projects.length ? data.projects.map((p) => (
            <Row key={p.id} href={p.href} icon={<HIcon name="layers" size={26} />} title={p.clientName} sub={p.name}
              trailing={p.percent == null ? <span className="mbm-progress none">No plan yet</span> : (
                <span className="mbm-progress">
                  <span className="mbm-bar" role="progressbar" aria-label={`${p.clientName} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={p.percent} aria-valuetext={`${p.percent}% (${p.done} of ${p.total} tasks done)`}><i style={{ width: `${p.percent}%` }} /></span>
                  <span className="mbm-pct">{p.percent}%</span>
                </span>
              )} />
          )) : <Row href="/app/projects" icon={<HIcon name="layers" size={26} />} title="No active projects" sub="Projects start after onboarding." className="mbm-empty" />}
        </ul>
      </section>
    </div>
  );
}

/** Placeholder with the same shapes while the data loads (no fake numbers). */
export function DashboardSkeleton({ firstName, now = new Date() }: { firstName: string; now?: Date }) {
  return (
    <div className="mbm-dash" aria-busy="true">
      <section className="mbm-hello"><h1 tabIndex={-1}>{greeting(now)},{' '}<br />{firstName}.</h1><p>Here’s what’s happening in your business.</p></section>
      <section className="mbm-metrics" aria-label="Loading metrics">{[0, 1, 2, 3].map((i) => <div key={i} className="mbm-card mbm-metric mbm-skel" />)}</section>
      <section className="mbm-section"><h2>Needs your attention</h2><div className="mbm-card mbm-skel mbm-skel-list" /></section>
      <p className="mbm-visually-hidden" role="status">Loading your dashboard</p>
    </div>
  );
}
