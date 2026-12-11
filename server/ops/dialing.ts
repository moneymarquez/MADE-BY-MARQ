import type { Queryable } from './db';
import { many, one, tx } from './db';
import type { Ctx, MembershipRef, Role } from './context';
import { internal, requireOwnerStepUp } from './authz';
import { audit } from './audit';
import { ApiError, conflict, invalid, notFound } from './errors';
import { zonedTime } from './scheduling';

// §13 Dialing permissions. Every lead-outreach route that a sales rep can
// reach calls assertDialing(ctx, capability) on the server; hiding a button
// in the browser is only for clarity. The owner edits each person's policy
// with switches (owner + fresh step-up, versioned, audited).
//
// Who is limited:
//   owner    never (every capability, no discount limit in this table)
//   manager  every calling capability, EXCEPT the two commercial ones
//            (send approved proposals, offer authorized discounts), which
//            follow their policy row like anyone else (default off)
//   staff    exactly their policy row; without a row, the BASIC preset
//            below (the five calling capabilities and individually
//            assigned leads; no searches, assignment, proposals, discounts
//            or shared pool)
//   client   never (internal() refuses them before anything else)
// A person whose membership is not active, or whose human onboarding has a
// row that is not yet `active` (role training unfinished), has nothing.

export const CAPABILITIES = [
  { key: 'business_intelligence', column: 'cap_business_intelligence', label: 'Business intelligence', help: 'Website analysis, customer reviews, pain points, proposed solutions and social media intelligence.', sensitive: false },
  { key: 'client_showcase', column: 'cap_client_showcase', label: 'Client showcase', help: 'The customer-facing showcase and genuine, authorized case studies.', sensitive: false },
  { key: 'approved_pitches', column: 'cap_approved_pitches', label: 'Approved pitches', help: 'Saved pitch library and the personalized sales roadmap.', sensitive: false },
  { key: 'book_appointments', column: 'cap_book_appointments', label: 'Book appointments', help: 'Book meetings for themselves, the owner or an authorized closer.', sensitive: false },
  { key: 'log_follow_ups', column: 'cap_log_follow_ups', label: 'Log follow-ups', help: 'Record call outcomes, callbacks and follow-ups.', sensitive: false },
  { key: 'create_lead_searches', column: 'cap_create_lead_searches', label: 'Create lead searches', help: 'Start searches that may use provider budget.', sensitive: true },
  { key: 'assign_leads', column: 'cap_assign_leads', label: 'Assign leads to other representatives', help: 'Move leads and neighborhoods between people.', sensitive: true },
  { key: 'send_proposals', column: 'cap_send_proposals', label: 'Send approved proposals', help: 'Send a proposal the owner already approved. Never edits prices.', sensitive: true },
  { key: 'offer_discounts', column: 'cap_offer_discounts', label: 'Offer authorized discounts', help: 'Offer a discount up to the limit set here.', sensitive: true },
] as const;
export type Capability = (typeof CAPABILITIES)[number]['key'];
export const CAPABILITY_KEYS = CAPABILITIES.map((c) => c.key) as Capability[];

export const SCOPES = [
  { key: 'assigned_leads', column: 'scope_assigned_leads', label: 'Individually assigned leads', sensitive: false },
  { key: 'neighborhoods', column: 'scope_neighborhoods', label: 'Assigned neighborhoods', sensitive: false },
  { key: 'shared_pool', column: 'scope_shared_pool', label: 'Authorized shared lead pool', sensitive: true },
] as const;
export type LeadScope = (typeof SCOPES)[number]['key'];

const COMMERCIAL: Capability[] = ['send_proposals', 'offer_discounts'];

export interface DialingPolicy {
  membershipId: string;
  role: Role;
  /** Where the answer came from. */
  source: 'owner' | 'manager' | 'policy' | 'default' | 'inactive';
  /** Why nothing is allowed, when nothing is. */
  inactiveReason: string | null;
  scopes: Record<LeadScope, boolean>;
  dailyCallGoal: number;
  capabilities: Record<Capability, boolean>;
  /** Whole percent; null = no discount allowed (or, for the owner, no limit here). */
  discountLimitPercent: number | null;
  territories: string[];
  industries: string[];
  campaignIds: string[];
  clientIds: string[];
  version: number;
}

interface PolicyRow {
  scope_assigned_leads: boolean; scope_neighborhoods: boolean; scope_shared_pool: boolean; daily_call_goal: number;
  discount_limit_percent: number | null; territories: string[]; industries: string[]; campaign_ids: string[]; client_ids: string[]; version: number;
  [cap: string]: unknown;
}

export const BASIC_PRESET = {
  scopes: { assigned_leads: true, neighborhoods: false, shared_pool: false } as Record<LeadScope, boolean>,
  capabilities: Object.fromEntries(CAPABILITIES.map((c) => [c.key, !c.sensitive])) as Record<Capability, boolean>,
  dailyCallGoal: 20,
};

const none = (): Record<Capability, boolean> => Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, false])) as Record<Capability, boolean>;
const all = (): Record<Capability, boolean> => Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, true])) as Record<Capability, boolean>;

function fromRow(r: PolicyRow): Pick<DialingPolicy, 'scopes' | 'capabilities' | 'dailyCallGoal' | 'discountLimitPercent' | 'territories' | 'industries' | 'campaignIds' | 'clientIds' | 'version'> {
  return {
    scopes: { assigned_leads: r.scope_assigned_leads, neighborhoods: r.scope_neighborhoods, shared_pool: r.scope_shared_pool },
    capabilities: Object.fromEntries(CAPABILITIES.map((c) => [c.key, Boolean(r[c.column])])) as Record<Capability, boolean>,
    dailyCallGoal: r.daily_call_goal,
    discountLimitPercent: r.cap_offer_discounts ? r.discount_limit_percent : null,
    territories: r.territories, industries: r.industries, campaignIds: r.campaign_ids, clientIds: r.client_ids, version: r.version,
  };
}

/** The effective dialing policy of one membership, read fresh from the
 *  database (call it per request; never cache it in the browser). */
export async function dialingPolicy(db: Queryable, orgId: string, membershipId: string): Promise<DialingPolicy> {
  const r = await one<PolicyRow & { role: Role; status: string; stage: string | null; has_row: boolean }>(db,
    `select m.role, m.status, o.stage, (p.id is not null) as has_row, p.*
       from ops.memberships m
       left join ops.dialing_policies p on p.organization_id=m.organization_id and p.membership_id=m.id
       left join ops.team_onboarding o on o.organization_id=m.organization_id and o.membership_id=m.id
      where m.organization_id=$1 and m.id=$2`, [orgId, membershipId]);
  if (!r) throw notFound('team member');
  const base: DialingPolicy = {
    membershipId, role: r.role, source: 'default', inactiveReason: null,
    scopes: { ...BASIC_PRESET.scopes }, capabilities: { ...BASIC_PRESET.capabilities }, dailyCallGoal: BASIC_PRESET.dailyCallGoal,
    discountLimitPercent: null, territories: [], industries: [], campaignIds: [], clientIds: [], version: 0,
  };
  const own = r.has_row ? fromRow(r) : null;
  if (own) Object.assign(base, own, { source: 'policy' });
  const nothing = (why: string): DialingPolicy => ({ ...base, source: 'inactive', inactiveReason: why, capabilities: none(), scopes: { assigned_leads: false, neighborhoods: false, shared_pool: false }, discountLimitPercent: null });
  if (r.role === 'client') return nothing('Client accounts never dial.');
  if (r.status !== 'active') return nothing(`Membership is ${r.status.replace('_', ' ')}.`);
  if (r.role === 'owner') return { ...base, source: 'owner', capabilities: all(), scopes: { assigned_leads: true, neighborhoods: true, shared_pool: true }, discountLimitPercent: null };
  if (r.stage && r.stage !== 'active') return nothing(r.stage === 'training' ? 'Role training is not finished yet.' : `Onboarding is at the ${r.stage} step.`);
  if (r.role === 'manager') {
    const caps = all();
    for (const k of COMMERCIAL) caps[k] = own ? own.capabilities[k] : false;
    return { ...base, source: 'manager', capabilities: caps, scopes: { assigned_leads: true, neighborhoods: true, shared_pool: true }, discountLimitPercent: caps.offer_discounts ? base.discountLimitPercent : null };
  }
  return base;
}

export interface DialingCheck {
  /** Offer size for `offer_discounts`, whole percent. */
  discountPercent?: number;
  /** The lead source the request touches. */
  scope?: LeadScope;
  territory?: string;
  industry?: string;
  campaignId?: string;
  clientId?: string;
}

const DENIED_TEXT = (label: string) => `Your dialing permissions do not include “${label}”. Ask the owner to switch it on.`;

/** Server guard for lead-outreach routes. Throws 403 (audited) unless the
 *  signed-in member's policy allows `capability` (and, when given, the
 *  discount size, lead scope, territory, industry, campaign and client).
 *  Returns the policy so the route can filter lists by it. */
export async function assertDialing(ctx: Ctx, capability: Capability, check: DialingCheck = {}): Promise<DialingPolicy & { member: MembershipRef }> {
  const m = internal(ctx);
  const p = await dialingPolicy(ctx.db, m.organizationId, m.id);
  const cap = CAPABILITIES.find((c) => c.key === capability);
  if (!cap) throw new Error(`unknown dialing capability ${capability}`);
  const refuse = async (reason: string, message: string): Promise<never> => {
    await audit(ctx.db, ctx, { action: 'dialing.denied', subjectType: 'membership', subjectId: m.id, outcome: 'denied', metadata: { capability, reason, ...(check.scope ? { scope: check.scope } : {}) } });
    throw new ApiError(403, `dialing_${reason}`, message);
  };
  if (!p.capabilities[capability]) await refuse(p.source === 'inactive' ? 'inactive' : 'capability', p.source === 'inactive' ? `Dialing is not available: ${p.inactiveReason}` : DENIED_TEXT(cap.label));
  if (capability === 'offer_discounts' && p.source !== 'owner') {
    const d = check.discountPercent;
    if (d === undefined || !Number.isFinite(d) || d < 0) await refuse('discount_unspecified', 'Say how large the discount is.');
    if ((d as number) > (p.discountLimitPercent ?? 0)) await refuse('discount_limit', `That discount is above your limit of ${p.discountLimitPercent ?? 0}%.`);
  }
  if (p.source === 'policy' || p.source === 'default') {
    if (check.scope && !p.scopes[check.scope]) await refuse('scope', `Your dialing permissions do not include “${SCOPES.find((s) => s.key === check.scope)!.label}”.`);
    const outside = (list: string[], v: string | undefined) => v !== undefined && list.length > 0 && !list.includes(v);
    if (outside(p.territories, check.territory) || outside(p.industries, check.industry) || outside(p.campaignIds, check.campaignId) || outside(p.clientIds, check.clientId)) {
      await refuse('outside_scope', 'That lead is outside the territory, industry, campaign or client you are assigned to.');
    }
  }
  return { ...p, member: m };
}

// ── HTTP handlers ────────────────────────────────────────────────────────

/** Owner and manager read anyone's policy; staff only their own (others 404). */
export async function getPolicy(ctx: Ctx, membershipId: string) {
  const m = internal(ctx);
  if (m.role === 'staff' && m.id !== membershipId) {
    await audit(ctx.db, ctx, { action: 'dialing.view', subjectType: 'membership', subjectId: membershipId, outcome: 'denied', metadata: { reason: 'not_self' } });
    throw notFound('team member');
  }
  const t = await one<{ role: Role }>(ctx.db, `select role from ops.memberships where id=$1 and organization_id=$2 and role <> 'client'`, [membershipId, m.organizationId]);
  if (!t) throw notFound('team member');
  return { policy: await dialingPolicy(ctx.db, m.organizationId, membershipId), catalog: { capabilities: CAPABILITIES.map(({ column: _c, ...c }) => c), scopes: SCOPES.map(({ column: _c, ...s }) => s) }, canEdit: m.role === 'owner' && t.role !== 'owner' };
}

export interface PolicyInput {
  expectedVersion: number;
  scopes: Record<LeadScope, boolean>;
  dailyCallGoal: number;
  capabilities: Record<Capability, boolean>;
  discountLimitPercent: number | null;
  territories: string[];
  industries: string[];
  campaignIds: string[];
  clientIds: string[];
}

/** Owner + fresh step-up. Version-checked (a stale screen cannot overwrite a
 *  newer policy); the audit row lists exactly what changed. */
export async function setPolicy(ctx: Ctx, membershipId: string, i: PolicyInput) {
  if (i.capabilities.offer_discounts && !(i.discountLimitPercent && i.discountLimitPercent > 0)) throw invalid('Set a discount limit above 0% before switching on discounts.');
  if (i.discountLimitPercent !== null && (!Number.isInteger(i.discountLimitPercent) || i.discountLimitPercent < 0 || i.discountLimitPercent > 50)) throw invalid('The discount limit is a whole percent from 0 to 50.');
  return tx(ctx.db, async (c) => {
    const owner = await requireOwnerStepUp(ctx, c, 'dialing.policy_update');
    const t = await one<{ role: Role; status: string }>(c, `select role, status from ops.memberships where id=$1 and organization_id=$2 for update`, [membershipId, owner.organizationId]);
    if (!t || t.role === 'client') throw notFound('team member');
    if (t.role === 'owner') throw invalid('Owners are not limited by dialing permissions.');
    if (t.status === 'offboarded') throw conflict('offboarded', 'This person was offboarded.');
    const before = await dialingPolicy(c, owner.organizationId, membershipId);
    const cur = await one<{ version: number }>(c, `select version from ops.dialing_policies where organization_id=$1 and membership_id=$2 for update`, [owner.organizationId, membershipId]);
    if ((cur?.version ?? 0) !== i.expectedVersion) throw conflict('stale', 'Someone changed these permissions since you opened them. Reload and try again.');
    const caps = CAPABILITIES.map((x) => Boolean(i.capabilities[x.key]));
    const discount = i.capabilities.offer_discounts ? i.discountLimitPercent : null;
    const row = await one<{ version: number }>(c,
      `insert into ops.dialing_policies (organization_id, membership_id, scope_assigned_leads, scope_neighborhoods, scope_shared_pool, daily_call_goal,
              ${CAPABILITIES.map((x) => x.column).join(', ')}, discount_limit_percent, territories, industries, campaign_ids, client_ids, updated_by, version)
       values ($1,$2,$3,$4,$5,$6, ${CAPABILITIES.map((_, n) => `$${7 + n}`).join(', ')}, $16, $17, $18, $19, $20, $21, 1)
       on conflict (organization_id, membership_id) do update set
              scope_assigned_leads=excluded.scope_assigned_leads, scope_neighborhoods=excluded.scope_neighborhoods, scope_shared_pool=excluded.scope_shared_pool,
              daily_call_goal=excluded.daily_call_goal, ${CAPABILITIES.map((x) => `${x.column}=excluded.${x.column}`).join(', ')},
              discount_limit_percent=excluded.discount_limit_percent, territories=excluded.territories, industries=excluded.industries,
              campaign_ids=excluded.campaign_ids, client_ids=excluded.client_ids, updated_by=excluded.updated_by, updated_at=now(),
              version=ops.dialing_policies.version + 1
       returning version`,
      [owner.organizationId, membershipId, i.scopes.assigned_leads, i.scopes.neighborhoods, i.scopes.shared_pool, i.dailyCallGoal, ...caps, discount,
        clean(i.territories), clean(i.industries), i.campaignIds, i.clientIds, owner.id]);
    const after = await dialingPolicy(c, owner.organizationId, membershipId);
    const changed: Record<string, unknown> = {};
    for (const k of CAPABILITY_KEYS) if (before.capabilities[k] !== after.capabilities[k] || before.source !== 'policy') changed[k] = i.capabilities[k];
    for (const s of SCOPES) if (before.scopes[s.key] !== i.scopes[s.key]) changed[`scope_${s.key}`] = i.scopes[s.key];
    if (before.dailyCallGoal !== i.dailyCallGoal) changed.daily_call_goal = i.dailyCallGoal;
    if (before.discountLimitPercent !== discount) changed.discount_limit_percent = discount;
    await audit(c, ctx, { action: 'dialing.policy_update', subjectType: 'membership', subjectId: membershipId, version: row!.version, outcome: 'succeeded',
      metadata: { changed, territories: i.territories.length, industries: i.industries.length, campaigns: i.campaignIds.length, clients: i.clientIds.length } });
    return { policy: after };
  });
}

const clean = (xs: string[]) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))].slice(0, 50);

// ── Sales rep home (scoped to the signed-in rep) ─────────────────────────

const MISSING = new Set(['42P01', '42703']);
async function orNull<T>(p: Promise<T>): Promise<T | null> {
  try { return await p; } catch (e) { if (MISSING.has((e as { code?: string }).code ?? '')) return null; throw e; }
}

function dayStart(now: Date, tz: string, offsetDays = 0): Date {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(now).filter((p) => p.type !== 'literal').map((p) => [p.type, p.value]));
  const d = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + offsetDays));
  return zonedTime(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 0, tz);
}

const validTz = (tz: unknown): tz is string => {
  if (typeof tz !== 'string' || !tz) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
};

/** GET /api/team/sales-home: the signed-in rep's own numbers only. Every
 *  count comes from recorded calls, follow-ups and bookings; a part whose
 *  tables are missing comes back null with a reason. */
export async function salesHome(ctx: Ctx) {
  const m = internal(ctx);
  const policy = await dialingPolicy(ctx.db, m.organizationId, m.id);
  const ob = await one<{ profile: { timezone?: string; preferredName?: string } }>(ctx.db, `select profile from ops.team_onboarding where organization_id=$1 and membership_id=$2`, [m.organizationId, m.id]);
  const tz = validTz(ob?.profile?.timezone) ? ob!.profile.timezone! : ctx.cfg.scheduling.timezone;
  const now = ctx.now();
  const today = dayStart(now, tz), tomorrow = dayStart(now, tz, 1);
  // Owner-set goal for limited reps; otherwise the person's own saved goal.
  let goal = policy.dailyCallGoal;
  if (policy.source === 'owner' || policy.source === 'manager' || policy.source === 'default') {
    const pref = await orNull(one<{ prefs: { daily_call_goal?: unknown } }>(ctx.db, `select prefs from ops.lie_preferences where organization_id=$1 and membership_id=$2 order by version desc limit 1`, [m.organizationId, m.id]));
    const g = Number(pref?.prefs?.daily_call_goal);
    if (Number.isInteger(g) && g >= 1 && g <= 500) goal = g;
  }
  const weeks = 8;
  const weekStart = dayStart(now, tz, -7 * (weeks - 1) - ((new Date(today.getTime() + 12 * 3600_000).getUTCDay() + 6) % 7));
  const [calls, follow, appts, weekly, next] = await Promise.all([
    orNull(one<{ n: number }>(ctx.db, `select count(*)::int n from ops.lie_call_attempts where organization_id=$1 and caller_membership_id=$2 and created_at >= $3 and created_at < $4`, [m.organizationId, m.id, today, tomorrow])),
    orNull(one<{ overdue: number; today: number; upcoming: number }>(ctx.db,
      `select count(*) filter (where due_at < $3)::int overdue, count(*) filter (where due_at >= $3 and due_at < $4)::int today, count(*) filter (where due_at >= $4)::int upcoming
         from ops.lie_follow_ups where organization_id=$1 and assigned_to=$2 and status='open'`, [m.organizationId, m.id, now, tomorrow])),
    orNull(one<{ n: number }>(ctx.db,
      `select count(*)::int n from ops.lie_bookings b join ops.lie_opportunities o on o.organization_id=b.organization_id and o.id=b.opportunity_id
        where b.organization_id=$1 and o.caller_membership_id=$2 and b.starts_at >= $3 and b.invite_status <> 'cancelled'`, [m.organizationId, m.id, now])),
    orNull(many<{ week: Date; n: number }>(ctx.db,
      `select date_trunc('week', b.created_at at time zone $4) as week, count(*)::int n
         from ops.lie_bookings b join ops.lie_opportunities o on o.organization_id=b.organization_id and o.id=b.opportunity_id
        where b.organization_id=$1 and o.caller_membership_id=$2 and b.created_at >= $3 group by 1 order by 1`, [m.organizationId, m.id, weekStart, tz])),
    orNull(many<{ id: string; starts_at: Date; business: string }>(ctx.db,
      `select b.id, b.starts_at, bz.name as business from ops.lie_bookings b
         join ops.lie_opportunities o on o.organization_id=b.organization_id and o.id=b.opportunity_id
         join ops.lie_businesses bz on bz.organization_id=o.organization_id and bz.id=o.business_id
        where b.organization_id=$1 and o.caller_membership_id=$2 and b.starts_at >= $3 and b.invite_status <> 'cancelled' order by b.starts_at limit 5`, [m.organizationId, m.id, now])),
  ]);
  const byWeek = new Map((weekly ?? []).map((w) => [new Date(w.week).toISOString().slice(0, 10), w.n]));
  const series = Array.from({ length: weeks }, (_, k) => {
    const d = new Date(weekStart.getTime() + (k * 7 + 0.5) * 86_400_000);
    const key = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString().slice(0, 10);
    return { weekOf: key, meetings: byWeek.get(key) ?? 0 };
  });
  const missing = 'Call tracking needs a pending database update.';
  return {
    name: ob?.profile?.preferredName || m.displayName || m.email.split('@')[0],
    timezone: tz,
    policy: { source: policy.source, inactiveReason: policy.inactiveReason, capabilities: policy.capabilities, scopes: policy.scopes },
    goal: { value: goal, made: calls?.n ?? null, reason: calls ? null : missing },
    followUps: follow ?? null,
    appointments: appts ? { upcoming: appts.n, next: (next ?? []).map((x) => ({ id: x.id, startsAt: x.starts_at, business: x.business })) } : null,
    weeklyMeetings: weekly ? series : null,
    reason: weekly ? null : missing,
  };
}

/** Per-rep sales bars for the Team page (owner and manager; staff only
 *  themselves). Last `days` days of recorded calls, conversations,
 *  interested outcomes and meetings booked. */
export async function salesBars(ctx: Ctx, days = 30) {
  const m = internal(ctx);
  const since = new Date(ctx.now().getTime() - days * 86_400_000);
  const self = m.role === 'staff' ? m.id : null;
  const rows = await orNull(many<{ membership_id: string; calls: number; conversations: number; interested: number; meetings: number }>(ctx.db,
    `with a as (
        select caller_membership_id as membership_id, count(*)::int calls,
               count(*) filter (where reached in ('owner','other'))::int conversations,
               count(*) filter (where outcome='interested')::int interested
          from ops.lie_call_attempts where organization_id=$1 and created_at >= $2 and ($3::uuid is null or caller_membership_id=$3) group by 1),
     b as (
        select o.caller_membership_id as membership_id, count(*)::int meetings
          from ops.lie_bookings bk join ops.lie_opportunities o on o.organization_id=bk.organization_id and o.id=bk.opportunity_id
         where bk.organization_id=$1 and bk.created_at >= $2 and o.caller_membership_id is not null and ($3::uuid is null or o.caller_membership_id=$3) group by 1)
     select coalesce(a.membership_id, b.membership_id) as membership_id, coalesce(a.calls,0) calls, coalesce(a.conversations,0) conversations,
            coalesce(a.interested,0) interested, coalesce(b.meetings,0) meetings
       from a full join b on a.membership_id=b.membership_id`, [m.organizationId, since, self]));
  return { days, since, reps: rows, reason: rows ? null : 'Call tracking needs a pending database update.' };
}
