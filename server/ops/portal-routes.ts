import type { FastifyReply, FastifyRequest } from 'fastify';
import { z, type ZodType } from 'zod';
import type { Ctx } from './context';
import type { Db } from './db';
import * as pv from './portal-v2';

// Client portal v2 routes (§10), registered from app.ts next to
// registerAiRoutes. /api/portal/v2/* is the client side (scoped to the
// signed-in client's own company; ?as=<clientId> is the owner's read-only
// View as client). /api/clients/:id/portal/* is the team side.

type Route = <P, B, Q>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, s: { params?: ZodType<P>; body?: ZodType<B>; query?: ZodType<Q> },
  h: (ctx: Ctx, input: { params: P; body: B; query: Q; req: FastifyRequest; reply: FastifyReply }) => Promise<unknown>) => void;

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be an id');
const id = z.object({ id: uuid });
const as = z.object({ as: uuid.optional() });
const t = (min: number, max: number) => z.string().trim().min(min).max(max);
const attachment = z.object({ filename: z.string().max(120), mime: z.enum(['application/pdf', 'image/png', 'image/jpeg', 'text/plain']), base64: z.string().max(7_000_000) }).strict();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date');

export function registerPortalRoutes(route: Route, _db: Db) {
  route('GET', '/api/portal/v2', { query: as.extend({ period: z.enum(['7', '30', '90', '365']).optional() }) }, (ctx, { query }) => pv.portalSummary(ctx, { as: query.as, period: query.period }));
  route('POST', '/api/portal/v2/reviews/:id', { params: id, body: z.object({
    decision: z.enum(['approve', 'changes']), artifactVersionId: uuid, note: t(0, 2000).nullish(),
    want: t(0, 2000).optional(), avoid: t(0, 2000).optional(), prefer: t(0, 2000).optional(), element: t(0, 300).nullish(),
  }).strict() }, (ctx, { params, body }) => pv.decideReview(ctx, params.id, body));
  route('GET', '/api/portal/v2/reviews/:id/file', { params: id, query: as }, async (ctx, { params, query, reply }) => {
    const f = await pv.reviewFile(ctx, params.id, query.as);
    // Inline so images and PDFs preview in place; never sniffed.
    reply.header('Content-Type', f.mime).header('Content-Disposition', 'inline').header('Cache-Control', 'private, no-store');
    return reply.send(f.body);
  });
  route('POST', '/api/portal/v2/tickets', { body: z.object({
    kind: z.enum(['help', 'change_request', 'bug']), title: t(1, 200), body: t(1, 4000),
    want: t(0, 2000).nullish(), avoid: t(0, 2000).nullish(), prefer: t(0, 2000).nullish(), element: t(0, 300).nullish(),
    escalate: z.boolean().default(false), attachment: attachment.nullish(),
  }).strict() }, (ctx, { body }) => pv.createTicket(ctx, body));
  route('POST', '/api/portal/v2/tickets/:id/messages', { params: id, body: z.object({ body: t(1, 4000), attachment: attachment.nullish() }).strict() }, (ctx, { params, body }) => pv.postMessage(ctx, params.id, body));
  route('POST', '/api/portal/v2/tickets/:id/resolve', { params: id, body: z.object({}).strict() }, (ctx, { params }) => pv.resolveTicket(ctx, params.id));
  route('GET', '/api/portal/v2/messages/:id/file', { params: id, query: as }, async (ctx, { params, query, reply }) => {
    const f = await pv.messageAttachment(ctx, params.id, query.as);
    reply.header('Content-Type', f.mime).header('Content-Disposition', 'attachment').header('Cache-Control', 'private, no-store');
    return reply.send(f.body);
  });

  // Team side.
  route('GET', '/api/clients/:id/portal', { params: id }, (ctx, { params }) => pv.teamPortal(ctx, params.id));
  route('POST', '/api/clients/:id/portal/reviews', { params: id, body: z.object({ artifactVersionId: uuid, title: t(1, 200), note: t(0, 2000).nullable().default(null) }).strict() },
    (ctx, { params, body }) => pv.requestReview(ctx, params.id, body));
  route('POST', '/api/clients/:id/portal/changelog', { params: id, body: z.object({ what: t(1, 500), why: t(0, 2000).nullable().default(null), happenedOn: date.nullable().default(null), visible: z.boolean().default(true) }).strict() },
    (ctx, { params, body }) => pv.addChangelog(ctx, params.id, body));
  route('PUT', '/api/clients/:id/portal/weekly-update', { params: id, body: z.object({ weekOf: date, body: t(1, 4000) }).strict() }, (ctx, { params, body }) => pv.setWeeklyUpdate(ctx, params.id, body));
  route('POST', '/api/clients/:id/portal/resources', { params: id, body: z.object({ kind: z.enum(['guide', 'video', 'link']), title: t(1, 200), url: z.string().trim().max(1000).regex(/^https:\/\/\S+$/, 'must be an https link') }).strict() },
    (ctx, { params, body }) => pv.addResource(ctx, params.id, body));
  route('PUT', '/api/clients/:id/portal/metrics', { params: id, body: z.object({ metric: z.enum(['inquiries', 'appointments', 'revenue_minor']), periodStart: date, value: z.number().int().min(0).max(1e12), source: t(1, 200) }).strict() },
    (ctx, { params, body }) => pv.recordMetric(ctx, params.id, body));
  route('POST', '/api/clients/:id/portal/tickets/:ticket/messages', { params: z.object({ id: uuid, ticket: uuid }), body: z.object({ body: t(1, 4000), attachment: attachment.nullish() }).strict() },
    (ctx, { params, body }) => pv.postMessage(ctx, params.ticket, body));
}
