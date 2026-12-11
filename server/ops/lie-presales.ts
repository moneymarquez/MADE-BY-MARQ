import { randomBytes } from 'node:crypto';
import type { Queryable, Tx } from './db';
import { many, one, tx } from './db';
import type { Ctx, MembershipRef } from './context';
import { internal } from './authz';
import { audit, emitEvent } from './audit';
import { ApiError, conflict, invalid, notFound } from './errors';
import { contentHash, sha256hex } from './crypto';
import { createDeliveryDraft } from './deliveries';
import { recordOutcome as recordAppointmentOutcome } from './appointments';
import { composeQuestionnaire, lie, ownDomain, paletteChecks, suggestPalettes, visibleFields, type DraftField, type Provenance } from './lie-model';

// LIE presales: questionnaire builder (research → draft with provenance →
// caller edits → approve this version → scoped expiring link), the
// versioned client profile, private mock-up and plan artifacts with
// lineage, the meeting outcome, and the handoff to an engagement/project
// under the existing proposal, signature and payment gates.

interface OppRow { id: string; organization_id: string; business_id: string; caller_membership_id: string | null; client_id: string | null; contact_id: string | null; engagement_id: string | null; appointment_id: string | null; status: string; recommended_offer: string | null }
async function oppFor(q: Queryable, m: MembershipRef, id: string, lock = false) {
  const o = await one<OppRow>(q, `select * from ops.lie_opportunities where id=$1 and organization_id=$2 ${lock ? 'for update' : ''}`, [id, m.organizationId]);
  if (!o || (m.role === 'staff' && o.caller_membership_id && o.caller_membership_id !== m.id)) throw notFound('opportunity');
  return o;
}
const SERVICES = ['website', 'booking', 'social', 'local_seo', 'advanced_seo', 'campaign', 'ecommerce', 'expansion', 'b2b'] as const;

// ── Questionnaire builder ───────────────────────────────────────────────
async function knownFacts(q: Queryable, o: OppRow): Promise<Record<string, { value: unknown; provenance: Provenance; source?: string | null }>> {
  const b = (await one<{ name: string; website_domain: string | null; website: string | null }>(q, `select name, website_domain, website from ops.lie_businesses where id=$1`, [o.business_id]))!;
  const k = await one<{ services_wanted: string[] }>(q, `select services_wanted from ops.lie_interest where opportunity_id=$1`, [o.id]);
  const out: Record<string, { value: unknown; provenance: Provenance; source?: string | null }> = {
    'business.name': { value: b.name, provenance: 'public_research', source: 'discovery record' },
  };
  if (b.website_domain) out['business.website_domain'] = { value: b.website_domain, provenance: 'public_research', source: b.website };
  if (k?.services_wanted?.length) out['interest.services_wanted'] = { value: k.services_wanted, provenance: 'caller_note' };
  return out;
}
export async function draftQuestionnaire(ctx: Ctx, opportunityId: string) {
  const m = internal(ctx);
  return tx(ctx.db, async (c) => {
    const o = await oppFor(c, m, opportunityId, true);
    const k = await one<{ services_wanted: string[]; contact_name: string | null }>(c, `select services_wanted, contact_name from ops.lie_interest where opportunity_id=$1`, [opportunityId]);
    const services = (k?.services_wanted ?? []).filter((s) => (SERVICES as readonly string[]).includes(s));
    const fields = composeQuestionnaire(services.length ? services : ['website'], await knownFacts(c, o));
    const v = (await one<{ v: number }>(c, `select coalesce(max(version),0)+1 as v from ops.lie_questionnaires where opportunity_id=$1`, [opportunityId]))!.v;
    await c.query(`update ops.lie_questionnaires set status='superseded', updated_at=now() where opportunity_id=$1 and status in ('draft','approved')`, [opportunityId]);
    const b = (await one<{ name: string }>(c, `select name from ops.lie_businesses where id=$1`, [o.business_id]))!;
    const intro = { subject: `A few questions before we meet — ${b.name}`, text: `Hi${k?.contact_name ? ` ${k.contact_name.split(' ')[0]}` : ''}, thanks for the call. These questions take about five minutes and shape what we bring to the meeting. Answer what you can; "not sure" is fine, and it saves as you go.` };
    const row = (await one<{ id: string }>(c, `insert into ops.lie_questionnaires (organization_id, opportunity_id, version, fields, intro, created_by) values ($1,$2,$3,$4,$5,$6) returning id`,
      [m.organizationId, opportunityId, v, JSON.stringify(fields), JSON.stringify(intro), m.id]))!;
    await audit(c, ctx, { action: 'lie.questionnaire_draft', subjectType: 'lie_questionnaire', subjectId: row.id, outcome: 'succeeded', version: v });
    return { id: row.id, version: v, fields, intro };
  });
}
export async function questionnaires(ctx: Ctx, opportunityId: string) {
  const m = internal(ctx);
  await oppFor(ctx.db, m, opportunityId);
  return many(ctx.db, `select id, version, status, fields, intro, snapshot_hash, approved_at, expires_at, delivery_id, answers, opened_at, started_at, submitted_at, created_at from ops.lie_questionnaires where opportunity_id=$1 order by version desc`, [opportunityId]);
}
export async function editQuestionnaire(ctx: Ctx, id: string, i: { fields: Array<{ id: string; prompt?: string; required?: boolean; removed?: boolean }>; intro?: { subject: string; text: string } }) {
  const m = internal(ctx);
  return tx(ctx.db, async (c) => {
    const qn = await one<{ opportunity_id: string; status: string; fields: DraftField[]; intro: unknown }>(c, `select * from ops.lie_questionnaires where id=$1 and organization_id=$2 for update`, [id, m.organizationId]);
    if (!qn) throw notFound('questionnaire');
    await oppFor(c, m, qn.opportunity_id);
    if (qn.status !== 'draft') throw conflict('not_draft', 'Only a draft can be edited. Start a new version to change an approved one.');
    const byId = new Map(qn.fields.map((f) => [f.id, f]));
    if (new Set(i.fields.map((f) => f.id)).size !== i.fields.length || i.fields.length !== qn.fields.length || i.fields.some((f) => !byId.has(f.id))) throw invalid('Reorder, edit or remove the existing questions; every question must appear once.');
    const fields = i.fields.map((f, n) => {
      const cur = byId.get(f.id)!;
      if (f.prompt !== undefined && !f.prompt.trim()) throw invalid('A question cannot be empty.');
      if (/password|passcode|pin\b/i.test(f.prompt ?? '')) throw invalid('Never ask for passwords. Record access needs as a task instead.');
      return { ...cur, prompt: f.prompt?.trim() ?? cur.prompt, required: f.required ?? cur.required, removed: f.removed ?? false, order: n };
    });
    const visible = fields.filter((f) => !f.removed).length;
    if (visible < 1) throw invalid('Keep at least one question.');
    await c.query(`update ops.lie_questionnaires set fields=$2, intro=coalesce($3, intro), updated_at=now() where id=$1`, [id, JSON.stringify(fields), i.intro ? JSON.stringify(i.intro) : null]);
    return { ok: true, visible };
  });
}
export async function approveQuestionnaire(ctx: Ctx, id: string) {
  const m = internal(ctx);
  return tx(ctx.db, async (c) => {
    const qn = await one<{ opportunity_id: string; status: string; fields: unknown; intro: unknown }>(c, `select * from ops.lie_questionnaires where id=$1 and organization_id=$2 for update`, [id, m.organizationId]);
    if (!qn) throw notFound('questionnaire');
    await oppFor(c, m, qn.opportunity_id);
    if (qn.status === 'approved') return { ok: true, replayed: true };
    if (qn.status !== 'draft') throw conflict('not_draft', `This version is ${qn.status}.`);
    const hash = contentHash({ fields: qn.fields, intro: qn.intro });
    await c.query(`update ops.lie_questionnaires set status='approved', snapshot_hash=$2, approved_by=$3, approved_at=now(), updated_at=now() where id=$1`, [id, hash, m.id]);
    await audit(c, ctx, { action: 'lie.questionnaire_approve', subjectType: 'lie_questionnaire', subjectId: id, outcome: 'succeeded', metadata: { hash } });
    return { ok: true, hash, replayed: false };
  });
}
/** Creates the scoped, expiring link and an email draft. The email itself
 *  goes through Deliveries (owner approval, OPS_FLAG_EMAIL). */
export async function sendQuestionnaire(ctx: Ctx, id: string) {
  const m = internal(ctx);
  return tx(ctx.db, async (c) => {
    const qn = await one<{ opportunity_id: string; status: string; delivery_id: string | null; intro: { subject: string; text: string }; fields: unknown; snapshot_hash: string }>(c, `select * from ops.lie_questionnaires where id=$1 and organization_id=$2 for update`, [id, m.organizationId]);
    if (!qn) throw notFound('questionnaire');
    const o = await oppFor(c, m, qn.opportunity_id);
    if (qn.status === 'sent' || qn.status === 'submitted') return { deliveryId: qn.delivery_id, replayed: true, url: null };
    if (qn.status !== 'approved') throw conflict('not_approved', 'Approve this version first.');
    if (contentHash({ fields: qn.fields, intro: qn.intro }) !== qn.snapshot_hash) throw conflict('changed', 'The questionnaire changed after approval. Approve it again.');
    if (!o.engagement_id || !o.contact_id) throw conflict('save_first', 'Save the prospect with a contact email first.');
    const token = randomBytes(24).toString('base64url');
    const expires = new Date(ctx.now().getTime() + ctx.cfg.questionnaireLinkTtlHours * 3_600_000);
    const url = `${ctx.cfg.publicOrigin}/portal.html#/lq/${token}`;
    const d = await createDeliveryDraft(c, ctx, { organizationId: m.organizationId, clientId: o.client_id!, engagementId: o.engagement_id, contactId: o.contact_id, kind: 'questionnaire_link',
      subjectType: 'lie_questionnaire', subjectId: id, idempotencyKey: `lie.qn:${id}`, payload: { subject: qn.intro.subject, text: `${qn.intro.text}\n\n${url}\n\nThis private link works until ${expires.toISOString().slice(0, 10)}.` } });
    await c.query(`update ops.lie_questionnaires set status='sent', token_hash=$2, expires_at=$3, delivery_id=$4, updated_at=now() where id=$1`, [id, sha256hex(token), expires, d.id]);
    await audit(c, ctx, { action: 'lie.questionnaire_send', subjectType: 'lie_questionnaire', subjectId: id, outcome: 'succeeded', metadata: { delivery_id: d.id } });
    return { deliveryId: d.id, url, expiresAt: expires, replayed: false };
  });
}

// ── Guest side (scoped link: one form only) ─────────────────────────────
interface QnRow { id: string; organization_id: string; opportunity_id: string; status: string; fields: DraftField[]; intro: unknown; answers: Record<string, unknown>; expires_at: Date; opened_at: Date | null; started_at: Date | null; submitted_at: Date | null }
async function byToken(q: Queryable, token: string, lock = false): Promise<QnRow> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw new ApiError(404, 'link_invalid', 'This link is not valid.');
  const r = await one<QnRow>(q, `select * from ops.lie_questionnaires where token_hash=$1 ${lock ? 'for update' : ''}`, [sha256hex(token)]);
  if (!r) throw new ApiError(404, 'link_invalid', 'This link is not valid.');
  if (r.status === 'superseded') throw new ApiError(410, 'link_replaced', 'This link was replaced. Use the newest link we sent you.');
  if (r.expires_at <= new Date()) throw new ApiError(410, 'link_expired', 'This link has expired. Reply to our email and we will send a fresh one.');
  return r;
}
const publicField = (f: DraftField) => ({ id: f.id, prompt: f.prompt, type: f.type, options: f.options, required: f.required, show_if: f.show_if, prefill: f.prefill ? { value: f.prefill.value } : null });
export async function guestLoad(db: Queryable, token: string) {
  const r = await byToken(db, token);
  if (!r.opened_at) await db.query(`update ops.lie_questionnaires set opened_at=now() where id=$1 and opened_at is null`, [r.id]);
  const b = await one<{ name: string }>(db, `select b.name from ops.lie_opportunities o join ops.lie_businesses b on b.id=o.business_id where o.id=$1`, [r.opportunity_id]);
  return { business: b?.name ?? '', status: r.status, fields: visibleFields(r.fields, r.answers).map(publicField), all_fields: r.fields.filter((f) => !f.removed).map(publicField), answers: r.answers, expires_at: r.expires_at, submitted_at: r.submitted_at };
}
function cleanAnswers(fields: DraftField[], answers: Record<string, unknown>) {
  const allowed = new Map(fields.filter((f) => !f.removed).map((f) => [f.id, f]));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(answers ?? {})) {
    if (!allowed.has(k)) continue; // unknown keys are dropped
    if (typeof v === 'string') out[k] = v.slice(0, 4000);
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'boolean') out[k] = v;
    else if (Array.isArray(v)) out[k] = v.filter((x) => typeof x === 'string').slice(0, 20).map((x) => (x as string).slice(0, 300));
    else if (v && typeof v === 'object' && JSON.stringify(v).length <= 4000) out[k] = v;
  }
  return out;
}
export async function guestSave(db: Queryable, token: string, answers: Record<string, unknown>) {
  return tx(db as Parameters<typeof tx>[0], async (c) => {
    const r = await byToken(c, token, true);
    if (r.status === 'submitted') throw conflict('submitted', 'These answers were already sent. Thank you!');
    // Earlier answers are never dropped silently: hidden branches keep their values.
    const merged = { ...r.answers, ...cleanAnswers(r.fields, answers) };
    await c.query(`update ops.lie_questionnaires set answers=$2, started_at=coalesce(started_at, now()), updated_at=now() where id=$1`, [r.id, JSON.stringify(merged)]);
    return { saved: true, fields: visibleFields(r.fields, merged).map((f) => f.id) };
  });
}
export async function guestSubmit(ctx: Ctx, token: string, answers: Record<string, unknown>) {
  return tx(ctx.db, async (c) => {
    const r = await byToken(c, token, true);
    if (r.status === 'submitted') return { ok: true, replayed: true };
    const merged = { ...r.answers, ...cleanAnswers(r.fields, answers) };
    const missing = visibleFields(r.fields, merged).filter((f) => f.required && (merged[f.id] === undefined || merged[f.id] === ''));
    if (missing.length) throw invalid(`Please answer: ${missing.map((f) => f.prompt).join(' · ')}`);
    await c.query(`update ops.lie_questionnaires set answers=$2, status='submitted', submitted_at=now(), started_at=coalesce(started_at, now()), updated_at=now() where id=$1`, [r.id, JSON.stringify(merged)]);
    const sys: Ctx = { ...ctx, principal: { kind: 'system', organizationId: r.organization_id, reason: 'lie.questionnaire_submit' } };
    await buildProfile(c, sys, r.organization_id, r.opportunity_id, 'questionnaire submitted');
    await audit(c, sys, { action: 'lie.questionnaire_submit', subjectType: 'lie_questionnaire', subjectId: r.id, outcome: 'succeeded', organizationId: r.organization_id });
    await emitEvent(c, { organizationId: r.organization_id, name: 'lie.questionnaire_submitted', dedupeKey: `lie.qn.submitted:${r.id}` });
    return { ok: true, replayed: false };
  });
}
export async function guestPalette(db: Queryable, token: string, input: { color?: string; custom?: { background: string; text: string; accent: string; button_text: string } }) {
  await byToken(db, token);
  if (input.custom) return { palettes: [paletteChecks({ name: 'Your colors', ...input.custom })] };
  return { palettes: suggestPalettes(String(input.color ?? '').slice(0, 30)) };
}
export async function guestDomains(ctx: Ctx, token: string, domains: string[]) {
  const r = await byToken(ctx.db, token);
  const list = domains.map((d) => ownDomain(d)).filter((d): d is string => Boolean(d)).slice(0, 3);
  if (!list.length) throw invalid('Enter up to three domains like example.com.');
  const out = [];
  for (const [n, d] of list.entries()) {
    // A lookup outage leaves the questionnaire usable: the result is unknown.
    const res = await ctx.providers.lie.checkDomain(d).catch(() => 'unknown' as const);
    await ctx.db.query(`insert into ops.lie_domain_checks (organization_id, questionnaire_id, domain, preference, result, provider) values ($1,$2,$3,$4,$5,$6)`, [r.organization_id, r.id, d, n + 1, res, ctx.providers.lie.domainProvider]);
    out.push({ domain: d, preference: n + 1, result: res, checked_at: ctx.now().toISOString(), provider: ctx.providers.lie.domainProvider });
  }
  return { results: out, note: 'Availability can change before purchase. Buying or transferring a domain is a separate step the owner authorizes.' };
}

// ── Client profile (versioned) ──────────────────────────────────────────
type Entry = { value: unknown; provenance: Provenance | 'assumption'; source?: string | null; superseded?: Array<{ value: unknown; provenance: string }> };
export async function buildProfile(c: Tx, _ctx: Ctx, orgId: string, opportunityId: string, reason: string) {
  const o = (await one<OppRow>(c, `select * from ops.lie_opportunities where id=$1`, [opportunityId]))!;
  const data: Record<string, Entry> = {};
  const set = (k: string, e: Entry) => {
    const prev = data[k];
    if (prev && JSON.stringify(prev.value) !== JSON.stringify(e.value)) e.superseded = [...(prev.superseded ?? []), { value: prev.value, provenance: prev.provenance }];
    data[k] = e;
  };
  const b = (await one<{ name: string; website: string | null; hq_city: string | null; state: string | null; industry: string | null; phone_e164: string | null }>(c, `select * from ops.lie_businesses where id=$1`, [o.business_id]))!;
  set('business.name', { value: b.name, provenance: 'public_research', source: 'discovery record' });
  if (b.website) set('business.website', { value: b.website, provenance: 'public_research' });
  set('business.territory', { value: [b.hq_city, b.state].filter(Boolean).join(', '), provenance: 'public_research' });
  if (b.industry) set('business.industry', { value: b.industry, provenance: 'public_research' });
  const fs = await many<{ id: string; recipe: string; observed: string; owner_correction: string | null; status: string; basis: string; source_url: string | null; checked_at: Date }>(c,
    `select id, recipe, observed, owner_correction, status, basis, source_url, checked_at from ops.lie_findings where business_id=$1 and status <> 'dismissed' order by strength desc`, [o.business_id]);
  set('evidence.findings', { value: fs.map((f) => ({ id: f.id, recipe: f.recipe, observed: f.owner_correction ?? f.observed, status: f.status, source_url: f.source_url, checked_at: f.checked_at })), provenance: 'public_research' });
  const k = await one<Record<string, unknown>>(c, `select contact_name, contact_role, email, best_phone, recap, problems_feedback, services_pitched, services_wanted, meeting_value, attendees, vision_customer, vision_jobs from ops.lie_interest where opportunity_id=$1`, [opportunityId]);
  if (k) for (const [kk, v] of Object.entries(k)) if (v !== null && !(Array.isArray(v) && !v.length)) set(`call.${kk}`, { value: v, provenance: 'caller_note' });
  const qn = await one<{ id: string; fields: DraftField[]; answers: Record<string, unknown> }>(c, `select id, fields, answers from ops.lie_questionnaires where opportunity_id=$1 and status='submitted' order by version desc limit 1`, [opportunityId]);
  if (qn) for (const f of qn.fields) {
    if (!(f.id in qn.answers)) continue;
    const ans = qn.answers[f.id];
    // A respondent's explicit change to a prefilled value is a correction and wins.
    const corrected = f.prefill && JSON.stringify(f.prefill.value) !== JSON.stringify(ans);
    if (f.prefill) set(`q.${f.id}`, { value: f.prefill.value, provenance: f.prefill.provenance, source: f.prefill.source ?? null });
    set(`q.${f.id}`, { value: ans, provenance: corrected ? 'owner_correction' : 'owner_answer', source: `questionnaire ${qn.id}` });
    if (corrected && f.id === 'brand.name') set('business.name', { value: (ans as { trade?: string })?.trade ?? ans, provenance: 'owner_correction', source: `questionnaire ${qn.id}` });
  }
  const v = (await one<{ v: number }>(c, `select coalesce(max(version),0)+1 as v from ops.lie_profiles where opportunity_id=$1`, [opportunityId]))!.v;
  await c.query(`insert into ops.lie_profiles (organization_id, opportunity_id, version, data, reason) values ($1,$2,$3,$4,$5)`, [orgId, opportunityId, v, JSON.stringify(data), reason]);
  // Notify when an answer changes something a draft relied on.
  const stale = await one<{ n: number }>(c, `select count(*)::int as n from ops.lie_artifacts where opportunity_id=$1 and profile_version < $2`, [opportunityId, v]);
  if (stale && stale.n > 0) {
    await c.query(`update ops.lie_presales set stale_reason=$2, updated_at=now() where opportunity_id=$1`, [opportunityId, `Profile v${v} (${reason}) is newer than ${stale.n} draft artifact(s). Regenerate before the meeting.`]);
    await emitEvent(c, { organizationId: orgId, name: 'lie.artifact_stale', dedupeKey: `lie.stale:${opportunityId}:${v}` });
  }
  return { version: v, data };
}
export async function profile(ctx: Ctx, opportunityId: string) {
  const m = internal(ctx);
  await oppFor(ctx.db, m, opportunityId);
  return many(ctx.db, `select version, data, reason, created_at from ops.lie_profiles where opportunity_id=$1 order by version desc limit 10`, [opportunityId]);
}
export async function rebuildProfile(ctx: Ctx, opportunityId: string) {
  const m = internal(ctx);
  return tx(ctx.db, async (c) => { await oppFor(c, m, opportunityId, true); return buildProfile(c, ctx, m.organizationId, opportunityId, 'manual refresh'); });
}

// ── Private preparation artifacts with lineage ──────────────────────────
const val = (d: Record<string, Entry>, k: string) => d[k]?.value;
export function generate(kind: 'mockup' | 'plan', d: Record<string, Entry>, offerKey: string | null, quoted: { offerKey: string | null; usd: number | null } | null = null) {
  const lineage: Record<string, { basis: 'research' | 'owner_input' | 'assumption'; ref: string }> = {};
  const from = (el: string, key: string) => {
    const e = d[key];
    lineage[el] = { basis: !e ? 'assumption' : e.provenance === 'owner_answer' || e.provenance === 'owner_correction' || e.provenance === 'caller_note' ? 'owner_input' : 'research', ref: e ? key : 'none' };
    return e?.value ?? null;
  };
  const missing: string[] = [];
  const findings = (val(d, 'evidence.findings') as Array<{ id: string; recipe: string; observed: string; checked_at: string; source_url: string | null }> | undefined) ?? [];
  if (kind === 'mockup') {
    const name = from('business_name', 'business.name');
    const services = from('priority_service', 'q.services.featured') ?? from('priority_service', 'call.services_wanted');
    const cta = from('call_to_action', 'q.journey.next_step');
    const palette = from('palette', 'q.brand.colors');
    const proof = from('trust_proof', 'q.assets.proof');
    if (!services) missing.push('Which service to feature (questionnaire not answered)');
    if (!cta) missing.push('Primary customer action');
    if (!proof) { missing.push('Real project photos or approved proof'); lineage.trust_proof = { basis: 'assumption', ref: 'placeholder — no testimonial or photo is invented' }; }
    const offer = lie().offers.find((o) => o.key === offerKey);
    return { content: { kind, business: name, headline: `${name ?? 'Your business'}: ${Array.isArray(services) ? services[0] : services ?? 'your main service'} in ${val(d, 'business.territory') ?? 'your area'}`,
      customer_task: cta ?? 'Request a quote', views: ['desktop', 'mobile'], palette, trust_proof: proof ?? 'PLACEHOLDER: supply a real photo or approved proof', sample_intake: ['Name', 'Phone', 'Job type', 'Town', 'Photos (optional)'],
      offer: offer ? { key: offer.key, label: offer.label } : null, disclaimer: 'Private concept for the meeting. Not live; no reviews, rankings or results are implied.' }, lineage, missing };
  }
  const desired = from('desired_result', 'q.goal.primary') ?? from('desired_result', 'call.vision_customer');
  if (!desired) missing.push("The owner's desired result in their words");
  // What the caller actually offered on the call wins over the recommendation.
  const offer = lie().offers.find((o) => o.key === (quoted?.offerKey ?? offerKey)) ?? lie().offers[0];
  const fee = quoted?.usd ?? offer.opening_usd;
  lineage.proposed_fee = quoted?.usd != null ? { basis: 'owner_input', ref: 'price quoted on the call' } : { basis: 'research', ref: `offer catalog v${lie().version}: ${offer.key}` };
  lineage.baseline = findings.length ? { basis: 'research', ref: 'evidence.findings' } : { basis: 'assumption', ref: 'no baseline evidence' };
  return { content: { kind, desired_result: desired, baseline: findings.slice(0, 3).map((f) => ({ observed: f.observed, date: String(f.checked_at).slice(0, 10), source: f.source_url, type: 'baseline (observed)' })),
    proposed_change: findings.slice(0, 3).map((f) => lie().recipes.find((r) => r.key === f.recipe)?.simple_service).filter(Boolean),
    sample_demonstrates: 'One realistic customer task end to end, and how completed requests would be counted.',
    first_deliverables: offer.includes.slice(0, 3), dependencies: ['Owner confirms services and towns', 'Access to current site/profile (requested as a task, never a password)'],
    responsibilities: { made_by_marq: 'Design, build, QA and reporting as agreed', owner: 'Approvals, assets, access' },
    timing: 'Proposed in the meeting', proposed_fee_usd: fee, offer: offer.key, recommended_offer: offerKey, ad_spend: 'Separate from the fee; quoted only if a campaign is agreed',
    measure_of_success: 'Completed requests through the new path per week (target set with the owner; no baseline invented)', open_decisions: missing,
    note: 'Targets are not baselines. No revenue, ranking or lead counts are promised.' }, lineage, missing };
}
export async function createArtifact(ctx: Ctx, opportunityId: string, kind: 'mockup' | 'plan', idempotencyKey: string) {
  const m = internal(ctx);
  return tx(ctx.db, async (c) => {
    const o = await oppFor(c, m, opportunityId, true);
    const dup = await one<{ id: string; version: number }>(c, `select id, version from ops.lie_artifacts where organization_id=$1 and idempotency_key=$2`, [m.organizationId, idempotencyKey]);
    if (dup) return { ...dup, replayed: true };
    let p = await one<{ version: number; data: Record<string, Entry> }>(c, `select version, data from ops.lie_profiles where opportunity_id=$1 order by version desc limit 1`, [opportunityId]);
    if (!p) p = await buildProfile(c, ctx, m.organizationId, opportunityId, 'first artifact');
    const q = await one<{ offer_key: string | null; price_quoted_usd: number | null }>(c, `select offer_key, price_quoted_usd from ops.lie_call_attempts where opportunity_id=$1 and offer_key is not null order by created_at desc limit 1`, [opportunityId]);
    const g = generate(kind, p.data, o.recommended_offer, q ? { offerKey: q.offer_key, usd: q.price_quoted_usd } : null);
    const v = (await one<{ v: number }>(c, `select coalesce(max(version),0)+1 as v from ops.lie_artifacts where opportunity_id=$1 and kind=$2`, [opportunityId, kind]))!.v;
    const row = (await one<{ id: string }>(c, `insert into ops.lie_artifacts (organization_id, opportunity_id, kind, version, profile_version, content, lineage, idempotency_key, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
      [m.organizationId, opportunityId, kind, v, p.version, JSON.stringify(g.content), JSON.stringify(g.lineage), idempotencyKey, m.id]))!;
    await c.query(`insert into ops.lie_presales (opportunity_id, organization_id, missing, status) values ($1,$2,$3,'preparing')
                   on conflict (opportunity_id) do update set missing=$3, stale_reason=null, status=case when $4 then 'ready' else ops.lie_presales.status end, updated_at=now()`,
      [opportunityId, m.organizationId, JSON.stringify(g.missing), g.missing.length === 0]);
    await audit(c, ctx, { action: 'lie.artifact_create', subjectType: 'lie_artifact', subjectId: row.id, outcome: 'succeeded', version: v, metadata: { kind, profile_version: p.version } });
    return { id: row.id, version: v, profileVersion: p.version, missing: g.missing, replayed: false };
  });
}
export async function presales(ctx: Ctx, opportunityId: string) {
  const m = internal(ctx);
  await oppFor(ctx.db, m, opportunityId);
  const [item, artifacts, handoff] = await Promise.all([
    one(ctx.db, `select * from ops.lie_presales where opportunity_id=$1`, [opportunityId]),
    many(ctx.db, `select id, kind, version, profile_version, content, lineage, visibility, created_at from ops.lie_artifacts where opportunity_id=$1 order by kind, version desc`, [opportunityId]),
    one(ctx.db, `select h.*, p.status as project_status from ops.lie_handoffs h left join ops.projects p on p.id=h.project_id where h.opportunity_id=$1 order by h.created_at desc limit 1`, [opportunityId]),
  ]);
  return { item, artifacts, handoff };
}
/** Projects team view: every presales item being prepared. */
export async function presalesBoard(ctx: Ctx) {
  const m = internal(ctx);
  return many(ctx.db, `select p.*, b.name, o.status as opportunity_status, o.engagement_id from ops.lie_presales p join ops.lie_opportunities o on o.id=p.opportunity_id join ops.lie_businesses b on b.id=o.business_id where p.organization_id=$1 and ($2 or o.caller_membership_id is null or o.caller_membership_id=$3) order by p.meeting_at nulls last limit 200`, [m.organizationId, m.role !== 'staff', m.id]);
}

// ── Meeting outcome and handoff ─────────────────────────────────────────
export async function meetingOutcome(ctx: Ctx, opportunityId: string, i: { held: boolean; decision: 'proposal_requested' | 'thinking' | 'declined' | 'no_show'; revisedScope?: string; objections?: string; nextOwner?: string; nextDate?: string }) {
  const m = internal(ctx);
  const o = await oppFor(ctx.db, m, opportunityId);
  if (o.appointment_id) await recordAppointmentOutcome(ctx, o.appointment_id, { attended: i.held, outcome: i.decision, nextAction: i.nextOwner ? `${i.nextOwner}${i.nextDate ? ` by ${i.nextDate}` : ''}` : undefined }).catch((e) => { if ((e as { code?: string }).code !== 'bad_state') throw e; });
  return tx(ctx.db, async (c) => {
    await c.query(`insert into ops.lie_presales (opportunity_id, organization_id, status, outcome) values ($1,$2,$3,$4)
                   on conflict (opportunity_id) do update set status=$3, outcome=$4, updated_at=now()`,
      [opportunityId, m.organizationId, i.held ? 'meeting_held' : 'no_show', JSON.stringify({ ...i, recorded_by: m.id, at: ctx.now().toISOString() })]);
    const status = !i.held ? 'booked' : i.decision === 'declined' ? 'lost' : i.decision === 'proposal_requested' ? 'proposal' : 'meeting_held';
    await c.query(`update ops.lie_opportunities set status=$2, updated_at=now() where id=$1`, [opportunityId, status]);
    await audit(c, ctx, { action: 'lie.meeting_outcome', subjectType: 'lie_opportunity', subjectId: opportunityId, outcome: 'succeeded', metadata: { held: i.held, decision: i.decision } });
    return { status };
  });
}
/** After acceptance under the existing proposal/signature/payment gates:
 *  links exactly one engagement + project to the opportunity and records
 *  contracted value, invoiced and cash received independently. Retries
 *  resolve to the same row (unique per engagement). */
export async function handoff(ctx: Ctx, opportunityId: string, i: { promises?: string[]; reportingCadence?: string | null }) {
  const m = internal(ctx);
  return tx(ctx.db, async (c) => {
    const o = await oppFor(c, m, opportunityId, true);
    if (!o.engagement_id) throw conflict('save_first', 'Save the prospect to Made by Marq first.');
    const accepted = await one<{ total_minor: string; currency: string }>(c, `select total_minor, currency from ops.proposal_versions where engagement_id=$1 and status='accepted' order by accepted_at desc limit 1`, [o.engagement_id]);
    if (!accepted) throw conflict('not_accepted', 'Use Proposals for this engagement: acceptance, signature and payment gates come first. The handoff links what they create.');
    const project = await one<{ id: string }>(c, `select id from ops.projects where engagement_id=$1`, [o.engagement_id]);
    const money = (await one<{ invoiced: string; received: string }>(c,
      `select coalesce(sum(i.amount_minor) filter (where i.status in ('open','paid','failed','expired','needs_reconciliation')),0) as invoiced,
              coalesce(sum(i.amount_minor) filter (where i.status='paid'),0) as received
         from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id where s.engagement_id=$1`, [o.engagement_id]))!;
    const quoted = await one<{ price_quoted_usd: number | null; offer_key: string | null }>(c, `select price_quoted_usd, offer_key from ops.lie_call_attempts where opportunity_id=$1 and (price_quoted_usd is not null or offer_key is not null) order by created_at desc limit 1`, [opportunityId]);
    const row = (await one<{ id: string; created: boolean }>(c,
      `insert into ops.lie_handoffs (organization_id, opportunity_id, engagement_id, project_id, offer_key, quoted_usd, contracted_minor, invoiced_minor, received_minor, promises, reporting_cadence, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       on conflict (organization_id, engagement_id) do update set project_id=coalesce(excluded.project_id, ops.lie_handoffs.project_id), contracted_minor=excluded.contracted_minor,
         invoiced_minor=excluded.invoiced_minor, received_minor=excluded.received_minor, updated_at=now()
       returning id, (xmax = 0) as created`,
      [m.organizationId, opportunityId, o.engagement_id, project?.id ?? null, quoted?.offer_key ?? o.recommended_offer, quoted?.price_quoted_usd ?? null, Number(accepted.total_minor), Number(money.invoiced), Number(money.received),
        JSON.stringify(i.promises ?? []), i.reportingCadence ?? null, m.id]))!;
    await c.query(`update ops.lie_opportunities set status='won', updated_at=now() where id=$1`, [opportunityId]);
    await c.query(`update ops.lie_presales set status='closed', updated_at=now() where opportunity_id=$1`, [opportunityId]);
    await audit(c, ctx, { action: 'lie.handoff', subjectType: 'lie_opportunity', subjectId: opportunityId, outcome: 'succeeded', scope: { engagement_id: o.engagement_id, project_id: project?.id ?? null } });
    return { id: row.id, created: row.created, engagementId: o.engagement_id, projectId: project?.id ?? null, contracted_minor: Number(accepted.total_minor), invoiced_minor: Number(money.invoiced), received_minor: Number(money.received),
      project_note: project ? null : 'No project yet: the existing gates (signature, payment or an owner waiver) create it. Run the handoff again afterwards to link it.' };
  });
}

/** Origin of a CRM record: which LIE opportunity, campaign and call it came from. */
export async function originFor(ctx: Ctx, f: { clientId?: string; engagementId?: string; appointmentId?: string }) {
  const m = internal(ctx);
  return one(ctx.db, `select o.id as opportunity_id, o.status, c.name as campaign, c.id as campaign_id, b.name as business, o.created_at,
                             (select min(created_at) from ops.lie_call_attempts a where a.opportunity_id=o.id) as first_call
                        from ops.lie_opportunities o join ops.lie_campaigns c on c.id=o.campaign_id join ops.lie_businesses b on b.id=o.business_id
                       where o.organization_id=$1 and (o.client_id=$2 or o.engagement_id=$3 or o.appointment_id=$4) order by o.updated_at desc limit 1`,
    [m.organizationId, f.clientId ?? null, f.engagementId ?? null, f.appointmentId ?? null]).then((r) => r ?? null);
}
