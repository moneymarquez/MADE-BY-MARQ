import type { Ctx } from '../../context';
import type { Queryable, Tx } from '../../db';
import { many, one, tx } from '../../db';
import { audit, emitEvent } from '../../audit';
import { requireOwnerStepUp } from '../../authz';
import { requestApproval } from '../../commercial';
import { conflict, invalid, notFound } from '../../errors';
import { OT_ADS, accountState, isLead, projectAccess, requireLead, trackingState } from './common';
import { PLATFORM_LABEL, usd, commitmentDays, commitmentMinor, estimate30, keepsAuthorization, launchHash, type Platform } from './calc';
import type { StrategyRow } from './strategy';

// Campaigns (master brief §7): platform, objective, budget, a 30-day
// estimate from owner-entered assumptions and the readiness checklist.
// A campaign is NEVER launched from here. "Request launch" opens an owner
// approval (kind marketing_launch) bound to the budget terms and a spend
// cap; approving it records the authorization only. The ad platform
// adapters are fixtures, so an approved campaign stays "Approved — not
// launched" until an ad account is connected (OT-ADS-01). Raising the
// budget past the approved cap drops the authorization.

export interface CampaignRow {
  id: string; organization_id: string; client_id: string; project_id: string; name: string; platform: Platform; objective: string; formats: string[];
  budget_type: 'daily' | 'lifetime' | null; budget_minor: string | null; start_on: string | null; end_on: string | null;
  assumed_cpc_minor: string | null; assumed_ctr_bp: number | null; assumed_conv_bp: number | null; assumptions_note: string | null;
  status: string; requested_cap_minor: string | null; authorized_cap_minor: string | null; authorized_hash: string | null; authorized_by: string | null; authorized_by_name?: string | null; authorized_at: Date | null;
  launch_approval_id: string | null; last_decision: string | null; version: number; created_at: Date; updated_at: Date;
}

export const CAMPAIGN_SQL = `select x.id, x.organization_id, x.client_id, x.project_id, x.name, x.platform, x.objective, x.formats, x.budget_type, x.budget_minor,
    to_char(x.start_on,'YYYY-MM-DD') start_on, to_char(x.end_on,'YYYY-MM-DD') end_on, x.assumed_cpc_minor, x.assumed_ctr_bp, x.assumed_conv_bp, x.assumptions_note,
    x.status, x.requested_cap_minor, x.authorized_cap_minor, x.authorized_hash, x.authorized_by, coalesce(am.display_name, am.email) as authorized_by_name, x.authorized_at,
    x.launch_approval_id, x.last_decision, x.version, x.created_at, x.updated_at
  from ops.marketing_campaigns x left join ops.memberships am on am.id=x.authorized_by`;

const n = (v: string | null) => (v == null ? null : Number(v));
const budgetOf = (c: CampaignRow) => ({ platform: c.platform, budget_type: c.budget_type, budget_minor: n(c.budget_minor), start_on: c.start_on, end_on: c.end_on });

export function statusLabel(c: CampaignRow): string {
  if (c.status === 'approved_not_launched') return `Approved — not launched: no ad account connected (${OT_ADS})`;
  if (c.status === 'launch_requested') return 'Launch requested — waiting for the owner';
  if (c.status === 'archived') return 'Archived';
  return 'Draft';
}

/** Readiness from rows: strategy, creative, account, tracking, budget authorization. */
export function campaignView(ctx: Pick<Ctx, 'cfg'>, c: CampaignRow, x: { strategy: StrategyRow | null | undefined; approvedCreatives: number; creatives: number; canSeeHash: boolean; approvalHash: string | null }) {
  const b = budgetOf(c);
  const est = estimate30(b, { cpcMinor: n(c.assumed_cpc_minor), ctrBp: c.assumed_ctr_bp, convBp: c.assumed_conv_bp });
  const commitment = commitmentMinor(b);
  const s = x.strategy;
  const checklist = [
    { key: 'strategy', label: 'Strategy', ready: !!s, state: s ? 'Approved' : 'Not approved',
      reason: s ? `Version ${s.version} approved${s.decided_by_name ? ` by ${s.decided_by_name}` : ''}.` : 'No approved strategy for this project yet.' },
    { key: 'creative', label: 'Creative', ready: x.approvedCreatives > 0, state: x.approvedCreatives ? `${x.approvedCreatives} approved` : 'Not approved',
      reason: x.approvedCreatives ? 'At least one creative for this campaign has an approved current version.' : x.creatives ? 'No creative for this campaign has an approved current version.' : 'No creative is linked to this campaign yet.' },
    { key: 'account', ...accountState(ctx, c.platform) },
    { key: 'tracking', ...trackingState(ctx, s?.destination_url ?? null) },
    c.platform === 'organic'
      ? { key: 'budget', label: 'Not needed', ready: true, reason: 'Organic: no paid budget to authorize.' }
      : c.status === 'approved_not_launched'
        ? { key: 'budget', label: 'Authorized', ready: true, reason: `The owner authorized a spend cap of ${usd(Number(c.authorized_cap_minor))}${c.authorized_by_name ? ` (${c.authorized_by_name})` : ''}.` }
        : c.status === 'launch_requested'
          ? { key: 'budget', label: 'Waiting', ready: false, reason: 'Waiting for the owner to approve the spend cap.' }
          : { key: 'budget', label: commitment == null ? 'No budget' : 'Not authorized', ready: false, reason: commitment == null ? 'Set a budget first.' : 'Request launch to ask the owner to authorize a spend cap.' },
  ].map((r) => ({ key: r.key, title: ({ strategy: 'Strategy', creative: 'Creative', account: 'Ad account', tracking: 'Tracking', budget: 'Budget authorization' } as Record<string, string>)[r.key], state: 'state' in r ? (r as { state: string }).state : r.label, ready: r.ready, reason: r.reason }));
  const canRequest = c.status === 'draft' && !!s && x.approvedCreatives > 0 && commitment != null;
  return {
    id: c.id, name: c.name, platform: c.platform, platformLabel: PLATFORM_LABEL[c.platform], objective: c.objective, formats: c.formats,
    budgetType: c.budget_type, budgetMinor: n(c.budget_minor), startOn: c.start_on, endOn: c.end_on, commitmentMinor: commitment, commitmentDays: c.budget_type === 'daily' ? commitmentDays(b) : null,
    assumptions: { cpcMinor: n(c.assumed_cpc_minor), ctrBp: c.assumed_ctr_bp, convBp: c.assumed_conv_bp, note: c.assumptions_note },
    estimate: est,
    status: c.status, statusLabel: statusLabel(c), launched: false,
    requestedCapMinor: n(c.requested_cap_minor), authorizedCapMinor: n(c.authorized_cap_minor), authorizedAt: c.authorized_at, authorizedBy: c.authorized_by_name ?? null,
    launchApprovalId: c.launch_approval_id, approvalHash: x.canSeeHash ? x.approvalHash : null, lastDecision: c.last_decision,
    checklist, ready: checklist.filter((r) => r.ready).length, readyOf: checklist.length,
    canRequestLaunch: canRequest,
    requestBlockedBy: canRequest ? null : c.status !== 'draft' ? null : [!s ? 'an approved strategy' : null, x.approvedCreatives ? null : 'an approved creative', commitment == null ? 'a budget' : null].filter(Boolean).join(', '),
    version: c.version, createdAt: c.created_at, updatedAt: c.updated_at,
  };
}

export async function campaignsOf(q: Queryable, orgId: string, projectId: string) {
  return many<CampaignRow>(q, `${CAMPAIGN_SQL} where x.organization_id=$1 and x.project_id=$2 and x.status <> 'archived' order by x.created_at`, [orgId, projectId]);
}

export interface CampaignInput {
  name: string; platform: Platform; objective: string; formats: string[];
  budgetType: 'daily' | 'lifetime' | null; budgetMinor: number | null; startOn: string | null; endOn: string | null;
}

function checkBudget(i: CampaignInput) {
  if (i.platform === 'organic' && (i.budgetType || i.budgetMinor)) throw invalid('An organic campaign has no paid budget.');
  if ((i.budgetType == null) !== (i.budgetMinor == null)) throw invalid('Give both the budget type and the amount, or neither.');
  if (i.startOn && i.endOn && i.endOn < i.startOn) throw invalid('The end date is before the start date.');
}

export async function createCampaign(ctx: Ctx, projectId: string, i: CampaignInput) {
  checkBudget(i);
  return tx(ctx.db, async (c) => {
    const { m, project } = await projectAccess(ctx, c, projectId);
    await requireLead(ctx, m, 'marketing.campaign_create', projectId);
    const row = (await one<{ id: string }>(c,
      `insert into ops.marketing_campaigns (organization_id, client_id, project_id, name, platform, objective, formats, budget_type, budget_minor, start_on, end_on, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
      [m.organizationId, project.client_id, projectId, i.name, i.platform, i.objective, i.formats, i.budgetType, i.budgetMinor, i.startOn, i.endOn, m.id]))!;
    await audit(c, ctx, { action: 'marketing.campaign_create', subjectType: 'marketing_campaign', subjectId: row.id, outcome: 'succeeded', scope: { client_id: project.client_id, project_id: projectId },
      metadata: { platform: i.platform, budget_type: i.budgetType, budget_minor: i.budgetMinor } });
    return { id: row.id, version: 1 };
  });
}

async function lockCampaign(ctx: Ctx, c: Tx, campaignId: string) {
  const head = await one<{ project_id: string }>(c, `select project_id from ops.marketing_campaigns where id=$1`, [campaignId]);
  if (!head) throw notFound('campaign');
  const { m, project } = await projectAccess(ctx, c, head.project_id);
  const row = await one<CampaignRow>(c, `${CAMPAIGN_SQL} where x.id=$1 and x.organization_id=$2 for update of x`, [campaignId, m.organizationId]);
  if (!row) throw notFound('campaign');
  return { m, project, row };
}

async function invalidatePending(c: Tx, orgId: string, approvalId: string | null, why: string) {
  if (!approvalId) return;
  await c.query(`update ops.approvals set status='invalidated', decided_at=now(), reason=$3 where id=$1 and organization_id=$2 and status='pending'`, [approvalId, orgId, why]);
}

/** Edits a campaign. A pending launch request is withdrawn when the budget
 *  terms change; an authorization survives only a change that stays within
 *  the approved cap on the same platform (never an increase past it). */
export async function updateCampaign(ctx: Ctx, campaignId: string, i: CampaignInput & { expectedVersion: number }) {
  checkBudget(i);
  return tx(ctx.db, async (c) => {
    const { m, project, row } = await lockCampaign(ctx, c, campaignId);
    await requireLead(ctx, m, 'marketing.campaign_update', row.project_id);
    if (row.version !== i.expectedVersion) throw conflict('version_conflict', 'The campaign changed since you opened it. Reload and try again.', { current: row.version });
    if (row.status === 'archived') throw conflict('archived', 'This campaign is archived.');
    const next = { platform: i.platform, budget_type: i.budgetType, budget_minor: i.budgetMinor, start_on: i.startOn, end_on: i.endOn };
    const termsChanged = JSON.stringify(next) !== JSON.stringify(budgetOf(row)) || i.name !== row.name || i.objective !== row.objective;
    let status = row.status;
    let note: string | null = row.last_decision;
    let clearAuth = false;
    if (row.status === 'launch_requested' && termsChanged) {
      await invalidatePending(c, m.organizationId, row.launch_approval_id, 'campaign changed after the launch request');
      status = 'draft'; note = 'The launch request was withdrawn because the campaign changed. Request launch again.';
    } else if (row.status === 'approved_not_launched' && termsChanged) {
      if (!keepsAuthorization(budgetOf(row), next, Number(row.authorized_cap_minor))) {
        status = 'draft'; clearAuth = true;
        note = 'The authorization was removed: the new budget or dates go beyond what was approved (or the platform changed). Request launch again.';
        await audit(c, ctx, { action: 'marketing.campaign_authorization_dropped', subjectType: 'marketing_campaign', subjectId: row.id, outcome: 'succeeded', scope: { client_id: project.client_id, project_id: row.project_id },
          metadata: { authorized_cap_minor: Number(row.authorized_cap_minor), new_commitment_minor: commitmentMinor(next) } });
      }
    }
    const u = (await one<{ version: number }>(c,
      `update ops.marketing_campaigns set name=$2, platform=$3, objective=$4, formats=$5, budget_type=$6, budget_minor=$7, start_on=$8, end_on=$9, status=$10, last_decision=$11,
              authorized_cap_minor=case when $12 then null else authorized_cap_minor end, authorized_hash=case when $12 then null else authorized_hash end,
              authorized_by=case when $12 then null else authorized_by end, authorized_at=case when $12 then null else authorized_at end,
              requested_cap_minor=case when $10='draft' then null else requested_cap_minor end,
              version=version+1, updated_at=now() where id=$1 returning version`,
      [row.id, i.name, i.platform, i.objective, i.formats, i.budgetType, i.budgetMinor, i.startOn, i.endOn, status, note, clearAuth]))!;
    await audit(c, ctx, { action: 'marketing.campaign_update', subjectType: 'marketing_campaign', subjectId: row.id, outcome: 'succeeded', version: u.version, scope: { client_id: project.client_id, project_id: row.project_id },
      metadata: { budget_type: i.budgetType, budget_minor: i.budgetMinor, status_from: row.status, status_to: status } });
    return { id: row.id, version: u.version, status };
  });
}

export async function setAssumptions(ctx: Ctx, campaignId: string, i: { cpcMinor: number | null; ctrBp: number | null; convBp: number | null; note: string | null; expectedVersion: number }) {
  return tx(ctx.db, async (c) => {
    const { m, project, row } = await lockCampaign(ctx, c, campaignId);
    await requireLead(ctx, m, 'marketing.campaign_assumptions', row.project_id);
    if (row.version !== i.expectedVersion) throw conflict('version_conflict', 'The campaign changed since you opened it. Reload and try again.', { current: row.version });
    const u = (await one<{ version: number }>(c, `update ops.marketing_campaigns set assumed_cpc_minor=$2, assumed_ctr_bp=$3, assumed_conv_bp=$4, assumptions_note=$5, version=version+1, updated_at=now() where id=$1 returning version`,
      [row.id, i.cpcMinor, i.ctrBp, i.convBp, i.note]))!;
    await audit(c, ctx, { action: 'marketing.campaign_assumptions', subjectType: 'marketing_campaign', subjectId: row.id, outcome: 'succeeded', version: u.version, scope: { client_id: project.client_id, project_id: row.project_id },
      metadata: { cpc_minor: i.cpcMinor, ctr_bp: i.ctrBp, conv_bp: i.convBp } });
    return { id: row.id, version: u.version };
  });
}

async function readinessCounts(q: Queryable, orgId: string, campaignId: string) {
  return (await one<{ approved: number; total: number }>(q, `select count(*) filter (where v.status='approved')::int approved, count(*)::int total
      from ops.marketing_creatives k join lateral (select status from ops.marketing_creative_versions v where v.creative_id=k.id order by v.version desc limit 1) v on true
     where k.organization_id=$1 and k.campaign_id=$2`, [orgId, campaignId]))!;
}

/** "Request launch": an owner approval with a spend cap. Nothing launches. */
export async function requestLaunch(ctx: Ctx, campaignId: string, i: { spendCapMinor: number; expectedVersion: number }) {
  return tx(ctx.db, async (c) => {
    const { m, project, row } = await lockCampaign(ctx, c, campaignId);
    await requireLead(ctx, m, 'marketing.launch_request', row.project_id);
    if (row.version !== i.expectedVersion) throw conflict('version_conflict', 'The campaign changed since you opened it. Reload and try again.', { current: row.version });
    if (row.status !== 'draft') throw conflict('not_draft', row.status === 'launch_requested' ? 'A launch request is already waiting for the owner.' : 'This campaign is already authorized. Change the budget to ask again.');
    const strategy = await one<{ id: string }>(c, `select id from ops.marketing_strategies where organization_id=$1 and project_id=$2 and status='approved'`, [m.organizationId, row.project_id]);
    const k = await readinessCounts(c, m.organizationId, row.id);
    const commitment = commitmentMinor(budgetOf(row));
    const missing = [strategy ? null : 'an approved strategy', k.approved ? null : 'an approved creative', commitment == null ? 'a budget' : null].filter(Boolean);
    if (missing.length) throw conflict('not_ready', `Before requesting launch, add ${missing.join(', ')}.`);
    if (row.platform === 'organic' ? i.spendCapMinor !== 0 : i.spendCapMinor < commitment!) {
      throw invalid(row.platform === 'organic' ? 'An organic campaign has a spend cap of 0.' : `The spend cap must cover the budget: at least ${usd(commitment!)} for ${row.budget_type === 'daily' ? `${commitmentDays(budgetOf(row))} days of the daily budget` : 'the lifetime budget'}.`);
    }
    const hash = launchHash({ ...budgetOf(row), id: row.id, name: row.name, objective: row.objective }, i.spendCapMinor);
    const a = await requestApproval(c, ctx, {
      organizationId: m.organizationId, kind: 'marketing_launch', subjectType: 'marketing_campaign', subjectId: row.id, subjectHash: hash,
      recipientScope: { client_id: project.client_id, project_id: row.project_id, campaign: row.name, platform: row.platform, budget_type: row.budget_type, budget_minor: n(row.budget_minor),
        start_on: row.start_on, end_on: row.end_on, spend_cap_minor: i.spendCapMinor, href: `/app/studio/project/${row.project_id}/marketing`,
        note: `Decided in Studio → ${project.client_name} → Marketing → Campaigns. Approving authorizes the cap only; nothing launches until an ad account is connected (${OT_ADS}).` },
    });
    const u = (await one<{ version: number }>(c, `update ops.marketing_campaigns set status='launch_requested', requested_cap_minor=$2, launch_approval_id=$3, last_decision=null, version=version+1, updated_at=now() where id=$1 returning version`,
      [row.id, i.spendCapMinor, a.id]))!;
    await audit(c, ctx, { action: 'marketing.launch_request', subjectType: 'marketing_campaign', subjectId: row.id, outcome: 'succeeded', version: u.version, scope: { client_id: project.client_id, project_id: row.project_id },
      metadata: { approval_id: a.id, spend_cap_minor: i.spendCapMinor, commitment_minor: commitment, subject_hash: hash } });
    return { id: row.id, approvalId: a.id, status: 'launch_requested', version: u.version };
  });
}

/** The owner's decision (fresh step-up, matching hash). Approving records
 *  the authorization and cap only; the campaign is not launched. */
export async function decideLaunch(ctx: Ctx, campaignId: string, i: { approve: boolean; reason: string | null; subjectHash: string }) {
  return tx(ctx.db, async (c) => {
    const { m, project, row } = await lockCampaign(ctx, c, campaignId);
    const owner = await requireOwnerStepUp(ctx, c, 'marketing.launch_decide');
    if (row.status !== 'launch_requested' || !row.launch_approval_id) throw conflict('not_requested', 'No launch request is waiting for this campaign.');
    const a = await one<{ id: string; status: string; subject_hash: string; requested_at: Date }>(c, `select id, status, subject_hash, requested_at from ops.approvals where id=$1 and organization_id=$2 and kind='marketing_launch' for update`, [row.launch_approval_id, m.organizationId]);
    if (!a || a.status !== 'pending') throw conflict('decided', 'This request was already decided or withdrawn.');
    const current = launchHash({ ...budgetOf(row), id: row.id, name: row.name, objective: row.objective }, Number(row.requested_cap_minor));
    if (i.subjectHash !== a.subject_hash) throw conflict('changed', 'The request changed since you opened it — review it again.');
    if (current !== a.subject_hash) {
      await c.query(`update ops.approvals set status='invalidated', decided_by=$2, decided_at=now(), reason='campaign changed' where id=$1`, [a.id, owner.id]);
      await c.query(`update ops.marketing_campaigns set status='draft', requested_cap_minor=null, last_decision='The request no longer matched the campaign and was withdrawn.', version=version+1, updated_at=now() where id=$1`, [row.id]);
      await audit(c, ctx, { action: 'approval.invalidate', subjectType: 'marketing_campaign', subjectId: row.id, outcome: 'succeeded', scope: { client_id: project.client_id, project_id: row.project_id },
        metadata: { kind: 'marketing_launch', approval_id: a.id, reason: 'campaign changed' } });
      return { status: 'invalidated' };
    }
    if (!i.approve && !i.reason) throw invalid('Give a reason for rejecting.');
    if (i.approve) {
      await c.query(`update ops.marketing_campaigns set status='approved_not_launched', authorized_cap_minor=requested_cap_minor, authorized_hash=$2, authorized_by=$3, authorized_at=now(),
                       last_decision=$4, version=version+1, updated_at=now() where id=$1`, [row.id, current, owner.id, i.reason]);
    } else {
      await c.query(`update ops.marketing_campaigns set status='draft', requested_cap_minor=null, last_decision=$2, version=version+1, updated_at=now() where id=$1`, [row.id, `Rejected by the owner: ${i.reason}`]);
    }
    await c.query(`update ops.approvals set status=$2, decided_by=$3, decided_at=now(), reason=$4 where id=$1`, [a.id, i.approve ? 'approved' : 'rejected', owner.id, i.reason]);
    await audit(c, ctx, { action: 'approval.decide', subjectType: 'marketing_campaign', subjectId: row.id, outcome: 'succeeded', scope: { client_id: project.client_id, project_id: row.project_id },
      metadata: { kind: 'marketing_launch', approve: i.approve, reason: i.reason, spend_cap_minor: Number(row.requested_cap_minor), launched: false } });
    await emitEvent(c, { organizationId: m.organizationId, name: 'approval.decided', dedupeKey: `approval.decided:${a.id}`, props: { kind: 'marketing_launch', approve: i.approve, latency_s: Math.round((ctx.now().getTime() - new Date(a.requested_at).getTime()) / 1000) } });
    return { status: i.approve ? 'approved_not_launched' : 'draft', launched: false };
  });
}

export async function archiveCampaign(ctx: Ctx, campaignId: string, expectedVersion: number) {
  return tx(ctx.db, async (c) => {
    const { m, project, row } = await lockCampaign(ctx, c, campaignId);
    await requireLead(ctx, m, 'marketing.campaign_archive', row.project_id);
    if (row.version !== expectedVersion) throw conflict('version_conflict', 'The campaign changed since you opened it. Reload and try again.', { current: row.version });
    if (row.status === 'launch_requested') await invalidatePending(c, m.organizationId, row.launch_approval_id, 'campaign archived');
    await c.query(`update ops.marketing_campaigns set status='archived', authorized_cap_minor=null, authorized_hash=null, version=version+1, updated_at=now() where id=$1`, [row.id]);
    await audit(c, ctx, { action: 'marketing.campaign_archive', subjectType: 'marketing_campaign', subjectId: row.id, outcome: 'succeeded', scope: { client_id: project.client_id, project_id: row.project_id } });
    return { id: row.id, status: 'archived' };
  });
}

export { isLead };
