import type { Ctx } from '../../context';
import { many, one } from '../../db';
import { clientScope, internal } from '../../authz';
import { OT_ADS, accountState, isLead, projectAccess, trackingState } from './common';
import { CAMPAIGN_SQL, campaignView, campaignsOf, type CampaignRow } from './campaigns';
import { approvedStrategy, strategiesOf, strategyView, type StrategyRow } from './strategy';
import { creativesOf } from './content';
import { attentionOf, testsOf } from './performance';
import { PLATFORMS } from './calc';

// Read models: one client project's Marketing workspace (Overview,
// Strategy, Campaigns, Creatives; Content and Performance load separately)
// and the global Marketing dashboard. Real rows only; nothing is invented.

async function approvalHashes(ctx: Ctx, orgId: string, ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const rows = await many<{ id: string; subject_hash: string }>(ctx.db, `select id, subject_hash from ops.approvals where organization_id=$1 and id = any($2) and status='pending'`, [orgId, ids]);
  return new Map(rows.map((r) => [r.id, r.subject_hash]));
}

async function creativeCounts(ctx: Ctx, orgId: string, campaignIds: string[]) {
  if (!campaignIds.length) return new Map<string, { approved: number; total: number }>();
  const rows = await many<{ campaign_id: string; approved: number; total: number }>(ctx.db, `select k.campaign_id, count(*) filter (where v.status='approved')::int approved, count(*)::int total
      from ops.marketing_creatives k join lateral (select status from ops.marketing_creative_versions v where v.creative_id=k.id order by v.version desc limit 1) v on true
     where k.organization_id=$1 and k.campaign_id = any($2) group by k.campaign_id`, [orgId, campaignIds]);
  return new Map(rows.map((r) => [r.campaign_id, r]));
}

async function viewCampaigns(ctx: Ctx, orgId: string, rows: CampaignRow[], strategies: Map<string, StrategyRow | undefined>, owner: boolean) {
  const [counts, hashes] = await Promise.all([creativeCounts(ctx, orgId, rows.map((r) => r.id)), approvalHashes(ctx, orgId, rows.map((r) => r.launch_approval_id).filter((x): x is string => !!x))]);
  return rows.map((r) => campaignView(ctx, r, {
    strategy: strategies.get(r.project_id), approvedCreatives: counts.get(r.id)?.approved ?? 0, creatives: counts.get(r.id)?.total ?? 0,
    canSeeHash: owner, approvalHash: r.launch_approval_id ? hashes.get(r.launch_approval_id) ?? null : null,
  }));
}

/** ad → landing → inquiry → CRM → sale: which links are configured and measured. */
async function funnel(ctx: Ctx, orgId: string, clientId: string, s: StrategyRow | undefined, campaigns: CampaignRow[]) {
  const since = new Date(ctx.now().getTime() - 90 * 86_400_000).toISOString().slice(0, 10);
  const recorded = await one<{ inquiries: number; revenue: number }>(ctx.db, `select count(*) filter (where metric='inquiries')::int inquiries, count(*) filter (where metric='revenue_minor')::int revenue
      from ops.portal_metrics where organization_id=$1 and client_id=$2 and period_start >= $3::date`, [orgId, clientId, since]);
  const paid = campaigns.filter((c) => c.platform !== 'organic');
  const acct = paid[0] ? accountState(ctx, paid[0].platform) : null;
  return [
    { key: 'ad', title: 'Ad', configured: paid.length > 0, measured: false,
      state: paid.length ? `${paid.length} paid campaign${paid.length === 1 ? '' : 's'} planned; not measured` : 'No paid campaign yet',
      reason: acct ? acct.reason : `Add a campaign. Ad results need a connected ad account (${OT_ADS}).` },
    { key: 'landing', title: 'Landing page', configured: !!s?.destination_url, measured: false,
      state: s?.destination_url ? 'Destination set; not measured' : 'No destination in the approved strategy',
      reason: s?.destination_url ? trackingState(ctx, s.destination_url).reason : 'Set the destination in the strategy and approve it.' },
    { key: 'inquiry', title: 'Inquiry', configured: (recorded?.inquiries ?? 0) > 0, measured: (recorded?.inquiries ?? 0) > 0,
      state: recorded?.inquiries ? 'Recorded by hand (verified numbers)' : 'Not recorded',
      reason: recorded?.inquiries ? `${recorded.inquiries} weekly inquiry number${recorded.inquiries === 1 ? '' : 's'} recorded in the last 90 days; not attributed to a campaign.` : 'Record the client’s weekly inquiries in the client portal’s Verified numbers, or connect tracking.' },
    { key: 'crm', title: 'CRM', configured: false, measured: false, state: 'Not connected',
      reason: 'The client’s CRM is not connected to Made by Marq, so inquiries cannot be followed to a sale automatically. Backend Studio sets up the integration.' },
    { key: 'sale', title: 'Sale', configured: (recorded?.revenue ?? 0) > 0, measured: (recorded?.revenue ?? 0) > 0,
      state: recorded?.revenue ? 'Client revenue recorded by hand' : 'Not recorded',
      reason: recorded?.revenue ? 'Revenue is recorded for the client as a whole; it is not attributed to a campaign.' : 'The owner records the client’s revenue in Verified numbers.' },
  ];
}

export async function projectWorkspace(ctx: Ctx, projectId: string) {
  const { m, project } = await projectAccess(ctx, ctx.db, projectId);
  const owner = m.role === 'owner';
  const [versions, approved, campaigns, creatives, attention, tests] = await Promise.all([
    strategiesOf(ctx.db, m.organizationId, projectId), approvedStrategy(ctx.db, m.organizationId, projectId), campaignsOf(ctx.db, m.organizationId, projectId),
    creativesOf(ctx.db, m.organizationId, { projectId }), attentionOf(ctx.db, m.organizationId, [projectId], owner), testsOf(ctx.db, m.organizationId, projectId),
  ]);
  const cv = await viewCampaigns(ctx, m.organizationId, campaigns, new Map([[projectId, approved]]), owner);
  return {
    project: { id: project.id, name: project.name, clientId: project.client_id, clientName: project.client_name },
    role: m.role,
    can: { edit: true, manage: isLead(m), decide: isLead(m), decideLaunch: owner, seeSpend: owner },
    strategy: { current: strategyView(versions[0]), approved: strategyView(approved), versions: versions.map((v) => ({ version: v.version, status: v.status, changeSummary: v.change_summary, createdBy: v.created_by_name, createdAt: v.created_at, decidedBy: v.decided_by_name, decidedAt: v.decided_at, decisionNote: v.decision_note })) },
    funnel: await funnel(ctx, m.organizationId, project.client_id, approved, campaigns),
    campaigns: cv,
    creatives,
    attention,
    tests,
    summary: {
      campaigns: cv.length, awaitingOwner: cv.filter((c) => c.status === 'launch_requested').length, authorized: cv.filter((c) => c.status === 'approved_not_launched').length, launched: 0,
      creativesInReview: creatives.filter((k) => k.current?.status === 'in_review').length, creativesApproved: creatives.filter((k) => k.current?.status === 'approved').length,
      openAttention: attention.length, draftTests: tests.filter((t: { status?: string }) => t.status === 'draft').length,
    },
  };
}

/** Global Marketing dashboard: every visible client's campaigns, attention
 *  and creatives, with filters. */
export async function marketingOverview(ctx: Ctx, f: { clientId?: string; platform?: string; status?: string }) {
  const m = internal(ctx);
  const owner = m.role === 'owner';
  const scope = clientScope(m, 'p.client_id', 2);
  const projects = await many<{ id: string; name: string; client_id: string; client_name: string }>(ctx.db,
    `select p.id, p.name, p.client_id, c.name client_name from ops.projects p join ops.clients c on c.id=p.client_id and c.organization_id=p.organization_id
      where p.organization_id=$1 and ${scope.sql} order by c.name limit 500`, [m.organizationId, ...scope.params]);
  const ids = projects.map((p) => p.id);
  const byId = new Map(projects.map((p) => [p.id, p]));
  if (!ids.length) return { campaigns: [], attention: [], creatives: [], upcoming: [], filters: { clients: [], platforms: PLATFORMS, statuses: [] }, totals: { campaigns: 0, awaitingOwner: 0, authorized: 0, launched: 0, inReview: 0, openAttention: 0 }, canRunMonitor: isLead(m) };
  const all = await many<CampaignRow>(ctx.db, `${CAMPAIGN_SQL} where x.organization_id=$1 and x.project_id = any($2) and x.status <> 'archived' order by x.updated_at desc limit 300`, [m.organizationId, ids]);
  const approvedRows = await many<StrategyRow>(ctx.db, `select s.*, null as created_by_name, null as decided_by_name from ops.marketing_strategies s where s.organization_id=$1 and s.project_id = any($2) and s.status='approved'`, [m.organizationId, ids]);
  const strategies = new Map(approvedRows.map((s) => [s.project_id, s]));
  const filtered = all.filter((c) => (!f.clientId || c.client_id === f.clientId) && (!f.platform || c.platform === f.platform) && (!f.status || c.status === f.status));
  const views = await viewCampaigns(ctx, m.organizationId, filtered, strategies, owner);
  const withClient = views.map((v, i) => ({ ...v, projectId: filtered[i].project_id, clientId: filtered[i].client_id, clientName: byId.get(filtered[i].project_id)?.client_name ?? '' }));
  const creatives = (await creativesOf(ctx.db, m.organizationId, { projectIds: ids }))
    .filter((k) => !f.clientId || k.clientId === f.clientId)
    .map((k) => ({ ...k, clientName: byId.get(k.projectId)?.client_name ?? '' }));
  const upcoming = await many<{ id: string; project_id: string; client_name: string; channel: string; format: string; scheduled_for: Date; caption: string; status: string }>(ctx.db,
    `select p.id, p.project_id, c.name client_name, p.channel, p.format, p.scheduled_for, p.caption, p.status from ops.marketing_posts p join ops.clients c on c.id=p.client_id
      where p.organization_id=$1 and p.project_id = any($2) and p.scheduled_for >= $3 and p.scheduled_for < $4 and ($5::uuid is null or p.client_id=$5) order by p.scheduled_for limit 50`,
    [m.organizationId, ids, ctx.now(), new Date(ctx.now().getTime() + 14 * 86_400_000), f.clientId ?? null]);
  const attention = (await attentionOf(ctx.db, m.organizationId, ids, owner)).filter((a) => !f.clientId || projects.find((p) => p.id === a.projectId)?.client_id === f.clientId);
  const clientIds = new Set([...all.map((c) => c.client_id), ...creatives.map((k) => k.clientId)]);
  return {
    campaigns: withClient,
    attention,
    creatives: creatives.filter((k) => k.current && k.current.status !== 'superseded').slice(0, 30),
    upcoming: upcoming.map((p) => ({ id: p.id, projectId: p.project_id, clientName: p.client_name, channel: p.channel, format: p.format, scheduledFor: p.scheduled_for, caption: p.caption, status: p.status })),
    filters: {
      clients: projects.filter((p) => clientIds.has(p.client_id)).map((p) => ({ id: p.client_id, name: p.client_name })).filter((c, i, a) => a.findIndex((x) => x.id === c.id) === i),
      platforms: PLATFORMS, statuses: ['draft', 'launch_requested', 'approved_not_launched'],
    },
    totals: {
      campaigns: all.length, awaitingOwner: all.filter((c) => c.status === 'launch_requested').length, authorized: all.filter((c) => c.status === 'approved_not_launched').length, launched: 0,
      inReview: creatives.filter((k) => k.current?.status === 'in_review').length, openAttention: attention.length,
    },
    canRunMonitor: isLead(m),
  };
}
