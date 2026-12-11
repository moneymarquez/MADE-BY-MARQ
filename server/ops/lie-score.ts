import { many, one } from './db';
import type { Ctx } from './context';
import { internal } from './authz';
import { rate } from './lie-model';

// LIE scoreboard: counts from saved call attempts, bookings and handoffs,
// shown beside rates with named denominators. Filters: date, territory,
// industry, mode, issue, offer, pitch version and caller.

export interface ScoreFilter { from: string; to: string; territory?: string; industry?: string; mode?: string; issue?: string; offer?: string; pitchVersionId?: string; caller?: string }
export async function scoreboard(ctx: Ctx, f: ScoreFilter) {
  const m = internal(ctx);
  const caller = m.role === 'staff' ? m.id : f.caller ?? null;
  const p = [m.organizationId, f.from, f.to, f.territory ?? null, f.industry ?? null, f.mode ?? null, f.issue ?? null, f.offer ?? null, f.pitchVersionId ?? null, caller];
  const oppWhere = `o.organization_id=$1 and ($4::text is null or b.hq_city=$4) and ($5::text is null or b.industry=$5) and ($6::text is null or c.mode=$6)
    and ($7::text is null or exists (select 1 from ops.lie_findings f where f.business_id=b.id and f.recipe=$7 and f.status<>'dismissed'))`;
  const att = (await one<Record<string, number>>(ctx.db,
    `select count(*)::int as attempts, count(distinct o.business_id)::int as businesses,
            count(*) filter (where a.reached <> 'nobody')::int as answered,
            count(*) filter (where a.reached = 'gatekeeper')::int as gatekeepers,
            count(*) filter (where a.reached = 'owner')::int as owner_conversations,
            count(distinct o.id) filter (where a.outcome = 'interested')::int as interested_owners,
            count(*) filter (where a.outcome = 'declined')::int as declined,
            count(*) filter (where a.outcome = 'callback')::int as callbacks,
            count(*) filter (where a.outcome = 'do_not_contact')::int as do_not_contact
       from ops.lie_call_attempts a join ops.lie_opportunities o on o.id=a.opportunity_id join ops.lie_businesses b on b.id=o.business_id join ops.lie_campaigns c on c.id=o.campaign_id
      where ${oppWhere} and a.created_at >= $2::timestamptz and a.created_at < $3::timestamptz
        and ($8::text is null or a.offer_key=$8) and ($9::uuid is null or a.pitch_version_id=$9) and ($10::uuid is null or a.caller_membership_id=$10)`, p))!;
  const rest = (await one<Record<string, number>>(ctx.db,
    `select count(distinct bk.id)::int as meetings_booked,
            count(distinct o.id) filter (where ps.status='meeting_held' or o.status in ('meeting_held','proposal','won'))::int as meetings_held,
            count(distinct h.id)::int as won,
            count(distinct o.id) filter (where o.qualification->>'status' = 'qualified')::int as qualified_opportunities
       from ops.lie_opportunities o join ops.lie_businesses b on b.id=o.business_id join ops.lie_campaigns c on c.id=o.campaign_id
       left join ops.lie_bookings bk on bk.opportunity_id=o.id and bk.created_at >= $2::timestamptz and bk.created_at < $3::timestamptz
       left join ops.lie_presales ps on ps.opportunity_id=o.id
       left join ops.lie_handoffs h on h.opportunity_id=o.id and h.created_at >= $2::timestamptz and h.created_at < $3::timestamptz
      where ${oppWhere} and ($8::text is null or o.recommended_offer=$8) and ($10::uuid is null or o.caller_membership_id=$10)
        and (o.last_attempt_at >= $2::timestamptz or bk.id is not null or h.id is not null) and ($9::uuid is null or true)`, p))!;
  const money = (await one<{ fees: string; cash: string }>(ctx.db,
    `select coalesce(sum(h.contracted_minor),0) as fees, coalesce(sum(h.received_minor),0) as cash
       from ops.lie_handoffs h join ops.lie_opportunities o on o.id=h.opportunity_id join ops.lie_businesses b on b.id=o.business_id join ops.lie_campaigns c on c.id=o.campaign_id
      where ${oppWhere} and h.created_at >= $2::timestamptz and h.created_at < $3::timestamptz and ($8::text is null or h.offer_key=$8) and ($10::uuid is null or o.caller_membership_id=$10)
        and ($9::uuid is null or true)`, p))!;
  const reasons = await many(ctx.db,
    `select a.declined_stage, a.declined_reason, count(*)::int as n from ops.lie_call_attempts a join ops.lie_opportunities o on o.id=a.opportunity_id join ops.lie_businesses b on b.id=o.business_id join ops.lie_campaigns c on c.id=o.campaign_id
      where ${oppWhere} and a.outcome='declined' and a.created_at >= $2::timestamptz and a.created_at < $3::timestamptz and ($10::uuid is null or a.caller_membership_id=$10)
        and ($8::text is null or a.offer_key=$8) and ($9::uuid is null or a.pitch_version_id=$9)
      group by 1,2 order by n desc`, p);
  const findings = await many(ctx.db,
    `select f.recipe, count(*) filter (where f.status='confirmed')::int as confirmed, count(*) filter (where f.status='corrected')::int as corrected,
            count(*) filter (where f.status='dismissed')::int as dismissed, count(*)::int as total
       from ops.lie_findings f join ops.lie_businesses b on b.id=f.business_id where f.organization_id=$1 and f.updated_at >= $2::timestamptz and f.updated_at < $3::timestamptz group by 1 order by total desc`, [m.organizationId, f.from, f.to]);
  const cohorts = await many(ctx.db,
    `select to_char(date_trunc('week', a.created_at), 'YYYY-MM-DD') as week, coalesce(b.hq_city,'Unknown') as territory, b.industry, count(*)::int as attempts,
            count(*) filter (where a.reached='owner')::int as owner_conversations, count(distinct o.id) filter (where a.outcome='interested')::int as interested
       from ops.lie_call_attempts a join ops.lie_opportunities o on o.id=a.opportunity_id join ops.lie_businesses b on b.id=o.business_id
      where a.organization_id=$1 and a.created_at >= $2::timestamptz and a.created_at < $3::timestamptz and ($4::uuid is null or a.caller_membership_id=$4)
      group by 1,2,3 order by 1 desc, attempts desc limit 60`, [m.organizationId, f.from, f.to, caller]);
  return {
    counts: { ...att, ...rest, fees_agreed_minor: Number(money.fees), cash_received_minor: Number(money.cash) },
    rates: {
      owner_conversations_per_attempt: rate(att.owner_conversations, att.attempts, 'attempts'),
      interested_per_owner_conversation: rate(att.interested_owners, att.owner_conversations, 'owner conversations'),
      meetings_per_owner_conversation: rate(rest.meetings_booked, att.owner_conversations, 'owner conversations'),
      wins_per_qualified_opportunity: rate(rest.won, rest.qualified_opportunities, 'qualified opportunities'),
    },
    rejection_reasons: reasons, finding_confirmation: findings, cohorts,
    caution: 'Small or mixed cohorts do not show which script or offer caused a result.',
  };
}
