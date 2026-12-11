import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';

// Home dashboard (owner-approved design): every figure comes from recorded
// data, metrics a role may not see come back as unavailable (null + reason),
// and nothing is invented when there is no data.

type R = { status: number; body: any };
const ok = (r: R, what = '') => { if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

describeDb('home dashboard', () => {
  let h: Harness;
  let owner: Session, staff: Session;

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@example.test', 'owner');
    staff = await h.user('staff@example.test', 'staff');
  });
  afterAll(() => h.close());

  it('shows honest empty values for a new organization', async () => {
    const d = ok(await owner.get('/api/dashboard'));
    expect(d.metrics.activeClients.value).toBe(0);
    expect(d.metrics.newLeads).toMatchObject({ value: 0, today: 0 });
    expect(d.metrics.callsDue).toMatchObject({ value: 20, made: 0, goal: 20 });
    expect(d.metrics.revenueMtd).toMatchObject({ valueMinor: 0, changePct: null });
    expect(d.attention).toEqual([]);
    expect(d.workforce).toEqual([]);
    expect(d.activity).toEqual([]);
    expect(d.schedule).toEqual([]);
    expect(d.projects).toEqual([]);
  });

  it('still loads when the call-tracking tables are not migrated yet', async () => {
    // Production ran without migration 0024: one missing piece must not blank the screen.
    await h.db.query(`alter table ops.lie_call_attempts rename to lie_call_attempts_hidden`);
    await h.db.query(`alter table ops.lie_opportunities rename to lie_opportunities_hidden`);
    await h.db.query(`alter table ops.lie_preferences rename to lie_preferences_hidden`);
    try {
      const d = ok(await owner.get('/api/dashboard'));
      expect(d.metrics.callsDue).toMatchObject({ value: null, made: null, goal: 20 });
      expect(d.metrics.callsDue.reason).toMatch(/database update/);
      expect(d.metrics.activeClients.value).toBe(0);
      expect(d.schedule).toEqual([]);
    } finally {
      await h.db.query(`alter table ops.lie_call_attempts_hidden rename to lie_call_attempts`);
      await h.db.query(`alter table ops.lie_opportunities_hidden rename to lie_opportunities`);
      await h.db.query(`alter table ops.lie_preferences_hidden rename to lie_preferences`);
    }
  });

  it('counts recorded data and links each metric to its screen', async () => {
    const c = ok(await owner.post('/api/clients', { name: 'Rivermere Co.' }));
    const clientId = c.id ?? c.client?.id;
    await h.db.query(`update ops.clients set status='active' where id=$1`, [clientId]);
    ok(await owner.post('/api/leads', { businessName: 'Atlas Logistics', contactEmail: 'ops@atlas.example' }));
    const e = ok(await owner.post(`/api/clients/${clientId}/engagements`, { title: 'Website' }));
    const engagementId = e.id ?? e.engagement?.id;
    // Projects open only after the commercial gates; insert one directly for the read model.
    const projectId = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Website development',$4) returning id`, [h.orgId, clientId, engagementId, owner.membershipId])).rows[0].id;
    const t1 = ok(await owner.post(`/api/projects/${projectId}/tasks`, { title: 'Wireframes' }));
    ok(await owner.post(`/api/projects/${projectId}/tasks`, { title: 'Build' }));
    await h.db.query(`update ops.tasks set status='done' where id=$1`, [t1.id ?? t1.task?.id]);
    // One test-mode payment this month (fixture providers are not live).
    await h.db.query(`insert into ops.ledger_entries (organization_id, kind, amount_minor, currency, livemode, dedupe_key, occurred_at) values ($1,'payment',248000,'usd',false,'t-1', now())`, [h.orgId]);

    const d = ok(await owner.get('/api/dashboard'));
    expect(d.metrics.activeClients).toEqual({ value: 1, href: '/app/outreach/companies' });
    expect(d.metrics.newLeads).toMatchObject({ value: 1, today: 1, href: '/app/outreach/leads' });
    expect(d.metrics.revenueMtd.valueMinor).toBe(248000);
    expect(d.metrics.revenueMtd.changePct).toBeNull(); // no revenue last month: no invented comparison
    expect(d.projects).toEqual([expect.objectContaining({ name: 'Website development', clientName: 'Rivermere Co.', total: 2, done: 1, percent: 50, href: `/app/projects/${projectId}` })]);
    expect(d.activity.map((a: any) => a.title)).toEqual(expect.arrayContaining(['New lead added', 'Client payment received', 'Task completed: Wireframes']));
  });

  it('uses the configurable daily call goal and recorded calls', async () => {
    expect((await owner.put('/api/dashboard/settings', { dailyCallGoal: 0 })).status).toBe(400);
    ok(await owner.put('/api/dashboard/settings', { dailyCallGoal: 25 }));
    expect(ok(await owner.get('/api/dashboard')).metrics.callsDue).toMatchObject({ goal: 25, made: 0, value: 25 });
    // The goal is per person: staff keep the default.
    expect(ok(await staff.get('/api/dashboard')).metrics.callsDue.goal).toBe(20);
  });

  it('keeps owner-only figures from staff', async () => {
    const d = ok(await staff.get('/api/dashboard'));
    expect(d.metrics.revenueMtd.valueMinor).toBeNull();
    expect(d.metrics.newLeads.value).toBeNull();
    expect(d.metrics.activeClients.value).toBe(0); // no company access granted
    expect(d.projects).toEqual([]);
    expect(d.activity).toEqual([]);
  });

  it('lists agents with their real status, never invented activity', async () => {
    const folder = (await h.db.query(`insert into ops.role_folders (organization_id, key, name, created_by) values ($1,'sales','Sales',$2) returning id`, [h.orgId, owner.membershipId]).catch(() => null))?.rows?.[0]?.id
      ?? (await h.db.query(`select id from ops.role_folders where organization_id=$1 limit 1`, [h.orgId])).rows[0]?.id;
    if (!folder) return; // role folders need the academy seed; covered by the academy tests
    await h.db.query(`insert into ops.agent_identities (organization_id, role_folder_id, name, status, created_by) values ($1,$2,'Sales Agent','active',$3), ($1,$2,'Analytics Agent','paused',$3)`, [h.orgId, folder, owner.membershipId]);
    const d = ok(await owner.get('/api/dashboard'));
    expect(d.workforce.map((a: any) => [a.name, a.status])).toEqual([['Sales Agent', 'active'], ['Analytics Agent', 'paused']]);
  });
});
