import { createHash, randomUUID } from 'node:crypto';
import type { Ctx, MembershipRef } from './context';
import type { Db, Queryable, Tx } from './db';
import { one, many, tx } from './db';
import type { OpsConfig, SchedulingRules } from './config';
import { MAX_MEETING_MINUTES } from './config';
import { assertClientAccess, internal } from './authz';
import { audit, emitEvent } from './audit';
import { conflict, invalid, notFound, unavailable } from './errors';
import { newToken, openSecret, safeEqual, sealSecret, sha256hex } from './crypto';
import { enqueue } from './outbox';
import { ProviderError, type CalendarEventChange } from './providers';
import { REQUIRED_SCOPES, type CalendarCredentials } from './google';
import { createAppointment } from './appointments';
import { cancelReminders, scheduleReminders } from './reminders';

// Scheduling (issue #20, DEV-052; ADR-06).
//
//  connect   each team member grants their own Google Calendar by OAuth
//            consent; the refresh token is sealed at rest.
//  offer     two well-separated times, computed from the working-hours
//            rules and checked against the organizer's live busy times
//            just now, then held. The database refuses overlapping holds.
//  book      lock the hold, re-check busy times, create the appointment.
//            The calendar job inserts the event under a deterministic id,
//            re-checks for an overlap after the insert, and polls for the
//            Meet link.
//  sync      Google push notifications (events.watch) trigger an
//            incremental sync (syncToken; 410 → full re-read). An hourly
//            job renews channels and expires holds; a daily job reconciles
//            every upcoming appointment with its event.

const OAUTH_STATE_TTL_MS = 10 * 60_000;
const SLOT_STEP_MINUTES = 30;

// ── Credentials ─────────────────────────────────────────────────────────

const aad = (connectionId: string) => `calendar_connection:${connectionId}`;

/** Reads each member's sealed refresh token for the Google adapter. */
export function calendarCredentials(db: Db, cfg: OpsConfig): CalendarCredentials {
  return {
    async forOrganizer(membershipId) {
      const key = cfg.google.tokenKey;
      if (!key) return null;
      const c = await one<{ id: string; refresh_token_sealed: string; calendar_id: string }>(db,
        `select id, refresh_token_sealed, calendar_id from ops.calendar_connections where membership_id=$1 and provider='google' and status='active'`, [membershipId]);
      if (!c) return null;
      const token = openSecret(key, c.refresh_token_sealed, aad(c.id));
      return token ? { refreshToken: token, calendarId: c.calendar_id } : null;
    },
    async needsReconnect(membershipId, reason) {
      await db.query(`update ops.calendar_connections set status='needs_reconnect', last_error=$2, updated_at=now() where membership_id=$1 and provider='google' and status='active'`, [membershipId, reason.slice(0, 300)]);
    },
  };
}

// ── Connecting a calendar (per-user OAuth consent) ──────────────────────

const redirectUri = (cfg: OpsConfig) => `${cfg.publicOrigin}/api/calendar/google/callback`;
const pkceChallenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

export async function connectionStatus(ctx: Ctx) {
  const m = internal(ctx);
  const c = await one(ctx.db,
    `select status, account_email, connected_at, last_error, scopes from ops.calendar_connections where organization_id=$1 and membership_id=$2 and provider='google'`,
    [m.organizationId, m.id]);
  return {
    available: ctx.providers.calendar.kind === 'google',
    booking: ctx.cfg.flags.calendar,
    connection: c ?? null,
  };
}

export async function startConnect(ctx: Ctx): Promise<{ url: string }> {
  const m = internal(ctx);
  if (ctx.providers.calendar.kind !== 'google' && !(ctx.cfg.environment === 'test' || ctx.cfg.environment === 'development')) {
    throw unavailable('calendar_off', 'Google Calendar is not set up on this server yet (OT-CAL-01).');
  }
  const state = newToken();
  const verifier = newToken(48);
  await ctx.db.query(
    `insert into ops.oauth_states (organization_id, membership_id, state_hash, code_verifier, expires_at) values ($1,$2,$3,$4,$5)`,
    [m.organizationId, m.id, sha256hex(state), verifier, new Date(ctx.now().getTime() + OAUTH_STATE_TTL_MS)]);
  await audit(ctx.db, ctx, { action: 'calendar.connect_start', subjectType: 'membership', subjectId: m.id, outcome: 'allowed' });
  return { url: ctx.providers.calendar.authUrl({ state, codeChallenge: pkceChallenge(verifier), redirectUri: redirectUri(ctx.cfg), loginHint: m.email }) };
}

/** The browser returns here from Google. The session cookie is SameSite
 *  Strict and isn't sent on that cross-site redirect, so the single-use
 *  state (bound to the member who started) is what authorizes this. */
export async function finishConnect(ctx: Ctx, q: { code?: string; state?: string; error?: string }): Promise<'connected' | 'denied' | 'scopes' | 'expired' | 'error'> {
  if (!q.state) return 'expired';
  const st = await tx(ctx.db, async (c) => {
    const s = await one<{ id: string; organization_id: string; membership_id: string; code_verifier: string; expires_at: Date; used_at: Date | null }>(c,
      `select * from ops.oauth_states where state_hash=$1 for update`, [sha256hex(q.state!)]);
    if (!s || s.used_at || s.expires_at.getTime() <= ctx.now().getTime()) return null;
    await c.query(`update ops.oauth_states set used_at=now() where id=$1`, [s.id]);
    return s;
  });
  if (!st) return 'expired';
  const sys = { ...ctx, principal: { kind: 'system' as const, organizationId: st.organization_id, reason: 'calendar.connect' } };
  if (q.error || !q.code) {
    await audit(ctx.db, sys, { action: 'calendar.connect', subjectType: 'membership', subjectId: st.membership_id, outcome: 'denied', organizationId: st.organization_id, metadata: { reason: 'consent_declined' } });
    return 'denied';
  }
  let grant: { refreshToken: string; email: string | null; scopes: string[] };
  try {
    grant = await ctx.providers.calendar.exchangeCode({ code: q.code, codeVerifier: st.code_verifier, redirectUri: redirectUri(ctx.cfg) });
  } catch (err) {
    await audit(ctx.db, sys, { action: 'calendar.connect', subjectType: 'membership', subjectId: st.membership_id, outcome: 'error', organizationId: st.organization_id, metadata: { reason: (err as Error).message.slice(0, 200) } });
    return 'error';
  }
  if (!REQUIRED_SCOPES.every((s) => grant.scopes.includes(s))) {
    // Google lets people untick permissions; without both we can't check
    // busy times or create events, so nothing is stored.
    await ctx.providers.calendar.revoke(grant.refreshToken);
    await audit(ctx.db, sys, { action: 'calendar.connect', subjectType: 'membership', subjectId: st.membership_id, outcome: 'denied', organizationId: st.organization_id, metadata: { reason: 'missing_scopes' } });
    return 'scopes';
  }
  const key = ctx.cfg.google.tokenKey ?? testKey(ctx.cfg);
  const connectionId = await tx(ctx.db, async (c) => {
    const prev = await one<{ id: string; refresh_token_sealed: string | null }>(c, `select id, refresh_token_sealed from ops.calendar_connections where organization_id=$1 and membership_id=$2 and provider='google' for update`, [st.organization_id, st.membership_id]);
    const id = prev?.id ?? randomUUID();
    const sealed = sealSecret(key, grant.refreshToken, aad(id));
    await c.query(
      `insert into ops.calendar_connections (id, organization_id, membership_id, account_email, refresh_token_sealed, scopes, status, last_error, connected_at)
       values ($1,$2,$3,$4,$5,$6,'active',null,now())
       on conflict (organization_id, membership_id, provider) do update set account_email=excluded.account_email, refresh_token_sealed=excluded.refresh_token_sealed,
         scopes=excluded.scopes, status='active', last_error=null, connected_at=now(), updated_at=now()`,
      [id, st.organization_id, st.membership_id, grant.email, sealed, grant.scopes]);
    await audit(c, sys, { action: 'calendar.connect', subjectType: 'membership', subjectId: st.membership_id, outcome: 'succeeded', organizationId: st.organization_id, metadata: { provider: 'google' } });
    await enqueue(c, { organizationId: st.organization_id, kind: 'calendar.watch', dedupeKey: `calendar.watch:${id}:${Date.now()}`, payload: { connectionId: id }, correlationId: ctx.correlationId, maxAttempts: 5 });
    return id;
  });
  return connectionId ? 'connected' : 'error';
}

/** Development/test only: fixture connections need a sealing key too. */
function testKey(cfg: OpsConfig): Buffer {
  if (cfg.environment !== 'test' && cfg.environment !== 'development') throw unavailable('calendar_off', 'Google Calendar is not set up on this server yet.');
  return createHash('sha256').update('fixture-calendar-key').digest();
}

export async function disconnect(ctx: Ctx) {
  const m = internal(ctx);
  const c = await one<{ id: string; refresh_token_sealed: string | null }>(ctx.db, `select id, refresh_token_sealed from ops.calendar_connections where organization_id=$1 and membership_id=$2 and provider='google'`, [m.organizationId, m.id]);
  if (!c) return { ok: true, replayed: true };
  const key = ctx.cfg.google.tokenKey ?? testKey(ctx.cfg);
  const token = c.refresh_token_sealed ? openSecret(key, c.refresh_token_sealed, aad(c.id)) : null;
  const channels = await many<{ channel_id: string; resource_id: string | null }>(ctx.db, `select channel_id, resource_id from ops.calendar_sync where connection_id=$1 and status='active'`, [c.id]);
  for (const ch of channels) {
    if (ch.resource_id) await ctx.providers.calendar.stopWatch({ organizer: m.id, channelId: ch.channel_id, resourceId: ch.resource_id }).catch(() => undefined);
  }
  if (token) await ctx.providers.calendar.revoke(token);
  await tx(ctx.db, async (q) => {
    await q.query(`update ops.calendar_sync set status='stopped' where connection_id=$1`, [c.id]);
    await q.query(`update ops.calendar_connections set status='disconnected', refresh_token_sealed=null, updated_at=now() where id=$1`, [c.id]);
    await audit(q, ctx, { action: 'calendar.disconnect', subjectType: 'membership', subjectId: m.id, outcome: 'succeeded' });
  });
  return { ok: true, replayed: false };
}

// ── Time zones ──────────────────────────────────────────────────────────

/** The zone's UTC offset at an instant, in minutes (Denver in winter: -420). */
export function tzOffsetMinutes(instant: Date, tz: string): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(instant).filter((p) => p.type !== 'literal').map((p) => [p.type, Number(p.value)]));
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return Math.round((asUtc - instant.getTime()) / 60_000);
}

/** A local wall-clock time in `tz` as an instant. Correct across DST
 *  changes (the offset is re-read at the result). */
export function zonedTime(y: number, m: number, d: number, minutes: number, tz: string): Date {
  const guess = Date.UTC(y, m - 1, d, 0, minutes);
  let t = guess - tzOffsetMinutes(new Date(guess), tz) * 60_000;
  t = guess - tzOffsetMinutes(new Date(t), tz) * 60_000;
  return new Date(t);
}

function localDate(instant: Date, tz: string): { y: number; m: number; d: number; weekday: number } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short' })
    .formatToParts(instant).filter((x) => x.type !== 'literal').map((x) => [x.type, x.value]));
  const weekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday) + 1;
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), weekday };
}

// ── Slots ───────────────────────────────────────────────────────────────

export interface Slot { start: Date; end: Date }

/** Every start inside working hours, after the notice period, that keeps
 *  the buffer clear of every busy interval. */
export function candidateSlots(rules: SchedulingRules, now: Date, busy: Array<{ start: Date; end: Date }>, minutes = rules.meetingMinutes): Slot[] {
  const out: Slot[] = [];
  const earliest = now.getTime() + rules.noticeHours * 3_600_000;
  const buffer = rules.bufferMinutes * 60_000;
  const length = minutes * 60_000;
  const seen = new Set<string>();
  for (let day = 0; day <= rules.horizonDays; day++) {
    const ld = localDate(new Date(now.getTime() + day * 86_400_000), rules.timezone);
    const k = `${ld.y}-${ld.m}-${ld.d}`;
    if (seen.has(k) || !rules.days.includes(ld.weekday)) continue;
    seen.add(k);
    for (let t = rules.dayStart; t + minutes <= rules.dayEnd; t += SLOT_STEP_MINUTES) {
      const start = zonedTime(ld.y, ld.m, ld.d, t, rules.timezone);
      const end = new Date(start.getTime() + length);
      if (start.getTime() < earliest) continue;
      const clash = busy.some((b) => b.start.getTime() < end.getTime() + buffer && b.end.getTime() > start.getTime() - buffer);
      if (!clash) out.push({ start, end });
    }
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime());
}

/** Two well-separated times: the earliest, then the earliest on another
 *  day (or, failing that, at least three hours later). */
export function pickTwo(slots: Slot[], tz: string): Slot[] {
  if (slots.length === 0) return [];
  const first = slots[0];
  const day = (s: Slot) => { const d = localDate(s.start, tz); return `${d.y}-${d.m}-${d.d}`; };
  const second = slots.find((s) => day(s) !== day(first)) ?? slots.find((s) => s.start.getTime() >= first.start.getTime() + 3 * 3_600_000);
  return second ? [first, second] : [first];
}

export const label = (s: Date, tz: string) => new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(s);

export async function busyFor(ctx: Ctx, q: Queryable, organizer: string, from: Date, to: Date) {
  let external: Array<{ start: Date; end: Date }>;
  try {
    external = await ctx.providers.calendar.busy({ organizer, from, to });
  } catch (err) {
    if (err instanceof ProviderError && !err.retryable) throw conflict('calendar_not_connected', err.message);
    // Never offer a time that wasn't just checked against the calendar.
    throw unavailable('calendar_unavailable', 'The calendar did not answer, so no times were offered. Try again in a minute.');
  }
  const internalBusy = await many<{ start: Date; end: Date }>(q,
    `select starts_at as start, ends_at as "end" from ops.slot_holds where organizer_membership_id=$1 and status in ('held','booked') and expires_at > now() and ends_at > $2 and starts_at < $3
     union all
     select starts_at, ends_at from ops.appointments where organizer_membership_id=$1 and status in ('reserved','confirmed') and ends_at > $2 and starts_at < $3`, [organizer, from, to]);
  return [...external, ...internalBusy];
}

async function releaseExpired(q: Queryable, organizer?: string) {
  await q.query(`update ops.slot_holds set status='released', updated_at=now() where status='held' and expires_at <= now()${organizer ? ' and organizer_membership_id=$1' : ''}`, organizer ? [organizer] : []);
}

// ── Offer, book, release ────────────────────────────────────────────────

/** Offer two times. `minutes` is the call length for this booking type
 *  (15–120 in steps of 15); it defaults to OPS_SCHEDULE_MEETING_MINUTES. */
export async function offerTimes(ctx: Ctx, engagementId: string, i: { organizerMembershipId?: string; minutes?: number }) {
  const e = await one<{ client_id: string; organization_id: string }>(ctx.db, `select client_id, organization_id from ops.engagements where id=$1`, [engagementId]);
  if (!e) throw notFound('engagement');
  const m = await assertClientAccess(ctx, ctx.db, e.client_id);
  return offerSlots(ctx, { organizationId: m.organizationId, engagementId, organizer: i.organizerMembershipId ?? m.id, createdBy: m.id, minutes: i.minutes });
}

/** The offer itself, for a team member (offerTimes, which checks access)
 *  or the qualification script (DEV-054), which acts for the organization. */
export async function offerSlots(ctx: Ctx, o: { organizationId: string; engagementId: string; organizer: string; createdBy: string; minutes?: number }) {
  const { engagementId, organizer } = o;
  const org = await one<{ id: string }>(ctx.db, `select id from ops.memberships where id=$1 and organization_id=$2 and role in ('owner','manager','staff') and status='active'`, [organizer, o.organizationId]);
  if (!org) throw invalid('Pick an active team member to host the call.');
  const rules = ctx.cfg.scheduling;
  const now = ctx.now();
  const to = new Date(now.getTime() + (rules.horizonDays + 1) * 86_400_000);
  await releaseExpired(ctx.db, organizer);
  const busy = await busyFor(ctx, ctx.db, organizer, now, to);
  const minutes = o.minutes ?? rules.meetingMinutes;
  if (!Number.isInteger(minutes) || minutes < 15 || minutes > MAX_MEETING_MINUTES || minutes % 15 !== 0) throw invalid(`A call is 15 to ${MAX_MEETING_MINUTES} minutes, in steps of 15.`);
  const picked = pickTwo(candidateSlots(rules, now, busy, minutes), rules.timezone);
  if (picked.length === 0) throw conflict('no_slots', `No free ${minutes}-minute times in the next ${rules.horizonDays} days within working hours.`);
  const offerId = randomUUID();
  try {
    return await tx(ctx.db, async (c) => {
      const holds = [];
      for (const s of picked) {
        const expires = new Date(Math.min(now.getTime() + rules.holdHours * 3_600_000, s.start.getTime()));
        const h = (await one<{ id: string }>(c,
          `insert into ops.slot_holds (organization_id, organizer_membership_id, engagement_id, starts_at, ends_at, timezone, expires_at, offer_id, created_by)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
          [o.organizationId, organizer, engagementId, s.start, s.end, rules.timezone, expires, offerId, o.createdBy]))!;
        holds.push({ id: h.id, startsAt: s.start.toISOString(), endsAt: s.end.toISOString(), timezone: rules.timezone, label: label(s.start, rules.timezone), expiresAt: expires.toISOString() });
      }
      await audit(c, ctx, { action: 'scheduling.offer', subjectType: 'engagement', subjectId: engagementId, outcome: 'succeeded', organizationId: o.organizationId, metadata: { offer_id: offerId, slots: holds.length, minutes } });
      return { offerId, organizerMembershipId: organizer, minutes, holds };
    });
  } catch (err) {
    // 23P01: another offer took an overlapping time between the check and
    // the insert. Nothing was held; the caller can simply offer again.
    if ((err as { code?: string }).code === '23P01') throw conflict('slot_taken', 'Those times were just taken. Offer again for fresh times.');
    throw err;
  }
}

export async function holdsFor(ctx: Ctx, engagementId: string) {
  const e = await one<{ client_id: string }>(ctx.db, `select client_id from ops.engagements where id=$1`, [engagementId]);
  if (!e) throw notFound('engagement');
  await assertClientAccess(ctx, ctx.db, e.client_id);
  await releaseExpired(ctx.db);
  const rows = await many<{ id: string; offer_id: string; starts_at: Date; ends_at: Date; timezone: string; status: string; expires_at: Date; appointment_id: string | null }>(ctx.db,
    `select id, offer_id, starts_at, ends_at, timezone, status, expires_at, appointment_id from ops.slot_holds where engagement_id=$1 and status='held' order by starts_at`, [engagementId]);
  return rows.map((r) => ({ ...r, label: label(r.starts_at, r.timezone) }));
}

export async function bookHold(ctx: Ctx, holdId: string, i: { contactId?: string | null; idempotencyKey: string }) {
  const h = await loadHold(ctx, holdId);
  const e = (await one<{ client_id: string }>(ctx.db, `select client_id from ops.engagements where id=$1`, [h.engagement_id]))!;
  const m = await assertClientAccess(ctx, ctx.db, e.client_id);
  return bookLoadedHold(ctx, h, e.client_id, m, i);
}

/** Book a held time for the organization itself (the qualification
 *  script, when the lead replies with their pick). Same re-checks. */
export async function bookHoldForOrg(ctx: Ctx, organizationId: string, holdId: string, i: { contactId?: string | null; idempotencyKey: string }) {
  const h = await loadHold(ctx, holdId);
  if (h.organization_id !== organizationId) throw notFound('held time');
  const e = (await one<{ client_id: string }>(ctx.db, `select client_id from ops.engagements where id=$1`, [h.engagement_id]))!;
  return bookLoadedHold(ctx, h, e.client_id, { id: h.organizer_membership_id, organizationId } as MembershipRef, i);
}

interface HoldRow { id: string; organization_id: string; organizer_membership_id: string; engagement_id: string | null; starts_at: Date; ends_at: Date; timezone: string; status: string; expires_at: Date; appointment_id: string | null; offer_id: string }

async function loadHold(ctx: Ctx, holdId: string): Promise<HoldRow & { engagement_id: string }> {
  const h = await one<HoldRow>(ctx.db, `select * from ops.slot_holds where id=$1`, [holdId]);
  if (!h || !h.engagement_id) throw notFound('held time');
  return h as HoldRow & { engagement_id: string };
}

async function bookLoadedHold(ctx: Ctx, h: HoldRow & { engagement_id: string }, clientId: string, m: MembershipRef, i: { contactId?: string | null; idempotencyKey: string }) {
  if (h.status === 'booked' && h.appointment_id) return { appointmentId: h.appointment_id, replayed: true };
  if (h.status !== 'held' || h.expires_at.getTime() <= ctx.now().getTime()) throw conflict('hold_expired', 'That time is no longer held. Offer new times.');
  // Re-check the live calendar at pick time (ADR-06 step 6), outside the
  // transaction: a network call never holds a row lock.
  const buffer = ctx.cfg.scheduling.bufferMinutes * 60_000;
  let external: Array<{ start: Date; end: Date }>;
  try {
    external = await ctx.providers.calendar.busy({ organizer: h.organizer_membership_id, from: new Date(h.starts_at.getTime() - buffer), to: new Date(h.ends_at.getTime() + buffer) });
  } catch {
    throw unavailable('calendar_unavailable', 'The calendar did not answer, so the time was not booked. Try again in a minute.');
  }
  if (external.length) {
    await ctx.db.query(`update ops.slot_holds set status='invalid', updated_at=now() where id=$1 and status='held'`, [h.id]);
    await audit(ctx.db, ctx, { action: 'scheduling.book', subjectType: 'slot_hold', subjectId: h.id, outcome: 'denied', organizationId: h.organization_id, metadata: { reason: 'calendar_busy' } });
    throw conflict('slot_taken', 'Something was added to the calendar at that time. Offer new times.');
  }
  return tx(ctx.db, async (c) => {
    const locked = await one<{ status: string; appointment_id: string | null }>(c, `select status, appointment_id from ops.slot_holds where id=$1 for update`, [h.id]);
    if (locked?.status === 'booked' && locked.appointment_id) return { appointmentId: locked.appointment_id, replayed: true };
    if (locked?.status !== 'held') throw conflict('hold_expired', 'That time is no longer held. Offer new times.');
    await c.query(`update ops.slot_holds set status='released', updated_at=now() where offer_id=$1 and id<>$2 and status='held'`, [h.offer_id, h.id]);
    const appt = await createAppointment(c, ctx, m, {
      engagementId: h.engagement_id, clientId, contactId: i.contactId ?? null, organizer: h.organizer_membership_id,
      start: h.starts_at, end: h.ends_at, timezone: h.timezone, idempotencyKey: i.idempotencyKey,
    });
    await c.query(`update ops.slot_holds set status='booked', appointment_id=$2, updated_at=now() where id=$1`, [h.id, appt.id]);
    await audit(c, ctx, { action: 'scheduling.book', subjectType: 'slot_hold', subjectId: h.id, outcome: 'succeeded', organizationId: h.organization_id, metadata: { appointment_id: appt.id } });
    return { appointmentId: appt.id, status: appt.status, replayed: appt.replayed };
  });
}

export async function releaseOffer(ctx: Ctx, offerId: string) {
  const m = internal(ctx);
  const r = await ctx.db.query(`update ops.slot_holds set status='released', updated_at=now() where organization_id=$1 and offer_id=$2 and status='held'`, [m.organizationId, offerId]);
  await audit(ctx.db, ctx, { action: 'scheduling.release', subjectType: 'offer', subjectId: offerId, outcome: 'succeeded', metadata: { released: r.rowCount ?? 0 } });
  return { released: r.rowCount ?? 0 };
}

// ── Meet link, watch, sync, reconcile (outbox jobs) ─────────────────────

/** Google creates the Meet link asynchronously. Thrown errors retry with
 *  the outbox's backoff; the last attempt records `failed`. */
export async function pollConference(ctx: Ctx, appointmentId: string, lastAttempt: boolean) {
  const a = await one<{ id: string; external_id: string | null; organizer_membership_id: string; conference_status: string | null; status: string }>(ctx.db,
    `select id, external_id, organizer_membership_id, conference_status, status from ops.appointments where id=$1`, [appointmentId]);
  if (!a?.external_id || a.conference_status !== 'pending' || a.status !== 'confirmed') return;
  const ev = await ctx.providers.calendar.get({ organizer: a.organizer_membership_id, externalId: a.external_id });
  if (ev?.conferenceStatus === 'ready' && ev.conferenceUrl) {
    await ctx.db.query(`update ops.appointments set conference_url=$2, conference_status='ready', updated_at=now() where id=$1`, [a.id, ev.conferenceUrl]);
    return;
  }
  if (ev?.conferenceStatus === 'failed' || lastAttempt) {
    await ctx.db.query(`update ops.appointments set conference_status='failed', last_error='Google did not create a Meet link; add one by hand.', updated_at=now() where id=$1`, [a.id]);
    return;
  }
  throw new ProviderError('google', true, 'Meet link still pending');
}

export async function ensureWatch(ctx: Ctx, connectionId: string) {
  const c = await one<{ id: string; organization_id: string; membership_id: string; status: string }>(ctx.db, `select id, organization_id, membership_id, status from ops.calendar_connections where id=$1`, [connectionId]);
  if (!c || c.status !== 'active') return 'skipped';
  // Google only delivers push notifications to https addresses.
  if (!ctx.cfg.publicOrigin.startsWith('https://')) return 'skipped';
  const current = await one<{ id: string; channel_id: string; resource_id: string | null; expires_at: Date | null }>(ctx.db, `select id, channel_id, resource_id, expires_at from ops.calendar_sync where connection_id=$1 and status='active'`, [c.id]);
  if (current?.expires_at && current.expires_at.getTime() > ctx.now().getTime() + 24 * 3_600_000) return 'current';
  const channelId = randomUUID();
  const token = newToken();
  const w = await ctx.providers.calendar.watch({ organizer: c.membership_id, channelId, token, address: `${ctx.cfg.publicOrigin}/api/webhooks/google-calendar` });
  await tx(ctx.db, async (q) => {
    if (current) await q.query(`update ops.calendar_sync set status='stopped' where id=$1`, [current.id]);
    await q.query(`insert into ops.calendar_sync (organization_id, connection_id, channel_id, channel_token_hash, resource_id, expires_at, sync_token) values ($1,$2,$3,$4,$5,$6,(select sync_token from ops.calendar_sync where id=$7))`,
      [c.organization_id, c.id, channelId, sha256hex(token), w.resourceId, w.expiresAt, current?.id ?? null]);
  });
  if (current?.resource_id) await ctx.providers.calendar.stopWatch({ organizer: c.membership_id, channelId: current.channel_id, resourceId: current.resource_id }).catch(() => undefined);
  return 'renewed';
}

/** POST /api/webhooks/google-calendar. Authenticated by the per-channel
 *  token we gave Google at watch time; the body is empty by design. */
export async function calendarPush(db: Db, correlationId: string, headers: Record<string, string | string[] | undefined>): Promise<boolean> {
  const channelId = headers['x-goog-channel-id'];
  const token = headers['x-goog-channel-token'];
  if (typeof channelId !== 'string' || typeof token !== 'string') return false;
  const s = await one<{ organization_id: string; connection_id: string; channel_token_hash: string }>(db,
    `select organization_id, connection_id, channel_token_hash from ops.calendar_sync where channel_id=$1 and status='active'`, [channelId]);
  if (!s || !safeEqual(sha256hex(token), s.channel_token_hash)) return false;
  if (headers['x-goog-resource-state'] === 'sync') return true;
  // Bursts of notifications coalesce into one sync per connection per minute.
  const minute = Math.floor(Date.now() / 60_000);
  await enqueue(db, { organizationId: s.organization_id, kind: 'calendar.sync', dedupeKey: `calendar.sync:${s.connection_id}:${minute}`, payload: { connectionId: s.connection_id }, correlationId, maxAttempts: 6 });
  return true;
}

export async function syncConnection(ctx: Ctx, connectionId: string) {
  const c = await one<{ id: string; organization_id: string; membership_id: string; status: string }>(ctx.db, `select id, organization_id, membership_id, status from ops.calendar_connections where id=$1`, [connectionId]);
  if (!c || c.status !== 'active') return 0;
  const s = await one<{ id: string; sync_token: string | null }>(ctx.db, `select id, sync_token from ops.calendar_sync where connection_id=$1 and status='active'`, [c.id]);
  let r = await ctx.providers.calendar.changes({ organizer: c.membership_id, syncToken: s?.sync_token ?? null });
  if (r.reset) r = await ctx.providers.calendar.changes({ organizer: c.membership_id, syncToken: null });
  let applied = 0;
  for (const ev of r.events) applied += await applyEventChange(ctx, c.organization_id, c.membership_id, ev);
  if (s) await ctx.db.query(`update ops.calendar_sync set sync_token=$2, last_synced_at=now() where id=$1`, [s.id, r.nextSyncToken]);
  return applied;
}

/** One Google event change onto the appointment that owns it. Only our
 *  own events (matched by external id and organizer) are touched. */
export async function applyEventChange(ctx: Ctx, orgId: string, organizer: string, ev: CalendarEventChange): Promise<number> {
  const sys = { ...ctx, principal: { kind: 'system' as const, organizationId: orgId, reason: 'calendar.sync' } };
  return tx(ctx.db, async (c: Tx) => {
    const a = await one<{ id: string; status: string; starts_at: Date; ends_at: Date; engagement_id: string; client_id: string; conference_url: string | null }>(c,
      `select id, status, starts_at, ends_at, engagement_id, client_id, conference_url from ops.appointments
        where organization_id=$1 and organizer_membership_id=$2 and external_id=$3 and provider in ('google','fixture') for update`, [orgId, organizer, ev.externalId]);
    if (!a || !['reserved', 'confirmed'].includes(a.status)) return 0;
    if (ev.status === 'cancelled') {
      await c.query(`update ops.appointments set status='cancelled', outcome='Cancelled in Google Calendar', updated_at=now(), version=version+1 where id=$1`, [a.id]);
      await c.query(`update ops.slot_holds set status='released', updated_at=now() where appointment_id=$1`, [a.id]);
      await cancelReminders(c, orgId, a.id, 'cancelled in Google Calendar');
      await audit(c, sys, { action: 'appointment.cancelled_external', subjectType: 'appointment', subjectId: a.id, outcome: 'succeeded', organizationId: orgId });
      await emitEvent(c, { organizationId: orgId, name: 'appointment.cancelled', dedupeKey: `appt.cancelled:${a.id}`, engagementId: a.engagement_id, clientId: a.client_id, props: { source: 'google' } });
      return 1;
    }
    let changed = 0;
    if (ev.startsAt && ev.endsAt && (ev.startsAt.getTime() !== a.starts_at.getTime() || ev.endsAt.getTime() !== a.ends_at.getTime())) {
      await c.query(`update ops.appointments set starts_at=$2, ends_at=$3, updated_at=now(), version=version+1 where id=$1`, [a.id, ev.startsAt, ev.endsAt]);
      await c.query(`update ops.slot_holds set status='released', updated_at=now() where appointment_id=$1`, [a.id]);
      // Reminders for the old time are withdrawn; the new time gets its own.
      await cancelReminders(c, orgId, a.id, 'moved in Google Calendar');
      await scheduleReminders(c, ctx, { id: a.id, organizationId: orgId, startsAt: ev.startsAt });
      await audit(c, sys, { action: 'appointment.moved_external', subjectType: 'appointment', subjectId: a.id, outcome: 'succeeded', organizationId: orgId, metadata: { from: a.starts_at.toISOString(), to: ev.startsAt.toISOString() } });
      changed = 1;
    }
    if (ev.conferenceStatus === 'ready' && ev.conferenceUrl && ev.conferenceUrl !== a.conference_url) {
      await c.query(`update ops.appointments set conference_url=$2, conference_status='ready', updated_at=now() where id=$1`, [a.id, ev.conferenceUrl]);
      changed = 1;
    }
    return changed;
  });
}

/** Daily: compare every upcoming Google appointment with its event, so a
 *  missed push notification can't leave a stale booking. */
export async function reconcileUpcoming(ctx: Ctx, orgId: string) {
  const rows = await many<{ external_id: string; organizer_membership_id: string }>(ctx.db,
    `select external_id, organizer_membership_id from ops.appointments where organization_id=$1 and provider in ('google','fixture') and status in ('reserved','confirmed')
       and external_id is not null and starts_at > now() - interval '1 day' order by starts_at limit 500`, [orgId]);
  let changed = 0;
  for (const r of rows) {
    const ev = await ctx.providers.calendar.get({ organizer: r.organizer_membership_id, externalId: r.external_id });
    changed += await applyEventChange(ctx, orgId, r.organizer_membership_id, ev ?? { externalId: r.external_id, status: 'cancelled', startsAt: null, endsAt: null, conferenceUrl: null, conferenceStatus: 'none' });
  }
  return changed;
}

/** Hourly from the worker: expire holds, renew watch channels, and once a
 *  day reconcile. Dedupe keys make every worker process agree. */
export async function enqueuePeriodic(db: Db, now = new Date()) {
  await releaseExpired(db);
  const orgs = await many<{ organization_id: string }>(db, `select distinct organization_id from ops.calendar_connections where status='active'`);
  const hour = now.toISOString().slice(0, 13);
  const day = now.toISOString().slice(0, 10);
  for (const o of orgs) {
    await enqueue(db, { organizationId: o.organization_id, kind: 'calendar.maintain', dedupeKey: `calendar.maintain:${hour}`, correlationId: `periodic:${hour}`, maxAttempts: 3 });
    await enqueue(db, { organizationId: o.organization_id, kind: 'calendar.reconcile', dedupeKey: `calendar.reconcile:${day}`, correlationId: `periodic:${day}`, maxAttempts: 3 });
  }
}

export async function maintain(ctx: Ctx, orgId: string) {
  const conns = await many<{ id: string }>(ctx.db, `select id from ops.calendar_connections where organization_id=$1 and status='active'`, [orgId]);
  for (const c of conns) await ensureWatch(ctx, c.id).catch(() => undefined);
}

