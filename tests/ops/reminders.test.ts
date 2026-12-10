import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, key, testConfig, type Harness, type Session } from './harness';
import type { Ctx } from '../../server/ops/context';
import type { OpsFlags } from '../../server/ops/config';
import type { OutboxJob } from '../../server/ops/outbox';
import { enqueue } from '../../server/ops/outbox';
import { executeDelivery } from '../../server/ops/deliveries';
import { applyEventChange } from '../../server/ops/scheduling';
import { cancelReminders, executeReminder, REMINDER_JOB, REMINDER_OFFSETS_MINUTES, renderReminder } from '../../server/ops/reminders';

// Field guide FG-065 / gap N-07: appointment reminders. Fixture providers,
// synthetic people and a fake clock; nothing reaches the network. Calendar
// sync is off here so a booked meeting is confirmed in the CRM at once.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const H = 3_600_000;

describeDb('appointment reminders (FG-065)', () => {
  let h: Harness;
  let owner: Session;
  let base: number;
  let slot = 0;

  /** A distinct, far-off start for each meeting (the organizer can't double-book). */
  const nextStart = () => new Date(base + (3 + slot++) * 24 * H);

  const newClient = async (name: string) => {
    const email = `${name.toLowerCase().replace(/\W+/g, '')}-${randomUUID().slice(0, 6)}@example.test`;
    const lead = ok(await owner.post('/api/leads', { businessName: name, contactName: 'Pat Example', contactEmail: email }), 'lead');
    const conv = ok(await owner.post(`/api/leads/${lead.id}/convert`, {}), 'convert');
    const contactId = (await h.db.query(`select id from ops.contacts where client_id=$1`, [conv.clientId])).rows[0].id as string;
    return { engagementId: conv.engagementId as string, clientId: conv.clientId as string, contactId, email };
  };
  const book = async (c: { engagementId: string; contactId: string }, start = nextStart()) => {
    const r = ok(await owner.post(`/api/engagements/${c.engagementId}/appointments`, { startsAt: start.toISOString(), durationMinutes: 60, timezone: 'America/Denver', contactId: c.contactId, idempotencyKey: key() }), 'book');
    return { id: r.id as string, start };
  };
  const jobs = async (apptId: string) => (await h.db.query(`select * from ops.outbox_jobs where kind=$1 and payload->>'appointmentId'=$2 order by run_after`, [REMINDER_JOB, apptId])).rows as OutboxJob[];
  const deliveries = async (apptId: string) => (await h.db.query(`select * from ops.deliveries where subject_type='appointment_reminder' and subject_id=$1`, [apptId])).rows;
  const ctxAt = (now: Date, flags: Partial<OpsFlags> = {}): Ctx => ({
    db: h.db, cfg: { ...h.cfg, flags: { ...h.cfg.flags, ...flags } }, providers: h.providers, correlationId: `test:${randomUUID()}`, now: () => now,
    principal: { kind: 'system', organizationId: h.orgId, reason: 'test' },
  });
  /** Run a reminder job at the moment it is due (fake clock). */
  const fire = (job: OutboxJob, flags: Partial<OpsFlags> = {}, at?: Date) =>
    executeReminder(ctxAt(at ?? new Date(new Date(String(job.payload.startsAt)).getTime() - Number(job.payload.offsetMinutes) * 60_000 + 60_000), flags), job);
  const sentTo = (email: string) => h.providers.state.sentEmails.filter((m) => m.to === email);
  const ON = { reminders: true, email: true } as const;

  beforeAll(async () => {
    h = await harness({ OPS_FLAG_CALENDAR: '' });
    owner = await h.user('owner@reminders.test', 'owner');
    base = Date.now();
  });
  afterAll(async () => h?.close());

  it('every sending flag is off by default, and staging refuses the automatic script', () => {
    const plain = testConfig({ OPS_FLAG_EMAIL: '', OPS_FLAG_OUTREACH: '', OPS_FLAG_PAYMENTS: '', OPS_FLAG_CALENDAR: '', OPS_FLAG_AGENT_ACTIONS: '', OPS_FLAG_WHATSAPP: '' });
    expect(plain.flags.reminders).toBe(false);
    expect(plain.flags.remindersAuto).toBe(false);
    expect(h.cfg.flags.reminders).toBe(false);
    expect(() => testConfig({ OPS_ENVIRONMENT: 'staging', OPS_FLAG_REMINDERS_AUTO: '1' })).toThrow(/OPS_FLAG_REMINDERS_AUTO is refused on staging/);
  });

  it('booking schedules two reminders keyed by appointment, start and offset', async () => {
    const c = await newClient('Booked Co');
    const a = await book(c);
    const js = await jobs(a.id);
    expect(js).toHaveLength(2);
    expect(js.map((j) => j.status)).toEqual(['pending', 'pending']);
    expect(js.map((j) => (j as any).run_after.getTime())).toEqual(REMINDER_OFFSETS_MINUTES.map((m) => a.start.getTime() - m * 60_000));
    expect(js.map((j) => j.dedupe_key)).toEqual(REMINDER_OFFSETS_MINUTES.map((m) => `appt.reminder:${a.id}:${a.start.toISOString()}:${m}m`));
    // The client record shows them, read-only.
    const rows = ok(await owner.get(`/api/clients/${c.clientId}/appointments`));
    expect(rows[0].reminders.map((r: any) => [r.offset_minutes, r.status])).toEqual([[1440, 'scheduled'], [120, 'scheduled']]);
  });

  it('a reschedule replaces the reminders, and the old ones never fire', async () => {
    const c = await newClient('Moved Co');
    const a = await book(c);
    const old = await jobs(a.id);
    const to = nextStart();
    const fresh = ok(await owner.post(`/api/appointments/${a.id}/reschedule`, { startsAt: to.toISOString(), durationMinutes: 60, timezone: 'America/Denver', idempotencyKey: key() }), 'reschedule');
    expect((await jobs(a.id)).map((j) => [j.status, j.payload.outcome])).toEqual([['cancelled', 'cancelled'], ['cancelled', 'cancelled']]);
    const now = await jobs(fresh.id);
    expect(now).toHaveLength(2);
    expect(now.every((j) => j.payload.startsAt === to.toISOString() && j.status === 'pending')).toBe(true);
    // Even if a worker already held an old job, it re-checks and sends nothing.
    for (const j of old) expect(await fire(j, ON)).toBe('skipped_stale');
    expect(await deliveries(a.id)).toHaveLength(0);
    expect(sentTo(c.email)).toHaveLength(0);
  });

  it('a move in Google Calendar withdraws the old reminders and schedules new ones', async () => {
    const c = await newClient('Synced Co');
    const a = await book(c);
    await h.db.query(`update ops.appointments set external_id='fx-ev-move', provider='fixture' where id=$1`, [a.id]);
    const to = nextStart();
    const organizer = owner.membershipId;
    await applyEventChange(ctxAt(new Date()), h.orgId, organizer, { externalId: 'fx-ev-move', status: 'confirmed', startsAt: to, endsAt: new Date(to.getTime() + H), conferenceUrl: null, conferenceStatus: 'none' });
    const js = await jobs(a.id);
    expect(js.filter((j) => j.status === 'pending').map((j) => j.payload.startsAt)).toEqual([to.toISOString(), to.toISOString()]);
    expect(js.filter((j) => j.status === 'cancelled').map((j) => j.payload.startsAt)).toEqual([a.start.toISOString(), a.start.toISOString()]);
  });

  it('a cancel or a no-show removes pending reminders', async () => {
    const c = await newClient('Cancelled Co');
    const a = await book(c);
    ok(await owner.post(`/api/appointments/${a.id}/cancel`, { reason: 'Client asked' }));
    expect((await jobs(a.id)).map((j) => j.status)).toEqual(['cancelled', 'cancelled']);
    const rows = ok(await owner.get(`/api/clients/${c.clientId}/appointments`));
    expect(rows[0].reminders.map((r: any) => r.status)).toEqual(['cancelled', 'cancelled']);

    const b = await book(c);
    ok(await owner.post(`/api/appointments/${b.id}/outcome`, { attended: false, outcome: 'Did not join' }));
    expect((await jobs(b.id)).map((j) => [j.status, j.payload.reason])).toEqual([['cancelled', 'no-show'], ['cancelled', 'no-show']]);
  });

  it('with a flag off nothing is sent and the reminder is recorded as skipped', async () => {
    const c = await newClient('Flagless Co');
    const a = await book(c);
    const [day, soon] = await jobs(a.id);
    expect(await fire(day)).toBe('skipped_flag_off'); // OPS_FLAG_REMINDERS off (the default)
    expect(await fire(soon, { reminders: true, email: false })).toBe('skipped_flag_off'); // channel flag off
    const after = await jobs(a.id);
    expect(after.map((j) => j.payload.outcome)).toEqual(['skipped_flag_off', 'skipped_flag_off']);
    expect(after[0].payload.reason).toMatch(/OPS_FLAG_REMINDERS/);
    expect(after[1].payload.reason).toMatch(/OPS_FLAG_EMAIL/);
    expect(await deliveries(a.id)).toHaveLength(0);
    expect(sentTo(c.email)).toHaveLength(0);
  });

  it('without consent for email nothing is sent', async () => {
    const c = await newClient('Opted Out Co');
    const a = await book(c);
    ok(await owner.post('/api/consents', { email: c.email, channel: 'email', kind: 'suppression', reason: 'Asked not to be emailed', source: 'test' }));
    const [day] = await jobs(a.id);
    expect(await fire(day, { ...ON, remindersAuto: true })).toBe('skipped_no_consent');
    expect(await deliveries(a.id)).toHaveLength(0);
  });

  it('practice (is_demo) clients get no reminders', async () => {
    const c = await newClient('Practice Co');
    await h.db.query(`update ops.clients set is_demo=true where id=$1`, [c.clientId]);
    const a = await book(c);
    const [day] = await jobs(a.id);
    expect(await fire(day, { ...ON, remindersAuto: true })).toBe('skipped_demo');
    expect(await deliveries(a.id)).toHaveLength(0);
  });

  it('is idempotent: running a reminder twice sends once', async () => {
    const c = await newClient('Twice Co');
    const a = await book(c);
    const [day] = await jobs(a.id);
    expect(await fire(day, { ...ON, remindersAuto: true })).toBe('queued');
    expect(await fire(day, { ...ON, remindersAuto: true })).toBe('queued');
    const ds = await deliveries(a.id);
    expect(ds).toHaveLength(1);
    expect(ds[0].status).toBe('queued');
    const appr = (await h.db.query(`select * from ops.approvals where subject_id=$1`, [ds[0].id])).rows;
    expect(appr).toHaveLength(1);
    expect(appr[0]).toMatchObject({ requested_by_kind: 'system', status: 'approved' });
    // Enqueueing the same reminder again is a no-op (same dedupe key).
    expect((await enqueue(h.db, { organizationId: h.orgId, kind: REMINDER_JOB, dedupeKey: day.dedupe_key, payload: day.payload, correlationId: 'x' })).created).toBe(false);
    await h.work();
    await h.work();
    await executeDelivery(ctxAt(new Date()), ds[0].id);
    expect(sentTo(c.email)).toHaveLength(1);
    expect((await deliveries(a.id))[0].status).toBe('sent');
  });

  it('under D-15 the reminder waits for an approval unless the fixed script is automatic', async () => {
    const c = await newClient('Approval Co');
    const a = await book(c);
    const [day] = await jobs(a.id);
    expect(await fire(day, ON)).toBe('drafted');
    const [d] = await deliveries(a.id);
    expect(d.status).toBe('draft');
    expect(await h.db.query(`select 1 from ops.outbox_jobs where kind='delivery.send' and payload->>'deliveryId'=$1`, [d.id]).then((r) => r.rowCount)).toBe(0);
    expect(sentTo(c.email)).toHaveLength(0);
  });

  it('a past-due reminder after a late reschedule is not sent', async () => {
    const c = await newClient('Late Co');
    const a = await book(c);
    const [day] = await jobs(a.id);
    // The 24-hour reminder was queued to send; then the meeting moves to three hours from now.
    expect(await fire(day, { ...ON, remindersAuto: true })).toBe('queued');
    const [queued] = await deliveries(a.id);
    const soon = new Date(Date.now() + 3 * H);
    const fresh = ok(await owner.post(`/api/appointments/${a.id}/reschedule`, { startsAt: soon.toISOString(), durationMinutes: 60, timezone: 'America/Denver', idempotencyKey: key() }), 'late reschedule');
    expect((await deliveries(a.id))[0].status).toBe('cancelled');
    expect(await h.db.query(`select status from ops.outbox_jobs where kind='delivery.send' and payload->>'deliveryId'=$1`, [queued.id]).then((r) => r.rows[0].status)).toBe('cancelled');
    // Only the 2-hour reminder fits before the new time; the 24-hour one is never scheduled.
    const js = await jobs(fresh.id);
    expect(js.map((j) => j.payload.offsetMinutes)).toEqual([120]);
    // Run late (after the start), it is skipped.
    expect(await fire(js[0], { ...ON, remindersAuto: true }, new Date(soon.getTime() + 60_000))).toBe('skipped_late');
    // Run long after its due time but before the start, also skipped.
    expect(await fire(js[0], { ...ON, remindersAuto: true }, new Date(soon.getTime() - 30 * 60_000))).toBe('skipped_late');
    // A queued reminder whose meeting has moved is withdrawn at the provider step.
    await h.db.query(`update ops.deliveries set status='queued' where id=$1`, [queued.id]);
    expect(await executeDelivery(ctxAt(new Date()), queued.id)).toBe('blocked');
    expect((await deliveries(a.id))[0].status).toBe('cancelled');
    expect(sentTo(c.email)).toHaveLength(0);
  });

  it('keeps each organization to its own reminders', async () => {
    const c = await newClient('Isolated Co');
    const a = await book(c);
    const [day] = await jobs(a.id);
    // A job filed under another organization that names this appointment does nothing.
    const foreign = await enqueue(h.db, { organizationId: h.org2Id, kind: REMINDER_JOB, dedupeKey: `${day.dedupe_key}:foreign`, payload: day.payload, correlationId: 'x', runAfter: new Date(Date.now() + 24 * H) });
    const fj = (await h.db.query(`select * from ops.outbox_jobs where id=$1`, [foreign.id])).rows[0] as OutboxJob;
    expect(await fire(fj, { ...ON, remindersAuto: true })).toBe('skipped_stale');
    expect(await deliveries(a.id)).toHaveLength(0);
    // Cancelling under the other organization leaves this one's reminders alone.
    expect((await cancelReminders(h.db, h.org2Id, a.id, 'x')).jobs).toBe(1); // only its own foreign job
    expect((await jobs(a.id)).filter((j) => j.organization_id === h.orgId).map((j) => j.status)).toEqual(['pending', 'pending']);
    // And the other organization's people can't see this client's meetings.
    const outsider = await h.user('owner@other.test', 'owner', { orgId: h.org2Id });
    expect((await outsider.get(`/api/clients/${c.clientId}/appointments`)).status).toBe(404);
  });

  it('uses the fixed script only: no free-form content reaches the message', async () => {
    const c = await newClient('Script Co');
    const a = await book(c);
    const [, soon] = await jobs(a.id);
    const tampered = { ...soon, payload: { ...soon.payload, text: 'BUY NOW: 50% off', subject: 'Free-form' } };
    expect(await fire(tampered, { ...ON, remindersAuto: true })).toBe('queued');
    const [d] = await deliveries(a.id);
    const appt = (await h.db.query(`select starts_at, timezone, conference_url from ops.appointments where id=$1`, [a.id])).rows[0];
    expect(d.payload).toEqual(renderReminder(appt, 120));
    expect(JSON.stringify(d.payload)).not.toMatch(/BUY NOW|Free-form/);
    expect(d.kind).toBe('calendar_link');
    expect(d.created_by_kind).toBe('system');
    // The renderer takes only the meeting's own time, zone and link.
    expect(renderReminder.length).toBe(2);
  });
});
