import type { FastifyReply, FastifyRequest } from 'fastify';
import { z, type ZodType } from 'zod';
import type { Ctx } from './context';
import type { Db } from './db';
import * as pc from './proposal-costs';
import * as dt from './delivery-targets';
import * as lc from './lead-contact';

// G3 routes (master brief MB-6.11, MB-8.9). Strict bodies here;
// authorization, tenant scope and audit in the modules. Nothing here sends,
// spends or calls a provider, and no route takes a payment amount.

type Route = <P, B, Q>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, s: { params?: ZodType<P>; body?: ZodType<B>; query?: ZodType<Q> },
  h: (ctx: Ctx, input: { params: P; body: B; query: Q; req: FastifyRequest; reply: FastifyReply }) => Promise<unknown>) => void;

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be an id');
const id = z.object({ id: uuid });
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date (YYYY-MM-DD)')
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s, 'must be a real date');
const note = z.string().trim().max(2000).nullish();

export function registerG3Routes(route: Route, _db: Db) {
  // Proposal option costs: owner only (403 for everyone else, audited).
  route('GET', '/api/proposals/:id/costs', { params: id }, (ctx, { params }) => pc.proposalCosts(ctx, params.id));
  route('PUT', '/api/proposals/:id/costs/:option', {
    params: z.object({ id: uuid, option: z.string().regex(/^(all|option-[1-9][0-9]?)$/, 'must be an option key') }),
    body: z.object({ costMinor: z.number().int().min(0).max(100_000_000_000), note, expectedVersion: z.number().int().min(0) }).strict(),
  }, (ctx, { params, body }) => pc.setProposalCost(ctx, params.id, params.option, body));

  // Delivery targets: owner or manager; staff read them on the Scaling Map.
  route('PUT', '/api/studio/projects/:id/targets', {
    params: id,
    body: z.object({ milestoneKey: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/).nullable(), targetOn: day.nullable(), note, expectedVersion: z.number().int().min(0) }).strict(),
  }, (ctx, { params, body }) => dt.setDeliveryTarget(ctx, params.id, body));

  // Recorded contact attempts on a lead (speed to lead).
  route('GET', '/api/leads/:id/contact-attempts', { params: id }, (ctx, { params }) => lc.contactAttempts(ctx, params.id));
  route('POST', '/api/leads/:id/contact-attempts', {
    params: id,
    body: z.object({ channel: z.enum(lc.CONTACT_CHANNELS), attemptedAt: z.string().max(40).refine((s) => !Number.isNaN(Date.parse(s)), 'must be a date-time').nullish(), note }).strict(),
  }, (ctx, { params, body }) => lc.recordContactAttempt(ctx, params.id, body));
}
