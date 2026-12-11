import type { FastifyReply, FastifyRequest } from 'fastify';
import { z, type ZodType } from 'zod';
import type { Ctx } from './context';
import type { Db } from './db';
import * as ob from './onboarding-flow';
import * as st from './studio';

// Onboarding lifecycle and Studio HTTP routes (W2: master brief §6-§8).
// Validation here (strict bodies), authorization and audit in
// onboarding-flow.ts and studio.ts. No route sends anything, spends money
// or calls a model.

type Route = <P, B, Q>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, s: { params?: ZodType<P>; body?: ZodType<B>; query?: ZodType<Q> },
  h: (ctx: Ctx, input: { params: P; body: B; query: Q; req: FastifyRequest; reply: FastifyReply }) => Promise<unknown>) => void;

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be an id');
const id = z.object({ id: uuid });
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const dept = z.enum(st.DEPT_KEYS);

export function registerStudioRoutes(route: Route, _db: Db) {
  // ── Onboarding (§6) ───────────────────────────────────────────────────
  route('GET', '/api/onboarding/profiles', {}, (ctx) => ob.listProfiles(ctx));
  route('POST', '/api/onboarding/profiles', { body: z.object({
    businessName: text(1, 200), contactName: z.string().trim().max(200).nullish(), contactEmail: z.string().trim().max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'must be an email address').nullish().or(z.literal('')),
    contactPhone: z.string().trim().max(40).nullish(), domain: z.string().trim().max(200).nullish(), origin: z.enum(['cold_call', 'scratch']), note: z.string().trim().max(4000).nullish(),
  }).strict() }, (ctx, { body }) => ob.createProfile(ctx, { ...body, contactEmail: body.contactEmail || null }));
  route('GET', '/api/onboarding/profiles/:id', { params: id }, (ctx, { params }) => ob.profile(ctx, params.id));
  route('POST', '/api/onboarding/profiles/:id/discovery', { params: id, body: z.object({ topic: z.enum(['discussed', 'liked', 'goal', 'concern', 'other']), body: text(1, 8000) }).strict() },
    (ctx, { params, body }) => ob.addDiscovery(ctx, params.id, body));
  route('POST', '/api/onboarding/profiles/:id/plan', { params: id, body: z.object({
    basedOnVersion: z.number().int().min(0), sections: z.record(z.string().max(40), z.string().max(20000)), changeSummary: text(1, 300), markReady: z.boolean().optional(),
  }).strict() }, (ctx, { params, body }) => ob.savePlan(ctx, params.id, body));
  route('POST', '/api/onboarding/profiles/:id/questionnaire-review', { params: id, body: z.object({ versionId: uuid, note: z.string().trim().max(2000).nullish() }).strict() },
    (ctx, { params, body }) => ob.reviewQuestionnaire(ctx, params.id, body));
  route('POST', '/api/onboarding/profiles/:id/questionnaire-link', { params: id, body: z.object({ versionId: uuid, contactId: uuid }).strict() },
    (ctx, { params, body }) => ob.questionnaireLink(ctx, params.id, body));
  route('POST', '/api/onboarding/profiles/:id/activate', { params: id, body: z.object({
    confirm: z.literal(true),
    override: z.object({ reason: text(10, 2000), waive: z.array(z.enum(['payment_verified', 'countersigned'])).min(1).max(2) }).strict().nullish(),
  }).strict() }, (ctx, { params, body }) => ob.activate(ctx, params.id, body));

  // ── Studio (§7) ───────────────────────────────────────────────────────
  route('GET', '/api/studio', {}, (ctx) => st.studioOverview(ctx));
  route('GET', '/api/studio/departments/:dept', { params: z.object({ dept }), query: z.object({ status: z.enum(['building', 'review', 'blocked', 'done']).optional(), clientId: uuid.optional() }).strict() },
    (ctx, { params, query }) => st.departmentDashboard(ctx, params.dept, query));
  route('GET', '/api/studio/projects/:id', { params: id }, (ctx, { params }) => st.projectPage(ctx, params.id));
  route('GET', '/api/studio/projects/:id/departments/:dept', { params: z.object({ id: uuid, dept }) }, (ctx, { params }) => st.projectDepartment(ctx, params.id, params.dept));
  route('GET', '/api/studio/projects/:id/map', { params: id }, (ctx, { params }) => st.projectMap(ctx, params.id));
  route('GET', '/api/studio/projects/:id/growth', { params: id }, (ctx, { params }) => st.growthView(ctx, params.id));
  route('POST', '/api/studio/tasks/:id/department', { params: id, body: z.object({ department: dept.nullable() }).strict() }, (ctx, { params, body }) => st.setTaskDepartment(ctx, params.id, body.department));
  route('POST', '/api/studio/tasks/:id/notes', { params: id, body: z.object({ body: text(1, 4000) }).strict() }, (ctx, { params, body }) => st.addTaskNote(ctx, params.id, body.body));
  route('POST', '/api/studio/tasks/:id/takeover', { params: id, body: z.object({ reason: text(5, 2000) }).strict() }, (ctx, { params, body }) => st.takeOver(ctx, params.id, body));
  route('GET', '/api/studio/takeovers/:id', { params: id }, (ctx, { params }) => st.takeoverView(ctx, params.id));
  route('POST', '/api/studio/takeovers/:id/edit', { params: id, body: z.object({ title: text(1, 300).optional(), description: z.string().max(20000).optional(), expectedVersion: z.number().int().min(1), why: text(3, 2000) }).strict() },
    (ctx, { params, body }) => st.editTakenOver(ctx, params.id, body));
  route('POST', '/api/studio/takeovers/:id/return', { params: id, body: z.object({ note: text(3, 2000) }).strict() }, (ctx, { params, body }) => st.returnJob(ctx, params.id, body));
  route('POST', '/api/studio/takeovers/:id/lessons', { params: id, body: z.object({ scope: z.enum(['client', 'department', 'agency']), body: text(5, 4000) }).strict() },
    (ctx, { params, body }) => st.saveLesson(ctx, params.id, body));
  route('GET', '/api/studio/lessons', {}, (ctx) => st.lessons(ctx));
}
