import type { Queryable } from '../db';
import { one } from '../db';

// Spend reservations for growth work (brief §7 cost engine). A paid call
// reserves its worst-case estimate against the daily and monthly ceilings
// in one statement, settles from the receipt, and releases the rest. No
// ceiling (0) means no paid calls at all.

export class BudgetExhausted extends Error {
  reason: string;
  constructor(reason: string) { super(reason); this.reason = reason; }
}

export async function reserve(q: Queryable, orgId: string, i: { amountMinor: number; provider: string; kind: 'model' | 'provider'; jobId?: string | null }, now = new Date()): Promise<string> {
  // Serialize reservations per organization so two jobs cannot both fit under the same ceiling.
  await q.query(`select pg_advisory_xact_lock(hashtext('ge_spend:' || $1::text))`, [orgId]);
  const s = await one<{ daily: string; monthly: string; day_used: string; month_used: string }>(q, `
    select st.daily_cap_minor daily, st.monthly_cap_minor monthly,
      coalesce((select sum(coalesce(settled_minor, reserved_minor)) from ops.ge_spend where organization_id=$1 and status<>'released' and created_at >= date_trunc('day', $2::timestamptz)), 0) day_used,
      coalesce((select sum(coalesce(settled_minor, reserved_minor)) from ops.ge_spend where organization_id=$1 and status<>'released' and created_at >= date_trunc('month', $2::timestamptz)), 0) month_used
    from ops.ge_settings st where st.organization_id=$1`, [orgId, now]);
  if (!s) throw new BudgetExhausted('Growth settings are missing');
  const daily = Number(s.daily), monthly = Number(s.monthly);
  if (daily <= 0 || monthly <= 0) throw new BudgetExhausted('No spend ceiling is set for growth work, so no paid model calls are made');
  if (Number(s.day_used) + i.amountMinor > daily) throw new BudgetExhausted('Today\'s growth spend ceiling is reached');
  if (Number(s.month_used) + i.amountMinor > monthly) throw new BudgetExhausted('This month\'s growth spend ceiling is reached');
  const r = await one<{ id: string }>(q, `insert into ops.ge_spend (organization_id, job_id, kind, provider, reserved_minor, created_at) values ($1,$2,$3,$4,$5,$6) returning id`,
    [orgId, i.jobId ?? null, i.kind, i.provider, i.amountMinor, now]);
  return r!.id;
}

export async function settle(q: Queryable, id: string, actualMinor: number) {
  await q.query(`update ops.ge_spend set settled_minor=$2, status='settled', settled_at=now() where id=$1 and status='reserved'`, [id, Math.max(0, Math.ceil(actualMinor))]);
}

export async function release(q: Queryable, id: string) {
  await q.query(`update ops.ge_spend set status='released', settled_at=now() where id=$1 and status='reserved'`, [id]);
}

export async function spendSummary(q: Queryable, orgId: string, now = new Date()) {
  const r = await one<{ today: string; month_used: string; daily: string; monthly: string }>(q, `
    select coalesce((select sum(coalesce(settled_minor, reserved_minor)) from ops.ge_spend where organization_id=$1 and status<>'released' and created_at >= date_trunc('day', $2::timestamptz)), 0) today,
           coalesce((select sum(coalesce(settled_minor, reserved_minor)) from ops.ge_spend where organization_id=$1 and status<>'released' and created_at >= date_trunc('month', $2::timestamptz)), 0) month_used,
           coalesce((select daily_cap_minor from ops.ge_settings where organization_id=$1), 0) daily,
           coalesce((select monthly_cap_minor from ops.ge_settings where organization_id=$1), 0) monthly`, [orgId, now]);
  return { todayMinor: Number(r!.today), monthMinor: Number(r!.month_used), dailyCapMinor: Number(r!.daily), monthlyCapMinor: Number(r!.monthly) };
}
