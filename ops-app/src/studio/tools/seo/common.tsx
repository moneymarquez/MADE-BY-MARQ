import { useId, type ReactNode } from 'react';
import './seo.css';
import { todayIn } from '../../../lib';

// Shared pieces for the SEO Studio tools.

export const B = '/api/studio-tools/seo';
/* eslint-disable @typescript-eslint/no-explicit-any */
export type Any = any;

export function Sev({ s }: { s: string }) {
  return <span className={`seo-sev ${s}`}>{s.charAt(0).toUpperCase() + s.slice(1)}</span>;
}

/** On/off switch: a button with role="switch" labelled by its visible text. */
export function Switch({ label, help, checked, onChange, disabled }: { label: string; help?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="seo-switch-row">
      <span id={`${id}-l`}><span className="ws-row-title" style={{ fontSize: 15 }}>{label}</span>{help ? <span className="ws-row-support" id={`${id}-h`}>{help}</span> : null}</span>
      <button type="button" role="switch" className="seo-switch" aria-checked={checked} aria-labelledby={`${id}-l`} aria-describedby={help ? `${id}-h` : undefined}
        aria-disabled={disabled || undefined} onClick={() => { if (!disabled) onChange(!checked); }} />
    </div>
  );
}

/** "value · source · date" for one observation, or "Not measured". */
export function obsText(o: Any, fmt: (v: Any) => string) {
  if (!o) return 'Not measured';
  const mode = o.providerMode === 'fixture' ? ' (test data)' : '';
  const period = o.periodStart && o.periodEnd ? `${o.periodStart} to ${o.periodEnd}` : o.observedOn;
  return `${fmt(o.value)} · ${o.source}${o.source.includes('test') ? '' : mode} · ${period}`;
}

export const rankText = (v: Any) => (v.rank == null ? `Not in the first ${v.depth}` : `Position ${v.rank}`);
export const today = () => todayIn();
export const shortUrl = (u: string) => u.replace(/^https?:\/\//, '');
export const when = (iso: string | null | undefined) => (iso ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)) : '');

export function Section({ id, title, children, actions }: { id: string; title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section aria-labelledby={id}>
      <div className="ws-head-row" style={{ marginBottom: 12 }}><h2 id={id} style={{ margin: 0 }}>{title}</h2>{actions}</div>
      {children}
    </section>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return <p className="ws-note" style={{ marginTop: 0 }}>{children}</p>;
}
