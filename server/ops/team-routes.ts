import type { FastifyReply, FastifyRequest } from 'fastify';
import { z, type ZodType } from 'zod';
import type { Ctx } from './context';
import type { Db } from './db';
import { many } from './db';
import { internal } from './authz';
import * as dialing from './dialing';
import * as onb from './team-onboarding';
import * as team from './team';
import * as people from './people';
import { integrationsStatus } from './team-integrations';

// Team HTTP routes (§13), registered from app.ts next to registerAiRoutes.
// Validation here; authorization in dialing.ts, team-onboarding.ts,
// team.ts and people.ts (every handler re-checks the caller).

type Route = <P, B, Q>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, s: { params?: ZodType<P>; body?: ZodType<B>; query?: ZodType<Q> },
  h: (ctx: Ctx, input: { params: P; body: B; query: Q; req: FastifyRequest; reply: FastifyReply }) => Promise<unknown>) => void;

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be an id');
const id = z.object({ id: uuid });
const text = (max: number) => z.string().trim().max(max);
const caps = z.object(Object.fromEntries(dialing.CAPABILITY_KEYS.map((k) => [k, z.boolean()])) as Record<dialing.Capability, z.ZodBoolean>).strict();
const policyBody = z.object({
  expectedVersion: z.number().int().min(0),
  scopes: z.object({ assigned_leads: z.boolean(), neighborhoods: z.boolean(), shared_pool: z.boolean() }).strict(),
  dailyCallGoal: z.number().int().min(0).max(500),
  capabilities: caps,
  discountLimitPercent: z.number().int().min(0).max(50).nullable(),
  territories: z.array(text(120).min(1)).max(50).default([]),
  industries: z.array(text(120).min(1)).max(50).default([]),
  campaignIds: z.array(uuid).max(50).default([]),
  clientIds: z.array(uuid).max(50).default([]),
}).strict();
const availability = z.partialRecord(z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']), z.array(z.string().max(11)).max(6));
const answer = z.union([z.string().max(2000), z.number(), z.array(z.string().max(100)).max(20), z.null()]);

export function registerTeamRoutes(route: Route, _db: Db) {
  // People directory: counts, status, stage, track and 30-day sales bars.
  route('GET', '/api/team/directory', {}, async (ctx) => {
    const m = internal(ctx);
    const bars = await dialing.salesBars(ctx, 30);
    if (m.role === 'staff') {
      return { self: m.id, canManage: false, counts: null, people: [{ id: m.id, email: m.email, displayName: m.displayName, role: m.role, status: m.status }], sales: bars, agents: null };
    }
    const p = await onb.pipeline(ctx);
    const agents = await many<{ id: string; name: string; status: string; role_key: string | null }>(ctx.db,
      `select a.id, a.name, a.status, f.role_key from ops.agent_identities a left join ops.role_folders f on f.id=a.role_folder_id where a.organization_id=$1 order by a.name`, [m.organizationId]).catch(() => null);
    const counts = { total: p.people.length, active: p.people.filter((x) => x.status === 'active').length, onboarding: p.people.filter((x) => ['paperwork', 'profile', 'assessment', 'submitted', 'corrections', 'training'].includes(x.stage)).length,
      suspended: p.people.filter((x) => x.status === 'suspended').length, invitations: p.invitations.length };
    return { self: m.id, canManage: m.role === 'owner', counts, people: p.people, invitations: p.invitations, sales: bars, agents };
  });
  route('GET', '/api/team/sales-home', {}, (ctx) => dialing.salesHome(ctx));
  route('GET', '/api/team/sales', { query: z.object({ days: z.enum(['7', '30', '90']).optional() }) }, (ctx, { query }) => dialing.salesBars(ctx, Number(query.days ?? 30)));

  // Dialing permissions.
  route('GET', '/api/me/dialing', {}, async (ctx) => dialing.getPolicy(ctx, internal(ctx).id));
  route('GET', '/api/team/dialing/:id', { params: id }, (ctx, { params }) => dialing.getPolicy(ctx, params.id));
  route('PUT', '/api/team/dialing/:id', { params: id, body: policyBody }, (ctx, { params, body }) => dialing.setPolicy(ctx, params.id, body));

  // Invitations with a role track and the applicable paperwork (copy-a-link only; no email is sent).
  route('POST', '/api/team/onboarding/invitations', { body: z.object({
    email: z.string().trim().max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'must be an email address'),
    role: z.enum(['manager', 'staff']), track: z.enum(onb.TRACKS), paperwork: z.array(z.enum(onb.DOC_KINDS)).max(5).default([]),
  }).strict() }, (ctx, { body }) => team.createInvitation(ctx, body));

  // The person's own onboarding (works while waiting for review).
  route('GET', '/api/team/onboarding/me', {}, (ctx) => onb.myOnboarding(ctx));
  route('PUT', '/api/team/onboarding/me/profile', { body: z.object({
    expectedVersion: z.number().int().min(1), finish: z.boolean().default(false),
    preferredName: text(60).optional(), timezone: z.string().min(1).max(64), availability, hoursPerWeek: z.number().int().nullable().optional(), startDate: z.string().max(10).nullable().optional(),
  }).strict() }, (ctx, { body }) => onb.saveProfile(ctx, body));
  route('PUT', '/api/team/onboarding/me/assessment', { body: z.object({ expectedVersion: z.number().int().min(1), submit: z.boolean().default(false), answers: z.record(z.string().max(40), answer) }).strict() },
    (ctx, { body }) => onb.saveAssessment(ctx, body));
  route('POST', '/api/team/onboarding/me/training', { body: z.object({ key: z.string().max(40) }).strict() }, (ctx, { body }) => onb.tickTraining(ctx, body.key));
  route('POST', '/api/team/onboarding/me/welcome', { body: z.object({ step: z.string().max(40), status: z.enum(['done', 'skipped']) }).strict() }, (ctx, { body }) => onb.recordWelcome(ctx, body.step, body.status));

  // Owner and manager: the pipeline; owner decisions.
  route('GET', '/api/team/onboarding', {}, (ctx) => onb.pipeline(ctx));
  route('GET', '/api/team/onboarding/:id', { params: id }, (ctx, { params }) => onb.onboardingDetail(ctx, params.id));
  route('POST', '/api/team/onboarding/:id/decision', { params: id, body: z.object({ decision: z.enum(['approve', 'corrections', 'decline']), note: text(2000).nullable().default(null), expectedVersion: z.number().int().min(1) }).strict() },
    (ctx, { params, body }) => onb.decide(ctx, params.id, body));
  route('POST', '/api/team/onboarding/:id/track', { params: id, body: z.object({ track: z.enum(onb.TRACKS) }).strict() }, (ctx, { params, body }) => onb.setTrack(ctx, params.id, body.track));
  route('POST', '/api/team/onboarding/:id/certify', { params: id, body: z.object({ key: z.string().max(40), done: z.boolean() }).strict() }, (ctx, { params, body }) => onb.certifyTraining(ctx, params.id, body.key, body.done));
  route('POST', '/api/team/onboarding/:id/activate', { params: id, body: z.object({}).strict() }, (ctx, { params }) => onb.activate(ctx, params.id));
  route('POST', '/api/team/onboarding/:id/documents', { params: id, body: z.object({ kind: z.enum(onb.DOC_KINDS), title: text(200).nullable().default(null) }).strict() },
    (ctx, { params, body }) => onb.addDocument(ctx, params.id, body.kind, body.title));
  route('POST', '/api/team/documents/:id', { params: id, body: z.object({ status: z.enum(['prepared', 'signed', 'waived']), providerRef: text(200).nullable().default(null), note: text(500).nullable().default(null) }).strict() },
    (ctx, { params, body }) => onb.setDocument(ctx, params.id, body));

  // Offboarding: the external steps the app cannot do itself.
  route('GET', '/api/team/people/:id/external-actions', { params: id }, (ctx, { params }) => people.externalActions(ctx, params.id));
  route('POST', '/api/team/external-actions/:id', { params: id, body: z.object({ status: z.enum(['pending', 'done', 'not_applicable']) }).strict() }, (ctx, { params, body }) => people.setExternalAction(ctx, params.id, body.status));

  // Integrations: read-only provider and flag status.
  route('GET', '/api/team/integrations', {}, async (ctx) => integrationsStatus(ctx));
}
