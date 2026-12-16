import type { Queryable, Tx } from './db';
import { many, one, tx } from './db';
import type { Ctx, MembershipRef } from './context';
import { internal, requireRole } from './authz';
import { audit, emitEvent } from './audit';
import { conflict, invalid, notFound } from './errors';
import { normalizeEmail } from './crypto';
import { validTimeZone } from './appointments';
import { zonedTime } from './scheduling';
import { contactType, formatPhone, lie, localTime, orderFindings, type PitchBody } from './lie-model';
import { assertTruthfulPitch, pitchPrep } from './lie-pitch-prep';
import { notesFor } from './lie-notes';
import { applyPhoneResult, assertDialable, listOwnerPhones, ownerView, type PhoneResult } from './lie-owner';

// LIE calls: pitch templates (versioned), call sessions with a snapshotted
// order, atomic outcomes, suppression, callbacks and the Interested intake.
// Calls are manual click-to-call: nothing here dials, texts or emails.

export const OUTCOMES = ['no_answer', 'voicemail', 'front_desk', 'wrong_number', 'declined', 'callback', 'interested', 'do_not_contact', 'not_interested', 'meeting_booked'] as const;
export type Outcome = (typeof OUTCOMES)[number];
const ELIGIBLE = ['qualified', 'no_answer', 'voicemail', 'gatekeeper'];
const sees = (m: MembershipRef, caller: string | null) => m.role === 'owner' || m.role === 'manager' || !caller || caller === m.id;

// ── Leases (0027): one active holder per lead ───────────────────────────
// A session takes a lease on each of its leads; it is renewed while the
// caller works them and released when the session closes. Expiry is checked
// against the request clock, so an abandoned tab frees its leads.
export const LEASE_MS = 2 * 60 * 60 * 1000;
const LEASED_BY_OTHER = (oppExpr: string, memberParam: string, nowParam: string) =>
  `exists (select 1 from ops.lie_leases l where l.opportunity_id=${oppExpr} and l.membership_id<>${memberParam} and l.expires_at > ${nowParam})`;
async function leaseHolder(q: Queryable, opportunityId: string, now: Date) {
  return one<{ membership_id: string; expires_at: Date }>(q, `select membership_id, expires_at from ops.lie_leases where opportunity_id=$1 and expires_at > $2`, [opportunityId, now]);
}
/** Staff cannot act on a lead another caller holds; owners and managers can. */
export async function assertNotLeasedByOther(q: Queryable, m: MembershipRef, opportunityId: string, now: Date) {
  const holder = await leaseHolder(q, opportunityId, now);
  if (holder && holder.membership_id !== m.id && m.role === 'staff') throw conflict('leased', 'Another caller is working this business right now.');
}
async function renewLeases(q: Queryable, m: MembershipRef, sessionId: string, now: Date) {
  await q.query(`update ops.lie_leases set expires_at=$3 where session_id=$1 and membership_id=$2`, [sessionId, m.id, new Date(now.getTime() + LEASE_MS)]);
}

// ── Pitch templates ─────────────────────────────────────────────────────
export async function ensurePitchTemplates(q: Queryable, orgId: string) {
  for (const t of lie().pitch_templates) {
    const row = await one<{ id: string }>(q, `insert into ops.lie_pitch_templates (organization_id, key, name, kind, opener) values ($1,$2,$3,'base',$4) on conflict (organization_id, key) do nothing returning id`, [orgId, t.key, t.name, t.opener]);
    if (row) await q.query(`insert into ops.lie_pitch_versions (organization_id, template_id, version, body) values ($1,$2,1,$3)`, [orgId, row.id, JSON.stringify(t.body)]);
  }
}
export async function listPitches(ctx: Ctx) {
  const m = internal(ctx);
  await ensurePitchTemplates(ctx.db, m.organizationId);
  return many(ctx.db,
    `select t.id, t.key, t.name, t.kind, t.opener, t.owner_membership_id, t.current_version, v.id as version_id, v.body, v.created_at as version_at
       from ops.lie_pitch_templates t join ops.lie_pitch_versions v on v.template_id=t.id and v.version=t.current_version
      where t.organization_id=$1 and t.archived_at is null and (t.kind='base' or t.owner_membership_id=$2 or $3)
      order by t.kind, t.created_at`, [m.organizationId, m.id, m.role !== 'staff']);
}
function checkBody(b: PitchBody) {
  if (!b.opener_line?.trim()) throw invalid('The opener cannot be empty.');
  if (!Array.isArray(b.roadmap) || b.roadmap.length !== 6 || b.roadmap.some((s) => !s?.trim())) throw invalid('The roadmap has six steps.');
  if (b.offer_key && !lie().offers.some((o) => o.key === b.offer_key)) throw invalid('Unknown offer.');
  assertTruthfulPitch([b.opener_line, b.follow, ...b.roadmap]);
}
export async function savePitchVersion(ctx: Ctx, templateId: string, body: PitchBody, expectedVersion: number) {
  const m = internal(ctx);
  checkBody(body);
  return tx(ctx.db, async (c) => {
    const t = await one<{ id: string; kind: string; owner_membership_id: string | null; current_version: number }>(c, `select * from ops.lie_pitch_templates where id=$1 and organization_id=$2 for update`, [templateId, m.organizationId]);
    if (!t) throw notFound('pitch');
    if (t.kind === 'variant' && t.owner_membership_id !== m.id && m.role === 'staff') throw notFound('pitch');
    if (t.current_version !== expectedVersion) throw conflict('version_conflict', 'Someone saved a newer version. Reload to see it.');
    const v = t.current_version + 1;
    const row = (await one<{ id: string }>(c, `insert into ops.lie_pitch_versions (organization_id, template_id, version, body, created_by) values ($1,$2,$3,$4,$5) returning id`, [m.organizationId, templateId, v, JSON.stringify(body), m.id]))!;
    await c.query(`update ops.lie_pitch_templates set current_version=$2 where id=$1`, [templateId, v]);
    await audit(c, ctx, { action: 'lie.pitch_version', subjectType: 'lie_pitch_template', subjectId: templateId, outcome: 'succeeded', version: v });
    return { versionId: row.id, version: v };
  });
}
export async function createVariant(ctx: Ctx, i: { name: string; fromTemplateId: string }) {
  const m = internal(ctx);
  return tx(ctx.db, async (c) => {
    const src = await one<{ opener: string; body: PitchBody }>(c, `select t.opener, v.body from ops.lie_pitch_templates t join ops.lie_pitch_versions v on v.template_id=t.id and v.version=t.current_version where t.id=$1 and t.organization_id=$2`, [i.fromTemplateId, m.organizationId]);
    if (!src) throw notFound('pitch');
    const key = `variant-${m.id.slice(0, 8)}-${Date.now().toString(36)}`;
    const t = (await one<{ id: string }>(c, `insert into ops.lie_pitch_templates (organization_id, key, name, kind, opener, owner_membership_id) values ($1,$2,$3,'variant',$4,$5) returning id`, [m.organizationId, key, i.name.trim(), src.opener, m.id]))!;
    const v = (await one<{ id: string }>(c, `insert into ops.lie_pitch_versions (organization_id, template_id, version, body, created_by) values ($1,$2,1,$3,$4) returning id`, [m.organizationId, t.id, JSON.stringify(src.body), m.id]))!;
    await audit(c, ctx, { action: 'lie.pitch_variant', subjectType: 'lie_pitch_template', subjectId: t.id, outcome: 'succeeded' });
    return { id: t.id, versionId: v.id };
  });
}

// ── Queue and sessions ──────────────────────────────────────────────────
const SUPPRESSED_SQL = `exists (select 1 from ops.lie_suppressions s where s.organization_id=o.organization_id and s.lifted_at is null
   and (s.business_id=o.business_id or (s.phone_e164 is not null and s.phone_e164=b.phone_e164) or (s.website_domain is not null and s.website_domain=b.website_domain)))`;
/** Callable now: qualified (or retryable), approved (#76: approval is
 *  separate from calling status), with a phone, not suppressed, not in an
 *  open follow-up and not leased by another caller. */
export async function eligible(ctx: Ctx, f: { campaignId?: string; limit?: number; ids?: string[] }) {
  const m = internal(ctx);
  return many(ctx.db,
    `select o.id, o.status, o.why_call, o.recommended_offer, o.campaign_id, b.name, b.hq_city, b.hq_county, b.industry, b.phone_e164, b.timezone,
            (select count(*)::int from ops.lie_findings f where f.business_id=b.id and f.status not in ('dismissed')) as findings
       from ops.lie_opportunities o join ops.lie_businesses b on b.id=o.business_id
      where o.organization_id=$1 and o.status = any($2) and ($3::uuid is null or o.campaign_id=$3) and b.phone_e164 is not null and o.approval_status='approved'
        and ($8::uuid[] is null or o.id = any($8::uuid[]))
        and not ${SUPPRESSED_SQL}
        and not exists (select 1 from ops.lie_follow_ups u where u.opportunity_id=o.id and u.status='open')
        and not ${LEASED_BY_OTHER('o.id', '$5', '$7')}
        and (o.caller_membership_id is null or o.caller_membership_id=$5 or $6)
      order by (o.status='qualified') desc, o.last_attempt_at nulls first, o.created_at limit $4`,
    [m.organizationId, ELIGIBLE, f.campaignId ?? null, Math.min(f.limit ?? 100, f.ids ? 1000 : 300), m.id, m.role !== 'staff', ctx.now(), f.ids ?? null]);
}

export async function startSession(ctx: Ctx, i: { opportunityIds?: string[]; size?: number; campaignId?: string; idempotencyKey: string }) {
  const m = internal(ctx);
  const size = i.size ?? 20;
  if (size < 1 || size > 30) throw invalid('A session is 1 to 30 businesses.');
  const dup = await one<{ id: string }>(ctx.db, `select id from ops.lie_call_sessions where organization_id=$1 and idempotency_key=$2`, [m.organizationId, i.idempotencyKey]);
  if (dup) return { id: dup.id, replayed: true };
  const pool = (await eligible(ctx, { campaignId: i.campaignId, limit: 300, ids: i.opportunityIds?.length ? i.opportunityIds : undefined })) as Array<{ id: string }>;
  let ids: string[];
  if (i.opportunityIds?.length) {
    const ok = new Set(pool.map((p) => p.id));
    const bad = i.opportunityIds.filter((x) => !ok.has(x));
    if (bad.length) throw conflict('not_eligible', `${bad.length} of the selected businesses can't be called now (suppressed, booked, in a callback or another caller's session).`);
    ids = [...new Set(i.opportunityIds)].slice(0, 30);
  } else ids = pool.slice(0, size).map((p) => p.id);
  if (!ids.length) throw conflict('empty', 'No eligible businesses to call. Run Find Leads or check Follow-ups.');
  const now = ctx.now();
  return tx(ctx.db, async (c) => {
    // Take the leases first, in a stable order; a lead another caller took a
    // moment ago (a concurrent start) is dropped from an automatic pick and
    // refused for an explicit one.
    const got = new Set((await many<{ opportunity_id: string }>(c,
      `insert into ops.lie_leases as l (opportunity_id, organization_id, membership_id, expires_at)
       select x, $1, $2, $3 from unnest($4::uuid[]) as x order by x
       on conflict (opportunity_id) do update set membership_id=excluded.membership_id, session_id=null, acquired_at=$5, expires_at=excluded.expires_at
         where l.expires_at <= $5 or l.membership_id = excluded.membership_id
       returning opportunity_id`, [m.organizationId, m.id, new Date(now.getTime() + LEASE_MS), ids, now])).map((r) => r.opportunity_id));
    const lost = ids.filter((x) => !got.has(x));
    if (lost.length && i.opportunityIds?.length) throw conflict('leased', `${lost.length} of the selected businesses were just taken by another caller.`);
    const keep = ids.filter((x) => got.has(x));
    if (!keep.length) throw conflict('empty', 'Another caller just took these businesses. Start again for a fresh set.');
    const row = (await one<{ id: string }>(c, `insert into ops.lie_call_sessions (organization_id, caller_membership_id, opportunity_ids, idempotency_key) values ($1,$2,$3,$4) returning id`, [m.organizationId, m.id, keep, i.idempotencyKey]))!;
    await c.query(`update ops.lie_leases set session_id=$1 where opportunity_id = any($2::uuid[]) and membership_id=$3`, [row.id, keep, m.id]);
    await audit(c, ctx, { action: 'lie.session_start', subjectType: 'lie_call_session', subjectId: row.id, outcome: 'succeeded', metadata: { size: keep.length } });
    return { id: row.id, replayed: false };
  });
}

interface SessionRow { id: string; organization_id: string; caller_membership_id: string; opportunity_ids: string[]; position: number; status: string; drafts: Record<string, unknown> }
async function sessionFor(q: Queryable, m: MembershipRef, id: string, lock = false): Promise<SessionRow> {
  const s = await one<SessionRow>(q, `select * from ops.lie_call_sessions where id=$1 and organization_id=$2 ${lock ? 'for update' : ''}`, [id, m.organizationId]);
  if (!s || (s.caller_membership_id !== m.id && m.role === 'staff')) throw notFound('session');
  return s;
}
export async function sessionView(ctx: Ctx, id: string) {
  const m = internal(ctx);
  const s = await sessionFor(ctx.db, m, id);
  const rows = await many<{ id: string; name: string; hq_city: string | null; status: string; attempts: number }>(ctx.db,
    `select o.id, b.name, b.hq_city, o.status, (select count(*)::int from ops.lie_call_attempts a where a.opportunity_id=o.id and a.session_id=$2) as attempts
       from unnest($1::uuid[]) with ordinality as x(id, n) join ops.lie_opportunities o on o.id=x.id join ops.lie_businesses b on b.id=o.business_id order by x.n`, [s.opportunity_ids, id]);
  return { id: s.id, status: s.status, position: s.position, total: s.opportunity_ids.length, current: s.opportunity_ids[Math.min(s.position, s.opportunity_ids.length - 1)], leads: rows, drafts: s.drafts };
}
export async function moveSession(ctx: Ctx, id: string, position: number) {
  const m = internal(ctx);
  return tx(ctx.db, async (c) => {
    const s = await sessionFor(c, m, id, true);
    if (position < 0 || position >= s.opportunity_ids.length) throw invalid('No lead at that position.');
    await c.query(`update ops.lie_call_sessions set position=$2, updated_at=now() where id=$1`, [id, position]);
    await renewLeases(c, m, id, ctx.now());
    return { position };
  });
}
/** Unsent notes and the chosen pitch, per lead, so a closed tab, dropped
 *  connection or refreshed panel never loses them. Keyed by the lead the
 *  caller was looking at, so a stale draft can't land on the next card. */
export async function saveDraft(ctx: Ctx, id: string, opportunityId: string, draft: { notes?: string; pitchVersionId?: string | null; panel?: string; interest?: Record<string, unknown> }) {
  const m = internal(ctx);
  return tx(ctx.db, async (c) => {
    const s = await sessionFor(c, m, id, true);
    if (!s.opportunity_ids.includes(opportunityId)) throw invalid('That business is not in this session.');
    await c.query(`update ops.lie_call_sessions set drafts = jsonb_set(drafts, array[$2::text], $3::jsonb, true), updated_at=now() where id=$1`, [id, opportunityId, JSON.stringify({ ...draft, saved_at: ctx.now().toISOString() })]);
    await renewLeases(c, m, id, ctx.now());
    return { ok: true };
  });
}
export async function closeSession(ctx: Ctx, id: string) {
  const m = internal(ctx);
  await sessionFor(ctx.db, m, id);
  await ctx.db.query(`update ops.lie_call_sessions set status='abandoned', updated_at=now() where id=$1 and status='open'`, [id]);
  await ctx.db.query(`delete from ops.lie_leases where session_id=$1`, [id]);
  return { ok: true };
}

// ── Showcase (everything the call card shows for one lead) ──────────────
export async function showcase(ctx: Ctx, opportunityId: string) {
  const m = internal(ctx);
  const o = await one<Record<string, unknown> & { business_id: string; caller_membership_id: string | null; campaign_id: string; recommended_offer: string | null }>(ctx.db,
    `select o.*, c.name as campaign_name, c.mode, c.signal from ops.lie_opportunities o join ops.lie_campaigns c on c.id=o.campaign_id where o.id=$1 and o.organization_id=$2`, [opportunityId, m.organizationId]);
  if (!o || !sees(m, o.caller_membership_id)) throw notFound('opportunity');
  const b = (await one<{ id: string; name: string; hq_city: string | null; hq_county: string | null; state: string | null; phone_e164: string | null; timezone: string | null; website: string | null; owner_contact: { name?: string; role?: string; attribution?: string; source_url?: string } | null; industry: string | null; service_area: unknown; parent: string | null; sources: unknown }>(ctx.db,
    `select * from ops.lie_businesses where id=$1`, [o.business_id]))!;
  const [findings, evidence, attempts, followUps, interest, branches, suppressedRow, booking] = await Promise.all([
    many<{ strength: number; basis: string; status: string }>(ctx.db, `select * from ops.lie_findings where business_id=$1`, [b.id]),
    many(ctx.db, `select id, kind, url, final_url, outcome, http_status, frame_allowed, profile_match, capture, reviews, checked_at from ops.lie_evidence where business_id=$1 order by checked_at desc limit 20`, [b.id]),
    many(ctx.db, `select a.id, a.outcome, a.reached, a.interest, a.notes, a.exact_words, a.declined_stage, a.declined_reason, a.offer_key, a.price_quoted_usd, a.next_action, a.created_at, a.pitch_version_id, t.name as pitch_name, v.version as pitch_version
                    from ops.lie_call_attempts a left join ops.lie_pitch_versions v on v.id=a.pitch_version_id left join ops.lie_pitch_templates t on t.id=v.template_id
                   where a.opportunity_id=$1 order by a.created_at desc`, [opportunityId]),
    many(ctx.db, `select * from ops.lie_follow_ups where opportunity_id=$1 order by due_at desc`, [opportunityId]),
    one<Record<string, unknown> & { updated_by: string | null }>(ctx.db, `select * from ops.lie_interest where opportunity_id=$1`, [opportunityId]),
    many(ctx.db, `select id, address, city, county, phone_e164 from ops.lie_branches where business_id=$1`, [b.id]),
    one(ctx.db, `select reason, created_at from ops.lie_suppressions where organization_id=$1 and lifted_at is null and (business_id=$2 or phone_e164=$3) limit 1`, [m.organizationId, b.id, b.phone_e164]),
    one(ctx.db, `select * from ops.lie_bookings where opportunity_id=$1 order by created_at desc limit 1`, [opportunityId]),
  ]);
  // Social links as the place listing gave them (not cross-checked), and the
  // current lease so the screen can say who is working the lead.
  const listingSocials = (await many<{ url: string }>(ctx.db,
    `select distinct jsonb_array_elements_text(case when jsonb_typeof(raw->'socials')='array' then raw->'socials' else '[]'::jsonb end) as url from ops.lie_candidates where business_id=$1 limit 20`, [b.id])).map((r) => r.url);
  const lease = await one<{ membership_id: string; expires_at: Date }>(ctx.db, `select membership_id, expires_at from ops.lie_leases where opportunity_id=$1 and expires_at > $2`, [opportunityId, ctx.now()]);
  if (interest && m.role === 'staff' && interest.updated_by !== m.id) delete interest.private_impressions;
  const tz = b.timezone ?? 'America/Denver';
  const site = (evidence as Array<{ kind: string; outcome: string }>).find((e) => e.kind === 'website' && e.outcome === 'ok') ?? (evidence as Array<{ kind: string }>).find((e) => e.kind === 'website') ?? null;
  const profile = (evidence as Array<{ kind: string }>).find((e) => e.kind === 'profile') ?? null;
  const offers = lie().offers.map((x) => ({ ...x, fallback: x.fallback ? { ...x.fallback } : null }));
  // County as a listing gave it, or worked out from the town (#76 §6).
  const listedCounty = b.hq_county ? await one(ctx.db, `select 1 from ops.lie_candidates where business_id=$1 and lower(raw->>'county') like lower($2) || '%' limit 1`, [b.id, b.hq_county.replace(/\s+county$/i, '')]) : null;
  const ordered = orderFindings(findings);
  // #88: the review card's checks (latest per check, with its evidence state)
  // and the lead's note, so the Showcase shows the same lists and Notes.
  const checks = await many<{ check_key: string; state: string; detail: Record<string, unknown>; checked_at: Date }>(ctx.db,
    `select distinct on (check_key) check_key, state, detail, checked_at from ops.lie_evidence where business_id=$1 and kind='check' order by check_key, checked_at desc`, [b.id]);
  const note = (await notesFor(ctx, [b.id])).get(b.id) ?? { body: '', version: 0, updatedAt: null };
  const prep = pitchPrep({ name: b.name, industry: b.industry, town: b.hq_city, county: b.hq_county, countyBasis: b.hq_county ? (listedCounty ? 'listed' : 'derived') : null, state: b.state,
    findings: ordered as Array<{ recipe?: string; observed?: string; status?: string }>, mode: (o as { mode?: string }).mode ?? null });
  return {
    opportunity: o,
    header: { company: b.name, town: b.hq_city, county: b.hq_county, state: b.state, local_time: localTime(tz, ctx.now()), timezone: tz, phone: b.phone_e164, phone_display: formatPhone(b.phone_e164),
      contact_type: contactType(b.owner_contact), owner_contact: contactType(b.owner_contact) === 'owner_direct' ? b.owner_contact : null, suppressed: suppressedRow },
    pinned: { why_call: o.why_call, opening_offer: o.opening_offer, best_question: o.best_question },
    business: b, branches,
    website: site ? { ...site, embed: (site as { frame_allowed?: boolean }).frame_allowed === true ? 'allowed' : 'blocked_or_unknown' } : null,
    profile: profile ?? { profile_match: 'unknown', note: 'No profile provider configured. Open the search link; reviews are not shown without an authorized provider.' },
    maps_search_url: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${b.name} ${b.hq_city ?? ''} ${b.state ?? ''}`.trim())}`,
    findings: ordered, prep, owner: ownerView(b.owner_contact, b.hq_city, b.state), owner_phones: await listOwnerPhones(ctx.db, m.organizationId, b.id), evidence, attempts, follow_ups: followUps, interest, booking,
    offers, recommended_offer: o.recommended_offer, post_call: lie().post_call,
    listing_socials: listingSocials.filter((u) => /^https:\/\//.test(u)),
    score: evidenceScore(findings as Array<{ strength: number; status: string }>),
    lease: lease ? { mine: lease.membership_id === m.id, expires_at: lease.expires_at } : null,
    checks: Object.fromEntries(checks.map((x) => [x.check_key, { state: x.state, ...x.detail, checked_at: x.checked_at }])),
    note,
    industry_label: b.industry ? lie().industries[b.industry]?.label ?? b.industry : null,
  };
}

/** A plain evidence score: the sum of the strengths (1–5) of findings that
 *  are open or confirmed by the owner. Dismissed findings do not count. It
 *  ranks leads; it is not a probability. */
export function evidenceScore(fs: Array<{ strength: number; status: string }>) {
  const live = fs.filter((f) => f.status !== 'dismissed');
  return { value: live.reduce((n, f) => n + f.strength, 0), findings: live.length, basis: 'Sum of finding strengths (1–5 each), dismissed findings excluded.' };
}

// ── Outcomes ────────────────────────────────────────────────────────────
export interface OutcomeInput {
  idempotencyKey: string; sessionId?: string | null; outcome: Outcome; reached?: 'nobody' | 'gatekeeper' | 'owner' | 'other'; interest?: 'none' | 'unknown' | 'some' | 'interested';
  notes?: string | null; exactWords?: string | null; nextAction?: string | null; declinedStage?: string | null; declinedReason?: string | null;
  callback?: { reason: string; localDateTime: string; timezone: string; askFor?: string | null; assignTo?: string | null } | null;
  pitchVersionId?: string | null; offerKey?: string | null; priceQuotedUsd?: number | null; dialedPhone?: string | null;
  /** #79: the owner number dialed and what the call proved about it. */
  ownerPhoneId?: string | null; ownerPhoneResult?: PhoneResult | null;
}
const DEFAULT_REACHED: Record<Outcome, 'nobody' | 'gatekeeper' | 'owner' | 'other'> = { no_answer: 'nobody', voicemail: 'nobody', front_desk: 'gatekeeper', wrong_number: 'other', declined: 'owner', callback: 'gatekeeper', interested: 'owner', do_not_contact: 'other', not_interested: 'owner', meeting_booked: 'owner' };
const STATUS_FOR: Record<Outcome, string> = { no_answer: 'no_answer', voicemail: 'voicemail', front_desk: 'gatekeeper', wrong_number: 'wrong_number', declined: 'declined', callback: 'callback', interested: 'interested', do_not_contact: 'do_not_contact', not_interested: 'declined', meeting_booked: 'booked' };

export function localToInstant(local: string, tz: string): Date {
  const mm = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!mm || !validTimeZone(tz)) throw invalid('Give the agreed date and time with its time zone.');
  return zonedTime(Number(mm[1]), Number(mm[2]), Number(mm[3]), Number(mm[4]) * 60 + Number(mm[5]), tz);
}

/** Saves one outcome atomically before the session advances. The call
 *  acts on the displayed lead id; a replay with the same key returns the
 *  first result. */
export async function recordOutcome(ctx: Ctx, opportunityId: string, i: OutcomeInput) {
  const m = internal(ctx);
  const p = lie();
  if (!OUTCOMES.includes(i.outcome)) throw invalid('Unknown outcome.');
  if (i.outcome === 'declined' && (!i.declinedStage || !p.post_call.declined_stages.includes(i.declinedStage) || !i.declinedReason || !p.post_call.declined_reasons.includes(i.declinedReason)))
    throw invalid('Choose how far you got and why they declined.');
  if (i.outcome === 'callback' && !i.callback) throw invalid('A callback needs the reason, the agreed time and its time zone.');
  if (i.offerKey && !p.offers.some((o) => o.key === i.offerKey)) throw invalid('Unknown offer.');
  const due = i.callback ? localToInstant(i.callback.localDateTime, i.callback.timezone) : null;
  if (i.callback && !i.callback.reason.trim()) throw invalid('Say why they asked for a callback.');
  return tx(ctx.db, async (c) => {
    const prev = await one<{ id: string }>(c, `select id from ops.lie_call_attempts where organization_id=$1 and idempotency_key=$2`, [m.organizationId, i.idempotencyKey]);
    if (prev) return { attemptId: prev.id, replayed: true, next: null };
    const o = await one<{ id: string; status: string; business_id: string; caller_membership_id: string | null; version: number }>(c, `select * from ops.lie_opportunities where id=$1 and organization_id=$2 for update`, [opportunityId, m.organizationId]);
    if (!o || !sees(m, o.caller_membership_id)) throw notFound('opportunity');
    if (o.status === 'do_not_contact') throw conflict('suppressed', 'This business asked not to be contacted.');
    await assertNotLeasedByOther(c, m, opportunityId, ctx.now());
    if (i.outcome === 'meeting_booked' && o.status !== 'booked') throw conflict('book_first', 'Book the meeting first; the outcome is recorded with the booking.');
    let s: SessionRow | null = null;
    if (i.sessionId) {
      s = await sessionFor(c, m, i.sessionId, true);
      if (!s.opportunity_ids.includes(opportunityId)) throw invalid('That business is not in this session.');
    }
    if (i.pitchVersionId && !(await one(c, `select 1 from ops.lie_pitch_versions where id=$1 and organization_id=$2`, [i.pitchVersionId, m.organizationId]))) throw invalid('Unknown pitch version.');
    const b = (await one<{ phone_e164: string | null; website_domain: string | null }>(c, `select phone_e164, website_domain from ops.lie_businesses where id=$1`, [o.business_id]))!;
    // #79: no call to a bad number or a Do-Not-Call number without an owner
    // override. The check runs on the number that is stored with the attempt.
    const ownerPhone = i.ownerPhoneId ? await one<{ phone_e164: string }>(c, `select phone_e164 from ops.lie_owner_phones where id=$1 and organization_id=$2 and business_id=$3`, [i.ownerPhoneId, m.organizationId, o.business_id]) : null;
    if (i.ownerPhoneId && !ownerPhone) throw notFound('owner phone');
    const dialed = i.dialedPhone ?? ownerPhone?.phone_e164 ?? b.phone_e164;
    if (i.outcome !== 'do_not_contact') await assertDialable(c, m.organizationId, o.business_id, dialed, i.ownerPhoneId ?? null);
    if (i.ownerPhoneResult && !i.ownerPhoneId) throw invalid('Say which number the result is for.');
    const reached = i.reached ?? DEFAULT_REACHED[i.outcome];
    const interest = i.interest ?? (i.outcome === 'interested' || i.outcome === 'meeting_booked' ? 'interested' : i.outcome === 'declined' || i.outcome === 'not_interested' ? 'none' : 'unknown');
    const a = (await one<{ id: string }>(c,
      `insert into ops.lie_call_attempts (organization_id, session_id, opportunity_id, caller_membership_id, dialed_phone, outcome, reached, interest, next_action, declined_stage, declined_reason, exact_words, notes, pitch_version_id, offer_key, price_quoted_usd, idempotency_key, owner_phone_id, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) returning id`,
      [m.organizationId, i.sessionId ?? null, opportunityId, m.id, dialed, i.outcome, reached, interest, i.nextAction ?? null,
        i.outcome === 'declined' ? i.declinedStage : null, i.outcome === 'declined' ? i.declinedReason : null, i.exactWords?.trim() || null, i.notes?.trim() || null,
        i.pitchVersionId ?? null, i.offerKey ?? null, i.priceQuotedUsd ?? null, i.idempotencyKey, i.ownerPhoneId ?? null, ctx.now()]))!; // the app clock, which the daily goal counts by
    if (i.ownerPhoneId && i.ownerPhoneResult) await applyPhoneResult(c, ctx, m.organizationId, m.id, o.business_id, i.ownerPhoneId, i.ownerPhoneResult);
    // Any new outcome closes earlier open callbacks; a new callback replaces them.
    await c.query(`update ops.lie_follow_ups set status='done', history=history || $2::jsonb, updated_at=now() where opportunity_id=$1 and status='open'`,
      [opportunityId, JSON.stringify([{ at: ctx.now().toISOString(), by: m.id, action: 'closed_by_attempt', attempt_id: a.id }])]);
    let followUpId: string | null = null;
    if (i.callback && due) {
      const assignee = i.callback.assignTo ?? m.id;
      if (assignee !== m.id && m.role === 'staff') throw invalid('Staff can assign callbacks to themselves only.');
      followUpId = (await one<{ id: string }>(c,
        `insert into ops.lie_follow_ups (organization_id, opportunity_id, attempt_id, reason, due_at, timezone, ask_for, assigned_to, history) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
        [m.organizationId, opportunityId, a.id, i.callback.reason.trim(), due, i.callback.timezone, i.callback.askFor?.trim() || null, assignee,
          JSON.stringify([{ at: ctx.now().toISOString(), by: m.id, action: 'scheduled', due_at: due.toISOString(), timezone: i.callback.timezone }])]))!.id;
    }
    const status = i.outcome === 'front_desk' && i.callback ? 'callback' : STATUS_FOR[i.outcome];
    await c.query(`update ops.lie_opportunities set status=$2, last_attempt_at=now(), caller_membership_id=coalesce(caller_membership_id,$3), version=version+1, updated_at=now() where id=$1`, [opportunityId, status, m.id]);
    if (i.outcome === 'do_not_contact') await suppressTx(c, ctx, m, { businessId: o.business_id, phone: b.phone_e164, domain: b.website_domain, reason: i.notes?.trim() || 'Asked not to be contacted on a call', source: 'call' });
    let next: string | null = null;
    if (s) {
      const idx = s.opportunity_ids.indexOf(opportunityId);
      const pos = s.position === idx ? Math.min(idx + 1, s.opportunity_ids.length) : s.position;
      const drafts = { ...s.drafts };
      delete drafts[opportunityId];
      await c.query(`update ops.lie_call_sessions set position=$2, drafts=$3, status=case when $2 >= cardinality(opportunity_ids) then 'completed' else status end, updated_at=now() where id=$1`,
        [s.id, pos, JSON.stringify(drafts)]);
      if (pos >= s.opportunity_ids.length) await c.query(`delete from ops.lie_leases where session_id=$1`, [s.id]);
      else await renewLeases(c, m, s.id, ctx.now());
      next = s.opportunity_ids[pos] ?? null;
    }
    await audit(c, ctx, { action: 'lie.call_outcome', subjectType: 'lie_opportunity', subjectId: opportunityId, outcome: 'succeeded', metadata: { outcome: i.outcome, reached, interest } });
    await emitEvent(c, { organizationId: m.organizationId, name: `lie.call.${i.outcome}`, dedupeKey: `lie.attempt:${a.id}`, props: { reached, interest, offer: i.offerKey ?? null, pitch_version_id: i.pitchVersionId ?? null } });
    return { attemptId: a.id, followUpId, replayed: false, next };
  });
}

// ── Suppression ─────────────────────────────────────────────────────────
export async function suppressTx(c: Tx, ctx: Ctx, m: MembershipRef, i: { businessId: string; phone: string | null; domain: string | null; reason: string; source: string; email?: string | null }) {
  const exists = await one(c, `select 1 from ops.lie_suppressions where organization_id=$1 and business_id=$2 and lifted_at is null`, [m.organizationId, i.businessId]);
  if (!exists) await c.query(`insert into ops.lie_suppressions (organization_id, business_id, phone_e164, website_domain, reason, source, recorded_by) values ($1,$2,$3,$4,$5,$6,$7)`,
    [m.organizationId, i.businessId, i.phone, i.domain, i.reason, i.source, m.id]);
  await c.query(`update ops.lie_opportunities set status='do_not_contact', updated_at=now() where business_id=$1 and organization_id=$2`, [i.businessId, m.organizationId]);
  await c.query(`update ops.lie_follow_ups u set status='cancelled', history=history || $3::jsonb, updated_at=now() from ops.lie_opportunities o where o.id=u.opportunity_id and o.business_id=$1 and o.organization_id=$2 and u.status='open'`,
    [i.businessId, m.organizationId, JSON.stringify([{ at: ctx.now().toISOString(), action: 'cancelled_do_not_contact' }])]);
  const email = normalizeEmail(i.email ?? (await one<{ email: string | null }>(c, `select i.email from ops.lie_interest i join ops.lie_opportunities o on o.id=i.opportunity_id where o.business_id=$1 limit 1`, [i.businessId]))?.email);
  if (email) await c.query(`insert into ops.consents (organization_id, email, channel, kind, reason, source, recorded_by) values ($1,$2,'all','suppression',$3,'lie',$4)`, [m.organizationId, email, i.reason, m.id]);
  await audit(c, ctx, { action: 'lie.suppress', subjectType: 'lie_business', subjectId: i.businessId, outcome: 'succeeded', metadata: { source: i.source } });
}
export async function suppress(ctx: Ctx, businessId: string, reason: string) {
  const m = internal(ctx);
  return tx(ctx.db, async (c) => {
    const b = await one<{ phone_e164: string | null; website_domain: string | null }>(c, `select phone_e164, website_domain from ops.lie_businesses where id=$1 and organization_id=$2`, [businessId, m.organizationId]);
    if (!b) throw notFound('business');
    await suppressTx(c, ctx, m, { businessId, phone: b.phone_e164, domain: b.website_domain, reason, source: 'manual' });
    return { ok: true };
  });
}
export async function liftSuppression(ctx: Ctx, id: string) {
  const m = requireRole(ctx, 'owner');
  const r = await ctx.db.query(`update ops.lie_suppressions set lifted_at=now(), lifted_by=$3 where id=$1 and organization_id=$2 and lifted_at is null`, [id, m.organizationId, m.id]);
  if (!r.rowCount) throw notFound('suppression');
  await audit(ctx.db, ctx, { action: 'lie.suppression_lift', subjectType: 'lie_suppression', subjectId: id, outcome: 'succeeded' });
  return { ok: true };
}
export async function listSuppressions(ctx: Ctx) {
  const m = internal(ctx);
  return many(ctx.db, `select s.id, s.reason, s.source, s.created_at, s.phone_e164, s.website_domain, b.name from ops.lie_suppressions s left join ops.lie_businesses b on b.id=s.business_id where s.organization_id=$1 and s.lifted_at is null order by s.created_at desc limit 500`, [m.organizationId]);
}

// ── Follow-ups ──────────────────────────────────────────────────────────
export async function followUps(ctx: Ctx, f: { bucket?: 'overdue' | 'today' | 'upcoming' | 'all'; caller?: string | null }) {
  const m = internal(ctx);
  const caller = m.role === 'staff' ? m.id : f.caller ?? null;
  const rows = await many<{ due_at: Date; timezone: string } & Record<string, unknown>>(ctx.db,
    `select u.*, o.status as opportunity_status, o.why_call, b.name, b.hq_city, b.phone_e164, b.timezone as business_timezone, ms.email as assignee_email,
            (select json_build_object('outcome', a.outcome, 'notes', a.notes, 'offer_key', a.offer_key, 'price_quoted_usd', a.price_quoted_usd, 'next_action', a.next_action, 'created_at', a.created_at)
               from ops.lie_call_attempts a where a.opportunity_id=o.id order by a.created_at desc limit 1) as last_attempt
       from ops.lie_follow_ups u join ops.lie_opportunities o on o.id=u.opportunity_id join ops.lie_businesses b on b.id=o.business_id
       left join ops.memberships ms on ms.id=u.assigned_to
      where u.organization_id=$1 and u.status='open' and ($2::uuid is null or u.assigned_to=$2) order by u.due_at`, [m.organizationId, caller]);
  const now = ctx.now();
  const dayOf = (d: Date, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  const out = rows.map((r) => {
    const bucket = r.due_at < now ? 'overdue' : dayOf(r.due_at, r.timezone) === dayOf(now, r.timezone) ? 'today' : 'upcoming';
    return { ...r, bucket, due_local: localTime(r.timezone, r.due_at), due_caller_local: localTime('America/Denver', r.due_at) };
  });
  return f.bucket && f.bucket !== 'all' ? out.filter((r) => r.bucket === f.bucket) : out;
}
export async function rescheduleFollowUp(ctx: Ctx, id: string, i: { localDateTime: string; timezone: string; reason: string }) {
  const m = internal(ctx);
  const due = localToInstant(i.localDateTime, i.timezone);
  return tx(ctx.db, async (c) => {
    const u = await one<{ due_at: Date; assigned_to: string; status: string }>(c, `select * from ops.lie_follow_ups where id=$1 and organization_id=$2 for update`, [id, m.organizationId]);
    if (!u || (m.role === 'staff' && u.assigned_to !== m.id)) throw notFound('follow-up');
    if (u.status !== 'open') throw conflict('closed', 'This follow-up is already closed.');
    await c.query(`update ops.lie_follow_ups set due_at=$2, timezone=$3, history=history || $4::jsonb, updated_at=now() where id=$1`,
      [id, due, i.timezone, JSON.stringify([{ at: ctx.now().toISOString(), by: m.id, action: 'rescheduled', from: u.due_at, to: due.toISOString(), reason: i.reason }])]);
    await audit(c, ctx, { action: 'lie.followup_reschedule', subjectType: 'lie_follow_up', subjectId: id, outcome: 'succeeded' });
    return { due_at: due };
  });
}

// ── Interested intake ───────────────────────────────────────────────────
export interface InterestInput {
  contactName?: string | null; contactRole?: string | null; bestPhone?: string | null; email?: string | null; calendarPref?: 'google' | 'apple' | 'outlook' | 'other' | null;
  recap?: string | null; problemsFeedback?: string | null; servicesPitched?: string[]; servicesWanted?: string[]; meetingValue?: string | null; attendees?: string | null;
  tags?: string[]; visionCustomer?: string | null; visionJobs?: string | null; privateImpressions?: string | null; expectedVersion?: number | null;
}
export async function saveInterest(ctx: Ctx, opportunityId: string, i: InterestInput) {
  const m = internal(ctx);
  const email = i.email ? normalizeEmail(i.email) : null;
  if (i.email && !email) throw invalid('That email address does not look right.');
  for (const t of i.tags ?? []) if (!lie().post_call.quick_tags.includes(t)) throw invalid('Unknown tag.');
  return tx(ctx.db, async (c) => {
    const o = await one<{ caller_membership_id: string | null }>(c, `select caller_membership_id from ops.lie_opportunities where id=$1 and organization_id=$2 for update`, [opportunityId, m.organizationId]);
    if (!o || !sees(m, o.caller_membership_id)) throw notFound('opportunity');
    await assertNotLeasedByOther(c, m, opportunityId, ctx.now());
    const cur = await one<{ version: number }>(c, `select version from ops.lie_interest where opportunity_id=$1`, [opportunityId]);
    if (cur && i.expectedVersion != null && cur.version !== i.expectedVersion) throw conflict('version_conflict', 'This intake was updated elsewhere. Reload to see the latest.');
    const vals = [opportunityId, m.organizationId, i.contactName ?? null, i.contactRole ?? null, i.bestPhone ?? null, email, i.calendarPref ?? null, i.recap ?? null, i.problemsFeedback ?? null,
      i.servicesPitched ?? [], i.servicesWanted ?? [], i.meetingValue ?? null, i.attendees ?? null, i.tags ?? [], i.visionCustomer ?? null, i.visionJobs ?? null, i.privateImpressions ?? null, m.id];
    const row = (await one<{ version: number }>(c,
      `insert into ops.lie_interest (opportunity_id, organization_id, contact_name, contact_role, best_phone, email, calendar_pref, recap, problems_feedback, services_pitched, services_wanted, meeting_value, attendees, tags, vision_customer, vision_jobs, private_impressions, updated_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       on conflict (opportunity_id) do update set contact_name=excluded.contact_name, contact_role=excluded.contact_role, best_phone=excluded.best_phone, email=excluded.email, calendar_pref=excluded.calendar_pref,
         recap=excluded.recap, problems_feedback=excluded.problems_feedback, services_pitched=excluded.services_pitched, services_wanted=excluded.services_wanted, meeting_value=excluded.meeting_value,
         attendees=excluded.attendees, tags=excluded.tags, vision_customer=coalesce(ops.lie_interest.vision_customer, excluded.vision_customer), vision_jobs=coalesce(ops.lie_interest.vision_jobs, excluded.vision_jobs),
         private_impressions=excluded.private_impressions, updated_by=excluded.updated_by, version=ops.lie_interest.version+1, updated_at=now()
       returning version`, vals))!;
    await audit(c, ctx, { action: 'lie.interest_save', subjectType: 'lie_opportunity', subjectId: opportunityId, outcome: 'succeeded', version: row.version });
    return { version: row.version };
  });
}
