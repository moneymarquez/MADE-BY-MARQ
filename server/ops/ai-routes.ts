import type { FastifyReply, FastifyRequest } from 'fastify';
import { z, type ZodType } from 'zod';
import type { Ctx } from './context';
import type { Db } from './db';
import * as ai from './ai-workspace';

// AI workspace HTTP routes (/api/ai/*). Validation here, authorization in
// ai-workspace.ts. Bodies are strict: no route accepts an author, a provider
// or a model, so a browser can never post as an agent or pick a provider.

type Route = <P, B, Q>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, s: { params?: ZodType<P>; body?: ZodType<B>; query?: ZodType<Q> },
  h: (ctx: Ctx, input: { params: P; body: B; query: Q; req: FastifyRequest; reply: FastifyReply }) => Promise<unknown>) => void;

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be an id');
const id = z.object({ id: uuid });
const key = z.string().min(8).max(120);

export function registerAiRoutes(route: Route, _db: Db) {
  route('GET', '/api/ai/workspace', {}, (ctx) => ai.workspace(ctx));
  route('POST', '/api/ai/threads', { body: z.object({
    kind: z.enum(ai.THREAD_KINDS), title: z.string().trim().max(200).nullish(), agentIds: z.array(uuid).max(12).default([]), projectId: uuid.nullish(), idempotencyKey: key,
  }).strict() }, (ctx, { body }) => ai.createThread(ctx, body));
  route('GET', '/api/ai/threads/:id', { params: id }, (ctx, { params }) => ai.threadView(ctx, params.id));
  route('POST', '/api/ai/threads/:id/messages', { params: id, body: z.object({ body: z.string().trim().min(1).max(8000), idempotencyKey: key }).strict() },
    (ctx, { params, body }) => ai.postMessage(ctx, params.id, body));
  route('POST', '/api/ai/threads/:id/delegate', { params: id, body: z.object({ agentId: uuid, taskId: uuid, idempotencyKey: key }).strict() },
    (ctx, { params, body }) => ai.delegate(ctx, params.id, body));
  route('POST', '/api/ai/messages/:id/review', { params: id, body: z.object({ decision: z.enum(['accepted', 'rejected']), note: z.string().trim().max(2000).nullish(), lessonScope: z.enum(['client', 'department', 'agency']).nullish() }).strict() },
    (ctx, { params, body }) => ai.review(ctx, params.id, body));
}
