import type { FastifyReply, FastifyRequest } from 'fastify';
import { z, type ZodType } from 'zod';
import type { Ctx } from './context';
import type { Db } from './db';
import * as qn from './questionnaires';
import * as qe from './questionnaire-entry';

// One-question-at-a-time questionnaire routes (G1: master brief §6,
// MB-6.6 / MB-6.7). Validation here (strict bodies); authorization, audit
// and the answer rules in questionnaires.ts (guest, token-scoped) and
// questionnaire-entry.ts (team, client access). Nothing is sent from here.
// The original guest load / autosave / submit routes stay in app.ts and are
// unchanged; `/save` is autosave plus the resume position.

type Route = <P, B, Q>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, s: { params?: ZodType<P>; body?: ZodType<B>; query?: ZodType<Q> },
  h: (ctx: Ctx, input: { params: P; body: B; query: Q; req: FastifyRequest; reply: FastifyReply }) => Promise<unknown>) => void;

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be an id');
const id = z.object({ id: uuid });
const token = z.object({ token: z.string().min(20).max(100) });
const answers = z.record(z.string().max(41), z.unknown()).refine((o) => Object.keys(o).length <= 200, 'Too many answers');
const at = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,40}$/).nullish();
// Same shape and ceiling as the portal's attachments (5 MB decoded); the
// MIME list and the content check live in questionnaires.storeQuestionFile.
const upload = z.object({ questionKey: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,40}$/), filename: z.string().min(1).max(200), mime: z.string().max(100), base64: z.string().min(1).max(7_000_000) }).strict();

export function registerQuestionnaireFlowRoutes(route: Route, db: Db, guestGuard: (req: FastifyRequest) => void) {
  void db;
  // ── Guest (the client's private link only) ────────────────────────────
  route('POST', '/api/q/:token/save', { params: token, body: z.object({ answers, at }).strict() },
    async (ctx, { params, body, req }) => { guestGuard(req); return qn.guestAutosave(ctx, params.token, body.answers, body.at); });
  route('POST', '/api/q/:token/files', { params: token, body: upload },
    async (ctx, { params, body, req }) => { guestGuard(req); return qn.guestUpload(ctx, params.token, body); });

  // ── Team entry during a call (client access required) ─────────────────
  route('GET', '/api/onboarding/profiles/:id/questionnaire-entries', { params: id }, (ctx, { params }) => qe.listEntries(ctx, params.id));
  route('POST', '/api/onboarding/profiles/:id/questionnaire-entries', { params: id, body: z.object({ versionId: uuid }).strict() },
    (ctx, { params, body }) => qe.startEntry(ctx, params.id, body.versionId));
  route('GET', '/api/questionnaire-entries/:id', { params: id }, (ctx, { params }) => qe.getEntry(ctx, params.id));
  route('PUT', '/api/questionnaire-entries/:id/answers', { params: id, body: z.object({ answers, at }).strict() },
    (ctx, { params, body }) => qe.saveEntry(ctx, params.id, body.answers, body.at));
  route('POST', '/api/questionnaire-entries/:id/files', { params: id, body: upload }, (ctx, { params, body }) => qe.uploadEntryFile(ctx, params.id, body));
  route('POST', '/api/questionnaire-entries/:id/submit', { params: id, body: z.object({ answers: answers.optional() }).strict() },
    (ctx, { params, body }) => qe.submitEntry(ctx, params.id, body.answers));
  route('GET', '/api/questionnaire-files/:id', { params: id }, async (ctx, { params, reply }) => {
    const f = await qe.downloadFile(ctx, params.id);
    // Private, never cached, never sniffed; downloaded rather than rendered.
    reply.header('Content-Type', f.mime).header('Content-Disposition', `attachment; filename="${f.filename}"`).header('Cache-Control', 'private, no-store');
    return reply.send(f.body);
  });
}
