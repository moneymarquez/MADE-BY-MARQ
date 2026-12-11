import { z } from 'zod';
import type { Db, Route } from './route';
import * as a from './automation/service';
import { CATEGORIES } from './automation/graph';

// Automation Studio routes (master brief §7, MB-7.5 Automation). Bodies are
// strict; authorization, scope and audit live in automation/service.ts.
const uuid = z.string().uuid();
const id = z.object({ id: uuid });
const v = z.number().int().min(0);
const reason = z.string().trim().max(500).nullish();

export function registerAutomationToolRoutes(route: Route, _db: Db) {
  route('GET', '/api/studio-tools/automation/dashboard', {}, (ctx) => a.automationDashboard(ctx));
  route('GET', '/api/studio-tools/automation/projects/:id/workflows', { params: id }, (ctx, { params }) => a.listWorkflows(ctx, params.id));
  route('POST', '/api/studio-tools/automation/projects/:id/workflows', {
    params: id,
    body: z.object({ name: z.string().trim().min(1).max(120), category: z.enum(CATEGORIES), template: z.enum(['blank', 'receptionist']).default('blank') }).strict(),
  }, (ctx, { params, body }) => a.createWorkflow(ctx, params.id, body));
  route('GET', '/api/studio-tools/automation/workflows/:id', { params: id }, (ctx, { params }) => a.workflowView(ctx, params.id));
  route('PUT', '/api/studio-tools/automation/workflows/:id/graph', {
    params: id, body: z.object({ graph: z.unknown(), expectedVersion: v, note: reason }).strict(),
  }, (ctx, { params, body }) => a.saveGraph(ctx, params.id, body));
  route('POST', '/api/studio-tools/automation/workflows/:id/state', {
    params: id, body: z.object({ action: z.enum(['start_testing', 'pause', 'resume', 'mark_running', 'block', 'unblock']), reason, expectedVersion: v }).strict(),
  }, (ctx, { params, body }) => a.changeState(ctx, params.id, body));
  route('POST', '/api/studio-tools/automation/workflows/:id/revisions', {
    params: id, body: z.object({ nodeKey: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/), body: z.string().trim().min(1).max(2000) }).strict(),
  }, (ctx, { params, body }) => a.addRevision(ctx, params.id, body));
  route('POST', '/api/studio-tools/automation/workflows/:id/revisions/:rid/resolve', {
    params: z.object({ id: uuid, rid: uuid }), body: z.object({ status: z.enum(['done', 'dismissed']), note: z.string().trim().max(1000).nullish() }).strict(),
  }, (ctx, { params, body }) => a.resolveRevision(ctx, params.id, params.rid, body));
  route('POST', '/api/studio-tools/automation/workflows/:id/takeover', {
    params: id, body: z.object({ reason: z.string().trim().min(1).max(1000) }).strict(),
  }, (ctx, { params, body }) => a.takeOver(ctx, params.id, body));
  route('POST', '/api/studio-tools/automation/workflows/:id/return', {
    params: id, body: z.object({ note: z.string().trim().min(1).max(1000) }).strict(),
  }, (ctx, { params, body }) => a.returnWorkflow(ctx, params.id, body));
  route('PUT', '/api/studio-tools/automation/workflows/:id/assumptions', {
    params: id,
    body: z.object({ assumptions: z.object({ minutesSavedPerRun: z.number().min(0).max(1440), runsPerMonth: z.number().int().min(0).max(1_000_000), note: z.string().trim().max(500).nullish() }).strict().nullable() }).strict(),
  }, (ctx, { params, body }) => a.setAssumptions(ctx, params.id, body.assumptions));
  route('POST', '/api/studio-tools/automation/workflows/:id/test-runs', {
    params: id,
    body: z.object({
      data: z.record(z.string(), z.unknown()).refine((d) => JSON.stringify(d).length <= 20_000, 'The test input is too large.'),
      approvals: z.record(z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/), z.boolean()).optional(),
      idempotencyKey: z.string().min(8).max(200),
    }).strict(),
  }, (ctx, { params, body }) => a.testRun(ctx, params.id, body));

  // Receptionist configuration and scripted test conversations.
  route('GET', '/api/studio-tools/automation/projects/:id/receptionist', { params: id }, (ctx, { params }) => a.receptionistView(ctx, params.id));
  route('PUT', '/api/studio-tools/automation/projects/:id/receptionist', {
    params: id, body: z.object({ config: z.unknown(), expectedVersion: v }).strict(),
  }, (ctx, { params, body }) => a.saveReceptionist(ctx, params.id, body));
  route('POST', '/api/studio-tools/automation/projects/:id/receptionist/tests', {
    params: id,
    body: z.object({ callerTurns: z.array(z.string().max(500)).min(1).max(20), at: z.string().max(40).refine((s) => !Number.isNaN(Date.parse(s)), 'must be a date-time').nullish() }).strict(),
  }, (ctx, { params, body }) => a.testConversation(ctx, params.id, body));
}
