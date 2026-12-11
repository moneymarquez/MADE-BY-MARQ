import type { FastifyReply, FastifyRequest } from 'fastify';
import { z, type ZodType } from 'zod';
import type { Ctx } from './context';
import type { Db } from './db';
import * as rt from './agent-runtime';
import * as loop from './academy-loop';
import { requireRole } from './authz';
import { MODEL_PRICES, liveGatewayStatus } from './model-gateway';

// Agent runtime and Academy loop routes (run 2, workstream A). Strict
// bodies here; authorization, tenant scope and audit in the modules.

type Route = <P, B, Q>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, s: { params?: ZodType<P>; body?: ZodType<B>; query?: ZodType<Q> },
  h: (ctx: Ctx, input: { params: P; body: B; query: Q; req: FastifyRequest; reply: FastifyReply }) => Promise<unknown>) => void;

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be an id');
const id = z.object({ id: uuid });
const capability = z.enum(['draft_task_output', 'draft_proposal', 'draft_outreach', 'capture_dispatch', 'summarize']);
const reason = z.string().trim().min(5).max(2000);
const note = z.string().trim().max(2000).nullish();

export function registerAgentRuntimeRoutes(route: Route, _db: Db) {
  // Runs
  route('GET', '/api/agent-runs', { query: z.object({ stage: z.enum(rt.RUN_STAGES).optional(), agentId: uuid.optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).strict() },
    (ctx, { query }) => rt.listRuns(ctx, query));
  route('GET', '/api/agent-runs/:id', { params: id }, (ctx, { params }) => rt.runDetail(ctx, params.id));
  route('POST', '/api/agent-runs', { body: z.object({ agentId: uuid, taskId: uuid, capability: capability.default('draft_task_output'), idempotencyKey: z.string().min(8).max(120).optional() }).strict() },
    (ctx, { body }) => rt.startAgentRun(ctx, body));
  route('POST', '/api/agent-runs/:id/cancel', { params: id, body: z.object({ reason }).strict() }, (ctx, { params, body }) => rt.cancelRun(ctx, params.id, body.reason));
  route('POST', '/api/agent-runs/:id/review', {
    params: id,
    body: z.object({ decision: z.enum(['accepted', 'rejected']), reason: z.string().trim().max(4000).nullish(), lessonScope: z.enum(['client', 'department', 'agency']).nullish(), expectedVersion: z.number().int().min(1).optional() }).strict(),
  }, (ctx, { params, body }) => rt.reviewRun(ctx, params.id, body));
  route('POST', '/api/agents/:id/projects/:projectId/pause', { params: z.object({ id: uuid, projectId: uuid }), body: z.object({ paused: z.boolean(), reason: note }).strict() },
    (ctx, { params, body }) => rt.setAssignmentPaused(ctx, params.id, params.projectId, body.paused, body.reason));

  // Budgets
  route('GET', '/api/agent-budgets', {}, (ctx) => rt.budgets(ctx));
  route('PUT', '/api/agent-budgets', {
    body: z.object({ scope: z.enum(['task', 'project', 'agent']), id: uuid, capMinor: z.number().int().min(0).max(100_000_000_000).nullable(), expectedVersion: z.number().int().min(0) }).strict(),
  }, (ctx, { body }) => rt.setBudgetCap(ctx, body));

  // Model gateway status: names and states only, never values.
  route('GET', '/api/agent-runtime/gateway', {}, async (ctx) => {
    requireRole(ctx, 'owner', 'manager');
    const gw = rt.gatewayFor(ctx);
    return {
      active: { provider: gw.provider, model: gw.model },
      live: liveGatewayStatus(process.env, ctx.cfg.providerMode),
      prices: Object.entries(MODEL_PRICES).map(([model, p]) => ({ model, ...p })),
      pricesNote: 'Prices are unverified until the owner confirms them (OT-AGENT-PRICING). A model without a price cannot run.',
    };
  });

  // Academy loop
  route('GET', '/api/academy/loop', {}, (ctx) => loop.academyLoop(ctx));
  route('GET', '/api/academy/performance', { query: z.object({ weeks: z.coerce.number().int().min(1).max(52).optional() }).strict() }, (ctx, { query }) => loop.trainingPerformance(ctx, query.weeks));
  route('POST', '/api/academy/sops/:id/controlled-evaluation', { params: id, body: z.object({ capability }).strict() }, (ctx, { params, body }) => loop.runControlledEvaluation(ctx, params.id, body.capability, 'controlled', 'manual'));
  route('POST', '/api/academy/sops/:id/regression', { params: id, body: z.object({}).strict().optional() }, (ctx, { params }) => loop.runRegression(ctx, params.id, 'manual'));
  route('POST', '/api/academy/sops/:id/rollback', { params: id, body: z.object({ reason }).strict() }, (ctx, { params, body }) => loop.rollbackSop(ctx, params.id, body.reason));
  route('GET', '/api/academy/knowledge', {}, (ctx) => loop.knowledge(ctx));
  route('POST', '/api/academy/knowledge/lessons/:id/review', { params: id, body: z.object({ decision: z.enum(['approved', 'rejected']), note }).strict() },
    (ctx, { params, body }) => loop.reviewTakeoverLesson(ctx, params.id, body.decision, body.note));
  route('POST', '/api/academy/knowledge/:id/review', { params: id, body: z.object({ decision: z.enum(['approved', 'rejected', 'retired']), note }).strict() },
    (ctx, { params, body }) => loop.reviewKnowledge(ctx, params.id, body.decision, body.note));
}
