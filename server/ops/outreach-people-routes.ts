import type { FastifyReply, FastifyRequest } from 'fastify';
import { z, type ZodType } from 'zod';
import type { Ctx } from './context';
import type { Db } from './db';
import { resolvePeriod } from './analytics-period';
import { periodQuery } from './analytics-routes';
import { dialBusiness } from './lie-dialing';
import * as places from './places';
import * as web from './lie-website';
import * as speed from './lead-speed';
import * as rec from './recruitment';
import * as pm from './people-money';

// Run 2 workstream I routes (MB-4.6, 4.10, 5.5, 8.9, 13.15). Strict
// bodies here; authorization, tenant scope and audit in the modules (LIE
// business routes also pass §13 dialing permissions first). Nothing here
// sends, schedules on a calendar, pays or spends.

type Route = <P, B, Q>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, s: { params?: ZodType<P>; body?: ZodType<B>; query?: ZodType<Q> },
  h: (ctx: Ctx, input: { params: P; body: B; query: Q; req: FastifyRequest; reply: FastifyReply }) => Promise<unknown>) => void;

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be an id');
const id = z.object({ id: uuid });
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date (YYYY-MM-DD)')
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s, 'must be a real date');
const instant = z.string().max(40).refine((s) => !Number.isNaN(Date.parse(s)), 'must be a date-time');
const text = (max: number) => z.string().trim().min(1).max(max);
const note = (max = 2000) => z.string().trim().max(max).nullish();
const version = z.number().int().min(0);
const empty = z.object({}).strict().optional();

export function registerOutreachPeopleRoutes(route: Route, _db: Db) {
  // ── City and radius search (places) ──────────────────────────────────
  route('GET', '/api/lie/places', { query: z.object({ state: z.string().regex(/^[A-Z]{2}$/).optional(), q: z.string().max(80).optional(), limit: z.coerce.number().int().min(1).max(2000).optional() }).strict() },
    async (ctx, { query }) => places.searchPlaces(ctx, query));

  // ── "Confirmed no website" evidence ──────────────────────────────────
  route('GET', '/api/lie/businesses/:id/website-evidence', { params: id }, async (ctx, { params }) => { await dialBusiness(ctx, 'business_intelligence', params.id); return web.websiteEvidence(ctx, params.id); });
  route('POST', '/api/lie/businesses/:id/website-evidence', { params: id, body: z.object({ result: z.enum(['no_website', 'has_website']), url: z.string().trim().max(500).nullish(), note: note(1000) }).strict() },
    async (ctx, { params, body }) => { await dialBusiness(ctx, 'log_follow_ups', params.id); return web.recordRepConfirmation(ctx, params.id, body); });
  route('POST', '/api/lie/businesses/:id/website-check', { params: id, body: empty }, async (ctx, { params }) => { await dialBusiness(ctx, 'create_lead_searches', params.id); return web.deadSiteCheck(ctx, params.id); });
  route('POST', '/api/lie/businesses/:id/website-research', { params: id, body: empty }, async (ctx, { params }) => { await dialBusiness(ctx, 'create_lead_searches', params.id); return web.providerResearch(ctx, params.id); });

  // ── Speed to lead on the lead screen ─────────────────────────────────
  route('GET', '/api/leads/:id/speed', { params: id }, (ctx, { params }) => speed.leadSpeed(ctx, params.id));
  route('GET', '/api/lead-notifications', {}, (ctx) => speed.myNotifications(ctx));
  route('POST', '/api/lead-notifications/:id/read', { params: id, body: empty }, (ctx, { params }) => speed.markNotificationRead(ctx, params.id));

  // ── Recruitment ──────────────────────────────────────────────────────
  route('GET', '/api/recruitment/candidates', { query: z.object({ stage: z.enum(rec.STAGES).optional(), includeArchived: z.enum(['true', 'false']).optional() }).strict() },
    (ctx, { query }) => rec.listCandidates(ctx, { stage: query.stage, includeArchived: query.includeArchived === 'true' }));
  route('POST', '/api/recruitment/candidates', { body: z.object({ fullName: text(200), email: z.string().trim().max(254).nullish(), role: text(100), source: z.enum(rec.SOURCES), appliedAt: instant.nullish(), note: note() }).strict() },
    (ctx, { body }) => rec.createCandidate(ctx, body));
  route('POST', '/api/recruitment/candidates/:id/move', { params: id, body: z.object({ to: z.enum(rec.STAGES), reason: note(500), expectedVersion: z.number().int().min(1) }).strict() },
    (ctx, { params, body }) => rec.moveCandidate(ctx, params.id, body));
  route('POST', '/api/recruitment/candidates/:id/archive', { params: id, body: empty }, (ctx, { params }) => rec.archiveCandidate(ctx, params.id));
  route('GET', '/api/recruitment/candidates/:id/interviews', { params: id }, (ctx, { params }) => rec.listInterviews(ctx, params.id));
  route('POST', '/api/recruitment/candidates/:id/interviews', { params: id, body: z.object({ scheduledAt: instant, minutes: z.number().int().min(10).max(240), format: z.enum(rec.INTERVIEW_FORMATS), interviewerId: uuid.nullish(), note: note() }).strict() },
    (ctx, { params, body }) => rec.scheduleInterview(ctx, params.id, body));
  route('PATCH', '/api/recruitment/interviews/:id', { params: id, body: z.object({ status: z.enum(rec.INTERVIEW_STATUSES), note: note(), expectedVersion: z.number().int().min(1) }).strict() },
    (ctx, { params, body }) => rec.updateInterview(ctx, params.id, body));
  route('GET', '/api/recruitment/analytics', { query: periodQuery }, (ctx, { query }) => rec.recruitmentAnalytics(ctx, resolvePeriod(ctx, query, 90)));

  // ── Referral partners and commissions ────────────────────────────────
  route('GET', '/api/referrals/partners', {}, (ctx) => pm.listPartners(ctx));
  route('POST', '/api/referrals/partners', { body: z.object({ name: text(200), kind: z.enum(pm.PARTNER_KINDS), email: z.string().trim().max(254).nullish(), note: note() }).strict() },
    (ctx, { body }) => pm.createPartner(ctx, body));
  route('PATCH', '/api/referrals/partners/:id', { params: id, body: z.object({ status: z.enum(['active', 'inactive']).optional(), note: note(), expectedVersion: z.number().int().min(1) }).strict() },
    (ctx, { params, body }) => pm.updatePartner(ctx, params.id, body));
  route('POST', '/api/referrals/partners/:id/rules', { params: id, body: z.object({
    kind: z.enum(['percentage', 'flat']), percent: z.number().min(0).max(100).nullish(), flatMinor: z.number().int().min(0).max(100_000_000).nullish(), effectiveFrom: day, note: note(1000), expectedVersion: version,
  }).strict() }, (ctx, { params, body }) => pm.setCommissionRule(ctx, params.id, body));
  route('GET', '/api/referrals/partners/:id/statement', { params: id, query: periodQuery }, (ctx, { params, query }) => pm.partnerStatement(ctx, params.id, resolvePeriod(ctx, query, 90)));
  route('GET', '/api/referrals/attributions', {}, (ctx) => pm.listAttributions(ctx));
  route('POST', '/api/referrals/attributions', { body: z.object({ partnerId: uuid.nullish(), membershipId: uuid.nullish(), leadId: uuid.nullish(), clientId: uuid.nullish(), note: note(1000) }).strict() },
    (ctx, { body }) => pm.attribute(ctx, body));
  route('POST', '/api/referrals/attributions/:id/void', { params: id, body: z.object({ reason: text(500) }).strict() }, (ctx, { params, body }) => pm.voidAttribution(ctx, params.id, body.reason));
  route('POST', '/api/commission-payouts', { body: z.object({ partnerId: uuid.nullish(), membershipId: uuid.nullish(), amountMinor: z.number().int().min(1).max(100_000_000_000), paidOn: day, reference: z.string().trim().max(200).nullish(), note: note(1000) }).strict() },
    (ctx, { body }) => pm.recordPayout(ctx, body));
  route('POST', '/api/commission-payouts/:id/void', { params: id, body: z.object({ reason: text(500) }).strict() }, (ctx, { params, body }) => pm.voidPayout(ctx, params.id, body.reason));

  // ── Compensation records ─────────────────────────────────────────────
  route('GET', '/api/compensation', {}, (ctx) => pm.compensationOverview(ctx));
  route('GET', '/api/compensation/:id', { params: id }, (ctx, { params }) => pm.plans(ctx, params.id));
  route('POST', '/api/compensation/:id/plans', { params: id, body: z.object({
    baseKind: z.enum(pm.BASE_KINDS), baseMinor: z.number().int().min(0).max(100_000_000_000).nullish(), commissionPercent: z.number().min(0).max(100), effectiveFrom: day, note: note(1000), expectedVersion: version,
  }).strict() }, (ctx, { params, body }) => pm.setPlan(ctx, params.id, body));
  route('GET', '/api/compensation/:id/statement', { params: id, query: periodQuery }, (ctx, { params, query }) => pm.statement(ctx, params.id, resolvePeriod(ctx, query, 30)));
}
