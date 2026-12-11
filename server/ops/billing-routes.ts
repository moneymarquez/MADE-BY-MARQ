import type { FastifyReply, FastifyRequest } from 'fastify';
import { z, type ZodType } from 'zod';
import type { Ctx } from './context';
import type { Db } from './db';
import * as f from './billing-finance';
import { periodQuery } from './analytics-routes';

// Billing v2 HTTP routes (/api/billing/*; master brief §12). The existing
// DEV-040 routes (GET /api/billing, pay-link rotate/revoke, export and the
// reconciliation queue) stay in app.ts unchanged. Bodies are strict. The
// only amounts accepted are expense amounts the owner records for
// bookkeeping: they are stored, never sent to Stripe, and no route here
// charges, refunds or marks anything paid.

type Route = <P, B, Q>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, s: { params?: ZodType<P>; body?: ZodType<B>; query?: ZodType<Q> },
  h: (ctx: Ctx, input: { params: P; body: B; query: Q; req: FastifyRequest; reply: FastifyReply }) => Promise<unknown>) => void;

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be an id');
const id = z.object({ id: uuid });
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date (YYYY-MM-DD)');
const expense = z.object({
  category: z.enum(f.EXPENSE_CATEGORIES),
  description: z.string().trim().min(1).max(300),
  vendor: z.string().trim().max(200).nullish(),
  amountMinor: z.number().int().min(1).max(100_000_000_000),
  incurredOn: day,
  recurrence: z.enum(['none', 'monthly', 'yearly']).optional(),
  allocation: z.enum(f.ALLOCATIONS).optional(),
  clientId: uuid.nullish(),
  serviceCode: z.string().regex(/^[A-Z][A-Z0-9]{0,15}(-[A-Z0-9]{1,16}){0,3}$/, 'must be a catalog code').nullish(),
  channel: z.string().regex(/^[a-z][a-z0-9_]{0,40}$/, 'must be a channel key (lowercase)').nullish(),
  clientAdFunds: z.boolean().optional(),
  note: z.string().trim().max(2000).nullish(),
}).strict();

export function registerBillingRoutes(route: Route, _db: Db) {
  route('GET', '/api/billing/summary', { query: periodQuery }, (ctx, { query }) => f.billingSummary(ctx, query));
  route('GET', '/api/billing/clients', {}, (ctx) => f.clientBilling(ctx));
  route('GET', '/api/billing/pricing', {}, (ctx) => f.pricing(ctx));
  route('GET', '/api/billing/forecast', {}, (ctx) => f.forecast(ctx));
  route('GET', '/api/billing/expenses', { query: periodQuery.extend({ includeVoided: z.enum(['true', 'false']).optional() }) },
    (ctx, { query }) => f.listExpenses(ctx, { ...query, includeVoided: query.includeVoided === 'true' }));
  route('POST', '/api/billing/expenses', { body: expense }, (ctx, { body }) => f.createExpense(ctx, body));
  route('PUT', '/api/billing/expenses/:id', { params: id, body: expense.extend({ version: z.number().int().min(1) }) }, (ctx, { params, body }) => f.updateExpense(ctx, params.id, body));
  route('POST', '/api/billing/expenses/:id/void', { params: id, body: z.object({ reason: z.string().trim().min(1).max(500) }).strict() }, (ctx, { params, body }) => f.voidExpense(ctx, params.id, body.reason));
}
