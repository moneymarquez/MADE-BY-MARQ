import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, type Harness } from './harness';
import { authorizeRollback, RollbackRefused } from '../../server/ops/rollback';

// DEV-006 (owner audit log + system status), DEV-008 (rollback approval gate)
// and DEV-009 (staff can download a client's onboarding upload, in scope only).

describe('rollback approval gate', () => {
  const ok = ['0007', '--approval-ref', 'PR#24', '--confirm', '0007'];
  it('refuses without a target, an approval reference or a matching confirmation', () => {
    expect(() => authorizeRollback([], { environment: 'staging' })).toThrow(RollbackRefused);
    expect(() => authorizeRollback(['0007'], { environment: 'staging' })).toThrow(/approval reference/);
    expect(() => authorizeRollback(['0007', '--approval-ref', 'x'], { environment: 'staging' })).toThrow(/approval reference/);
    expect(() => authorizeRollback(['0007', '--approval-ref', 'PR#24'], { environment: 'staging' })).toThrow(/--confirm/);
    expect(() => authorizeRollback(['0007', '--approval-ref', 'PR#24', '--confirm', '0006'], { environment: 'staging' })).toThrow(/--confirm/);
  });
  it('in production also needs the same reference in OPS_ROLLBACK_APPROVAL_REF', () => {
    expect(() => authorizeRollback(ok, { environment: 'production' })).toThrow(/OPS_ROLLBACK_APPROVAL_REF/);
    expect(() => authorizeRollback(ok, { environment: 'production', approvalRefEnv: 'PR#99' })).toThrow(/does not match/);
    expect(authorizeRollback(ok, { environment: 'production', approvalRefEnv: 'PR#24' })).toEqual({ target: '0007', approvalRef: 'PR#24' });
  });
  it('accepts "none" as a full rollback target', () => {
    expect(authorizeRollback(['none', '--approval-ref', 'issue-12', '--confirm', 'none'], { environment: 'staging' })).toEqual({ target: null, approvalRef: 'issue-12' });
  });
});

describeDb('owner audit log, system status and onboarding file download', () => {
  let h: Harness;
  beforeAll(async () => { h = await harness(); });
  afterAll(async () => { await h?.close(); });

  it('audit log is owner-only, shows denials, filters and pages, and stays inside the organization', async () => {
    const owner = await h.user('audit-owner@example.test', 'owner');
    const staff = await h.user('audit-staff@example.test', 'staff');
    const manager = await h.user('audit-manager@example.test', 'manager');
    expect((await staff.get('/api/audit')).status).toBe(403);
    expect((await manager.get('/api/audit')).status).toBe(403);
    expect((await staff.get('/api/system')).status).toBe(403);
    // A scoped denial in this organization and an event in the other one.
    expect((await staff.get('/api/clients/00000000-0000-4000-8000-000000000001')).status).toBe(404);
    await h.db.query(`insert into ops.audit_events (organization_id, actor_kind, action, outcome, correlation_id, metadata) values ($1,'system','other.secret','denied','c1','{}')`, [h.org2Id]);
    const r = await owner.get('/api/audit?outcome=denied&limit=50');
    expect(r.status).toBe(200);
    const actions = r.body.events.map((e: { action: string }) => e.action);
    expect(actions.length).toBeGreaterThan(0);
    expect(r.body.events.every((e: { outcome: string }) => e.outcome === 'denied')).toBe(true);
    expect(actions).not.toContain('other.secret');
    const named = r.body.events.find((e: { actor_name: string | null }) => e.actor_name);
    expect(named?.actor_name).toBe('audit-staff');
    // Prefix filter and paging.
    const auth = await owner.get('/api/audit?action=auth.&limit=1');
    expect(auth.body.events).toHaveLength(1);
    expect(auth.body.events[0].action.startsWith('auth.')).toBe(true);
    expect(auth.body.nextBefore).toBeTruthy();
    const older = await owner.get(`/api/audit?action=auth.&limit=1&before=${encodeURIComponent(new Date(auth.body.nextBefore).toISOString())}`);
    expect(older.status).toBe(200);
    expect((await owner.get('/api/audit?action=DROP%20TABLE')).status).toBe(400);
  });

  it('system status reports modes, flags, migrations and queue without secret values', async () => {
    const owner = await h.user('sys-owner@example.test', 'owner');
    const r = await owner.get('/api/system');
    expect(r.status).toBe(200);
    expect(r.body.migrations.pending).toEqual([]);
    expect(r.body.migrations.drift).toEqual([]);
    expect(r.body.migrations.applied).toBeGreaterThanOrEqual(8);
    expect(typeof r.body.queue.pending).toBe('number');
    expect(typeof r.body.flags).toBe('object');
    expect(Array.isArray(r.body.webhooks)).toBe(true);
    const text = JSON.stringify(r.body);
    for (const secret of [h.cfg.auth.fixtureSecret, h.cfg.databaseUrl].filter(Boolean)) expect(text).not.toContain(String(secret));
  });

  it('staff download a client upload only when the company is theirs; each download is audited', async () => {
    const owner = await h.user('dl-owner@example.test', 'owner');
    const assigned = await h.user('dl-staff@example.test', 'staff');
    const outsider = await h.user('dl-outsider@example.test', 'staff');
    const client = (await h.db.query(`insert into ops.clients (organization_id, name, normalized_name, owner_membership_id) values ($1,'Download Co','download co',$2) returning id`, [h.orgId, assigned.membershipId])).rows[0].id;
    const eng = (await h.db.query(`insert into ops.engagements (organization_id, client_id, sequence, title, stage, owner_membership_id) values ($1,$2,1,'Site','onboarding',$3) returning id`, [h.orgId, client, assigned.membershipId])).rows[0].id;
    const ch = (await h.db.query(`insert into ops.onboarding_checklists (organization_id, client_id, engagement_id, basis) values ($1,$2,$3,'manual_authorized') returning id`, [h.orgId, client, eng])).rows[0].id;
    const key = `orgs/${h.orgId}/clients/${client}/onboarding/x/1700000000000-brand.txt`;
    await h.providers.storage.put(key, Buffer.from('brand guide'), 'text/plain');
    const item = (await h.db.query(`insert into ops.onboarding_items (organization_id, checklist_id, key, title, audience, status, storage_key) values ($1,$2,'brand','Brand guide','client','submitted',$3) returning id`, [h.orgId, ch, key])).rows[0].id;
    const empty = (await h.db.query(`insert into ops.onboarding_items (organization_id, checklist_id, key, title, audience) values ($1,$2,'logo','Logo','client') returning id`, [h.orgId, ch])).rows[0].id;

    const out = await outsider.get(`/api/onboarding-items/${item}/file`);
    expect(out.status).toBe(404);
    const got = await h.app.inject({ method: 'GET', url: `/api/onboarding-items/${item}/file`, headers: { cookie: assigned.cookie } });
    expect(got.statusCode).toBe(200);
    expect(got.body).toBe('brand guide');
    expect(String(got.headers['content-disposition'])).toBe('attachment; filename="brand.txt"');
    expect(got.headers['cache-control']).toBe('no-store');
    expect((await owner.get(`/api/onboarding-items/${empty}/file`)).status).toBe(404);
    const rows = (await h.db.query(`select actor_id, outcome from ops.audit_events where action='onboarding.file_download' and subject_id=$1`, [item])).rows;
    expect(rows).toEqual([{ actor_id: assigned.membershipId, outcome: 'succeeded' }]);
    const denied = (await h.db.query(`select count(*)::int n from ops.audit_events where action='client.access' and outcome='denied' and subject_id=$1 and actor_id=$2`, [client, outsider.membershipId])).rows[0].n;
    expect(denied).toBe(1);
  });
});
