import { afterAll, beforeAll, expect, it } from 'vitest';
import { FLAG_ENV } from '../../server/ops/config';
import { describeDb, harness, INTAKE_BROKER_SECRET, PAY_BROKER_SECRET, type Harness, type Session } from './harness';

// DEV-120 Scaling Map v1: counts per phase from fixture engagements, the
// lifecycle's own blocker text, staff scoping, gates from real records and
// no secret values in the response. Read-only; no providers are called.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

// Values that must never appear in a map response.
const SECRETS = {
  OPS_RESEND_API_KEY: 're_scalingmap_secret_value_0001',
  OPS_DOCUSEAL_API_KEY: 'docuseal_scalingmap_secret_0002',
  OPS_STRIPE_WEBHOOK_SECRET: 'whsec_scalingmap_secret_0003',
};

describeDb('Scaling Map v1', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  const c: Record<string, string> = {};
  const e: Record<string, string> = {};
  let seq = 0;

  const client = async (name: string, demo = false) =>
    (await h.db.query(`insert into ops.clients (organization_id, name, normalized_name, is_demo) values ($1,$2,$3,$4) returning id`, [h.orgId, name, name.toLowerCase(), demo])).rows[0].id as string;
  const engagement = async (clientId: string, stage: string, opts: { demo?: boolean; status?: string; createdDaysAgo?: number } = {}) =>
    (await h.db.query(`insert into ops.engagements (organization_id, client_id, sequence, title, stage, status, is_demo, created_at) values ($1,$2,$3,$4,$5,$6,$7, now() - make_interval(days => $8)) returning id`,
      [h.orgId, clientId, ++seq, `Engagement ${seq}`, stage, opts.status ?? 'open', opts.demo ?? false, opts.createdDaysAgo ?? 0])).rows[0].id as string;

  beforeAll(async () => {
    h = await harness(SECRETS);
    owner = await h.user('owner@example.test', 'owner');
    manager = await h.user('manager@example.test', 'manager');
    staff = await h.user('staff@example.test', 'staff');
    c.a = await client('Alpha Bakery');
    c.b = await client('Beta Dental');
    c.c = await client('Gamma Gym');
    c.d = await client('Delta Demo', true);
    c.g = await client('Grow Co');
    e.a = await engagement(c.a, 'lead', { createdDaysAgo: 3 }); // no primary contact
    e.b = await engagement(c.b, 'meeting', { createdDaysAgo: 9 }); // no meeting outcome
    e.c = await engagement(c.c, 'execution', { createdDaysAgo: 1 });
    e.d = await engagement(c.d, 'proposal', { demo: true });
    e.g = await engagement(c.g, 'ongoing_service');
    await engagement(c.a, 'ongoing_service', { status: 'completed' }); // not open: not counted

    // Gamma has a project, an approved plan with dependent milestones,
    // dependent tasks, a completed onboarding and a pending plan revision.
    const mid = owner.membershipId;
    await h.db.query(`insert into ops.onboarding_checklists (organization_id, client_id, engagement_id, basis, completed_at) values ($1,$2,$3,'manual_authorized', now())`, [h.orgId, c.c, e.c]);
    const p = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Gamma growth',$4) returning id`, [h.orgId, c.c, e.c, mid])).rows[0].id;
    const v1 = (await h.db.query(`insert into ops.plan_versions (organization_id, client_id, project_id, version, status, content_hash, created_by, approved_by, approved_at) values ($1,$2,$3,1,'approved','h1',$4,$4,now()) returning id`, [h.orgId, c.c, p, mid])).rows[0].id;
    const v2 = (await h.db.query(`insert into ops.plan_versions (organization_id, client_id, project_id, version, status, content_hash, created_by) values ($1,$2,$3,2,'submitted','h2',$4) returning id`, [h.orgId, c.c, p, mid])).rows[0].id;
    await h.db.query(`insert into ops.plan_milestones (organization_id, plan_version_id, key, title, depends_on) values ($1,$2,'site','New website','{}'), ($1,$2,'ads','Ad campaign','{site}')`, [h.orgId, v1]);
    const t1 = (await h.db.query(`insert into ops.tasks (organization_id, client_id, project_id, title, origin, created_by) values ($1,$2,$3,'Build pages','manual',$4) returning id`, [h.orgId, c.c, p, mid])).rows[0].id;
    const t2 = (await h.db.query(`insert into ops.tasks (organization_id, client_id, project_id, title, status, origin, created_by) values ($1,$2,$3,'Launch ads','blocked','manual',$4) returning id`, [h.orgId, c.c, p, mid])).rows[0].id;
    await h.db.query(`insert into ops.task_dependencies (organization_id, project_id, task_id, depends_on_task_id) values ($1,$2,$3,$4)`, [h.orgId, p, t2, t1]);
    await h.db.query(`insert into ops.approvals (organization_id, kind, subject_type, subject_id, subject_hash) values ($1,'plan','plan_version',$2,'h2')`, [h.orgId, v2]);
  });
  afterAll(async () => { await h?.close(); });

  it('counts open engagements per phase and stage, demo data excluded unless asked', async () => {
    const m = ok(await owner.get('/api/scaling-map'));
    const count = (k: string) => m.phases.find((p: any) => p.key === k).count;
    expect(m.phases.map((p: any) => p.key)).toEqual(['attract', 'diagnose', 'commit', 'launch', 'build', 'grow']);
    expect([count('attract'), count('diagnose'), count('commit'), count('launch'), count('build'), count('grow')]).toEqual([1, 1, 0, 0, 1, 1]);
    expect(m.total).toBe(4);
    expect(m.empty).toBe(false);
    expect(m.phases.find((p: any) => p.key === 'build').stages.find((s: any) => s.stage === 'execution').count).toBe(1);
    expect(m.phases.every((p: any) => p.data === 'live' && p.source.table === 'engagements')).toBe(true);
    const withDemo = ok(await owner.get('/api/scaling-map?demo=true'));
    expect(withDemo.phases.find((p: any) => p.key === 'commit').count).toBe(1);
    expect((await owner.get('/api/scaling-map?extra=1')).status).toBe(400);
    // Managers see the same organization view.
    expect(ok(await manager.get('/api/scaling-map')).total).toBe(4);
  });

  it('bottlenecks carry the lifecycle blocker text, oldest first, with age in days', async () => {
    const m = ok(await owner.get('/api/scaling-map'));
    const ids = m.bottlenecks.map((b: any) => b.engagementId);
    expect(ids).toEqual([e.b, e.a, e.c]);
    for (const b of m.bottlenecks) {
      const real = ok(await owner.get(`/api/engagements/${b.engagementId}/blockers`));
      expect(b.blockers).toEqual(real.reasons);
      expect(b.next).toBe(real.next);
    }
    expect(m.bottlenecks[0].ageDays).toBe(9);
    expect(m.bottlenecks[1].blockers).toEqual(['Choose a primary contact with an email address.']);
    // Ongoing service has no next step, so it is never a bottleneck.
    expect(ids).not.toContain(e.g);
  });

  it('pending approvals by kind, integrations not live and planned items are labelled', async () => {
    const m = ok(await owner.get('/api/scaling-map'));
    expect(m.approvals.byKind).toEqual([expect.objectContaining({ kind: 'plan', count: 1, data: 'live' })]);
    const email = m.integrations.notLive.find((x: any) => x.key === 'email');
    expect(email).toMatchObject({ state: 'fixture', control: 'OPS_FLAG_EMAIL' });
    // Every flag plus the two non-flag rows; grows as integrations are added (reminders, reconciliation...).
    expect(m.integrations.notLive).toHaveLength(Object.keys(FLAG_ENV).length + 2);
    expect(m.planned.length).toBeGreaterThan(0);
    expect(m.planned.every((p: any) => p.data === 'planned' && !('source' in p))).toBe(true);
    expect(m.planned.map((p: any) => p.key)).toEqual(expect.arrayContaining(['service_catalog', 'modules', 'diagnostic']));
  });

  it('the client map shows journey, gates from real records, blockers, milestones and approvals', async () => {
    const m = ok(await manager.get(`/api/clients/${c.c}/scaling-map`));
    expect(m.current).toEqual({ engagementId: e.c, stage: 'execution', phase: 'build' });
    const eng = m.engagements[0];
    expect(eng.journey.map((p: any) => p.state)).toEqual(['done', 'done', 'done', 'done', 'current', 'upcoming']);
    const gate = (k: string) => eng.gates.find((g: any) => g.key === k).met;
    expect([gate('proposal'), gate('agreement'), gate('payment'), gate('onboarding'), gate('plan'), gate('releases')]).toEqual([false, false, false, true, true, false]);
    expect(eng.blockers.map((b: any) => b.text)).toEqual(ok(await manager.get(`/api/engagements/${e.c}/blockers`)).reasons);
    expect(eng.milestones.find((x: any) => x.key === 'ads').dependsOn).toEqual([{ key: 'site', title: 'New website' }]);
    expect(eng.tasks.find((t: any) => t.title === 'Launch ads').dependsOn).toEqual(['Build pages']);
    expect(m.approvals.map((a: any) => a.kind)).toEqual(['plan']);
    // A completed earlier engagement shows its journey too.
    const a = ok(await owner.get(`/api/clients/${c.a}/scaling-map`));
    expect(a.engagements).toHaveLength(2);
    expect(a.current.engagementId).toBe(e.a);
    expect(a.engagements[0].gates.every((g: any) => g.met === false)).toBe(true);
  });

  it('staff see only their companies, and other companies are 404', async () => {
    const none = ok(await staff.get('/api/scaling-map'));
    expect(none.total).toBe(0);
    expect(none.empty).toBe(true);
    expect(none.bottlenecks).toEqual([]);
    expect(none.approvals.total).toBe(0);
    expect(none.scope).toBe('your companies');
    expect((await staff.get(`/api/clients/${c.b}/scaling-map`)).status).toBe(404);
    await h.db.query(`insert into ops.client_access (organization_id, membership_id, client_id, granted_by) values ($1,$2,$3,$4)`, [h.orgId, staff.membershipId, c.b, owner.membershipId]);
    const mine = ok(await staff.get('/api/scaling-map'));
    expect(mine.total).toBe(1);
    expect(mine.bottlenecks.map((b: any) => b.clientId)).toEqual([c.b]);
    expect(JSON.stringify(mine)).not.toContain('Alpha Bakery');
    expect(JSON.stringify(mine)).not.toContain('Gamma Gym');
    expect((await staff.get(`/api/clients/${c.b}/scaling-map`)).status).toBe(200);
    expect((await staff.get(`/api/clients/${c.c}/scaling-map`)).status).toBe(404);
  });

  it('refuses client and signed-out callers; an empty organization is reported as empty', async () => {
    const cl = await h.user('client@example.test', 'client', { clientId: c.a });
    expect((await cl.get('/api/scaling-map')).status).toBe(403);
    expect((await cl.get(`/api/clients/${c.a}/scaling-map`)).status).toBe(403);
    expect((await h.app.inject({ method: 'GET', url: '/api/scaling-map' })).statusCode).toBe(401);
    const other = await h.user('owner2@example.test', 'owner', { orgId: h.org2Id });
    const m = ok(await other.get('/api/scaling-map'));
    expect(m.empty).toBe(true);
    expect(m.bottlenecks).toEqual([]);
    expect((await other.get(`/api/clients/${c.a}/scaling-map`)).status).toBe(404);
  });

  it('never includes secret values', async () => {
    const out = JSON.stringify([ok(await owner.get('/api/scaling-map')), ok(await owner.get(`/api/clients/${c.c}/scaling-map`))]);
    const values = [...Object.values(SECRETS), PAY_BROKER_SECRET, INTAKE_BROKER_SECRET, h.cfg.auth.fixtureSecret!, h.cfg.databaseUrl];
    for (const v of values) expect(out).not.toContain(v);
    for (const [k, v] of Object.entries(process.env)) if (v && v.length >= 12 && /SECRET|KEY|TOKEN|PASSWORD|DATABASE_URL/.test(k)) expect(out).not.toContain(v);
  });
});
