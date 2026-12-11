import type { FastifyReply, FastifyRequest } from 'fastify';
import { z, type ZodType } from 'zod';
import type { Ctx } from './context';
import type { Db } from './db';
import * as s from './analytics-sections';
import { GROWTH_DIMENSIONS } from './analytics-calc';

// Analytics v2 HTTP routes (/api/analytics/*; master brief §11). Validation
// here; authorization in analytics-sections.ts. The existing
// GET /api/analytics (lifecycle funnel, sources, latencies, operations)
// stays in app.ts unchanged.

type Route = <P, B, Q>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, s: { params?: ZodType<P>; body?: ZodType<B>; query?: ZodType<Q> },
  h: (ctx: Ctx, input: { params: P; body: B; query: Q; req: FastifyRequest; reply: FastifyReply }) => Promise<unknown>) => void;

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be an id');
const id = z.object({ id: uuid });
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date (YYYY-MM-DD)');
export const periodQuery = z.object({ days: z.enum(['7', '30', '90', 'custom']).optional(), from: day.optional(), to: day.optional() }).strict();
const value = z.number().finite().min(-1e12).max(1e12);
const text = (max: number) => z.string().trim().min(1).max(max);

export function registerAnalyticsRoutes(route: Route, _db: Db) {
  route('GET', '/api/analytics/agency', { query: periodQuery }, (ctx, { query }) => s.agency(ctx, query));
  route('GET', '/api/analytics/workforce', { query: periodQuery.extend({ includeDemo: z.enum(['true', 'false']).optional() }) },
    (ctx, { query }) => s.workforce(ctx, { ...query, includeDemo: query.includeDemo === 'true' }));
  route('GET', '/api/analytics/profitability', { query: periodQuery }, (ctx, { query }) => s.profitability(ctx, query));
  route('GET', '/api/analytics/growth', {}, (ctx) => s.growthPortfolio(ctx));
  route('GET', '/api/analytics/growth/clients/:id', { params: id }, (ctx, { params }) => s.growthClient(ctx, params.id));
  route('PUT', '/api/analytics/growth/clients/:id/scope', { params: id, body: z.object({ dimension: z.enum(GROWTH_DIMENSIONS), applicable: z.boolean(), reason: z.string().trim().max(500).nullish() }).strict() },
    (ctx, { params, body }) => s.setGrowthScope(ctx, params.id, body));
  route('POST', '/api/analytics/growth/clients/:id/metrics', { params: id, body: z.object({
    dimension: z.enum(GROWTH_DIMENSIONS), label: text(120), unit: text(40), baselineValue: value, baselineOn: day, targetValue: value, targetOn: day.nullish(), source: text(300),
  }).strict() }, (ctx, { params, body }) => s.createGrowthMetric(ctx, params.id, body));
  route('POST', '/api/analytics/growth/metrics/:id/readings', { params: id, body: z.object({ value, measuredOn: day, evidence: text(1000) }).strict() },
    (ctx, { params, body }) => s.addGrowthReading(ctx, params.id, body));
  route('POST', '/api/analytics/growth/metrics/:id/archive', { params: id, body: z.object({}).strict().optional() }, (ctx, { params }) => s.archiveGrowthMetric(ctx, params.id));
}
