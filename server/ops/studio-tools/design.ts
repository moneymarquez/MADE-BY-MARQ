import { z } from 'zod';
import type { Db, Route } from './route';
import { KINDS } from './design/model';
import * as ds from './design/service';
import { downloadAsset, uploadAsset } from './design/assets';

// Design Studio routes (master brief §6 mockups, §7 Design Studio; run 2
// WS-D). Validation here (strict bodies); authorization, version checks
// and audits in design/service.ts. No route calls a model or sends
// anything: manual edits and renders are deterministic.

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be an id');
const id = z.object({ id: uuid });
const version = z.coerce.number().int().min(1).max(100_000);
const elementId = z.string().regex(/^[a-z][a-z0-9-]{0,40}$/);
// The document itself is validated by the design model (design/model.ts).
const doc = z.record(z.string(), z.unknown());
const part = z.object({ part: elementId.optional() }).strict();

export function registerDesignToolRoutes(route: Route, db: Db) {
  void db;
  route('GET', '/api/studio-tools/design/documents', { query: z.object({ projectId: uuid.optional(), status: z.enum(['draft', 'in_review', 'approved']).optional(), clientId: uuid.optional() }).strict() },
    (ctx, { query }) => ds.listDocuments(ctx, query));
  route('GET', '/api/studio-tools/design/sources', { query: z.object({ projectId: uuid.optional() }).strict() }, (ctx, { query }) => ds.sources(ctx, query.projectId));
  route('POST', '/api/studio-tools/design/documents', { body: z.object({ engagementId: uuid, kind: z.enum(KINDS), template: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/), title: z.string().trim().max(160).nullish() }).strict() },
    (ctx, { body }) => ds.createDocument(ctx, body));
  route('GET', '/api/studio-tools/design/documents/:id', { params: id }, (ctx, { params }) => ds.getDocument(ctx, params.id));
  route('GET', '/api/studio-tools/design/documents/:id/versions/:version', { params: z.object({ id: uuid, version }) }, (ctx, { params }) => ds.getVersion(ctx, params.id, params.version));
  route('GET', '/api/studio-tools/design/documents/:id/versions/:version/render', { params: z.object({ id: uuid, version }), query: part },
    (ctx, { params, query }) => ds.renderVersion(ctx, params.id, params.version, query.part ?? null));
  route('POST', '/api/studio-tools/design/documents/:id/render', { params: id, body: z.object({ doc, part: elementId.nullish() }).strict() },
    (ctx, { params, body }) => ds.renderWorking(ctx, params.id, body.doc, body.part ?? null));
  route('GET', '/api/studio-tools/design/documents/:id/references/:fileId/render', { params: z.object({ id: uuid, fileId: uuid }) },
    (ctx, { params }) => ds.renderReferenceImage(ctx, params.id, params.fileId));
  route('POST', '/api/studio-tools/design/documents/:id/versions', { params: id, body: z.object({ expectedVersion: z.number().int().min(0), doc, note: z.string().trim().max(300).nullish() }).strict() },
    (ctx, { params, body }) => ds.saveVersion(ctx, params.id, body));
  route('POST', '/api/studio-tools/design/documents/:id/restore', { params: id, body: z.object({ expectedVersion: z.number().int().min(1), fromVersion: z.number().int().min(1) }).strict() },
    (ctx, { params, body }) => ds.restoreVersion(ctx, params.id, body));
  route('POST', '/api/studio-tools/design/documents/:id/submit', { params: id, body: z.object({ expectedVersion: z.number().int().min(1) }).strict() },
    (ctx, { params, body }) => ds.submitForReview(ctx, params.id, body));
  route('POST', '/api/studio-tools/design/documents/:id/decision', { params: id, body: z.object({ expectedVersion: z.number().int().min(1), approve: z.boolean(), reason: z.string().trim().max(1000).nullish() }).strict() },
    (ctx, { params, body }) => ds.decide(ctx, params.id, body));
  route('POST', '/api/studio-tools/design/documents/:id/feedback', { params: id, body: z.object({ version: z.number().int().min(1), elementId, body: z.string().trim().min(1).max(2000), assigneeId: uuid.nullish() }).strict() },
    (ctx, { params, body }) => ds.addFeedback(ctx, params.id, body));
  route('PATCH', '/api/studio-tools/design/feedback/:id', { params: id, body: z.object({ expectedRowVersion: z.number().int().min(1), status: z.enum(['open', 'resolved']).optional(), assigneeId: uuid.nullish(), resolution: z.string().trim().max(2000).nullish() }).strict() },
    (ctx, { params, body }) => ds.updateFeedback(ctx, params.id, body));
  // Direct image upload (WS-L): same checks as questionnaire uploads; the
  // file is only ever read back through the authorized download route.
  route('POST', '/api/studio-tools/design/documents/:id/assets', { params: id, body: z.object({ filename: z.string().min(1).max(200), mime: z.string().max(100), base64: z.string().min(1).max(7_000_000), note: z.string().trim().max(300).nullish() }).strict() },
    (ctx, { params, body }) => uploadAsset(ctx, params.id, body));
  route('GET', '/api/studio-tools/design/assets/:id', { params: id }, async (ctx, { params, reply }) => {
    const f = await downloadAsset(ctx, params.id);
    // Private, never cached, never sniffed; downloaded rather than rendered.
    reply.header('Content-Type', f.mime).header('Content-Disposition', `attachment; filename="${f.filename}"`).header('Cache-Control', 'private, no-store').header('X-Content-Type-Options', 'nosniff');
    return reply.send(f.body);
  });
  route('POST', '/api/studio-tools/design/feedback/:id/ai-task', { params: id, body: z.object({}).strict().optional() }, (ctx, { params }) => ds.createAiRevisionTask(ctx, params.id));
}
