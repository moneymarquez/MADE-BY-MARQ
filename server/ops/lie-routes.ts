import type { FastifyReply, FastifyRequest } from 'fastify';
import { z, type ZodType } from 'zod';
import type { Ctx } from './context';
import type { Db } from './db';
import { internal } from './authz';
import * as disc from './lie-discovery';
import * as calls from './lie-calls';
import * as booking from './lie-booking';
import * as pre from './lie-presales';
import { scoreboard } from './lie-score';
import * as out from './lie-outreach';
import * as dem from './lie-demand';
import * as appr from './lie-approvals';
import * as pulls from './lie-pulls';
import * as owner from './lie-owner';
import * as notes from './lie-notes';
import * as auto from './lie-autopilot';
import { lie } from './lie-model';
import { withRadiusCounties } from './places';
import { dial, dialBusiness, dialCampaign, dialFollowUp, dialLead, dialNeighborhoodMembers, dialNewNeighborhood, dialNewSearch, dialQuestionnaire } from './lie-dialing';

// LIE HTTP routes (/api/lie/*, and the guest questionnaire at /api/lq/*).
// Validation here, authorization in the modules; §13 dialing permissions
// (assertDialing, via lie-dialing.ts) at the top of each mapped handler.

type Route = <P, B, Q>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, s: { params?: ZodType<P>; body?: ZodType<B>; query?: ZodType<Q> },
  h: (ctx: Ctx, input: { params: P; body: B; query: Q; req: FastifyRequest; reply: FastifyReply }) => Promise<unknown>) => void;

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'must be an id');
const id = z.object({ id: uuid });
const key = z.string().min(8).max(120);
const text = (max = 2000) => z.string().trim().max(max);
const opt = (max = 2000) => text(max).nullish();
const strs = (n = 20, max = 80) => z.array(z.string().trim().min(1).max(max)).max(n);
const roadmap = z.array(text(400).min(1)).length(6);
const pitchScript = z.array(z.object({ when: text(120).min(1), say: text(800).min(1) }).strict()).max(20);
const pitchBody = z.object({ opener_line: text(600).min(1), follow: text(600), roadmap, offer_key: z.string().max(40).nullable(), script: pitchScript.optional(), notes: z.array(text(400).min(1)).max(10).optional() }).strict();
const localDT = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);

export function registerLieRoutes(route: Route, db: Db, guestGuard: (req: FastifyRequest) => void) {
  // Find Leads
  route('GET', '/api/lie/catalog', {}, async (ctx) => disc.catalog(ctx));
  route('GET', '/api/lie/preferences', {}, async (ctx) => disc.getPreferences(ctx.db, internal(ctx)));
  route('PUT', '/api/lie/preferences', { body: z.object({ prefs: z.record(z.string(), z.unknown()) }) }, (ctx, { body }) => disc.savePreferences(ctx, body.prefs));
  route('GET', '/api/lie/searches', {}, async (ctx) => { await dial(ctx, 'create_lead_searches'); return disc.listCampaigns(ctx); });
  route('POST', '/api/lie/searches', { body: z.object({
    name: text(200).min(1), mode: z.enum(disc.MODES), territoryMode: z.enum(['user_selected', 'agent_recommended']), state: z.string().regex(/^[A-Z]{2}$/),
    counties: strs(20), cities: strs(200), industries: strs(30, 40).min(1), problemFilters: strs(15, 40), forClientId: uuid.nullish(),
    signal: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), description: text(500).min(1), source_url: z.string().url().max(500), kind: z.enum(['weather_warning', 'documented_impact', 'opening', 'expansion', 'new_service']) }).nullish(),
    // MB-4.10 radius search (miles around a point); counties it touches are checked like chosen counties.
    radius: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), miles: z.number().min(0.5).max(100), label: opt(120) }).strict().nullish(),
  }).strict() }, async (ctx, { body }) => { const b = withRadiusCounties(body); await dialNewSearch(ctx, b); return disc.createCampaign(ctx, b); });
  route('GET', '/api/lie/territory', { query: z.object({ state: z.string().regex(/^[A-Z]{2}$/), industries: z.string().max(400).optional() }) },
    async (ctx, { query }) => { await dial(ctx, 'business_intelligence'); return disc.recommendTerritory(ctx, { state: query.state, industries: query.industries ? query.industries.split(',') : [] }); });
  route('GET', '/api/lie/runs', { query: z.object({ campaignId: uuid.optional() }) }, async (ctx, { query }) => { await dial(ctx, 'create_lead_searches'); return disc.listRuns(ctx, query.campaignId); });
  route('POST', '/api/lie/searches/:id/runs', { params: id, body: z.object({
    file: z.string().max(100), target: z.number().int().min(1).max(30000).optional(), idempotencyKey: key, overrides: z.record(z.string(), z.unknown()).optional(),
    limits: z.object({ pages: z.number().int(), browser_seconds: z.number().int(), tokens: z.number().int(), cash_cents: z.number().int(), per_page: z.number().int(), pages_per_business: z.number().int() }).partial().optional(),
  }).strict() }, async (ctx, { params, body }) => { await dialCampaign(ctx, 'create_lead_searches', { campaignId: params.id }); return disc.createRun(ctx, params.id, body); });
  // Lead autopilot: a saved search refills itself once a day (finds and scores only).
  route('GET', '/api/lie/autopilot', {}, async (ctx) => { await dial(ctx, 'create_lead_searches'); return auto.autopilotView(ctx); });
  route('PUT', '/api/lie/searches/:id/autopilot', { params: id, body: z.object({ enabled: z.boolean(), batch: z.number().int().min(1).max(300).optional(), floor: z.number().int().min(1).max(500).optional(), approveMin: z.number().int().min(1).max(100).nullable().optional() }).strict() },
    async (ctx, { params, body }) => { await dialCampaign(ctx, 'create_lead_searches', { campaignId: params.id }); return auto.setAutopilot(ctx, params.id, body); });
  route('GET', '/api/lie/runs/:id', { params: id }, async (ctx, { params }) => { await dialCampaign(ctx, 'create_lead_searches', { runId: params.id }); return disc.runView(ctx, params.id); });
  route('POST', '/api/lie/runs/:id/:action', { params: z.object({ id: uuid, action: z.enum(['pause', 'resume', 'cancel']) }), body: z.object({}).optional() }, async (ctx, { params }) => { await dialCampaign(ctx, 'create_lead_searches', { runId: params.id }); return disc.setRunStatus(ctx, params.id, params.action); });
  route('GET', '/api/lie/businesses/:id', { params: id }, async (ctx, { params }) => { await dialBusiness(ctx, 'business_intelligence', params.id); return disc.businessView(ctx, params.id); });
  route('POST', '/api/lie/businesses/:id/findings', { params: id, body: z.object({ recipe: z.string().max(40), observed: text(1000).min(5), sourceUrl: z.string().url().max(500) }) }, (ctx, { params, body }) => disc.addManualFinding(ctx, params.id, body));
  route('POST', '/api/lie/businesses/:id/qualify-exception', { params: id, body: z.object({ campaignId: uuid, findingId: uuid, rationale: text(1000).min(15) }) }, (ctx, { params, body }) => disc.qualifyException(ctx, params.id, body.campaignId, body));
  route('POST', '/api/lie/businesses/:id/suppress', { params: id, body: z.object({ reason: text(300).min(3) }) }, (ctx, { params, body }) => calls.suppress(ctx, params.id, body.reason));
  route('POST', '/api/lie/findings/:id', { params: id, body: z.object({ action: z.enum(['confirm', 'correct', 'dismiss', 'recheck']), text: opt(1000) }) }, (ctx, { params, body }) => disc.correctFinding(ctx, params.id, { action: body.action, text: body.text ?? undefined }));
  route('POST', '/api/lie/prospects', { body: z.object({ name: text(200).min(1), phone: z.string().max(40), website: opt(300), city: opt(100), state: z.string().regex(/^[A-Z]{2}$/), industry: opt(40), campaignId: uuid.nullish() }) }, async (ctx, { body }) => { await dial(ctx, 'create_lead_searches', { industry: body.industry ?? undefined, campaignId: body.campaignId ?? undefined }); return disc.manualProspect(ctx, body); });
  route('GET', '/api/lie/suppressions', {}, (ctx) => calls.listSuppressions(ctx));
  route('POST', '/api/lie/suppressions/:id/lift', { params: id, body: z.object({}).optional() }, (ctx, { params }) => calls.liftSuppression(ctx, params.id));

  // #76: approvals, Approved Leads folders, queue builder, recommendations
  const approvalStatus = z.enum(['pending_approval', 'approved', 'rejected']);
  route('GET', '/api/lie/approvals', { query: z.object({ status: approvalStatus.optional(), county: text(80).optional(), industry: z.string().max(40).optional(), limit: z.coerce.number().int().min(1).max(200).optional(), offset: z.coerce.number().int().min(0).max(100000).optional() }).strict() },
    async (ctx, { query }) => { await dial(ctx, 'create_lead_searches'); return appr.listApprovals(ctx, query); });
  route('POST', '/api/lie/approvals/:id', { params: id, body: z.object({ decision: z.enum(['approve', 'reject', 'reset']), reason: z.enum(appr.REJECT_REASONS).nullish(), note: opt(500) }).strict() },
    async (ctx, { params, body }) => { await dialLead(ctx, 'create_lead_searches', params.id); return appr.decide(ctx, params.id, body); });
  // #87: one note per lead, shared by the review card and the Lead Card.
  route('GET', '/api/lie/opportunities/:id/note', { params: id }, async (ctx, { params }) => { await notes.canUseNote(ctx, params.id); return notes.getNote(ctx, params.id); });
  route('PUT', '/api/lie/opportunities/:id/note', { params: id, body: z.object({ body: z.string().max(4000) }).strict() },
    async (ctx, { params, body }) => { await notes.canUseNote(ctx, params.id); return notes.saveNote(ctx, params.id, body.body); });
  route('GET', '/api/lie/approvals/feedback', {}, async (ctx) => { await dial(ctx, 'business_intelligence'); return appr.feedback(ctx); });
  route('GET', '/api/lie/approved/folders', {}, async (ctx) => { await dial(ctx, 'log_follow_ups', { scope: 'assigned_leads' as const }); return appr.folders(ctx); });
  route('POST', '/api/lie/approved/queue', { body: z.object({
    groups: z.array(z.object({ county: z.string().max(80).nullable(), industry: z.string().max(40).nullable(), count: z.number().int().min(1).max(30) }).strict()).max(40).optional(),
    opportunityIds: z.array(uuid).max(30).optional(), idempotencyKey: key,
  }).strict() }, async (ctx, { body }) => { await dial(ctx, 'log_follow_ups', { scope: 'assigned_leads' as const }); return appr.buildQueue(ctx, body); });
  // #79: owner numbers (manual lookups and numbers found on the business's pages) and Do Not Call
  const phoneParams = z.object({ id: uuid, phoneId: uuid });
  route('POST', '/api/lie/opportunities/:id/owner-phones', { params: id, body: z.object({ phone: text(40).min(7), note: opt(120) }).strict() },
    async (ctx, { params, body }) => { await dialLead(ctx, 'business_intelligence', params.id, { scope: 'assigned_leads' as const }); return owner.addOwnerCell(ctx, params.id, body); });
  route('POST', '/api/lie/opportunities/:id/owner-phones/:phoneId/status', { params: phoneParams, body: z.object({ result: z.enum(['reached_owner', 'wrong_person', 'disconnected', 'unconfirmed']) }).strict() },
    async (ctx, { params, body }) => { await dialLead(ctx, 'log_follow_ups', params.id, { scope: 'assigned_leads' as const }); return owner.setPhoneStatus(ctx, params.id, params.phoneId, body.result); });
  route('POST', '/api/lie/opportunities/:id/owner-phones/:phoneId/dnc', { params: phoneParams, body: z.object({ on: z.boolean() }).strict() },
    async (ctx, { params, body }) => owner.markDnc(ctx, params.id, params.phoneId, body.on));
  route('POST', '/api/lie/opportunities/:id/owner-phones/:phoneId/dnc-override', { params: phoneParams, body: z.object({ reason: text(500).nullable() }).strict() },
    async (ctx, { params, body }) => owner.overrideDnc(ctx, params.id, params.phoneId, body.reason));
  route('GET', '/api/lie/dnc', {}, async (ctx) => owner.dncStatus(ctx));
  route('POST', '/api/lie/dnc/import', { body: z.object({ fileName: opt(200), csv: z.string().max(7_500_000), importId: uuid.nullish() }).strict() },
    async (ctx, { body }) => owner.importDnc(ctx, body));
  route('GET', '/api/lie/recommend', { query: z.object({ mode: z.enum(disc.MODES), state: z.string().regex(/^[A-Z]{2}$/) }).strict() },
    async (ctx, { query }) => { await dial(ctx, 'create_lead_searches'); return appr.recommend(ctx, { ...query, extractCounts: disc.extractSupply() }); });

  // #75: pull a fresh extract (OpenStreetMap; Google Maps scraper owner-only)
  route('POST', '/api/lie/extracts/pull', { body: z.object({
    source: z.enum(['osm', 'gmaps']), state: z.string().regex(/^[A-Z]{2}$/), city: opt(80),
    radius: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), miles: z.number().min(0.5).max(50) }).strict().nullish(),
    industries: strs(10, 40).min(1),
  }).strict() }, async (ctx, { body }) => { await dial(ctx, 'create_lead_searches'); return pulls.createPull(ctx, body); });
  route('GET', '/api/lie/extracts/pulls', {}, async (ctx) => { await dial(ctx, 'create_lead_searches'); return { pulls: await pulls.listPulls(ctx), available: pulls.pullAvailability(ctx) }; });
  route('GET', '/api/lie/extracts/pulls/:id', { params: id }, async (ctx, { params }) => { await dial(ctx, 'create_lead_searches'); return pulls.getPull(ctx, params.id); });

  // Pitches
  route('GET', '/api/lie/pitches', {}, async (ctx) => { await dial(ctx, 'approved_pitches'); return calls.listPitches(ctx); });
  // MB-4.15: conversion per pitch version (organization aggregates; same capability as the list).
  route('GET', '/api/lie/pitches/stats', {}, async (ctx) => { await dial(ctx, 'approved_pitches'); return out.pitchStats(ctx); });
  route('POST', '/api/lie/pitches/:id/versions', { params: id, body: z.object({ body: pitchBody, expectedVersion: z.number().int().min(1) }) }, (ctx, { params, body }) => calls.savePitchVersion(ctx, params.id, body.body, body.expectedVersion));
  route('POST', '/api/lie/pitches', { body: z.object({ name: text(100).min(1), fromTemplateId: uuid }) }, (ctx, { body }) => calls.createVariant(ctx, body));

  // Call Queue
  route('GET', '/api/lie/queue', { query: z.object({ campaignId: uuid.optional() }) }, async (ctx, { query }) => { await dial(ctx, 'log_follow_ups', { scope: 'assigned_leads' as const, campaignId: query.campaignId }); return calls.eligible(ctx, { campaignId: query.campaignId }); });
  route('POST', '/api/lie/sessions', { body: z.object({ opportunityIds: z.array(uuid).max(30).optional(), size: z.number().int().min(1).max(30).optional(), campaignId: uuid.optional(), idempotencyKey: key }) }, async (ctx, { body }) => { await dial(ctx, 'log_follow_ups', { scope: 'assigned_leads' as const, campaignId: body.campaignId }); return calls.startSession(ctx, body); });
  route('GET', '/api/lie/sessions/:id', { params: id }, (ctx, { params }) => calls.sessionView(ctx, params.id));
  route('POST', '/api/lie/sessions/:id/position', { params: id, body: z.object({ position: z.number().int().min(0) }) }, async (ctx, { params, body }) => { await dial(ctx, 'log_follow_ups', { scope: 'assigned_leads' as const }); return calls.moveSession(ctx, params.id, body.position); });
  route('PUT', '/api/lie/sessions/:id/drafts/:opp', { params: z.object({ id: uuid, opp: uuid }), body: z.object({ notes: opt(8000), pitchVersionId: uuid.nullish(), panel: z.string().max(30).optional(), interest: z.record(z.string(), z.unknown()).optional() }) },
    async (ctx, { params, body }) => { await dialLead(ctx, 'log_follow_ups', params.opp, { scope: 'assigned_leads' as const }); return calls.saveDraft(ctx, params.id, params.opp, { ...body, notes: body.notes ?? undefined }); });
  route('POST', '/api/lie/sessions/:id/close', { params: id, body: z.object({}).optional() }, async (ctx, { params }) => { await dial(ctx, 'log_follow_ups', { scope: 'assigned_leads' as const }); return calls.closeSession(ctx, params.id); });
  route('GET', '/api/lie/opportunities/:id', { params: id }, async (ctx, { params }) => { await dialLead(ctx, 'business_intelligence', params.id, { scope: 'assigned_leads' }); return calls.showcase(ctx, params.id); });
  route('POST', '/api/lie/opportunities/:id/outcomes', { params: id, body: z.object({
    idempotencyKey: key, sessionId: uuid.nullish(), outcome: z.enum(calls.OUTCOMES), reached: z.enum(['nobody', 'gatekeeper', 'owner', 'other']).optional(), interest: z.enum(['none', 'unknown', 'some', 'interested']).optional(),
    notes: opt(8000), exactWords: opt(2000), nextAction: opt(300), declinedStage: opt(30), declinedReason: opt(30),
    callback: z.object({ reason: text(300).min(1), localDateTime: localDT, timezone: z.string().max(64), askFor: opt(120), assignTo: uuid.nullish() }).nullish(),
    pitchVersionId: uuid.nullish(), offerKey: opt(40), priceQuotedUsd: z.number().int().min(0).max(1_000_000).nullish(), dialedPhone: opt(40),
    ownerPhoneId: uuid.nullish(), ownerPhoneResult: z.enum(['reached_owner', 'wrong_person', 'disconnected']).nullish(),
  }).strict() }, async (ctx, { params, body }) => {
    await dialLead(ctx, 'log_follow_ups', params.id, { scope: 'assigned_leads' as const });
    // A price quoted below the offer's opening price is a discount: it needs
    // "Offer authorized discounts" and must be within the person's limit.
    const discount = discountPercent(body.offerKey, body.priceQuotedUsd);
    if (discount > 0) await dialLead(ctx, 'offer_discounts', params.id, { scope: 'assigned_leads' as const, discountPercent: discount });
    return calls.recordOutcome(ctx, params.id, body);
  });
  route('PUT', '/api/lie/opportunities/:id/interest', { params: id, body: z.object({
    contactName: opt(200), contactRole: opt(120), bestPhone: opt(40), email: opt(254), calendarPref: z.enum(['google', 'apple', 'outlook', 'other']).nullish(),
    recap: opt(), problemsFeedback: opt(), servicesPitched: strs(), servicesWanted: strs(), meetingValue: opt(), attendees: opt(500), tags: strs(10, 40),
    visionCustomer: opt(), visionJobs: opt(), privateImpressions: opt(), expectedVersion: z.number().int().nullish(),
  }).strict() }, async (ctx, { params, body }) => { await dialLead(ctx, 'log_follow_ups', params.id, { scope: 'assigned_leads' as const }); return calls.saveInterest(ctx, params.id, body); });

  // Follow-ups
  route('GET', '/api/lie/follow-ups', { query: z.object({ bucket: z.enum(['overdue', 'today', 'upcoming', 'all']).optional(), caller: uuid.optional() }) }, async (ctx, { query }) => { await dial(ctx, 'log_follow_ups', { scope: 'assigned_leads' as const }); return calls.followUps(ctx, query); });
  route('POST', '/api/lie/follow-ups/:id/reschedule', { params: id, body: z.object({ localDateTime: localDT, timezone: z.string().max(64), reason: text(300).min(1) }) }, async (ctx, { params, body }) => { await dialFollowUp(ctx, 'log_follow_ups', params.id, { scope: 'assigned_leads' as const }); return calls.rescheduleFollowUp(ctx, params.id, body); });

  // Booking
  route('POST', '/api/lie/opportunities/:id/save-prospect', { params: id, body: z.object({}).optional() }, async (ctx, { params }) => { await dialLead(ctx, 'book_appointments', params.id); return booking.saveProspect(ctx, params.id); });
  route('GET', '/api/lie/opportunities/:id/slots', { params: id, query: z.object({ minutes: z.coerce.number().int().optional() }) }, async (ctx, { params, query }) => { await dialLead(ctx, 'book_appointments', params.id); return booking.slots(ctx, params.id, query); });
  route('POST', '/api/lie/opportunities/:id/book', { params: id, body: z.object({ startsAt: z.string().max(40), minutes: z.number().int().min(15).max(120), createMeet: z.boolean(), sendInvite: z.boolean(), idempotencyKey: key }).strict() }, async (ctx, { params, body }) => { await dialLead(ctx, 'book_appointments', params.id); return booking.book(ctx, params.id, body); });
  route('GET', '/api/lie/opportunities/:id/booking', { params: id }, async (ctx, { params }) => { await dialLead(ctx, 'book_appointments', params.id); return booking.bookingStatus(ctx, params.id); });
  route('POST', '/api/lie/opportunities/:id/reschedule', { params: id, body: z.object({ startsAt: z.string().max(40), minutes: z.number().int().min(15).max(120), idempotencyKey: key }) }, async (ctx, { params, body }) => { await dialLead(ctx, 'book_appointments', params.id); return booking.reschedule(ctx, params.id, body); });

  // Questionnaire builder and presales
  route('GET', '/api/lie/opportunities/:id/questionnaires', { params: id }, (ctx, { params }) => pre.questionnaires(ctx, params.id));
  route('POST', '/api/lie/opportunities/:id/questionnaires', { params: id, body: z.object({}).optional() }, async (ctx, { params }) => { await dialLead(ctx, 'send_proposals', params.id); return pre.draftQuestionnaire(ctx, params.id); });
  route('PUT', '/api/lie/questionnaires/:id', { params: id, body: z.object({ fields: z.array(z.object({ id: z.string().max(60), prompt: text(500).optional(), required: z.boolean().optional(), removed: z.boolean().optional() })).max(40), intro: z.object({ subject: text(200).min(1), text: text(3000).min(1) }).optional() }) },
    (ctx, { params, body }) => pre.editQuestionnaire(ctx, params.id, body));
  route('POST', '/api/lie/questionnaires/:id/approve', { params: id, body: z.object({}).optional() }, (ctx, { params }) => pre.approveQuestionnaire(ctx, params.id));
  route('POST', '/api/lie/questionnaires/:id/send', { params: id, body: z.object({}).optional() }, async (ctx, { params }) => { await dialQuestionnaire(ctx, 'send_proposals', params.id); return pre.sendQuestionnaire(ctx, params.id); });
  route('GET', '/api/lie/opportunities/:id/profile', { params: id }, async (ctx, { params }) => { await dialLead(ctx, 'client_showcase', params.id); return pre.profile(ctx, params.id); });
  route('POST', '/api/lie/opportunities/:id/profile', { params: id, body: z.object({}).optional() }, async (ctx, { params }) => { await dialLead(ctx, 'client_showcase', params.id); return pre.rebuildProfile(ctx, params.id); });
  route('GET', '/api/lie/opportunities/:id/presales', { params: id }, async (ctx, { params }) => { await dialLead(ctx, 'client_showcase', params.id); return pre.presales(ctx, params.id); });
  route('POST', '/api/lie/opportunities/:id/artifacts', { params: id, body: z.object({ kind: z.enum(['mockup', 'plan']), idempotencyKey: key }) }, async (ctx, { params, body }) => { await dialLead(ctx, 'client_showcase', params.id); return pre.createArtifact(ctx, params.id, body.kind, body.idempotencyKey); });
  route('POST', '/api/lie/opportunities/:id/meeting-outcome', { params: id, body: z.object({ held: z.boolean(), decision: z.enum(['proposal_requested', 'thinking', 'declined', 'no_show']), revisedScope: text(2000).optional(), objections: text(2000).optional(), nextOwner: text(120).optional(), nextDate: z.string().max(20).optional() }) },
    async (ctx, { params, body }) => { await dialLead(ctx, 'book_appointments', params.id); return pre.meetingOutcome(ctx, params.id, body); });
  route('POST', '/api/lie/opportunities/:id/handoff', { params: id, body: z.object({ promises: strs(20, 300).optional(), reportingCadence: opt(60) }) }, async (ctx, { params, body }) => { await dialLead(ctx, 'book_appointments', params.id); return pre.handoff(ctx, params.id, body); });
  route('GET', '/api/lie/presales', {}, async (ctx) => { await dial(ctx, 'client_showcase'); return pre.presalesBoard(ctx); });
  route('GET', '/api/lie/origin', { query: z.object({ clientId: uuid.optional(), engagementId: uuid.optional(), appointmentId: uuid.optional() }) }, (ctx, { query }) => pre.originFor(ctx, query));

  // Scoreboard
  route('GET', '/api/lie/scoreboard', { query: z.object({ from: z.string().max(40), to: z.string().max(40), territory: z.string().max(100).optional(), industry: z.string().max(40).optional(), mode: z.string().max(30).optional(), issue: z.string().max(40).optional(), offer: z.string().max(40).optional(), pitchVersionId: uuid.optional(), caller: uuid.optional() }) },
    async (ctx, { query }) => { await dial(ctx, 'business_intelligence'); return scoreboard(ctx, query); });

  // Outreach workspace (W1, master brief §4–§5)
  const state = z.string().regex(/^[A-Z]{2}$/);
  route('GET', '/api/lie/outreach', {}, (ctx) => out.home(ctx));
  route('GET', '/api/lie/outreach/goal', {}, (ctx) => out.goalProgress(ctx));
  route('GET', '/api/lie/outreach/channels/:key', { params: z.object({ key: z.enum(out.CHANNELS) }), query: z.object({ days: z.enum(['7', '30', '90']).optional() }) },
    (ctx, { params, query }) => out.channel(ctx, params.key, Number(query.days ?? 30) as 7 | 30 | 90));
  route('GET', '/api/lie/coverage', { query: z.object({ state: state.optional(), campaignId: uuid.optional() }) }, (ctx, { query }) => out.coverage(ctx, query));
  route('GET', '/api/lie/pool', { query: z.object({
    state: state.optional(), county: text(80).optional(), city: text(80).optional(), industry: z.string().max(40).optional(), status: z.enum(['callable', 'follow_up', 'closed', 'all']).optional(),
    neighborhoodId: uuid.optional(), campaignId: uuid.optional(), q: text(100).optional(), limit: z.coerce.number().int().min(1).max(200).optional(), offset: z.coerce.number().int().min(0).max(100000).optional(),
  }).strict() }, async (ctx, { query }) => { await dial(ctx, 'business_intelligence', { scope: query.neighborhoodId ? 'neighborhoods' : 'shared_pool' }); return out.pool(ctx, query); });
  route('GET', '/api/lie/neighborhoods', {}, (ctx) => out.listNeighborhoods(ctx));
  route('POST', '/api/lie/neighborhoods', { body: z.object({ name: text(120).min(1), state: state.nullish(), county: opt(80), city: opt(80), industry: z.string().max(40).nullish(), strategy: opt(500) }).strict() },
    async (ctx, { body }) => { await dialNewNeighborhood(ctx, body); return out.createNeighborhood(ctx, body); });
  route('PATCH', '/api/lie/neighborhoods/:id', { params: id, body: z.object({ name: text(120).min(1).optional(), strategy: opt(500), archived: z.boolean().optional() }).strict() },
    (ctx, { params, body }) => out.updateNeighborhood(ctx, params.id, body));
  route('POST', '/api/lie/neighborhoods/:id/members', { params: id, body: z.object({ businessIds: z.array(uuid).min(1).max(500), fromNeighborhoodId: uuid.nullish(), remove: z.boolean().optional() }).strict() },
    async (ctx, { params, body }) => { await dialNeighborhoodMembers(ctx, params.id, body); return out.assignNeighborhood(ctx, params.id, body); });
  route('GET', '/api/lie/neighborhoods/:id/queue', { params: id }, async (ctx, { params }) => { await dial(ctx, 'log_follow_ups', { scope: 'neighborhoods' }); return out.neighborhoodQueue(ctx, params.id); });
  route('POST', '/api/lie/opportunities/:id/meeting-booked', { params: id, body: z.object({
    firstName: text(80).min(1), lastName: text(80).min(1), phone: z.string().max(40), email: z.string().max(254).nullish(), service: z.enum(Object.keys(out.SERVICES) as [keyof typeof out.SERVICES]),
    startsAt: z.string().max(40), minutes: z.number().int().min(15).max(120), sessionId: uuid.nullish(), idempotencyKey: key, notes: opt(2000), pitchVersionId: uuid.nullish(),
  }).strict() }, async (ctx, { params, body }) => { await dialLead(ctx, 'book_appointments', params.id); return out.meetingBooked(ctx, params.id, body); });
  route('GET', '/api/lie/demand', { query: z.object({ state }) }, (ctx, { query }) => dem.demand(ctx, query.state));
  route('POST', '/api/lie/demand/refresh', { body: z.object({ state }).strict() }, (ctx, { body }) => dem.refreshDemand(ctx, body.state));

  // Guest questionnaire (scoped token: one form)
  const tok = z.object({ token: z.string().min(20).max(100) });
  route('GET', '/api/lq/:token', { params: tok }, async (_ctx, { params, req }) => { guestGuard(req); return pre.guestLoad(db, params.token); });
  route('POST', '/api/lq/:token/save', { params: tok, body: z.object({ answers: z.record(z.string(), z.unknown()) }) }, async (_ctx, { params, body, req }) => { guestGuard(req); return pre.guestSave(db, params.token, body.answers); });
  route('POST', '/api/lq/:token/submit', { params: tok, body: z.object({ answers: z.record(z.string(), z.unknown()) }) }, async (ctx, { params, body, req }) => { guestGuard(req); return pre.guestSubmit(ctx, params.token, body.answers); });
  route('POST', '/api/lq/:token/palette', { params: tok, body: z.object({ color: z.string().max(30).optional(), custom: z.object({ background: z.string().max(9), text: z.string().max(9), accent: z.string().max(9), button_text: z.string().max(9) }).optional() }) },
    async (_ctx, { params, body, req }) => { guestGuard(req); return pre.guestPalette(db, params.token, body); });
  route('POST', '/api/lq/:token/domains', { params: tok, body: z.object({ domains: z.array(z.string().max(100)).min(1).max(3) }) }, async (ctx, { params, body, req }) => { guestGuard(req); return pre.guestDomains(ctx, params.token, body.domains); });
}

/** Whole-percent discount of a quoted price against the offer's opening
 *  price (0 when there is no offer, no opening price or no quote). */
export function discountPercent(offerKey: string | null | undefined, priceUsd: number | null | undefined): number {
  if (!offerKey || priceUsd == null) return 0;
  const offer = lie().offers.find((o) => o.key === offerKey);
  if (!offer?.opening_usd || priceUsd >= offer.opening_usd) return 0;
  return Math.ceil(((offer.opening_usd - priceUsd) / offer.opening_usd) * 100);
}
