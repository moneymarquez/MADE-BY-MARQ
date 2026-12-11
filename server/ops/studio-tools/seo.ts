import { z } from 'zod';
import type { Db, Route } from './route';
import * as au from './seo/audits';
import * as kw from './seo/keywords';
import * as lo from './seo/local';
import * as pg from './seo/pages';
import * as mo from './seo/monitors';
import * as vw from './seo/views';

// SEO Studio routes (master brief §7 SEO Studio; MB-7.5 SEO). Strict
// bodies here; scope, roles and audit in ./seo/*. Nothing here publishes,
// sends, spends or calls a live provider unless its flag and key are set
// (PageSpeed only; never in tests).

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be an id');
const id = z.object({ id: uuid });
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const url = z.string().trim().max(1000).regex(/^https?:\/\/[^\s/]+(\/\S*)?$/, 'must be an http(s) address');
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');
const count = z.number().int().min(0).max(1_000_000_000);
const nul = <T extends z.ZodTypeAny>(t: T) => t.nullable().optional();
const BASE = '/api/studio-tools/seo';

const obsValue = {
  keyword_volume: z.object({ volume: count }).strict(),
  keyword_rank: z.object({ rank: z.number().int().min(1).max(1000).nullable(), depth: z.number().int().min(1).max(1000) }).strict(),
  geo_rank: z.object({ rank: z.number().int().min(1).max(1000).nullable(), depth: z.number().int().min(1).max(1000) }).strict(),
  search_performance: z.object({ impressions: count, clicks: count }).strict().refine((v) => v.clicks <= v.impressions, 'clicks cannot exceed impressions'),
  analytics_organic: z.object({ sessions: count, conversions: count }).strict(),
  listing_performance: z.object({ views: nul(count), calls: nul(count), websiteClicks: nul(count), directionRequests: nul(count) }).strict(),
  index_coverage: z.object({ indexed: count, notIndexed: count }).strict(),
};
const observation = z.object({
  kind: z.enum(kw.OBS_KINDS), keywordId: nul(uuid), siteId: nul(uuid), listingId: nul(uuid), location: nul(text(1, 200)),
  periodStart: nul(day), periodEnd: nul(day), observedOn: day, value: z.record(z.string(), z.number().nullable()), source: text(3, 300),
}).strict().superRefine((o, c) => {
  const r = obsValue[o.kind].safeParse(o.value);
  if (!r.success) c.addIssue({ code: 'custom', path: ['value'], message: r.error.issues.map((x) => x.message).join('; ') });
  if (['search_performance', 'analytics_organic', 'listing_performance'].includes(o.kind) && (!o.periodStart || !o.periodEnd)) c.addIssue({ code: 'custom', path: ['periodStart'], message: 'a period (start and end) is required for performance figures' });
});
const listing = {
  platform: text(1, 80), url: nul(url), name: nul(text(0, 200)), address: nul(text(0, 400)), phone: nul(text(0, 40)), categories: z.array(text(1, 120)).max(20),
  photosCount: nul(count), reviewsCount: nul(count), rating: nul(z.number().min(1).max(5)), source: text(3, 300), observedOn: day,
};

export function registerSeoToolRoutes(route: Route, db: Db) {
  void db;
  // Global dashboard and provider status.
  route('GET', `${BASE}/dashboard`, { query: z.object({ clientId: uuid.optional(), severity: z.enum(['critical', 'high', 'medium', 'low']).optional() }).strict() }, (ctx, { query }) => vw.dashboard(ctx, query));
  route('GET', `${BASE}/providers`, {}, (ctx) => vw.providersView(ctx));
  route('POST', `${BASE}/monitors/run-due`, { body: z.object({}).strict() }, (ctx) => mo.runDue(ctx));

  // Per project.
  route('GET', `${BASE}/projects/:id/overview`, { params: id }, (ctx, { params }) => vw.overview(ctx, params.id));
  route('GET', `${BASE}/projects/:id/audits`, { params: id }, (ctx, { params }) => au.auditsView(ctx, params.id));
  route('GET', `${BASE}/projects/:id/keywords`, { params: id }, (ctx, { params }) => kw.keywordsView(ctx, params.id));
  route('GET', `${BASE}/projects/:id/local`, { params: id }, (ctx, { params }) => lo.localView(ctx, params.id));
  route('GET', `${BASE}/projects/:id/pages`, { params: id }, (ctx, { params }) => pg.pagesView(ctx, params.id));
  route('GET', `${BASE}/projects/:id/competitors`, { params: id }, (ctx, { params }) => kw.competitorsView(ctx, params.id));
  route('GET', `${BASE}/projects/:id/performance`, { params: id, query: z.object({ days: z.enum(['28', '90']).optional() }).strict() },
    (ctx, { params, query }) => vw.performance(ctx, params.id, query.days === '90' ? 90 : 28));

  route('POST', `${BASE}/projects/:id/sites`, { params: id, body: z.object({ role: z.enum(['client', 'competitor']), url, name: text(1, 200), note: nul(text(0, 2000)) }).strict() },
    (ctx, { params, body }) => au.addSite(ctx, params.id, body));
  route('DELETE', `${BASE}/sites/:id`, { params: id }, (ctx, { params }) => au.removeSite(ctx, params.id));
  route('POST', `${BASE}/sites/:id/audits`, { params: id, body: z.object({ strategy: z.enum(['mobile', 'desktop']), idempotencyKey: z.string().trim().min(8).max(100).optional() }).strict() },
    (ctx, { params, body }) => au.runAudit(ctx, params.id, body));
  route('GET', `${BASE}/audits/:id`, { params: id }, (ctx, { params }) => au.runDetail(ctx, params.id));
  route('GET', `${BASE}/audits/:id/compare`, { params: id, query: z.object({ before: uuid }).strict() }, (ctx, { params, query }) => au.compare(ctx, query.before, params.id));
  route('POST', `${BASE}/issues/:id/delegate`, { params: id, body: z.object({ assignee: z.object({ kind: z.enum(['membership', 'agent']), id: uuid }).strict().nullable(), dueAt: nul(z.string().datetime()) }).strict() },
    (ctx, { params, body }) => au.delegateIssue(ctx, params.id, body));

  route('POST', `${BASE}/projects/:id/keywords`, { params: id, body: z.object({ keyword: text(1, 200), intent: z.enum(kw.INTENTS), location: nul(text(1, 200)), targetUrl: nul(url), note: nul(text(0, 2000)) }).strict() },
    (ctx, { params, body }) => kw.addKeyword(ctx, params.id, body));
  route('PATCH', `${BASE}/keywords/:id`, { params: id, body: z.object({ intent: z.enum(kw.INTENTS).optional(), targetUrl: nul(url), note: nul(text(0, 2000)), expectedVersion: z.number().int().min(1) }).strict() },
    (ctx, { params, body }) => kw.editKeyword(ctx, params.id, body));
  route('DELETE', `${BASE}/keywords/:id`, { params: id }, (ctx, { params }) => kw.removeKeyword(ctx, params.id));
  route('POST', `${BASE}/projects/:id/keywords/check`, { params: id, body: z.object({ geoLocations: z.array(text(1, 200)).max(9).optional() }).strict() },
    (ctx, { params, body }) => kw.checkKeywords(ctx, params.id, body));
  route('POST', `${BASE}/projects/:id/observations`, { params: id, body: observation }, (ctx, { params, body }) => kw.recordObservation(ctx, params.id, body as kw.ObservationInput));

  route('PUT', `${BASE}/projects/:id/profile`, { params: id, body: z.object({
    businessName: nul(text(1, 200)).transform((v) => v ?? null), address: nul(text(1, 400)).transform((v) => v ?? null), phone: nul(text(1, 40)).transform((v) => v ?? null),
    primaryCategory: nul(text(1, 120)).transform((v) => v ?? null), categories: z.array(text(1, 120)).max(20), source: text(3, 300), expectedVersion: z.number().int().min(0),
  }).strict() }, (ctx, { params, body }) => lo.saveProfile(ctx, params.id, body));
  route('POST', `${BASE}/projects/:id/listings`, { params: id, body: z.object(listing).strict() }, (ctx, { params, body }) => lo.addListing(ctx, params.id, body));
  route('PUT', `${BASE}/listings/:id`, { params: id, body: z.object({ ...listing, expectedVersion: z.number().int().min(1) }).strict() }, (ctx, { params, body }) => lo.editListing(ctx, params.id, body));
  route('POST', `${BASE}/projects/:id/sync`, { params: id, body: z.object({}).strict() }, (ctx, { params }) => lo.syncConnectors(ctx, params.id));

  route('POST', `${BASE}/projects/:id/drafts`, { params: id, body: z.object({ siteId: uuid, pageUrl: url, proposedTitle: text(1, 300), proposedMeta: text(1, 600), rationale: nul(text(0, 2000)) }).strict() },
    (ctx, { params, body }) => pg.createDraft(ctx, params.id, body));
  route('POST', `${BASE}/drafts/:id`, { params: id, body: z.discriminatedUnion('action', [
    z.object({ action: z.literal('edit'), proposedTitle: text(1, 300), proposedMeta: text(1, 600), rationale: nul(text(0, 2000)), expectedVersion: z.number().int().min(1) }).strict(),
    z.object({ action: z.literal('submit'), expectedVersion: z.number().int().min(1) }).strict(),
    z.object({ action: z.literal('withdraw'), expectedVersion: z.number().int().min(1) }).strict(),
    z.object({ action: z.enum(['approve', 'reject']), note: nul(text(0, 2000)), expectedVersion: z.number().int().min(1) }).strict(),
  ]) }, (ctx, { params, body }) => pg.actOnDraft(ctx, params.id, body));

  route('POST', `${BASE}/projects/:id/monitors`, { params: id, body: z.object({ siteId: uuid, kind: z.enum(mo.MONITOR_KINDS), cadenceHours: z.union([z.literal(24), z.literal(168)]) }).strict() },
    (ctx, { params, body }) => mo.createMonitor(ctx, params.id, body));
  route('PATCH', `${BASE}/monitors/:id`, { params: id, body: z.object({ enabled: z.boolean().optional(), cadenceHours: z.union([z.literal(24), z.literal(168)]).optional(), expectedVersion: z.number().int().min(1) }).strict() },
    (ctx, { params, body }) => mo.updateMonitor(ctx, params.id, body));
  route('POST', `${BASE}/monitors/:id/run`, { params: id, body: z.object({}).strict() }, (ctx, { params }) => mo.runMonitorNow(ctx, params.id));
  route('POST', `${BASE}/attention/:id/dismiss`, { params: id, body: z.object({ note: text(3, 2000) }).strict() }, (ctx, { params, body }) => vw.dismissAttention(ctx, params.id, body.note));
}
