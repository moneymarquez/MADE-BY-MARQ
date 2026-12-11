import { many, one } from './db';
import type { Ctx } from './context';
import { internal } from './authz';
import { notFound } from './errors';
import { assertDialing, type Capability, type DialingCheck } from './dialing';

// §13 dialing permissions on the LIE routes (mapping table in
// docs/crm/run/2026-12-11-master/ws-4.md). assertDialing itself runs
// internal() first (clients and guests refused), lets the owner through,
// gives managers every calling capability and holds staff to their policy
// row (or the basic preset). For a lead-specific route the lead's own
// territory (`STATE/County`), industry, campaign and the client the
// campaign is run for are checked against the person's limits.
//
// Lead lookups 404 exactly like the module would (other organization, or
// another staff caller's lead) BEFORE the dialing check, so a refusal never
// tells anyone that a lead they cannot see exists.

// Territory format is the one the Permissions screen documents
// ("UT/Salt Lake County"). LIE stores the bare county name from the places
// catalog ("Salt Lake"), so " County" is added unless the name already
// carries its kind.
const countyName = (county: string) => (/\b(county|parish|borough|census area|municipality)$/i.test(county.trim()) ? county.trim() : `${county.trim()} County`);
export const territoryOf = (state: string | null, county: string | null) => (state && county ? `${state}/${countyName(county)}` : undefined);
const def = <T>(v: T | null | undefined): T | undefined => (v === null || v === undefined ? undefined : v);

/** Capability check with no lead (lists, boards, new searches). */
export async function dial(ctx: Ctx, capability: Capability, check: DialingCheck = {}) {
  return assertDialing(ctx, capability, check);
}

/** Capability check for one opportunity (and its business and campaign). */
export async function dialLead(ctx: Ctx, capability: Capability, opportunityId: string, check: DialingCheck = {}) {
  return checkLead(ctx, capability, opportunityId, check, true);
}

async function checkLead(ctx: Ctx, capability: Capability, opportunityId: string, check: DialingCheck, ownLeadsOnly: boolean) {
  const m = internal(ctx);
  const o = await one<{ caller_membership_id: string | null; campaign_id: string; for_client_id: string | null; state: string | null; hq_county: string | null; industry: string | null }>(ctx.db,
    `select o.caller_membership_id, o.campaign_id, c.for_client_id, b.state, b.hq_county, b.industry
       from ops.lie_opportunities o
       join ops.lie_businesses b on b.organization_id=o.organization_id and b.id=o.business_id
       join ops.lie_campaigns c on c.organization_id=o.organization_id and c.id=o.campaign_id
      where o.organization_id=$1 and o.id=$2`, [m.organizationId, opportunityId]);
  if (!o || (ownLeadsOnly && m.role === 'staff' && o.caller_membership_id && o.caller_membership_id !== m.id)) throw notFound('opportunity');
  return assertDialing(ctx, capability, {
    territory: territoryOf(o.state, o.hq_county), industry: def(o.industry), campaignId: o.campaign_id, clientId: def(o.for_client_id), ...check,
  });
}

/** Capability check for one business (no single campaign: territory and industry only). */
export async function dialBusiness(ctx: Ctx, capability: Capability, businessId: string) {
  const m = internal(ctx);
  const b = await one<{ state: string | null; hq_county: string | null; industry: string | null }>(ctx.db,
    `select state, hq_county, industry from ops.lie_businesses where organization_id=$1 and id=$2`, [m.organizationId, businessId]);
  if (!b) throw notFound('business');
  return assertDialing(ctx, capability, { territory: territoryOf(b.state, b.hq_county), industry: def(b.industry) });
}

/** Capability check for one search (campaign) or one of its runs. */
export async function dialCampaign(ctx: Ctx, capability: Capability, ref: { campaignId?: string; runId?: string }) {
  const m = internal(ctx);
  const c = ref.runId
    ? await one<{ id: string; for_client_id: string | null }>(ctx.db, `select c.id, c.for_client_id from ops.lie_runs r join ops.lie_campaigns c on c.organization_id=r.organization_id and c.id=r.campaign_id where r.organization_id=$1 and r.id=$2`, [m.organizationId, ref.runId])
    : await one<{ id: string; for_client_id: string | null }>(ctx.db, `select id, for_client_id from ops.lie_campaigns where organization_id=$1 and id=$2`, [m.organizationId, ref.campaignId]);
  if (!c) throw notFound(ref.runId ? 'run' : 'campaign');
  return assertDialing(ctx, capability, { campaignId: c.id, clientId: def(c.for_client_id) });
}

/** Capability check for a questionnaire (through its opportunity). */
export async function dialQuestionnaire(ctx: Ctx, capability: Capability, questionnaireId: string) {
  const m = internal(ctx);
  const q = await one<{ opportunity_id: string }>(ctx.db, `select opportunity_id from ops.lie_questionnaires where organization_id=$1 and id=$2`, [m.organizationId, questionnaireId]);
  if (!q) throw notFound('questionnaire');
  return dialLead(ctx, capability, q.opportunity_id);
}

/** Capability check for a follow-up (through its opportunity). */
export async function dialFollowUp(ctx: Ctx, capability: Capability, followUpId: string, check: DialingCheck = {}) {
  const m = internal(ctx);
  const u = await one<{ opportunity_id: string; assigned_to: string | null }>(ctx.db, `select opportunity_id, assigned_to from ops.lie_follow_ups where organization_id=$1 and id=$2`, [m.organizationId, followUpId]);
  if (!u || (m.role === 'staff' && u.assigned_to !== m.id)) throw notFound('follow-up');
  // The follow-up's assignee may differ from the lead's caller; visibility is the follow-up's.
  return checkLead(ctx, capability, u.opportunity_id, check, false);
}

/** New search: every county (or the whole state) and every industry asked for. */
export async function dialNewSearch(ctx: Ctx, i: { state: string; counties: string[]; industries: string[]; forClientId?: string | null }) {
  await assertDialing(ctx, 'create_lead_searches', { clientId: def(i.forClientId) });
  for (const t of i.counties.length ? i.counties.map((c) => territoryOf(i.state, c)!) : [i.state]) await assertDialing(ctx, 'create_lead_searches', { territory: t });
  for (const industry of i.industries) await assertDialing(ctx, 'create_lead_searches', { industry });
}

/** New neighborhood: assigning leads to areas is `assign_leads` within the
 *  person's neighborhoods scope, territory and industry. */
export async function dialNewNeighborhood(ctx: Ctx, i: { state?: string | null; county?: string | null; industry?: string | null }) {
  return assertDialing(ctx, 'assign_leads', { scope: 'neighborhoods', territory: i.state && i.county ? territoryOf(i.state, i.county) : undefined, industry: def(i.industry) });
}

/** Assign, move or remove businesses in a neighborhood. Staff act only on
 *  neighborhoods they created (others 404, as for rename/archive), and every
 *  business must sit inside their territory and industry. */
export async function dialNeighborhoodMembers(ctx: Ctx, neighborhoodId: string, i: { businessIds: string[]; fromNeighborhoodId?: string | null }) {
  const m = internal(ctx);
  for (const nid of [neighborhoodId, ...(i.fromNeighborhoodId ? [i.fromNeighborhoodId] : [])]) {
    const n = await one<{ created_by: string | null; state: string | null; county: string | null; industry: string | null }>(ctx.db,
      `select created_by, state, county, industry from ops.lie_neighborhoods where organization_id=$1 and id=$2`, [m.organizationId, nid]);
    if (!n || (m.role === 'staff' && n.created_by !== m.id)) throw notFound('neighborhood');
    await assertDialing(ctx, 'assign_leads', { scope: 'neighborhoods', territory: territoryOf(n.state, n.county), industry: def(n.industry) });
  }
  const areas = await many<{ state: string | null; hq_county: string | null; industry: string | null }>(ctx.db,
    `select distinct state, hq_county, industry from ops.lie_businesses where organization_id=$1 and id = any($2::uuid[])`, [m.organizationId, [...new Set(i.businessIds)]]);
  for (const a of areas) await assertDialing(ctx, 'assign_leads', { scope: 'neighborhoods', territory: territoryOf(a.state, a.hq_county), industry: def(a.industry) });
}
