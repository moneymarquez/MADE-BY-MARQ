import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';

// Issue #70 A2: someone who was already active when onboarding started (the
// owner, early members) has no onboarding row. Opening their onboarding
// creates one at stage "active", but their role training is not done, and
// the server says so (trainingComplete false) so the step list does not
// tick Role training. Activation and access are unchanged. Synthetic data.

describeDb('onboarding for an active member with no onboarding row', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@i70.test', 'owner');
    manager = await h.user('manager@i70.test', 'manager');
  });
  afterAll(async () => { await h?.close(); });

  it('starts at active with training unfinished, without changing access', async () => {
    for (const s of [owner, manager]) {
      expect((await h.db.query(`select count(*)::int n from ops.team_onboarding where membership_id=$1`, [s.membershipId])).rows[0].n).toBe(0);
      const me = await s.get('/api/team/onboarding/me');
      expect(me.status).toBe(200);
      expect(me.body.stage).toBe('active');
      expect(me.body.training.length).toBeGreaterThan(0);
      expect(me.body.training.every((t: { doneAt: string | null }) => t.doneAt === null)).toBe(true);
      expect(me.body.trainingComplete).toBe(false);
      // Access is what it was: still active, still allowed in.
      const m = (await h.db.query(`select status, role from ops.memberships where id=$1`, [s.membershipId])).rows[0];
      expect(m.status).toBe('active');
      expect((await s.get('/api/clients')).status).toBe(200);
    }
  });

  it('ticks training items while staying active, and reports complete only when all are done', async () => {
    const me = (await owner.get('/api/team/onboarding/me')).body;
    const self = me.training.filter((t: { who: string }) => t.who === 'self');
    expect(self.length).toBeGreaterThan(0);
    let last = me;
    for (const t of self) {
      const r = await owner.post('/api/team/onboarding/me/training', { key: t.key });
      expect(r.status).toBe(200);
      last = r.body;
      expect(last.stage).toBe('active');
    }
    const allSelf = me.training.every((t: { who: string }) => t.who === 'self');
    expect(last.trainingComplete).toBe(allSelf);
    if (!allSelf) {
      // Items the owner certifies are still open, so training is not complete.
      expect(last.training.some((t: { doneAt: string | null }) => t.doneAt === null)).toBe(true);
    }
    expect((await h.db.query(`select status from ops.memberships where id=$1`, [owner.membershipId])).rows[0].status).toBe('active');
  });
});
