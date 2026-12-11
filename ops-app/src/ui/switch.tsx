import type { ReactNode } from 'react';
import './switch.css';

/** On/off setting (role=switch). Use for settings and permissions; keep
 *  checkboxes for picking several items from a list and for confirmations. */
export function Toggle({ checked, onChange, children, disabled }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} className="mbm-switch" disabled={disabled} onClick={() => onChange(!checked)}>
      <span className="mbm-switch-track" aria-hidden="true"><span className="mbm-switch-thumb" /></span>
      <span>{children}</span>
    </button>
  );
}
