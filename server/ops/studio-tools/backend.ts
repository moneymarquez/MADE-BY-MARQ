import { z } from 'zod';
import type { Db, Route } from './route';
import * as b from './backend/service';
import { developmentView, setRepository } from './backend/development';

// Backend Studio routes (master brief §7, MB-7.5 Backend). Bodies are
// strict; authorization, scope and audit live in backend/service.ts.
const uuid = z.string().uuid();
const id = z.object({ id: uuid });
const v = z.number().int().min(0);
const kind = z.enum(['staging', 'production']);
const area = z.enum(['infrastructure', 'testing']);
const https = z.string().trim().max(500).regex(/^https:\/\/\S+$/, 'must start with https://');

export function registerBackendToolRoutes(route: Route, _db: Db) {
  route('GET', '/api/studio-tools/backend/dashboard', {}, (ctx) => b.backendDashboard(ctx));
  route('GET', '/api/studio-tools/backend/projects/:id', { params: id }, (ctx, { params }) => b.backendProject(ctx, params.id));
  // Client development view (WS-L): records only; nothing calls GitHub.
  route('GET', '/api/studio-tools/backend/projects/:id/development', { params: id }, (ctx, { params }) => developmentView(ctx, params.id));
  route('PUT', '/api/studio-tools/backend/projects/:id/repository', { params: id, body: z.object({ url: https.nullable() }).strict() }, (ctx, { params, body }) => setRepository(ctx, params.id, body));
  route('GET', '/api/studio-tools/backend/projects/:id/costs', { params: id }, (ctx, { params }) => b.backendCosts(ctx, params.id));
  route('PUT', '/api/studio-tools/backend/projects/:id/environments/:kind', {
    params: z.object({ id: uuid, kind }),
    body: z.object({
      url: https.nullable(), status: z.enum(['not_set_up', 'building', 'live', 'down', 'paused']),
      lastDeployAt: z.string().max(40).refine((s) => !Number.isNaN(Date.parse(s)), 'must be a date-time').nullable(), lastDeployNote: z.string().trim().max(500).nullable(), expectedVersion: v,
    }).strict(),
  }, (ctx, { params, body }) => b.saveEnvironment(ctx, params.id, params.kind, body));
  route('POST', '/api/studio-tools/backend/projects/:id/environments/:kind/health', { params: z.object({ id: uuid, kind }) }, (ctx, { params }) => b.checkHealth(ctx, params.id, params.kind));
  route('PUT', '/api/studio-tools/backend/projects/:id/checks/:area/:key', {
    params: z.object({ id: uuid, area, key: z.string().regex(/^[a-z][a-z0-9_-]{1,60}$/) }),
    body: z.object({ status: z.enum(['not_checked', 'done', 'passed', 'failed', 'not_applicable']), evidence: z.string().trim().max(2000).nullable(), evidenceUrl: https.nullable(), expectedVersion: v }).strict(),
  }, (ctx, { params, body }) => b.recordCheck(ctx, params.id, params.area, params.key, body));
  route('POST', '/api/studio-tools/backend/projects/:id/checks/:area', {
    params: z.object({ id: uuid, area }),
    body: z.object({ category: z.string().max(20), title: z.string().trim().min(1).max(200) }).strict(),
  }, (ctx, { params, body }) => b.addCustomCheck(ctx, params.id, params.area, body));
  route('POST', '/api/studio-tools/backend/projects/:id/integrations', {
    params: id, body: z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/), reason: z.string().trim().min(1).max(500) }).strict(),
  }, (ctx, { params, body }) => b.addIntegration(ctx, params.id, body));
  route('PUT', '/api/studio-tools/backend/projects/:id/integrations/:key/steps/:step', {
    params: z.object({ id: uuid, key: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/), step: z.string().regex(/^[a-z][a-z0-9_-]{0,40}$/) }),
    body: z.object({ done: z.boolean(), note: z.string().trim().max(500).nullable(), expectedVersion: v }).strict(),
  }, (ctx, { params, body }) => b.setIntegrationStep(ctx, params.id, params.key, params.step, body));
}
