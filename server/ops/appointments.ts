import { one, many, tx } from './db';
import type { Tx } from './db';
import type { Ctx, MembershipRef } from './context';
import { assertClientAccess } from './authz';
import { audit, emitEvent } from './audit';
import { conflict, fromPg, invalid, notFound } from './errors';
import { enqueue } from './outbox';
import { noteBooking } from './busyday';
import { MAX_MEETING_MINUTES } from './config';
import { createDeliveryDraft } from './deliveries';
import { ProviderError } from './providers';
import { cancelReminders, remindersForAppointments, scheduleReminders } from './reminders';

// Appointment authority (B03). The calendar provider is authoritative for
// the reservation when one is selected; the CRM records requested →
// reserved/confirmed via an outbox job, and owner-visible failures. All
// instants are timestamptz; `timezone` is kept for display and DST-safe
// rendering. A deterministic fixture adapter backs tests.

export function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export async function requestAppointment(ctx: Ctx, engagementId: string, i: { startsAt: string; durationMinutes: number; timezone: string; contactId?: string | null; organizerMembershipId?: string; idempotencyKey: string }) {
  if (!validTimeZone(i.timezone)) throw invalid('Unknown time zone.');
  const start = new Date(i.startsAt);
  if (Number.isNaN(start.getTime())) throw invalid('Pick a valid time.');
  if (start.getTime() <= ctx.now().getTime()) throw invalid('That time has already passed.');
  if (i.durationMinutes < 10 || i.durationMinutes > MAX_MEETING_MINUTES) throw invalid(`Meetings are 10 to ${MAX_MEETING_MINUTES} minutes.`);
  const end = new Date(start.getTime() + i.durationMinutes * 60_000);
  try {
    return await tx(ctx.db, async (c) => {
      const e = await one<{ client_id: string; organization_id: string }>(c, `select client_id, organization_id from ops.engagements where id=$1`, [engagementId]);
      if (!e) throw notFound('engagement');
      const m = await assertClientAccess(ctx, c, e.client_id);
      return createAppointment(c, ctx, m, { engagementId, clientId: e.client_id, contactId: i.contactId ?? null, organizer: i.organizerMembershipId ?? m.id, start, end, timezone: i.timezone, idempotencyKey: i.idempotencyKey });
    });
  } catch (err) {
    const pg = fromPg(err);
    if (pg?.code === 'duplicate') throw conflict('slot_taken', 'The organizer already has a meeting at that time — pick another.');
    throw pg ?? err;
  }
}

/** Inserts an appointment inside the caller's transaction (manual times
 *  and booked holds share this). With OPS_FLAG_CALENDAR on, a job books it
 *  on the calendar; otherwise it is confirmed in the CRM only. */
export async function createAppointment(c: Tx, ctx: Ctx, m: MembershipRef, i: { engagementId: string; clientId: string; contactId: string | null; organizer: string; start: Date; end: Date; timezone: string; idempotencyKey: string }) {
  const dup = await one<{ id: string; status: string }>(c, `select id, status from ops.appointments where organization_id=$1 and idempotency_key=$2`, [m.organizationId, i.idempotencyKey]);
  if (dup) return { id: dup.id, status: dup.status, replayed: true };
  const onCalendar = ctx.cfg.flags.calendar;
  const provider = onCalendar && ctx.providers.calendar.kind === 'google' ? 'google' : ctx.providers.mode === 'fixture' ? 'fixture' : 'internal';
  const a = (await one<{ id: string }>(c,
    `insert into ops.appointments (organization_id, client_id, engagement_id, contact_id, provider, provider_account, environment, status, starts_at, ends_at, timezone, organizer_membership_id, idempotency_key)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
    [m.organizationId, i.clientId, i.engagementId, i.contactId, provider, ctx.providers.calendar.account, ctx.providers.environment,
      onCalendar ? 'reserved' : 'confirmed', i.start, i.end, i.timezone, i.organizer, i.idempotencyKey]))!;
  if (onCalendar) {
    await enqueue(c, { organizationId: m.organizationId, kind: 'calendar.reserve', dedupeKey: `appt:${a.id}:reserve`, payload: { appointmentId: a.id }, correlationId: ctx.correlationId, maxAttempts: 5 });
  }
  await audit(c, ctx, { action: 'appointment.request', subjectType: 'appointment', subjectId: a.id, outcome: 'succeeded', scope: { engagement_id: i.engagementId }, metadata: { timezone: i.timezone } });
  await noteBooking(c, ctx, m.organizationId, i.organizer, i.start);
  // FG-065: reminders are scheduled now and re-checked when they run.
  await scheduleReminders(c, ctx, { id: a.id, organizationId: m.organizationId, startsAt: i.start });
  return { id: a.id, status: onCalendar ? 'reserved' : 'confirmed', replayed: false };
}

export async function executeReserve(ctx: Ctx, appointmentId: string): Promise<void> {
  const a = await one<{ id: string; status: string; starts_at: Date; ends_at: Date; timezone: string; organizer_membership_id: string; organization_id: string; engagement_id: string; client_id: string }>(
    ctx.db, `select * from ops.appointments where id=$1`, [appointmentId]);
  if (!a || a.status !== 'reserved') return;
  const contact = await one<{ email: string | null }>(ctx.db, `select k.email from ops.appointments x join ops.contacts k on k.id=x.contact_id where x.id=$1 and k.archived_at is null`, [a.id]);
  const client = await one<{ name: string }>(ctx.db, `select name from ops.clients where id=$1`, [a.client_id]);
  const cal = ctx.providers.calendar;
  // The contact is invited by the calendar itself (sendUpdates=all), which
  // only happens with OPS_FLAG_CALENDAR on: this job isn't queued otherwise.
  const res = await cal.reserve({ organizer: a.organizer_membership_id, startsAt: a.starts_at, endsAt: a.ends_at, timezone: a.timezone, idempotencyKey: `appt:${a.id}`,
    summary: `Made by Marq × ${client?.name ?? 'client'}`, attendees: contact?.email ? [contact.email] : [] });
  // Post-insert overlap check (ADR-06 step 8): if something else landed in
  // that time meanwhile, take our event back out rather than double-book.
  if (await cal.overlaps({ organizer: a.organizer_membership_id, externalId: res.externalId, startsAt: a.starts_at, endsAt: a.ends_at })) {
    await cal.cancel(res.externalId, a.organizer_membership_id);
    await tx(ctx.db, async (c) => {
      await c.query(`update ops.appointments set status='failed', last_error='The calendar already had something at that time; the invite was withdrawn. Offer new times.', updated_at=now() where id=$1 and status='reserved'`, [a.id]);
      await c.query(`update ops.slot_holds set status='invalid', updated_at=now() where appointment_id=$1`, [a.id]);
      await cancelReminders(c, a.organization_id, a.id, 'calendar overlap');
      await audit(c, { principal: { kind: 'system', organizationId: a.organization_id, reason: 'calendar.reserve' }, correlationId: ctx.correlationId },
        { action: 'appointment.reserve', subjectType: 'appointment', subjectId: a.id, outcome: 'denied', organizationId: a.organization_id, metadata: { reason: 'calendar_overlap' } });
    });
    return;
  }
  await tx(ctx.db, async (c) => {
    await c.query(`update ops.appointments set status='confirmed', external_id=$2, provider_account=$3, conference_url=$4, conference_status=$5, updated_at=now(), version=version+1 where id=$1 and status='reserved'`,
      [a.id, res.externalId, cal.account, res.conferenceUrl, res.conferenceStatus]);
    await emitEvent(c, { organizationId: a.organization_id, name: 'appointment.confirmed', dedupeKey: `appt.confirmed:${a.id}`, engagementId: a.engagement_id, clientId: a.client_id });
    if (res.conferenceStatus === 'pending') {
      await enqueue(c, { organizationId: a.organization_id, kind: 'calendar.meet_poll', dedupeKey: `appt:${a.id}:meet`, payload: { appointmentId: a.id }, correlationId: ctx.correlationId, runAfter: new Date(Date.now() + 5_000), maxAttempts: 8 });
    }
  });
}

export async function markReserveFailed(ctx: Ctx, appointmentId: string, err: unknown) {
  const msg = err instanceof ProviderError ? err.message : String(err);
  await tx(ctx.db, async (c) => {
    const r = await one<{ organization_id: string }>(c, `update ops.appointments set status='failed', last_error=$2, updated_at=now() where id=$1 and status='reserved' returning organization_id`, [appointmentId, msg.slice(0, 300)]);
    if (r) await cancelReminders(c, r.organization_id, appointmentId, 'reservation failed');
  });
}

export async function cancelAppointment(ctx: Ctx, id: string, reason: string) {
  return tx(ctx.db, async (c) => {
    const a = await one<{ client_id: string; status: string; external_id: string | null; organization_id: string; organizer_membership_id: string | null }>(c, `select client_id, status, external_id, organization_id, organizer_membership_id from ops.appointments where id=$1 for update`, [id]);
    if (!a) throw notFound('appointment');
    await assertClientAccess(ctx, c, a.client_id);
    if (a.status === 'cancelled') return { ok: true, replayed: true };
    if (!['requested', 'reserved', 'confirmed', 'failed'].includes(a.status)) throw conflict('bad_state', `This meeting is ${a.status}.`);
    await c.query(`update ops.appointments set status='cancelled', outcome=$2, updated_at=now(), version=version+1 where id=$1`, [id, reason]);
    await c.query(`update ops.slot_holds set status='released', updated_at=now() where appointment_id=$1`, [id]);
    await cancelReminders(c, a.organization_id, id, reason === 'rescheduled' ? 'rescheduled' : 'cancelled');
    if (a.external_id && ctx.cfg.flags.calendar) await enqueue(c, { organizationId: a.organization_id, kind: 'calendar.cancel', dedupeKey: `appt:${id}:cancel`, payload: { externalId: a.external_id, organizer: a.organizer_membership_id }, correlationId: ctx.correlationId });
    await audit(c, ctx, { action: 'appointment.cancel', subjectType: 'appointment', subjectId: id, outcome: 'succeeded' });
    return { ok: true, replayed: false };
  });
}

export async function rescheduleAppointment(ctx: Ctx, id: string, i: { startsAt: string; durationMinutes: number; timezone: string; idempotencyKey: string }) {
  const a = await one<{ engagement_id: string; contact_id: string | null; organizer_membership_id: string; status: string; rescheduled_to: string | null }>(ctx.db, `select engagement_id, contact_id, organizer_membership_id, status, null as rescheduled_to from ops.appointments where id=$1`, [id]);
  if (!a) throw notFound('appointment');
  const fresh = await requestAppointment(ctx, a.engagement_id, { ...i, contactId: a.contact_id, organizerMembershipId: a.organizer_membership_id });
  if (!fresh.replayed) {
    await cancelAppointment(ctx, id, 'rescheduled');
    await ctx.db.query(`update ops.appointments set rescheduled_from=$2 where id=$1`, [fresh.id, id]);
  }
  return fresh;
}

export async function recordOutcome(ctx: Ctx, id: string, i: { attended: boolean; outcome: string; nextAction?: string }) {
  return tx(ctx.db, async (c) => {
    const a = await one<{ client_id: string; status: string; engagement_id: string; organization_id: string; starts_at: Date }>(c, `select client_id, status, engagement_id, organization_id, starts_at from ops.appointments where id=$1 for update`, [id]);
    if (!a) throw notFound('appointment');
    await assertClientAccess(ctx, c, a.client_id);
    if (a.status !== 'confirmed' && a.status !== 'completed' && a.status !== 'no_show') throw conflict('bad_state', `This meeting is ${a.status}.`);
    await c.query(`update ops.appointments set status=$2, attended=$3, outcome=$4, next_action=$5, updated_at=now(), version=version+1 where id=$1`,
      [id, i.attended ? 'completed' : 'no_show', i.attended, i.outcome, i.nextAction ?? null]);
    await cancelReminders(c, a.organization_id, id, i.attended ? 'meeting held' : 'no-show');
    if (i.nextAction) await c.query(`update ops.engagements set next_action=$2, updated_at=now() where id=$1`, [a.engagement_id, i.nextAction]);
    await audit(c, ctx, { action: 'appointment.outcome', subjectType: 'appointment', subjectId: id, outcome: 'succeeded', metadata: { attended: i.attended } });
    await emitEvent(c, { organizationId: a.organization_id, name: i.attended ? 'meeting.attended' : 'meeting.no_show', dedupeKey: `appt.outcome:${id}`, engagementId: a.engagement_id, clientId: a.client_id });
    return { ok: true };
  });
}

/** Calendar link from the client record (sender-reviewed delivery). */
export async function draftCalendarLink(ctx: Ctx, appointmentId: string) {
  return tx(ctx.db, async (c) => {
    const a = await one<{ client_id: string; engagement_id: string; contact_id: string | null; starts_at: Date; timezone: string; conference_url: string | null; status: string; organization_id: string }>(c, `select * from ops.appointments where id=$1`, [appointmentId]);
    if (!a) throw notFound('appointment');
    await assertClientAccess(ctx, c, a.client_id);
    if (a.status !== 'confirmed' || !a.contact_id) throw conflict('not_confirmed', 'Only a confirmed meeting with a contact can be sent.');
    const when = new Intl.DateTimeFormat('en-US', { timeZone: a.timezone, dateStyle: 'full', timeStyle: 'short' }).format(a.starts_at);
    return createDeliveryDraft(c, ctx, {
      organizationId: a.organization_id, clientId: a.client_id, engagementId: a.engagement_id, contactId: a.contact_id, kind: 'calendar_link',
      subjectType: 'appointment', subjectId: appointmentId,
      payload: { subject: `Our meeting — ${when}`, text: `We're set for ${when} (${a.timezone}).${a.conference_url ? `\nJoin: ${a.conference_url}` : ''}` },
      idempotencyKey: `calendar:${appointmentId}`,
    });
  });
}

export async function appointmentsFor(ctx: Ctx, clientId: string) {
  const m = await assertClientAccess(ctx, ctx.db, clientId);
  const rows = await many<{ id: string }>(ctx.db, `select a.*, m.display_name as organizer_name from ops.appointments a left join ops.memberships m on m.id=a.organizer_membership_id where a.client_id=$1 order by a.starts_at desc nulls last`, [clientId]);
  // Read-only: the reminders queued for each meeting and what became of them.
  const reminders = await remindersForAppointments(ctx.db, m.organizationId, rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, reminders: reminders.filter((x) => x.appointment_id === r.id) }));
}
