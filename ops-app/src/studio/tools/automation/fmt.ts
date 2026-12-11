// Labels and formatters shared by the Automation and Backend tools.
export const STATE_TEXT: Record<string, string> = { draft: 'Draft', testing: 'Testing', running: 'Running', paused: 'Paused' };
export const CATEGORY_TEXT: Record<string, string> = {
  receptionists: 'Receptionists', sales: 'Sales', support: 'Support', ecommerce: 'Ecommerce', reputation: 'Reputation', internal_ops: 'Internal ops', finance: 'Finance', custom: 'Custom',
};
export const fmtMs = (ms: number | null | undefined) => (ms == null ? 'Not available' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
export const usd = (minor: number) => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(minor / 100);
export const dt = (iso: string | null | undefined) => (iso ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)) : 'Not recorded');
export const newKey = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`);
