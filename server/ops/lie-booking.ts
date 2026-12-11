import { many, one, tx } from './db';
import type { Tx } from './db';
import type { Ctx, MembershipRef } from './context';
import { internal } from './authz';
import { audit, emitEvent } from './audit';
import { conflict, invalid, notFound } from './errors';
import { normalizeName } from './crypto';
import { openEngagement } from './crm';
import { createAppointment, rescheduleAppointment, validTimeZone } from './appointments';
import { busyFor, candidateSlots } from './scheduling';
import { createDeliveryDraft } from './deliveries';
import { MAX_MEETING_MINUTES } from './config';
import { localTime } from './lie-model';

// LIE booking, inside the Interested drawer. Three explicit actions, each
// visible with its own status: (1) save the prospect to Made by Marq
// (lead → company, contact, engagement), (2) create the meeting with a
// Google Meet (the existing appointment + calendar.reserve job, which uses
// a deterministic event id so a retried or timed-out call reconciles to
// the same event), (3) send the invitation: by the calendar itself when
// OPS_FLAG_CALENDAR is on, otherwise an ICS invitation drafted for owner
// approval (OPS_FLAG_EMAIL governs whether it leaves).

interface OppRow { id: string; organization_id: string; business_id: string; caller_membership_id: string | null; client_id: string | null; contact_id: string | null; engagement_id: string | null; appointment_id: string | null; status: string; campaign_id: string }
async function oppFor(c: Tx | Ctx['db'], m: MembershipRef, id: string, lock = false) {
  const o = await one<OppRow>(c, `select * from ops.lie_opportunities where id=$1 and organization_id=$2 ${lock ? 'for update' : ''}`, [id, m.organizationId]);
  if (!o || (m.role === 'staff' && o.caller_membership_id && o.caller_membership_id !== m.id)) throw notFound('opportunity');
  return o;
}

/** Action 1. Idempotent by opportunity: the same company, contact and
 *  engagement come back on every retry. */
export async function saveProspect(ctx: Ctx, opportunityId: string) {
  const m = internal(ctx);
  return tx(ctx.db, async (c) => {
    const o = await oppFor(c, m, opportunityId, true);
    if (o.engagement_id) return { clientId: o.client_id, contactId: o.contact_id, engagementId: o.engagement_id, replayed: true };
    if (o.status === 'do_not_contact') throw conflict('suppressed', 'This business asked not to be contacted.');
    const b = (await one<{ name: string; website_domain: string | null; phone_e164: string | null; client_id: string | null }>(c, `select name, website_domain, phone_e164, client_id from ops.lie_businesses where id=$1 for update`, [o.business_id]))!;
    const k = await one<{ contact_name: string | null; contact_role: string | null; email: string | null; best_phone: string | null }>(c, `select contact_name, contact_role, email, best_phone from ops.lie_interest where opportunity_id=$1`, [opportunityId]);
    // Reuse an existing company: same business, same domain, or same contact email.
    let clientId = b.client_id;
    if (!clientId && b.website_domain) clientId = (await one<{ id: string }>(c, `select id from ops.clients where organization_id=$1 and domain=$2 and archived_at is null limit 1`, [m.organizationId, b.website_domain]))?.id ?? null;
    if (!clientId && k?.email) clientId = (await one<{ client_id: string }>(c, `select client_id from ops.contacts where organization_id=$1 and email=$2 and archived_at is null limit 1`, [m.organizationId, k.email]))?.client_id ?? null;
    if (!clientId) {
      clientId = (await one<{ id: string }>(c, `insert into ops.clients (organization_id, name, normalized_name, domain, owner_membership_id) values ($1,$2,$3,$4,$5) returning id`,
        [m.organizationId, b.name, normalizeName(b.name), b.website_domain, m.id]))!.id;
      await audit(c, ctx, { action: 'client.create', subjectType: 'client', subjectId: clientId, outcome: 'succeeded', metadata: { from: 'lie', opportunity_id: opportunityId } });
    }
    let contactId: string | null = null;
    if (k?.email) contactId = (await one<{ id: string }>(c, `select id from ops.contacts where client_id=$1 and email=$2 and archived_at is null`, [clientId, k.email]))?.id ?? null;
    if (!contactId && (k?.contact_name || k?.email)) {
      contactId = (await one<{ id: string }>(c, `insert into ops.contacts (organization_id, client_id, full_name, email, phone, title, is_primary) values ($1,$2,$3,$4,$5,$6, not exists (select 1 from ops.contacts where client_id=$2 and is_primary)) returning id`,
        [m.organizationId, clientId, k.contact_name || k.email, k.email, k.best_phone ?? b.phone_e164, k.contact_role]))!.id;
    }
    const open = await one<{ id: string }>(c, `select id from ops.engagements where client_id=$1 and status in ('open','paused')`, [clientId]);
    const engagementId = open?.id ?? (await openEngagement(c, ctx, clientId, { title: `${b.name} — prospecting`, primaryContactId: contactId, ownerMembershipId: m.id })).id;
    const lead = (await one<{ id: string }>(c,
      `insert into ops.leads (organization_id, source, source_ref, dedupe_key, status, business_name, contact_name, contact_email, contact_phone, submitted_snapshot, client_id, contact_id, engagement_id)
       values ($1,'prospecting',$2,$3,'converted',$4,$5,$6,$7,$8,$9,$10,$11)
       on conflict do nothing returning id`,
      [m.organizationId, `lie:${opportunityId}`, b.website_domain ? `domain:${b.website_domain}` : `name:${normalizeName(b.name)}`, b.name, k?.contact_name ?? null, k?.email ?? null, k?.best_phone ?? b.phone_e164,
        JSON.stringify({ lie_opportunity_id: opportunityId, lie_business_id: o.business_id, campaign_id: o.campaign_id }), clientId, contactId, engagementId]))?.id ?? null;
    await c.query(`insert into ops.attributions (organization_id, lead_id, channel, campaign, first_touch) select $1,$2,'outbound_call',$3,true where $2::uuid is not null`, [m.organizationId, lead, o.campaign_id]);
    await c.query(`update ops.lie_opportunities set client_id=$2, contact_id=$3, engagement_id=$4, updated_at=now() where id=$1`, [opportunityId, clientId, contactId, engagementId]);
    await c.query(`update ops.lie_businesses set client_id=$2, lead_id=coalesce(lead_id,$3), updated_at=now() where id=$1`, [o.business_id, clientId, lead]);
    await c.query(`insert into ops.notes (organization_id, client_id, engagement_id, body, author_membership_id) values ($1,$2,$3,$4,$5)`,
      [m.organizationId, clientId, engagementId, `Origin: Lead Intelligence Engine opportunity ${opportunityId} (outbound call).`, m.id]);
    await audit(c, ctx, { action: 'lie.save_prospect', subjectType: 'lie_opportunity', subjectId: opportunityId, outcome: 'succeeded', scope: { client_id: clientId, engagement_id: engagementId } });
    return { clientId, contactId, engagementId, leadId: lead, replayed: false };
  });
}

/** Free times from the organizer's calendar (free/busy), with the caller's
 *  and the prospect's local time for each. */
export async function slots(ctx: Ctx, opportunityId: string, i: { minutes?: number }) {
  const m = internal(ctx);
  const o = await oppFor(ctx.db, m, opportunityId);
  const b = (await one<{ timezone: string | null }>(ctx.db, `select timezone from ops.lie_businesses where id=$1`, [o.business_id]))!;
  const rules = ctx.cfg.scheduling;
  const minutes = i.minutes ?? rules.meetingMinutes;
  if (!Number.isInteger(minutes) || minutes < 15 || minutes > MAX_MEETING_MINUTES || minutes % 15) throw invalid(`A meeting is 15 to ${MAX_MEETING_MINUTES} minutes, in steps of 15.`);
  const now = ctx.now();
  const busy = await busyFor(ctx, ctx.db, m.id, now, new Date(now.getTime() + (rules.horizonDays + 1) * 86_400_000));
  const tz = b.timezone ?? rules.timezone;
  return {
    minutes, organizer_timezone: rules.timezone, prospect_timezone: tz, calendar: ctx.cfg.flags.calendar ? ctx.providers.calendar.kind : 'off',
    slots: candidateSlots(rules, now, busy, minutes).slice(0, 40).map((s) => ({ start: s.start.toISOString(), end: s.end.toISOString(), organizer_local: localTime(rules.timezone, s.start), prospect_local: localTime(tz, s.start) })),
  };
}

export function ics(i: { uid: string; start: Date; end: Date; summary: string; description: string; organizerEmail: string; attendeeEmail: string | null; now: Date }): string {
  const f = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Made by Marq//LIE//EN', 'METHOD:REQUEST', 'BEGIN:VEVENT', `UID:${i.uid}@madebymarquez.com`, `DTSTAMP:${f(i.now)}`, `DTSTART:${f(i.start)}`, `DTEND:${f(i.end)}`,
    `SUMMARY:${esc(i.summary)}`, `DESCRIPTION:${esc(i.description)}`, `ORGANIZER:mailto:${i.organizerEmail}`, ...(i.attendeeEmail ? [`ATTENDEE;ROLE=REQ-PARTICIPANT;RSVP=TRUE:mailto:${i.attendeeEmail}`] : []), 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
}

export interface BookInput { startsAt: string; minutes: number; createMeet: boolean; sendInvite: boolean; idempotencyKey: string }
/** Actions 2 and 3, after re-checking the slot against free/busy. On a
 *  conflict the intake is kept and fresh alternatives are returned. */
export async function book(ctx: Ctx, opportunityId: string, i: BookInput) {
  const m = internal(ctx);
  const start = new Date(i.startsAt);
  if (Number.isNaN(start.getTime())) throw invalid('Pick a time.');
  const end = new Date(start.getTime() + i.minutes * 60_000);
  const o0 = await oppFor(ctx.db, m, opportunityId);
  const prior = await one<{ id: string; appointment_id: string | null }>(ctx.db, `select id, appointment_id from ops.lie_bookings where organization_id=$1 and idempotency_key=$2`, [m.organizationId, i.idempotencyKey]);
  if (prior) return { bookingId: prior.id, appointmentId: prior.appointment_id, replayed: true };
  if (!o0.engagement_id) throw conflict('save_first', 'Save the prospect to Made by Marq first (step 1).');
  if (o0.appointment_id) {
    const a = await one<{ status: string }>(ctx.db, `select status from ops.appointments where id=$1`, [o0.appointment_id]);
    if (a && ['reserved', 'confirmed', 'requested'].includes(a.status)) throw conflict('already_booked', 'This prospect already has a meeting. Reschedule it instead of picking the time again.');
  }
  // Re-check at confirmation.
  const busy = await busyFor(ctx, ctx.db, m.id, new Date(start.getTime() - 3_600_000), new Date(end.getTime() + 3_600_000));
  if (busy.some((x) => x.start < end && x.end > start)) {
    const alt = await slots(ctx, opportunityId, { minutes: i.minutes });
    throw Object.assign(conflict('slot_taken', 'That time was just taken. Pick one of the fresh times; the intake is saved.'), { details: { alternatives: alt.slots.slice(0, 6) } });
  }
  const b = (await one<{ name: string; timezone: string | null }>(ctx.db, `select name, timezone from ops.lie_businesses where id=$1`, [o0.business_id]))!;
  const k = await one<{ email: string | null }>(ctx.db, `select email from ops.lie_interest where opportunity_id=$1`, [opportunityId]);
  if (i.sendInvite && !k?.email) throw invalid('Add the best email in the intake before sending an invitation.');
  const calendarOn = ctx.cfg.flags.calendar;
  return tx(ctx.db, async (c) => {
    const o = await oppFor(c, m, opportunityId, true);
    const appt = await createAppointment(c, ctx, m, { engagementId: o.engagement_id!, clientId: o.client_id!, contactId: o.contact_id, organizer: m.id, start, end, timezone: ctx.cfg.scheduling.timezone, idempotencyKey: `lie:${i.idempotencyKey}` });
    const meet = !i.createMeet ? 'not_requested' : calendarOn ? 'pending' : 'off';
    let invite = !i.sendInvite ? 'not_requested' : calendarOn ? 'pending' : 'pending';
    const bookingId = (await one<{ id: string }>(c,
      `insert into ops.lie_bookings (organization_id, opportunity_id, appointment_id, starts_at, ends_at, organizer_timezone, prospect_timezone, save_status, meet_status, invite_status, idempotency_key, history)
       values ($1,$2,$3,$4,$5,$6,$7,'done',$8,$9,$10,$11) returning id`,
      [m.organizationId, opportunityId, appt.id, start, end, ctx.cfg.scheduling.timezone, b.timezone ?? ctx.cfg.scheduling.timezone, meet, invite, i.idempotencyKey,
        JSON.stringify([{ at: ctx.now().toISOString(), by: m.id, action: 'booked', start: start.toISOString() }])]))!.id;
    let deliveryId: string | null = null, icsText: string | null = null;
    if (i.sendInvite && !calendarOn && o.contact_id) {
      icsText = ics({ uid: bookingId, start, end, summary: `Made by Marq × ${b.name}`, description: 'Meeting with Made by Marq. Join details follow from the organizer if a video link is added.', organizerEmail: m.email, attendeeEmail: k!.email, now: ctx.now() });
      deliveryId = (await createDeliveryDraft(c, ctx, { organizationId: m.organizationId, clientId: o.client_id!, engagementId: o.engagement_id, contactId: o.contact_id, kind: 'calendar_link',
        subjectType: 'lie_booking', subjectId: bookingId, idempotencyKey: `lie.invite:${bookingId}`,
        payload: { subject: `Meeting with Made by Marq — ${localTime(b.timezone ?? ctx.cfg.scheduling.timezone, start)}`, text: `Thanks for taking the call. Here is the meeting we agreed on: ${localTime(b.timezone ?? ctx.cfg.scheduling.timezone, start)}.\n\nA calendar invitation (.ics) is attached.\n\n${icsText}` } })).id;
    } else if (i.sendInvite && !o.contact_id) invite = 'failed';
    await c.query(`update ops.lie_bookings set invite_status=$2, invite_delivery_id=$3, ics=$4 where id=$1`, [bookingId, invite, deliveryId, icsText]);
    await c.query(`update ops.lie_opportunities set status='booked', appointment_id=$2, updated_at=now(), version=version+1 where id=$1`, [opportunityId, appt.id]);
    await c.query(`insert into ops.lie_presales (opportunity_id, organization_id, meeting_at, status) values ($1,$2,$3,'preparing') on conflict (opportunity_id) do update set meeting_at=excluded.meeting_at, updated_at=now()`, [opportunityId, m.organizationId, start]);
    await audit(c, ctx, { action: 'lie.book', subjectType: 'lie_opportunity', subjectId: opportunityId, outcome: 'succeeded', metadata: { appointment_id: appt.id, meet, invite } });
    await emitEvent(c, { organizationId: m.organizationId, name: 'lie.meeting_booked', dedupeKey: `lie.booked:${bookingId}`, engagementId: o.engagement_id!, clientId: o.client_id! });
    return { bookingId, appointmentId: appt.id, appointmentStatus: appt.status, meet, invite, deliveryId, replayed: false };
  });
}

/** Reads the provider-side truth back (appointment status, Meet link,
 *  delivery status) instead of guessing. A timed-out create is reconciled
 *  here before anything is retried. */
export async function bookingStatus(ctx: Ctx, opportunityId: string) {
  const m = internal(ctx);
  await oppFor(ctx.db, m, opportunityId);
  const rows = await many<{ id: string; appointment_id: string | null; meet_status: string; invite_status: string; invite_delivery_id: string | null }>(ctx.db,
    `select * from ops.lie_bookings where opportunity_id=$1 order by created_at desc`, [opportunityId]);
  const out = [];
  for (const r of rows) {
    const a = r.appointment_id ? await one<{ status: string; conference_url: string | null; conference_status: string | null; last_error: string | null; external_id: string | null; starts_at: Date }>(ctx.db,
      `select status, conference_url, conference_status, last_error, external_id, starts_at from ops.appointments where id=$1`, [r.appointment_id]) : null;
    const d = r.invite_delivery_id ? await one<{ status: string; last_error: string | null }>(ctx.db, `select status, last_error from ops.deliveries where id=$1`, [r.invite_delivery_id]) : null;
    let meet = r.meet_status, invite = r.invite_status;
    if (a && meet === 'pending') meet = a.status === 'failed' ? 'failed' : a.conference_status === 'ready' && a.conference_url ? 'ready' : a.conference_status === 'failed' ? 'failed' : 'pending';
    if (a && invite === 'pending' && !r.invite_delivery_id) invite = a.status === 'confirmed' ? 'sent' : a.status === 'failed' ? 'failed' : 'pending';
    if (d && invite === 'pending') invite = d.status === 'sent' ? 'sent' : ['failed', 'blocked', 'cancelled'].includes(d.status) ? 'failed' : 'pending';
    if (a?.status === 'cancelled') invite = invite === 'sent' ? 'cancelled' : invite;
    if (meet !== r.meet_status || invite !== r.invite_status) await ctx.db.query(`update ops.lie_bookings set meet_status=$2, invite_status=$3, updated_at=now() where id=$1`, [r.id, meet, invite]);
    out.push({ ...r, meet_status: meet, invite_status: invite, appointment: a, delivery: d,
      next_step: a?.status === 'failed' ? `The calendar refused the booking: ${a.last_error ?? 'no reason given'}. Pick another time.` : d && d.status === 'draft' ? 'The invitation is drafted and waits for owner approval in Deliveries.' : invite === 'failed' ? 'Add a contact email, then send the invitation again.' : null });
  }
  return out;
}

/** Reschedule reuses the existing appointment flow; the booking keeps its
 *  history and the invite status moves to rescheduled. */
export async function reschedule(ctx: Ctx, opportunityId: string, i: { startsAt: string; minutes: number; idempotencyKey: string }) {
  const m = internal(ctx);
  const o = await oppFor(ctx.db, m, opportunityId);
  if (!o.appointment_id) throw conflict('not_booked', 'There is no meeting to move.');
  if (!validTimeZone(ctx.cfg.scheduling.timezone)) throw invalid('Bad organizer time zone.');
  const fresh = await rescheduleAppointment(ctx, o.appointment_id, { startsAt: i.startsAt, durationMinutes: i.minutes, timezone: ctx.cfg.scheduling.timezone, idempotencyKey: `lie:${i.idempotencyKey}` });
  await ctx.db.query(`update ops.lie_opportunities set appointment_id=$2, updated_at=now() where id=$1`, [opportunityId, fresh.id]);
  await ctx.db.query(`update ops.lie_bookings set appointment_id=$2, starts_at=$3, ends_at=$4, invite_status=case when invite_status in ('sent','pending') then 'rescheduled' else invite_status end,
                      history=history || $5::jsonb, updated_at=now() where opportunity_id=$1 and appointment_id=$6`,
    [opportunityId, fresh.id, new Date(i.startsAt), new Date(new Date(i.startsAt).getTime() + i.minutes * 60_000), JSON.stringify([{ at: ctx.now().toISOString(), by: m.id, action: 'rescheduled', to: i.startsAt }]), o.appointment_id]);
  await ctx.db.query(`update ops.lie_presales set meeting_at=$2, updated_at=now() where opportunity_id=$1`, [opportunityId, new Date(i.startsAt)]);
  return fresh;
}
