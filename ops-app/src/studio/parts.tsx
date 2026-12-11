import type { ReactNode } from 'react';
import './studio.css';

// Small shared pieces for Onboarding and Studio (W2). Icons are decorative
// (aria-hidden): every use sits next to text that says the same thing.

export function Mark({ state, className = 'mark' }: { state: 'done' | 'next' | 'pending' | 'current' | 'waiting'; className?: string }) {
  const common = { className, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };
  if (state === 'done') return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="M8.2 12.3l2.6 2.6 5-5.4" /></svg>;
  if (state === 'next' || state === 'current') return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="M8 12h7.5M12.5 8.5L16 12l-3.5 3.5" /></svg>;
  return <svg {...common}><circle cx="12" cy="12" r="8.5" fill="currentColor" stroke="none" /></svg>;
}

export const Chevron = () => (
  <svg className="ws-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
);

/** A list row: title and supporting text on separate lines (8px apart). */
export function Row({ title, support, end, href, onClick, icon }: { title: ReactNode; support?: ReactNode; end?: ReactNode; href?: string; onClick?: () => void; icon?: ReactNode }) {
  const body = (
    <>
      {icon}
      <span className="ws-row-text">
        <span className="ws-row-title">{title}</span>
        {support ? <span className="ws-row-support">{support}</span> : null}
      </span>
      {end ? <span className="ws-row-end">{end}</span> : null}
      {href || onClick ? <Chevron /> : null}
    </>
  );
  if (href) return <a className="ws-row" href={href}>{body}</a>;
  if (onClick) return <button type="button" className="ws-row" onClick={onClick}>{body}</button>;
  return <div className="ws-row">{body}</div>;
}

export function Bar({ percent, label }: { percent: number | null; label: string }) {
  return (
    <div className="ws-bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined} aria-valuetext={percent == null ? 'Not available' : `${percent}%`}>
      <span style={{ width: `${percent ?? 0}%` }} />
    </div>
  );
}

export const DEPTS = [
  { key: 'design', label: 'Design' },
  { key: 'marketing', label: 'Marketing' },
  { key: 'seo', label: 'SEO' },
  { key: 'backend', label: 'Backend' },
  { key: 'automation', label: 'Automation' },
] as const;
export const deptLabel = (k: string | null | undefined) => DEPTS.find((d) => d.key === k)?.label ?? 'No department';
export const statusLabel = (s: string) => ({ todo: 'Waiting', in_progress: 'In progress', blocked: 'Blocked', in_review: 'In review', done: 'Done', cancelled: 'Cancelled' } as Record<string, string>)[s] ?? s.replace(/_/g, ' ');
export const shortDate = (iso: string | null | undefined) => (iso ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(iso)) : null);

/** A department icon (decorative). */
export function DeptIcon({ dept }: { dept: string }) {
  const p: Record<string, ReactNode> = {
    design: <><path d="M12 3.5a8.5 8.5 0 100 17c1.2 0 1.8-.8 1.8-1.7 0-1.1-.9-1.4-.9-2.4 0-.8.6-1.4 1.5-1.4h2a4.1 4.1 0 004.1-4.1C20.5 6.6 16.7 3.5 12 3.5z" /><circle cx="7.8" cy="11" r=".9" /><circle cx="10.5" cy="7.6" r=".9" /><circle cx="15" cy="7.8" r=".9" /></>,
    marketing: <><path d="M4 10v4h3l6 4V6L7 10H4z" /><path d="M16.5 9a4 4 0 010 6" /></>,
    seo: <><circle cx="10.5" cy="10.5" r="6" /><path d="M15 15l5 5" /></>,
    backend: <><rect x="4" y="4.5" width="16" height="6" rx="1.5" /><rect x="4" y="13.5" width="16" height="6" rx="1.5" /><path d="M7.5 7.5h.01M7.5 16.5h.01" /></>,
    automation: <><rect x="3.5" y="4" width="7" height="6" rx="1.5" /><rect x="13.5" y="14" width="7" height="6" rx="1.5" /><path d="M7 10v4.5a2 2 0 002 2h4.5" /></>,
    profile: <><path d="M4 20V8l5-3 5 3v12M14 11h6v9" /><path d="M7 11h4M7 14.5h4" /></>,
    map: <><path d="M3.5 6.5l5.5-2.5 6 2.5 5.5-2.5v13.5l-5.5 2.5-6-2.5-5.5 2.5z" /><path d="M9 4v13.5M15 6.5V20" /></>,
    tasks: <><path d="M9 6.5h11M9 12h11M9 17.5h11" /><path d="M4 6.5l1.2 1.2L7.2 5.5M4 12l1.2 1.2 2-2.2" /><circle cx="5.5" cy="17.5" r=".8" /></>,
    deliverables: <><path d="M3.5 7.5a2 2 0 012-2h4l2 2h7a2 2 0 012 2v8a2 2 0 01-2 2h-13a2 2 0 01-2-2z" /></>,
    chat: <><path d="M5 18.5l1-3.2A7 7 0 1112 19a7 7 0 01-3.3-.8z" /></>,
    performance: <><path d="M4 20h16" /><path d="M6.5 16v-3M10.5 16v-6M14.5 16V8M18.5 16V5" /></>,
  };
  return <svg className="ws-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{p[dept] ?? p.tasks}</svg>;
}
