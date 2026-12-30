// The owner's 90-day sprint (docs/sprint-90): a guided Today queue on Home.
//
// Sprint metadata lives in 0056 (owner_sprints, owner_sprint_days,
// owner_sprint_events). Everything the queue shows is read from the records
// the CRM already keeps: callbacks (lie_follow_ups), meetings (lie_bookings,
// appointments), project tasks, the call pool (lie_opportunities) and the
// ledger. A read never enqueues, sends or changes anything. Owner only, and
// only while OPS_FLAG_SPRINT is on.
import { one, many, tx, type Queryable } from './db';
import type { Ctx, MembershipRef } from './context';
import { internal, requireRole } from './authz';
import { audit } from './audit';
import { conflict, invalid, notFound } from './errors';
import { localDay, addDays, startOfDay } from './analytics-period';
import { freeze } from './sprint-results';

export const SPRINT_TZ = 'America/Denver';
export const SPRINT_DAYS = 90;

export type Lane = 'quick_wins' | 'growth';
export type Mode = 'sales' | 'delivery' | 'commitments';
export interface Policy {
  version: number;
  market: string;
  firstCashMinor: number;
  targets: Array<{ day: number; minor: number }>;
  personalMonthlyMinor: number;
  caps: { quick_wins: number; growth: number; routine: number; demos: number };
  blocks: Array<{ at: string; label: string }>;
}

/** The plan's defaults. Targets are cumulative business goals, not forecasts. */
export const DEFAULT_POLICY: Policy = {
  version: 1,
  market: 'Herriman and nearby Salt Lake County',
  firstCashMinor: 30_000,
  targets: [{ day: 7, minor: 30_000 }, { day: 30, minor: 300_000 }, { day: 60, minor: 800_000 }, { day: 90, minor: 1_500_000 }],
  personalMonthlyMinor: 300_000,
  caps: { quick_wins: 30, growth: 10, routine: 15, demos: 5 },
  blocks: [
    { at: '08:00', label: 'Commitments' },
    { at: '08:30', label: 'Follow-ups' },
    { at: '09:00', label: 'Fill lead gaps' },
    { at: '10:00', label: 'Quick Wins calls (two 45-minute blocks)' },
    { at: '11:30', label: 'Growth calls (30 minutes)' },
    { at: '12:00', label: 'Break' },
    { at: '13:00', label: 'Meetings and demos' },
    { at: '14:00', label: 'Client delivery' },
    { at: '16:00', label: 'Marketing, if the day is clear' },
    { at: '17:00', label: 'Close out' },
  ],
};

// ── Pure rules (unit tested) ─────────────────────────────────────────────

/** Day 1 is the start date; the local calendar decides, not elapsed hours. */
export function dayNumber(startDate: string, today: string): number {
  return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000) + 1;
}
export const isWeekend = (day: string) => [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
/** Weekdays after `from` up to and including `to`. */
export function businessDaysBetween(from: string, to: string): number {
  let n = 0;
  for (let d = addDays(from, 1); d <= to; d = addDays(d, 1)) if (!isWeekend(d)) n++;
  return n;
}
/** First contacts still to find for a lane: max(0, cap − contacted today − ready unsent). */
export const laneGap = (cap: number, contactedToday: number, ready: number) => Math.max(0, cap - contactedToday - ready);
/** The cumulative goal for this day: the next milestone at or after it. */
export function targetFor(policy: Policy, day: number) {
  const sorted = [...policy.targets].sort((a, b) => a.day - b.day);
  return sorted.find((t) => t.day >= day) ?? sorted[sorted.length - 1];
}
/** Weekends cover commitments; overdue delivery suggests a delivery day. */
export function suggestMode(day: string, overdueDelivery: number): Mode {
  if (isWeekend(day)) return 'commitments';
  return overdueDelivery > 0 ? 'delivery' : 'sales';
}

export type ItemKind = 'promise' | 'delivery_overdue' | 'delivery_due' | 'routine' | 'call' | 'review' | 'supply';
export const RANK: Record<ItemKind, number> = { promise: 1, delivery_overdue: 2, delivery_due: 3, routine: 4, call: 5, review: 6, supply: 7 };
export interface QueueItem {
  kind: ItemKind; sourceType: string; sourceId: string; title: string; reason: string;
  dueAt: string | null; createdAt: string; href: string; lane?: Lane; deferrable: boolean;
}
/** Promised deadlines, overdue delivery, due work, new leads, then review;
 *  ties by oldest due, then oldest created, then id. */
export function orderQueue(items: QueueItem[]): QueueItem[] {
  const t = (s: string | null) => (s ? Date.parse(s) : Number.POSITIVE_INFINITY);
  return [...items].sort((a, b) => RANK[a.kind] - RANK[b.kind] || t(a.dueAt) - t(b.dueAt) || t(a.createdAt) - t(b.createdAt) || (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0));
}
/** What a mode lets through: delivery days keep promises and due work in
 *  view; weekends keep commitments only. Nothing promised is ever hidden. */
export function allowedIn(mode: Mode, kind: ItemKind) {
  if (mode === 'sales') return true;
  return kind === 'promise' || kind === 'delivery_overdue' || kind === 'delivery_due';
}
/** Routine reminder for unanswered outreach: +3 business days after the
 *  first attempt, a final one at +7, then the sequence closes. */
export function routineDue(firstAttemptDay: string, attempts: number, today: string): 'first' | 'final' | 'closed' | null {
  const bd = businessDaysBetween(firstAttemptDay, today);
  if (attempts >= 3) return 'closed';
  if (attempts === 2) return bd >= 7 ? 'final' : null;
  if (attempts === 1) return bd >= 3 ? 'first' : null;
  return null;
}

// ── Access ───────────────────────────────────────────────────────────────

export const owner = (ctx: Ctx) => requireRole(ctx, 'owner');
function flagOff(): never { throw notFound('sprint'); }

export interface SprintRow { id: string; organization_id: string; owner_membership_id: string; timezone: string; start_date: string; state: 'active' | 'finished'; policy: Policy; policy_version: number; revision: number; recent_keys: string[]; created_at: Date; finished_at: Date | null }
interface DayRow { mode: Mode; mode_reason: string | null; minutes_available: number | null; blocker: string | null; next_action: string | null; closed_at: Date | null; revision: number }

const SPRINT_COLS = `id, organization_id, owner_membership_id, timezone, to_char(start_date,'YYYY-MM-DD') as start_date, state, policy, policy_version, revision, recent_keys, created_at, finished_at`;
async function activeSprint(q: Queryable, m: MembershipRef) {
  return one<SprintRow>(q, `select ${SPRINT_COLS} from ops.owner_sprints where organization_id=$1 and owner_membership_id=$2 and state='active'`, [m.organizationId, m.id]);
}
export async function latestSprint(q: Queryable, m: MembershipRef) {
  return one<SprintRow>(q, `select ${SPRINT_COLS} from ops.owner_sprints where organization_id=$1 and owner_membership_id=$2 order by (state='active') desc, created_at desc limit 1`, [m.organizationId, m.id]);
}

/** Whether the sprint tools (playbook, lanes) show for this person: the
 *  owner, with the flag on. Others get false, not an error. */
export async function status(ctx: Ctx, enabled: boolean) {
  const m = internal(ctx);
  return { enabled: enabled && m.role === 'owner' };
}

// ── Read model ───────────────────────────────────────────────────────────

const LANE_SQL = `(case when c.mode='quick_wins' then 'quick_wins' else 'growth' end)`;
const SUPPRESSED = `exists (select 1 from ops.lie_suppressions s where s.organization_id=o.organization_id and s.lifted_at is null
   and (s.business_id=o.business_id or (s.phone_e164 is not null and s.phone_e164=b.phone_e164) or (s.website_domain is not null and s.website_domain=b.website_domain)))`;

async function readQueue(ctx: Ctx, m: MembershipRef, sprint: SprintRow, today: string) {
  const tz = sprint.timezone;
  const now = ctx.now();
  const dayStart = startOfDay(today, tz), dayEnd = startOfDay(addDays(today, 1), tz);
  const org = m.organizationId;
  const items: QueueItem[] = [];
  const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);

  // 1. Promises: callbacks they asked for, meetings and appointments today.
  const callbacks = await many<{ id: string; opportunity_id: string; reason: string; due_at: Date; created_at: Date; name: string }>(ctx.db,
    `select u.id, u.opportunity_id, u.reason, u.due_at, u.created_at, b.name
       from ops.lie_follow_ups u join ops.lie_opportunities o on o.id=u.opportunity_id join ops.lie_businesses b on b.id=o.business_id
      where u.organization_id=$1 and u.status='open' and u.assigned_to=$2 and u.due_at < $3`, [org, m.id, dayEnd]);
  for (const r of callbacks) items.push({ kind: 'promise', sourceType: 'callback', sourceId: r.id, title: `Call back ${r.name}`, reason: `They asked for a callback: ${r.reason}`, dueAt: iso(r.due_at), createdAt: iso(r.created_at)!, href: `/app/outreach/call/lead/${r.opportunity_id}`, deferrable: false });
  const bookings = await many<{ id: string; opportunity_id: string; starts_at: Date; created_at: Date; name: string }>(ctx.db,
    `select k.id, k.opportunity_id, k.starts_at, k.created_at, b.name
       from ops.lie_bookings k join ops.lie_opportunities o on o.id=k.opportunity_id join ops.lie_businesses b on b.id=o.business_id
      where k.organization_id=$1 and k.appointment_id is null and k.save_status <> 'failed' and k.invite_status not in ('cancelled')
        and k.starts_at >= $2 and k.starts_at < $3 and (o.caller_membership_id is null or o.caller_membership_id=$4)`, [org, dayStart, dayEnd, m.id]);
  for (const r of bookings) items.push({ kind: 'promise', sourceType: 'booking', sourceId: r.id, title: `Meeting with ${r.name}`, reason: 'A meeting you booked is on today’s calendar.', dueAt: iso(r.starts_at), createdAt: iso(r.created_at)!, href: `/app/outreach/call/lead/${r.opportunity_id}`, deferrable: false });
  const appts = await many<{ id: string; starts_at: Date; created_at: Date; name: string }>(ctx.db,
    `select a.id, a.starts_at, a.created_at, c.name from ops.appointments a join ops.clients c on c.id=a.client_id
      where a.organization_id=$1 and a.status in ('requested','reserved','confirmed') and a.starts_at >= $2 and a.starts_at < $3
        and (a.organizer_membership_id is null or a.organizer_membership_id=$4) and not c.is_demo`, [org, dayStart, dayEnd, m.id]);
  for (const r of appts) items.push({ kind: 'promise', sourceType: 'appointment', sourceId: r.id, title: `Appointment with ${r.name}`, reason: 'Booked on the calendar for today.', dueAt: iso(r.starts_at), createdAt: iso(r.created_at)!, href: '/app/overview/calendar', deferrable: false });

  // 2. Delivery: open project tasks due by tonight, yours or unassigned.
  const tasks = await many<{ id: string; title: string; project_id: string; due_at: Date; created_at: Date; name: string }>(ctx.db,
    `select t.id, t.title, t.project_id, t.due_at, t.created_at, c.name from ops.tasks t
       join ops.projects p on p.id=t.project_id join ops.clients c on c.id=t.client_id
      where t.organization_id=$1 and p.status='active' and t.status not in ('done','cancelled') and t.due_at < $2
        and (t.assignee_id is null or (t.assignee_kind='membership' and t.assignee_id=$3)) and not c.is_demo`, [org, dayEnd, m.id]);
  for (const r of tasks) {
    const overdue = new Date(r.due_at).getTime() < now.getTime();
    items.push({ kind: overdue ? 'delivery_overdue' : 'delivery_due', sourceType: 'task', sourceId: r.id, title: r.title, reason: `${overdue ? 'Overdue' : 'Due today'} for ${r.name}.`, dueAt: iso(r.due_at), createdAt: iso(r.created_at)!, href: `/app/projects/${r.project_id}`, deferrable: false });
  }

  // 3. Routine follow-ups: unanswered calls at +3 and +7 business days.
  const unanswered = await many<{ id: string; name: string; first_at: Date; attempts: number; created_at: Date }>(ctx.db,
    `select o.id, b.name, o.created_at, min(a.created_at) as first_at, count(a.id)::int as attempts
       from ops.lie_opportunities o join ops.lie_businesses b on b.id=o.business_id join ops.lie_call_attempts a on a.opportunity_id=o.id
      where o.organization_id=$1 and o.approval_status='approved' and o.status in ('no_answer','voicemail','gatekeeper') and b.phone_e164 is not null
        and (o.caller_membership_id is null or o.caller_membership_id=$2) and not ${SUPPRESSED}
        and not exists (select 1 from ops.lie_follow_ups u where u.opportunity_id=o.id and u.status='open')
      group by o.id, b.name, o.created_at order by min(a.created_at) limit 300`, [org, m.id]);
  let closedSequences = 0;
  for (const r of unanswered) {
    const due = routineDue(localDay(new Date(r.first_at), tz), r.attempts, today);
    if (due === 'closed') { closedSequences++; continue; }
    if (!due) continue;
    items.push({ kind: 'routine', sourceType: 'opportunity', sourceId: r.id, title: `${due === 'final' ? 'Final follow-up' : 'Follow up'} with ${r.name}`, reason: due === 'final' ? 'No answer after 7 business days. One last try, then close it out.' : 'No answer 3 business days ago.', dueAt: null, createdAt: iso(r.first_at)!, href: `/app/outreach/call/lead/${r.id}`, deferrable: true });
  }

  // 4. Lanes: ready unsent leads and first contacts today.
  const ready = await many<{ lane: Lane; n: number }>(ctx.db,
    `select ${LANE_SQL} as lane, count(*)::int as n
       from ops.lie_opportunities o join ops.lie_businesses b on b.id=o.business_id join ops.lie_campaigns c on c.id=o.campaign_id
      where o.organization_id=$1 and o.status='qualified' and o.approval_status='approved' and b.phone_e164 is not null and not ${SUPPRESSED}
        and not exists (select 1 from ops.lie_follow_ups u where u.opportunity_id=o.id and u.status='open')
        and not exists (select 1 from ops.lie_leases l where l.opportunity_id=o.id and l.membership_id<>$2 and l.expires_at > $3)
        and (o.caller_membership_id is null or o.caller_membership_id=$2)
      group by 1`, [org, m.id, now]);
  // A business is credited once, on its first connected conversation.
  const contacted = await many<{ lane: Lane; n: number }>(ctx.db,
    `select lane, count(*)::int as n from (
       select distinct on (o.business_id) o.business_id, ${LANE_SQL} as lane, a.created_at
         from ops.lie_call_attempts a join ops.lie_opportunities o on o.id=a.opportunity_id join ops.lie_campaigns c on c.id=o.campaign_id
        where a.organization_id=$1 and a.reached <> 'nobody'
        order by o.business_id, a.created_at) f
      where f.created_at >= $2 and f.created_at < $3 group by lane`, [org, dayStart, dayEnd]);
  const pending = await one<{ n: number }>(ctx.db, `select count(*)::int as n from ops.lie_opportunities where organization_id=$1 and approval_status='pending_approval'`, [org]);
  const lanes = (['quick_wins', 'growth'] as Lane[]).map((lane) => {
    const cap = sprint.policy.caps[lane];
    const r = ready.find((x) => x.lane === lane)?.n ?? 0;
    const c = contacted.find((x) => x.lane === lane)?.n ?? 0;
    return { lane, cap, ready: r, contactedToday: c, gap: laneGap(cap, c, r), remaining: Math.max(0, cap - c) };
  });
  const label = (l: Lane) => (l === 'quick_wins' ? 'Quick Wins' : 'Growth');
  // Quick Wins blocks come before the Growth block in the day's plan.
  const laneAt = (l: Lane) => new Date(dayStart.getTime() + (l === 'quick_wins' ? 0 : 1000)).toISOString();
  for (const l of lanes) {
    if (l.remaining > 0 && l.ready > 0) {
      items.push({ kind: 'call', sourceType: 'lane', sourceId: l.lane, lane: l.lane, title: `Power Hour · ${label(l.lane)}`, reason: `${l.ready} approved ${l.ready === 1 ? 'lead is' : 'leads are'} ready. ${l.contactedToday} of ${l.cap} first contacts today.`, dueAt: null, createdAt: laneAt(l.lane), href: `/app/outreach/calls?lane=${l.lane}`, deferrable: true });
    }
  }
  const gaps = lanes.filter((l) => l.gap > 0);
  if (gaps.length && (pending?.n ?? 0) > 0) {
    items.push({ kind: 'review', sourceType: 'approvals', sourceId: 'pending', title: 'Approve new leads', reason: `${pending!.n} found ${pending!.n === 1 ? 'lead waits' : 'leads wait'} for review. Existing records come first.`, dueAt: null, createdAt: dayStart.toISOString(), href: '/app/outreach/approve', deferrable: true });
  }
  for (const l of gaps) {
    items.push({ kind: 'supply', sourceType: 'supply', sourceId: l.lane, lane: l.lane, title: `Find ${l.gap} more ${label(l.lane)} ${l.gap === 1 ? 'lead' : 'leads'}`, reason: `Short of today’s ${l.cap}. Use approved sources or add them by hand; paid pulls stay off.`, dueAt: null, createdAt: laneAt(l.lane), href: '/app/outreach/find', deferrable: true });
  }
  return { items, lanes, pendingApproval: pending?.n ?? 0, closedSequences };
}

async function readMoney(ctx: Ctx, m: MembershipRef, since: Date) {
  const r = await one<{ payments: string | null; refunds: string | null; fees: string | null }>(ctx.db,
    `select sum(amount_minor) filter (where kind='payment')::text as payments,
            sum(abs(amount_minor)) filter (where kind='refund')::text as refunds,
            sum(abs(amount_minor)) filter (where kind='provider_fee')::text as fees
       from ops.ledger_entries where organization_id=$1 and not is_demo and livemode=$2 and currency='usd' and occurred_at >= $3 and occurred_at <= $4`,
    [m.organizationId, ctx.providers.mode === 'live', since, ctx.now()]);
  const payments = Number(r?.payments ?? 0), refunds = Number(r?.refunds ?? 0);
  return { paymentsMinor: payments, refundsMinor: refunds, feesMinor: r?.fees == null ? null : Number(r.fees), netMinor: payments - refunds, livemode: ctx.providers.mode === 'live' };
}

export async function today(ctx: Ctx, enabled: boolean) {
  const m = owner(ctx);
  if (!enabled) return { enabled: false as const };
  const sprint = await latestSprint(ctx.db, m);
  const now = ctx.now();
  const tz = sprint?.timezone ?? SPRINT_TZ;
  const localDate = localDay(now, tz);
  const policy = sprint?.policy ?? DEFAULT_POLICY;
  if (!sprint) return { enabled: true as const, sprint: null, localDate, timezone: tz, policy, at: now.toISOString() };
  const n = dayNumber(sprint.start_date, localDate);
  const frozen = sprint.state === 'finished' || n > SPRINT_DAYS;
  const day = await one<DayRow>(ctx.db, `select mode, mode_reason, minutes_available, blocker, next_action, closed_at, revision from ops.owner_sprint_days where sprint_id=$1 and local_date=$2`, [sprint.id, localDate]);
  const q = await readQueue(ctx, m, sprint, localDate);
  const deferred = await many<{ source_type: string; source_id: string; defer_until: string; reason: string }>(ctx.db,
    `select source_type, source_id, to_char(defer_until,'YYYY-MM-DD') as defer_until, reason from ops.owner_sprint_events where sprint_id=$1 and action='deferred' and defer_until > $2::date`, [sprint.id, localDate]);
  const isDeferred = (i: QueueItem) => i.deferrable && deferred.some((d) => d.source_type === i.sourceType && d.source_id === i.sourceId);
  const overdueDelivery = q.items.filter((i) => i.kind === 'delivery_overdue').length;
  const suggested = suggestMode(localDate, overdueDelivery);
  const mode: Mode = day?.mode ?? suggested;
  const visible = orderQueue(q.items.filter((i) => !isDeferred(i) && allowedIn(mode, i.kind)));
  const held = q.items.filter((i) => !isDeferred(i) && !allowedIn(mode, i.kind));
  const money = await readMoney(ctx, m, startOfDay(sprint.start_date, tz));
  const blockers: string[] = [];
  if (day?.blocker) blockers.push(day.blocker);
  for (const l of q.lanes) if (l.gap > 0 && mode === 'sales') blockers.push(`${l.lane === 'quick_wins' ? 'Quick Wins' : 'Growth'} is ${l.gap} ${l.gap === 1 ? 'lead' : 'leads'} short of today’s ${l.cap}.`);
  return {
    enabled: true as const,
    at: now.toISOString(),
    timezone: tz,
    localDate,
    weekend: isWeekend(localDate),
    policy: sprint.policy,
    sprint: { id: sprint.id, startDate: sprint.start_date, state: sprint.state, revision: sprint.revision, policyVersion: sprint.policy_version, day: n, days: SPRINT_DAYS, frozen },
    day: {
      mode, suggestedMode: suggested, modeReason: day?.mode_reason ?? null, minutesAvailable: day?.minutes_available ?? null,
      blocker: day?.blocker ?? null, nextAction: day?.next_action ?? null, closedAt: day?.closed_at ? new Date(day.closed_at).toISOString() : null,
    },
    money: { ...money, firstCashMinor: sprint.policy.firstCashMinor, target: targetFor(sprint.policy, Math.min(n, SPRINT_DAYS)), personalMonthlyMinor: sprint.policy.personalMonthlyMinor },
    lanes: q.lanes,
    counts: {
      promises: q.items.filter((i) => i.kind === 'promise').length,
      deliveryOverdue: overdueDelivery,
      deliveryDue: q.items.filter((i) => i.kind === 'delivery_due').length,
      routine: Math.min(q.items.filter((i) => i.kind === 'routine').length, sprint.policy.caps.routine),
      pendingApproval: q.pendingApproval,
      closedSequences: q.closedSequences,
      held: held.length,
      deferred: deferred.length,
    },
    next: frozen ? null : visible[0] ?? null,
    queue: frozen ? [] : capRoutine(visible, sprint.policy.caps.routine).slice(0, 12),
    blockers,
  };
}
/** Routine reminders are capped; promises and due work never are. */
function capRoutine(items: QueueItem[], cap: number) {
  let n = 0;
  return items.filter((i) => i.kind !== 'routine' || ++n <= cap);
}

// ── Changes: owner, idempotency key and expected revision ────────────────

interface Change { idempotencyKey: string; expectedRevision: number }
/** Applies `fn` once per idempotency key, bumping the sprint revision; a
 *  stale revision is refused so the other device's change is not lost. */
async function change<T>(ctx: Ctx, i: Change, fn: (c: Queryable, s: SprintRow, m: MembershipRef) => Promise<T>) {
  const m = owner(ctx);
  return tx(ctx.db, async (c) => {
    const s = await one<SprintRow>(c, `select ${SPRINT_COLS} from ops.owner_sprints where organization_id=$1 and owner_membership_id=$2 order by (state='active') desc, created_at desc limit 1 for update`, [m.organizationId, m.id]);
    if (!s) throw notFound('sprint');
    if (s.recent_keys.includes(i.idempotencyKey)) return { replayed: true, revision: s.revision };
    if (s.revision !== i.expectedRevision) throw conflict('stale', 'This sprint changed on another device. Refresh and try again.', { revision: s.revision });
    await fn(c, s, m);
    const keys = [...s.recent_keys, i.idempotencyKey].slice(-50);
    const r = await one<{ revision: number }>(c, `update ops.owner_sprints set revision=revision+1, recent_keys=$2 where id=$1 returning revision`, [s.id, JSON.stringify(keys)]);
    return { replayed: false, revision: r!.revision };
  });
}
const active = (s: SprintRow) => { if (s.state !== 'active') throw conflict('finished', 'This sprint is finished. Its report is frozen.'); };

export async function start(ctx: Ctx, enabled: boolean, i: { idempotencyKey: string }) {
  const m = owner(ctx);
  if (!enabled) flagOff();
  return tx(ctx.db, async (c) => {
    const existing = await activeSprint(c, m);
    if (existing) return { id: existing.id, replayed: true };
    const startDate = localDay(ctx.now(), SPRINT_TZ);
    const ins = await one<{ id: string }>(c,
      `insert into ops.owner_sprints (organization_id, owner_membership_id, timezone, start_date, policy, policy_version, idempotency_key)
       values ($1,$2,$3,$4,$5,$6,$7) on conflict do nothing returning id`,
      [m.organizationId, m.id, SPRINT_TZ, startDate, JSON.stringify(DEFAULT_POLICY), DEFAULT_POLICY.version, i.idempotencyKey]);
    if (!ins) {
      const again = await activeSprint(c, m) ?? await one<{ id: string }>(c, `select id from ops.owner_sprints where organization_id=$1 and idempotency_key=$2`, [m.organizationId, i.idempotencyKey]);
      if (!again) throw conflict('busy', 'Another start is in progress. Refresh.');
      return { id: again.id, replayed: true };
    }
    await audit(c, ctx, { action: 'sprint.started', subjectType: 'owner_sprint', subjectId: ins.id, outcome: 'succeeded', metadata: { startDate, timezone: SPRINT_TZ, policyVersion: DEFAULT_POLICY.version } });
    return { id: ins.id, replayed: false };
  });
}

async function upsertDay(c: Queryable, s: SprintRow, localDate: string, set: Partial<Record<'mode' | 'mode_reason' | 'minutes_available' | 'blocker' | 'next_action' | 'closed_at', unknown>>, fallbackMode: Mode) {
  const cols = Object.keys(set);
  const vals = Object.values(set);
  await c.query(
    `insert into ops.owner_sprint_days (organization_id, sprint_id, local_date, mode${cols.filter((k) => k !== 'mode').map((k) => `, ${k}`).join('')})
     values ($1,$2,$3,$4${cols.filter((k) => k !== 'mode').map((_, n) => `,$${n + 5}`).join('')})
     on conflict (sprint_id, local_date) do update set ${[...cols.map((k) => `${k}=excluded.${k}`), 'revision=ops.owner_sprint_days.revision+1', 'updated_at=now()'].join(', ')}`,
    [s.organization_id, s.id, localDate, (set.mode as Mode | undefined) ?? fallbackMode, ...cols.filter((k) => k !== 'mode').map((k) => vals[cols.indexOf(k)])]);
}
async function currentSuggestion(ctx: Ctx, m: MembershipRef, s: SprintRow, localDate: string) {
  const existing = await one<{ mode: Mode }>(ctx.db, `select mode from ops.owner_sprint_days where sprint_id=$1 and local_date=$2`, [s.id, localDate]);
  if (existing) return existing.mode;
  const q = await readQueue(ctx, m, s, localDate);
  return suggestMode(localDate, q.items.filter((x) => x.kind === 'delivery_overdue').length);
}

export async function setDay(ctx: Ctx, i: Change & { mode?: Mode; reason?: string | null; minutesAvailable?: number | null; blocker?: string | null; nextAction?: string | null }) {
  return change(ctx, i, async (c, s, m) => {
    active(s);
    const localDate = localDay(ctx.now(), s.timezone);
    const fallback = await currentSuggestion(ctx, m, s, localDate);
    const set: Record<string, unknown> = {};
    if (i.mode) {
      const q = await readQueue(ctx, m, s, localDate);
      const suggested = suggestMode(localDate, q.items.filter((x) => x.kind === 'delivery_overdue').length);
      if (i.mode !== suggested && !i.reason?.trim()) throw invalid(`Say why you are overriding the suggested ${suggested} day.`);
      set.mode = i.mode; set.mode_reason = i.reason?.trim() || null;
    }
    if (i.minutesAvailable !== undefined) set.minutes_available = i.minutesAvailable;
    if (i.blocker !== undefined) set.blocker = i.blocker?.trim() || null;
    if (i.nextAction !== undefined) set.next_action = i.nextAction?.trim() || null;
    if (!Object.keys(set).length) throw invalid('Nothing to change.');
    await upsertDay(c, s, localDate, set, fallback);
    await audit(c, ctx, { action: 'sprint.day_updated', subjectType: 'owner_sprint', subjectId: s.id, outcome: 'succeeded', metadata: { localDate, ...set } });
  });
}

export async function closeDay(ctx: Ctx, i: Change & { blocker?: string | null; nextAction?: string | null }) {
  return change(ctx, i, async (c, s, m) => {
    active(s);
    const now = ctx.now();
    const localDate = localDay(now, s.timezone);
    const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: s.timezone, hour: 'numeric', hourCycle: 'h23' }).format(now));
    if (hour < 17 && (!i.blocker?.trim() || !i.nextAction?.trim())) throw invalid('Closing before 5 PM needs the blocker and your next action.');
    await upsertDay(c, s, localDate, { closed_at: now, blocker: i.blocker?.trim() || null, next_action: i.nextAction?.trim() || null }, await currentSuggestion(ctx, m, s, localDate));
    await audit(c, ctx, { action: 'sprint.day_closed', subjectType: 'owner_sprint', subjectId: s.id, outcome: 'succeeded', metadata: { localDate, early: hour < 17 } });
  });
}

export async function reopenDay(ctx: Ctx, i: Change) {
  return change(ctx, i, async (c, s) => {
    active(s);
    const localDate = localDay(ctx.now(), s.timezone);
    const r = await c.query(`update ops.owner_sprint_days set closed_at=null, revision=revision+1, updated_at=now() where sprint_id=$1 and local_date=$2 and closed_at is not null`, [s.id, localDate]);
    if (!r.rowCount) throw conflict('not_closed', 'Today is not closed.');
    await audit(c, ctx, { action: 'sprint.day_reopened', subjectType: 'owner_sprint', subjectId: s.id, outcome: 'succeeded', metadata: { localDate } });
  });
}

const DEFERRABLE = ['opportunity', 'lane', 'approvals', 'supply'];
export async function defer(ctx: Ctx, i: Change & { sourceType: string; sourceId: string; reason: string; until: string }) {
  return change(ctx, i, async (c, s, m) => {
    active(s);
    if (!DEFERRABLE.includes(i.sourceType)) throw invalid('Promises and due client work cannot be deferred here. Reschedule them with the client in their own record.');
    const localDate = localDay(ctx.now(), s.timezone);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(i.until) || i.until <= localDate) throw invalid('Pick a date after today.');
    if (!i.reason.trim()) throw invalid('Say why you are deferring it.');
    await c.query(
      `insert into ops.owner_sprint_events (organization_id, sprint_id, source_type, source_id, action, reason, defer_until, actor_membership_id)
       values ($1,$2,$3,$4,'deferred',$5,$6,$7)
       on conflict (sprint_id, source_type, source_id, action) do update set reason=excluded.reason, defer_until=excluded.defer_until, actor_membership_id=excluded.actor_membership_id, updated_at=now()`,
      [s.organization_id, s.id, i.sourceType, i.sourceId, i.reason.trim(), i.until, m.id]);
    await audit(c, ctx, { action: 'sprint.deferred', subjectType: 'owner_sprint', subjectId: s.id, outcome: 'succeeded', metadata: { sourceType: i.sourceType, sourceId: i.sourceId, until: i.until, reason: i.reason.trim() } });
  });
}

export async function setPolicy(ctx: Ctx, i: Change & { caps?: Partial<Policy['caps']>; market?: string; reason: string }) {
  return change(ctx, i, async (c, s) => {
    active(s);
    if (!i.reason.trim()) throw invalid('Say why the plan is changing.');
    const next: Policy = { ...s.policy, market: i.market?.trim() || s.policy.market, caps: { ...s.policy.caps, ...i.caps }, version: s.policy.version + 1 };
    await c.query(`update ops.owner_sprints set policy=$2, policy_version=$3 where id=$1`, [s.id, JSON.stringify(next), next.version]);
    await audit(c, ctx, { action: 'sprint.policy_changed', subjectType: 'owner_sprint', subjectId: s.id, outcome: 'succeeded', metadata: { old: s.policy, new: next, reason: i.reason.trim() } });
  });
}

export async function finish(ctx: Ctx, i: Change & { reason: string }) {
  return change(ctx, i, async (c, s) => {
    active(s);
    if (!i.reason.trim()) throw invalid('Say why you are finishing the sprint.');
    await c.query(`update ops.owner_sprints set state='finished', finished_at=$2 where id=$1`, [s.id, ctx.now()]);
    // The results report freezes now (sprint-results.ts).
    await freeze(ctx, owner(ctx), s, c);
    await audit(c, ctx, { action: 'sprint.finished', subjectType: 'owner_sprint', subjectId: s.id, outcome: 'succeeded', metadata: { reason: i.reason.trim(), day: dayNumber(s.start_date, localDay(ctx.now(), s.timezone)) } });
  });
}
