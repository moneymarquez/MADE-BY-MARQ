import type { FastifyReply, FastifyRequest } from 'fastify';
import { z, type ZodType } from 'zod';
import type { Ctx } from './context';
import type { Db } from './db';
import * as voice from './voice-delegation';
import { AUDIO_MIMES, MAX_TEST_TRANSCRIPT } from './transcription';
import { DEPARTMENTS } from './voice-structure';

// Voice delegation HTTP routes (/api/voice/*). Validation here, authorization
// in voice-delegation.ts. Bodies are strict: no route accepts a provider, a
// structurer result or an author, and audio arrives as base64 JSON (the
// API takes JSON only) within the app's 8 MB body limit.

type Route = <P, B, Q>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, s: { params?: ZodType<P>; body?: ZodType<B>; query?: ZodType<Q> },
  h: (ctx: Ctx, input: { params: P; body: B; query: Q; req: FastifyRequest; reply: FastifyReply }) => Promise<unknown>) => void;

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be an id');
const id = z.object({ id: uuid });
const key = z.string().min(8).max(120);
const days = z.number().int().min(1).max(365);
const assignee = z.object({ kind: z.enum(['membership', 'agent']), id: uuid }).strict();

export function registerVoiceRoutes(route: Route, _db: Db) {
  route('GET', '/api/voice/state', {}, (ctx) => voice.state(ctx));
  route('PUT', '/api/voice/policy', { body: z.object({ enabled: z.boolean(), defaultRetentionDays: days, managersSeeAll: z.boolean(), modelStructuring: z.boolean(), expectedVersion: z.number().int().min(0) }).strict() },
    (ctx, { body }) => voice.setPolicy(ctx, body));
  route('GET', '/api/voice/permissions', {}, (ctx) => voice.permissions(ctx));
  route('PUT', '/api/voice/permissions/:id', { params: id, body: z.object({ mayRecord: z.boolean(), retentionDays: days.nullable(), expectedVersion: z.number().int().min(0) }).strict() },
    (ctx, { params, body }) => voice.setPermission(ctx, params.id, body));
  route('POST', '/api/voice/consent', { body: z.object({ consentVersion: z.string().max(40) }).strict() }, (ctx, { body }) => voice.giveConsent(ctx, body));
  route('POST', '/api/voice/consent/withdraw', { body: z.object({}).strict() }, (ctx) => voice.withdrawConsent(ctx));
  route('POST', '/api/voice/recordings', { body: z.object({
    mime: z.enum(AUDIO_MIMES),
    // A little over the cap so the server reports the size itself.
    base64: z.string().min(4).max(7_600_000),
    durationMs: z.number().int().min(0).max(3_600_000).nullish(),
    testTranscript: z.string().trim().max(MAX_TEST_TRANSCRIPT).nullish(),
    idempotencyKey: key,
  }).strict() }, (ctx, { body }) => voice.upload(ctx, body));
  route('GET', '/api/voice/recordings/:id/audio', { params: id }, async (ctx, { params, reply }) => {
    const f = await voice.audio(ctx, params.id);
    reply.header('Content-Type', f.mime).header('Content-Disposition', 'inline').header('Cache-Control', 'private, no-store');
    return reply.send(f.body);
  });
  route('DELETE', '/api/voice/recordings/:id', { params: id }, (ctx, { params }) => voice.deleteAudio(ctx, params.id));
  route('GET', '/api/voice/transcripts/:id', { params: id }, (ctx, { params }) => voice.view(ctx, params.id));
  route('POST', '/api/voice/transcripts/:id/structure', { params: id, body: z.object({ mode: z.enum(['auto', 'rules']) }).strict() }, (ctx, { params, body }) => voice.structure(ctx, params.id, body));
  route('POST', '/api/voice/transcripts/:id/delegate', { params: id, body: z.object({ expected: z.array(z.object({ id: uuid, version: z.number().int().min(1) }).strict()).min(1).max(40) }).strict() },
    (ctx, { params, body }) => voice.delegate(ctx, params.id, body));
  route('POST', '/api/voice/transcripts/:id/discard', { params: id, body: z.object({}).strict() }, (ctx, { params }) => voice.discard(ctx, params.id));
  route('PATCH', '/api/voice/items/:id', { params: id, body: z.object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(4000).optional(),
    projectId: uuid.nullable().optional(),
    assignee: assignee.nullable().optional(),
    dueAt: z.string().datetime().nullable().optional(),
    department: z.enum(DEPARTMENTS).optional(),
    status: z.enum(['proposed', 'dropped']).optional(),
    expectedVersion: z.number().int().min(1),
  }).strict() }, (ctx, { params, body }) => voice.updateItem(ctx, params.id, body));
  route('POST', '/api/voice/retention/run', { body: z.object({}).strict() }, (ctx) => voice.runRetention(ctx));
}
