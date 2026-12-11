import type { FastifyReply, FastifyRequest } from 'fastify';
import { z, type ZodType } from 'zod';
import type { Ctx } from './context';
import type { Db } from './db';
import * as qg from './questionnaire-generation';
import * as bp from './business-plan-generation';
import * as tg from './task-guide';
import * as ta from './task-authorizations';
import * as rf from './registry-facts';
import { CODE_RE, CONNECTOR_KEY_RE } from './catalog';

// Workstream H routes (master brief §6, §7, §9): questionnaire and business
// plan generation, Explain and Guided Mode, owner authorization
// verification with dependency resumption, and registry facts. Strict
// bodies here; role, organization and client scope, and audit live in the
// modules. Nothing here sends, spends or calls a live provider or model.

type Route = <P, B, Q>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, s: { params?: ZodType<P>; body?: ZodType<B>; query?: ZodType<Q> },
  h: (ctx: Ctx, input: { params: P; body: B; query: Q; req: FastifyRequest; reply: FastifyReply }) => Promise<unknown>) => void;

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be an id');
const id = z.object({ id: uuid });
const agent = z.object({ agentId: uuid, taskId: uuid }).strict().nullish();
const version = z.coerce.number().int().min(1).max(100_000);
const step = z.object({ id: uuid, step: z.string().regex(/^s[1-9][0-9]?$/, 'must be a step key') });
const httpsUrl = z.string().trim().max(500).regex(/^https:\/\/[^\s"'<>]+$/, 'must be an https:// link');
const scope = z.string().regex(/^[A-Za-z0-9._:/-]{1,200}$/, 'must be a plain scope string');
const subject = z.object({ kind: z.enum(rf.SUBJECT_KINDS), key: z.string().min(1).max(63) }).superRefine((s, c) => {
  if (s.kind === 'workflow' && !CODE_RE.test(s.key)) c.addIssue({ code: 'custom', message: 'must be a workflow code' });
  if (s.kind === 'connector' && !CONNECTOR_KEY_RE.test(s.key)) c.addIssue({ code: 'custom', message: 'must be a connector key' });
});

export function registerGuidedRoutes(route: Route, _db: Db) {
  // Tailored questionnaire (draft version; publish through /api/questionnaires/versions/:id/publish).
  route('GET', '/api/onboarding/profiles/:id/questionnaire-generations', { params: id }, (ctx, { params }) => qg.listGenerations(ctx, params.id));
  route('POST', '/api/onboarding/profiles/:id/questionnaire-generate', { params: id, body: z.object({ agent }).strict() }, (ctx, { params, body }) => qg.generateQuestionnaire(ctx, params.id, { agent: body.agent ?? null }));

  // Business plan: generate, versions, approve (owner + step-up), diff.
  route('GET', '/api/onboarding/profiles/:id/plan/versions', { params: id }, (ctx, { params }) => bp.planVersions(ctx, params.id));
  route('POST', '/api/onboarding/profiles/:id/plan/generate', { params: id, body: z.object({ basedOnVersion: z.number().int().min(0), mode: z.enum(['fill', 'replace']).optional(), agent }).strict() },
    (ctx, { params, body }) => bp.generatePlan(ctx, params.id, { basedOnVersion: body.basedOnVersion, mode: body.mode, agent: body.agent ?? null }));
  route('POST', '/api/onboarding/profiles/:id/plan/approve', { params: id, body: z.object({ version, contentHash: z.string().min(16).max(128) }).strict() },
    (ctx, { params, body }) => bp.approvePlan(ctx, params.id, body));
  route('GET', '/api/onboarding/profiles/:id/plan/diff', { params: id, query: z.object({ from: version, to: version }).strict() }, (ctx, { params, query }) => bp.planDiff(ctx, params.id, query.from, query.to));

  // Explain and Guided Mode for any task.
  route('GET', '/api/tasks/:id/guide', { params: id }, (ctx, { params }) => tg.taskGuide(ctx, params.id));
  route('PUT', '/api/tasks/:id/guide/steps/:step', { params: step, body: z.object({ done: z.boolean(), expectedVersion: z.number().int().min(0) }).strict() },
    (ctx, { params, body }) => tg.setStep(ctx, params.id, params.step, body));
  route('POST', '/api/tasks/:id/guide/steps/:step/evidence', { params: step, body: z.object({ note: z.string().trim().max(2000).nullish(), fileRef: z.string().trim().max(500).nullish() }).strict() },
    (ctx, { params, body }) => tg.addStepEvidence(ctx, params.id, params.step, body));

  // Owner authorizations a task waits on; verification resumes the authorized tasks.
  route('POST', '/api/tasks/:id/authorizations', { params: id, body: z.object({ installationId: uuid, connectorKey: z.string().regex(CONNECTOR_KEY_RE), requiredScopes: z.array(scope).max(20).optional() }).strict() },
    (ctx, { params, body }) => ta.requireAuthorization(ctx, params.id, body));
  route('POST', '/api/task-authorizations/:id/verify', { params: id, body: z.object({}).strict().optional() }, (ctx, { params }) => ta.verifyAuthorization(ctx, params.id));

  // Registry facts for workflows and integrations.
  route('GET', '/api/registry/connectors', {}, (ctx) => rf.listConnectorRegistry(ctx));
  route('GET', '/api/registry/:kind/:key/facts', { params: subject }, (ctx, { params }) => rf.getFacts(ctx, params.kind, params.key));
  route('PUT', '/api/registry/:kind/:key/facts/:fact', {
    params: z.intersection(subject, z.object({ fact: z.enum(rf.FACT_KEYS) })),
    body: z.object({ value: z.string().trim().min(1).max(4000), sourceUrl: httpsUrl.nullish(), verified: z.boolean(), expectedVersion: z.number().int().min(0) }).strict(),
  }, (ctx, { params, body }) => rf.setFact(ctx, params.kind, params.key, params.fact, body));
}
