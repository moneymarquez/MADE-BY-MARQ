// Result messages derived from what the server actually answered. Kept free
// of React so they can be unit-tested (tests/ops/units.test.ts).

const words = (s: string) => s.replace(/_/g, ' ');

/** Minutes between two ISO times, for prefilling a reschedule (10–240, else 30). */
export function minutesBetween(start?: string | null, end?: string | null) {
  if (!start || !end) return 30;
  const m = Math.round((new Date(end).getTime() - new Date(start).getTime()) / 60_000);
  return Number.isFinite(m) && m >= 10 && m <= 240 ? m : 30;
}

/** What actually happened on an agent run. A refusal is never shown as success. */
export function agentRunMessage(r: { status: string; reason?: string | null }) {
  if (r.status === 'proposed') return { ok: true, text: 'The agent produced a draft. It is waiting for review and has not been sent anywhere.' };
  if (r.status === 'refused') return { ok: false, text: `The agent run was refused: ${(r.reason ?? 'no reason given').replace(/\.$/, '')}.` };
  if (r.status === 'failed') return { ok: false, text: `The agent run failed: ${(r.reason ?? 'no reason given').replace(/\.$/, '')}.` };
  return { ok: true, text: `Agent run status: ${words(r.status)}.` };
}
