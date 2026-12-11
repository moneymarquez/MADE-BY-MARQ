import { useId, type ReactNode } from 'react';

// Small building blocks for the Team pages and the sales rep home.

/** Toggle switch (green on, gray off). A real button with role="switch" and
 *  aria-checked: Space and Enter toggle it, it is labelled by its visible
 *  text, and a disabled switch still announces its state. */
export function Switch({ label, help, checked, onChange, disabled }: { label: string; help?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="tm-switch-row">
      <span className="tm-switch-label" id={`${id}-l`}>{label}{help ? <span className="tm-switch-help" id={`${id}-h`}>{help}</span> : null}</span>
      <button type="button" role="switch" className="tm-switch" aria-checked={checked} aria-labelledby={`${id}-l`} aria-describedby={help ? `${id}-h` : undefined}
        aria-disabled={disabled || undefined} onClick={() => { if (!disabled) onChange(!checked); }} />
    </div>
  );
}

const TONE: Record<string, 'ok' | 'warn' | 'bad' | ''> = {
  active: 'ok', open: 'warn', review_requested: 'warn', suspended: 'bad', offboarded: '', declined: 'bad', paperwork: 'warn', profile: 'warn', assessment: 'warn',
  submitted: 'warn', corrections: 'warn', training: 'warn', signed: 'ok', waived: '', prepared: 'warn', required: 'warn', done: 'ok', pending: 'warn', not_applicable: '',
  approved: 'ok', changes_requested: 'warn', answered: 'ok', resolved: '', on: 'ok', off: '',
};
const PILL_TEXT: Record<string, string> = { review_requested: 'Waiting for review', submitted: 'Ready for review', corrections: 'Corrections requested', not_applicable: 'Not applicable', changes_requested: 'Changes requested' };
export const statusText = (s: string) => PILL_TEXT[s] ?? (s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' '));
export function Pill({ v, children }: { v: string; children?: ReactNode }) {
  return <span className={`tm-pill ${TONE[v] ?? ''}`}>{children ?? statusText(v)}</span>;
}

export const initials = (name: string) => name.split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((x) => x[0]!.toUpperCase()).join('') || '?';

/** Horizontal bars per row, each with its number as text. */
export function Bars({ rows, series, label }: { rows: Array<{ name: string; values: number[] }>; series: Array<{ name: string; gold?: boolean }>; label: string }) {
  const max = Math.max(1, ...rows.flatMap((r) => r.values));
  return (
    <figure style={{ margin: 0 }} aria-label={label}>
      <div className="tm-legend" aria-hidden="true">{series.map((s) => <span key={s.name} className={s.gold ? 'gold' : ''}>{s.name}</span>)}</div>
      <ul className="tm-bars" style={{ marginTop: 12 }}>
        {rows.map((r) => (
          <li key={r.name} className="tm-bar-row">
            <span className="tm-bar-name">{r.name}</span>
            <span className="tm-bar-track">
              {r.values.map((v, i) => (
                <span key={series[i]!.name} className={`tm-bar ${series[i]!.gold ? 'gold' : ''}`}>
                  <span style={{ width: `${Math.max(1, (v / max) * 100) * 0.8}%` }} aria-hidden="true" />
                  <span>{v} {series[i]!.name.toLowerCase()}</span>
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </figure>
  );
}

/** Vertical columns (weekly meetings). */
export function Columns({ points, label }: { points: Array<{ label: string; value: number }>; label: string }) {
  const max = Math.max(1, ...points.map((p) => p.value));
  return (
    <figure style={{ margin: 0 }} aria-label={label}>
      <div className="tm-cols-graph" role="list">
        {points.map((p) => (
          <div key={p.label} className="tm-col" role="listitem" aria-label={`${p.label}: ${p.value}`}>
            <span className="v" aria-hidden="true">{p.value}</span>
            <span className="b" style={{ height: `${(p.value / max) * 100}%` }} aria-hidden="true" />
          </div>
        ))}
      </div>
      <div className="tm-col-labels" aria-hidden="true">{points.map((p) => <span key={p.label}>{p.label}</span>)}</div>
    </figure>
  );
}

export const shortDay = (iso: string) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
