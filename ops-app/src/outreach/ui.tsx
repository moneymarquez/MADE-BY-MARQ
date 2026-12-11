import type { ReactNode } from 'react';
import { OIcon, type OIconName } from './icons';

// Small pieces shared by the Outreach screens.

export function Crumbs({ items }: { items: Array<[string, string | null]> }) {
  return (
    <nav className="or-crumbs" aria-label="Breadcrumb">
      <ol>{items.map(([t, href], i) => <li key={i}>{href ? <a href={href}>{t}</a> : <span aria-current="page">{t}</span>}</li>)}</ol>
    </nav>
  );
}

export function GroupList({ title, id, children }: { title: string; id: string; children: ReactNode }) {
  return (
    <section className="or-group" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <ul className="or-list">{children}</ul>
    </section>
  );
}

export function GroupRow({ href, icon, title, sub, badge, iconTone }: { href: string; icon: OIconName; title: string; sub: string; badge?: string | null; iconTone?: string }) {
  return (
    <li>
      <a href={href} className="or-row">
        <span className={`or-ico${iconTone ? ` ${iconTone}` : ''}`}><OIcon name={icon} /></span>
        <span className="or-row-t"><strong>{title}</strong><span>{sub}</span></span>
        {badge ? <span className="or-badge">{badge}</span> : null}
        <OIcon name="chevron" size={18} className="or-chev" />
      </a>
    </li>
  );
}

/** Green-on, gray-off switch for settings and overlays (not a checkbox). */
export function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} className={`or-switch${on ? ' on' : ''}`} disabled={disabled} onClick={() => onChange(!on)}>
      <span className="or-switch-track" aria-hidden="true"><span className="or-switch-knob" /></span><span>{label}</span>
    </button>
  );
}

export function GoalBar({ goal, compact }: { goal: { goal: number; made: number; remaining: number } | null; compact?: boolean }) {
  if (!goal) return null;
  const pct = Math.min(100, Math.round((goal.made / Math.max(goal.goal, 1)) * 100));
  return (
    <div className={`or-goal${compact ? ' compact' : ''}`}>
      <div className="or-goal-row"><span>Daily call goal</span><strong>{goal.made} of {goal.goal}</strong></div>
      <div className="or-goal-track" role="progressbar" aria-label="Calls made today" aria-valuemin={0} aria-valuemax={goal.goal} aria-valuenow={goal.made}><span style={{ width: `${pct}%` }} /></div>
      {!compact ? <p className="or-muted">{goal.remaining === 0 ? 'Goal met for today.' : `${goal.remaining} ${goal.remaining === 1 ? 'call' : 'calls'} to go today.`} Change the goal in Settings.</p> : null}
    </div>
  );
}

