import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, key, type Harness, type Session } from './harness';

// DEV-004 (Outbound panel data and the Overview count) and DEV-005 (the
// client-record edits the UI makes), checked at the API the UI calls.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

describeDb('client-record editing and outbound drafts', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  beforeAll(async () => {
    h = await harness();
    owner = await h.user('rec-owner@example.test', 'owner');
    manager = await h.user('rec-manager@example.test', 'manager');
    staff = await h.user('rec-staff@example.test', 'staff');
  });
  afterAll(async () => { await h?.close(); });

  it('setting a primary contact with email on the engagement clears the questionnaire blocker', async () => {
    const lead = ok(await manager.post('/api/leads', { businessName: 'Primary Co', contactName: 'No Email' }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    const before = ok(await manager.get(`/api/engagements/${conv.engagementId}/blockers`));
    expect(before.reasons).toContain('Choose a primary contact with an email address.');
    // What the UI does: save the contact as primary, then point open engagements at it.
    const c = ok(await manager.post(`/api/clients/${conv.clientId}/contacts`, { fullName: 'Pat Primary', email: 'pat@primary.example', isPrimary: true }));
    const rec = ok(await manager.get(`/api/clients/${conv.clientId}`));
    expect(rec.contacts.filter((x: { is_primary: boolean }) => x.is_primary).map((x: { id: string }) => x.id)).toEqual([c.id]);
    const e = rec.engagements[0];
    ok(await manager.patch(`/api/engagements/${e.id}`, { expectedVersion: e.version, primaryContactId: c.id, nextAction: 'Send questionnaire', nextActionDue: new Date(Date.now() + 86_400_000).toISOString() }));
    const after = ok(await manager.get(`/api/engagements/${conv.engagementId}/blockers`));
    expect(after.reasons).toEqual([]);
    // Staff with the company in scope may edit the next action but not reassign the owner.
    const cl = ok(await manager.get(`/api/clients/${conv.clientId}`)).client;
    expect((await staff.get(`/api/clients/${conv.clientId}`)).status).toBe(404);
    ok(await manager.patch(`/api/clients/${conv.clientId}`, { expectedVersion: cl.version, ownerMembershipId: staff.membershipId }));
    const e2 = ok(await staff.get(`/api/clients/${conv.clientId}`)).engagements[0];
    expect((await staff.patch(`/api/engagements/${e2.id}`, { expectedVersion: e2.version, ownerMembershipId: manager.membershipId })).status).toBe(400);
    ok(await staff.patch(`/api/engagements/${e2.id}`, { expectedVersion: e2.version, nextAction: 'Call Pat' }));
  });

  it('the record lists consent and suppression for its contacts only, and a manager can lift a suppression', async () => {
    const id = ok(await manager.post('/api/clients', { name: 'Consent Co' })).id;
    ok(await manager.post(`/api/clients/${id}/contacts`, { fullName: 'Cara', email: 'cara@consent.example' }));
    const other = ok(await manager.post('/api/clients', { name: 'Other Co' })).id;
    ok(await manager.post(`/api/clients/${other}/contacts`, { fullName: 'Olly', email: 'olly@other.example' }));
    ok(await manager.post('/api/consents', { email: 'olly@other.example', channel: 'email', kind: 'suppression', reason: 'asked', source: 'test' }));
    const s = ok(await manager.post('/api/consents', { email: 'Cara@Consent.example', channel: 'email', kind: 'suppression', reason: 'asked by phone', source: 'ops_client_record' }));
    const rec = ok(await manager.get(`/api/clients/${id}`));
    expect(rec.consents.map((x: { email: string }) => x.email)).toEqual(['cara@consent.example']);
    expect(rec.consents[0].lifted_at).toBeNull();
    expect((await staff.post(`/api/consents/${s.id}/lift`, {})).status).toBe(403);
    ok(await manager.post(`/api/consents/${s.id}/lift`, {}));
    expect(ok(await manager.get(`/api/clients/${id}`)).consents[0].lifted_at).not.toBeNull();
  });

  it('Overview counts drafts awaiting approval; outreach approval is owner-only; staff see no count', async () => {
    const id = ok(await manager.post('/api/clients', { name: 'Outbound Co' })).id;
    const contactId = ok(await manager.post(`/api/clients/${id}/contacts`, { fullName: 'Ola', email: 'ola@outbound.example' })).id;
    const base = ok(await owner.get('/api/overview')).outbound;
    const d = ok(await manager.post(`/api/clients/${id}/deliveries`, { contactId, kind: 'outreach', subject: 'Hello', text: 'Intro', idempotencyKey: key() }));
    const now = ok(await owner.get('/api/overview')).outbound;
    expect(now).toEqual({ drafts: base.drafts + 1, outreach: base.outreach + 1 });
    expect(ok(await staff.get('/api/overview')).outbound).toBeNull();
    const list = ok(await manager.get(`/api/clients/${id}/deliveries`));
    expect(list[0]).toMatchObject({ id: d.id, kind: 'outreach', status: 'draft' });
    const r = await manager.post(`/api/deliveries/${d.id}/approve`, { payloadHash: list[0].payload_hash });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/owner/);
    ok(await owner.post(`/api/deliveries/${d.id}/approve`, { payloadHash: list[0].payload_hash }));
    expect(ok(await owner.get('/api/overview')).outbound.drafts).toBe(base.drafts);
  });
});
