import type { Ctx } from './context';
import { clientScope, internal } from './authz';
import { invalid } from './errors';
import { many, one } from './db';
import { pendingApprovals } from './approvals';
import { getPreferences, savePreferences } from './lie-discovery';
import { zonedTime } from './scheduling';

// The home dashboard (owner-approved design, Dec 11). One read model, built
// only from recorded data: nothing here is estimated or invented. A metric
// the caller may not see, or that has no basis yet, comes back as null with
// a reason, and the screen shows it as unavailable rather than as zero.

export const DEFAULT_DAILY_CALL_GOAL = 20;

/** Midnight today and on the 1st of this month in the business time zone, as instants. */
function boundaries(now: Date, tz: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(now).filter((p) => p.type !== 'literal').map((p) => [p.type, p.value]));
  const y = Number(parts.year), mo = Number(parts.month), d = Number(parts.day);
  const at = (yy: number, mm: number, dd: number) => zonedTime(yy, mm, dd, 0, tz);
  const prevY = mo === 1 ? y - 1 : y, prevM = mo === 1 ? 12 : mo - 1;
  const daysPrev = new Date(Date.UTC(prevY, prevM, 0)).getUTCDate();
  return {
    today: at(y, mo, d),
    monthStart: at(y, mo, 1),
    prevMonthStart: at(prevY, prevM, 1),
    // Same elapsed span last month, capped at that month's length.
    prevMonthSameDay: new Date(at(prevY, prevM, Math.min(d, daysPrev)).getTime() + (now.getTime() - at(y, mo, d).getTime())),
    nextDay: at(...(() => { const n = new Date(Date.UTC(y, mo - 1, d + 1)); return [n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate()] as [number, number, number]; })()),
  };
}

export async function dailyCallGoal(ctx: Ctx): Promise<number> {
  const prefs = await getPreferences(ctx.db, internal(ctx));
  const g = Number((prefs.prefs as Record<string, unknown>).daily_call_goal);
  return Number.isInteger(g) && g >= 1 && g <= 200 ? g : DEFAULT_DAILY_CALL_GOAL;
}

export async function saveDashboardSettings(ctx: Ctx, s: { dailyCallGoal: number }) {
  const m = internal(ctx);
  if (!Number.isInteger(s.dailyCallGoal) || s.dailyCallGoal < 1 || s.dailyCallGoal > 200) throw invalid('The daily call goal is a whole number from 1 to 200.');
  const cur = await getPreferences(ctx.db, m);
  const r = await savePreferences(ctx, { ...(cur.prefs as Record<string, unknown>), daily_call_goal: s.dailyCallGoal });
  return { dailyCallGoal: s.dailyCallGoal, version: r.version };
}

const APPROVAL_TITLE: Record<string, string> = {
  proposal: 'Review proposal', agreement_send: 'Approve agreement send', countersign: 'Countersign agreement', delivery_release: 'Approve release',
  outreach_send: 'Approve outreach', growth_batch: 'Approve growth drafts', plan: 'Approve plan', capability: 'Approve agent capability', import_apply: 'Approve import',
  manual_onboarding: 'Authorize onboarding', access_grant: 'Approve access', questionnaire_send: 'Approve questionnaire send', document_send: 'Approve document send',
  diagnostic: 'Approve diagnostic', module_version: 'Approve module version', catalog_version: 'Approve catalog version',
  marketing_launch: 'Approve campaign launch request',
};

// A table added by a migration that has not been applied yet (undefined
// table or column). That part of the dashboard reports itself unavailable
// instead of failing the whole screen; any other error still fails.
const MISSING = new Set(['42P01', '42703']);
async function unlessMissing<T>(p: Promise<T>): Promise<T | undefined> {
  try { return await p; } catch (e) { if (MISSING.has((e as { code?: string }).code ?? '')) return undefined; throw e; }
}

type ApptRow = { id: string; starts_at: Date; timezone: string; status: string; client_id: string; client_name: string; discovery: boolean; stage: string | null };
async function todaysAppointments(ctx: Ctx, m: ReturnType<typeof internal>, manager: boolean, b: ReturnType<typeof boundaries>) {
  const q = (discovery: string) => many<ApptRow>(ctx.db, `
        select a.id, a.starts_at, a.timezone, a.status, a.client_id, c.name as client_name, e.stage, ${discovery} as discovery
          from ops.appointments a join ops.clients c on c.id=a.client_id left join ops.engagements e on e.id=a.engagement_id
         where a.organization_id=$1 and a.status in ('reserved','confirmed','completed') and a.starts_at >= $2 and a.starts_at < $3
           and ($4 or a.organizer_membership_id=$5) order by a.starts_at limit 8`, [m.organizationId, b.today, b.nextDay, manager, m.id]);
  // Without the LIE tables, a call is a discovery call only by its stage.
  return (await unlessMissing(q('exists (select 1 from ops.lie_opportunities o where o.appointment_id=a.id)'))) ?? q('false');
}

export async function dashboard(ctx: Ctx) {
  const m = internal(ctx);
  const manager = m.role !== 'staff';
  const tz = ctx.cfg.scheduling.timezone;
  const now = ctx.now();
  const b = boundaries(now, tz);
  const scope = clientScope(m, 'c.id', 2);
  const livemode = ctx.providers.mode === 'live';

  const [clients, leads, calls, goal, revenue, attention, workforce, activity, schedule, projects] = await Promise.all([
    one<{ n: number }>(ctx.db, `select count(*)::int as n from ops.clients c where c.organization_id=$1 and c.status='active' and not c.is_demo and c.archived_at is null and ${scope.sql}`, [m.organizationId, ...scope.params]),
    manager
      ? one<{ open: number; today: number }>(ctx.db, `select count(*) filter (where status='new')::int as open, count(*) filter (where created_at >= $2)::int as today
           from ops.leads where organization_id=$1 and status <> 'duplicate'`, [m.organizationId, b.today])
      : Promise.resolve(null),
    unlessMissing(one<{ n: number }>(ctx.db, `select count(*)::int as n from ops.lie_call_attempts where organization_id=$1 and caller_membership_id=$2 and created_at >= $3`, [m.organizationId, m.id, b.today])),
    unlessMissing(dailyCallGoal(ctx)),
    manager
      ? one<{ cur: string | null; prev: string | null; currencies: string[] }>(ctx.db, `
          select sum(case when kind='payment' then amount_minor when kind='refund' then -abs(amount_minor) else 0 end) filter (where occurred_at >= $2 and occurred_at <= $5)::text as cur,
                 sum(case when kind='payment' then amount_minor when kind='refund' then -abs(amount_minor) else 0 end) filter (where occurred_at >= $3 and occurred_at <= $4)::text as prev,
                 coalesce(array_agg(distinct currency) filter (where occurred_at >= $3), '{}') as currencies
            from ops.ledger_entries where organization_id=$1 and kind in ('payment','refund') and not is_demo and livemode=$6 and currency='usd'`,
          [m.organizationId, b.monthStart, b.prevMonthStart, b.prevMonthSameDay, now, livemode])
      : Promise.resolve(null),
    attentionRows(ctx, m, manager, now),
    many<{ id: string; name: string; status: string; drafting: boolean }>(ctx.db, `
        select ai.id, ai.name, ai.status,
               exists (select 1 from ops.agent_runs r where r.agent_id=ai.id and r.status='proposed' and r.created_at > $2::timestamptz - interval '24 hours') as drafting
          from ops.agent_identities ai where ai.organization_id=$1 and ai.status <> 'revoked'
         order by case ai.status when 'active' then 0 when 'pending' then 1 else 2 end, ai.name limit 6`, [m.organizationId, now]),
    recentActivity(ctx, m, manager),
    todaysAppointments(ctx, m, manager, b),
    many<{ id: string; name: string; client_name: string; total: number; done: number }>(ctx.db, `
        select p.id, p.name, c.name as client_name,
               count(t.id) filter (where t.status <> 'cancelled')::int as total, count(t.id) filter (where t.status='done')::int as done
          from ops.projects p join ops.clients c on c.id=p.client_id left join ops.tasks t on t.project_id=p.id
         where p.organization_id=$1 and p.status='active' and not c.is_demo and ${scope.sql}
         group by p.id, c.name order by max(t.updated_at) desc nulls last, p.created_at desc limit 5`, [m.organizationId, ...scope.params]),
  ]);

  const usd = (minor: string | null) => (minor == null ? 0 : Number(minor));
  const cur = revenue ? usd(revenue.cur) : null;
  const prev = revenue ? usd(revenue.prev) : null;
  return {
    asOf: now.toISOString(),
    timezone: tz,
    mode: ctx.providers.mode,
    metrics: {
      activeClients: { value: clients!.n, href: '/app/outreach/companies' },
      newLeads: leads ? { value: leads.open, today: leads.today, href: '/app/outreach/leads' } : { value: null, reason: 'The lead inbox is for owners and managers.', href: null },
      callsDue: calls && goal != null
        ? { value: Math.max(goal - calls.n, 0), made: calls.n, goal, href: '/app/outreach/calls' }
        : { value: null, made: null, goal: goal ?? DEFAULT_DAILY_CALL_GOAL, href: '/app/outreach/calls', reason: 'Call tracking needs a pending database update.' },
      revenueMtd: revenue
        ? { valueMinor: cur, currency: 'usd', livemode,
            // A change needs a real comparison: last month's same span must have revenue.
            changePct: prev && prev > 0 && cur != null ? Math.round(((cur - prev) / prev) * 1000) / 10 : null,
            href: '/app/billing' }
        : { valueMinor: null, reason: 'Revenue is for owners and managers.', href: null },
    },
    attention,
    workforce: workforce.map((a) => ({ id: a.id, name: a.name, status: a.status === 'active' && a.drafting ? 'drafting' : a.status })),
    activity,
    schedule: schedule.map((s) => ({
      id: s.id, startsAt: s.starts_at, timezone: s.timezone, status: s.status, clientId: s.client_id, clientName: s.client_name,
      title: s.discovery ? 'Discovery call' : s.stage === 'meeting' ? 'Discovery call' : s.stage === 'proposal' ? 'Proposal review' : s.stage ? 'Client meeting' : 'Meeting',
      href: `/app/outreach/client/${s.client_id}`,
    })),
    projects: projects.map((p) => ({ id: p.id, name: p.name, clientName: p.client_name, total: p.total, done: p.done, percent: p.total ? Math.round((p.done / p.total) * 100) : null, href: `/app/projects/${p.id}` })),
  };
}

type Row = { kind: string; icon: 'document' | 'layers' | 'calendar' | 'alert' | 'check'; title: string; subject: string; href: string; at: Date | string | null };

async function attentionRows(ctx: Ctx, m: ReturnType<typeof internal>, manager: boolean, now: Date): Promise<Row[]> {
  const rows: Row[] = [];
  if (manager) {
    const appr = await pendingApprovals(ctx);
    const clientIds = [...new Set(appr.map((a: any) => a.recipient_scope?.client_id).filter(Boolean))];
    const names = new Map((await many<{ id: string; name: string }>(ctx.db, `select id, name from ops.clients where id = any($1::uuid[])`, [clientIds])).map((c) => [c.id, c.name]));
    // Growth batches are decided under Needs you (the CEO block above), not listed twice.
    for (const a of (appr as any[]).filter((x) => x.kind !== 'growth_batch')) {
      rows.push({ kind: `approval:${a.kind}`, icon: a.kind === 'proposal' || a.kind === 'document_send' ? 'document' : a.kind === 'plan' || a.kind === 'diagnostic' ? 'layers' : 'check',
        title: APPROVAL_TITLE[a.kind] ?? `Approve ${String(a.kind).replace(/_/g, ' ')}`, subject: names.get(a.recipient_scope?.client_id) ?? (a.requested_by_name ? `Requested by ${a.requested_by_name}` : 'Approval queue'),
        href: '/app/overview#ov-appr', at: a.requested_at });
    }
  }
  const scope = clientScope(m, 'c.id', 3);
  const onboarding = await many<{ id: string; client_id: string; client_name: string }>(ctx.db, `
      select e.id, e.client_id, c.name as client_name from ops.engagements e join ops.clients c on c.id=e.client_id
       where e.organization_id=$1 and e.stage='onboarding' and e.status='open' and not e.is_demo and $2::boolean and ${scope.sql}
       order by e.updated_at limit 5`, [m.organizationId, true, ...scope.params]);
  for (const o of onboarding) rows.push({ kind: 'onboarding', icon: 'calendar', title: 'Complete onboarding', subject: o.client_name, href: `/app/onboarding`, at: null });
  const overdue = await many<{ id: string; title: string; project_id: string; client_name: string; due_at: Date }>(ctx.db, `
      select t.id, t.title, t.project_id, c.name as client_name, t.due_at from ops.tasks t join ops.clients c on c.id=t.client_id
       where t.assignee_kind='membership' and t.assignee_id=$1 and t.status not in ('done','cancelled') and t.due_at < $2 order by t.due_at limit 5`, [m.id, now]);
  for (const t of overdue) rows.push({ kind: 'task_overdue', icon: 'alert', title: t.title, subject: t.client_name, href: `/app/projects/${t.project_id}`, at: t.due_at });
  return rows.slice(0, 5);
}

async function recentActivity(ctx: Ctx, m: ReturnType<typeof internal>, manager: boolean) {
  const rows = await many<{ kind: string; title: string; subject: string | null; at: Date; href: string | null }>(ctx.db, `
    select * from (
      select 'lead' as kind, 'New lead added' as title, l.business_name as subject, l.created_at as at, '/app/outreach/leads' as href
        from ops.leads l where l.organization_id=$1 and $2 and l.status <> 'duplicate'
      union all
      select 'payment', 'Client payment received', null, le.occurred_at, '/app/billing'
        from ops.ledger_entries le
       where le.organization_id=$1 and $2 and le.kind='payment' and not le.is_demo
      union all
      select 'proposal', 'Proposal ready for review', c.name, a.requested_at, '/app/overview#ov-appr'
        from ops.approvals a left join ops.clients c on c.id = (a.recipient_scope->>'client_id')::uuid
       where a.organization_id=$1 and $2 and a.kind='proposal'
      union all
      select 'agent_run', initcap(replace(r.capability, '_', ' ')) || ' ' || case r.status when 'completed' then 'completed' when 'proposed' then 'drafted' else r.status end, ai.name, r.created_at, null
        from ops.agent_runs r join ops.agent_identities ai on ai.id=r.agent_id
       where r.organization_id=$1 and $2 and r.status in ('completed','proposed')
      union all
      select 'task', 'Task completed: ' || t.title, c.name, t.updated_at, '/app/projects/' || t.project_id
        from ops.tasks t join ops.clients c on c.id=t.client_id
       where t.organization_id=$1 and t.status='done' and ($2 or (t.assignee_kind='membership' and t.assignee_id=$3))
    ) x order by at desc limit 4`, [m.organizationId, manager, m.id]);
  return rows;
}

// The team calendar (MB-2.15): booked calls and meetings over a window of
// days, in the organization's time zone. Same visibility as Today's schedule
// on Overview: owners and managers see every appointment, staff only the ones
// they organize. Requested (unconfirmed) and failed bookings are left out;
// cancelled and no-show ones stay, marked, so a day's history is complete.
type CalRow = { id: string; starts_at: Date; ends_at: Date | null; timezone: string; status: string; client_id: string; client_name: string; stage: string | null; organizer_name: string | null; conference: boolean; discovery: boolean };
export async function calendar(ctx: Ctx, q: { from?: string; days?: number }) {
  const m = internal(ctx);
  const manager = m.role !== 'staff';
  const tz = ctx.cfg.scheduling.timezone;
  const days = q.days ?? 7;
  if (![1, 7, 14, 30].includes(days)) throw invalid('Show 1, 7, 14 or 30 days.');
  let y: number, mo: number, d: number;
  if (q.from) {
    const mm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(q.from);
    if (!mm) throw invalid('The start date is YYYY-MM-DD.');
    [y, mo, d] = [Number(mm[1]), Number(mm[2]), Number(mm[3])];
    const chk = new Date(Date.UTC(y, mo - 1, d));
    if (chk.getUTCFullYear() !== y || chk.getUTCMonth() !== mo - 1 || chk.getUTCDate() !== d) throw invalid('That date does not exist.');
  } else {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(ctx.now()).filter((x) => x.type !== 'literal').map((x) => [x.type, x.value]));
    [y, mo, d] = [Number(p.year), Number(p.month), Number(p.day)];
  }
  const start = zonedTime(y, mo, d, 0, tz);
  const e = new Date(Date.UTC(y, mo - 1, d + days));
  const end = zonedTime(e.getUTCFullYear(), e.getUTCMonth() + 1, e.getUTCDate(), 0, tz);
  const q2 = (discovery: string) => many<CalRow>(ctx.db, `
      select a.id, a.starts_at, a.ends_at, a.timezone, a.status, a.client_id, c.name as client_name, e.stage,
             coalesce(om.display_name, 'Team member') as organizer_name, a.conference_url is not null as conference, ${discovery} as discovery
        from ops.appointments a join ops.clients c on c.id=a.client_id left join ops.engagements e on e.id=a.engagement_id
        left join ops.memberships om on om.id=a.organizer_membership_id
       where a.organization_id=$1 and a.status in ('reserved','confirmed','completed','cancelled','no_show')
         and a.starts_at >= $2 and a.starts_at < $3 and not c.is_demo
         and ($4 or a.organizer_membership_id=$5) order by a.starts_at limit 500`, [m.organizationId, start, end, manager, m.id]);
  const rows = (await unlessMissing(q2('exists (select 1 from ops.lie_opportunities o where o.appointment_id=a.id)'))) ?? await q2('false');
  const iso = (dt: Date) => `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
  const prev = new Date(Date.UTC(y, mo - 1, d - days)), next = e;
  return {
    timezone: tz, from: iso(new Date(Date.UTC(y, mo - 1, d))), days, start, end, prev: iso(prev), next: iso(next), scope: manager ? 'everyone' : 'mine',
    appointments: rows.map((s) => ({
      id: s.id, startsAt: s.starts_at, endsAt: s.ends_at, timezone: s.timezone, status: s.status, clientId: s.client_id, clientName: s.client_name,
      organizer: s.organizer_name, conference: s.conference,
      title: s.discovery || s.stage === 'meeting' ? 'Discovery call' : s.stage === 'proposal' ? 'Proposal review' : s.stage ? 'Client meeting' : 'Meeting',
      href: `/app/outreach/client/${s.client_id}`,
    })),
  };
}
