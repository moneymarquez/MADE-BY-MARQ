import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';

// Team calendar (MB-2.15): the agenda behind Overview's Today's schedule.
// Managers and owners see every appointment; staff only the ones they
// organize; practice (demo) companies, requested and failed bookings stay out.

type R = { status: number; body: any };
const ok = (r: R, what = '') => { if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

describeDb('team calendar', () => {
  let h: Harness;
  let owner: Session, staff: Session, other: Session;
  const day = 24 * 3600_000;

  async function appt(name: string, at: Date, status: string, organizer: string, demo = false) {
    const c = (await h.db.query(`insert into ops.clients (organization_id, name, normalized_name, is_demo) values ($1,$2,lower($2),$3) returning id`, [h.orgId, name, demo])).rows[0].id;
    const e = (await h.db.query(`insert into ops.engagements (organization_id, client_id, sequence, title, stage) values ($1,$2,1,'E','proposal') returning id`, [h.orgId, c])).rows[0].id;
    await h.db.query(`insert into ops.appointments (organization_id, client_id, engagement_id, provider, provider_account, environment, status, starts_at, ends_at, timezone, organizer_membership_id)
      values ($1,$2,$3,'internal','calendar','fixture',$4,$5,$6,'America/Denver',$7)`, [h.orgId, c, e, status, at, new Date(at.getTime() + 1800_000), organizer]);
  }

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@example.test', 'owner');
    staff = await h.user('staff@example.test', 'staff');
    other = await h.user('other@example.test', 'staff');
    const base = Date.now() + 2 * day;
    await appt('Mine Co', new Date(base), 'confirmed', staff.membershipId);
    await appt('Theirs Co', new Date(base + 3600_000), 'reserved', other.membershipId);
    await appt('Cancelled Co', new Date(base + 7200_000), 'cancelled', staff.membershipId);
    await appt('Requested Co', new Date(base + 10800_000), 'requested', staff.membershipId);
    await appt('Practice Co', new Date(base + 14400_000), 'confirmed', staff.membershipId, true);
    await appt('Far Co', new Date(Date.now() + 20 * day), 'confirmed', staff.membershipId);
  });
  afterAll(() => h.close());

  it('shows owners everyone’s appointments in the window, in order', async () => {
    const d = ok(await owner.get('/api/calendar?days=7'));
    expect(d.scope).toBe('everyone');
    expect(d.timezone).toBeTruthy();
    expect(d.appointments.map((a: any) => a.clientName)).toEqual(['Mine Co', 'Theirs Co', 'Cancelled Co']);
    expect(d.appointments[1]).toMatchObject({ title: 'Proposal review', status: 'reserved', href: expect.stringMatching(/^\/app\/outreach\/client\//) });
    expect(d.appointments[2].status).toBe('cancelled');
  });

  it('shows staff only the appointments they organize', async () => {
    const d = ok(await staff.get('/api/calendar?days=7'));
    expect(d.scope).toBe('mine');
    expect(d.appointments.map((a: any) => a.clientName)).toEqual(['Mine Co', 'Cancelled Co']);
  });

  it('moves the window by date and span', async () => {
    const d = ok(await owner.get('/api/calendar?days=30'));
    expect(d.appointments.map((a: any) => a.clientName)).toContain('Far Co');
    const week = ok(await owner.get('/api/calendar?days=7'));
    const later = ok(await owner.get(`/api/calendar?days=7&from=${week.next}`));
    expect(later.from).toBe(week.next);
    expect(later.appointments.map((a: any) => a.clientName)).not.toContain('Mine Co');
    const back = ok(await owner.get(`/api/calendar?days=7&from=${later.prev}`));
    expect(back.from).toBe(week.from);
  });

  it('refuses malformed ranges and clients', async () => {
    expect((await owner.get('/api/calendar?days=9')).status).toBe(400);
    expect((await owner.get('/api/calendar?from=2026-02-30')).status).toBe(400);
    expect((await owner.get('/api/calendar?from=tomorrow')).status).toBe(400);
    const cid = (await h.db.query(`select id from ops.clients where name='Mine Co'`)).rows[0].id;
    const client = await h.user('client@example.test', 'client', { clientId: cid });
    expect((await client.get('/api/calendar')).status).toBe(403);
  });
});
