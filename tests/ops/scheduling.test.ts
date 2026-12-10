import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, key, type Harness, type Session } from './harness';
import { sha256hex } from '../../server/ops/crypto';
import { zonedTime } from '../../server/ops/scheduling';

// Issue #20 (DEV-052): per-user calendar connection, offered and held
// times, booking, the Meet link, and sync, on the fixture calendar.
// Nothing here reaches the network.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

describeDb('scheduling (issue #20)', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let engagementId: string;
  let clientId: string;

  const callback = (qs: string) => h.app.inject({ method: 'GET', url: `/api/calendar/google/callback?${qs}` });
  const stateOf = (url: string) => new URL(url).searchParams.get('state')!;
  const offer = async (as: Session = manager) => ok(await as.post(`/api/engagements/${engagementId}/offer`, {}), 'offer') as { offerId: string; organizerMembershipId: string; holds: Array<{ id: string; startsAt: string; endsAt: string; label: string }> };
  const appt = async (id: string) => (await h.db.query(`select * from ops.appointments where id=$1`, [id])).rows[0];
  const releaseAll = () => h.db.query(`update ops.slot_holds set status='released' where status='held'`);

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@example.test', 'owner');
    manager = await h.user('manager@example.test', 'manager');
    const lead = ok(await manager.post('/api/leads', { businessName: 'Slot Co', contactName: 'Sam', contactEmail: 'sam@slot.example' }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    engagementId = conv.engagementId;
    clientId = conv.clientId;
  });
  afterAll(async () => h?.close());

  it('connects a member by their own consent and seals the refresh token', async () => {
    const start = ok(await manager.post('/api/calendar/connect', {}));
    expect(start.url).toMatch(/code_challenge=/);
    const r = await callback(`code=abc&state=${encodeURIComponent(stateOf(start.url))}`);
    expect(r.statusCode).toBe(303);
    expect(r.headers.location).toBe('/app/team?calendar=connected');
    const row = (await h.db.query(`select * from ops.calendar_connections where membership_id=$1`, [manager.membershipId])).rows[0];
    expect(row).toMatchObject({ status: 'active', account_email: 'organizer@fixture.invalid' });
    expect(row.refresh_token_sealed).toMatch(/^v1\./);
    expect(row.refresh_token_sealed).not.toContain('fx-refresh');
    // The state is single use.
    expect((await callback(`code=abc&state=${encodeURIComponent(stateOf(start.url))}`)).headers.location).toBe('/app/team?calendar=expired');
    expect((await callback('code=abc&state=made-up')).headers.location).toBe('/app/team?calendar=expired');
    const status = ok(await manager.get('/api/calendar/connection'));
    expect(status.connection).toMatchObject({ status: 'active', account_email: 'organizer@fixture.invalid' });
    expect(JSON.stringify(status)).not.toContain('refresh');
  });

  it('stores nothing when consent is declined or a permission is unticked', async () => {
    const declined = ok(await owner.post('/api/calendar/connect', {}));
    expect((await callback(`error=access_denied&state=${encodeURIComponent(stateOf(declined.url))}`)).headers.location).toBe('/app/team?calendar=denied');
    const limited = ok(await owner.post('/api/calendar/connect', {}));
    expect((await callback(`code=denied-scopes&state=${encodeURIComponent(stateOf(limited.url))}`)).headers.location).toBe('/app/team?calendar=scopes');
    expect(h.providers.state.revoked).toContain('fx-refresh-limited');
    expect((await h.db.query(`select count(*)::int as n from ops.calendar_connections where membership_id=$1`, [owner.membershipId])).rows[0].n).toBe(0);
  });

  it('offers two held times on different days, never the same time twice', async () => {
    const a = await offer();
    expect(a.holds).toHaveLength(2);
    const [x, y] = a.holds;
    expect(new Date(x.startsAt).toDateString()).not.toBe(new Date(y.startsAt).toDateString());
    expect(new Date(x.startsAt).getTime()).toBeGreaterThan(Date.now() + 23 * 3_600_000);
    expect(x.label).toMatch(/M[SD]T/);
    const b = await offer();
    expect(b.holds.map((s) => s.startsAt)).not.toContain(x.startsAt);
    const held = ok(await manager.get(`/api/engagements/${engagementId}/holds`)) as any[];
    expect(held).toHaveLength(4);
    ok(await manager.post(`/api/offers/${b.offerId}/release`, {}));
    expect((ok(await manager.get(`/api/engagements/${engagementId}/holds`)) as any[])).toHaveLength(2);
    await releaseAll();
  });

  it('refuses overlapping live holds in the database itself', async () => {
    const a = await offer();
    const s = a.holds[0];
    await expect(h.db.query(
      `insert into ops.slot_holds (organization_id, organizer_membership_id, starts_at, ends_at, timezone, expires_at, offer_id)
       values ($1,$2,$3::timestamptz + interval '5 minutes',$4,'UTC',now() + interval '1 hour',$5)`,
      [h.orgId, manager.membershipId, s.startsAt, s.endsAt, randomUUID()])).rejects.toMatchObject({ code: '23P01' });
    await releaseAll();
  });

  it('skips busy calendar times and offers nothing when the calendar is down', async () => {
    const first = (await offer()).holds[0];
    await releaseAll();
    h.providers.state.busy.set(manager.membershipId, [{ start: new Date(first.startsAt), end: new Date(first.endsAt) }]);
    const next = (await offer()).holds[0];
    expect(next.startsAt).not.toBe(first.startsAt);
    await releaseAll();
    h.providers.state.busy.delete(manager.membershipId);
    h.providers.state.outages.add('calendar');
    try {
      const r = await manager.post(`/api/engagements/${engagementId}/offer`, {});
      expect(r.status).toBe(503);
      expect((await h.db.query(`select count(*)::int as n from ops.slot_holds where status='held'`)).rows[0].n).toBe(0);
    } finally {
      h.providers.state.outages.delete('calendar');
    }
  });

  it('books a hold: one appointment, sibling released, event with a Meet link', async () => {
    const a = await offer();
    const k = key();
    const booked = ok(await manager.post(`/api/holds/${a.holds[0].id}/book`, { idempotencyKey: k }), 'book');
    expect(booked.status).toBe('reserved');
    const again = ok(await manager.post(`/api/holds/${a.holds[0].id}/book`, { idempotencyKey: key() }));
    expect(again).toMatchObject({ appointmentId: booked.appointmentId, replayed: true });
    const holds = (await h.db.query(`select id, status from ops.slot_holds where offer_id=$1`, [a.offerId])).rows;
    expect(Object.fromEntries(holds.map((x) => [x.id, x.status]))).toEqual({ [a.holds[0].id]: 'booked', [a.holds[1].id]: 'released' });
    await h.work();
    const row = await appt(booked.appointmentId);
    expect(row).toMatchObject({ status: 'confirmed', conference_status: 'ready', organizer_membership_id: manager.membershipId });
    expect(row.conference_url).toMatch(/^https:\/\/meet\.fixture\.invalid\//);
    expect(row.starts_at.toISOString()).toBe(a.holds[0].startsAt);
  });

  it('refuses a hold the calendar filled since the offer, and an expired hold', async () => {
    const a = await offer();
    h.providers.state.busy.set(manager.membershipId, [{ start: new Date(a.holds[0].startsAt), end: new Date(a.holds[0].endsAt) }]);
    const r = await manager.post(`/api/holds/${a.holds[0].id}/book`, { idempotencyKey: key() });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('slot_taken');
    expect((await h.db.query(`select status from ops.slot_holds where id=$1`, [a.holds[0].id])).rows[0].status).toBe('invalid');
    h.providers.state.busy.delete(manager.membershipId);

    await h.db.query(`update ops.slot_holds set expires_at=now() - interval '1 minute' where id=$1`, [a.holds[1].id]);
    const late = await manager.post(`/api/holds/${a.holds[1].id}/book`, { idempotencyKey: key() });
    expect(late.status).toBe(409);
    expect(late.body.code).toBe('hold_expired');
    await releaseAll();
  });

  it('withdraws the invite when something landed on the calendar after the insert', async () => {
    const a = await offer();
    const booked = ok(await manager.post(`/api/holds/${a.holds[0].id}/book`, { idempotencyKey: key() }));
    h.providers.state.busy.set(manager.membershipId, [{ start: new Date(a.holds[0].startsAt), end: new Date(a.holds[0].endsAt) }]);
    try {
      await h.work();
    } finally {
      h.providers.state.busy.delete(manager.membershipId);
    }
    const row = await appt(booked.appointmentId);
    expect(row.status).toBe('failed');
    expect(row.last_error).toMatch(/withdrawn/);
    const ev = [...h.providers.state.reservations.values()].find((x) => x.startsAt.toISOString() === a.holds[0].startsAt && x.organizer === manager.membershipId);
    expect(ev?.cancelled).toBe(true);
    await releaseAll();
  });

  it('polls for a Meet link that Google creates later', async () => {
    h.providers.state.meetPending = true;
    const a = await offer();
    const booked = ok(await manager.post(`/api/holds/${a.holds[0].id}/book`, { idempotencyKey: key() }));
    await h.work();
    h.providers.state.meetPending = false;
    expect((await appt(booked.appointmentId)).conference_status).toBe('pending');
    const ext = (await appt(booked.appointmentId)).external_id;
    h.providers.state.reservations.get(ext)!.conferenceStatus = 'ready';
    await h.db.query(`update ops.outbox_jobs set run_after=now() where kind='calendar.meet_poll'`);
    await h.work();
    const row = await appt(booked.appointmentId);
    expect(row.conference_status).toBe('ready');
    expect(row.conference_url).toMatch(/meet\.fixture\.invalid/);
    await releaseAll();
  });

  it('applies a cancellation made in Google Calendar, via an authenticated push', async () => {
    const a = await offer();
    const booked = ok(await manager.post(`/api/holds/${a.holds[0].id}/book`, { idempotencyKey: key() }));
    await h.work();
    const ext = (await appt(booked.appointmentId)).external_id as string;
    const conn = (await h.db.query(`select id from ops.calendar_connections where membership_id=$1`, [manager.membershipId])).rows[0].id;
    const channelId = randomUUID();
    await h.db.query(`insert into ops.calendar_sync (organization_id, connection_id, channel_id, channel_token_hash, resource_id) values ($1,$2,$3,$4,'res')`, [h.orgId, conn, channelId, sha256hex('chan-token')]);
    const push = (token: string, state = 'exists') => h.app.inject({ method: 'POST', url: '/api/webhooks/google-calendar', headers: { 'x-goog-channel-id': channelId, 'x-goog-channel-token': token, 'x-goog-resource-state': state } });
    expect((await push('wrong')).statusCode).toBe(404);
    expect((await push('chan-token', 'sync')).statusCode).toBe(200);
    h.providers.state.calendarChanges.set(manager.membershipId, [{ externalId: ext, status: 'cancelled', startsAt: null, endsAt: null, conferenceUrl: null, conferenceStatus: 'none' }]);
    expect((await push('chan-token')).statusCode).toBe(200);
    await h.work();
    const row = await appt(booked.appointmentId);
    expect(row).toMatchObject({ status: 'cancelled', outcome: 'Cancelled in Google Calendar' });
    expect((await h.db.query(`select status from ops.slot_holds where appointment_id=$1`, [booked.appointmentId])).rows[0].status).toBe('released');
    expect((await h.db.query(`select sync_token from ops.calendar_sync where channel_id=$1`, [channelId])).rows[0].sync_token).toMatch(/^fx_sync_/);
  });

  it('cancelling in the CRM removes the event for its organizer', async () => {
    const a = await offer();
    const booked = ok(await manager.post(`/api/holds/${a.holds[0].id}/book`, { idempotencyKey: key() }));
    await h.work();
    ok(await manager.post(`/api/appointments/${booked.appointmentId}/cancel`, { reason: 'client asked' }));
    await h.work();
    const ext = (await appt(booked.appointmentId)).external_id;
    expect(h.providers.state.reservations.get(ext)?.cancelled).toBe(true);
    const job = (await h.db.query(`select payload from ops.outbox_jobs where kind='calendar.cancel' order by created_at desc limit 1`)).rows[0];
    expect(job.payload.organizer).toBe(manager.membershipId);
  });

  it('disconnecting revokes the grant and erases the stored token', async () => {
    ok(await manager.post('/api/calendar/disconnect', {}));
    expect(h.providers.state.revoked).toContain('fx-refresh-abc');
    const row = (await h.db.query(`select status, refresh_token_sealed from ops.calendar_connections where membership_id=$1`, [manager.membershipId])).rows[0];
    expect(row).toEqual({ status: 'disconnected', refresh_token_sealed: null });
    expect((await h.db.query(`select count(*)::int as n from ops.calendar_sync where status='active'`)).rows[0].n).toBe(0);
    expect(clientId).toBeTruthy();
  });

  // Owner decisions on #35: 1-hour default, up to 2 hours per offer, and a busy-day heads-up.
  it('offers 1-hour calls by default and 2-hour calls on request, never longer', async () => {
    await releaseAll();
    const a = await offer();
    for (const x of a.holds) expect(Date.parse(x.endsAt) - Date.parse(x.startsAt)).toBe(60 * 60_000);
    await releaseAll();
    const b = ok(await manager.post(`/api/engagements/${engagementId}/offer`, { minutes: 120 }), 'offer 120');
    expect(b.minutes).toBe(120);
    for (const x of b.holds) expect(Date.parse(x.endsAt) - Date.parse(x.startsAt)).toBe(120 * 60_000);
    await releaseAll();
    for (const minutes of [135, 150, 10]) expect((await manager.post(`/api/engagements/${engagementId}/offer`, { minutes })).status).toBe(400);
    const tooLong = await manager.post(`/api/engagements/${engagementId}/appointments`, { startsAt: new Date(Date.now() + 5 * 86_400_000).toISOString(), durationMinutes: 150, timezone: 'America/Denver', idempotencyKey: key() });
    expect(tooLong.status).toBe(400);
  });

  it('flags a busy day on Overview and emails the owners once, behind the calendar and email flags', async () => {
    const day = zonedTime(2027, 3, 17, 0, 'America/Denver'); // a Wednesday, far from other tests
    const at = (hour: number) => new Date(day.getTime() + hour * 3_600_000).toISOString();
    const book = (as: Session, hour: number) => as.post(`/api/engagements/${engagementId}/appointments`, { startsAt: at(hour), durationMinutes: 60, timezone: 'America/Denver', idempotencyKey: key() });
    const busy = async (as: Session) => (ok(await as.get('/api/overview')).busyDays as any[]).filter((b) => b.day === '2027-03-17');
    const alerts = () => h.providers.state.sentEmails.filter((m) => m.subject.startsWith('Busy day') && /2027-03-1[78]/.test(m.subject));

    ok(await book(manager, 9));
    ok(await book(manager, 11));
    expect(await busy(owner)).toEqual([]);
    await h.work();
    expect(alerts()).toHaveLength(0);
    ok(await book(manager, 14));
    expect(await busy(owner)).toEqual([expect.objectContaining({ day: '2027-03-17', calls: 3, organizerMembershipId: manager.membershipId })]);
    expect(await busy(manager)).toHaveLength(1);
    await h.work();
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toMatchObject({ to: 'owner@example.test', subject: 'Busy day: 3 calls on 2027-03-17' });
    expect(alerts()[0].text).toContain('/app/overview');
    // A fourth call that day sends nothing more.
    ok(await book(manager, 16));
    await h.work();
    expect(alerts()).toHaveLength(1);

    // Email off: the heads-up stays on Overview; the alert is skipped and audited.
    h.cfg.flags.email = false;
    try {
      for (const hr of [9, 11, 14]) ok(await book(owner, hr + 24));
      await h.work();
      expect(alerts()).toHaveLength(1);
      const audit = (await h.db.query(`select outcome, metadata from ops.audit_events where action='scheduling.busy_day_alert' and subject_id=$1`, [owner.membershipId])).rows;
      expect(audit).toEqual([expect.objectContaining({ outcome: 'denied', metadata: expect.objectContaining({ reason: 'email_off', day: '2027-03-18', calls: 3 }) })]);
    } finally {
      h.cfg.flags.email = true;
    }

    // Calendar flag off: no heads-up at all.
    h.cfg.flags.calendar = false;
    try {
      expect(ok(await owner.get('/api/overview')).busyDays).toEqual([]);
    } finally {
      h.cfg.flags.calendar = true;
    }
  });
});
