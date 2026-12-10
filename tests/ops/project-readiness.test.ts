import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, key, type Harness, type Session } from './harness';

// DEV-101: ONE project-readiness policy (server/ops/readiness.ts) for
// createProject, the New Project candidates and the manual-onboarding gate.
// Standard path: accepted proposal + verified first payment + countersigned
// agreement + completed onboarding. Payment and countersign may be excused
// only by an explicit, owner + step-up, audited per-requirement waiver.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

describeDb('project readiness: one server policy', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let n = 0;

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@readiness.test', 'owner');
    manager = await h.user('manager@readiness.test', 'manager');
  });
  afterAll(async () => { await h?.close(); });

  type State = { proposal?: boolean; payment?: boolean; countersign?: boolean; onboarding?: boolean; manual?: boolean; legacy?: boolean; bare?: boolean; stage?: string };
  /** An engagement with the given facts stored the way the lifecycle stores them. */
  async function fixture(s: State) {
    const name = `Readiness Co ${++n}`;
    const lead = ok(await manager.post('/api/leads', { businessName: name, contactEmail: `r${n}@readiness.example` }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    const e = conv.engagementId as string;
    const q = async (sql: string, p: unknown[]) => (await h.db.query(sql, p)).rows[0]?.id as string;
    const base = [h.orgId, conv.clientId, e];
    if (!s.bare) {
      const pv = await q(`insert into ops.proposal_versions (organization_id, client_id, engagement_id, version, status, currency, line_items, total_minor, scope, content_hash, approved_hash, accepted_hash, accepted_at, created_by)
                          values ($1,$2,$3,1,$4,'usd','[]',100000,'Scope','h1','h1',$5,$6,$7) returning id`,
        [...base, s.proposal ? 'accepted' : 'approved', s.proposal ? 'h1' : null, s.proposal ? new Date() : null, owner.membershipId]);
      const ag = await q(`insert into ops.agreement_versions (organization_id, client_id, engagement_id, proposal_version_id, version, status, template_ref, template_version, parties, content_hash, provider, provider_account, environment, client_signed_at, countersigned_at, countersigned_by, created_by)
                          values ($1,$2,$3,$4,1,$5,'tpl','1','[]','h2','fixture','fixture','fixture',now(),$6,$7,$7) returning id`,
        [...base, pv, s.countersign ? 'countersigned' : 'client_signed', s.countersign ? new Date() : null, owner.membershipId]);
      const sc = await q(`insert into ops.billing_schedules (organization_id, client_id, engagement_id, agreement_version_id, currency, total_minor, merchant_account, livemode)
                          values ($1,$2,$3,$4,'usd',100000,'acct_fixture',false) returning id`, [...base, ag]);
      await q(`insert into ops.billing_installments (organization_id, schedule_id, sequence, amount_minor, currency, due_at, status, paid_at, livemode) values ($1,$2,1,100000,'usd',now(),$3,$4,false) returning id`,
        [h.orgId, sc, s.payment ? 'paid' : 'open', s.payment ? new Date() : null]);
      await q(`insert into ops.onboarding_checklists (organization_id, client_id, engagement_id, basis, completed_at) values ($1,$2,$3,$4,$5) returning id`,
        [...base, s.manual ? 'manual_authorized' : 'payment_verified', s.onboarding ? new Date() : null]);
    }
    if (s.manual) await h.db.query(`update ops.engagements set payment_gate=false, manual_onboarding_reason='Paid by bank transfer', manual_onboarding_by=$2 where id=$1`, [e, owner.membershipId]);
    if (s.legacy) {
      // The pre-DEV-101 engagement-level manual onboarding approval.
      await h.db.query(`insert into ops.approvals (organization_id, kind, subject_type, subject_id, subject_hash, status, requested_by, decided_by, decided_at, reason)
                        values ($1,'manual_onboarding','engagement',$2,'1','approved',$3,$3,now(),'Paid by bank transfer')`, [h.orgId, e, owner.membershipId]);
    }
    await h.db.query(`update ops.engagements set stage=$2 where id=$1`, [e, s.stage ?? 'onboarding']);
    return { e, clientId: conv.clientId as string, name };
  }
  const candidate = async (s: Session, e: string) => (ok(await s.get('/api/project-candidates')) as any[]).find((c) => c.engagement_id === e);
  const waive = (s: Session, e: string, requirement: string, reason = 'Paid by bank transfer') => s.post(`/api/engagements/${e}/requirement-waivers`, { requirement, reason });
  const create = (s: Session, e: string) => s.post(`/api/engagements/${e}/project`, {});

  it('standard path: all four met → 200; candidates agree', async () => {
    const { e } = await fixture({ proposal: true, payment: true, countersign: true, onboarding: true });
    const c = await candidate(manager, e);
    expect(c).toMatchObject({ ready: true, missing: [], proposal_accepted: true, payment_verified: true, countersigned: true, onboarding_complete: true });
    expect(c.items.map((i: any) => [i.key, i.met, i.waiver])).toEqual([['proposal_accepted', true, null], ['payment_verified', true, null], ['countersigned', true, null], ['onboarding_complete', true, null]]);
    const p = ok(await create(manager, e));
    expect(p.replayed).toBe(false);
  });

  it('direct API cannot skip payment or countersign, even after manual onboarding with a legacy approval', async () => {
    for (const [missing, s] of [['payment_verified', { payment: false, countersign: true }], ['countersigned', { payment: true, countersign: false }]] as const) {
      const { e } = await fixture({ proposal: true, onboarding: true, manual: true, legacy: true, ...s });
      const r = await create(owner, e);
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('not_ready');
      expect(r.body.details.missing).toEqual([missing]);
      // The legacy 'engagement' row is not a waiver: the list says the same.
      const c = await candidate(owner, e);
      expect(c.ready).toBe(false);
      expect(c.items.find((i: any) => i.key === missing).waiver).toBeNull();
      expect((await h.db.query(`select count(*)::int n from ops.projects where engagement_id=$1`, [e])).rows[0].n).toBe(0);
    }
    // An unaccepted (only approved) proposal is never enough, and is not waivable.
    const { e } = await fixture({ proposal: false, payment: true, countersign: true, onboarding: true });
    expect((await create(manager, e)).body.details.missing).toEqual(['proposal_accepted']);
  });

  it('owner + step-up waivers let a project start; audited; candidates show them', async () => {
    const { e } = await fixture({ proposal: true, onboarding: true, manual: true, payment: false, countersign: false });
    const w1 = ok(await waive(owner, e, 'payment_verified', 'Paid by bank transfer on 3 Dec'));
    expect(w1.replayed).toBe(false);
    expect((await create(manager, e)).body.details.missing).toEqual(['countersigned']);
    ok(await waive(owner, e, 'countersigned', 'Signed on paper at the meeting'));
    // Idempotent: re-waiving returns the same approval, no new row.
    const again = ok(await waive(owner, e, 'payment_verified', 'Another reason'));
    expect(again).toMatchObject({ approvalId: w1.approvalId, replayed: true });
    const rows = (await h.db.query(`select subject_type, subject_hash, reason, decided_by from ops.approvals where subject_id=$1 and kind='manual_onboarding' order by subject_type`, [e])).rows;
    expect(rows.map((r: any) => [r.subject_type, r.reason, r.decided_by])).toEqual([
      ['project_requirement:countersigned', 'Signed on paper at the meeting', owner.membershipId],
      ['project_requirement:payment_verified', 'Paid by bank transfer on 3 Dec', owner.membershipId],
    ]);
    const audits = (await h.db.query(`select metadata from ops.audit_events where action='project.requirement_waived' and subject_id=$1 and outcome='succeeded' order by metadata->>'requirement'`, [e])).rows;
    expect(audits.map((a: any) => [a.metadata.requirement, a.metadata.reason])).toEqual([['countersigned', 'Signed on paper at the meeting'], ['payment_verified', 'Paid by bank transfer on 3 Dec']]);
    const c = await candidate(manager, e);
    expect(c.ready).toBe(true);
    const pay = c.items.find((i: any) => i.key === 'payment_verified');
    expect(pay).toMatchObject({ met: false, waiver: { approvalId: w1.approvalId, reason: 'Paid by bank transfer on 3 Dec', decidedBy: owner.membershipId } });
    expect(Date.parse(pay.waiver.decidedAt)).not.toBeNaN();
    ok(await create(manager, e));
  });

  it('a waiver bound to another engagement or with a forged hash does not count (fail closed)', async () => {
    const a = await fixture({ proposal: true, onboarding: true, payment: false, countersign: true });
    const b = await fixture({ proposal: true, onboarding: true, payment: false, countersign: true });
    const w = ok(await waive(owner, a.e, 'payment_verified'));
    // Re-point A's waiver row at B without re-binding the hash.
    await h.db.query(`update ops.approvals set subject_id=$2 where id=$1`, [w.approvalId, b.e]);
    expect((await create(manager, b.e)).status).toBe(409);
    expect((await candidate(manager, b.e)).ready).toBe(false);
  });

  it('unauthorized or invalid waiver attempts are refused', async () => {
    const { e, clientId } = await fixture({ proposal: true, onboarding: true, payment: false, countersign: true });
    const staff = await h.user('staff-w@readiness.test', 'staff');
    await owner.stepUp();
    ok(await owner.post(`/api/team/members/${staff.membershipId}/access`, { clientId, grant: true }));
    const client = await h.user('client-w@readiness.test', 'client', { clientId });
    for (const s of [manager, staff, client]) expect((await waive(s, e, 'payment_verified')).status).toBe(403);
    // Owner without a fresh step-up.
    const owner2 = await h.user('owner-nostep@readiness.test', 'owner');
    await h.db.query(`update ops.sessions set stepped_up_at=null where user_id=$1`, [owner2.userId]);
    const r = await waive(owner2, e, 'payment_verified');
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('step_up_required');
    expect((await h.db.query(`select count(*)::int n from ops.audit_events where action='project.requirement_waived' and outcome='denied'`)).rows[0].n).toBeGreaterThanOrEqual(4);
    // Reason required; only payment and countersign are waivable; strict body.
    expect((await waive(owner, e, 'payment_verified', '')).status).toBe(400);
    expect((await waive(owner, e, 'payment_verified', ' ok ')).status).toBe(400);
    expect((await waive(owner, e, 'proposal_accepted')).status).toBe(400);
    expect((await waive(owner, e, 'onboarding_complete')).status).toBe(400);
    expect((await owner.post(`/api/engagements/${e}/requirement-waivers`, { requirement: 'payment_verified', reason: 'Paid by wire', approved: true })).status).toBe(400);
    expect((await h.db.query(`select count(*)::int n from ops.approvals where subject_id=$1 and subject_type like 'project_requirement:%'`, [e])).rows[0].n).toBe(0);
    expect((await create(manager, e)).status).toBe(409);
  });

  it('staff never create projects; unscoped staff get 404; clients 403', async () => {
    const { e, clientId } = await fixture({ proposal: true, payment: true, countersign: true, onboarding: true });
    const staff = await h.user('staff-p@readiness.test', 'staff');
    await owner.stepUp();
    ok(await owner.post(`/api/team/members/${staff.membershipId}/access`, { clientId, grant: true }));
    const unscoped = await h.user('staff-u@readiness.test', 'staff');
    const client = await h.user('client-p@readiness.test', 'client', { clientId });
    expect((await create(staff, e)).status).toBe(403);
    expect((await create(unscoped, e)).status).toBe(404);
    expect((await create(client, e)).status).toBe(403);
    expect((await h.db.query(`select count(*)::int n from ops.projects where engagement_id=$1`, [e])).rows[0].n).toBe(0);
  });

  it('duplicate prevention: replay returns the same id; concurrent creates make one row', async () => {
    const { e } = await fixture({ proposal: true, payment: true, countersign: true, onboarding: true });
    const results = await Promise.all(Array.from({ length: 6 }, () => create(manager, e)));
    const bodies = results.map((r) => ok(r));
    expect(new Set(bodies.map((b) => b.id)).size).toBe(1);
    expect(bodies.filter((b) => !b.replayed)).toHaveLength(1);
    const replay = ok(await create(owner, e));
    expect(replay).toEqual({ id: bodies[0].id, replayed: true });
    expect((await h.db.query(`select count(*)::int n from ops.projects where engagement_id=$1`, [e])).rows[0].n).toBe(1);
  });

  it('consistency: candidates.ready === createProject succeeds, for every state', async () => {
    const all = { proposal: true, payment: true, countersign: true, onboarding: true };
    const matrix: Array<{ label: string; s: State; waive?: string[]; ready: boolean }> = [
      { label: 'nothing recorded', s: { bare: true }, ready: false },
      { label: 'none met', s: {}, ready: false },
      { label: 'no proposal', s: { ...all, proposal: false }, ready: false },
      { label: 'no payment', s: { ...all, payment: false }, ready: false },
      { label: 'no countersign', s: { ...all, countersign: false }, ready: false },
      { label: 'no onboarding', s: { ...all, onboarding: false }, ready: false },
      { label: 'payment waived', s: { ...all, payment: false }, waive: ['payment_verified'], ready: true },
      { label: 'countersign waived', s: { ...all, countersign: false }, waive: ['countersigned'], ready: true },
      { label: 'both waived', s: { ...all, payment: false, countersign: false }, waive: ['payment_verified', 'countersigned'], ready: true },
      { label: 'wrong one waived', s: { ...all, payment: false }, waive: ['countersigned'], ready: false },
      { label: 'waived, no proposal', s: { ...all, proposal: false, payment: false }, waive: ['payment_verified'], ready: false },
      { label: 'waived, no onboarding', s: { ...all, onboarding: false, countersign: false }, waive: ['countersigned'], ready: false },
      { label: 'manual + legacy only', s: { ...all, payment: false, manual: true, legacy: true }, ready: false },
      { label: 'all met', s: all, ready: true },
    ];
    for (const m of matrix) {
      const { e } = await fixture(m.s);
      for (const w of m.waive ?? []) ok(await waive(owner, e, w), m.label);
      const c = await candidate(manager, e);
      expect(c.ready, m.label).toBe(m.ready);
      expect(c.missing.length === 0, m.label).toBe(m.ready);
      const r = await create(manager, e);
      expect(r.status === 200, `${m.label}: candidates.ready=${c.ready}, create → ${r.status}`).toBe(c.ready);
      if (r.status !== 200) expect(r.body.details.missing, m.label).toEqual(c.missing);
    }
  });

  it('manual onboarding names its waivers; the onboarding gate and project creation agree', async () => {
    const { e } = await fixture({ bare: true, stage: 'payment' });
    // Only the accepted proposal exists (manual path: no agreement, no payment).
    await h.db.query(`insert into ops.proposal_versions (organization_id, client_id, engagement_id, version, status, currency, line_items, total_minor, scope, content_hash, approved_hash, accepted_hash, accepted_at, created_by)
                      select organization_id, client_id, id, 1, 'accepted', 'usd', '[]', 50000, 'Scope', 'h9', 'h9', 'h9', now(), $2 from ops.engagements where id=$1`, [e, owner.membershipId]);
    const url = `/api/engagements/${e}/manual-onboarding`;
    // The body must name at least one waivable requirement, once each.
    for (const body of [{ reason: 'Paid by bank transfer' }, { reason: 'Paid by bank transfer', waive: [] }, { reason: 'Paid by bank transfer', waive: ['payment_verified', 'payment_verified'] },
      { reason: 'Paid by bank transfer', waive: ['proposal_accepted'] }, { reason: 'Paid by bank transfer', waive: ['onboarding_complete'] }, { reason: '', waive: ['payment_verified'] }]) {
      expect((await owner.post(url, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await manager.post(url, { reason: 'Paid by bank transfer', waive: ['payment_verified'] })).status).toBe(403);
    const m = ok(await owner.post(url, { reason: 'Paid by bank transfer', waive: ['payment_verified'] }));
    expect(m.waivers.map((w: any) => w.requirement)).toEqual(['payment_verified']);
    const ver = async () => (await h.db.query(`select version from ops.engagements where id=$1`, [e])).rows[0].version;
    const go = async () => manager.post(`/api/engagements/${e}/transition`, { to: 'onboarding', expectedVersion: await ver(), idempotencyKey: key() });
    // Countersign is unmet and not waived: onboarding entry is blocked, as project creation would be.
    const blocked = await go();
    expect(blocked.status).toBe(409);
    expect(JSON.stringify(blocked.body.details.reasons)).toMatch(/countersign/i);
    ok(await waive(owner, e, 'countersigned', 'Signed on paper'));
    ok(await go());
    ok(await manager.post(`/api/engagements/${e}/onboarding`, {}));
    expect((await create(manager, e)).body.details.missing).toEqual(['onboarding_complete']);
    const items = ok(await manager.get(`/api/engagements/${e}/commercial`)).onboarding as Array<{ id: string }>;
    for (const it of items) ok(await manager.post(`/api/onboarding-items/${it.id}`, { status: 'accepted' }));
    expect((await candidate(manager, e)).ready).toBe(true);
    ok(await create(manager, e));
    const acts = (await h.db.query(`select action from ops.audit_events where subject_id=$1 and outcome='succeeded' and action in ('onboarding.manual','project.requirement_waived') order by action`, [e])).rows.map((r: any) => r.action);
    expect(acts).toEqual(['onboarding.manual', 'project.requirement_waived', 'project.requirement_waived']);
  });
});
