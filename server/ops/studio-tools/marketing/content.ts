import type { Ctx } from '../../context';
import type { Queryable } from '../../db';
import { many, one, tx } from '../../db';
import { audit } from '../../audit';
import { conflict, invalid, notFound } from '../../errors';
import { isLead, projectAccess, requireLead } from './common';

// Creatives (versions with rationale and approval; optional link to a
// Design Studio document by reference id and preview URL) and the organic
// content calendar (draft → approved). Nothing is published or sent.

export interface CreativeVersionRow {
  id: string; creative_id: string; version: number; headline: string; body: string; call_to_action: string | null; rationale: string;
  design_ref: string | null; preview_url: string | null; status: string; created_by_name: string | null; created_at: Date;
  decided_by_name: string | null; decided_at: Date | null; decision_note: string | null;
}
export interface CreativeRow { id: string; project_id: string; client_id: string; campaign_id: string | null; campaign_name: string | null; title: string; format: string; created_at: Date }

export async function creativesOf(q: Queryable, orgId: string, where: { projectId?: string; projectIds?: string[] }) {
  const ks = await many<CreativeRow>(q, `select k.id, k.project_id, k.client_id, k.campaign_id, x.name as campaign_name, k.title, k.format, k.created_at
      from ops.marketing_creatives k left join ops.marketing_campaigns x on x.id=k.campaign_id
     where k.organization_id=$1 and ($2::uuid is null or k.project_id=$2) and ($3::uuid[] is null or k.project_id = any($3)) order by k.created_at desc limit 300`,
    [orgId, where.projectId ?? null, where.projectIds ?? null]);
  if (!ks.length) return [];
  const vs = await many<CreativeVersionRow>(q, `select v.id, v.creative_id, v.version, v.headline, v.body, v.call_to_action, v.rationale, v.design_ref, v.preview_url, v.status,
        coalesce(cm.display_name, cm.email) created_by_name, v.created_at, coalesce(dm.display_name, dm.email) decided_by_name, v.decided_at, v.decision_note
      from ops.marketing_creative_versions v left join ops.memberships cm on cm.id=v.created_by left join ops.memberships dm on dm.id=v.decided_by
     where v.organization_id=$1 and v.creative_id = any($2) order by v.version desc`, [orgId, ks.map((k) => k.id)]);
  return ks.map((k) => {
    const versions = vs.filter((v) => v.creative_id === k.id).map((v) => ({
      id: v.id, version: v.version, headline: v.headline, body: v.body, callToAction: v.call_to_action, rationale: v.rationale, designRef: v.design_ref, previewUrl: v.preview_url,
      status: v.status, createdBy: v.created_by_name, createdAt: v.created_at, decidedBy: v.decided_by_name, decidedAt: v.decided_at, decisionNote: v.decision_note,
    }));
    return { id: k.id, projectId: k.project_id, clientId: k.client_id, campaignId: k.campaign_id, campaignName: k.campaign_name, title: k.title, format: k.format, createdAt: k.created_at, current: versions[0] ?? null, versions };
  });
}

export interface CreativeVersionInput { headline: string; body: string; callToAction: string | null; rationale: string; designRef: string | null; previewUrl: string | null }

async function campaignInProject(q: Queryable, orgId: string, projectId: string, campaignId: string | null) {
  if (!campaignId) return;
  const x = await one(q, `select 1 from ops.marketing_campaigns where id=$1 and organization_id=$2 and project_id=$3`, [campaignId, orgId, projectId]);
  if (!x) throw invalid('That campaign is not part of this project.');
}

export async function createCreative(ctx: Ctx, projectId: string, i: CreativeVersionInput & { title: string; format: string; campaignId: string | null }) {
  return tx(ctx.db, async (c) => {
    const { m, project } = await projectAccess(ctx, c, projectId);
    await campaignInProject(c, m.organizationId, projectId, i.campaignId);
    const k = (await one<{ id: string }>(c, `insert into ops.marketing_creatives (organization_id, client_id, project_id, campaign_id, title, format, created_by) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
      [m.organizationId, project.client_id, projectId, i.campaignId, i.title, i.format, m.id]))!;
    const v = (await one<{ id: string }>(c, `insert into ops.marketing_creative_versions (organization_id, creative_id, version, headline, body, call_to_action, rationale, design_ref, preview_url, created_by)
       values ($1,$2,1,$3,$4,$5,$6,$7,$8,$9) returning id`, [m.organizationId, k.id, i.headline, i.body, i.callToAction, i.rationale, i.designRef, i.previewUrl, m.id]))!;
    await audit(c, ctx, { action: 'marketing.creative_create', subjectType: 'marketing_creative', subjectId: k.id, outcome: 'succeeded', version: 1, scope: { client_id: project.client_id, project_id: projectId } });
    return { id: k.id, versionId: v.id, version: 1 };
  });
}

async function lockCreative(ctx: Ctx, q: Queryable, creativeId: string) {
  const head = await one<{ project_id: string }>(q, `select project_id from ops.marketing_creatives where id=$1`, [creativeId]);
  if (!head) throw notFound('creative');
  const { m, project } = await projectAccess(ctx, q, head.project_id);
  const k = await one<{ id: string; project_id: string }>(q, `select id, project_id from ops.marketing_creatives where id=$1 and organization_id=$2 for update`, [creativeId, m.organizationId]);
  if (!k) throw notFound('creative');
  const last = await one<{ id: string; version: number; status: string }>(q, `select id, version, status from ops.marketing_creative_versions where creative_id=$1 order by version desc limit 1`, [creativeId]);
  return { m, project, k, last: last! };
}

/** A new version (with its rationale) goes to review; the previous one,
 *  if still waiting, is superseded. Decided versions stay in history. */
export async function addCreativeVersion(ctx: Ctx, creativeId: string, i: CreativeVersionInput & { basedOnVersion: number }) {
  return tx(ctx.db, async (c) => {
    const { m, project, k, last } = await lockCreative(ctx, c, creativeId);
    if (last.version !== i.basedOnVersion) throw conflict('version_conflict', `The creative is now at version ${last.version}. Reload and try again.`, { current: last.version });
    await c.query(`update ops.marketing_creative_versions set status='superseded' where creative_id=$1 and status='in_review'`, [creativeId]);
    const v = (await one<{ id: string }>(c, `insert into ops.marketing_creative_versions (organization_id, creative_id, version, headline, body, call_to_action, rationale, design_ref, preview_url, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`, [m.organizationId, creativeId, last.version + 1, i.headline, i.body, i.callToAction, i.rationale, i.designRef, i.previewUrl, m.id]))!;
    await audit(c, ctx, { action: 'marketing.creative_version', subjectType: 'marketing_creative', subjectId: creativeId, outcome: 'succeeded', version: last.version + 1, scope: { client_id: project.client_id, project_id: k.project_id } });
    return { id: creativeId, versionId: v.id, version: last.version + 1 };
  });
}

export async function decideCreative(ctx: Ctx, creativeId: string, i: { version: number; approve: boolean; note: string | null }) {
  return tx(ctx.db, async (c) => {
    const { m, project, k, last } = await lockCreative(ctx, c, creativeId);
    await requireLead(ctx, m, 'marketing.creative_decide', k.project_id);
    if (last.version !== i.version) throw conflict('version_conflict', `Only the current version (${last.version}) can be decided.`, { current: last.version });
    if (last.status !== 'in_review') throw conflict('not_in_review', `Version ${last.version} is ${last.status.replace(/_/g, ' ')}.`);
    if (!i.approve && !i.note) throw invalid('Say what should change.');
    await c.query(`update ops.marketing_creative_versions set status=$2, decided_by=$3, decided_at=now(), decision_note=$4 where id=$1`, [last.id, i.approve ? 'approved' : 'changes_requested', m.id, i.note]);
    await audit(c, ctx, { action: i.approve ? 'marketing.creative_approve' : 'marketing.creative_changes', subjectType: 'marketing_creative', subjectId: creativeId, outcome: 'succeeded', version: last.version,
      scope: { client_id: project.client_id, project_id: k.project_id }, metadata: { note: i.note } });
    return { id: creativeId, status: i.approve ? 'approved' : 'changes_requested' };
  });
}

// ── Content calendar ───────────────────────────────────────────────────

export interface PostRow { id: string; project_id: string; client_id: string; campaign_id: string | null; channel: string; format: string; scheduled_for: Date; caption: string; status: string; approved_by_name: string | null; approved_at: Date | null; version: number }
const POST_SQL = `select p.id, p.project_id, p.client_id, p.campaign_id, p.channel, p.format, p.scheduled_for, p.caption, p.status, coalesce(am.display_name, am.email) approved_by_name, p.approved_at, p.version
  from ops.marketing_posts p left join ops.memberships am on am.id=p.approved_by`;
export const postView = (p: PostRow) => ({ id: p.id, campaignId: p.campaign_id, channel: p.channel, format: p.format, scheduledFor: p.scheduled_for, caption: p.caption, status: p.status, approvedBy: p.approved_by_name, approvedAt: p.approved_at, version: p.version, published: false });

export async function postsIn(ctx: Ctx, projectId: string, from: string, to: string) {
  const { m } = await projectAccess(ctx, ctx.db, projectId);
  if (Date.parse(to) - Date.parse(from) > 62 * 86_400_000 || to < from) throw invalid('Ask for at most 62 days, from before to.');
  const rows = await many<PostRow>(ctx.db, `${POST_SQL} where p.organization_id=$1 and p.project_id=$2 and p.scheduled_for >= $3::date and p.scheduled_for < ($4::date + 1) order by p.scheduled_for`, [m.organizationId, projectId, from, to]);
  return { from, to, posts: rows.map(postView), canApprove: isLead(m), publishing: { available: false, reason: 'Publishing is not connected: posts are planned and approved here, never published (no social account connected, OT-ADS-01).' } };
}

export interface PostInput { channel: string; format: string; scheduledFor: string; caption: string; campaignId: string | null }

export async function createPost(ctx: Ctx, projectId: string, i: PostInput) {
  return tx(ctx.db, async (c) => {
    const { m, project } = await projectAccess(ctx, c, projectId);
    await campaignInProject(c, m.organizationId, projectId, i.campaignId);
    const p = (await one<{ id: string }>(c, `insert into ops.marketing_posts (organization_id, client_id, project_id, campaign_id, channel, format, scheduled_for, caption, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
      [m.organizationId, project.client_id, projectId, i.campaignId, i.channel, i.format, i.scheduledFor, i.caption, m.id]))!;
    await audit(c, ctx, { action: 'marketing.post_create', subjectType: 'marketing_post', subjectId: p.id, outcome: 'succeeded', scope: { client_id: project.client_id, project_id: projectId } });
    return { id: p.id, version: 1 };
  });
}

async function lockPost(ctx: Ctx, q: Queryable, postId: string) {
  const head = await one<{ project_id: string }>(q, `select project_id from ops.marketing_posts where id=$1`, [postId]);
  if (!head) throw notFound('post');
  const { m, project } = await projectAccess(ctx, q, head.project_id);
  const p = await one<PostRow>(q, `${POST_SQL} where p.id=$1 and p.organization_id=$2 for update of p`, [postId, m.organizationId]);
  if (!p) throw notFound('post');
  return { m, project, p };
}

/** Editing an approved post returns it to draft (it needs approval again). */
export async function updatePost(ctx: Ctx, postId: string, i: PostInput & { expectedVersion: number }) {
  return tx(ctx.db, async (c) => {
    const { m, project, p } = await lockPost(ctx, c, postId);
    if (p.version !== i.expectedVersion) throw conflict('version_conflict', 'The post changed since you opened it. Reload and try again.', { current: p.version });
    await campaignInProject(c, m.organizationId, p.project_id, i.campaignId);
    const u = (await one<{ version: number }>(c, `update ops.marketing_posts set channel=$2, format=$3, scheduled_for=$4, caption=$5, campaign_id=$6, status='draft', approved_by=null, approved_at=null, version=version+1, updated_at=now() where id=$1 returning version`,
      [p.id, i.channel, i.format, i.scheduledFor, i.caption, i.campaignId]))!;
    await audit(c, ctx, { action: 'marketing.post_update', subjectType: 'marketing_post', subjectId: p.id, outcome: 'succeeded', version: u.version, scope: { client_id: project.client_id, project_id: p.project_id }, metadata: { was: p.status } });
    return { id: p.id, version: u.version, status: 'draft' };
  });
}

export async function approvePost(ctx: Ctx, postId: string, expectedVersion: number) {
  return tx(ctx.db, async (c) => {
    const { m, project, p } = await lockPost(ctx, c, postId);
    await requireLead(ctx, m, 'marketing.post_approve', p.project_id);
    if (p.version !== expectedVersion) throw conflict('version_conflict', 'The post changed since you opened it. Reload and try again.', { current: p.version });
    if (p.status === 'approved') return { id: p.id, status: 'approved', version: p.version, replayed: true };
    const u = (await one<{ version: number }>(c, `update ops.marketing_posts set status='approved', approved_by=$2, approved_at=now(), version=version+1, updated_at=now() where id=$1 returning version`, [p.id, m.id]))!;
    await audit(c, ctx, { action: 'marketing.post_approve', subjectType: 'marketing_post', subjectId: p.id, outcome: 'succeeded', version: u.version, scope: { client_id: project.client_id, project_id: p.project_id } });
    return { id: p.id, status: 'approved', version: u.version };
  });
}

export async function deletePost(ctx: Ctx, postId: string, expectedVersion: number) {
  return tx(ctx.db, async (c) => {
    const { m, project, p } = await lockPost(ctx, c, postId);
    await requireLead(ctx, m, 'marketing.post_delete', p.project_id);
    if (p.version !== expectedVersion) throw conflict('version_conflict', 'The post changed since you opened it. Reload and try again.', { current: p.version });
    await c.query(`delete from ops.marketing_posts where id=$1`, [p.id]);
    await audit(c, ctx, { action: 'marketing.post_delete', subjectType: 'marketing_post', subjectId: p.id, outcome: 'succeeded', scope: { client_id: project.client_id, project_id: p.project_id }, metadata: { status: p.status } });
    return { id: p.id, deleted: true };
  });
}
