import type { Queryable, Tx } from './db';
import { many, one, tx } from './db';
import type { Ctx } from './context';
import { audit } from './audit';
import { enqueue } from './outbox';

// Busy-day heads-up (owner decision on #35): when one host has
// OPS_SCHEDULE_BUSY_DAY_CALLS (default 3) or more calls booked on the same
// day, in the schedule's time zone, the owner sees it on Overview and gets
// one alert email for that day when OPS_FLAG_EMAIL is on. Everything here
// sits behind OPS_FLAG_CALENDAR. It only ever writes to the team's own
// owners; nothing is sent to a client.

export interface BusyDay { day: string; organizerMembershipId: string; organizer: string; calls: number }

const ACTIVE = `('reserved','confirmed')`;

/** Busy days from today onward (the next 30). */
export async function busyDays(q: Queryable, cfg: Ctx['cfg'], orgId: string): Promise<BusyDay[]> {
  if (!cfg.flags.calendar) return [];
  const r = cfg.scheduling;
  return many<BusyDay>(q,
    `select to_char(a.starts_at at time zone $2, 'YYYY-MM-DD') as day, a.organizer_membership_id as "organizerMembershipId",
            coalesce(m.display_name, m.email) as organizer, count(*)::int as calls
       from ops.appointments a join ops.memberships m on m.id = a.organizer_membership_id
      where a.organization_id = $1 and a.status in ${ACTIVE}
        and (a.starts_at at time zone $2)::date >= (now() at time zone $2)::date
      group by 1, 2, 3 having count(*) >= $3 order by 1, 3 limit 30`,
    [orgId, r.timezone, r.busyDayCalls]);
}

async function callsThatDay(q: Queryable, cfg: Ctx['cfg'], orgId: string, organizer: string, day: string): Promise<number> {
  return (await one<{ n: number }>(q,
    `select count(*)::int as n from ops.appointments where organization_id=$1 and organizer_membership_id=$2 and status in ${ACTIVE}
        and to_char(starts_at at time zone $3, 'YYYY-MM-DD') = $4`, [orgId, organizer, cfg.scheduling.timezone, day]))!.n;
}

/** Called in the transaction that books a call: queues the day's single
 *  alert once the day reaches the threshold. */
export async function noteBooking(c: Tx, ctx: Pick<Ctx, 'cfg' | 'correlationId'>, orgId: string, organizer: string, startsAt: Date) {
  if (!ctx.cfg.flags.calendar) return;
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: ctx.cfg.scheduling.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(startsAt);
  if ((await callsThatDay(c, ctx.cfg, orgId, organizer, day)) < ctx.cfg.scheduling.busyDayCalls) return;
  await enqueue(c, { organizationId: orgId, kind: 'scheduling.busy_day', dedupeKey: `busy-day:${organizer}:${day}`, payload: { organizer, day }, correlationId: ctx.correlationId, maxAttempts: 5 });
}

/** Outbox job: email the organization's active owners about a busy day. */
export async function alertBusyDay(ctx: Ctx, orgId: string, organizer: string, day: string): Promise<'sent' | 'skipped' | 'noop'> {
  const cfg = ctx.cfg;
  const sys = { ...ctx, principal: { kind: 'system' as const, organizationId: orgId, reason: 'scheduling.busy_day' } };
  if (!cfg.flags.calendar) return 'noop';
  const calls = await callsThatDay(ctx.db, cfg, orgId, organizer, day);
  if (calls < cfg.scheduling.busyDayCalls) return 'noop'; // a call was cancelled meanwhile
  if (!cfg.flags.email) {
    await audit(ctx.db, sys, { action: 'scheduling.busy_day_alert', subjectType: 'membership', subjectId: organizer, outcome: 'denied', organizationId: orgId, metadata: { reason: 'email_off', day, calls } });
    return 'skipped';
  }
  const host = await one<{ name: string }>(ctx.db, `select coalesce(display_name, email) as name from ops.memberships where id=$1`, [organizer]);
  const owners = await many<{ id: string; email: string }>(ctx.db, `select id, email from ops.memberships where organization_id=$1 and role='owner' and status='active' order by created_at`, [orgId]);
  for (const o of owners) {
    await ctx.providers.email.send({
      to: o.email,
      idempotencyKey: `busy-day:${organizer}:${day}:${o.id}`,
      subject: `Busy day: ${calls} calls on ${day}`,
      text: `Heads-up: ${host?.name ?? 'A team member'} has ${calls} calls booked on ${day} (${cfg.scheduling.timezone}).\n\nOverview: ${cfg.publicOrigin}/app/overview\n\nYou get this once per day that reaches ${cfg.scheduling.busyDayCalls} calls.`,
    });
  }
  await tx(ctx.db, (c) => audit(c, sys, { action: 'scheduling.busy_day_alert', subjectType: 'membership', subjectId: organizer, outcome: 'succeeded', organizationId: orgId, metadata: { day, calls, owners: owners.length } }));
  return 'sent';
}
