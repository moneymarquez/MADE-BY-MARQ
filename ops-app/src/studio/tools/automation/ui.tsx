import { useId, type ReactNode } from 'react';
import './tools.css';
import { STATE_TEXT } from './fmt';

// Small pieces shared by the Automation and Backend tools.

/** On/off switch: a real button with role="switch" (Space/Enter toggle it),
 *  labelled by its visible text. */
export function Switch({ label, help, checked, onChange, disabled }: { label: ReactNode; help?: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="et-switch-row">
      <span id={`${id}-l`} style={{ font: '500 15px var(--m-font)' }}>{label}{help ? <span id={`${id}-h`} className="ws-note" style={{ display: 'block', marginTop: 2 }}>{help}</span> : null}</span>
      <button type="button" role="switch" className="et-switch" aria-checked={checked} aria-labelledby={`${id}-l`} aria-describedby={help ? `${id}-h` : undefined}
        aria-disabled={disabled || undefined} onClick={() => { if (!disabled) onChange(!checked); }} />
    </div>
  );
}

export function StateBadge({ state, blocked }: { state: string; blocked?: string | null }) {
  if (blocked) return <span className="ws-badge et-badge-bad">Blocked</span>;
  const cls = state === 'running' ? 'ok' : state === 'testing' ? 'info' : state === 'paused' ? 'warn' : '';
  return <span className={`ws-badge ${cls}`}>{STATE_TEXT[state] ?? state}</span>;
}
