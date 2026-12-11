import type { Ctx, MembershipRef } from './context';
import { many, one, tx } from './db';
import { internal, requireRole } from './authz';
import { audit } from './audit';
import { conflict, invalid, notFound } from './errors';
import { normalizeEmail } from './crypto';
import { zonedTime } from './scheduling';
import { dailyCallGoal } from './dashboard';
import { assertNotLeasedByOther, eligible, ensurePitchTemplates, recordOutcome, saveInterest } from './lie-calls';
import { book, saveProspect } from './lie-booking';
import { rebuildProfile } from './lie-presales';
import { formatPhone, normalizePhone } from './lie-model';

// Outreach workspace read models and actions (master brief §4–§5): the
// Outreach home, the six lead generation channel dashboards, campaign
// coverage for the Find leads map, the Lead Pool with custom
// neighborhoods, and "Meeting booked" through the existing booking path.
// Every number comes from saved rows; a channel without a connected
// source says so instead of showing zero. Nothing here sends or spends.

const manager = (m: MembershipRef) => m.role === 'owner' || m.role === 'manager';

/** Midnight today in the business time zone. */
function todayStart(now: Date, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now)
    .filter((x) => x.type !== 'literal').map((x) => [x.type, Number(x.value)]));
  return zonedTime(p.year, p.month, p.day, 0, tz);
}

export async function goalProgress(ctx: Ctx) {
  const m = internal(ctx);
  const [goal, made] = await Promise.all([
    dailyCallGoal(ctx),
    one<{ n: number }>(ctx.db, `select count(*)::int as n from ops.lie_call_attempts where organization_id=$1 and caller_membership_id=$2 and created_at >= $3`,
      [m.organizationId, m.id, todayStart(ctx.now(), ctx.cfg.scheduling.timezone)]),
  ]);
  return { goal, made: made!.n, remaining: Math.max(goal - made!.n, 0), timezone: ctx.cfg.scheduling.timezone };
}

// ── Channels ────────────────────────────────────────────────────────────
export const CHANNELS = ['business_prospecting', 'paid_advertising', 'website_inquiries', 'recruitment', 'referrals', 'organic_marketing'] as const;
export type ChannelKey = (typeof CHANNELS)[number];
const WEBSITE_SOURCES = ['website_audit', 'website_booking', 'website_quiz'];

const NOT_CONNECTED: Record<'paid_advertising' | 'organic_marketing', { title: string; provider: string; metrics: Array<[string, string]>; sections: string[]; setup: string[] }> = {
  paid_advertising: {
    title: 'Paid advertising', provider: 'Meta Ads or Google Ads',
    metrics: [['spend', 'Spend'], ['leads', 'Leads'], ['cpl', 'Cost per lead'], ['revenue', 'Attributed revenue']],
    sections: ['Campaigns', 'Create advertisement', 'Creative library', 'Audience targeting', 'Budget & performance'],
    setup: [
      'Create (or pick) the Made by Marq ad account in Meta Business Manager and/or Google Ads. Keep it separate from every client account.',
      'Create a read-only reporting credential: a Meta system user with ads_read, or a Google Ads API developer token with a read-only OAuth client.',
      'Store the credential in the ops secret store (never in source or chat) and record it as an owner task with the account IDs.',
      'Ask the build team to enable the ads reporting connector behind its flag. Spend, leads, cost per lead and attributed revenue then fill from the provider; nothing creates or changes ads or budgets without owner approval.',
    ],
  },
  organic_marketing: {
    title: 'Organic marketing', provider: 'a social and search analytics source',
    metrics: [['posts', 'Posts published'], ['reach', 'Reach'], ['leads', 'Leads'], ['revenue', 'Attributed revenue']],
    sections: ['Content calendar', 'Social media', 'SEO', 'Creative'],
    setup: [
      'Connect the Made by Marq social accounts (Instagram, Facebook, LinkedIn, TikTok, YouTube) with read-only insights access.',
      'Verify the madebymarquez.com property in Google Search Console and grant read access to the ops service account.',
      'Store the credentials in the ops secret store and record the account list as an owner task.',
      'Enable the organic reporting connector behind its flag. Scheduling or publishing posts stays owner-approved and off by default.',
    ],
  },
};

const periodOf = (now: Date, days: number) => ({ days, from: new Date(now.getTime() - days * 86_400_000), to: now });
const denyNote = 'Channel numbers are for owners and managers.';

export async function home(ctx: Ctx) {
  const m = internal(ctx);
  const now = ctx.now();
  const mgr = manager(m);
  const [goal, queue, followUps, pool, pitches, runs, session] = await Promise.all([
    goalProgress(ctx),
    eligible(ctx, { limit: 300 }) as Promise<unknown[]>,
    one<{ due: number }>(ctx.db, `select count(*) filter (where due_at < $3)::int as due from ops.lie_follow_ups where organization_id=$1 and status='open' and ($2::uuid is null or assigned_to=$2)`,
      [m.organizationId, mgr ? null : m.id, new Date(todayStart(now, ctx.cfg.scheduling.timezone).getTime() + 86_400_000)]),
    one<{ n: number }>(ctx.db, `select count(*)::int as n from ops.lie_opportunities where organization_id=$1 and status not in ('do_not_contact','won','lost') and ($2 or caller_membership_id is null or caller_membership_id=$3)`, [m.organizationId, mgr, m.id]),
    one<{ n: number }>(ctx.db, `select count(*)::int as n from ops.lie_pitch_templates where organization_id=$1 and archived_at is null and (kind='base' or owner_membership_id=$2 or $3)`, [m.organizationId, m.id, mgr]),
    one<{ n: number }>(ctx.db, `select count(*)::int as n from ops.lie_runs where organization_id=$1 and status in ('queued','running','paused')`, [m.organizationId]),
    one<{ id: string; position: number; total: number }>(ctx.db, `select id, position, cardinality(opportunity_ids) as total from ops.lie_call_sessions where organization_id=$1 and caller_membership_id=$2 and status='open' order by updated_at desc limit 1`, [m.organizationId, m.id]),
  ]);
  const channels: Record<ChannelKey, { count: number | null; unit: string | null; connected: boolean; reason?: string }> = {
    business_prospecting: { count: null, unit: 'drafts', connected: true, reason: mgr ? undefined : denyNote },
    paid_advertising: { count: null, unit: null, connected: false, reason: 'Not connected' },
    website_inquiries: { count: null, unit: 'new', connected: true, reason: mgr ? undefined : denyNote },
    recruitment: { count: null, unit: 'pending', connected: true, reason: mgr ? undefined : denyNote },
    referrals: { count: null, unit: 'new', connected: true, reason: mgr ? undefined : denyNote },
    organic_marketing: { count: null, unit: null, connected: false, reason: 'Not connected' },
  };
  if (mgr) {
    const c = (await one<{ drafts: number; inquiries: number; referrals: number; pending: number }>(ctx.db, `
      select (select count(*)::int from ops.deliveries where organization_id=$1 and kind='outreach' and status='draft') as drafts,
             (select count(*)::int from ops.leads where organization_id=$1 and source = any($2) and status='new' and not is_demo) as inquiries,
             (select count(*)::int from ops.leads where organization_id=$1 and source='referral' and status='new' and not is_demo) as referrals,
             (select count(*)::int from ops.invitations where organization_id=$1 and role<>'client' and claimed_at is null and revoked_at is null and expires_at > $3)
               + (select count(*)::int from ops.memberships where organization_id=$1 and role<>'client' and status='review_requested') as pending`,
      [m.organizationId, WEBSITE_SOURCES, now]))!;
    channels.business_prospecting.count = c.drafts;
    channels.website_inquiries.count = c.inquiries;
    channels.referrals.count = c.referrals;
    channels.recruitment.count = c.pending;
  }
  return {
    goal,
    workspace: { queue: queue.length, queue_capped: queue.length >= 300, follow_ups_due: followUps!.due, pool: pool!.n, pitches: pitches!.n, active_searches: runs!.n },
    session: session ? { id: session.id, position: Math.min(session.position + 1, session.total), total: session.total } : null,
    channels,
  };
}

export async function channel(ctx: Ctx, key: ChannelKey, days: 7 | 30 | 90) {
  const m = internal(ctx);
  const period = periodOf(ctx.now(), days);
  if (key === 'paid_advertising' || key === 'organic_marketing') {
    const nc = NOT_CONNECTED[key];
    return {
      key, title: nc.title, period, connected: false,
      metrics: nc.metrics.map(([k, label]) => ({ key: k, label, value: null, reason: `Not available — connect ${nc.provider}` })),
      sections: nc.sections.map((label) => ({ label, state: 'not_connected' })),
      setup: nc.setup,
      notes: ['Made by Marq acquisition is tracked apart from client campaigns, budgets and accounts.', 'No ad, post, budget or audience changes happen from this screen.'],
      rows: [], breakdown: [],
    };
  }
  // The other four read CRM records only owners and managers see.
  requireRole(ctx, 'owner', 'manager');
  const p = [m.organizationId, period.from, period.to];
  if (key === 'business_prospecting') {
    const [by, rows, calls] = await Promise.all([
      many<{ label: string; n: number }>(ctx.db, `select status as label, count(*)::int as n from ops.deliveries where organization_id=$1 and kind='outreach' and created_at >= $2 and created_at < $3 group by 1 order by 2 desc`, p),
      many(ctx.db, `select d.id, c.name as company, d.status, d.payload->>'subject' as subject, d.created_at from ops.deliveries d join ops.clients c on c.id=d.client_id
                     where d.organization_id=$1 and d.kind='outreach' and d.created_at >= $2 and d.created_at < $3 order by d.created_at desc limit 25`, p),
      one<{ attempts: number; conversations: number; interested: number }>(ctx.db, `select count(*)::int as attempts, count(*) filter (where reached='owner')::int as conversations,
              count(*) filter (where outcome in ('interested','meeting_booked'))::int as interested from ops.lie_call_attempts where organization_id=$1 and created_at >= $2 and created_at < $3`, p),
    ]);
    const n = (s: string) => by.find((b) => b.label === s)?.n ?? 0;
    return {
      key, title: 'Business prospecting', period, connected: true,
      metrics: [
        { key: 'drafted', label: 'Outreach drafted', value: by.reduce((a, b) => a + b.n, 0) },
        { key: 'approved_sent', label: 'Approved and sent', value: n('sent') + n('provider_confirmed') },
        { key: 'calls', label: 'Calls made', value: calls!.attempts },
        { key: 'conversations', label: 'Owner conversations', value: calls!.conversations },
      ],
      breakdown: by, rows,
      sections: [{ label: 'Email outreach', state: 'drafts_need_owner_approval' }, { label: 'Direct messages', state: 'not_connected' }, { label: 'Local networking', state: 'manual' }, { label: 'Outreach campaigns', state: 'drafts_need_owner_approval' }],
      notes: ['Business search runs from Find leads; this channel tracks direct messages and email drafted to known prospects. Every send needs owner approval and the email flag.', 'Direct-message responses are not connected yet.'],
      setup: [],
    };
  }
  if (key === 'website_inquiries') {
    const [by, rows, appts] = await Promise.all([
      many<{ label: string; n: number }>(ctx.db, `select source||':'||status as label, count(*)::int as n from ops.leads where organization_id=$1 and source = any($4) and not is_demo and received_at >= $2 and received_at < $3 group by 1 order by 2 desc`, [...p, WEBSITE_SOURCES]),
      many(ctx.db, `select id, business_name, source, status, received_at from ops.leads where organization_id=$1 and source = any($4) and not is_demo and received_at >= $2 and received_at < $3 order by received_at desc limit 25`, [...p, WEBSITE_SOURCES]),
      one<{ n: number }>(ctx.db, `select count(distinct a.id)::int as n from ops.appointments a join ops.leads l on l.engagement_id=a.engagement_id
                                   where l.organization_id=$1 and l.source = any($4) and a.created_at >= $2 and a.created_at < $3 and a.status in ('reserved','confirmed','completed')`, [...p, WEBSITE_SOURCES]),
    ]);
    const total = by.reduce((a, b) => a + b.n, 0);
    const converted = by.filter((b) => b.label.endsWith(':converted')).reduce((a, b) => a + b.n, 0);
    return {
      key, title: 'Website inquiries', period, connected: true,
      metrics: [
        { key: 'inquiries', label: 'Inquiries', value: total },
        { key: 'new', label: 'Waiting for review', value: by.filter((b) => b.label.endsWith(':new')).reduce((a, b) => a + b.n, 0) },
        { key: 'appointments', label: 'Appointments booked', value: appts!.n },
        { key: 'converted', label: 'Converted to clients', value: converted, of: total },
      ],
      breakdown: by, rows, sections: [], setup: [],
      notes: ['Counts come from the website audit, quiz and booking forms received in this period.'],
    };
  }
  if (key === 'referrals') {
    const [by, rows, partners] = await Promise.all([
      many<{ label: string; n: number }>(ctx.db, `select status as label, count(*)::int as n from ops.leads where organization_id=$1 and source='referral' and not is_demo and received_at >= $2 and received_at < $3 group by 1 order by 2 desc`, p),
      many(ctx.db, `select id, business_name, source, status, received_at from ops.leads where organization_id=$1 and source='referral' and not is_demo and received_at >= $2 and received_at < $3 order by received_at desc limit 25`, p),
      one<{ n: number; credited: number }>(ctx.db, `select (select count(*)::int from ops.referral_partners where organization_id=$1 and status='active') as n,
              (select count(*)::int from ops.referral_attributions where organization_id=$1 and partner_id is not null and voided_at is null and attributed_at >= $2 and attributed_at < $3) as credited`, p),
    ]);
    return {
      key, title: 'Referrals', period, connected: true,
      metrics: [
        { key: 'referrals', label: 'Referral leads', value: by.reduce((a, b) => a + b.n, 0) },
        { key: 'converted', label: 'Converted', value: by.find((b) => b.label === 'converted')?.n ?? 0 },
        { key: 'partners', label: 'Active referral partners', value: partners!.n },
        { key: 'attributed', label: 'Leads and clients credited to a partner', value: partners!.credited },
      ],
      breakdown: by, rows, sections: [{ label: 'Partners and commissions', state: 'below' }, { label: 'Referral links', state: 'not_tracked' }], setup: [],
      notes: ['Leads entered with the source "referral" (manual entry or import).', 'Commission rules, earned commission and payout records are owner only (below). Referral links are not tracked: credit a lead or client to a partner instead.'],
    };
  }
  // recruitment
  const [inv, review, pipe] = await Promise.all([
    one<{ sent: number; open: number; joined: number }>(ctx.db, `select count(*)::int as sent, count(*) filter (where claimed_at is null and revoked_at is null and expires_at > $3)::int as open,
             count(*) filter (where claimed_at is not null)::int as joined from ops.invitations where organization_id=$1 and role<>'client' and created_at >= $2`, [m.organizationId, period.from, period.to]),
    many(ctx.db, `select id, coalesce(display_name, split_part(email,'@',1)) as name, role, status, created_at from ops.memberships where organization_id=$1 and role<>'client' and status='review_requested' order by created_at desc limit 25`, [m.organizationId]),
    one<{ applied: number; interviews: number }>(ctx.db, `select (select count(*)::int from ops.recruitment_candidates where organization_id=$1 and applied_at >= $2 and applied_at < $3) as applied,
             (select count(*)::int from ops.recruitment_interviews where organization_id=$1 and scheduled_at >= $2 and scheduled_at < $3 and status <> 'cancelled') as interviews`, [m.organizationId, period.from, period.to]),
  ]);
  return {
    key, title: 'Recruitment', period, connected: true,
    metrics: [
      { key: 'invited', label: 'Invitations sent', value: inv!.sent },
      { key: 'open', label: 'Invitations open', value: inv!.open },
      { key: 'joined', label: 'Joined', value: inv!.joined },
      { key: 'review', label: 'Waiting for owner review', value: review.length },
      { key: 'applied', label: 'Candidates applied', value: pipe!.applied },
      { key: 'interviews', label: 'Interviews scheduled', value: pipe!.interviews },
    ],
    breakdown: [], rows: review, sections: [{ label: 'Applicants and interviews', state: 'below' }, { label: 'Hiring into Team', state: 'team' }], setup: [],
    notes: ['Recruitment is measured apart from client acquisition. Candidates and interviews are recorded below; a hired candidate joins through a Team invitation. No calendar invitation is sent from here.'],
  };
}

// ── Coverage for the Find leads map ─────────────────────────────────────
const LIVE_RUN = `('queued','running','paused')`;
const OPEN = ['qualified', 'held', 'in_session', 'no_answer', 'voicemail', 'gatekeeper'];

/** Per county of one state: untouched (no leads, no search), working
 *  (a search is running or leads are still open), worked (every lead
 *  found for the campaign has been called or closed and nothing is
 *  running). A state is never shown as worked as a whole. */
export async function coverage(ctx: Ctx, f: { state?: string; campaignId?: string }) {
  const m = internal(ctx);
  if (!f.state) {
    const rows = await many<{ state: string; leads: number; live: number }>(ctx.db, `
      select s.state, coalesce(sum(s.leads),0)::int as leads, coalesce(sum(s.live),0)::int as live from (
        select b.state, count(*)::int as leads, 0 as live from ops.lie_opportunities o join ops.lie_businesses b on b.id=o.business_id where o.organization_id=$1 and ($2::uuid is null or o.campaign_id=$2) and b.state is not null group by 1
        union all
        select c.state, 0, count(*)::int from ops.lie_runs r join ops.lie_campaigns c on c.id=r.campaign_id where r.organization_id=$1 and r.status in ${LIVE_RUN} and ($2::uuid is null or c.id=$2) group by 1) s group by 1`,
      [m.organizationId, f.campaignId ?? null]);
    return { states: rows.map((r) => ({ state: r.state, status: r.leads || r.live ? 'working' : 'untouched', leads: r.leads })) };
  }
  const [rows, runs, campaigns] = await Promise.all([
    many<{ county: string; total: number; attempted: number; open: number }>(ctx.db, `
      select b.hq_county as county, count(*)::int as total, count(*) filter (where o.last_attempt_at is not null)::int as attempted,
             count(*) filter (where o.status = any($4))::int as open
        from ops.lie_opportunities o join ops.lie_businesses b on b.id=o.business_id
       where o.organization_id=$1 and b.state=$2 and ($3::uuid is null or o.campaign_id=$3) and b.hq_county is not null group by 1`,
      [m.organizationId, f.state, f.campaignId ?? null, OPEN]),
    many<{ counties: string[] }>(ctx.db, `select c.counties from ops.lie_runs r join ops.lie_campaigns c on c.id=r.campaign_id
       where r.organization_id=$1 and c.state=$2 and r.status in ${LIVE_RUN} and ($3::uuid is null or c.id=$3)`, [m.organizationId, f.state, f.campaignId ?? null]),
    many(ctx.db, `select id, name, mode, created_at from ops.lie_campaigns where organization_id=$1 and state=$2 and archived_at is null order by created_at desc limit 50`, [m.organizationId, f.state]),
  ]);
  const running = new Set(runs.flatMap((r) => r.counties));
  const wholeState = runs.some((r) => !r.counties.length);
  const counties = new Map<string, { county: string; status: string; total: number; attempted: number; open: number; searching: boolean }>();
  for (const r of rows) {
    const searching = wholeState || running.has(r.county);
    counties.set(r.county, { ...r, searching, status: searching || r.open > 0 ? 'working' : r.total > 0 ? 'worked' : 'untouched' });
  }
  for (const c of running) if (!counties.has(c)) counties.set(c, { county: c, total: 0, attempted: 0, open: 0, searching: true, status: 'working' });
  return {
    state: f.state, whole_state_search_running: wholeState, campaigns,
    counties: [...counties.values()].sort((a, b) => a.county.localeCompare(b.county)),
    rule: 'Green: no leads or search yet. Orange: a search is running or leads are still open. Red: every lead found has been called or closed. A state is never marked worked as a whole.',
  };
}

// ── Lead Pool ───────────────────────────────────────────────────────────
export interface PoolFilter { state?: string; county?: string; city?: string; industry?: string; status?: 'callable' | 'follow_up' | 'closed' | 'all'; neighborhoodId?: string; campaignId?: string; q?: string; limit?: number; offset?: number }
const STATUS_GROUP: Record<string, string[]> = {
  callable: ['qualified', 'no_answer', 'voicemail', 'gatekeeper'],
  follow_up: ['callback', 'interested', 'booked', 'meeting_held', 'proposal'],
  closed: ['declined', 'wrong_number', 'won', 'lost', 'do_not_contact'],
};
export async function pool(ctx: Ctx, f: PoolFilter) {
  const m = internal(ctx);
  const now = ctx.now();
  const statuses = f.status && f.status !== 'all' ? STATUS_GROUP[f.status] : null;
  const params: unknown[] = [m.organizationId, f.state ?? null, f.county ?? null, f.city ?? null, f.industry ?? null, statuses, f.neighborhoodId ?? null, f.campaignId ?? null,
    f.q ? `%${f.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null, m.id, !manager(m), now, Math.min(f.limit ?? 100, 200), f.offset ?? 0];
  const where = `o.organization_id=$1 and ($2::text is null or b.state=$2) and ($3::text is null or b.hq_county=$3) and ($4::text is null or b.hq_city=$4)
     and ($5::text is null or b.industry=$5) and ($6::text[] is null or o.status = any($6)) and ($8::uuid is null or o.campaign_id=$8) and ($9::text is null or b.name ilike $9)
     and ($7::uuid is null or exists (select 1 from ops.lie_neighborhood_members nm where nm.neighborhood_id=$7 and nm.business_id=b.id))
     and (not $11 or o.caller_membership_id is null or o.caller_membership_id=$10)`;
  const [rows, total] = await Promise.all([
    many(ctx.db, `
      select o.id as opportunity_id, b.id as business_id, b.name, b.hq_city as city, b.hq_county as county, b.state, b.industry, o.status, o.why_call, o.last_attempt_at, o.campaign_id,
             coalesce((select sum(f.strength) from ops.lie_findings f where f.business_id=b.id and f.status<>'dismissed'),0)::int as score,
             (select count(*) from ops.lie_findings f where f.business_id=b.id and f.status<>'dismissed')::int as findings,
             coalesce((select array_agg(nm.neighborhood_id) from ops.lie_neighborhood_members nm where nm.business_id=b.id), '{}') as neighborhoods,
             exists (select 1 from ops.lie_leases l where l.opportunity_id=o.id and l.membership_id<>$10 and l.expires_at > $12) as leased_by_other,
             b.phone_e164 is not null as has_phone
        from ops.lie_opportunities o join ops.lie_businesses b on b.id=o.business_id
       where ${where}
       order by score desc, o.created_at desc limit $13 offset $14`, params),
    one<{ n: number }>(ctx.db, `select count(*)::int as n from ops.lie_opportunities o join ops.lie_businesses b on b.id=o.business_id where ${where}`, params.slice(0, 11)),
  ]);
  return { total: total!.n, rows };
}

// ── Neighborhoods ───────────────────────────────────────────────────────
export async function listNeighborhoods(ctx: Ctx) {
  const m = internal(ctx);
  return many(ctx.db, `
    select n.id, n.name, n.state, n.county, n.city, n.industry, n.strategy, n.created_at,
           count(nm.business_id)::int as businesses,
           count(distinct o.id) filter (where o.status = any($2))::int as callable,
           count(distinct o.id) filter (where o.last_attempt_at is not null)::int as called
      from ops.lie_neighborhoods n left join ops.lie_neighborhood_members nm on nm.neighborhood_id=n.id
      left join ops.lie_opportunities o on o.business_id=nm.business_id and (not $3 or o.caller_membership_id is null or o.caller_membership_id=$4)
     where n.organization_id=$1 and n.archived_at is null group by n.id order by n.created_at desc`, [m.organizationId, STATUS_GROUP.callable, !manager(m), m.id]);
}
export interface NeighborhoodInput { name: string; state?: string | null; county?: string | null; city?: string | null; industry?: string | null; strategy?: string | null }
export async function createNeighborhood(ctx: Ctx, i: NeighborhoodInput) {
  const m = internal(ctx);
  return tx(ctx.db, async (c) => {
    const dup = await one(c, `select 1 from ops.lie_neighborhoods where organization_id=$1 and lower(name)=lower($2) and archived_at is null`, [m.organizationId, i.name.trim()]);
    if (dup) throw conflict('duplicate', 'A neighborhood with that name already exists.');
    const row = (await one<{ id: string }>(c, `insert into ops.lie_neighborhoods (organization_id, name, state, county, city, industry, strategy, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [m.organizationId, i.name.trim(), i.state ?? null, i.county?.trim() || null, i.city?.trim() || null, i.industry ?? null, i.strategy?.trim() || null, m.id]))!;
    await audit(c, ctx, { action: 'lie.neighborhood_create', subjectType: 'lie_neighborhood', subjectId: row.id, outcome: 'succeeded' });
    return { id: row.id };
  });
}
export async function updateNeighborhood(ctx: Ctx, id: string, i: { name?: string; strategy?: string | null; archived?: boolean }) {
  const m = internal(ctx);
  return tx(ctx.db, async (c) => {
    const n = await one<{ created_by: string | null }>(c, `select created_by from ops.lie_neighborhoods where id=$1 and organization_id=$2 and archived_at is null for update`, [id, m.organizationId]);
    if (!n) throw notFound('neighborhood');
    if (!manager(m) && n.created_by !== m.id) throw notFound('neighborhood');
    if (i.name !== undefined) await c.query(`update ops.lie_neighborhoods set name=$2, updated_at=now() where id=$1`, [id, i.name.trim()]);
    if (i.strategy !== undefined) await c.query(`update ops.lie_neighborhoods set strategy=$2, updated_at=now() where id=$1`, [id, i.strategy?.trim() || null]);
    if (i.archived) await c.query(`update ops.lie_neighborhoods set archived_at=now(), updated_at=now() where id=$1`, [id]);
    await audit(c, ctx, { action: i.archived ? 'lie.neighborhood_archive' : 'lie.neighborhood_update', subjectType: 'lie_neighborhood', subjectId: id, outcome: 'succeeded' });
    return { ok: true };
  });
}
/** Assign businesses to a neighborhood; with `fromNeighborhoodId` they move. */
export async function assignNeighborhood(ctx: Ctx, id: string, i: { businessIds: string[]; fromNeighborhoodId?: string | null; remove?: boolean }) {
  const m = internal(ctx);
  const ids = [...new Set(i.businessIds)];
  return tx(ctx.db, async (c) => {
    const n = await one(c, `select 1 from ops.lie_neighborhoods where id=$1 and organization_id=$2 and archived_at is null`, [id, m.organizationId]);
    if (!n) throw notFound('neighborhood');
    if (i.fromNeighborhoodId && !(await one(c, `select 1 from ops.lie_neighborhoods where id=$1 and organization_id=$2`, [i.fromNeighborhoodId, m.organizationId]))) throw notFound('neighborhood');
    // Only businesses of this organization that the caller may see in the pool.
    const ok = await many<{ id: string }>(c, `select distinct b.id from ops.lie_businesses b join ops.lie_opportunities o on o.business_id=b.id
       where b.organization_id=$1 and b.id = any($2::uuid[]) and (not $3 or o.caller_membership_id is null or o.caller_membership_id=$4)`, [m.organizationId, ids, !manager(m), m.id]);
    if (ok.length !== ids.length) throw invalid(`${ids.length - ok.length} of the selected businesses are not in your Lead Pool.`);
    let changed = 0;
    if (i.remove) changed = (await c.query(`delete from ops.lie_neighborhood_members where neighborhood_id=$1 and business_id = any($2::uuid[])`, [id, ids])).rowCount ?? 0;
    else {
      changed = (await c.query(`insert into ops.lie_neighborhood_members (organization_id, neighborhood_id, business_id, added_by) select $1,$2,x,$3 from unnest($4::uuid[]) x on conflict do nothing`, [m.organizationId, id, m.id, ids])).rowCount ?? 0;
      if (i.fromNeighborhoodId && i.fromNeighborhoodId !== id) await c.query(`delete from ops.lie_neighborhood_members where neighborhood_id=$1 and business_id = any($2::uuid[])`, [i.fromNeighborhoodId, ids]);
    }
    await c.query(`update ops.lie_neighborhoods set updated_at=now() where id=$1`, [id]);
    await audit(c, ctx, { action: i.remove ? 'lie.neighborhood_remove' : i.fromNeighborhoodId ? 'lie.neighborhood_move' : 'lie.neighborhood_assign', subjectType: 'lie_neighborhood', subjectId: id, outcome: 'succeeded', metadata: { count: ids.length, changed } });
    return { changed };
  });
}
/** Callable leads of one neighborhood, in pool order (for "Continue calling"). */
export async function neighborhoodQueue(ctx: Ctx, id: string) {
  const m = internal(ctx);
  if (!(await one(ctx.db, `select 1 from ops.lie_neighborhoods where id=$1 and organization_id=$2`, [id, m.organizationId]))) throw notFound('neighborhood');
  const pool = (await eligible(ctx, { limit: 300 })) as Array<{ id: string; business_id?: string }>;
  const members = new Set((await many<{ id: string }>(ctx.db, `select o.id from ops.lie_opportunities o join ops.lie_neighborhood_members nm on nm.business_id=o.business_id where nm.neighborhood_id=$1`, [id])).map((r) => r.id));
  return { opportunityIds: pool.filter((p) => members.has(p.id)).map((p) => p.id) };
}

// ── Meeting booked (calling workspace) ──────────────────────────────────
export const SERVICES = { revamp: 'Revamp', basic_scale: 'Basic scale', complete_full_scale: 'Complete full scale', new_build: 'New build' } as const;
export interface MeetingInput {
  firstName: string; lastName: string; phone: string; email?: string | null; service: keyof typeof SERVICES; startsAt: string; minutes: number;
  sessionId?: string | null; idempotencyKey: string; notes?: string | null;
  /** The pitch version the rep had open when booking (MB-4.15 conversion stats). */
  pitchVersionId?: string | null;
}
/** Intake → save prospect (company, contact, engagement, lead: the
 *  onboarding prospect) → book against free/busy (no double booking) →
 *  prospect profile → outcome. Each step is idempotent, so a retry after a
 *  failure resumes where it stopped. */
export async function meetingBooked(ctx: Ctx, opportunityId: string, i: MeetingInput) {
  const m = internal(ctx);
  await assertNotLeasedByOther(ctx.db, m, opportunityId, ctx.now());
  const phone = normalizePhone(i.phone);
  if (!phone) throw invalid('Enter a US phone number for the prospect.');
  const email = i.email ? normalizeEmail(i.email) : null;
  if (i.email && !email) throw invalid('That email address does not look right.');
  if (!(i.service in SERVICES)) throw invalid('Choose the service they want to discuss.');
  await saveInterest(ctx, opportunityId, {
    contactName: `${i.firstName.trim()} ${i.lastName.trim()}`.trim(), contactRole: 'Owner', bestPhone: formatPhone(phone), email,
    servicesWanted: [SERVICES[i.service]], recap: i.notes?.trim() || null, meetingValue: `Discuss: ${SERVICES[i.service]}`, tags: [],
  });
  const saved = await saveProspect(ctx, opportunityId);
  const booked = await book(ctx, opportunityId, { startsAt: i.startsAt, minutes: i.minutes, createMeet: true, sendInvite: Boolean(email), idempotencyKey: i.idempotencyKey });
  let profile: { version?: number } | null = null;
  try { profile = (await rebuildProfile(ctx, opportunityId)) as { version?: number }; } catch { profile = null; }
  const out = await recordOutcome(ctx, opportunityId, { idempotencyKey: `${i.idempotencyKey}:outcome`, sessionId: i.sessionId ?? null, outcome: 'meeting_booked', notes: `Meeting booked: ${SERVICES[i.service]}`, pitchVersionId: i.pitchVersionId ?? null });
  await audit(ctx.db, ctx, { action: 'lie.meeting_booked', subjectType: 'lie_opportunity', subjectId: opportunityId, outcome: 'succeeded', scope: { client_id: saved.clientId, engagement_id: saved.engagementId }, metadata: { service: i.service, appointment_id: booked.appointmentId } });
  return { ...booked, clientId: saved.clientId, engagementId: saved.engagementId, profileVersion: profile?.version ?? null, next: out.next };
}

// ── Per-pitch conversion (MB-4.15) ──────────────────────────────────────
/** Below this many recorded calls a version's rates are not shown. */
export const PITCH_STATS_MIN_CALLS = 10;

/** Conversion per pitch version from recorded call attempts (each attempt
 *  stores the pitch version the rep had open when logging the outcome).
 *  Organization-wide aggregates only: no per-caller breakdown. Staff see
 *  the versions of the pitches they may use (base scripts and their own
 *  variants), exactly like the pitch list; the route checks
 *  `approved_pitches` first. */
export async function pitchStats(ctx: Ctx) {
  const m = internal(ctx);
  await ensurePitchTemplates(ctx.db, m.organizationId);
  const [rows, missing] = await Promise.all([
    many<{ template_id: string; name: string; kind: string; current_version: number; version_id: string; version: number; version_at: Date; used: number; conversations: number; interested: number; meetings: number }>(ctx.db,
      `select t.id as template_id, t.name, t.kind, t.current_version, v.id as version_id, v.version, v.created_at as version_at,
              count(a.id)::int as used,
              count(a.id) filter (where a.reached='owner')::int as conversations,
              count(distinct a.opportunity_id) filter (where a.outcome in ('interested','meeting_booked'))::int as interested,
              count(distinct a.opportunity_id) filter (where a.outcome='meeting_booked')::int as meetings
         from ops.lie_pitch_templates t
         join ops.lie_pitch_versions v on v.organization_id=t.organization_id and v.template_id=t.id
         left join ops.lie_call_attempts a on a.organization_id=v.organization_id and a.pitch_version_id=v.id
        where t.organization_id=$1 and t.archived_at is null and (t.kind='base' or t.owner_membership_id=$2 or $3)
        group by t.id, v.id
        order by t.kind, t.created_at, v.version desc`, [m.organizationId, m.id, manager(m)]),
    one<{ n: number }>(ctx.db, `select count(*)::int as n from ops.lie_call_attempts where organization_id=$1 and pitch_version_id is null`, [m.organizationId]),
  ]);
  const rate = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);
  return {
    threshold: PITCH_STATS_MIN_CALLS,
    definitions: {
      used: 'Calls logged with this version open.',
      conversations: 'Of those calls, the ones where the owner or decision maker was reached.',
      interested: 'Businesses marked interested or booked after a call with this version.',
      meetings: 'Businesses that booked a meeting with this version open.',
    },
    callsWithoutPitch: missing!.n,
    versions: rows.map((r) => {
      const enough = r.used >= PITCH_STATS_MIN_CALLS;
      return {
        templateId: r.template_id, name: r.name, kind: r.kind, version: r.version, versionId: r.version_id, current: r.version === r.current_version, versionAt: r.version_at,
        used: r.used, conversations: r.conversations, interested: r.interested, meetings: r.meetings, enough,
        rates: enough ? { conversation: rate(r.conversations, r.used), interestPerConversation: rate(r.interested, r.conversations), meetingPerCall: rate(r.meetings, r.used) } : null,
      };
    }),
  };
}
