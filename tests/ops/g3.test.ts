import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';
import { addDays, localDay } from '../../server/ops/analytics-period';
import { percentile, speedToLead } from '../../server/ops/analytics-calc';
import { targetStatus } from '../../server/ops/delivery-targets';
import { marginOf } from '../../server/ops/proposal-costs';

// G3 (master brief MB-6.11, MB-8.9): owner-only proposal option costs and
// margins (never sent to managers, staff or clients; outside the content
// hash; audited), delivery targets with on-track / at-risk / late from real
// tasks under a controlled clock, and speed to lead (median / p90 per
// channel, "—" when empty). Synthetic fixtures only; no provider is live.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const HALF = [{ label: 'Deposit', percent: 50, dueDays: 0 }, { label: 'Balance', percent: 50, dueDays: 30 }];
/** Every object key anywhere in a JSON value. */
const keysOf = (x: unknown, out: string[] = []): string[] => {
  if (Array.isArray(x)) x.forEach((v) => keysOf(v, out));
  else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) { out.push(k); keysOf(v, out); }
  return out;
};
const costKeys = (x: unknown) => keysOf(x).filter((k) => /cost|margin/i.test(k));

describe('G3 pure rules', () => {
  it('percentile matches percentile_cont; empty is null', () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([7], 0.9)).toBe(7);
    expect(percentile([40, 10, 30, 20], 0.5)).toBe(25);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBeCloseTo(9.1);
  });

  it('speed to lead: median / p90 over contacted leads, per channel; empty → null', () => {
    const t0 = new Date('2026-12-01T10:00:00Z');
    const at = (s: number) => new Date(+t0 + s * 1000);
    const s = speedToLead([
      { channel: 'website', createdAt: t0, firstAttemptAt: at(60) },
      { channel: 'website', createdAt: t0, firstAttemptAt: at(300) },
      { channel: 'website', createdAt: t0, firstAttemptAt: at(3600) },
      { channel: 'website', createdAt: t0, firstAttemptAt: null },
      { channel: 'lie_prospecting', createdAt: t0, firstAttemptAt: null },
    ]);
    const web = s.byChannel.find((g) => g.channel === 'website')!;
    expect(web).toMatchObject({ leads: 4, contacted: 3, notContacted: 1, medianSeconds: 300, p90Seconds: 2940 });
    expect(web.within5Minutes).toMatchObject({ count: 2, denominator: 3, rate: 66.7 });
    const lie = s.byChannel.find((g) => g.channel === 'lie_prospecting')!;
    expect(lie).toMatchObject({ leads: 1, contacted: 0, medianSeconds: null, p90Seconds: null });
    expect(lie.within5Minutes.rate).toBeNull();
    // Bulk-discovered LIE prospects stay out of the headline figures.
    expect(s.overall).toMatchObject({ leads: 4, contacted: 3, notContacted: 1, medianSeconds: 300 });
    const empty = speedToLead([]);
    expect(empty.overall).toMatchObject({ leads: 0, contacted: 0, medianSeconds: null, p90Seconds: null });
    expect(empty.byChannel).toEqual([]);
  });

  it('delivery target status from tasks', () => {
    const base = { today: '2026-12-11', startOn: '2026-12-01' };
    expect(targetStatus({ ...base, targetOn: null, tasks: [{ status: 'todo', doneOn: null }] }).status).toBe('no_target');
    expect(targetStatus({ ...base, targetOn: '2026-12-20', tasks: [] }).status).toBe('not_measurable');
    expect(targetStatus({ ...base, targetOn: '2026-12-10', tasks: [{ status: 'in_progress', doneOn: null }] }).status).toBe('late');
    expect(targetStatus({ ...base, targetOn: '2026-12-20', tasks: [{ status: 'blocked', doneOn: null }, { status: 'done', doneOn: '2026-12-05' }] }).status).toBe('at_risk');
    expect(targetStatus({ ...base, targetOn: '2026-12-13', tasks: [{ status: 'in_progress', doneOn: null }] }).status).toBe('at_risk');
    expect(targetStatus({ ...base, targetOn: '2026-12-13', tasks: [{ status: 'in_review', doneOn: null }, { status: 'done', doneOn: '2026-12-02' }] }).status).toBe('on_track');
    // 10 of 19 days used (53%), 0 of 2 tasks done → behind pace.
    expect(targetStatus({ ...base, targetOn: '2026-12-20', tasks: [{ status: 'todo', doneOn: null }, { status: 'todo', doneOn: null }] }).status).toBe('at_risk');
    expect(targetStatus({ ...base, targetOn: '2026-12-20', tasks: [{ status: 'todo', doneOn: null }, { status: 'done', doneOn: '2026-12-03' }] }).status).toBe('on_track');
    expect(targetStatus({ ...base, targetOn: '2026-12-09', tasks: [{ status: 'done', doneOn: '2026-12-09' }] }).status).toBe('done');
    expect(targetStatus({ ...base, targetOn: '2026-12-08', tasks: [{ status: 'done', doneOn: '2026-12-09' }] }).status).toBe('done_late');
  });

  it('margin is price − cost and its share of price', () => {
    expect(marginOf(260_000, 80_000)).toEqual({ marginMinor: 180_000, marginPercent: 69.2 });
    expect(marginOf(100_000, 120_000)).toEqual({ marginMinor: -20_000, marginPercent: -20 });
    expect(marginOf(0, 0)).toEqual({ marginMinor: 0, marginPercent: null });
    expect(marginOf(100_000, null)).toEqual({ marginMinor: null, marginPercent: null });
  });
});

describeDb('G3: proposal costs, delivery targets, speed to lead', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let otherOwner: Session;
  const v: Record<string, string> = {};
  let n = 0;

  const approvalFor = async (kind: string, subjectId: string) => {
    const list = ok(await owner.get('/api/approvals')) as Array<{ id: string; kind: string; subject_id: string; subject_hash: string }>;
    return list.find((a) => a.kind === kind && a.subject_id === subjectId)!;
  };
  const approve = async (kind: string, subjectId: string) => {
    const a = await approvalFor(kind, subjectId);
    return owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash, reason: null });
  };
  const catalogItem = async (code: string, content: Record<string, unknown>) => {
    const r = ok(await manager.post('/api/catalog/items', { code, name: `Synthetic ${code}`, familyKey: 'g3_svc', phase: 'synthetic', complexity: 'basic', unit: 'flat', content: { description: 'Synthetic fixture', ...content } }), `item ${code}`);
    ok(await manager.post(`/api/catalog/versions/${r.versionId}/submit`, {}), `submit ${code}`);
    expect(ok(await approve('catalog_version', r.versionId)).status).toBe('approved');
    return r.versionId as string;
  };
  const engagement = async () => {
    n += 1;
    const email = `riley${n}@g3-${n}.example`;
    const lead = ok(await manager.post('/api/leads', { businessName: `G3 Co ${n}`, contactName: `Riley ${n}`, contactEmail: email }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    return { clientId: conv.clientId as string, engagementId: conv.engagementId as string, contactId: conv.contactId as string, email };
  };
  const audits = async (action: string, outcome = 'succeeded') => (await h.db.query(
    `select actor_id, subject_id, metadata, subject_version from ops.audit_events where action=$1 and outcome=$2 order by occurred_at, id`, [action, outcome])).rows;
  const row = async (id: string) => (await h.db.query(`select * from ops.proposal_versions where id=$1`, [id])).rows[0];
  const grant = async (clientId: string) => h.db.query(`insert into ops.client_access (organization_id, client_id, membership_id, granted_by) values ($1,$2,$3,$4)`, [h.orgId, clientId, staff.membershipId, owner.membershipId]);

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@g3.test', 'owner');
    manager = await h.user('manager@g3.test', 'manager');
    staff = await h.user('staff@g3.test', 'staff');
    otherOwner = await h.user('owner@other-g3.test', 'owner', { orgId: h.org2Id });
    await owner.stepUp();
    ok(await manager.post('/api/catalog/families', { key: 'g3_svc', title: 'G3 synthetic services' }));
    v.A = await catalogItem('G3-A', { priceMinMinor: 100_000, priceMaxMinor: 100_000, costEstimateMinor: 40_000 });
    v.B = await catalogItem('G3-B', { priceMinMinor: 50_000, priceMaxMinor: 80_000, costEstimateMinor: 20_000 });
    v.N = await catalogItem('G3-N', { priceMinMinor: 30_000, priceMaxMinor: 30_000 });
  });
  afterAll(async () => { await h?.close(); });

  it('owner sees cost and margin per option, prefilled from the catalog estimate; changes are versioned and audited', async () => {
    const e = await engagement();
    const p = ok(await manager.post(`/api/engagements/${e.engagementId}/proposal-options`, { currency: 'usd', scope: 'G3 scope', paymentPlan: HALF, options: [
      { name: 'Essential', lines: [{ catalogVersionId: v.A, quantity: 1 }] },
      { name: 'Growth', lines: [{ catalogVersionId: v.A, quantity: 1 }, { catalogVersionId: v.B, quantity: 2, pricePoint: 'max' }] },
      { name: 'Scale', lines: [{ catalogVersionId: v.A, quantity: 1 }, { catalogVersionId: v.N, quantity: 1 }] },
    ] }), 'create');
    v.P1 = p.id;
    v.E1 = e.engagementId;
    v.E1client = e.clientId;
    v.E1email = e.email;
    const c0 = ok(await owner.get(`/api/proposals/${p.id}/costs`));
    expect(c0.options.map((o: any) => [o.key, o.priceMinor, o.costMinor, o.costSource, o.marginMinor, o.marginPercent])).toEqual([
      ['option-1', 100_000, 40_000, 'catalog_estimate', 60_000, 60],
      ['option-2', 260_000, 80_000, 'catalog_estimate', 180_000, 69.2],
      ['option-3', 130_000, null, null, null, null],
    ]);
    expect(c0.options[2].estimateMissing).toEqual(['G3-N']);
    // Nothing is stored until the owner saves a cost.
    expect((await h.db.query(`select count(*)::int n from ops.proposal_option_costs`)).rows[0].n).toBe(0);
    const c1 = ok(await owner.put(`/api/proposals/${p.id}/costs/option-3`, { costMinor: 51_111, note: 'Contractor quote', expectedVersion: 0 }));
    expect(c1.options[2]).toMatchObject({ costMinor: 51_111, costSource: 'owner', marginMinor: 78_889, marginPercent: 60.7, costVersion: 1, costNote: 'Contractor quote' });
    const stale = await owner.put(`/api/proposals/${p.id}/costs/option-3`, { costMinor: 1, expectedVersion: 0 });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('stale');
    const c2 = ok(await owner.put(`/api/proposals/${p.id}/costs/option-3`, { costMinor: 61_111, expectedVersion: 1 }));
    expect(c2.options[2]).toMatchObject({ costMinor: 61_111, costVersion: 2, marginMinor: 68_889 });
    expect((await owner.put(`/api/proposals/${p.id}/costs/option-9`, { costMinor: 1, expectedVersion: 0 })).status).toBe(422);
    expect((await owner.put(`/api/proposals/${p.id}/costs/option-1`, { costMinor: -1, expectedVersion: 0 })).status).toBe(400);
    expect((await owner.put(`/api/proposals/${p.id}/costs/option-1`, { costMinor: 1, expectedVersion: 0, priceMinor: 5 })).status).toBe(400);
    const a = (await audits('proposal.cost_set')).filter((x) => x.subject_id === p.id);
    expect(a.map((x) => [x.metadata.option, x.metadata.fromMinor, x.metadata.toMinor, x.subject_version])).toEqual([['option-3', null, 51_111, 1], ['option-3', 51_111, 61_111, 2]]);
    expect(a.every((x) => x.actor_id === owner.membershipId)).toBe(true);
  });

  it('managers, staff, clients and other organizations never receive a cost', async () => {
    await grant(v.E1client);
    for (const s of [manager, staff]) {
      const r = await s.get(`/api/proposals/${v.P1}/costs`);
      expect(r.status).toBe(403);
      expect(costKeys(r.body)).toEqual([]);
      expect((await s.put(`/api/proposals/${v.P1}/costs/option-1`, { costMinor: 1, expectedVersion: 0 })).status).toBe(403);
      const com = ok(await s.get(`/api/engagements/${v.E1}/commercial`), 'commercial');
      expect(com.proposals.length).toBeGreaterThan(0);
      expect(costKeys(com)).toEqual([]);
      expect(costKeys(ok(await s.get(`/api/engagements/${v.E1}/proposal-builder`)))).toEqual([]);
    }
    expect((await audits('proposal.costs', 'denied')).map((x) => x.actor_id)).toEqual([manager.membershipId, staff.membershipId]);
    expect((await audits('proposal.cost_set', 'denied')).map((x) => x.actor_id)).toEqual([manager.membershipId, staff.membershipId]);
    // The owner's own commercial panel carries no cost either: costs come only from /costs.
    expect(costKeys(ok(await owner.get(`/api/engagements/${v.E1}/commercial`)))).toEqual([]);
    expect((await otherOwner.get(`/api/proposals/${v.P1}/costs`)).status).toBe(404);
    expect((await otherOwner.put(`/api/proposals/${v.P1}/costs/option-1`, { costMinor: 1, expectedVersion: 0 })).status).toBe(404);
    const client = await h.user(v.E1email, 'client', { clientId: v.E1client });
    expect((await client.get(`/api/proposals/${v.P1}/costs`)).status).toBe(403);
    ok(await manager.post(`/api/proposals/${v.P1}/submit`, {}));
    expect(ok(await approve('proposal', v.P1)).status).toBe('approved');
    const home = ok(await client.get('/api/portal'));
    expect(home.proposals.length).toBe(1);
    expect(costKeys(home)).toEqual([]);
    expect(JSON.stringify(home)).not.toMatch(/51111|61111/);
  });

  it('the content hash ignores costs: approval and acceptance hashes are unaffected by cost edits', async () => {
    const before = await row(v.P1);
    expect(before.status).toBe('approved');
    ok(await owner.put(`/api/proposals/${v.P1}/costs/option-1`, { costMinor: 45_000, expectedVersion: 0 }));
    const mid = await row(v.P1);
    expect(mid.content_hash).toBe(before.content_hash);
    expect(mid.approved_hash).toBe(before.approved_hash);
    expect(mid.options).toEqual(before.options);
    const client = await h.user(`again-${v.E1email}`, 'client', { clientId: v.E1client });
    const acc = ok(await client.post(`/api/portal/proposals/${v.P1}/accept`, { contentHash: before.content_hash, option: 'option-2' }));
    expect(acc).toMatchObject({ ok: true, option: 'option-2', totalMinor: 260_000 });
    const accepted = await row(v.P1);
    ok(await owner.put(`/api/proposals/${v.P1}/costs/option-2`, { costMinor: 90_000, expectedVersion: 0 }));
    const after = await row(v.P1);
    expect(after.accepted_hash).toBe(accepted.accepted_hash);
    expect(after.content_hash).toBe(before.content_hash);
    // Costs are keyed to this proposal version only.
    expect((await h.db.query(`select distinct proposal_version_id from ops.proposal_option_costs`)).rows.map((r: any) => r.proposal_version_id)).toEqual([v.P1]);
  });

  it('speed to lead: median and p90 per channel in Made by Marq; recorded attempts are audited; empty is null', async () => {
    const mk = async (name: string, channel: string, minutesAgo: number) => {
      const l = ok(await manager.post('/api/leads', { businessName: name, contactEmail: `${name.replace(/\W/g, '').toLowerCase()}@speed.example`, attribution: { channel } }));
      const at = new Date(Date.now() - minutesAgo * 60_000);
      await h.db.query(`update ops.leads set received_at=$2 where id=$1`, [l.id, at]);
      return { id: l.id as string, at };
    };
    const attempt = (s: Session, id: string, at: Date, plusSec: number, channel = 'phone') =>
      s.post(`/api/leads/${id}/contact-attempts`, { channel, attemptedAt: new Date(+at + plusSec * 1000).toISOString() });
    const w1 = await mk('Speed Web One', 'website_test', 180);
    const w2 = await mk('Speed Web Two', 'website_test', 180);
    const w3 = await mk('Speed Web Three', 'website_test', 180);
    await mk('Speed Web Four', 'website_test', 180);
    const r1 = await mk('Speed Referral', 'referral_test', 120);
    ok(await attempt(manager, w1.id, w1.at, 60));
    ok(await attempt(owner, w2.id, w2.at, 300, 'email'));
    ok(await attempt(manager, w3.id, w3.at, 3600));
    ok(await attempt(manager, w3.id, w3.at, 4000)); // a later attempt does not count
    ok(await attempt(manager, r1.id, r1.at, 120));
    // Refusals: staff, other organization, before the lead, in the future, bad channel.
    expect((await attempt(staff, w1.id, w1.at, 10)).status).toBe(403);
    expect((await attempt(otherOwner, w1.id, w1.at, 10)).status).toBe(404);
    expect((await attempt(manager, w1.id, w1.at, -3600)).status).toBe(400);
    expect((await attempt(manager, w1.id, w1.at, 86_400)).status).toBe(400);
    expect((await attempt(manager, w1.id, w1.at, 10, 'carrier_pigeon')).status).toBe(400);
    await expect(h.db.query(`update ops.lead_contact_attempts set note='x'`)).rejects.toThrow(/append-only/);
    expect((await audits('lead.contact_attempt')).length).toBe(5);
    expect(ok(await manager.get(`/api/leads/${w3.id}/contact-attempts`)).length).toBe(2);

    const a = ok(await manager.get('/api/analytics/agency?days=7'));
    expect(a.metricsVersion).toBe('2026-12-11.2');
    const web = a.speedToLead.byChannel.find((g: any) => g.channel === 'website_test');
    expect(web).toMatchObject({ leads: 4, contacted: 3, notContacted: 1, medianSeconds: 300, p90Seconds: 2940 });
    expect(web.within5Minutes).toMatchObject({ count: 2, denominator: 3 });
    expect(a.speedToLead.byChannel.find((g: any) => g.channel === 'referral_test')).toMatchObject({ leads: 1, contacted: 1, medianSeconds: 120, p90Seconds: 120 });
    // Another organization sees nothing of ours: empty → null, never 0.
    const o = ok(await otherOwner.get('/api/analytics/agency?days=7'));
    expect(o.speedToLead.overall).toMatchObject({ leads: 0, contacted: 0, medianSeconds: null, p90Seconds: null });
    expect(o.speedToLead.overall.within5Minutes.rate).toBeNull();
    expect(o.speedToLead.byChannel).toEqual([]);
    expect((await staff.get('/api/analytics/agency?days=7')).status).toBe(403);
  });

  it('delivery targets: plan dates, set/adjust by owner or manager (audited), staff read only, at risk and late with a controlled clock', async () => {
    const tz = h.cfg.scheduling.timezone;
    const today = localDay(h.clock.now, tz);
    const e = await engagement();
    const q = async (sql: string, p: unknown[]) => (await h.db.query(sql, p)).rows[0]?.id as string;
    const project = await q(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'G3 Launch',$4) returning id`, [h.orgId, e.clientId, e.engagementId, owner.membershipId]);
    const plan = await q(`insert into ops.plan_versions (organization_id, client_id, project_id, version, status, content_hash, created_by, approved_at) values ($1,$2,$3,1,'approved','h',$4,now()) returning id`,
      [h.orgId, e.clientId, project, owner.membershipId]);
    const planDue = new Date(`${addDays(today, 10)}T18:00:00Z`);
    await h.db.query(`insert into ops.plan_milestones (organization_id, plan_version_id, key, title, due_at) values ($1,$2,'launch','Website launch',$3), ($1,$2,'brand','Brand and design',null)`, [h.orgId, plan, planDue]);
    const task = (title: string, origin: string, ref: string | null, status = 'todo') => q(
      `insert into ops.tasks (organization_id, client_id, project_id, title, origin, origin_ref, status, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [h.orgId, e.clientId, project, title, origin, ref, status, owner.membershipId]);
    const launch = await task('Launch the website', 'milestone', 'launch');
    const build = await task('Build pages', 'manual', null);
    const brand = await task('Brand board', 'milestone', 'brand', 'in_progress');
    await h.db.query(`insert into ops.task_dependencies (organization_id, project_id, task_id, depends_on_task_id) values ($1,$2,$3,$4)`, [h.orgId, project, launch, build]);
    const map = async (s: Session = owner) => ok(await s.get(`/api/studio/projects/${project}/map`), 'map').header.delivery;
    const put = (s: Session, body: Record<string, unknown>) => s.put(`/api/studio/projects/${project}/targets`, { note: null, ...body });

    let d = await map();
    expect(d.canSet).toBe(true);
    expect(d.project).toMatchObject({ title: 'Project delivery', targetOn: null, status: 'no_target' });
    const ms = (key: string) => d.milestones.find((x: any) => x.milestoneKey === key);
    expect(ms('launch')).toMatchObject({ source: 'plan', targetOn: localDay(planDue, tz), status: 'on_track' });
    expect(ms('brand')).toMatchObject({ source: null, targetOn: null, status: 'no_target', reason: 'No target set.' });

    // Staff (with access) read the targets but cannot set them.
    await grant(e.clientId);
    const sd = await map(staff);
    expect(sd.canSet).toBe(false);
    expect((await put(staff, { milestoneKey: 'brand', targetOn: addDays(today, 1), expectedVersion: 0 })).status).toBe(403);
    expect((await audits('delivery_target.set', 'denied')).map((x) => x.actor_id)).toEqual([staff.membershipId]);
    expect((await put(otherOwner, { milestoneKey: null, targetOn: addDays(today, 5), expectedVersion: 0 })).status).toBe(404);
    expect((await put(manager, { milestoneKey: 'nope', targetOn: addDays(today, 5), expectedVersion: 0 })).status).toBe(422);
    expect((await put(manager, { milestoneKey: null, targetOn: '2026-02-30', expectedVersion: 0 })).status).toBe(400);
    expect((await put(manager, { milestoneKey: null, targetOn: addDays(today, -30), expectedVersion: 0 })).status).toBe(422);

    // Manager sets brand for tomorrow: in progress, not in review → at risk.
    expect(ok(await put(manager, { milestoneKey: 'brand', targetOn: addDays(today, 1), expectedVersion: 0 })).version).toBe(1);
    expect((await put(manager, { milestoneKey: 'brand', targetOn: addDays(today, 2), expectedVersion: 0 })).status).toBe(409);
    ok(await put(owner, { milestoneKey: null, targetOn: addDays(today, 20), note: 'Day 20 launch', expectedVersion: 0 }));
    ok(await put(owner, { milestoneKey: 'launch', targetOn: addDays(today, 3), expectedVersion: 0 }));
    d = await map();
    expect(ms('brand')).toMatchObject({ source: 'set', status: 'at_risk', version: 1 });
    expect(ms('launch')).toMatchObject({ source: 'set', targetOn: addDays(today, 3), planOn: localDay(planDue, tz), status: 'on_track' });
    expect(d.project).toMatchObject({ targetOn: addDays(today, 20), note: 'Day 20 launch', status: 'on_track' });

    // A blocked prerequisite puts the milestone and the project at risk.
    await h.db.query(`update ops.tasks set status='blocked' where id=$1`, [build]);
    d = await map();
    expect(ms('launch').status).toBe('at_risk');
    expect(d.project.status).toBe('at_risk');
    await h.db.query(`update ops.tasks set status='todo' where id=$1`, [build]);

    // Five days later: launch (target +3) and brand (target +1) are late.
    h.clock.advance(5 * 86_400_000);
    d = await map();
    expect(ms('launch').status).toBe('late');
    expect(ms('brand').status).toBe('late');
    expect(ms('brand').reason).toMatch(/Target passed 4 day\(s\) ago; 0 of 1 task done/);
    // Brand finished now: done late. Clearing the launch target falls back to the plan date.
    await h.db.query(`update ops.tasks set status='done', updated_at=$2 where id=$1`, [brand, h.clock.now]);
    ok(await put(owner, { milestoneKey: 'launch', targetOn: null, expectedVersion: 1 }));
    d = await map();
    expect(ms('brand').status).toBe('done_late');
    expect(ms('launch')).toMatchObject({ source: 'plan', targetOn: localDay(planDue, tz) });
    const set = await audits('delivery_target.set');
    expect(set.map((x) => [x.metadata.milestone, x.metadata.to])).toEqual([['brand', addDays(today, 1)], [null, addDays(today, 20)], ['launch', addDays(today, 3)]]);
    expect((await audits('delivery_target.clear')).map((x) => x.metadata)).toEqual([{ milestone: 'launch', from: addDays(today, 3) }]);
    // Other organization cannot read the map.
    expect((await otherOwner.get(`/api/studio/projects/${project}/map`)).status).toBe(404);
  });
});
