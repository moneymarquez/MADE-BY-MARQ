import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';

// Regression tests for the independent review of the master run:
// a removed person's queue leases are released at once, and a team member
// cannot tell another organization's portal ticket from a missing one.

describeDb('review fixes', () => {
  let h: Harness;
  let owner: Session;

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@review-fix.test', 'owner');
  }, 60_000);
  afterAll(async () => { await h?.close(); });

  it('removing a person releases their call-queue leases immediately', async () => {
    const rep = await h.user('rep@review-fix.test', 'staff');
    const camp = (await h.db.query(`insert into ops.lie_campaigns (organization_id, name, mode, state) values ($1,'Synthetic','free_scrape','UT') returning id`, [h.orgId])).rows[0].id;
    const b = (await h.db.query(`insert into ops.lie_businesses (organization_id, dedupe_key, name, normalized_name) values ($1,$2,'Synthetic Roofing','synthetic roofing') returning id`, [h.orgId, `rf-${randomUUID()}`])).rows[0].id;
    const opp = (await h.db.query(`insert into ops.lie_opportunities (organization_id, business_id, campaign_id, qualification) values ($1,$2,$3,'{}') returning id`, [h.orgId, b, camp])).rows[0].id;
    await h.db.query(`insert into ops.lie_leases (opportunity_id, organization_id, membership_id, expires_at) values ($1,$2,$3, now() + interval '2 hours')`, [opp, h.orgId, rep.membershipId]);
    await owner.stepUp();
    const r = await owner.post(`/api/team/people/${rep.membershipId}/remove-access`, { reassignTo: null, reason: 'Synthetic offboarding test' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await h.db.query(`select count(*)::int n from ops.lie_leases where membership_id=$1`, [rep.membershipId])).rows[0].n).toBe(0);
  });

  it("another organization's ticket answers exactly like a missing one", async () => {
    const otherOwner = await h.user('owner2@review-fix.test', 'owner', { orgId: h.org2Id });
    const otherClient = (await otherOwner.post('/api/clients', { name: 'Other Org Co' })).body.id;
    const t = (await h.db.query(`insert into ops.portal_tickets (organization_id, client_id, kind, title, created_by) values ($1,$2,'help','Synthetic',$3) returning id`, [h.org2Id, otherClient, otherOwner.membershipId])).rows[0].id;
    const mine = (await owner.post('/api/clients', { name: 'My Co' })).body.id;
    const foreign = await owner.post(`/api/clients/${mine}/portal/tickets/${t}/messages`, { body: 'hello' });
    const missing = await owner.post(`/api/clients/${mine}/portal/tickets/${randomUUID()}/messages`, { body: 'hello' });
    expect(foreign.status).toBe(404);
    const { correlation_id: _a, ...f } = foreign.body; const { correlation_id: _b, ...m } = missing.body;
    expect(f).toEqual(m);
    expect((await h.db.query(`select count(*)::int n from ops.portal_messages where ticket_id=$1`, [t])).rows[0].n).toBe(0);
  });
});
