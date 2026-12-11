import type { Db, Queryable, Tx } from './db';
import { one, many, tx } from './db';
import type { Ctx } from './context';
import { requireOwnerStepUp, requireRole } from './authz';
import { audit, emitEvent } from './audit';
import { ApiError, conflict, invalid, notFound } from './errors';
import { contentHash } from './crypto';
import { enqueue } from './outbox';
import { ensureThread, whatsappPermission } from './messaging';
import { convertLeadTx } from './crm';
import { bookHoldForOrg, label, offerSlots } from './scheduling';
import { cancelAppointment } from './appointments';
import type { OpsConfig } from './config';
import type { Providers } from './providers';

// Lead qualification over WhatsApp (issue #22, DEV-054; M-0015, D-15).
//
// A deterministic state machine, not a free-form chat:
//
//   invited ──yes──▶ qualifying q1 ─▶ q2 ─▶ q3 ──▶ offering ──pick──▶ booked ──▶ handed_off
//      │                 │                            │  ▲ "other times"
//      └──── no reply 24 h: one nudge; no reply 48 h more: stalled ◀─┘
//   STOP (or Meta's stop, or an owner-recorded opt-out) at any point: opted_out.
//
// Rules:
//  - Every outbound message is a WhatsApp delivery and goes through the
//    DEV-053 send gate (consent, OPS_FLAG_WHATSAPP, the 24-hour window or
//    an approved utility template, 8 AM–9 PM recipient time), at drafting
//    AND again right before sending. With OPS_FLAG_WHATSAPP off, nothing
//    sends in either mode.
//  - D-15: in `approve` mode every scripted message is a draft for the
//    owner's one-click approval. In `auto` mode only the FIXED script's
//    messages (below) queue without a click. Anything else — an answer the
//    script does not understand, a reschedule request, a question — is
//    never answered automatically: the conversation is flagged for the
//    owner (needs_owner), who replies with a normal, approval-bound draft.
//  - Two offered times are computed against the organizer's live calendar
//    when offered, and re-checked when picked (DEV-052). Booking is
//    idempotent: a repeated pick or a retried job books once.
//  - At most one nudge per waiting step, never within 24 hours of the
//    last one, and only through a template once the window has closed.

export const SCRIPT_VERSION = 'qual-v1';
export const NUDGE_AFTER_MS = 24 * 3600_000;
export const STALL_AFTER_MS = 48 * 3600_000;
export const MAX_OFFERS = 3;

export type QState = 'invited' | 'qualifying' | 'offering' | 'booked' | 'handed_off' | 'stalled' | 'opted_out';
const WAITING: QState[] = ['invited', 'qualifying', 'offering'];

export interface ScriptQuestion { key: string; prompt: string; options: string[] }

/** The fixed script (owner to approve the wording: OT-QUAL-01). */
export const SCRIPT: ScriptQuestion[] = [
  { key: 'goal', prompt: 'Question 1 of 3: what should we fix first?', options: ['Getting more customers to find you', 'Turning more inquiries into paying customers', 'Taking admin and follow-up off your plate', 'A website that shows what you are worth'] },
  { key: 'tracking', prompt: 'Question 2 of 3: how do you keep track of customers today?', options: ['Nothing yet, or in my head', 'Paper or spreadsheets', 'An app or a CRM', 'Not sure'] },
  { key: 'budget', prompt: 'Question 3 of 3: what budget feels right for a first project?', options: ['Under $1,000', '$1,000 to $3,000', '$3,000 to $10,000', 'Not sure yet'] },
];

export const COPY = {
  intro: (first: string) => `Hi ${first}! Thanks for taking the quiz. Three quick questions here so our call is useful.`,
  question: (i: number) => `${SCRIPT[i].prompt}\n${SCRIPT[i].options.map((o, n) => `${n + 1}) ${o}`).join('\n')}\nReply with the number.`,
  offer: (minutes: number, labels: string[], again: string | null) => [
    again ?? 'Thanks, that is everything we need.',
    `${labels.length === 1 ? 'A time' : 'Two times'} for a ${minutes}-minute Google Meet call:`,
    ...labels.map((l, n) => `${n + 1}) ${l}`),
    labels.length === 1 ? 'Reply 1 to book it, or "other times".' : 'Reply 1 or 2. If neither works, reply "other times".',
  ].join('\n'),
  close: (first: string, when: string, link: string | null) =>
    `Thanks, ${first}! We have enough to hop on the call. You are booked for ${when} on Google Meet. ${link ? `Join here: ${link}` : 'The Meet link comes with the calendar invite.'} If anything changes, just reply here.`,
  nudge: 'Just checking in: reply here whenever you are ready. Reply STOP to opt out.',
};

// ── The pure part: classify a reply and decide the transition ────────────

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9$ ]+/g, ' ').replace(/\s+/g, ' ').trim();
const YES = new Set(['yes', 'y', 'yeah', 'yep', 'yup', 'sure', 'ok', 'okay', 'k', 'start', 'go', 'ready', 'lets go', 'let s go', 'yes please', 'si', 'claro', 'dale', 'hi', 'hello', 'hey', 'hola', 'continue', 'continue on whatsapp']);
const RESCHEDULE = /\b(reschedule|other times?|another (time|day)|different (time|day)|neither|none|not those|can ?t make it|cannot make it|change (the )?(time|day)|move (the |our )?(call|meeting)|ninguno|ninguna|otro horario|otra hora|otro dia|no puedo)\b/;

/** The option a reply picks: its number (1, "2.", "#3", "option 4") or its
 *  exact wording. Anything else is not an answer. */
export function choiceOf(text: string, options: string[]): number | null {
  const n = norm(text);
  const m = /^(?:option |number |no |#)?([1-9])$/.exec(n);
  if (m) {
    const i = Number(m[1]) - 1;
    return i < options.length ? i : null;
  }
  const i = options.findIndex((o) => norm(o) === n);
  return i >= 0 ? i : null;
}

export const isReschedule = (text: string) => RESCHEDULE.test(norm(text));
export const isYes = (text: string) => YES.has(norm(text));

export type Decision =
  | { kind: 'ask'; index: number; answer?: { key: string; value: string }; reason: string }
  | { kind: 'offer'; answer: { key: string; value: string }; reason: string }
  | { kind: 'book'; choice: number; reason: string }
  | { kind: 'reoffer'; reason: string }
  | { kind: 'owner'; reason: string }
  | { kind: 'ignore' };

export interface Machine { state: QState; questionIndex: number; stalledFrom: QState | null; offersMade: number }

/** What a reply does. A stalled conversation answers as the step it
 *  stalled in; opted_out never moves on a reply (they opt back in on the
 *  website, not here). */
export function decide(m: Machine, text: string): Decision {
  const st = m.state === 'stalled' ? m.stalledFrom ?? 'invited' : m.state;
  switch (st) {
    case 'invited':
      return isYes(text) ? { kind: 'ask', index: 0, reason: 'Said yes to the questions' } : { kind: 'owner', reason: 'Unexpected reply to the invitation' };
    case 'qualifying': {
      const q = SCRIPT[m.questionIndex];
      const i = q ? choiceOf(text, q.options) : null;
      if (i === null || !q) return { kind: 'owner', reason: `Unexpected answer to question ${m.questionIndex + 1}` };
      const answer = { key: q.key, value: q.options[i] };
      return m.questionIndex + 1 < SCRIPT.length
        ? { kind: 'ask', index: m.questionIndex + 1, answer, reason: `Answered question ${m.questionIndex + 1}` }
        : { kind: 'offer', answer, reason: `Answered question ${m.questionIndex + 1}` };
    }
    case 'offering': {
      const i = choiceOf(text, ['1', '2']);
      if (i !== null) return { kind: 'book', choice: i, reason: `Picked time ${i + 1}` };
      if (isReschedule(text) || norm(text) === '3') {
        return m.offersMade >= MAX_OFFERS ? { kind: 'owner', reason: 'Asked for other times again' } : { kind: 'reoffer', reason: 'Asked for other times' };
      }
      return { kind: 'owner', reason: 'Unexpected reply to the offered times' };
    }
    case 'booked':
    case 'handed_off':
      return isReschedule(text) ? { kind: 'owner', reason: 'Asked to reschedule the call' } : { kind: 'ignore' };
    default:
      return { kind: 'ignore' };
  }
}

// ── Rows ─────────────────────────────────────────────────────────────────

interface QRow {
  id: string; organization_id: string; lead_id: string; thread_id: string; script_version: string; state: QState; question_index: number;
  answers: Record<string, string>; mode: 'approve' | 'auto'; needs_owner: string | null; stalled_from: QState | null;
  client_id: string | null; engagement_id: string | null; project_draft: Record<string, unknown> | null; offer_id: string | null;
  offers_made: number; appointment_id: string | null; nudged_at: Date | null; version: number; last_transition_at: Date;
}

interface Settings { organization_id: string; enabled: boolean; mode: 'approve' | 'auto'; invite_template: string | null; nudge_template: string | null; template_language: string; organizer_membership_id: string | null }

const DEFAULT_SETTINGS = (orgId: string): Settings => ({ organization_id: orgId, enabled: false, mode: 'approve', invite_template: null, nudge_template: null, template_language: 'en_US', organizer_membership_id: null });

async function settingsOf(q: Queryable, orgId: string): Promise<Settings> {
  return (await one<Settings>(q, `select * from ops.qualification_settings where organization_id=$1`, [orgId])) ?? DEFAULT_SETTINGS(orgId);
}

interface LeadRow { id: string; organization_id: string; status: string; duplicate_of: string | null; business_name: string; contact_name: string | null; contact_phone: string | null; client_id: string | null; contact_id: string | null; engagement_id: string | null; is_demo: boolean }

async function leadOf(q: Queryable, orgId: string, leadId: string): Promise<LeadRow> {
  const l = await one<LeadRow>(q, `select id, organization_id, status, duplicate_of, business_name, contact_name, contact_phone, client_id, contact_id, engagement_id, is_demo from ops.leads where id=$1 and organization_id=$2`, [leadId, orgId]);
  if (!l) throw notFound('lead');
  return l;
}

const firstName = (l: Pick<LeadRow, 'contact_name'>) => (l.contact_name?.trim().split(/\s+/)[0] || 'there').slice(0, 40);

/** The person who hosts the call: the configured organizer, else the
 *  longest-standing active owner. */
async function organizerFor(q: Queryable, s: Settings): Promise<string> {
  if (s.organizer_membership_id) {
    const m = await one<{ id: string }>(q, `select id from ops.memberships where id=$1 and organization_id=$2 and status='active' and role in ('owner','manager','staff')`, [s.organizer_membership_id, s.organization_id]);
    if (m) return m.id;
  }
  const o = await one<{ id: string }>(q, `select id from ops.memberships where organization_id=$1 and role='owner' and status='active' order by created_at limit 1`, [s.organization_id]);
  if (!o) throw conflict('no_owner', 'There is no active owner to host the call.');
  return o.id;
}

class VersionConflict extends ApiError {
  constructor() { super(409, 'changed', 'This conversation moved on meanwhile. Reload and try again.'); }
}

// ── Scripted messages ────────────────────────────────────────────────────

type Outbound = { text: string; tag: string } | { template: 'invite' | 'nudge'; tag: string };
interface Sent { deliveryId: string | null; blocked: string | null }

const SYSTEM_ID = '00000000-0000-0000-0000-000000000000';

/** Draft (approve mode) or queue (auto mode) one scripted WhatsApp
 *  message. The DEV-053 gate decides what may go: without consent, with
 *  the window closed for text, or with no approved template, nothing is
 *  drafted and the reason comes back for the owner. */
async function scripted(c: Tx, ctx: Ctx, q: QRow, version: number, out: Outbound): Promise<Sent> {
  const lead = await leadOf(c, q.organization_id, q.lead_id);
  const t = (await one<{ id: string; phone_e164: string; window_expires_at: Date | null }>(c, `select id, phone_e164, window_expires_at from ops.message_threads where id=$1`, [q.thread_id]))!;
  const perm = await whatsappPermission(c, q.organization_id, t.phone_e164);
  if (!perm.allowed) return { deliveryId: null, blocked: perm.reason ?? 'No WhatsApp consent.' };
  let payload: { subject: string; text: string; whatsapp: { template?: { name: string; language: string; params: string[] }; text?: string } };
  if ('text' in out) {
    if (!t.window_expires_at || t.window_expires_at <= ctx.now()) return { deliveryId: null, blocked: 'More than 24 hours since their last message: only an approved template can be sent.' };
    payload = { subject: 'WhatsApp qualification', text: out.text, whatsapp: { text: out.text } };
  } else {
    const s = await settingsOf(c, q.organization_id);
    const name = out.template === 'invite' ? s.invite_template : s.nudge_template;
    if (!name) return { deliveryId: null, blocked: `No ${out.template} template is chosen in the qualification settings.` };
    const tpl = await one<{ name: string; language: string; category: string; provider_status: string; approved_by_owner_at: Date | null; body_preview: string; param_count: number }>(c,
      `select name, language, category, provider_status, approved_by_owner_at, body_preview, param_count from ops.message_templates where organization_id=$1 and name=$2 and language=$3`, [q.organization_id, name, s.template_language]);
    if (!tpl || tpl.category !== 'utility' || tpl.provider_status !== 'approved' || !tpl.approved_by_owner_at) {
      return { deliveryId: null, blocked: `The ${out.template} template (${name}, ${s.template_language}) is not approved by both Meta and the owner.` };
    }
    if (tpl.param_count > 1) return { deliveryId: null, blocked: `The ${out.template} template takes ${tpl.param_count} values; the script fills at most one (the first name).` };
    const params = tpl.param_count === 1 ? [firstName(lead)] : [];
    payload = { subject: `WhatsApp template ${tpl.name} (${tpl.language})`, text: tpl.body_preview.replace(/\{\{1\}\}/g, params[0] ?? ''), whatsapp: { template: { name: tpl.name, language: tpl.language, params } } };
  }
  const hash = contentHash(payload);
  const key = `qual:${q.id}:v${version}:${out.tag}`;
  const existing = await one<{ id: string }>(c, `select id from ops.deliveries where organization_id=$1 and idempotency_key=$2`, [q.organization_id, key]);
  if (existing) return { deliveryId: existing.id, blocked: null };
  const linked = lead.client_id && lead.contact_id;
  const d = (await one<{ id: string }>(c,
    `insert into ops.deliveries (organization_id, client_id, engagement_id, kind, channel, contact_id, lead_id, thread_id, subject_type, subject_id, payload, payload_hash, idempotency_key, created_by, created_by_kind)
     values ($1,$2,$3,'outreach','whatsapp',$4,$5,$6,'lead_qualification',$7,$8,$9,$10,$11,'system') returning id`,
    [q.organization_id, linked ? lead.client_id : null, linked ? lead.engagement_id : null, linked ? lead.contact_id : null, lead.id, t.id, q.id,
      JSON.stringify(payload), hash, key, SYSTEM_ID]))!;
  await audit(c, ctx, { action: 'delivery.draft', subjectType: 'delivery', subjectId: d.id, outcome: 'succeeded', organizationId: q.organization_id, metadata: { channel: 'whatsapp', via: 'qualification', step: out.tag, mode: q.mode } });
  if (q.mode === 'auto') {
    // D-15 auto mode: the fixed script's own words queue without a click,
    // still behind the WhatsApp flag; executeWhatsapp re-runs the gate.
    const blockedBy = ctx.cfg.flags.whatsapp ? null : 'WhatsApp sending is off (OPS_FLAG_WHATSAPP).';
    const appr = (await one<{ id: string }>(c,
      `insert into ops.approvals (organization_id, kind, subject_type, subject_id, subject_hash, status, requested_by_kind, decided_at, reason)
       values ($1,'outreach_send','delivery',$2,$3,'approved','system',now(),'Fixed qualification script, auto mode (D-15)') returning id`,
      [q.organization_id, d.id, hash]))!;
    await c.query(`update ops.deliveries set status=$2, approval_id=$3, queued_at=case when $2='queued' then now() end, last_error=$4, version=version+1 where id=$1`,
      [d.id, blockedBy ? 'approved' : 'queued', appr.id, blockedBy]);
    if (!blockedBy) await enqueue(c, { organizationId: q.organization_id, kind: 'delivery.send', dedupeKey: `delivery:${d.id}`, payload: { deliveryId: d.id }, correlationId: ctx.correlationId });
  }
  return { deliveryId: d.id, blocked: null };
}

// ── Committing a transition ──────────────────────────────────────────────

interface Change {
  state?: QState;
  questionIndex?: number;
  answers?: Record<string, string>;
  needsOwner?: string | null;
  stalledFrom?: QState | null;
  clientId?: string | null;
  engagementId?: string | null;
  draft?: Record<string, unknown>;
  noteBody?: string;
  offerId?: string | null;
  offersMade?: number;
  appointmentId?: string | null;
  nudged?: boolean;
  message?: Outbound;
  timer?: 'nudge' | 'stall' | null;
  notify?: 'handoff' | 'needs_owner';
  reason: string;
}

interface Trigger { cause: 'reply' | 'owner' | 'timer' | 'system'; inboundId?: string | null; actor?: string | null }

/** Apply one transition under the row lock. A version mismatch means
 *  another transition won the race: the caller retries on fresh state. */
async function commit(ctx: Ctx, q: QRow, ch: Change, trig: Trigger): Promise<QRow & { blocked: string | null; deliveryId: string | null }> {
  return tx(ctx.db, async (c) => {
    const cur = await one<QRow>(c, `select * from ops.lead_qualifications where id=$1 for update`, [q.id]);
    if (!cur || cur.version !== q.version) throw new VersionConflict();
    if (cur.state === 'opted_out') throw conflict('opted_out', 'They opted out: the script has stopped.');
    const version = cur.version + 1;
    let to: QState = ch.state ?? cur.state;
    let needsOwner = ch.needsOwner === undefined ? (to === cur.state ? cur.needs_owner : null) : ch.needsOwner;
    let sent: Sent = { deliveryId: null, blocked: null };
    const next: QRow = { ...cur, state: to, version };
    if (ch.message) {
      sent = await scripted(c, ctx, { ...next, mode: cur.mode }, version, ch.message);
      if (sent.blocked) needsOwner = `Could not send the next message: ${sent.blocked}`.slice(0, 300);
    }
    const stalledFrom = to === 'stalled' ? (ch.stalledFrom ?? cur.stalled_from ?? (WAITING.includes(cur.state) ? cur.state : 'invited')) : null;
    const updated = (await one<QRow>(c,
      `update ops.lead_qualifications set state=$2, question_index=$3, answers=$4, needs_owner=$5, stalled_from=$6, client_id=$7, engagement_id=$8,
              project_draft=coalesce($9, project_draft), offer_id=$10, offers_made=$11, appointment_id=$12, nudged_at=case when $13 then now() else nudged_at end,
              version=$14, last_transition_at=now()
        where id=$1 returning *`,
      [cur.id, to, ch.questionIndex ?? cur.question_index, JSON.stringify(ch.answers ?? cur.answers), needsOwner, stalledFrom,
        ch.clientId === undefined ? cur.client_id : ch.clientId, ch.engagementId === undefined ? cur.engagement_id : ch.engagementId,
        ch.draft ? JSON.stringify(ch.draft) : null, ch.offerId === undefined ? cur.offer_id : ch.offerId, ch.offersMade ?? cur.offers_made,
        ch.appointmentId === undefined ? cur.appointment_id : ch.appointmentId, Boolean(ch.nudged), version]))!;
    to = updated.state;
    const reason = (needsOwner && needsOwner !== cur.needs_owner ? `${ch.reason}; waiting for the owner: ${needsOwner}` : ch.reason).slice(0, 300);
    await c.query(
      `insert into ops.qualification_transitions (organization_id, qualification_id, from_state, to_state, question_index, cause, reason, inbound_message_id, delivery_id, actor)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [cur.organization_id, cur.id, cur.state, to, updated.question_index, trig.cause, reason, trig.inboundId ?? null, sent.deliveryId, trig.actor ?? null]);
    if (ch.noteBody && !cur.project_draft && updated.engagement_id && updated.client_id) {
      const author = await organizerFor(c, await settingsOf(c, cur.organization_id));
      await c.query(`insert into ops.notes (organization_id, client_id, engagement_id, author_membership_id, body) values ($1,$2,$3,$4,$5)`,
        [cur.organization_id, updated.client_id, updated.engagement_id, author, ch.noteBody.slice(0, 10000)]);
    }
    if (ch.timer && !sent.blocked) {
      const after = ch.timer === 'nudge' ? NUDGE_AFTER_MS : STALL_AFTER_MS;
      await enqueue(c, { organizationId: cur.organization_id, kind: 'qualification.timer', dedupeKey: `qual:${cur.id}:v${version}:${ch.timer}`, payload: { qualificationId: cur.id, version, step: ch.timer },
        correlationId: ctx.correlationId, runAfter: new Date(ctx.now().getTime() + after), maxAttempts: 5 });
    }
    const notify = ch.notify ?? (needsOwner && needsOwner !== cur.needs_owner ? 'needs_owner' : undefined);
    if (notify) {
      await enqueue(c, { organizationId: cur.organization_id, kind: 'qualification.notify_owner', dedupeKey: `qual:${cur.id}:v${version}:notify`, payload: { qualificationId: cur.id, reason: notify }, correlationId: ctx.correlationId, maxAttempts: 5 });
    }
    if (to !== cur.state) {
      await emitEvent(c, { organizationId: cur.organization_id, name: `qualification.${to}`, dedupeKey: `qual:${cur.id}:v${version}`, engagementId: updated.engagement_id, clientId: updated.client_id, props: { cause: trig.cause, mode: cur.mode } });
    }
    await audit(c, ctx, { action: 'qualification.transition', subjectType: 'lead_qualification', subjectId: cur.id, outcome: 'succeeded', organizationId: cur.organization_id,
      metadata: { from: cur.state, to, cause: trig.cause, question: updated.question_index, needs_owner: Boolean(needsOwner) } });
    return { ...updated, blocked: sent.blocked, deliveryId: sent.deliveryId };
  });
}

// ── Steps that call out (calendar, analyzer) before committing ───────────

/** The lead becomes a company with an open engagement (idempotent), so
 *  the call can be booked on it. */
async function ensureEngagement(ctx: Ctx, q: QRow): Promise<{ clientId: string; engagementId: string; contactId: string | null }> {
  return tx(ctx.db, async (c) => {
    const s = await settingsOf(c, q.organization_id);
    const organizer = await organizerFor(c, s);
    const r = await convertLeadTx(c, ctx, { organizationId: q.organization_id, actingMembershipId: organizer, checkAccess: false }, q.lead_id);
    await c.query(`update ops.lead_qualifications set client_id=$2, engagement_id=$3 where id=$1`, [q.id, r.clientId, r.engagementId]);
    return { clientId: r.clientId, engagementId: r.engagementId, contactId: r.contactId ?? null };
  });
}

/** The draft project summary: the script's answers and the quiz result,
 *  plus the Analyzer's summary when it answers (it is optional). */
async function projectDraft(ctx: Ctx, q: QRow, answers: Record<string, string>) {
  const lead = await leadOf(ctx.db, q.organization_id, q.lead_id);
  const quiz = await one<{ segment: string; bottleneck: string; next_step: string }>(ctx.db,
    `select segment, bottleneck, next_step from ops.intake_sessions where lead_id=$1 order by completed_at desc limit 1`, [lead.duplicate_of ?? lead.id]);
  let analysis: { summary: string; signals: string[] } | null = null;
  try {
    analysis = await ctx.providers.analyzer.analyze({ ...answers, ...(quiz ? { quiz_segment: quiz.segment, quiz_bottleneck: quiz.bottleneck } : {}) });
  } catch {
    analysis = null;
  }
  const lines = SCRIPT.map((s) => `- ${s.prompt.replace(/^Question \d of \d: /, '')} ${answers[s.key] ?? '(no answer)'}`);
  const summary = `${lead.business_name}: ${answers.goal ?? 'goal not given'}. Budget: ${answers.budget ?? 'not given'}.${quiz ? ` Quiz bottleneck: ${quiz.bottleneck}.` : ''}`;
  const draft = { script_version: q.script_version, summary, answers, quiz: quiz ?? null, analysis, status: 'draft' };
  const note = [
    'Draft project summary from the WhatsApp qualification (not reviewed yet):',
    summary,
    ...lines,
    ...(analysis ? ['', `Analyzer: ${analysis.summary}`] : []),
  ].join('\n');
  return { draft, note };
}

/** Offer two freshly checked times on the engagement. */
async function offer(ctx: Ctx, q: QRow, engagementId: string): Promise<{ offerId: string; minutes: number; labels: string[] } | { error: string }> {
  const s = await settingsOf(ctx.db, q.organization_id);
  const organizer = await organizerFor(ctx.db, s);
  if (q.offer_id) await ctx.db.query(`update ops.slot_holds set status='released', updated_at=now() where organization_id=$1 and offer_id=$2 and status='held'`, [q.organization_id, q.offer_id]);
  try {
    const o = await offerSlots(ctx, { organizationId: q.organization_id, engagementId, organizer, createdBy: organizer });
    const t = await one<{ timezone: string | null }>(ctx.db, `select timezone from ops.message_threads where id=$1`, [q.thread_id]);
    const tz = t?.timezone ?? ctx.cfg.scheduling.timezone;
    return { offerId: o.offerId, minutes: o.minutes, labels: o.holds.map((h) => label(new Date(h.startsAt), tz)) };
  } catch (err) {
    return { error: err instanceof ApiError ? err.message : 'The calendar could not be checked.' };
  }
}

async function offerAndCommit(ctx: Ctx, q: QRow, trig: Trigger, base: Partial<Change> & { reason: string }, again: string | null) {
  const eng = q.engagement_id ? { engagementId: q.engagement_id, clientId: q.client_id } : await ensureEngagement(ctx, q);
  const o = await offer(ctx, q, eng.engagementId);
  if ('error' in o) {
    return commit(ctx, q, { ...base, state: 'offering', questionIndex: SCRIPT.length, clientId: eng.clientId, engagementId: eng.engagementId, offerId: null,
      needsOwner: `Could not offer times: ${o.error}`.slice(0, 300) }, trig);
  }
  try {
    return await commit(ctx, q, { ...base, state: 'offering', questionIndex: SCRIPT.length, clientId: eng.clientId, engagementId: eng.engagementId,
      offerId: o.offerId, offersMade: q.offers_made + 1, message: { text: COPY.offer(o.minutes, o.labels, again), tag: `offer${q.offers_made + 1}` }, timer: 'nudge', needsOwner: null }, trig);
  } catch (err) {
    await ctx.db.query(`update ops.slot_holds set status='released', updated_at=now() where offer_id=$1 and status='held'`, [o.offerId]);
    throw err;
  }
}

/** Act on a decision. Owner-facing errors are ApiErrors; a VersionConflict
 *  is retried by the job. */
async function act(ctx: Ctx, q: QRow, d: Decision, trig: Trigger) {
  const lead = await leadOf(ctx.db, q.organization_id, q.lead_id);
  switch (d.kind) {
    case 'ignore':
      return q;
    case 'owner':
      return commit(ctx, q, { state: q.state === 'stalled' ? q.stalled_from! : q.state, needsOwner: d.reason, reason: d.reason }, trig);
    case 'ask': {
      const answers = d.answer ? { ...q.answers, [d.answer.key]: d.answer.value } : q.answers;
      const text = d.index === 0 && (q.state === 'invited' || q.stalled_from === 'invited') ? `${COPY.intro(firstName(lead))}\n\n${COPY.question(0)}` : COPY.question(d.index);
      return commit(ctx, q, { state: 'qualifying', questionIndex: d.index, answers, needsOwner: null, message: { text, tag: `q${d.index + 1}` }, timer: 'nudge', reason: d.reason }, trig);
    }
    case 'offer': {
      const answers = { ...q.answers, [d.answer.key]: d.answer.value };
      const { draft, note } = await projectDraft(ctx, q, answers);
      return offerAndCommit(ctx, q, trig, { answers, draft, noteBody: note, reason: `${d.reason}; engagement draft ready` }, null);
    }
    case 'reoffer':
      return offerAndCommit(ctx, q, trig, { reason: d.reason }, 'No problem, here are other times.');
    case 'book': {
      const holds = q.offer_id ? await many<{ id: string }>(ctx.db, `select id from ops.slot_holds where organization_id=$1 and offer_id=$2 order by starts_at`, [q.organization_id, q.offer_id]) : [];
      const hold = holds[d.choice];
      if (!hold) return commit(ctx, q, { state: 'offering', needsOwner: 'Picked a time that was not offered', reason: d.reason }, trig);
      let booked: { appointmentId: string };
      try {
        booked = await bookHoldForOrg(ctx, q.organization_id, hold.id, { contactId: lead.contact_id, idempotencyKey: `qual:${q.id}:book:${hold.id}` });
      } catch (err) {
        if (err instanceof ApiError && (err.code === 'hold_expired' || err.code === 'slot_taken')) {
          if (q.offers_made >= MAX_OFFERS) return commit(ctx, q, { state: 'offering', needsOwner: 'The picked time was taken and the offer limit is reached', reason: d.reason }, trig);
          return offerAndCommit(ctx, q, trig, { reason: `${d.reason}, but it was no longer free` }, 'Sorry, that time was just taken. Here are fresh ones.');
        }
        throw err; // calendar did not answer: the job retries
      }
      const r = await commit(ctx, q, { state: 'booked', appointmentId: booked.appointmentId, needsOwner: null, reason: d.reason }, trig);
      await afterBooking(ctx, q.id);
      return r;
    }
  }
}

/** Once the appointment is on the calendar (or confirmed in the CRM with
 *  OPS_FLAG_CALENDAR off): the close message, then the handoff. While the
 *  calendar job is still reserving, a job looks again shortly. */
export async function afterBooking(ctx: Ctx, qualificationId: string, fromJob = false): Promise<'handed_off' | 'waiting' | 'reoffered' | 'noop'> {
  const q = await one<QRow>(ctx.db, `select * from ops.lead_qualifications where id=$1`, [qualificationId]);
  if (!q || q.state !== 'booked' || !q.appointment_id) return 'noop';
  const a = (await one<{ status: string; starts_at: Date; conference_url: string | null; timezone: string }>(ctx.db, `select status, starts_at, conference_url, timezone from ops.appointments where id=$1`, [q.appointment_id]))!;
  if (a.status === 'reserved' || a.status === 'requested') {
    // From the job itself: the job retries (with backoff) until it holds.
    if (fromJob) return 'waiting';
    await enqueue(ctx.db, { organizationId: q.organization_id, kind: 'qualification.after_booking', dedupeKey: `qual:${q.id}:v${q.version}:after_booking`, payload: { qualificationId: q.id, version: q.version },
      correlationId: ctx.correlationId, runAfter: new Date(Date.now() + 20_000), maxAttempts: 10 });
    return 'waiting';
  }
  if (a.status !== 'confirmed') {
    if (q.offers_made >= MAX_OFFERS) {
      await commit(ctx, q, { state: 'offering', appointmentId: null, needsOwner: `The booking ${a.status === 'failed' ? 'failed on the calendar' : 'was cancelled'} and the offer limit is reached`, reason: 'Booking did not hold' }, { cause: 'system' });
      return 'noop';
    }
    await offerAndCommit(ctx, q, { cause: 'system' }, { appointmentId: null, reason: `Booking ${a.status === 'failed' ? 'failed on the calendar' : 'was cancelled'}` }, 'Sorry, that time could not be booked after all. Here are fresh ones.');
    return 'reoffered';
  }
  const lead = await leadOf(ctx.db, q.organization_id, q.lead_id);
  const t = await one<{ timezone: string | null }>(ctx.db, `select timezone from ops.message_threads where id=$1`, [q.thread_id]);
  await commit(ctx, q, { state: 'handed_off', message: { text: COPY.close(firstName(lead), label(a.starts_at, t?.timezone ?? a.timezone), a.conference_url), tag: 'close' }, notify: 'handoff',
    reason: 'Close message drafted; handed off to the owner' }, { cause: 'system' });
  return 'handed_off';
}

// ── Starting ─────────────────────────────────────────────────────────────

async function eligibleLead(c: Queryable, orgId: string, leadId: string) {
  const raw = await leadOf(c, orgId, leadId);
  const lead = raw.duplicate_of ? await leadOf(c, orgId, raw.duplicate_of) : raw;
  if (lead.is_demo) throw conflict('practice', 'Practice leads never get WhatsApp messages.');
  if (!lead.contact_phone || !/^\+[1-9][0-9]{7,14}$/.test(lead.contact_phone)) throw conflict('no_phone', 'This lead has no WhatsApp number in international format.');
  const perm = await whatsappPermission(c, orgId, lead.contact_phone);
  if (!perm.allowed) throw conflict('no_consent', perm.reason ?? 'No WhatsApp consent.');
  return lead;
}

/** Start the script for a lead: the invitation template (or, when they
 *  wrote first, the first question as a reply inside the window). */
async function start(ctx: Ctx, orgId: string, leadId: string, how: { by: string | null; theyWroteFirst?: boolean; inboundId?: string; cause: Trigger['cause'] }) {
  const s = await settingsOf(ctx.db, orgId);
  const q = await tx(ctx.db, async (c) => {
    const lead = await eligibleLead(c, orgId, leadId);
    const existing = await one<QRow>(c, `select * from ops.lead_qualifications where organization_id=$1 and lead_id=$2`, [orgId, lead.id]);
    if (existing) return { row: existing, created: false };
    const t = await ensureThread(c, orgId, lead.contact_phone!, ctx.providers.whatsapp.kind, lead.id);
    const row = (await one<QRow>(c,
      `insert into ops.lead_qualifications (organization_id, lead_id, thread_id, script_version, state, mode, started_by) values ($1,$2,$3,$4,'invited',$5,$6) returning *`,
      [orgId, lead.id, t.id, SCRIPT_VERSION, s.mode, how.by]))!;
    await c.query(`insert into ops.qualification_transitions (organization_id, qualification_id, from_state, to_state, question_index, cause, reason, actor) values ($1,$2,'invited','invited',0,$3,$4,$5)`,
      [orgId, row.id, how.cause, how.by ? 'Started by the team' : how.theyWroteFirst ? 'They wrote first after the quiz' : 'Quiz lead with WhatsApp consent', how.by]);
    await audit(c, ctx, { action: 'qualification.start', subjectType: 'lead_qualification', subjectId: row.id, outcome: 'succeeded', organizationId: orgId, metadata: { mode: s.mode, script: SCRIPT_VERSION } });
    return { row, created: true };
  });
  if (!q.created) return q.row;
  const trig: Trigger = { cause: how.cause, actor: how.by, inboundId: how.inboundId ?? null };
  if (how.theyWroteFirst) return act(ctx, q.row, { kind: 'ask', index: 0, reason: 'They wrote first: first question' }, trig);
  return commit(ctx, q.row, { message: { template: 'invite', tag: 'invite' }, timer: 'nudge', reason: 'Invitation drafted' }, trig);
}

/** Outbox: a quiz lead with WhatsApp consent, while the script is enabled
 *  (queued by quizIntake). "Just exploring" leads are not pushed to a call. */
export async function autoStart(ctx: Ctx, orgId: string, leadId: string) {
  const s = await settingsOf(ctx.db, orgId);
  if (!s.enabled) return 'disabled';
  const quiz = await one<{ next_step: string }>(ctx.db, `select next_step from ops.intake_sessions where lead_id=$1 order by completed_at desc limit 1`, [leadId]);
  if (quiz?.next_step === 'email') return 'exploring';
  try {
    await start(ctx, orgId, leadId, { by: null, cause: 'system' });
    return 'started';
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) return err.code;
    throw err;
  }
}

// ── Inbound replies and timers (outbox jobs) ─────────────────────────────

export async function onInbound(ctx: Ctx, orgId: string, threadId: string, inboundId: string): Promise<string> {
  const m = await one<{ body: string | null; intent: string; message_type: string }>(ctx.db, `select body, intent, message_type from ops.inbound_messages where id=$1 and organization_id=$2`, [inboundId, orgId]);
  if (!m || m.intent === 'opt_out') return 'noop';
  const q = await one<QRow>(ctx.db, `select * from ops.lead_qualifications where organization_id=$1 and thread_id=$2`, [orgId, threadId]);
  if (!q) {
    // "Continue on WhatsApp": a consenting quiz lead wrote first.
    const s = await settingsOf(ctx.db, orgId);
    const t = await one<{ lead_id: string | null }>(ctx.db, `select lead_id from ops.message_threads where id=$1`, [threadId]);
    if (!s.enabled || !t?.lead_id) return 'noop';
    const quiz = await one<{ next_step: string }>(ctx.db, `select next_step from ops.intake_sessions where lead_id=$1 order by completed_at desc limit 1`, [t.lead_id]);
    if (!quiz) return 'noop';
    try {
      await start(ctx, orgId, t.lead_id, { by: null, theyWroteFirst: true, inboundId, cause: 'reply' });
      return 'started';
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) return err.code;
      throw err;
    }
  }
  if (q.state === 'opted_out') return 'noop';
  const d = m.body === null ? ({ kind: 'owner', reason: `Sent a ${m.message_type} message the script cannot read` } as Decision) : decide({ state: q.state, questionIndex: q.question_index, stalledFrom: q.stalled_from, offersMade: q.offers_made }, m.body);
  await act(ctx, q, d, { cause: 'reply', inboundId });
  return d.kind;
}

export async function onTimer(ctx: Ctx, qualificationId: string, version: number, step: 'nudge' | 'stall'): Promise<string> {
  const q = await one<QRow>(ctx.db, `select * from ops.lead_qualifications where id=$1`, [qualificationId]);
  if (!q || q.version !== version || !WAITING.includes(q.state)) return 'noop';
  if (step === 'nudge') {
    if (q.needs_owner) return 'noop'; // the owner is handling it
    if (q.nudged_at && ctx.now().getTime() - q.nudged_at.getTime() < NUDGE_AFTER_MS) return 'noop';
    const t = (await one<{ window_expires_at: Date | null }>(ctx.db, `select window_expires_at from ops.message_threads where id=$1`, [q.thread_id]))!;
    const open = t.window_expires_at && t.window_expires_at > ctx.now();
    await commit(ctx, q, { nudged: true, message: open ? { text: COPY.nudge, tag: 'nudge' } : { template: 'nudge', tag: 'nudge' }, timer: 'stall', reason: 'No reply in 24 hours: one nudge' }, { cause: 'timer' });
    return 'nudged';
  }
  await commit(ctx, q, { state: 'stalled', stalledFrom: q.state, reason: 'No reply after the nudge' }, { cause: 'timer' });
  return 'stalled';
}

/** Outbox: email the owners about a handoff or a conversation that waits
 *  for them. Business name and answers only; contact details stay in ops.
 *  With OPS_FLAG_EMAIL off nothing is sent (the flag shows in the lead). */
export async function notifyOwner(db: Db, cfg: OpsConfig, providers: Providers, orgId: string, qualificationId: string, reason: 'handoff' | 'needs_owner', correlationId: string): Promise<'sent' | 'skipped' | 'noop'> {
  const q = await one<QRow & { business_name: string; starts_at: Date | null; timezone: string | null }>(db,
    `select q.*, l.business_name, a.starts_at, a.timezone from ops.lead_qualifications q join ops.leads l on l.id=q.lead_id left join ops.appointments a on a.id=q.appointment_id where q.id=$1 and q.organization_id=$2`, [qualificationId, orgId]);
  if (!q) return 'noop';
  const ctx = { principal: { kind: 'system' as const, organizationId: orgId, reason: 'qualification.notify_owner' }, correlationId };
  if (!cfg.flags.email) {
    await audit(db, ctx, { action: 'qualification.notify_owner', subjectType: 'lead_qualification', subjectId: q.id, outcome: 'denied', organizationId: orgId, metadata: { reason: 'email_off', kind: reason } });
    return 'skipped';
  }
  const owners = await many<{ id: string; email: string }>(db, `select id, email from ops.memberships where organization_id=$1 and role='owner' and status='active' order by created_at`, [orgId]);
  const answers = SCRIPT.map((s) => `- ${s.prompt.replace(/^Question \d of \d: /, '')} ${q.answers[s.key] ?? '(no answer yet)'}`);
  const subject = reason === 'handoff' ? `Call booked: ${q.business_name}` : `Needs you: ${q.business_name}`;
  const text = [
    reason === 'handoff'
      ? `${q.business_name} answered the questions and booked a call${q.starts_at ? ` for ${label(q.starts_at, q.timezone ?? cfg.scheduling.timezone)}` : ''}. It is yours from here.`
      : `The WhatsApp script for ${q.business_name} is waiting for you: ${q.needs_owner ?? 'see the lead'}.`,
    '',
    ...answers,
    '',
    `Open the lead inbox: ${cfg.publicOrigin}/app/outreach/leads`,
  ].join('\n');
  for (const o of owners) await providers.email.send({ to: o.email, subject, text, idempotencyKey: `qual:${q.id}:v${q.version}:notify:${reason}:${o.id}` });
  await audit(db, ctx, { action: 'qualification.notify_owner', subjectType: 'lead_qualification', subjectId: q.id, outcome: 'succeeded', organizationId: orgId, metadata: { kind: reason, recipients: owners.length } });
  return 'sent';
}

/** Last attempt of a reply or timer job failed: hand it to the owner. */
export async function giveUp(ctx: Ctx, qualificationId: string | null, threadId: string | null, why: string) {
  const q = qualificationId
    ? await one<QRow>(ctx.db, `select * from ops.lead_qualifications where id=$1`, [qualificationId])
    : await one<QRow>(ctx.db, `select * from ops.lead_qualifications where thread_id=$1`, [threadId]);
  if (!q || q.state === 'opted_out') return;
  await commit(ctx, q, { needsOwner: `Could not process the conversation: ${why}`.slice(0, 300), reason: 'Script error' }, { cause: 'system' }).catch(() => undefined);
}

// ── Owner and manager actions ────────────────────────────────────────────

async function rowForLead(ctx: Ctx, leadId: string): Promise<QRow> {
  const m = requireRole(ctx, 'owner', 'manager');
  const lead = await leadOf(ctx.db, m.organizationId, leadId);
  const q = await one<QRow>(ctx.db, `select * from ops.lead_qualifications where organization_id=$1 and lead_id=$2`, [m.organizationId, lead.duplicate_of ?? lead.id]);
  if (!q) throw notFound('qualification');
  return q;
}

const ownerTrig = (ctx: Ctx): Trigger => ({ cause: 'owner', actor: ctx.principal.kind === 'user' ? ctx.principal.membership?.id ?? null : null });

export async function startForLead(ctx: Ctx, leadId: string) {
  const m = requireRole(ctx, 'owner', 'manager');
  await start(ctx, m.organizationId, leadId, { by: m.id, cause: 'owner' });
  return qualificationView(ctx, leadId);
}

/** The owner records an answer they got another way (or read from an
 *  unexpected reply): the script continues as if they had replied. */
export async function recordAnswer(ctx: Ctx, leadId: string, i: { questionIndex: number; choice: number }) {
  const q = await rowForLead(ctx, leadId);
  const st = q.state === 'stalled' ? q.stalled_from : q.state;
  if (st !== 'qualifying' || q.question_index !== i.questionIndex) throw conflict('bad_state', 'That question is not the one waiting for an answer.');
  const opt = SCRIPT[i.questionIndex]?.options[i.choice];
  if (!opt) throw invalid('Pick one of the listed answers.');
  await act(ctx, q, decide({ state: q.state, questionIndex: q.question_index, stalledFrom: q.stalled_from, offersMade: 0 }, String(i.choice + 1)), ownerTrig(ctx));
  return qualificationView(ctx, leadId);
}

/** Fresh times: after "other times", a reschedule request, or a booking
 *  that has to move (the meeting is cancelled first). */
export async function reofferForLead(ctx: Ctx, leadId: string) {
  const q = await rowForLead(ctx, leadId);
  if (!['offering', 'booked', 'handed_off'].includes(q.state) && !(q.state === 'stalled' && q.stalled_from === 'offering')) throw conflict('bad_state', 'Times are offered once the three questions are answered.');
  if (q.appointment_id) {
    const a = await one<{ status: string }>(ctx.db, `select status from ops.appointments where id=$1`, [q.appointment_id]);
    if (a && ['requested', 'reserved', 'confirmed'].includes(a.status)) await cancelAppointment(ctx, q.appointment_id, 'rescheduled');
  }
  const fresh = (await one<QRow>(ctx.db, `select * from ops.lead_qualifications where id=$1`, [q.id]))!;
  await offerAndCommit(ctx, { ...fresh, offers_made: 0 }, ownerTrig(ctx), { appointmentId: null, reason: 'The team offered new times' }, 'Here are new times for our call.');
  return qualificationView(ctx, leadId);
}

/** A stalled conversation picks up where it stopped, with one message
 *  (the nudge template once the window has closed). */
export async function resumeForLead(ctx: Ctx, leadId: string) {
  const q = await rowForLead(ctx, leadId);
  if (q.state !== 'stalled') throw conflict('bad_state', 'Only a stalled conversation can be resumed.');
  const t = (await one<{ window_expires_at: Date | null }>(ctx.db, `select window_expires_at from ops.message_threads where id=$1`, [q.thread_id]))!;
  const open = t.window_expires_at && t.window_expires_at > ctx.now();
  const from = q.stalled_from!;
  if (open && from === 'offering') {
    await offerAndCommit(ctx, { ...q, offers_made: 0 }, ownerTrig(ctx), { reason: 'Resumed by the team' }, 'Here are times for our call.');
  } else {
    const message: Outbound = open ? { text: from === 'qualifying' ? COPY.question(q.question_index) : COPY.nudge, tag: 'resume' } : { template: from === 'invited' ? 'invite' : 'nudge', tag: 'resume' };
    await commit(ctx, q, { state: from, message, timer: 'nudge', needsOwner: null, reason: 'Resumed by the team' }, ownerTrig(ctx));
  }
  return qualificationView(ctx, leadId);
}

/** The team takes it from here without the script (no message is sent). */
export async function stopForLead(ctx: Ctx, leadId: string, reason: string) {
  const q = await rowForLead(ctx, leadId);
  if (!WAITING.includes(q.state)) throw conflict('bad_state', `The script is ${q.state.replace('_', ' ')}: there is nothing to stop.`);
  await commit(ctx, q, { state: 'stalled', stalledFrom: q.state, needsOwner: null, reason: `Stopped by the team: ${reason}` }, ownerTrig(ctx));
  return qualificationView(ctx, leadId);
}

/** The owner dealt with what the script flagged (for example, replied
 *  themselves with an approval-bound draft). */
export async function dismissForLead(ctx: Ctx, leadId: string) {
  const q = await rowForLead(ctx, leadId);
  if (!q.needs_owner) return qualificationView(ctx, leadId);
  await commit(ctx, q, { needsOwner: null, reason: 'The team handled the flag' }, ownerTrig(ctx));
  return qualificationView(ctx, leadId);
}

export async function qualificationView(ctx: Ctx, leadId: string) {
  const m = requireRole(ctx, 'owner', 'manager');
  const lead = await leadOf(ctx.db, m.organizationId, leadId);
  const primary = lead.duplicate_of ?? lead.id;
  const q = await one<QRow>(ctx.db, `select * from ops.lead_qualifications where organization_id=$1 and lead_id=$2`, [m.organizationId, primary]);
  const s = await settingsOf(ctx.db, m.organizationId);
  const base = { flagOn: ctx.cfg.flags.whatsapp, enabled: s.enabled, defaultMode: s.mode, script: SCRIPT.map((x) => ({ key: x.key, prompt: x.prompt, options: x.options })) };
  if (!q) return { ...base, qualification: null, transitions: [], offered: [] };
  const transitions = await many(ctx.db, `select from_state, to_state, question_index, cause, reason, delivery_id, at from ops.qualification_transitions where qualification_id=$1 order by at desc, id limit 100`, [q.id]);
  const tz = (await one<{ timezone: string | null }>(ctx.db, `select timezone from ops.message_threads where id=$1`, [q.thread_id]))?.timezone ?? ctx.cfg.scheduling.timezone;
  const offered = q.offer_id
    ? (await many<{ id: string; starts_at: Date; status: string; expires_at: Date }>(ctx.db, `select id, starts_at, status, expires_at from ops.slot_holds where organization_id=$1 and offer_id=$2 order by starts_at`, [m.organizationId, q.offer_id]))
      .map((h) => ({ id: h.id, label: label(h.starts_at, tz), status: h.status, expiresAt: h.expires_at }))
    : [];
  const appointment = q.appointment_id ? await one(ctx.db, `select id, status, starts_at, timezone, conference_url from ops.appointments where id=$1`, [q.appointment_id]) : null;
  return {
    ...base,
    qualification: {
      id: q.id, state: q.state, stalledFrom: q.stalled_from, mode: q.mode, questionIndex: q.question_index, answers: q.answers, needsOwner: q.needs_owner,
      clientId: q.client_id, engagementId: q.engagement_id, projectDraft: q.project_draft, offersMade: q.offers_made, nudgedAt: q.nudged_at,
      lastTransitionAt: q.last_transition_at, version: q.version, scriptVersion: q.script_version,
    },
    appointment,
    transitions,
    offered,
  };
}

// ── Settings (owner) ─────────────────────────────────────────────────────

export const AUTO_AFTER_HANDOFFS = 20;

/** Real (not practice) leads handed off in approve mode: D-15 allows auto
 *  mode only after 20 of them. */
async function approvedHandoffs(q: Queryable, orgId: string): Promise<number> {
  return (await one<{ n: number }>(q, `select count(*)::int as n from ops.lead_qualifications x join ops.leads l on l.id=x.lead_id where x.organization_id=$1 and x.mode='approve' and x.state='handed_off' and not l.is_demo`, [orgId]))!.n;
}

export async function getSettings(ctx: Ctx) {
  const m = requireRole(ctx, 'owner', 'manager');
  const s = await settingsOf(ctx.db, m.organizationId);
  const handoffs = await approvedHandoffs(ctx.db, m.organizationId);
  return {
    enabled: s.enabled, mode: s.mode, inviteTemplate: s.invite_template, nudgeTemplate: s.nudge_template, templateLanguage: s.template_language,
    organizerMembershipId: s.organizer_membership_id, flagOn: ctx.cfg.flags.whatsapp, scriptVersion: SCRIPT_VERSION,
    autoAllowed: autoRefusal(ctx.cfg, handoffs) === null, autoRefusal: autoRefusal(ctx.cfg, handoffs), approvedHandoffs: handoffs, autoAfter: AUTO_AFTER_HANDOFFS,
    script: SCRIPT,
  };
}

export function autoRefusal(cfg: OpsConfig, handoffs: number): string | null {
  if (cfg.environment === 'staging') return 'Staging always approves each message (D-15).';
  if (handoffs < AUTO_AFTER_HANDOFFS) return `Auto mode opens after ${AUTO_AFTER_HANDOFFS} real leads were handed off with every message approved (${handoffs} so far, D-15).`;
  return null;
}

export async function saveSettings(ctx: Ctx, i: { enabled: boolean; mode: 'approve' | 'auto'; inviteTemplate: string | null; nudgeTemplate: string | null; templateLanguage: string; organizerMembershipId: string | null }) {
  let m = requireRole(ctx, 'owner');
  const before = await settingsOf(ctx.db, m.organizationId);
  if (i.mode === 'auto' && before.mode !== 'auto') {
    m = await requireOwnerStepUp(ctx, ctx.db, 'qualification.settings');
    const why = autoRefusal(ctx.cfg, await approvedHandoffs(ctx.db, m.organizationId));
    if (why) {
      await audit(ctx.db, ctx, { action: 'qualification.settings', outcome: 'denied', metadata: { reason: 'auto_refused' } });
      throw conflict('auto_refused', why);
    }
  }
  if (i.organizerMembershipId) {
    const ok = await one(ctx.db, `select 1 from ops.memberships where id=$1 and organization_id=$2 and status='active' and role in ('owner','manager','staff')`, [i.organizerMembershipId, m.organizationId]);
    if (!ok) throw invalid('Pick an active team member to host the calls.');
  }
  await tx(ctx.db, async (c) => {
    await c.query(
      `insert into ops.qualification_settings (organization_id, enabled, mode, invite_template, nudge_template, template_language, organizer_membership_id, updated_by, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,now())
       on conflict (organization_id) do update set enabled=excluded.enabled, mode=excluded.mode, invite_template=excluded.invite_template, nudge_template=excluded.nudge_template,
         template_language=excluded.template_language, organizer_membership_id=excluded.organizer_membership_id, updated_by=excluded.updated_by, updated_at=now()`,
      [m.organizationId, i.enabled, i.mode, i.inviteTemplate, i.nudgeTemplate, i.templateLanguage, i.organizerMembershipId, m.id]);
    await audit(c, ctx, { action: 'qualification.settings', subjectType: 'organization', subjectId: m.organizationId, outcome: 'succeeded',
      metadata: { enabled: i.enabled, mode: i.mode, was_mode: before.mode, invite_template: i.inviteTemplate, nudge_template: i.nudgeTemplate } });
  });
  return getSettings(ctx);
}
