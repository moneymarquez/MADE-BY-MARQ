import type { FastifyReply, FastifyRequest } from 'fastify';
import { z, type ZodType } from 'zod';
import type { Ctx } from '../context';
import type { Db } from '../db';
import { many, one } from '../db';
import { requireOwnerStepUp, requireRole } from '../authz';
import { tx } from '../db';
import { conflict, notFound } from '../errors';
import { audit } from '../audit';
import { spendSummary } from './budget';
import { capabilityViews, policyHistory, setCapability, setChannel, setGlobalPause, setSettings } from './control';
import { decisionDetail, decisions, funnel, handleReply, overview, resolveArtifact, snooze } from './inbox';
import { command, EXAMPLES } from './chief';
import { cancelJob, editAction, removeFromBatch, retryJob, startJob } from './pipeline';
import { recordReply } from './channels';
import { CAPABILITY, CHANNELS, MODES, type Channel } from './model';
import { grokStatus } from './reviewers';
import { liveGatewayStatus } from '../model-gateway';
import { isPaid } from '../ai-budget';

// Growth engine HTTP routes (/api/growth/*). Owner and managers only; staff
// keep their own call screens. Raising any authority needs the owner with
// a fresh step-up (checked in control.ts); approvals are decided through
// the existing POST /api/approvals/:id/decide.

type Route = <P, B, Q>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, s: { params?: ZodType<P>; body?: ZodType<B>; query?: ZodType<Q> },
  h: (ctx: Ctx, input: { params: P; body: B; query: Q; req: FastifyRequest; reply: FastifyReply }) => Promise<unknown>) => void;

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be an id');
const id = z.object({ id: uuid });
const channel = z.enum(CHANNELS);
const version = z.number().int().min(1);
const reason = z.string().trim().max(300).nullish();
const limits = z.record(z.string().regex(/^per_(run|day|week)$/), z.number().int().min(0).max(500));

const mgr = (ctx: Ctx) => requireRole(ctx, 'owner', 'manager');

export function registerGrowthRoutes(route: Route, _db: Db) {
  route('GET', '/api/growth/overview', {}, (ctx) => overview(ctx));
  route('GET', '/api/growth/decisions', { query: z.object({ filter: z.enum(['awaiting', 'critical', 'snoozed', 'resolved']).optional() }) }, (ctx, { query }) => decisions(ctx, query.filter ?? 'awaiting'));
  route('GET', '/api/growth/decisions/:key', { params: z.object({ key: z.string().regex(/^(approval|artifact|reply):[0-9a-f-]{36}$/i) }) }, (ctx, { params }) => decisionDetail(ctx, params.key));
  route('POST', '/api/growth/decisions/:key/snooze', { params: z.object({ key: z.string().min(3).max(120) }), body: z.object({ hours: z.number().int().min(0).max(168) }).strict() }, (ctx, { params, body }) => snooze(ctx, params.key, body.hours));
  route('POST', '/api/growth/artifacts/:id/resolve', { params: id, body: z.object({ decision: z.enum(['dismiss', 'retry']), note: z.string().max(500).nullish() }).strict() },
    async (ctx, { params, body }) => {
      const r = await resolveArtifact(ctx, params.id, body);
      if (r.retry) {
        const a = (await one<{ job_id: string }>(ctx.db, `select job_id from ops.ge_artifacts where id=$1`, [params.id]))!;
        const j = (await one<{ channel: Channel; capability_key: string; input: Record<string, unknown> }>(ctx.db, `select channel, capability_key, input from ops.ge_jobs where id=$1`, [a.job_id]))!;
        const m = mgr(ctx);
        return { ...r, job: await startJob(ctx, m.organizationId, { channel: j.channel, capabilityKey: j.capability_key, trigger: 'manual', input: j.input, idempotencyKey: `resolve:${params.id}`, createdBy: m.id }) };
      }
      return r;
    });

  // Autonomy (advanced controls): modes, limits, trust evidence, spend, history.
  route('GET', '/api/growth/autonomy', {}, async (ctx) => {
    const m = mgr(ctx);
    const v = await capabilityViews(ctx, ctx.db, m.organizationId);
    return {
      settings: v.settings, channels: v.channels, capabilities: v.capabilities, spend: await spendSummary(ctx.db, m.organizationId, ctx.now()),
      secondReviewer: { connected: !!ctx.providers.secondReviewer, ...grokStatus(process.env, ctx.cfg.providerMode) },
      // Names and states only, never key values.
      ai: { connected: isPaid(ctx.providers.modelGateway), routine: isPaid(ctx.providers.routineModelGateway) ? ctx.providers.routineModelGateway!.model : null, ...liveGatewayStatus(process.env, ctx.cfg.providerMode) },
      sending: { outreach: ctx.cfg.flags.outreach, email: ctx.cfg.flags.email, providerMode: ctx.cfg.providerMode },
      history: await policyHistory(ctx, 30), canChange: m.role === 'owner', modes: MODES,
    };
  });
  route('PUT', '/api/growth/capabilities/:key/policy', { params: z.object({ key: z.string().regex(/^[a-z_]+\.[a-z_]+$/) }), body: z.object({ mode: z.enum(MODES).optional(), limits: limits.optional(), clearCritical: z.boolean().optional(), reason, expectedVersion: version }).strict() },
    (ctx, { params, body }) => { if (!CAPABILITY[params.key]) throw notFound('capability'); return setCapability(ctx, params.key, body); });
  route('PUT', '/api/growth/channels/:channel', { params: z.object({ channel }), body: z.object({ paused: z.boolean().optional(), reason, goal: z.record(z.string().regex(/^[a-z_]{1,40}$/), z.number().int().min(0).max(10_000)).optional(), expectedVersion: version }).strict() },
    (ctx, { params, body }) => setChannel(ctx, params.channel, body));
  route('POST', '/api/growth/pause', { body: z.object({ paused: z.boolean(), reason, expectedVersion: version }).strict() }, (ctx, { body }) => setGlobalPause(ctx, body));
  route('PUT', '/api/growth/settings', {
    body: z.object({
      objective: z.record(z.string().regex(/^[a-z_]{1,40}$/), z.number().int().min(0).max(10_000)).optional(),
      dailyCapMinor: z.number().int().min(0).max(100_000).optional(), monthlyCapMinor: z.number().int().min(0).max(1_000_000).optional(),
      secondReview: z.enum(['off', 'shadow', 'on']).optional(), autorun: z.boolean().optional(),
      sender: z.object({ name: z.string().trim().max(100).optional(), business: z.string().trim().max(120).optional(), address: z.string().trim().max(300).optional(), reply_to: z.string().trim().email().max(200).optional().or(z.literal('')),
        mailboxes: z.array(z.string().trim().email().max(200)).max(10).optional(), per_mailbox_daily: z.number().int().min(1).max(50).optional() }).strict().optional(),
      expectedVersion: version,
    }).strict(),
  }, (ctx, { body }) => setSettings(ctx, body));

  // One channel workspace: overview, work, approvals, activity, settings.
  route('GET', '/api/growth/channels/:channel', { params: z.object({ channel }) }, async (ctx, { params }) => {
    const m = mgr(ctx);
    const v = await capabilityViews(ctx, ctx.db, m.organizationId);
    const [jobs, approvals, activity, counts] = await Promise.all([
      many(ctx.db, `select id, capability_key, state, trigger, result, blocker, created_at, finished_at from ops.ge_jobs where organization_id=$1 and channel=$2 order by created_at desc limit 20`, [m.organizationId, params.channel]),
      many(ctx.db, `select a.id approval_id, b.id batch_id, b.title, cardinality(b.action_ids) n, a.requested_at from ops.approvals a join ops.ge_batches b on b.id=a.subject_id where a.organization_id=$1 and a.kind='growth_batch' and a.status='pending' and b.channel=$2 order by a.requested_at`, [m.organizationId, params.channel]),
      many(ctx.db, `select x.id, x.kind, x.state, x.blocked_reason, x.recipient->>'business' business, x.updated_at, x.synthetic from ops.ge_actions x where x.organization_id=$1 and x.channel=$2 order by x.updated_at desc limit 25`, [m.organizationId, params.channel]),
      one<{ internal: number; pending: number; confirmed: number; blocked: number; escalated: number }>(ctx.db, `select
          (select count(*)::int from ops.ge_artifacts where organization_id=$1 and channel=$2 and status='approved_internal' and created_at > now() - interval '30 days') internal,
          (select count(*)::int from ops.ge_actions where organization_id=$1 and channel=$2 and state='pending_approval') pending,
          (select count(*)::int from ops.ge_actions where organization_id=$1 and channel=$2 and state='confirmed' and confirmed_at > now() - interval '30 days') confirmed,
          (select count(*)::int from ops.ge_actions where organization_id=$1 and channel=$2 and state='blocked' and updated_at > now() - interval '30 days') blocked,
          (select count(*)::int from ops.ge_artifacts where organization_id=$1 and channel=$2 and status='escalated') escalated`, [m.organizationId, params.channel]),
    ]);
    return {
      channel: v.channels.find((c) => c.channel === params.channel), paused: v.settings.paused,
      capabilities: v.capabilities.filter((c) => c.channel === params.channel), jobs, approvals, activity, counts,
      artifacts: await many(ctx.db, `select id, kind, status, version, revisions, content, validation, synthetic, created_at from ops.ge_artifacts where organization_id=$1 and channel=$2 order by created_at desc limit 25`, [m.organizationId, params.channel]),
    };
  });

  // Runs (jobs). Manual and scheduled runs are the same job.
  route('GET', '/api/growth/runs', { query: z.object({ channel: channel.optional(), state: z.string().max(30).optional() }) }, async (ctx, { query }) => {
    const m = mgr(ctx);
    return many(ctx.db, `select id, channel, capability_key, state, trigger, result, blocker, attempts, created_at, finished_at from ops.ge_jobs where organization_id=$1 and ($2::text is null or channel=$2) and ($3::text is null or state=$3) order by created_at desc limit 50`,
      [m.organizationId, query.channel ?? null, query.state ?? null]);
  });
  route('POST', '/api/growth/runs', { body: z.object({ channel, capability: z.string().regex(/^[a-z_]+\.[a-z_]+$/), input: z.record(z.string().regex(/^[a-zA-Z_]{1,40}$/), z.union([z.string().max(120), z.number(), z.boolean(), z.null()])).optional(), idempotencyKey: z.string().min(8).max(120) }).strict() },
    async (ctx, { body }) => { const m = mgr(ctx); return startJob(ctx, m.organizationId, { channel: body.channel, capabilityKey: body.capability, trigger: 'manual', input: body.input ?? {}, idempotencyKey: `manual:${body.idempotencyKey}`, createdBy: m.id }); });
  route('POST', '/api/growth/searches/:id/runs', { params: id, body: z.object({ idempotencyKey: z.string().min(8).max(120) }).strict() }, async (ctx, { params, body }) => {
    const m = mgr(ctx);
    if (!(await one(ctx.db, `select 1 from ops.lie_campaigns where organization_id=$1 and id=$2`, [m.organizationId, params.id]))) throw notFound('saved search');
    return startJob(ctx, m.organizationId, { channel: 'business_prospecting', capabilityKey: 'prospecting.outreach_draft', trigger: 'manual', input: { campaignId: params.id }, idempotencyKey: `campaign:${params.id}:${body.idempotencyKey}`, createdBy: m.id });
  });
  route('POST', '/api/growth/runs/:id/retry', { params: id }, async (ctx, { params }) => { const m = mgr(ctx); return retryJob(ctx, m.organizationId, params.id, m.id); });
  route('POST', '/api/growth/runs/:id/cancel', { params: id }, async (ctx, { params }) => { const m = mgr(ctx); return cancelJob(ctx, m.organizationId, params.id); });

  // Exact drafts in a waiting batch: edit (owner) or take one out.
  route('POST', '/api/growth/actions/:id/edit', { params: id, body: z.object({ subject: z.string().trim().min(1).max(200).optional(), body: z.string().trim().min(1).max(4000).optional() }).strict() }, async (ctx, { params, body }) => {
    const owner = await requireOwnerStepUp(ctx, ctx.db, 'growth.action_edit');
    return editAction(ctx, owner.organizationId, owner.id, params.id, body);
  });
  route('POST', '/api/growth/actions/:id/remove', { params: id, body: z.object({ reason: z.string().trim().min(1).max(300) }).strict() }, async (ctx, { params, body }) => { const m = mgr(ctx); return removeFromBatch(ctx, m.organizationId, params.id, body.reason); });
  route('POST', '/api/growth/actions/:id/cancel', { params: id }, async (ctx, { params }) => {
    const m = mgr(ctx);
    return tx(ctx.db, async (c) => {
      const x = await one<{ state: string }>(c, `select state from ops.ge_actions where organization_id=$1 and id=$2 for update`, [m.organizationId, params.id]);
      if (!x) throw notFound('action');
      if (!['approved', 'queued'].includes(x.state)) throw conflict('not_cancellable', x.state === 'executing' || x.state === 'uncertain' ? 'It is already with the provider; it is being reconciled.' : 'Only an approved, unsent action can be cancelled.');
      await c.query(`update ops.ge_actions set state='canceled', blocked_reason='Cancelled before sending', updated_at=now() where id=$1`, [params.id]);
      await audit(c, ctx, { action: 'growth.action_cancel', subjectType: 'ge_action', subjectId: params.id, outcome: 'succeeded' });
      return { canceled: params.id };
    });
  });

  // A reply received outside the app (typed in by a person). Provider webhooks use the same function.
  route('POST', '/api/growth/replies', { body: z.object({ actionId: uuid.optional(), businessId: uuid.optional(), text: z.string().trim().min(1).max(2000), providerEventId: z.string().min(8).max(120) }).strict() },
    async (ctx, { body }) => { const m = mgr(ctx); return recordReply(ctx, m.organizationId, { ...body, source: 'manual', providerEventId: `manual:${body.providerEventId}` }); });

  route('POST', '/api/growth/replies/:id/handled', { params: id, body: z.object({ note: z.string().trim().max(500).nullish() }).strict() }, (ctx, { params, body }) => handleReply(ctx, params.id, body.note ?? null));
  route('POST', '/api/growth/command', { body: z.object({ text: z.string().max(1000) }).strict() }, (ctx, { body }) => command(ctx, body.text));
  route('GET', '/api/growth/command/examples', {}, async (ctx) => { mgr(ctx); return { examples: EXAMPLES }; });
  route('GET', '/api/growth/funnel', { query: z.object({ days: z.coerce.number().int().min(7).max(365).optional() }) }, (ctx, { query }) => funnel(ctx, query.days ?? 30));
}
