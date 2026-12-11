import type { Ctx, MembershipRef, Role } from './context';
import { audit } from './audit';
import { denied, invalid } from './errors';
import { member } from './authz';
import { zonedTime } from './scheduling';

// Reporting periods for Analytics and Billing. Every period is a set of
// whole local days in the business time zone (OPS_SCHEDULE_TIMEZONE), as
// the half-open instant range [from, to). "Last 7 days" includes today.

export interface Period {
  from: Date; to: Date;
  fromDate: string;          // first local day, YYYY-MM-DD
  toDate: string;            // last local day (inclusive)
  toExclusiveDate: string;   // the day after the last day
  days: number;
  timezone: string;
  label: string;
}
export interface PeriodQuery { days?: '7' | '30' | '90' | 'custom'; from?: string; to?: string }

export function localDay(instant: Date, tz: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(instant).filter((x) => x.type !== 'literal').map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export const startOfDay = (day: string, tz: string) => { const [y, m, d] = day.split('-').map(Number); return zonedTime(y, m, d, 0, tz); };
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (s: string) => DAY_RE.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

export function resolvePeriod(ctx: Pick<Ctx, 'cfg' | 'now'>, q: PeriodQuery, fallbackDays = 30): Period {
  const tz = ctx.cfg.scheduling.timezone;
  const today = localDay(ctx.now(), tz);
  let fromDate: string, toDate: string, label: string;
  if (q.days === 'custom' || (!q.days && (q.from || q.to))) {
    if (!q.from || !q.to || !validDay(q.from) || !validDay(q.to)) throw invalid('A custom period needs a start and an end date (YYYY-MM-DD).');
    if (q.from > q.to) throw invalid('The start date is after the end date.');
    fromDate = q.from; toDate = q.to;
    label = `${q.from} to ${q.to}`;
  } else {
    const n = q.days ? Number(q.days) : fallbackDays;
    toDate = today; fromDate = addDays(today, -(n - 1));
    label = `Last ${n} days`;
  }
  const toExclusiveDate = addDays(toDate, 1);
  const days = Math.round((Date.parse(toExclusiveDate) - Date.parse(fromDate)) / 86_400_000);
  if (days > 1096) throw invalid('A period can be at most three years.');
  return { from: startOfDay(fromDate, tz), to: startOfDay(toExclusiveDate, tz), fromDate, toDate, toExclusiveDate, days, timezone: tz, label };
}

export const periodView = (p: Period) => ({ from: p.from.toISOString(), to: p.to.toISOString(), fromDate: p.fromDate, toDate: p.toDate, days: p.days, timezone: p.timezone, label: p.label });

/** Role check whose denial is written to the audit log (on the pool, so a
 *  rolled-back transaction cannot erase it). */
export async function requireRoleAudited(ctx: Ctx, action: string, ...roles: Role[]): Promise<MembershipRef> {
  const m = member(ctx);
  if (!roles.includes(m.role)) {
    await audit(ctx.db, ctx, { action, outcome: 'denied', metadata: { reason: 'role', role: m.role } });
    throw denied(roles.length === 1 && roles[0] === 'owner' ? 'Only the owner can do this.' : 'This is for the owner and managers.', roles.length === 1 ? 'owner_only' : 'forbidden');
  }
  return m;
}
