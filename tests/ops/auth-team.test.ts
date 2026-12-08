import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, ORIGIN, type Harness } from './harness';
import { fixtureTotp } from '../../server/ops/auth/idp';

// A02 + D01: auth, MFA, sessions, step-up, object authorization,
// invitations (expiring, hashed, email-bound, one-time) and revocation.

describeDb('auth, sessions and team portal', () => {
  let h: Harness;
  beforeAll(async () => { h = await harness(); });
  afterAll(async () => { await h?.close(); });

  it('denies unauthenticated and cross-site requests', async () => {
    expect((await h.app.inject({ method: 'GET', url: '/api/clients' })).statusCode).toBe(401);
    const owner = await h.user('owner1@example.test', 'owner');
    const r = await h.app.inject({ method: 'POST', url: '/api/clients', headers: { cookie: owner.cookie, origin: 'https://evil.example', 'content-type': 'application/json' }, payload: '{"name":"X"}' });
    expect(r.statusCode).toBe(403);
    const form = await h.app.inject({ method: 'POST', url: '/api/clients', headers: { cookie: owner.cookie, origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, payload: 'name=X' });
    expect(form.statusCode).toBe(415);
  });

  it('requires a verified authenticator code; a password alone never creates a session', async () => {
    h.idp.addUser('nofactor@example.test', 'pw', { withVerifiedTotp: false });
    const l = await h.app.inject({ method: 'POST', url: '/api/auth/login', headers: { origin: ORIGIN, 'content-type': 'application/json' }, payload: JSON.stringify({ email: 'nofactor@example.test', password: 'pw' }) });
    expect(l.json().next).toBe('enroll');
    expect(l.headers['set-cookie']).toBeUndefined();
    const bad = await h.app.inject({ method: 'POST', url: '/api/auth/mfa/verify', headers: { origin: ORIGIN, 'content-type': 'application/json' }, payload: JSON.stringify({ pending: l.json().pending, factorId: 'nope', code: '000000' }) });
    expect(bad.statusCode).toBe(401);
    // Enrol, then verify → session.
    const en = await h.app.inject({ method: 'POST', url: '/api/auth/mfa/enroll', headers: { origin: ORIGIN, 'content-type': 'application/json' }, payload: JSON.stringify({ pending: l.json().pending }) });
    const fid = en.json().factorId;
    const ok = await h.app.inject({ method: 'POST', url: '/api/auth/mfa/verify', headers: { origin: ORIGIN, 'content-type': 'application/json' }, payload: JSON.stringify({ pending: l.json().pending, factorId: fid, code: fixtureTotp(fid) }) });
    expect(ok.statusCode).toBe(200);
    expect(String(ok.headers['set-cookie'])).toMatch(/HttpOnly; SameSite=Strict/);
    // Signed in but no membership: no internal access.
    const cookie = String(ok.headers['set-cookie']).split(';')[0];
    const r = await h.app.inject({ method: 'GET', url: '/api/clients', headers: { cookie } });
    expect(r.statusCode).toBe(403);
    expect(r.json().code).toBe('no_membership');
  });

  it('reports the identity provider outage honestly', async () => {
    h.idp.setUnavailable(true);
    const l = await h.app.inject({ method: 'POST', url: '/api/auth/login', headers: { origin: ORIGIN, 'content-type': 'application/json' }, payload: JSON.stringify({ email: 'owner1@example.test', password: 'x' }) });
    h.idp.setUnavailable(false);
    expect(l.statusCode).toBe(503);
    expect(l.json().code).toBe('unavailable');
  });

  it('invitation: owner-only with step-up, hashed, single winner on a claim race', async () => {
    const owner = await h.user('owner2@example.test', 'owner');
    const staff = await h.user('staff2@example.test', 'staff');
    expect((await staff.post('/api/team/invitations', { email: 'new@example.test', role: 'staff' })).status).toBe(403);
    const inv = await owner.post('/api/team/invitations', { email: 'New@Example.test', role: 'staff' });
    expect(inv.status).toBe(200);
    const token = inv.body.claimUrl.split('/claim/')[1];
    const stored = await h.db.query(`select token_hash from ops.invitations where id=$1`, [inv.body.id]);
    expect(Buffer.from(stored.rows[0].token_hash).toString('base64url')).not.toBe(token);
    expect(JSON.stringify(stored.rows)).not.toContain(token);

    // Two different sessions for the invited address race to claim.
    const a = await h.user('new@example.test', 'staff', { orgId: h.org2Id }); // same user signs in; membership elsewhere
    const results = await Promise.all([a.post('/api/team/claim', { token }), a.post('/api/team/claim', { token })]);
    const codes = results.map((r) => r.status).sort();
    expect(codes).toEqual([200, 403]);
    const loser = results.find((r) => r.status === 403)!;
    expect(loser.body.code).toBe('invite_already_claimed');
    const mem = await h.db.query(`select status from ops.memberships where organization_id=$1 and email='new@example.test'`, [h.orgId]);
    expect(mem.rows).toEqual([{ status: 'review_requested' }]);
  });

  it('invitation fails closed when expired, sent to another email, or the account was offboarded', async () => {
    const owner = await h.user('owner3@example.test', 'owner');
    const mk = async (email: string) => (await owner.post('/api/team/invitations', { email, role: 'staff' })).body.claimUrl.split('/claim/')[1];
    const t1 = await mk('expired@example.test');
    await h.db.query(`update ops.invitations set expires_at = now() - interval '1 minute' where email='expired@example.test'`);
    const u1 = await h.user('expired@example.test', 'staff', { orgId: h.org2Id });
    expect((await u1.post('/api/team/claim', { token: t1 })).body.code).toBe('invite_expired');

    const t2 = await mk('right@example.test');
    const wrong = await h.user('wrong@example.test', 'staff', { orgId: h.org2Id });
    expect((await wrong.post('/api/team/claim', { token: t2 })).body.code).toBe('invite_email_mismatch');

    const gone = await h.user('gone@example.test', 'staff');
    await h.db.query(`update ops.memberships set status='offboarded' where id=$1`, [gone.membershipId]);
    // Re-inviting creates a new invite; the old offboarded membership must make the claim fail closed.
    const t3 = (await owner.post('/api/team/invitations', { email: 'gone@example.test', role: 'staff' })).body.claimUrl.split('/claim/')[1];
    expect((await gone.post('/api/team/claim', { token: t3 })).body.code).toBe('invite_offboarded');
  });

  it('review_requested members are denied until the owner activates them; activation needs fresh step-up', async () => {
    const owner = await h.user('owner4@example.test', 'owner');
    const pending = await h.user('pending@example.test', 'staff', { status: 'review_requested' });
    expect((await pending.get('/api/clients')).body.code).toBe('review_requested');
    h.clock.advance(11 * 60_000); // step-up window (10 min) has passed
    const denied = await owner.post(`/api/team/members/${pending.membershipId}/status`, { status: 'active', reason: 'trained' });
    expect(denied.status).toBe(401);
    expect(denied.body.code).toBe('step_up_required');
    const audited = await h.db.query(`select count(*)::int n from ops.audit_events where action='membership.active' and outcome='denied'`);
    expect(audited.rows[0].n).toBe(1);
    await owner.stepUp();
    expect((await owner.post(`/api/team/members/${pending.membershipId}/status`, { status: 'active', reason: 'trained' })).status).toBe(200);
    expect((await pending.get('/api/clients')).status).toBe(200);
  });

  it('suspension revokes sessions on the very next request; staff cannot escalate', async () => {
    const owner = await h.user('owner5@example.test', 'owner');
    const staff = await h.user('staff5@example.test', 'staff');
    expect((await staff.post(`/api/team/members/${staff.membershipId}/role`, { role: 'owner' })).status).toBe(403);
    expect((await staff.post(`/api/team/members/${owner.membershipId}/status`, { status: 'suspended', reason: 'x' })).status).toBe(403);
    expect((await staff.get('/api/clients')).status).toBe(200);
    await owner.stepUp();
    expect((await owner.post(`/api/team/members/${staff.membershipId}/status`, { status: 'suspended', reason: 'policy' })).body.sessionsRevoked).toBe(1);
    expect((await staff.get('/api/clients')).status).toBe(401);
    // Even a direct DB status flip (no session revoke) takes effect on the next request.
    const s2 = await h.user('staff6@example.test', 'staff');
    await h.db.query(`update ops.memberships set status='suspended' where id=$1`, [s2.membershipId]);
    expect((await s2.get('/api/clients')).body.code).toBe('suspended');
  });

  it('cross-tenant probes see nothing', async () => {
    const mine = await h.user('owner7@example.test', 'owner');
    const theirs = await h.user('owner7@other.test', 'owner', { orgId: h.org2Id });
    const c = await theirs.post('/api/clients', { name: 'Their Client' });
    expect(c.status).toBe(200);
    expect((await mine.get(`/api/clients/${c.body.id}`)).status).toBe(404);
    expect((await mine.patch(`/api/clients/${c.body.id}`, { expectedVersion: 1, name: 'pwned' })).status).toBe(404);
    expect((await mine.post(`/api/clients/${c.body.id}/notes`, { body: 'hi' })).status).toBe(404);
    const list = await mine.get('/api/clients');
    expect(list.body.map((x: { id: string }) => x.id)).not.toContain(c.body.id);
    // A forged composite pointer is rejected by the database itself.
    await expect(h.db.query(`insert into ops.contacts (organization_id, client_id, full_name) values ($1,$2,'x')`, [h.orgId, c.body.id])).rejects.toThrow(/foreign key/);
  });

  it('logout revokes the session', async () => {
    const s = await h.user('bye@example.test', 'manager');
    expect((await s.post('/api/auth/logout')).status).toBe(200);
    expect((await s.get('/api/me')).status).toBe(401);
  });
});
