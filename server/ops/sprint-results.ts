import type { Ctx, MembershipRef } from './context';
import { many, one, tx, type Queryable } from './db';
import { audit } from './audit';
import { notFound } from './errors';
import { addDays, localDay, startOfDay } from './analytics-period';
import { SPRINT_DAYS, dayNumber, latestSprint, owner, targetFor, type SprintRow } from './sprint';

// Sprint results (docs/sprint-90, slice 4): weekly results by lane with
// denominators, the day 7/30/60/90 cash milestones, and one coaching
// recommendation. Read only; nothing here changes the plan by itself.
//
// Cohort rule (Acceptance → Coaching): a business joins a week's cohort
// when its FIRST connected call ever (anyone in the workspace, any lane)
// falls in that week. Responses, meetings, held meetings and paid wins are
// what that same cohort has reached up to now, so every rate shares one
// denominator. A week still running is marked incomplete and is never
// compared with complete weeks.

export type Lane = 'quick_wins' | 'growth';
export interface Funnel { contacted: number; responded: number; meetings: number; held: number; paid: number }
const zero = (): Funnel => ({ contacted: 0, responded: 0, meetings: 0, held: 0, paid: 0 });
export const MIN_COHORT = 20;

export interface Week { week: number; from: string; to: string; days: number; complete: boolean; lanes: Record<Lane, Funnel>; total: Funnel; netMinor: number }
export interface Coaching { basis: string; week: number | null; denominator: number; metric: string | null; rate: number | null; text: string; warning: string | null }

/** One recommendation from the latest COMPLETE week, or a missing-data
 *  note when that week's cohort is too small to say anything. */
export function coach(weeks: Week[]): Coaching {
  const done = weeks.filter((w) => w.complete);
  const w = done.at(-1);
  if (!w) return { basis: 'no complete week yet', week: null, denominator: 0, metric: null, rate: null, text: 'Finish the first full week before changing anything.', warning: null };
  const f = w.total;
  const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);
  if (f.contacted < MIN_COHORT) {
    return { basis: `week ${w.week}`, week: w.week, denominator: f.contacted, metric: null, rate: null,
      text: `Only ${f.contacted} businesses reached for the first time in week ${w.week}. Reach at least ${MIN_COHORT} before reading rates; the next step is more first contacts.`,
      warning: `Not enough data: ${f.contacted} of ${MIN_COHORT} needed.` };
  }
  const r = pct(f.responded, f.contacted)!;
  if (r < 5) return { basis: `week ${w.week}`, week: w.week, denominator: f.contacted, metric: 'response rate', rate: r, text: `${f.responded} of ${f.contacted} responded (${r}%). Tighten the opener: one verified fact about their booking or quote path, then one question.`, warning: null };
  const mr = pct(f.meetings, f.contacted)!;
  if (f.meetings < Math.ceil(f.responded * 0.3)) return { basis: `week ${w.week}`, week: w.week, denominator: f.contacted, metric: 'meeting rate', rate: mr, text: `${f.responded} responded but ${f.meetings} booked a meeting (${mr}% of ${f.contacted}). Ask for the demo on the call with a date and time.`, warning: null };
  if (f.meetings && f.held < Math.ceil(f.meetings * 0.7)) return { basis: `week ${w.week}`, week: w.week, denominator: f.contacted, metric: 'held rate', rate: pct(f.held, f.contacted), text: `${f.held} of ${f.meetings} meetings were held. Confirm the day before and keep the slot within two business days.`, warning: null };
  if (f.held >= 3 && f.paid === 0) return { basis: `week ${w.week}`, week: w.week, denominator: f.contacted, metric: 'paid rate', rate: 0, text: `${f.held} meetings held, none paid yet. Send the approved scope and price the same day and set the decision date.`, warning: null };
  return { basis: `week ${w.week}`, week: w.week, denominator: f.contacted, metric: 'paid rate', rate: pct(f.paid, f.contacted), text: 'The funnel is holding. Keep the plan and keep both lanes supplied.', warning: null };
}

interface CohortRow { lane: Lane; first_at: Date; responded: boolean; meeting: boolean; held: boolean; paid: boolean }

async function cohorts(q: Queryable, m: MembershipRef, from: Date, to: Date) {
  return many<CohortRow>(q,
    `with first as (
       select distinct on (o.business_id) o.business_id, a.created_at as first_at,
              case when c.mode='quick_wins' then 'quick_wins' else 'growth' end as lane
         from ops.lie_call_attempts a join ops.lie_opportunities o on o.id=a.opportunity_id join ops.lie_campaigns c on c.id=o.campaign_id
        where a.organization_id=$1 and a.reached in ('owner','gatekeeper','other')
        order by o.business_id, a.created_at)
     select f.lane, f.first_at,
            exists (select 1 from ops.lie_opportunities o join ops.lie_call_attempts x on x.opportunity_id=o.id
                     where o.business_id=f.business_id and (x.outcome in ('interested','callback') or x.interest='interested'))
              or exists (select 1 from ops.lie_opportunities o where o.business_id=f.business_id and o.status in ('interested','booked','meeting_held','proposal','won')) as responded,
            exists (select 1 from ops.lie_opportunities o join ops.lie_bookings b on b.opportunity_id=o.id where o.business_id=f.business_id and b.save_status <> 'failed')
              or exists (select 1 from ops.lie_opportunities o where o.business_id=f.business_id and o.status in ('booked','meeting_held','proposal','won')) as meeting,
            exists (select 1 from ops.lie_opportunities o join ops.lie_bookings b on b.opportunity_id=o.id join ops.appointments ap on ap.id=b.appointment_id where o.business_id=f.business_id and ap.status='completed')
              or exists (select 1 from ops.lie_opportunities o where o.business_id=f.business_id and o.status in ('meeting_held','proposal','won')) as held,
            exists (select 1 from ops.lie_opportunities o join ops.billing_schedules s on s.client_id=o.client_id join ops.billing_installments i on i.schedule_id=s.id
                     join ops.ledger_entries l on l.subject_id=i.id and l.kind='payment' and not l.is_demo
                     where o.business_id=f.business_id and o.client_id is not null) as paid
       from first f where f.first_at >= $2 and f.first_at < $3`, [m.organizationId, from, to]);
}

async function net(q: Queryable, m: MembershipRef, from: Date, to: Date, live: boolean) {
  const r = await one<{ p: string | null; r: string | null }>(q,
    `select sum(amount_minor) filter (where kind='payment')::text p, sum(abs(amount_minor)) filter (where kind='refund')::text r
       from ops.ledger_entries where organization_id=$1 and not is_demo and livemode=$4 and currency='usd' and occurred_at >= $2 and occurred_at < $3`, [m.organizationId, from, to, live]);
  return Number(r?.p ?? 0) - Number(r?.r ?? 0);
}

/** The report for a sprint as of `now` (capped at day 90). */
async function build(q: Queryable, ctx: Ctx, m: MembershipRef, s: SprintRow) {
  const now = ctx.now();
  const live = ctx.providers.mode === 'live';
  const today = localDay(now, s.timezone);
  const dayNow = dayNumber(s.start_date, today);
  const lastDay = Math.min(Math.max(dayNow, 1), SPRINT_DAYS);
  const weeks: Week[] = [];
  for (let start = 1; start <= lastDay; start += 7) {
    const end = Math.min(start + 6, SPRINT_DAYS);
    const fromDate = addDays(s.start_date, start - 1), toExclusive = addDays(s.start_date, end);
    const from = startOfDay(fromDate, s.timezone), to = startOfDay(toExclusive, s.timezone);
    const rows = await cohorts(q, m, from, to);
    const lanes: Record<Lane, Funnel> = { quick_wins: zero(), growth: zero() };
    for (const r of rows) {
      const f = lanes[r.lane];
      f.contacted++;
      // A later stage implies the earlier ones.
      const paid = r.paid, held = r.held || paid, meeting = r.meeting || held, responded = r.responded || meeting;
      f.responded += +responded; f.meetings += +meeting; f.held += +held; f.paid += +paid;
    }
    const total = zero();
    for (const f of Object.values(lanes)) for (const k of Object.keys(total) as Array<keyof Funnel>) total[k] += f[k];
    weeks.push({ week: weeks.length + 1, from: fromDate, to: addDays(toExclusive, -1), days: end - start + 1, complete: dayNow > end, lanes, total, netMinor: await net(q, m, from, now < to ? now : to, live) });
  }
  const sprintFrom = startOfDay(s.start_date, s.timezone);
  const milestones = s.policy.targets.map((t) => {
    const end = startOfDay(addDays(s.start_date, t.day), s.timezone);
    const reached = dayNow > t.day;
    return { day: t.day, targetMinor: t.minor, end: addDays(s.start_date, t.day - 1), state: reached ? 'closed' as const : 'open' as const, cumulativeMinor: 0, end_at: end };
  });
  for (const ms of milestones) ms.cumulativeMinor = await net(q, m, sprintFrom, now < ms.end_at ? now : ms.end_at, live);
  const target = targetFor(s.policy, Math.min(dayNow, SPRINT_DAYS));
  return {
    at: now.toISOString(), day: Math.min(dayNow, SPRINT_DAYS + 1), livemode: live,
    weeks, coaching: coach(weeks),
    milestones: milestones.map(({ end_at: _e, ...x }) => ({ ...x, met: x.state === 'closed' ? x.cumulativeMinor >= x.targetMinor : null })),
    nextTarget: target,
    notes: [
      'First contacts count connected calls (owner, front desk or someone else picked up). Cold emails are not counted yet.',
      'Held meetings count calendar appointments marked completed, or leads moved to meeting held or later.',
      'Paid wins count a payment on the client a lead converted to. Cash is receipts less refunds, before fees; it is not profit or personal income.',
    ],
  };
}

export async function results(ctx: Ctx, enabled: boolean) {
  const m = owner(ctx);
  if (!enabled) throw notFound('sprint');
  const s = await latestSprint(ctx.db, m);
  if (!s) return { sprint: null };
  const frozen = await one<{ report: Awaited<ReturnType<typeof build>> | null; report_at: Date | null }>(ctx.db, `select report, report_at from ops.owner_sprints where id=$1`, [s.id]);
  const dayNow = dayNumber(s.start_date, localDay(ctx.now(), s.timezone));
  let report = frozen?.report ?? null;
  if (!report && (s.state === 'finished' || dayNow > SPRINT_DAYS)) report = await freeze(ctx, m, s);
  const sprint = { id: s.id, startDate: s.start_date, state: s.state, day: Math.min(dayNow, SPRINT_DAYS + 1) };
  if (!report) return { sprint, frozen: false, report: await build(ctx.db, ctx, m, s) };
  // After the freeze, a late payment or refund for the sprint window shows
  // as a correction beside the frozen figure, never inside it.
  const live = ctx.providers.mode === 'live';
  const end = startOfDay(addDays(s.start_date, SPRINT_DAYS), s.timezone);
  const nowNet = await net(ctx.db, m, startOfDay(s.start_date, s.timezone), end, live);
  const frozenNet = report.weeks.reduce((a, w) => a + w.netMinor, 0);
  return { sprint, frozen: true, frozenAt: frozen?.report_at ? new Date(frozen.report_at).toISOString() : report.at, report, correctionMinor: nowNet - frozenNet };
}

/** Writes the report once (finish, or the first read after day 90). */
export async function freeze(ctx: Ctx, m: MembershipRef, s: SprintRow, q?: Queryable) {
  const run = async (c: Queryable) => {
    const r = await build(c, ctx, m, s);
    const w = await one<{ id: string }>(c, `update ops.owner_sprints set report=$2, report_at=$3 where id=$1 and report is null returning id`, [s.id, JSON.stringify(r), ctx.now()]);
    if (!w) return (await one<{ report: typeof r }>(c, `select report from ops.owner_sprints where id=$1`, [s.id]))!.report;
    await audit(c, ctx, { action: 'sprint.report_frozen', subjectType: 'owner_sprint', subjectId: s.id, outcome: 'succeeded', metadata: { day: r.day, weeks: r.weeks.length } });
    return r;
  };
  return q ? run(q) : tx(ctx.db, run);
}
