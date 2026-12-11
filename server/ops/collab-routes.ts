import type { FastifyReply, FastifyRequest } from 'fastify';
import { z, type ZodType } from 'zod';
import type { Ctx } from './context';
import type { Db } from './db';
import * as wr from './war-room';
import * as team from './team-chat';
import * as growth from './growth';

// War Room, team conversations, notifications and Growth Manager routes
// (run 2 WS-B: master brief §8, §14). Strict bodies; authorization, scope
// and audit live in war-room.ts, team-chat.ts and growth.ts. No route
// accepts an author, a provider or a model, and none calls a model: agent
// work runs only through academy.runAgentTask.

type Route = <P, B, Q>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, s: { params?: ZodType<P>; body?: ZodType<B>; query?: ZodType<Q> },
  h: (ctx: Ctx, input: { params: P; body: B; query: Q; req: FastifyRequest; reply: FastifyReply }) => Promise<unknown>) => void;

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be an id');
const id = z.object({ id: uuid });
const key = z.string().min(8).max(120);
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date (YYYY-MM-DD)');

export function registerCollabRoutes(route: Route, _db: Db) {
  // ── War Room ──────────────────────────────────────────────────────────
  route('GET', '/api/war-rooms', {}, (ctx) => wr.warRoomList(ctx));
  route('GET', '/api/war-rooms/:id', { params: id }, (ctx, { params }) => wr.warRoomView(ctx, params.id));
  route('GET', '/api/war-rooms/:id/summary', { params: id, query: z.object({ from: day.optional(), to: day.optional() }).strict() },
    (ctx, { params, query }) => wr.warRoomSummary(ctx, params.id, query));
  route('POST', '/api/war-rooms/:id/messages', { params: id, body: z.object({
    body: text(1, 8000),
    mentions: z.array(z.object({ kind: z.enum(['agent', 'membership']), id: uuid, assign: z.boolean() }).strict()).max(12).default([]),
    agentIds: z.array(uuid).max(8).default([]),
    attachments: z.array(z.object({ kind: z.enum(['artifact', 'task']), id: uuid }).strict()).max(10).default([]),
    idempotencyKey: key,
  }).strict() }, (ctx, { params, body }) => wr.postWarRoomMessage(ctx, params.id, body));
  route('PUT', '/api/war-rooms/:id/settings', { params: id, body: z.object({
    mode: z.enum(wr.MODES), specialists: z.array(uuid).max(8).default([]),
    budgetCapMinor: z.number().int().min(0).max(100_000_000).nullable(), expectedVersion: z.number().int().min(0),
  }).strict() }, (ctx, { params, body }) => wr.updateSettings(ctx, params.id, body));
  route('POST', '/api/war-rooms/:id/pause', { params: id, body: z.object({ paused: z.boolean(), reason: z.string().trim().max(500).nullish() }).strict() },
    (ctx, { params, body }) => wr.setPaused(ctx, params.id, body));
  route('POST', '/api/war-room-assignments/:id/run', { params: id, body: z.object({ idempotencyKey: key }).strict() },
    (ctx, { params, body }) => wr.runAssignment(ctx, params.id, body));

  // ── Team conversations and notifications ──────────────────────────────
  route('GET', '/api/team-chat', {}, (ctx) => team.teamHome(ctx));
  route('POST', '/api/team-chat/threads', { body: z.object({
    kind: z.enum(['direct', 'group']), memberIds: z.array(uuid).min(1).max(30), title: z.string().trim().max(200).nullish(), idempotencyKey: key,
  }).strict() }, (ctx, { body }) => team.createTeamThread(ctx, body));
  route('GET', '/api/team-chat/threads/:id', { params: id }, (ctx, { params }) => team.teamThread(ctx, params.id));
  route('POST', '/api/team-chat/threads/:id/messages', { params: id, body: z.object({ body: text(1, 8000), idempotencyKey: key }).strict() },
    (ctx, { params, body }) => team.postTeamMessage(ctx, params.id, body));
  route('POST', '/api/team-chat/threads/:id/read', { params: id, body: z.object({}).strict() }, (ctx, { params }) => team.markTeamRead(ctx, params.id));
  route('POST', '/api/team-chat/threads/:id/members', { params: id, body: z.object({ memberIds: z.array(uuid).min(1).max(30) }).strict() },
    (ctx, { params, body }) => team.addTeamMembers(ctx, params.id, body));
  route('GET', '/api/notifications', {}, (ctx) => team.notifications(ctx));
  route('POST', '/api/notifications/read-all', { body: z.object({}).strict() }, (ctx) => team.readAllNotifications(ctx));
  route('POST', '/api/notifications/:id/read', { params: id, body: z.object({}).strict() }, (ctx, { params }) => team.readNotification(ctx, params.id));

  // ── Growth Manager: Monitor & Improve ─────────────────────────────────
  route('GET', '/api/growth/projects/:id', { params: id }, (ctx, { params }) => growth.growthDashboard(ctx, params.id));
  route('POST', '/api/growth/projects/:id/review', { params: id, body: z.object({ focus: text(3, 300), note: z.string().trim().max(4000).nullish() }).strict() },
    (ctx, { params, body }) => growth.recordReview(ctx, params.id, body));
  route('POST', '/api/growth/projects/:id/memory', { params: id, body: z.object({
    category: z.enum(growth.MEMORY_CATEGORIES), title: text(1, 200), note: z.string().trim().max(4000).nullish(),
    refType: z.enum(growth.MEMORY_REF_TYPES).nullish(), refId: uuid.nullish(),
  }).strict() }, (ctx, { params, body }) => growth.addMemory(ctx, params.id, body));
  route('POST', '/api/growth/memory/:id/supersede', { params: id, body: z.object({}).strict() }, (ctx, { params }) => growth.supersedeMemory(ctx, params.id));
  route('POST', '/api/growth/projects/:id/opportunities', { params: id, body: z.object({
    area: z.enum(['website', 'marketing', 'seo', 'automation', 'crm', 'leads', 'delivery', 'other']), title: text(3, 300), detail: z.string().trim().max(4000).nullish(), changeKind: z.enum(growth.CHANGE_KINDS),
  }).strict() }, (ctx, { params, body }) => growth.createOpportunity(ctx, params.id, body));
  route('POST', '/api/growth/opportunities/:id/decide', { params: id, body: z.object({
    decision: z.enum(['approved', 'rejected', 'dismissed', 'done']), note: z.string().trim().max(2000).nullish(), expectedVersion: z.number().int().min(1),
  }).strict() }, (ctx, { params, body }) => growth.decideOpportunity(ctx, params.id, body));
}
