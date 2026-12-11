import { z } from 'zod';
import type { Db, Route } from './route';
import { FORMATS, OBJECTIVES, PLATFORMS, POST_CHANNELS, POST_FORMATS } from './marketing/calc';
import { decideStrategy, saveStrategy, submitStrategy } from './marketing/strategy';
import { archiveCampaign, createCampaign, decideLaunch, requestLaunch, setAssumptions, updateCampaign } from './marketing/campaigns';
import { addCreativeVersion, approvePost, createCreative, createPost, decideCreative, deletePost, postsIn, updatePost } from './marketing/content';
import { decideTest, dismissAttention, projectPerformance, runMonitorNow } from './marketing/performance';
import { marketingOverview, projectWorkspace } from './marketing/workspace';

// Marketing Studio routes (master brief §7 Marketing Studio; §4 MB-4.4 app
// side). Validation here (strict bodies); authorization, tenant scoping and
// audit in ./marketing/*. Campaign routes live under /plans: a campaign here is a
// plan the owner authorizes, never a live ad campaign. No route launches a campaign, spends, publishes
// or calls a provider.

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be an id');
const id = z.object({ id: uuid });
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const optText = (max: number) => z.string().trim().max(max).nullish().transform((v) => (v ? v : null));
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');
const https = z.string().trim().max(500).regex(/^https:\/\/[^\s]+$/, 'must be an https:// link').nullish().or(z.literal('')).transform((v) => (v ? v : null));
const version = z.number().int().min(0);
const minor = (max: number) => z.number().int().min(1).max(max);

const campaignBody = z.object({
  name: text(1, 160), platform: z.enum(PLATFORMS), objective: z.enum(OBJECTIVES), formats: z.array(z.enum(FORMATS)).max(5).default([]).transform((a) => [...new Set(a)]),
  budgetType: z.enum(['daily', 'lifetime']).nullish().transform((v) => v ?? null), budgetMinor: minor(10_000_000_000).nullish().transform((v) => v ?? null),
  startOn: day.nullish().transform((v) => v ?? null), endOn: day.nullish().transform((v) => v ?? null),
});
const versionBody = {
  headline: text(1, 200), body: z.string().max(4000).default(''), callToAction: optText(80), rationale: text(1, 2000),
  designRef: optText(120), previewUrl: https,
};
const postBody = z.object({
  channel: z.enum(POST_CHANNELS), format: z.enum(POST_FORMATS), scheduledFor: z.string().datetime({ offset: true }), caption: text(1, 2200), campaignId: uuid.nullish().transform((v) => v ?? null),
});

export function registerMarketingToolRoutes(route: Route, db: Db) {
  void db;
  const base = '/api/studio-tools/marketing';
  // ── Read models ─────────────────────────────────────────────────────
  route('GET', `${base}/overview`, { query: z.object({ clientId: uuid.optional(), platform: z.enum(PLATFORMS).optional(), status: z.enum(['draft', 'launch_requested', 'approved_not_launched']).optional() }).strict() },
    (ctx, { query }) => marketingOverview(ctx, query));
  route('GET', `${base}/projects/:id`, { params: id }, (ctx, { params }) => projectWorkspace(ctx, params.id));
  route('GET', `${base}/projects/:id/performance`, { params: id, query: z.object({ days: z.enum(['7', '30', '90']).default('30') }).strict() },
    (ctx, { params, query }) => projectPerformance(ctx, params.id, query.days));
  route('GET', `${base}/projects/:id/posts`, { params: id, query: z.object({ from: day, to: day }).strict() }, (ctx, { params, query }) => postsIn(ctx, params.id, query.from, query.to));

  // ── Strategy (versioned; owner/manager approval) ────────────────────
  route('POST', `${base}/projects/:id/strategy`, { params: id, body: z.object({
    basedOnVersion: version,
    objectives: z.array(text(1, 300)).min(1).max(10),
    audiences: z.array(z.object({ name: text(1, 120), description: z.string().trim().max(1000).default('') }).strict()).max(10),
    motivations: z.array(text(1, 300)).max(10),
    offers: z.array(text(1, 300)).max(10),
    destinationUrl: https, destinationNote: optText(500),
    hypotheses: z.array(z.object({ hypothesis: text(1, 500), metric: optText(200) }).strict()).max(10),
    targetCplMinor: minor(100_000_000).nullish().transform((v) => v ?? null),
    changeSummary: text(1, 300),
  }).strict() }, (ctx, { params, body }) => saveStrategy(ctx, params.id, body));
  route('POST', `${base}/projects/:id/strategy/:version/submit`, { params: z.object({ id: uuid, version: z.coerce.number().int().min(1) }) },
    (ctx, { params }) => submitStrategy(ctx, params.id, params.version));
  route('POST', `${base}/projects/:id/strategy/:version/decide`, { params: z.object({ id: uuid, version: z.coerce.number().int().min(1) }), body: z.object({ approve: z.boolean(), note: optText(2000) }).strict() },
    (ctx, { params, body }) => decideStrategy(ctx, params.id, params.version, body.approve, body.note));

  // ── Campaigns (never launched; launch = owner approval with a cap) ──
  route('POST', `${base}/projects/:id/plans`, { params: id, body: campaignBody.strict() }, (ctx, { params, body }) => createCampaign(ctx, params.id, body));
  route('PUT', `${base}/plans/:id`, { params: id, body: campaignBody.extend({ expectedVersion: version }).strict() }, (ctx, { params, body }) => updateCampaign(ctx, params.id, body));
  route('PUT', `${base}/plans/:id/assumptions`, { params: id, body: z.object({
    cpcMinor: minor(1_000_000).nullable(), ctrBp: z.number().int().min(1).max(10_000).nullable(), convBp: z.number().int().min(1).max(10_000).nullable(), note: optText(1000), expectedVersion: version,
  }).strict() }, (ctx, { params, body }) => setAssumptions(ctx, params.id, body));
  route('POST', `${base}/plans/:id/request-launch`, { params: id, body: z.object({ spendCapMinor: z.number().int().min(0).max(100_000_000_000), expectedVersion: version }).strict() },
    (ctx, { params, body }) => requestLaunch(ctx, params.id, body));
  route('POST', `${base}/plans/:id/launch-decision`, { params: id, body: z.object({ approve: z.boolean(), reason: optText(2000), subjectHash: text(16, 128) }).strict() },
    (ctx, { params, body }) => decideLaunch(ctx, params.id, body));
  route('POST', `${base}/plans/:id/archive`, { params: id, body: z.object({ expectedVersion: version }).strict() }, (ctx, { params, body }) => archiveCampaign(ctx, params.id, body.expectedVersion));

  // ── Creatives (versions, rationale, approval) ───────────────────────
  route('POST', `${base}/projects/:id/creatives`, { params: id, body: z.object({ title: text(1, 160), format: z.enum(FORMATS), campaignId: uuid.nullish().transform((v) => v ?? null), ...versionBody }).strict() },
    (ctx, { params, body }) => createCreative(ctx, params.id, body));
  route('POST', `${base}/creatives/:id/versions`, { params: id, body: z.object({ basedOnVersion: z.number().int().min(1), ...versionBody }).strict() },
    (ctx, { params, body }) => addCreativeVersion(ctx, params.id, body));
  route('POST', `${base}/creatives/:id/decide`, { params: id, body: z.object({ version: z.number().int().min(1), approve: z.boolean(), note: optText(2000) }).strict() },
    (ctx, { params, body }) => decideCreative(ctx, params.id, body));

  // ── Content calendar (draft → approved; never published) ───────────
  route('POST', `${base}/projects/:id/posts`, { params: id, body: postBody.strict() }, (ctx, { params, body }) => createPost(ctx, params.id, body));
  route('PUT', `${base}/posts/:id`, { params: id, body: postBody.extend({ expectedVersion: version }).strict() }, (ctx, { params, body }) => updatePost(ctx, params.id, body));
  route('POST', `${base}/posts/:id/approve`, { params: id, body: z.object({ expectedVersion: version }).strict() }, (ctx, { params, body }) => approvePost(ctx, params.id, body.expectedVersion));
  route('POST', `${base}/posts/:id/delete`, { params: id, body: z.object({ expectedVersion: version }).strict() }, (ctx, { params, body }) => deletePost(ctx, params.id, body.expectedVersion));

  // ── Monitor, attention and proposed tests ───────────────────────────
  route('POST', `${base}/monitor/run`, { body: z.object({}).strict() }, (ctx) => runMonitorNow(ctx));
  route('POST', `${base}/attention/:id/dismiss`, { params: id, body: z.object({}).strict() }, (ctx, { params }) => dismissAttention(ctx, params.id));
  route('POST', `${base}/tests/:id/decide`, { params: id, body: z.object({ accept: z.boolean() }).strict() }, (ctx, { params, body }) => decideTest(ctx, params.id, body.accept));
}
