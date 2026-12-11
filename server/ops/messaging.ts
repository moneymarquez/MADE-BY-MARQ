import type { Db, Queryable, Tx } from './db';
import { one, many, tx } from './db';
import type { Ctx } from './context';
import { requireRole } from './authz';
import { audit, emitEvent } from './audit';
import { conflict, invalid, notFound } from './errors';
import { contentHash } from './crypto';
import { enqueue } from './outbox';
import { qualificationOptOut, queueQualificationInbound } from './qualification-hooks';

// WhatsApp messaging (issue #21, DEV-053; ADR-07, D-10, D-15).
//
// Every outbound WhatsApp message is a row in ops.deliveries (channel
// whatsapp) and goes draft → owner approval → queued → sent. Nothing is
// sent automatically here (D-15: the owner approves each message; the
// fixed-script automation is #22). The send gate runs at approval time AND
// again in the outbox job, immediately before the provider call:
//   1. a current WhatsApp consent for the number: an active consent row
//      newer than any active suppression (STOP, Meta's user_preferences
//      "stop", or an owner-recorded opt-out);
//   2. OPS_FLAG_WHATSAPP is on;
//   3. free-form text only inside the 24-hour customer service window,
//      which each inbound message opens; outside it, only a utility
//      template that Meta approved AND the owner approved;
//   4. recipient local time between 8 AM and 9 PM, otherwise the send is
//      deferred to the next allowed minute (not dropped).
// Inbound messages are stored on the thread (and so on the lead and its
// company timeline). An opt-out keyword writes the suppression first,
// before anything else happens with the message.

export const QUIET_START_HOUR = 8;
export const QUIET_END_HOUR = 21;
const WINDOW_MS = 24 * 3600_000;
const PHONE_RE = /^\+[1-9][0-9]{7,14}$/;

// ── Opt-out keywords ────────────────────────────────────────────────────
// English and Spanish. A STRONG word opts out when it starts a short
// message ("STOP", "Stop please", "Baja!"); a WEAK word or phrase only when
// it is the whole message, because it is also an ordinary word ("End",
// "Para mañana?"). Case and accents are ignored.
const STRONG = new Set(['STOP', 'STOPALL', 'UNSUBSCRIBE', 'UNSUB', 'OPTOUT', 'PARAR', 'BAJA', 'DETENER', 'DESUSCRIBIR', 'DESUSCRIBIRME']);
const WEAK = new Set(['CANCEL', 'END', 'QUIT', 'REVOKE', 'STOP ALL', 'OPT OUT', 'PARA', 'ALTO', 'CANCELAR', 'DARSE DE BAJA', 'DAR DE BAJA', 'NO MAS', 'NO MAS MENSAJES']);

export function isOptOut(body: string | null | undefined): boolean {
  if (!body) return false;
  const norm = body.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!norm) return false;
  if (STRONG.has(norm) || WEAK.has(norm)) return true;
  const words = norm.split(' ');
  return words.length <= 3 && STRONG.has(words[0]);
}

// ── Recipient time zones and quiet hours ────────────────────────────────
// Without a time zone on the thread, every zone of the number's country
// code must be inside 8 AM–9 PM (for +1 that is the whole NANP span, so
// the allowed window is narrower than any one zone's). Unknown country
// codes are refused until the owner sets the zone on the thread.
const NANP = ['America/St_Johns', 'America/Halifax', 'America/Puerto_Rico', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu'];
const COUNTRY_ZONES: Record<string, string[]> = {
  '1': NANP,
  '52': ['America/Tijuana', 'America/Hermosillo', 'America/Mazatlan', 'America/Mexico_City', 'America/Cancun'],
  '55': ['America/Rio_Branco', 'America/Manaus', 'America/Sao_Paulo', 'America/Noronha'],
  '61': ['Australia/Perth', 'Australia/Adelaide', 'Australia/Sydney'],
  '33': ['Europe/Paris'], '34': ['Europe/Madrid'], '39': ['Europe/Rome'], '44': ['Europe/London'], '49': ['Europe/Berlin'], '351': ['Europe/Lisbon'],
  '502': ['America/Guatemala'], '503': ['America/El_Salvador'], '504': ['America/Tegucigalpa'], '505': ['America/Managua'], '506': ['America/Costa_Rica'], '507': ['America/Panama'],
  '51': ['America/Lima'], '54': ['America/Argentina/Buenos_Aires'], '56': ['America/Santiago'], '57': ['America/Bogota'], '58': ['America/Caracas'],
  '591': ['America/La_Paz'], '593': ['America/Guayaquil'], '595': ['America/Asuncion'], '598': ['America/Montevideo'], '91': ['Asia/Kolkata'],
};

export function zonesForPhone(phone: string): string[] | null {
  const digits = phone.replace(/^\+/, '');
  for (const len of [3, 2, 1]) {
    const z = COUNTRY_ZONES[digits.slice(0, len)];
    if (z) return z;
  }
  return null;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function localMinutes(at: Date, tz: string): number {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    fmtCache.set(tz, f);
  }
  const parts = f.formatToParts(at);
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return (h % 24) * 60 + m;
}

export function insideHours(at: Date, zones: string[]): boolean {
  return zones.every((tz) => {
    const m = localMinutes(at, tz);
    return m >= QUIET_START_HOUR * 60 && m < QUIET_END_HOUR * 60;
  });
}

/** `now` when every zone is inside 8 AM–9 PM, otherwise the first whole
 *  minute (within 48 hours) at which they all are; null if there is none. */
export function nextAllowedTime(now: Date, zones: string[]): Date | null {
  if (insideHours(now, zones)) return now;
  const start = Math.ceil(now.getTime() / 60_000) * 60_000;
  for (let t = start; t <= now.getTime() + 48 * 3600_000; t += 60_000) {
    if (insideHours(new Date(t), zones)) return new Date(t);
  }
  return null;
}

// ── Consent ─────────────────────────────────────────────────────────────
export interface Permission { allowed: boolean; reason: string | null; consentAt: Date | null; suppressedAt: Date | null; textVersion: string | null }

/** The person's current choice for WhatsApp at this number: the most recent
 *  of their active consent and any active suppression. */
export async function whatsappPermission(q: Queryable, orgId: string, phone: string): Promise<Permission> {
  const consent = await one<{ created_at: Date; email: string | null; text_version: string | null }>(q,
    `select created_at, email, text_version from ops.consents where organization_id=$1 and channel='whatsapp' and kind='consent' and phone_e164=$2 and lifted_at is null
      order by created_at desc limit 1`, [orgId, phone]);
  const sup = await one<{ created_at: Date }>(q,
    `select created_at from ops.consents where organization_id=$1 and kind='suppression' and lifted_at is null
        and ((channel in ('whatsapp','all') and phone_e164=$2) or (channel='all' and $3::text is not null and email=$3))
      order by created_at desc limit 1`, [orgId, phone, consent?.email ?? null]);
  const base = { consentAt: consent?.created_at ?? null, suppressedAt: sup?.created_at ?? null, textVersion: consent?.text_version ?? null };
  if (!consent) return { ...base, allowed: false, reason: sup ? 'They opted out of WhatsApp messages.' : 'No WhatsApp consent on record for this number.' };
  if (sup && sup.created_at >= consent.created_at) return { ...base, allowed: false, reason: 'They opted out of WhatsApp messages.' };
  return { ...base, allowed: true, reason: null };
}

// ── Threads ─────────────────────────────────────────────────────────────
interface Thread {
  id: string; organization_id: string; provider: string; phone_e164: string; lead_id: string | null; client_id: string | null;
  timezone: string | null; last_inbound_at: Date | null; window_expires_at: Date | null; state: 'open' | 'opted_out' | 'archived';
}

async function primaryLeadByPhone(q: Queryable, orgId: string, phone: string) {
  return one<{ id: string; client_id: string | null }>(q,
    `select id, client_id from ops.leads where organization_id=$1 and contact_phone=$2 and status <> 'duplicate' order by received_at desc limit 1`, [orgId, phone]);
}

/** The one thread per number, locked for this transaction, linked to the
 *  number's lead (and its company) when one exists. */
export async function ensureThread(c: Tx, orgId: string, phone: string, provider: 'meta' | 'fixture', leadId?: string | null): Promise<Thread> {
  await c.query(`insert into ops.message_threads (organization_id, provider, phone_e164) values ($1,$2,$3) on conflict (organization_id, channel, phone_e164) do nothing`, [orgId, provider, phone]);
  let t = (await one<Thread>(c, `select * from ops.message_threads where organization_id=$1 and channel='whatsapp' and phone_e164=$2 for update`, [orgId, phone]))!;
  if (!t.lead_id || !t.client_id) {
    const lead = leadId
      ? await one<{ id: string; client_id: string | null }>(c, `select id, client_id from ops.leads where id=$1 and organization_id=$2`, [leadId, orgId])
      : await primaryLeadByPhone(c, orgId, phone);
    if (lead && (lead.id !== t.lead_id || lead.client_id !== t.client_id)) {
      t = (await one<Thread>(c, `update ops.message_threads set lead_id=coalesce(lead_id, $2), client_id=coalesce(client_id, $3) where id=$1 returning *`, [t.id, lead.id, lead.client_id]))!;
    }
  }
  return t;
}

/** Opt-out: the suppression is written first, then every unsent message
 *  to the number is blocked and its outbox job cancelled. */
async function suppressNumber(c: Tx, ctx: Pick<Ctx, 'principal' | 'correlationId'>, orgId: string, t: Thread, reason: string, source: string) {
  const row = (await one<{ id: string }>(c,
    `insert into ops.consents (organization_id, phone_e164, channel, kind, reason, source) values ($1,$2,'whatsapp','suppression',$3,$4) returning id`,
    [orgId, t.phone_e164, reason, source]))!;
  await c.query(`update ops.message_threads set state='opted_out' where id=$1`, [t.id]);
  const blocked = await many<{ id: string }>(c,
    `update ops.deliveries set status='blocked', last_error='recipient opted out' where organization_id=$1 and thread_id=$2 and status in ('draft','approved','queued') returning id`, [orgId, t.id]);
  if (blocked.length) {
    await c.query(`update ops.outbox_jobs set status='cancelled' where organization_id=$1 and kind='delivery.send' and status='pending' and payload->>'deliveryId' = any($2::text[])`,
      [orgId, blocked.map((b) => b.id)]);
  }
  // The qualification script (DEV-054) stops in the same transaction.
  await qualificationOptOut(c, orgId, t.id, source);
  await audit(c, ctx, { action: 'consent.suppression', subjectType: 'consent', subjectId: row.id, outcome: 'succeeded', organizationId: orgId, metadata: { channel: 'whatsapp', source, blocked: blocked.length } });
  await emitEvent(c, { organizationId: orgId, name: 'whatsapp.opted_out', dedupeKey: `wa.optout:${row.id}`, clientId: t.client_id, props: { source } });
}

// ── Templates ───────────────────────────────────────────────────────────
interface TemplateRow { id: string; name: string; language: string; category: string; body_preview: string; param_count: number; provider_status: string; approved_by_owner_at: Date | null }

const sendable = (t: TemplateRow | undefined): t is TemplateRow =>
  Boolean(t && t.category === 'utility' && t.provider_status === 'approved' && t.approved_by_owner_at);

export async function listTemplates(ctx: Ctx) {
  const m = requireRole(ctx, 'owner', 'manager');
  return many(ctx.db, `select id, name, language, category, body_preview, param_count, provider_status, provider_checked_at, approved_by_owner_at from ops.message_templates where organization_id=$1 order by name, language`, [m.organizationId]);
}

/** Register (or edit) a template's wording as submitted to Meta. Editing
 *  the wording withdraws the owner's approval. */
export async function saveTemplate(ctx: Ctx, i: { name: string; language: string; category: 'utility' | 'marketing' | 'authentication'; bodyPreview: string; paramCount: number }) {
  const m = requireRole(ctx, 'owner');
  const placeholders = new Set([...i.bodyPreview.matchAll(/\{\{(\d+)\}\}/g)].map((x) => Number(x[1])));
  if (placeholders.size !== i.paramCount || [...placeholders].some((n) => n < 1 || n > i.paramCount)) {
    throw invalid('The wording must use {{1}} … {{n}} once each for its n parameters.');
  }
  return tx(ctx.db, async (c) => {
    const r = (await one<{ id: string }>(c,
      `insert into ops.message_templates (organization_id, name, language, category, body_preview, param_count) values ($1,$2,$3,$4,$5,$6)
       on conflict (organization_id, name, language) do update set
         approved_by_owner_at = case when ops.message_templates.body_preview = excluded.body_preview and ops.message_templates.param_count = excluded.param_count
                                          and ops.message_templates.category = excluded.category then ops.message_templates.approved_by_owner_at end,
         approved_by = case when ops.message_templates.body_preview = excluded.body_preview and ops.message_templates.param_count = excluded.param_count
                                 and ops.message_templates.category = excluded.category then ops.message_templates.approved_by end,
         body_preview = excluded.body_preview, param_count = excluded.param_count, category = excluded.category
       returning id`,
      [m.organizationId, i.name, i.language, i.category, i.bodyPreview, i.paramCount]))!;
    await audit(c, ctx, { action: 'whatsapp.template.save', subjectType: 'message_template', subjectId: r.id, outcome: 'succeeded', metadata: { name: i.name, language: i.language, category: i.category } });
    return r;
  });
}

export async function approveTemplate(ctx: Ctx, id: string) {
  const m = requireRole(ctx, 'owner');
  return tx(ctx.db, async (c) => {
    const t = await one<TemplateRow>(c, `select * from ops.message_templates where id=$1 and organization_id=$2 for update`, [id, m.organizationId]);
    if (!t) throw notFound('template');
    if (t.category !== 'utility') throw conflict('not_utility', 'Only utility templates can start a WhatsApp conversation (marketing templates are not delivered to US numbers).');
    await c.query(`update ops.message_templates set approved_by_owner_at=now(), approved_by=$2 where id=$1`, [id, m.id]);
    await audit(c, ctx, { action: 'whatsapp.template.approve', subjectType: 'message_template', subjectId: id, outcome: 'succeeded', metadata: { name: t.name, language: t.language } });
    return { ok: true };
  });
}

/** Pull each template's review status from Meta. */
export async function syncTemplates(ctx: Ctx) {
  const m = requireRole(ctx, 'owner');
  const remote = await ctx.providers.whatsapp.templates();
  const known = new Set(['pending', 'approved', 'rejected', 'paused', 'disabled']);
  let updated = 0;
  await tx(ctx.db, async (c) => {
    for (const r of remote) {
      const status = known.has(r.status) ? r.status : 'unknown';
      const res = await c.query(`update ops.message_templates set provider_status=$4, provider_checked_at=now() where organization_id=$1 and name=$2 and language=$3`,
        [m.organizationId, r.name, r.language, status]);
      updated += res.rowCount ?? 0;
    }
    await audit(c, ctx, { action: 'whatsapp.template.sync', subjectType: 'organization', subjectId: m.organizationId, outcome: 'succeeded', metadata: { remote: remote.length, updated } });
  });
  return { remote: remote.length, updated };
}

// ── Drafting ────────────────────────────────────────────────────────────
interface WaPayload { subject: string; text: string; whatsapp: { template?: { name: string; language: string; params: string[] }; text?: string } }

async function leadForMessaging(q: Queryable, orgId: string, leadId: string) {
  const lead = await one<{ id: string; status: string; duplicate_of: string | null; contact_phone: string | null; client_id: string | null; contact_id: string | null; engagement_id: string | null }>(q,
    `select id, status, duplicate_of, contact_phone, client_id, contact_id, engagement_id from ops.leads where id=$1 and organization_id=$2`, [leadId, orgId]);
  if (!lead) throw notFound('lead');
  return lead;
}

export async function draftWhatsapp(ctx: Ctx, leadId: string, i: { templateId?: string; params?: string[]; text?: string; idempotencyKey: string }) {
  const m = requireRole(ctx, 'owner', 'manager');
  if (Boolean(i.templateId) === Boolean(i.text)) throw invalid('Choose a template or write a reply (one of the two).');
  return tx(ctx.db, async (c) => {
    const lead = await leadForMessaging(c, m.organizationId, leadId);
    const phone = lead.contact_phone;
    if (!phone || !PHONE_RE.test(phone)) throw conflict('no_phone', 'This lead has no WhatsApp number in international format.');
    const t = await ensureThread(c, m.organizationId, phone, ctx.providers.whatsapp.kind, lead.duplicate_of ?? lead.id);
    const perm = await whatsappPermission(c, m.organizationId, phone);
    if (!perm.allowed) throw conflict('no_consent', perm.reason ?? 'No WhatsApp consent.');
    if (t.state === 'opted_out') await c.query(`update ops.message_threads set state='open' where id=$1`, [t.id]);

    let payload: WaPayload;
    if (i.text) {
      const now = ctx.now();
      if (!t.window_expires_at || t.window_expires_at <= now) {
        throw conflict('window_closed', 'More than 24 hours since their last message: only an approved template can be sent now.');
      }
      payload = { subject: 'WhatsApp reply', text: i.text, whatsapp: { text: i.text } };
    } else {
      const tpl = await one<TemplateRow>(c, `select * from ops.message_templates where id=$1 and organization_id=$2`, [i.templateId, m.organizationId]);
      if (!tpl) throw notFound('template');
      if (!sendable(tpl)) throw conflict('template_not_approved', 'This template is not approved by both Meta and the owner (and must be a utility template).');
      const params = i.params ?? [];
      if (params.length !== tpl.param_count) throw invalid(`This template takes ${tpl.param_count} value(s).`);
      if (params.some((p) => !p.trim() || p.length > 200 || /[\n\t]| {4,}/.test(p))) throw invalid('Template values must be 1–200 characters with no line breaks, tabs or long runs of spaces.');
      const preview = tpl.body_preview.replace(/\{\{(\d+)\}\}/g, (_x, n: string) => params[Number(n) - 1] ?? '');
      payload = { subject: `WhatsApp template ${tpl.name} (${tpl.language})`, text: preview, whatsapp: { template: { name: tpl.name, language: tpl.language, params } } };
    }

    const hash = contentHash(payload);
    const existing = await one<{ id: string; payload_hash: string; status: string }>(c, `select id, payload_hash, status from ops.deliveries where organization_id=$1 and idempotency_key=$2`, [m.organizationId, i.idempotencyKey]);
    if (existing) {
      if (existing.payload_hash !== hash) throw conflict('idempotency_mismatch', 'A different message was already drafted with this key.');
      return { id: existing.id, status: existing.status, payloadHash: existing.payload_hash, replayed: true };
    }
    const linked = lead.client_id && lead.contact_id;
    const row = (await one<{ id: string }>(c,
      `insert into ops.deliveries (organization_id, client_id, engagement_id, kind, channel, contact_id, lead_id, thread_id, payload, payload_hash, idempotency_key, created_by, created_by_kind)
       values ($1,$2,$3,'outreach','whatsapp',$4,$5,$6,$7,$8,$9,$10,'user') returning id`,
      [m.organizationId, linked ? lead.client_id : null, linked ? lead.engagement_id : null, linked ? lead.contact_id : null, lead.duplicate_of ?? lead.id, t.id,
        JSON.stringify(payload), hash, i.idempotencyKey, m.id]))!;
    await audit(c, ctx, { action: 'delivery.draft', subjectType: 'delivery', subjectId: row.id, outcome: 'succeeded', metadata: { channel: 'whatsapp', template: Boolean(i.templateId) } });
    return { id: row.id, status: 'draft', payloadHash: hash, replayed: false };
  });
}

export async function setThreadTimezone(ctx: Ctx, leadId: string, timezone: string | null) {
  const m = requireRole(ctx, 'owner', 'manager');
  if (timezone && !isValidTimeZone(timezone)) throw invalid('Unknown time zone (use an IANA name like America/Denver).');
  return tx(ctx.db, async (c) => {
    const lead = await leadForMessaging(c, m.organizationId, leadId);
    if (!lead.contact_phone || !PHONE_RE.test(lead.contact_phone)) throw conflict('no_phone', 'This lead has no WhatsApp number in international format.');
    const t = await ensureThread(c, m.organizationId, lead.contact_phone, ctx.providers.whatsapp.kind, lead.duplicate_of ?? lead.id);
    await c.query(`update ops.message_threads set timezone=$2 where id=$1`, [t.id, timezone]);
    await audit(c, ctx, { action: 'whatsapp.thread.timezone', subjectType: 'message_thread', subjectId: t.id, outcome: 'succeeded', metadata: { timezone } });
    return { ok: true };
  });
}

/** Owner-recorded opt-out (for example, they asked by phone or email). */
export async function optOutLead(ctx: Ctx, leadId: string, reason: string) {
  const m = requireRole(ctx, 'owner', 'manager');
  return tx(ctx.db, async (c) => {
    const lead = await leadForMessaging(c, m.organizationId, leadId);
    if (!lead.contact_phone || !PHONE_RE.test(lead.contact_phone)) throw conflict('no_phone', 'This lead has no WhatsApp number in international format.');
    const t = await ensureThread(c, m.organizationId, lead.contact_phone, ctx.providers.whatsapp.kind, lead.duplicate_of ?? lead.id);
    await suppressNumber(c, ctx, m.organizationId, t, reason, 'owner');
    return { ok: true };
  });
}

/** Everything the lead's WhatsApp panel shows. */
export async function leadConversation(ctx: Ctx, leadId: string) {
  const m = requireRole(ctx, 'owner', 'manager');
  const lead = await leadForMessaging(ctx.db, m.organizationId, leadId);
  const phone = lead.contact_phone && PHONE_RE.test(lead.contact_phone) ? lead.contact_phone : null;
  const thread = phone ? await one<Thread>(ctx.db, `select * from ops.message_threads where organization_id=$1 and channel='whatsapp' and phone_e164=$2`, [m.organizationId, phone]) : undefined;
  const permission = phone ? await whatsappPermission(ctx.db, m.organizationId, phone) : null;
  const messages = thread
    ? await many(ctx.db,
      `select * from (
         select i.id, 'in' as direction, i.body as text, i.message_type, i.intent, i.sent_at as at, null::text as status, null::text as last_error, null::text as payload_hash, null::timestamptz as deferred_until
           from ops.inbound_messages i where i.thread_id=$1
         union all
         select d.id, 'out', d.payload->>'text', case when d.payload->'whatsapp' ? 'template' then 'template' else 'text' end, null, coalesce(d.sent_at, d.queued_at, d.created_at),
                d.status, coalesce(d.provider_error, d.last_error), d.payload_hash, d.deferred_until
           from ops.deliveries d where d.thread_id=$1
       ) x order by at asc limit 500`, [thread.id])
    : [];
  const now = ctx.now();
  const zones = thread?.timezone ? [thread.timezone] : phone ? zonesForPhone(phone) : null;
  return {
    phone,
    flagOn: ctx.cfg.flags.whatsapp,
    permission,
    thread: thread ? { id: thread.id, state: thread.state, timezone: thread.timezone, windowExpiresAt: thread.window_expires_at, windowOpen: Boolean(thread.window_expires_at && thread.window_expires_at > now) } : null,
    quietHours: { zones, insideNow: zones ? insideHours(now, zones) : false, nextAllowed: zones ? nextAllowedTime(now, zones) : null },
    messages,
    templates: (await many<TemplateRow>(ctx.db, `select id, name, language, category, body_preview, param_count, provider_status, approved_by_owner_at from ops.message_templates where organization_id=$1 order by name`, [m.organizationId]))
      .filter(sendable).map((t) => ({ id: t.id, name: t.name, language: t.language, bodyPreview: t.body_preview, paramCount: t.param_count })),
  };
}

// ── Sending (outbox) ────────────────────────────────────────────────────
interface WaDelivery { id: string; organization_id: string; client_id: string | null; engagement_id: string | null; thread_id: string; status: string; payload: WaPayload }

/** The outbox body for a WhatsApp delivery. Re-runs the whole gate. */
export async function executeWhatsapp(ctx: Ctx, d: WaDelivery): Promise<'sent' | 'blocked' | 'deferred' | 'noop'> {
  if (d.status !== 'queued') return 'noop';
  const sys = { ...ctx, principal: { kind: 'system' as const, organizationId: d.organization_id, reason: 'delivery.send' } };
  const t = await one<Thread>(ctx.db, `select * from ops.message_threads where id=$1`, [d.thread_id]);
  const block = async (reason: string, code: string) => {
    await tx(ctx.db, async (c) => {
      await c.query(`update ops.deliveries set status='blocked', last_error=$2 where id=$1 and status='queued'`, [d.id, reason]);
      await audit(c, sys, { action: 'delivery.blocked', subjectType: 'delivery', subjectId: d.id, outcome: 'denied', metadata: { channel: 'whatsapp', reason: code } });
    });
    return 'blocked' as const;
  };
  if (!t) return block('conversation not found', 'no_thread');
  const perm = await whatsappPermission(ctx.db, d.organization_id, t.phone_e164);
  if (!perm.allowed) return block(perm.reason ?? 'no consent', 'no_consent');
  if (!ctx.cfg.flags.whatsapp) {
    await ctx.db.query(`update ops.deliveries set status='approved', last_error='WhatsApp sending turned off before execution' where id=$1 and status='queued'`, [d.id]);
    return 'blocked';
  }
  const now = ctx.now();
  const wa = d.payload.whatsapp;
  if (wa.text !== undefined) {
    if (!t.window_expires_at || t.window_expires_at <= now) return block('The 24-hour window closed before sending: send an approved template instead.', 'window_closed');
  } else if (wa.template) {
    const tpl = await one<TemplateRow>(ctx.db, `select * from ops.message_templates where organization_id=$1 and name=$2 and language=$3`, [d.organization_id, wa.template.name, wa.template.language]);
    if (!sendable(tpl)) return block('The template is no longer approved.', 'template_not_approved');
  } else {
    return block('empty message', 'empty');
  }
  const zones = t.timezone ? [t.timezone] : zonesForPhone(t.phone_e164);
  if (!zones) return block('Recipient time zone unknown: set it on the conversation.', 'unknown_timezone');
  const next = nextAllowedTime(now, zones);
  if (!next) return block('No time inside 8 AM–9 PM recipient time in the next 48 hours.', 'no_allowed_time');
  if (next.getTime() > now.getTime()) {
    await tx(ctx.db, async (c) => {
      await c.query(`update ops.deliveries set deferred_until=$2, last_error=$3 where id=$1 and status='queued'`, [d.id, next, 'Waiting for 8 AM–9 PM recipient time']);
      await enqueue(c, { organizationId: d.organization_id, kind: 'delivery.send', dedupeKey: `delivery:${d.id}:at:${next.toISOString()}`, payload: { deliveryId: d.id }, correlationId: ctx.correlationId, runAfter: next });
      await audit(c, sys, { action: 'delivery.deferred', subjectType: 'delivery', subjectId: d.id, outcome: 'succeeded', metadata: { channel: 'whatsapp', until: next.toISOString() } });
    });
    return 'deferred';
  }
  await ctx.db.query(`update ops.deliveries set attempts = attempts + 1 where id=$1`, [d.id]);
  const res = await ctx.providers.whatsapp.send({ to: t.phone_e164, idempotencyKey: `delivery:${d.id}`, template: wa.template, text: wa.text });
  await tx(ctx.db, async (c) => {
    await c.query(`update ops.deliveries set status='sent', sent_at=now(), provider_message_id=$2, deferred_until=null, last_error=null where id=$1 and status='queued'`, [d.id, res.messageId]);
    await audit(c, sys, { action: 'delivery.sent', subjectType: 'delivery', subjectId: d.id, outcome: 'succeeded', metadata: { kind: 'outreach', channel: 'whatsapp' } });
    await emitEvent(c, { organizationId: d.organization_id, name: 'whatsapp.sent', dedupeKey: `whatsapp.sent:${d.id}`, engagementId: d.engagement_id, clientId: d.client_id, props: { template: Boolean(wa.template) } });
  });
  return 'sent';
}

// ── Webhook ─────────────────────────────────────────────────────────────
interface MetaMessage { id?: string; from?: string; timestamp?: string; type?: string; text?: { body?: string }; button?: { text?: string }; interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } } }
interface MetaStatus { id?: string; status?: string; timestamp?: string; recipient_id?: string; errors?: Array<{ code?: number; title?: string }> }
interface MetaPreference { wa_id?: string; value?: string; category?: string; timestamp?: string | number }
interface MetaPayload { object?: string; entry?: Array<{ changes?: Array<{ field?: string; value?: { metadata?: { phone_number_id?: string }; messages?: MetaMessage[]; statuses?: MetaStatus[]; user_preferences?: MetaPreference[] } }> }> }

export interface WebhookSummary { messages: number; optOuts: number; statuses: number; duplicates: number; ignored: number }

const tsDate = (ts: string | number | undefined, now: Date) => {
  const n = Number(ts);
  return Number.isFinite(n) && n > 0 ? new Date(Math.min(n * 1000, now.getTime())) : now;
};

function messageText(msg: MetaMessage): string | null {
  const t = msg.text?.body ?? msg.button?.text ?? msg.interactive?.button_reply?.title ?? msg.interactive?.list_reply?.title ?? null;
  return t === null ? null : t.slice(0, 4096);
}

/** Process one verified webhook delivery. Every item is deduplicated by a
 *  provider receipt in the same transaction as its effect, so Meta's
 *  retries (up to 7 days) apply nothing twice. */
export async function handleWhatsappWebhook(db: Db, ctx: Pick<Ctx, 'providers' | 'correlationId' | 'now'>, orgId: string, raw: string): Promise<WebhookSummary> {
  const out: WebhookSummary = { messages: 0, optOuts: 0, statuses: 0, duplicates: 0, ignored: 0 };
  let body: MetaPayload;
  try {
    body = JSON.parse(raw) as MetaPayload;
  } catch {
    return out;
  }
  const p = ctx.providers;
  const sys = { principal: { kind: 'system' as const, organizationId: orgId, reason: 'whatsapp.webhook' }, correlationId: ctx.correlationId };
  const receipt = async (c: Tx, externalId: string, kind: string, redacted: Record<string, unknown>) => {
    const r = await one<{ id: string }>(c,
      `insert into ops.provider_receipts (organization_id, provider, provider_account, environment, external_id, kind, signature_verified, payload_redacted, processed_at, outcome)
       values ($1,'whatsapp',$2,$3,$4,$5,true,$6,now(),'applied') on conflict (provider, provider_account, environment, external_id) do nothing returning id`,
      [orgId, p.whatsapp.account, p.environment, externalId, kind, JSON.stringify(redacted)]);
    if (!r) out.duplicates++;
    return Boolean(r);
  };
  const now = ctx.now();

  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change.value;
      if (!v || v.metadata?.phone_number_id !== p.whatsapp.account) {
        out.ignored++;
        continue;
      }
      for (const msg of v.messages ?? []) {
        const phone = msg.from ? `+${msg.from}` : '';
        if (!msg.id || !PHONE_RE.test(phone)) {
          out.ignored++;
          continue;
        }
        await tx(db, async (c) => {
          if (!(await receipt(c, msg.id!, 'message', { type: msg.type ?? 'unknown' }))) return;
          const sentAt = tsDate(msg.timestamp, now);
          const text = messageText(msg);
          const optOut = isOptOut(text);
          const t = await ensureThread(c, orgId, phone, p.whatsapp.kind);
          // Opt-out first: the suppression exists before anything else is done with the message.
          if (optOut) {
            await suppressNumber(c, sys, orgId, t, 'Replied with an opt-out keyword on WhatsApp', 'whatsapp_keyword');
            out.optOuts++;
          }
          const stored = await one<{ id: string }>(c,
            `insert into ops.inbound_messages (organization_id, thread_id, provider_message_id, message_type, body, intent, sent_at) values ($1,$2,$3,$4,$5,$6,$7)
             on conflict (organization_id, provider_message_id) do nothing returning id`,
            [orgId, t.id, msg.id, (msg.type ?? 'unknown').slice(0, 40), text, optOut ? 'opt_out' : 'message', sentAt]);
          await c.query(
            `update ops.message_threads set last_inbound_at=greatest(coalesce(last_inbound_at, $2), $2), window_expires_at=greatest(coalesce(window_expires_at, $3), $3) where id=$1`,
            [t.id, sentAt, new Date(sentAt.getTime() + WINDOW_MS)]);
          await emitEvent(c, { organizationId: orgId, name: 'whatsapp.received', dedupeKey: `wa.in:${msg.id}`, clientId: t.client_id, props: { intent: optOut ? 'opt_out' : 'message', type: msg.type ?? 'unknown' } });
          if (stored && !optOut) await queueQualificationInbound(c, orgId, t.id, stored.id, msg.id!, ctx.correlationId);
          out.messages++;
        });
      }
      for (const s of v.statuses ?? []) {
        if (!s.id || !s.status) {
          out.ignored++;
          continue;
        }
        await tx(db, async (c) => {
          if (!(await receipt(c, `status:${s.id}:${s.status}`, `status.${s.status}`, { status: s.status, error_codes: (s.errors ?? []).map((e) => e.code) }))) return;
          const at = tsDate(s.timestamp, now);
          if (s.status === 'delivered') {
            await c.query(`update ops.deliveries set status='provider_confirmed', confirmed_at=coalesce(confirmed_at, $3) where organization_id=$1 and provider_message_id=$2 and channel='whatsapp' and status='sent'`, [orgId, s.id, at]);
          } else if (s.status === 'read') {
            await c.query(`update ops.deliveries set read_at=coalesce(read_at, $3), confirmed_at=coalesce(confirmed_at, $3), status=case when status='sent' then 'provider_confirmed' else status end
                            where organization_id=$1 and provider_message_id=$2 and channel='whatsapp' and status in ('sent','provider_confirmed')`, [orgId, s.id, at]);
          } else if (s.status === 'failed') {
            const e = s.errors?.[0];
            const why = e ? `${e.code ?? ''} ${e.title ?? ''}`.trim().slice(0, 200) : 'unknown error';
            await c.query(`update ops.deliveries set status='failed', provider_error=$3, last_error=$4 where organization_id=$1 and provider_message_id=$2 and channel='whatsapp' and status in ('sent','provider_confirmed')`,
              [orgId, s.id, why, `WhatsApp could not deliver it (${why}).`]);
          }
          out.statuses++;
        });
      }
      for (const pref of v.user_preferences ?? []) {
        const phone = pref.wa_id ? `+${pref.wa_id}` : '';
        if (!PHONE_RE.test(phone) || String(pref.value).toLowerCase() !== 'stop') {
          // "resume" is not consent: they opt back in through the website.
          out.ignored++;
          continue;
        }
        await tx(db, async (c) => {
          if (!(await receipt(c, `pref:${pref.wa_id}:${pref.timestamp ?? ''}:stop`, 'user_preferences.stop', { category: pref.category ?? null }))) return;
          const t = await ensureThread(c, orgId, phone, p.whatsapp.kind);
          await suppressNumber(c, sys, orgId, t, 'Stopped messages in WhatsApp (user preferences)', 'whatsapp_user_preferences');
          out.optOuts++;
        });
      }
    }
  }
  return out;
}
