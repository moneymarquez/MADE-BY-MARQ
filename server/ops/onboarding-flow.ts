import type { Queryable, Tx } from './db';
import { many, one, tx } from './db';
import type { Ctx, MembershipRef } from './context';
import { assertClientAccess, clientScope, internal, member } from './authz';
import { audit, emitEvent } from './audit';
import { conflict, denied, invalid, notFound } from './errors';
import { contentHash } from './crypto';
import { projectReadiness, projectReadinessMany, type Readiness, type WaivableRequirement } from './readiness';
import { waiveProjectRequirement } from './commercial';
import { createProject } from './delivery';
import { advanceIfAt } from './lifecycle';
import * as crm from './crm';
import * as qn from './questionnaires';
import { seedGrowthMemory } from './growth';

// Onboarding lifecycle (master brief §6, W2). One profile per engagement.
// The seven visible stages are DERIVED from authoritative records, never
// stored as a status a person can tick:
//   profile        the engagement exists
//   discovery      the owner recorded at least one discovery note
//   questionnaire  a questionnaire (link or phone/adaptive entry) was submitted
//   plan           the latest business plan version is marked ready
//   proposal       the client accepted an owner-approved proposal (exact hash)
//   contract       agreement countersigned and first installment verified paid
//                  (or each excused by an owner waiver, readiness.ts)
//   activate       an explicit owner activation exists (project_activations)
// Activation is the only way a profile becomes active Studio work, and the
// gate is enforced here on the server (see activate()).

export const STAGES = [
  { key: 'profile', label: 'Client profile created', support: 'Contact information and business intelligence.' },
  { key: 'discovery', label: 'Discovery chat', support: 'Your conversations and client preferences.' },
  { key: 'questionnaire', label: 'Questionnaire completed', support: 'Business goals, design references and requirements.' },
  { key: 'plan', label: 'Business plan & mockups', support: 'A personalized scaling strategy and visual concepts.' },
  { key: 'proposal', label: 'Proposal', support: 'Finalize services, scope and pricing.' },
  { key: 'contract', label: 'Contract & payment', support: 'DocuSeal and Stripe.' },
  { key: 'activate', label: 'Activate project', support: 'Move into Studio for actual execution.' },
] as const;
export type StageKey = (typeof STAGES)[number]['key'];

/** The §6 business plan sections, in presentation order. */
export const PLAN_SECTIONS = [
  { key: 'identity', label: 'Identity and ownership' },
  { key: 'market', label: 'Market, competitors and customers' },
  { key: 'offers', label: 'Offers and economics' },
  { key: 'bottlenecks', label: 'Bottlenecks' },
  { key: 'objectives', label: 'Objectives' },
  { key: 'service_strategy', label: 'Service strategy' },
  { key: 'timeline', label: 'Timeline' },
  { key: 'conversion', label: 'Conversion psychology' },
  { key: 'visual_concepts', label: 'Website, social and marketing visual concepts' },
  { key: 'operations', label: 'Operations and automation' },
  { key: 'evidence', label: 'Evidence (actual baselines, not modeled scenarios)' },
  { key: 'costs', label: 'Costs' },
  { key: 'risks', label: 'Risks' },
  { key: 'success_metrics', label: 'Success metrics' },
] as const;
export const PLAN_KEYS = PLAN_SECTIONS.map((s) => s.key) as unknown as readonly [string, ...string[]];
/** The content hash of a plan version: sections plus the structured
 *  objectives, milestones and departments (0043). Owner approval binds it. */
export const planHash = (p: { sections: Record<string, string>; objectives?: unknown[] | null; milestones?: unknown[] | null; departments?: string[] | null }) =>
  contentHash({ sections: p.sections, objectives: p.objectives ?? [], milestones: p.milestones ?? [], departments: p.departments ?? [] });

interface Facts {
  id: string; client_id: string; title: string; stage: string; status: string; client_name: string; updated_at: Date; created_at: Date;
  discovery: boolean; questionnaire: boolean; plan_status: string | null; proposal: boolean; activated: boolean; project_id: string | null;
  contact_email: string | null; contact_name: string | null; meeting_done: boolean; plan_filled: number;
}

const FACTS_SQL = `
  select e.id, e.client_id, e.title, e.stage, e.status, e.updated_at, e.created_at, c.name as client_name,
    exists (select 1 from ops.onboarding_discovery d where d.organization_id=e.organization_id and d.engagement_id=e.id) as discovery,
    (exists (select 1 from ops.questionnaire_submissions s where s.organization_id=e.organization_id and s.engagement_id=e.id and s.status='submitted')
      or exists (select 1 from ops.adaptive_questionnaires a where a.organization_id=e.organization_id and a.engagement_id=e.id and a.status='submitted')) as questionnaire,
    (select b.status from ops.business_plan_versions b where b.organization_id=e.organization_id and b.engagement_id=e.id order by b.version desc limit 1) as plan_status,
    coalesce((select (select count(*) from jsonb_each_text(b.sections) x where length(btrim(x.value)) > 0)::int
                from ops.business_plan_versions b where b.organization_id=e.organization_id and b.engagement_id=e.id order by b.version desc limit 1), 0) as plan_filled,
    exists (select 1 from ops.proposal_versions pv where pv.organization_id=e.organization_id and pv.engagement_id=e.id
             and pv.status='accepted' and pv.accepted_hash = pv.content_hash and pv.approved_hash = pv.content_hash) as proposal,
    exists (select 1 from ops.project_activations pa where pa.organization_id=e.organization_id and pa.engagement_id=e.id) as activated,
    (select p.id from ops.projects p where p.organization_id=e.organization_id and p.engagement_id=e.id) as project_id,
    k.email as contact_email, k.full_name as contact_name,
    exists (select 1 from ops.appointments ap where ap.organization_id=e.organization_id and ap.engagement_id=e.id and ap.status='completed' and ap.attended and ap.outcome is not null) as meeting_done
  from ops.engagements e join ops.clients c on c.id=e.client_id
  left join ops.contacts k on k.id=e.primary_contact_id`;

function stagesOf(f: Facts, r: Readiness) {
  const ok = (k: 'payment_verified' | 'countersigned') => { const i = r.items.find((x) => x.key === k)!; return i.met || Boolean(i.waiver); };
  const done: Record<StageKey, boolean> = {
    profile: true,
    discovery: f.discovery,
    questionnaire: f.questionnaire,
    plan: f.plan_status === 'ready',
    proposal: f.proposal,
    contract: ok('countersigned') && ok('payment_verified'),
    activate: f.activated,
  };
  const next = STAGES.find((s) => !done[s.key])?.key ?? null;
  return {
    stages: STAGES.map((s) => ({ key: s.key, label: s.label, support: s.support, state: done[s.key] ? 'done' : s.key === next ? 'next' : 'pending' })),
    next,
    doneCount: STAGES.filter((s) => done[s.key]).length,
  };
}

async function loadFacts(q: Queryable, m: MembershipRef, where: string, params: unknown[]) {
  const scope = clientScope(m, 'e.client_id', params.length + 2);
  return many<Facts>(q, `${FACTS_SQL} where e.organization_id=$1 and ${where} and ${scope.sql} order by e.updated_at desc limit 200`, [m.organizationId, ...params, ...scope.params]);
}

/** Every open (or activated) profile the member may see, with its stages. */
export async function listProfiles(ctx: Ctx) {
  const m = internal(ctx);
  const rows = await loadFacts(ctx.db, m, `(e.status in ('open','paused') or exists (select 1 from ops.project_activations pa where pa.engagement_id=e.id))`, []);
  const rd = await projectReadinessMany(ctx.db, m.organizationId, rows.map((r) => r.id));
  return {
    canCreate: m.role === 'owner' || m.role === 'manager',
    profiles: rows.map((f) => ({
      engagementId: f.id, clientId: f.client_id, name: f.client_name, title: f.title, status: f.status, updatedAt: f.updated_at,
      contactName: f.contact_name, projectId: f.project_id, ...stagesOf(f, rd.get(f.id)!),
    })),
  };
}

/** Manual "Create profile" (from a cold call or from scratch). It goes
 *  through the existing lead intake and conversion, so duplicates and
 *  contacts follow the CRM rules. It never creates a project. */
export async function createProfile(ctx: Ctx, i: { businessName: string; contactName?: string | null; contactEmail?: string | null; contactPhone?: string | null; domain?: string | null; origin: 'cold_call' | 'scratch'; note?: string | null }) {
  const m = member(ctx);
  if (m.role !== 'owner' && m.role !== 'manager') throw denied('Only an owner or manager creates a profile.');
  const lead = await crm.createManualLead(ctx, {
    businessName: i.businessName, contactName: i.contactName ?? null, contactEmail: i.contactEmail ?? null, contactPhone: i.contactPhone ?? null, domain: i.domain ?? null,
    attribution: { channel: i.origin === 'cold_call' ? 'cold_call' : 'manual' },
  });
  const conv = await crm.convertLead(ctx, lead.duplicateOf ?? lead.id);
  if (i.note?.trim()) await crm.addNote(ctx, conv.clientId, i.note.trim(), conv.engagementId);
  await audit(ctx.db, ctx, { action: 'onboarding.profile_create', subjectType: 'engagement', subjectId: conv.engagementId, outcome: 'succeeded', metadata: { origin: i.origin } });
  return { engagementId: conv.engagementId, clientId: conv.clientId };
}

async function engagementFor(ctx: Ctx, q: Queryable, engagementId: string) {
  const e = await one<{ id: string; organization_id: string; client_id: string; title: string; stage: string; status: string; primary_contact_id: string | null }>(q,
    `select id, organization_id, client_id, title, stage, status, primary_contact_id from ops.engagements where id=$1`, [engagementId]);
  const m = internal(ctx);
  if (!e || e.organization_id !== m.organizationId) throw notFound('profile');
  await assertClientAccess(ctx, q, e.client_id);
  return { e, m };
}

const CRITERIA = [
  { key: 'contact', label: 'A primary contact with an email address', weight: 10 },
  { key: 'discovery', label: 'Discovery notes recorded', weight: 15 },
  { key: 'questionnaire', label: 'Questionnaire submitted', weight: 20 },
  { key: 'meeting', label: 'Meeting attended with an outcome recorded', weight: 15 },
  { key: 'plan_sections', label: 'Business plan sections written', weight: 25 },
  { key: 'plan_ready', label: 'Business plan marked ready for presentation', weight: 15 },
] as const;

/** Proposal readiness 0-100 from verified criteria. Each criterion reads a
 *  record; the plan sections criterion is proportional to sections written. */
export function proposalReadiness(f: Facts) {
  const fraction: Record<string, number> = {
    contact: f.contact_email ? 1 : 0,
    discovery: f.discovery ? 1 : 0,
    questionnaire: f.questionnaire ? 1 : 0,
    meeting: f.meeting_done ? 1 : 0,
    plan_sections: Math.min(1, f.plan_filled / PLAN_SECTIONS.length),
    plan_ready: f.plan_status === 'ready' ? 1 : 0,
  };
  const criteria = CRITERIA.map((c) => ({ key: c.key, label: c.label, weight: c.weight, met: fraction[c.key] === 1, points: Math.round(c.weight * fraction[c.key]),
    ...(c.key === 'plan_sections' ? { detail: `${f.plan_filled} of ${PLAN_SECTIONS.length} sections` } : {}) }));
  return { score: criteria.reduce((s, c) => s + c.points, 0), criteria };
}

/** The profile page: stages, lead intelligence, meeting, notes, discovery,
 *  questionnaire, business plan, proposal and activation state. */
export async function profile(ctx: Ctx, engagementId: string) {
  const { e, m } = await engagementFor(ctx, ctx.db, engagementId);
  const [f] = await loadFacts(ctx.db, m, 'e.id=$2', [engagementId]);
  if (!f) throw notFound('profile');
  const readiness = await projectReadiness(ctx.db, m.organizationId, engagementId);
  // The system questionnaires (website audit; client onboarding with brand
  // colors and uploads) exist in every organization (G1, MB-6.6/6.7).
  await qn.ensureLegacyTemplate(ctx.db, m.organizationId);
  await qn.ensureOnboardingTemplate(ctx.db, m.organizationId);
  const [contacts, lead, meetings, notes, discovery, plans, questionnaires, reviews, links, submissions, adaptive, proposals, agreements, activation] = await Promise.all([
    many(ctx.db, `select id, full_name, email, phone, is_primary from ops.contacts where organization_id=$1 and client_id=$2 and archived_at is null order by is_primary desc, full_name`, [m.organizationId, e.client_id]),
    one(ctx.db, `select id, source, status, business_name, created_at from ops.leads where organization_id=$1 and engagement_id=$2 order by created_at limit 1`, [m.organizationId, engagementId]),
    many(ctx.db, `select id, status, starts_at, ends_at, timezone, attended, outcome, next_action, conference_url from ops.appointments where organization_id=$1 and engagement_id=$2 order by starts_at desc nulls last limit 10`, [m.organizationId, engagementId]),
    many(ctx.db, `select n.id, n.body, n.created_at, coalesce(mm.display_name, mm.email) as author from ops.notes n left join ops.memberships mm on mm.id=n.author_membership_id
                   where n.organization_id=$1 and n.client_id=$2 and (n.engagement_id=$3 or n.engagement_id is null) order by n.created_at desc limit 20`, [m.organizationId, e.client_id, engagementId]),
    many(ctx.db, `select d.id, d.topic, d.body, d.created_at, coalesce(mm.display_name, mm.email) as author from ops.onboarding_discovery d left join ops.memberships mm on mm.id=d.author_membership_id
                   where d.organization_id=$1 and d.engagement_id=$2 order by d.created_at desc`, [m.organizationId, engagementId]),
    many(ctx.db, `select id, version, status, sections, change_summary, created_at from ops.business_plan_versions where organization_id=$1 and engagement_id=$2 order by version desc limit 10`, [m.organizationId, engagementId]),
    many(ctx.db, `select v.id, v.version, t.name, t.key, jsonb_array_length(v.questions) as questions from ops.questionnaire_versions v join ops.questionnaire_templates t on t.id=v.template_id
                   where v.organization_id=$1 and v.status='published' order by t.name, v.version desc`, [m.organizationId]),
    many(ctx.db, `select questionnaire_version_id, note, reviewed_at, link_id from ops.questionnaire_reviews where organization_id=$1 and engagement_id=$2`, [m.organizationId, engagementId]),
    many(ctx.db, `select id, version_id, expires_at, revoked_at, created_at from ops.questionnaire_links where organization_id=$1 and engagement_id=$2 order by created_at desc`, [m.organizationId, engagementId]),
    many(ctx.db, `select s.id, s.status, s.submitted_at, s.version_id, s.entry_channel, coalesce(mm.display_name, mm.email) as entered_by_name from ops.questionnaire_submissions s left join ops.memberships mm on mm.id=s.entered_by
                   where s.organization_id=$1 and s.engagement_id=$2 order by s.submitted_at desc nulls last`, [m.organizationId, engagementId]),
    many(ctx.db, `select id, status, submitted_at from ops.adaptive_questionnaires where organization_id=$1 and engagement_id=$2 order by created_at desc`, [m.organizationId, engagementId]),
    many(ctx.db, `select id, version, status, total_minor, currency, options is not null as has_options, created_at from ops.proposal_versions where organization_id=$1 and engagement_id=$2 order by version desc`, [m.organizationId, engagementId]).catch(() =>
      many(ctx.db, `select id, version, status, total_minor, currency, false as has_options, created_at from ops.proposal_versions where organization_id=$1 and engagement_id=$2 order by version desc`, [m.organizationId, engagementId])),
    many(ctx.db, `select id, version, status, client_signed_at, countersigned_at from ops.agreement_versions where organization_id=$1 and engagement_id=$2 order by version desc`, [m.organizationId, engagementId]),
    one(ctx.db, `select a.id, a.project_id, a.override, a.override_reason, a.created_at, coalesce(mm.display_name, mm.email) as activated_by
                   from ops.project_activations a left join ops.memberships mm on mm.id=a.activated_by where a.organization_id=$1 and a.engagement_id=$2`, [m.organizationId, engagementId]),
  ]);
  const intelligence = await leadIntelligence(ctx.db, m.organizationId, engagementId);
  const st = stagesOf(f, readiness);
  return {
    engagement: { id: e.id, clientId: e.client_id, title: e.title, stage: e.stage, status: e.status },
    name: f.client_name,
    role: m.role,
    ...st,
    contacts, lead: lead ?? null, intelligence, meetings, notes, discovery,
    plan: { sections: PLAN_SECTIONS, versions: plans, latest: plans[0] ?? null },
    questionnaire: { published: questionnaires, reviews, links, submissions, adaptive },
    proposalReadiness: proposalReadiness(f),
    proposals, agreements,
    readiness,
    activation: activation ?? null,
    projectId: f.project_id,
    canActivate: m.role === 'owner',
  };
}

/** Lead intelligence from the LIE hand-off, when one links this profile.
 *  Only plain values are shown; provenance and internal notes stay out. */
async function leadIntelligence(q: Queryable, orgId: string, engagementId: string) {
  try {
    const row = await one<{ data: Record<string, { value?: unknown }> ; version: number; created_at: Date }>(q,
      `select p.data, p.version, p.created_at from ops.lie_handoffs h join ops.lie_profiles p on p.opportunity_id=h.opportunity_id and p.organization_id=h.organization_id
        where h.organization_id=$1 and h.engagement_id=$2 order by p.version desc limit 1`, [orgId, engagementId]);
    if (!row) return null;
    const fields = Object.entries(row.data ?? {})
      .filter(([k, v]) => !/note|internal|secret|token/i.test(k) && v && (typeof v.value === 'string' || typeof v.value === 'number' || typeof v.value === 'boolean'))
      .slice(0, 40)
      .map(([k, v]) => ({ key: k, value: String(v.value).slice(0, 500) }));
    return { version: row.version, at: row.created_at, fields };
  } catch {
    return null; // the LIE tables are optional for this view
  }
}

export async function addDiscovery(ctx: Ctx, engagementId: string, i: { topic: 'discussed' | 'liked' | 'goal' | 'concern' | 'other'; body: string }) {
  return tx(ctx.db, async (c) => {
    const { e, m } = await engagementFor(ctx, c, engagementId);
    const r = (await one<{ id: string }>(c, `insert into ops.onboarding_discovery (organization_id, client_id, engagement_id, topic, body, author_membership_id) values ($1,$2,$3,$4,$5,$6) returning id`,
      [m.organizationId, e.client_id, engagementId, i.topic, i.body.trim(), m.id]))!;
    await audit(c, ctx, { action: 'onboarding.discovery_add', subjectType: 'engagement', subjectId: engagementId, outcome: 'succeeded', metadata: { topic: i.topic } });
    return r;
  });
}

/** Every save is a new version based on a specific prior version (stale = 409). */
export async function savePlan(ctx: Ctx, engagementId: string, i: { basedOnVersion: number; sections: Record<string, string>; changeSummary: string; markReady?: boolean }) {
  for (const k of Object.keys(i.sections)) if (!(PLAN_KEYS as readonly string[]).includes(k)) throw invalid(`Unknown plan section "${k}".`);
  return tx(ctx.db, async (c) => {
    const { e, m } = await engagementFor(ctx, c, engagementId);
    if (i.markReady && m.role === 'staff') throw denied('Only an owner or manager marks the plan ready.');
    await c.query(`select id from ops.engagements where id=$1 for update`, [engagementId]);
    const latest = await one<{ version: number; sections: Record<string, string>; objectives: unknown[]; milestones: unknown[]; departments: string[]; provenance: Record<string, unknown> }>(c,
      `select version, sections, objectives, milestones, departments, provenance from ops.business_plan_versions where organization_id=$1 and engagement_id=$2 order by version desc limit 1`, [m.organizationId, engagementId]);
    const current = latest?.version ?? 0;
    if (current !== i.basedOnVersion) throw conflict('stale', `The plan is now at version ${current}; reload before editing.`, { current });
    const sections = Object.fromEntries(PLAN_SECTIONS.map((s) => [s.key, (i.sections[s.key] ?? latest?.sections?.[s.key] ?? '').toString().slice(0, 20000)]));
    const status = i.markReady ? 'ready' : 'draft';
    if (status === 'ready' && Object.values(sections).every((v) => !v.trim())) throw conflict('empty_plan', 'Write at least one section before marking the plan ready.');
    // The structured objectives, milestones and departments (0043) carry forward unchanged.
    const carried = { objectives: latest?.objectives ?? [], milestones: latest?.milestones ?? [], departments: latest?.departments ?? [] };
    const v = (await one<{ id: string }>(c, `insert into ops.business_plan_versions (organization_id, client_id, engagement_id, version, based_on_version, sections, status, change_summary, content_hash, created_by, objectives, milestones, departments, provenance)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning id`,
      [m.organizationId, e.client_id, engagementId, current + 1, current || null, JSON.stringify(sections), status, i.changeSummary.trim(), planHash({ sections, ...carried }), m.id,
        JSON.stringify(carried.objectives), JSON.stringify(carried.milestones), carried.departments, JSON.stringify(latest?.provenance ?? {})]))!;
    await audit(c, ctx, { action: 'onboarding.plan_save', subjectType: 'business_plan_version', subjectId: v.id, outcome: 'succeeded', version: current + 1, metadata: { status } });
    return { id: v.id, version: current + 1, status };
  });
}

/** The owner (or manager) records that they reviewed a published
 *  questionnaire version for this profile. Required before a link. */
export async function reviewQuestionnaire(ctx: Ctx, engagementId: string, i: { versionId: string; note?: string | null }) {
  return tx(ctx.db, async (c) => {
    const { e, m } = await engagementFor(ctx, c, engagementId);
    if (m.role === 'staff') throw denied('Only an owner or manager reviews a questionnaire before it goes to a client.');
    const v = await one<{ status: string }>(c, `select status from ops.questionnaire_versions where id=$1 and organization_id=$2`, [i.versionId, m.organizationId]);
    if (!v) throw notFound('questionnaire');
    if (v.status !== 'published') throw conflict('not_published', 'Only a published questionnaire version can be reviewed for a client.');
    await c.query(`insert into ops.questionnaire_reviews (organization_id, client_id, engagement_id, questionnaire_version_id, note, reviewed_by) values ($1,$2,$3,$4,$5,$6)
                   on conflict (organization_id, engagement_id, questionnaire_version_id) do update set note=excluded.note, reviewed_by=excluded.reviewed_by, reviewed_at=now()`,
      [m.organizationId, e.client_id, engagementId, i.versionId, i.note?.trim() || null, m.id]);
    await audit(c, ctx, { action: 'onboarding.questionnaire_review', subjectType: 'questionnaire_version', subjectId: i.versionId, outcome: 'succeeded', scope: { engagement_id: engagementId } });
    return { ok: true };
  });
}

/** Creates the private MBM link only after a review. The message with the
 *  link is a delivery DRAFT (questionnaires.createLink): nothing is sent. */
export async function questionnaireLink(ctx: Ctx, engagementId: string, i: { versionId: string; contactId: string }) {
  const { m } = await engagementFor(ctx, ctx.db, engagementId);
  if (m.role === 'staff') throw denied('Only an owner or manager creates a client questionnaire link.');
  const reviewed = await one<{ id: string }>(ctx.db, `select id from ops.questionnaire_reviews where organization_id=$1 and engagement_id=$2 and questionnaire_version_id=$3`, [m.organizationId, engagementId, i.versionId]);
  if (!reviewed) {
    await audit(ctx.db, ctx, { action: 'onboarding.questionnaire_link', subjectType: 'engagement', subjectId: engagementId, outcome: 'denied', metadata: { reason: 'not_reviewed' } });
    throw conflict('not_reviewed', 'Review this questionnaire for the client before creating their private link.');
  }
  const link = await qn.createLink(ctx, engagementId, i.contactId, i.versionId);
  await ctx.db.query(`update ops.questionnaire_reviews set link_id=$2 where id=$1`, [reviewed.id, link.linkId]);
  // The URL carries the guest token; the owner copies it from the delivery draft review, never from here.
  return { linkId: link.linkId, deliveryId: link.deliveryId, expiresAt: link.expiresAt, sent: false };
}

// ── Activation ──────────────────────────────────────────────────────────
const WAIVABLE: WaivableRequirement[] = ['payment_verified', 'countersigned'];

/** Activate project: the explicit owner start. Server-enforced gate:
 *  approved + accepted proposal, completed onboarding, signed (countersigned)
 *  agreement and verified first payment. The only exception is the existing
 *  audited owner waiver (owner + fresh step-up + reason) for payment and
 *  countersign; proposal and onboarding can never be overridden. Lead
 *  conversion never calls this. */
export async function activate(ctx: Ctx, engagementId: string, i: { confirm: true; override?: { reason: string; waive: WaivableRequirement[] } | null }) {
  const { e, m } = await engagementFor(ctx, ctx.db, engagementId);
  if (m.role !== 'owner') {
    await audit(ctx.db, ctx, { action: 'project.activate', subjectType: 'engagement', subjectId: engagementId, outcome: 'denied', metadata: { reason: 'not_owner', role: m.role } });
    throw denied('Only the owner activates a project.', 'owner_only');
  }
  if (i.confirm !== true) throw invalid('Confirm the activation.');
  const prior = await one<{ id: string; project_id: string }>(ctx.db, `select id, project_id from ops.project_activations where organization_id=$1 and engagement_id=$2`, [m.organizationId, engagementId]);
  if (prior) return { activationId: prior.id, projectId: prior.project_id, replayed: true };

  let override = false;
  if (i.override) {
    const reason = i.override.reason.trim();
    if (reason.length < 10) throw invalid('Give the reason for this exceptional activation (at least 10 characters).');
    const before = await projectReadiness(ctx.db, m.organizationId, engagementId);
    const hard = before.missing.filter((k) => !(WAIVABLE as string[]).includes(k));
    if (hard.length) {
      await audit(ctx.db, ctx, { action: 'project.activate', subjectType: 'engagement', subjectId: engagementId, outcome: 'denied', metadata: { reason: 'not_overridable', missing: hard } });
      throw conflict('not_overridable', 'An accepted proposal and completed onboarding can never be overridden.', { missing: hard });
    }
    for (const r of i.override.waive) {
      if (!before.missing.includes(r)) continue;
      await waiveProjectRequirement(ctx, engagementId, r, reason); // owner + fresh step-up, audited
      override = true;
    }
  }
  const r = await projectReadiness(ctx.db, m.organizationId, engagementId);
  if (!r.ready) {
    await audit(ctx.db, ctx, { action: 'project.activate', subjectType: 'engagement', subjectId: engagementId, outcome: 'denied', metadata: { reason: 'not_ready', missing: r.missing } });
    throw conflict('not_ready', 'A project activates after an owner-approved proposal is accepted, the agreement is signed and countersigned, the first payment is verified and onboarding is complete.', { missing: r.missing });
  }
  const project = await createProject(ctx, engagementId);
  return tx(ctx.db, async (c) => {
    await c.query(`select id from ops.engagements where id=$1 for update`, [engagementId]);
    const again = await one<{ id: string; project_id: string }>(c, `select id, project_id from ops.project_activations where organization_id=$1 and engagement_id=$2`, [m.organizationId, engagementId]);
    if (again) return { activationId: again.id, projectId: again.project_id, replayed: true };
    const rr = await projectReadiness(c, m.organizationId, engagementId);
    if (!rr.ready) throw conflict('not_ready', 'Readiness changed; reload and try again.', { missing: rr.missing });
    const waived = rr.items.some((x) => !x.met && x.waiver);
    const isOverride = override || waived;
    // A waiver given earlier (Commercial panel) counts as an override too; its reason is carried.
    const reason = !isOverride ? null : i.override?.reason.trim() || `Owner waiver: ${rr.items.find((x) => !x.met && x.waiver)?.waiver?.reason ?? ''}`;
    const a = (await one<{ id: string }>(c, `insert into ops.project_activations (organization_id, client_id, engagement_id, project_id, activated_by, readiness, override, override_reason)
        values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [m.organizationId, e.client_id, engagementId, project.id, m.id, JSON.stringify(rr.items), isOverride, reason]))!;
    const gm = await createGrowthManager(c, ctx, m, { clientId: e.client_id, projectId: project.id, engagementId });
    await advanceIfAt(c, ctx, engagementId, 'onboarding', 'scaling_project', `activation:${engagementId}`);
    await audit(c, ctx, { action: 'project.activate', subjectType: 'project', subjectId: project.id, outcome: 'succeeded', scope: { engagement_id: engagementId, client_id: e.client_id }, metadata: { override: isOverride, waived: rr.items.filter((x) => x.waiver).map((x) => x.key) } });
    await emitEvent(c, { organizationId: m.organizationId, name: 'project.activated', dedupeKey: `project.activated:${engagementId}`, engagementId, clientId: e.client_id, props: { override: isOverride } });
    return { activationId: a.id, projectId: project.id, growthManagerId: gm.agentId, warRoomThreadId: gm.threadId, replayed: false };
  });
}

/** The persistent Client Growth Manager: an agent identity scoped to this
 *  one project (assignment), status 'pending' (no running model), with
 *  references (not copies) to the records it may read, and the project's
 *  War Room thread. */
async function createGrowthManager(c: Tx, ctx: Ctx, m: MembershipRef, i: { clientId: string; projectId: string; engagementId: string }) {
  await c.query(`insert into ops.role_folders (organization_id, role_key, title, disposition, notes) values ($1,'growth-manager','Client Growth Manager','adapt',
                 'Persistent per-client identity created at activation. No model runs until certified capabilities, a budget and OPS_FLAG_AGENT_ACTIONS allow it.')
                 on conflict (organization_id, role_key) do nothing`, [m.organizationId]);
  const folder = (await one<{ id: string }>(c, `select id from ops.role_folders where organization_id=$1 and role_key='growth-manager'`, [m.organizationId]))!;
  const client = (await one<{ name: string }>(c, `select name from ops.clients where id=$1`, [i.clientId]))!;
  const agent = (await one<{ id: string }>(c, `insert into ops.agent_identities (organization_id, role_folder_id, name, status, model_policy, budget_minor, created_by)
      values ($1,$2,$3,'pending','fixture',0,$4) returning id`, [m.organizationId, folder.id, `Growth Manager · ${client.name}`.slice(0, 200), m.id]))!;
  await c.query(`insert into ops.agent_assignments (organization_id, agent_id, project_id, granted_by) values ($1,$2,$3,$4)`, [m.organizationId, agent.id, i.projectId, m.id]);
  const thread = await ensureWarRoom(c, m, i.projectId, client.name);
  const refs = await one<Record<string, string | null>>(c, `select
      (select id::text from ops.proposal_versions where engagement_id=$1 and status='accepted' order by version desc limit 1) as proposal,
      (select id::text from ops.agreement_versions where engagement_id=$1 and status in ('client_signed','countersigned') order by version desc limit 1) as agreement,
      (select id::text from ops.business_plan_versions where engagement_id=$1 order by version desc limit 1) as business_plan,
      (select id::text from ops.plan_versions where project_id=$2 order by version desc limit 1) as scaling_plan,
      (select id::text from ops.questionnaire_submissions where engagement_id=$1 and status='submitted' order by submitted_at desc limit 1) as questionnaire`, [i.engagementId, i.projectId]);
  await c.query(`insert into ops.growth_managers (organization_id, client_id, project_id, agent_id, war_room_thread_id, memory_refs) values ($1,$2,$3,$4,$5,$6)`,
    [m.organizationId, i.clientId, i.projectId, agent.id, thread, JSON.stringify(refs ?? {})]);
  await seedGrowthMemory(c, m.organizationId, i.projectId); // references become memory records with provenance
  await c.query(`insert into ops.ai_thread_participants (organization_id, thread_id, participant_kind, participant_id) values ($1,$2,'agent',$3) on conflict do nothing`, [m.organizationId, thread, agent.id]);
  await warRoomNote(c, m.organizationId, i.projectId, `Project activated by the owner. ${client.name}'s Growth Manager was created (no model runs until it is certified and agent actions are allowed).`, `activate:${i.projectId}`);
  await audit(c, ctx, { action: 'growth_manager.create', subjectType: 'agent_identity', subjectId: agent.id, outcome: 'succeeded', scope: { project_id: i.projectId } });
  return { agentId: agent.id, threadId: thread };
}

/** The per-project War Room: an AI workspace 'project' thread, one per project. */
export async function ensureWarRoom(c: Queryable, m: MembershipRef, projectId: string, clientName: string): Promise<string> {
  const key = `warroom:${projectId}`;
  const existing = await one<{ id: string }>(c, `select id from ops.ai_threads where organization_id=$1 and idempotency_key=$2`, [m.organizationId, key]);
  if (existing) return existing.id;
  const t = (await one<{ id: string }>(c, `insert into ops.ai_threads (organization_id, kind, title, project_id, idempotency_key, created_by) values ($1,'project',$2,$3,$4,$5) returning id`,
    [m.organizationId, `War Room · ${clientName}`.slice(0, 200), projectId, key, m.id]))!;
  await c.query(`insert into ops.ai_thread_participants (organization_id, thread_id, participant_kind, participant_id) values ($1,$2,'membership',$3) on conflict do nothing`, [m.organizationId, t.id, m.id]);
  await c.query(`insert into ops.ai_thread_participants (organization_id, thread_id, participant_kind, participant_id) values ($1,$2,'orchestrator',null) on conflict do nothing`, [m.organizationId, t.id]);
  await c.query(`insert into ops.ai_thread_participants (organization_id, thread_id, participant_kind, participant_id)
      select $1,$2,'agent',aa.agent_id from ops.agent_assignments aa join ops.agent_identities ai on ai.id=aa.agent_id
       where aa.project_id=$3 and aa.revoked_at is null and ai.status <> 'revoked' on conflict do nothing`, [m.organizationId, t.id, projectId]);
  return t.id;
}

/** An event-driven status note (system message, no model call). */
export async function warRoomNote(c: Queryable, orgId: string, projectId: string, body: string, key: string) {
  const t = await one<{ id: string }>(c, `select id from ops.ai_threads where organization_id=$1 and idempotency_key=$2`, [orgId, `warroom:${projectId}`]);
  if (!t) return false;
  await c.query(`insert into ops.ai_messages (organization_id, thread_id, author_kind, kind, body, idempotency_key) values ($1,$2,'system','system',$3,$4)
                 on conflict (organization_id, idempotency_key) do nothing`, [orgId, t.id, body.slice(0, 8000), `warroom:${projectId}:${key}`]);
  await c.query(`update ops.ai_threads set updated_at=now() where id=$1`, [t.id]);
  return true;
}
