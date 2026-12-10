import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, ORIGIN, type Harness, type Session } from './harness';
import { fixtureTotp } from '../../server/ops/auth/idp';

// DEV-062 + FG-133: team person page, onboarding checklist and access
// removal (offboarding). Synthetic people and companies only.

describeDb('team person page, onboarding checklist and access removal', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staffA: Session;
  let staffB: Session;
  let client: Session;
  let clientId: string;
  let client2Id: string;
  let projectId: string;

  const task = async (title: string, assignee: string | null, status = 'todo') =>
    (await h.db.query(`insert into ops.tasks (organization_id, client_id, project_id, title, origin, created_by, assignee_kind, assignee_id, status)
                       values ($1,$2,$3,$4,'manual',$5,$6,$7,$8) returning id`,
      [h.orgId, clientId, projectId, title, owner.membershipId, assignee ? 'membership' : null, assignee, status])).rows[0].id as string;

  /** Signs in again with the password and authenticator, as a removed user would try. */
  const signInAgain = async (s: Session) => {
    const l = await h.app.inject({ method: 'POST', url: '/api/auth/login', headers: { origin: ORIGIN, 'content-type': 'application/json' }, payload: JSON.stringify({ email: s.email, password: 'pw-' + s.email }) });
    const v = await h.app.inject({ method: 'POST', url: '/api/auth/mfa/verify', headers: { origin: ORIGIN, 'content-type': 'application/json' }, payload: JSON.stringify({ pending: l.json().pending, factorId: s.factorId, code: fixtureTotp(s.factorId) }) });
    return String(v.headers['set-cookie']).split(';')[0];
  };

  beforeAll(async () => {
    h = await harness({ OPS_FLAG_EMAIL: '0', OPS_FLAG_OUTREACH: '0', OPS_FLAG_PAYMENTS: '0', OPS_FLAG_CALENDAR: '0', OPS_FLAG_AGENT_ACTIONS: '0', OPS_FLAG_WHATSAPP: '0' });
    owner = await h.user('tp-owner@example.test', 'owner');
    manager = await h.user('tp-manager@example.test', 'manager');
    staffA = await h.user('tp-staff-a@example.test', 'staff');
    staffB = await h.user('tp-staff-b@example.test', 'staff');
    clientId = (await owner.post('/api/clients', { name: 'Synthetic Bakery' })).body.id;
    client2Id = (await owner.post('/api/clients', { name: 'Synthetic Florist' })).body.id;
    client = await h.user('tp-client@example.test', 'client', { clientId });
    const e = (await h.db.query(`insert into ops.engagements (organization_id, client_id, sequence, title, stage) values ($1,$2,99,'E','execution') returning id`, [h.orgId, clientId])).rows[0].id;
    projectId = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Bakery site',$4) returning id`, [h.orgId, clientId, e, owner.membershipId])).rows[0].id;
  }, 60_000);
  afterAll(async () => { await h?.close(); });

  it('owner and manager see any team page; staff only their own; clients never', async () => {
    for (const viewer of [owner, manager]) {
      const r = await viewer.get(`/api/team/people/${staffA.membershipId}`);
      expect(r.status).toBe(200);
      expect(r.body.person).toMatchObject({ id: staffA.membershipId, role: 'staff', status: 'active' });
      expect(r.body.checklist.map((i: { key: string }) => i.key)).toEqual(['access', 'mfa', 'sops_read', 'first_task']);
    }
    // Only the owner sees audit metadata and the removal action.
    expect((await owner.get(`/api/team/people/${staffA.membershipId}`)).body.can.removeAccess).toBe(true);
    const asManager = (await manager.get(`/api/team/people/${staffA.membershipId}`)).body;
    expect(asManager.can.removeAccess).toBe(false);
    expect(asManager.activity.every((a: object) => !('metadata' in a))).toBe(true);

    const own = await staffA.get(`/api/team/people/${staffA.membershipId}`);
    expect(own.status).toBe(200);
    expect(own.body.person.self).toBe(true);
    expect((await staffA.get(`/api/team/people/${staffB.membershipId}`)).status).toBe(404);
    expect((await staffA.get(`/api/team/people/${owner.membershipId}`)).status).toBe(404);
    const denied = await h.db.query(`select count(*)::int n from ops.audit_events where action='team.person.view' and outcome='denied' and actor_id=$1`, [staffA.membershipId]);
    expect(denied.rows[0].n).toBe(2);

    expect((await client.get(`/api/team/people/${client.membershipId}`)).status).toBe(403);
    expect((await client.get(`/api/team/people/${staffA.membershipId}`)).status).toBe(403);
    // A client membership is never a "team person", even for the owner.
    expect((await owner.get(`/api/team/people/${client.membershipId}`)).status).toBe(404);
    expect((await h.app.inject({ method: 'GET', url: `/api/team/people/${staffA.membershipId}` })).statusCode).toBe(401);
  });

  it('computes the checklist from facts and stores only the audited manual tick', async () => {
    const s = await h.user('tp-new@example.test', 'staff');
    const items = async () => Object.fromEntries((await owner.get(`/api/team/people/${s.membershipId}`)).body.checklist.map((i: { key: string; done: boolean }) => [i.key, i.done]));
    // Signed in with an authenticator code (aal2), so MFA is a computed fact.
    expect(await items()).toEqual({ access: false, mfa: true, sops_read: false, first_task: false });
    await owner.post(`/api/team/members/${s.membershipId}/access`, { clientId, grant: true });
    await task('First brief', s.membershipId);
    expect(await items()).toEqual({ access: true, mfa: true, sops_read: false, first_task: true });

    // Computed items cannot be ticked by hand.
    expect((await owner.post(`/api/team/people/${s.membershipId}/checklist`, { key: 'mfa', done: true })).status).toBe(400);
    // Staff tick only their own; a manager can confirm anyone's.
    expect((await staffA.post(`/api/team/people/${s.membershipId}/checklist`, { key: 'sops_read', done: true })).status).toBe(404);
    expect((await s.post(`/api/team/people/${s.membershipId}/checklist`, { key: 'sops_read', done: true })).status).toBe(200);
    expect((await manager.post(`/api/team/people/${s.membershipId}/checklist`, { key: 'sops_read', done: false })).status).toBe(200);
    const ticked = await manager.post(`/api/team/people/${s.membershipId}/checklist`, { key: 'sops_read', done: true });
    expect(ticked.body.checklist.find((i: { key: string }) => i.key === 'sops_read')).toMatchObject({ done: true, source: 'manual' });
    expect(await items()).toEqual({ access: true, mfa: true, sops_read: true, first_task: true });
    // Only the manual tick is stored.
    const stored = (await h.db.query(`select onboarding from ops.memberships where id=$1`, [s.membershipId])).rows[0].onboarding;
    expect(Object.keys(stored)).toEqual(['sops_read']);
    const ticks = await h.db.query(`select actor_id, metadata from ops.audit_events where action='team.checklist.tick' and subject_id=$1 order by occurred_at`, [s.membershipId]);
    expect(ticks.rows.map((r) => [r.actor_id, r.metadata.done])).toEqual([[s.membershipId, true], [manager.membershipId, false], [manager.membershipId, true]]);
  });

  it('access removal: manager refused, owner without step-up refused, self and cross-org refused', async () => {
    const target = await h.user('tp-target0@example.test', 'staff');
    expect((await manager.post(`/api/team/people/${target.membershipId}/remove-access`, { reassignTo: null, reason: 'left' })).status).toBe(403);
    expect((await staffA.post(`/api/team/people/${target.membershipId}/remove-access`, { reassignTo: null, reason: 'left' })).status).toBe(403);
    expect((await client.post(`/api/team/people/${target.membershipId}/remove-access`, { reassignTo: null, reason: 'left' })).status).toBe(403);

    const late = await h.user('tp-late-owner@example.test', 'owner');
    h.clock.advance(11 * 60_000); // past the step-up window
    const r = await late.post(`/api/team/people/${target.membershipId}/remove-access`, { reassignTo: null, reason: 'left' });
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('step_up_required');
    await late.stepUp();
    const self = await late.post(`/api/team/people/${late.membershipId}/remove-access`, { reassignTo: null, reason: 'me' });
    expect(self.status).toBe(400);
    expect((await h.db.query(`select status from ops.memberships where id=$1`, [late.membershipId])).rows[0].status).toBe('active');

    // Per-org isolation: another organization's owner cannot see or remove our people.
    const other = await h.user('tp-other-owner@other.test', 'owner', { orgId: h.org2Id });
    expect((await other.get(`/api/team/people/${target.membershipId}`)).status).toBe(404);
    expect((await other.post(`/api/team/people/${target.membershipId}/remove-access`, { reassignTo: null, reason: 'x' })).status).toBe(404);
    expect((await other.post(`/api/team/people/${target.membershipId}/checklist`, { key: 'sops_read', done: true })).status).toBe(404);
    // Nor reassign our work to their person.
    await owner.stepUp();
    expect((await owner.post(`/api/team/people/${target.membershipId}/remove-access`, { reassignTo: other.membershipId, reason: 'x' })).status).toBe(400);
    expect((await target.get('/api/clients')).status).toBe(200);
    const denials = await h.db.query(`select metadata->>'reason' r from ops.audit_events where action='membership.access_removed' and outcome='denied' order by occurred_at`);
    expect(denials.rows.map((x) => x.r)).toEqual(['not_owner', 'not_owner', 'not_owner', 'step_up_required', 'self']);
  });

  it('the last owner can never be removed: two owners removing each other at once leaves one', async () => {
    // A separate organization with exactly two owners.
    const slug = (await h.db.query(`insert into ops.organizations (slug, name) values ('tp-two-owners','Two Owners') returning id`)).rows[0].id;
    const a = await h.user('tp-oa@two.test', 'owner', { orgId: slug });
    const b = await h.user('tp-ob@two.test', 'owner', { orgId: slug });
    const [ra, rb] = await Promise.all([
      a.post(`/api/team/people/${b.membershipId}/remove-access`, { reassignTo: null, reason: 'race' }),
      b.post(`/api/team/people/${a.membershipId}/remove-access`, { reassignTo: null, reason: 'race' }),
    ]);
    // The loser is refused: its session was ended (401) or, if already
    // resolved, the locked re-check finds it is no longer an active owner (403).
    expect([ra.status, rb.status].filter((s) => s === 200)).toHaveLength(1);
    expect([ra.status, rb.status].find((s) => s !== 200)).toBeOneOf([401, 403]);
    const owners = await h.db.query(`select count(*)::int n from ops.memberships where organization_id=$1 and role='owner' and status='active'`, [slug]);
    expect(owners.rows[0].n).toBe(1);
  });

  it('removes grants, sessions and tasks in one transaction, is idempotent, and leaves evidence', async () => {
    const t = await h.user('tp-leaver@example.test', 'staff');
    const second = await h.user('tp-leaver@other.test', 'staff', { orgId: h.org2Id }); // unrelated person, other org
    await owner.stepUp();
    await owner.post(`/api/team/members/${t.membershipId}/access`, { clientId, grant: true });
    await owner.post(`/api/team/members/${t.membershipId}/access`, { clientId: client2Id, grant: true });
    const t1 = await task('Write homepage', t.membershipId, 'in_progress');
    const t2 = await task('Photo shoot', t.membershipId);
    const done = await task('Old work', t.membershipId, 'done');
    const extraCookie = await signInAgain(t); // a second live session
    expect((await h.app.inject({ method: 'GET', url: '/api/clients', headers: { cookie: extraCookie } })).statusCode).toBe(200);
    expect((await owner.get('/api/team/assignable')).body.map((p: { id: string }) => p.id)).toContain(t.membershipId);

    // A failure part-way through rolls everything back: nothing is half-removed.
    await h.db.query(`create function ops.tp_fail() returns trigger language plpgsql as $$ begin raise exception 'injected failure'; end $$`);
    await h.db.query(`create trigger tp_fail before update on ops.tasks for each row when (old.assignee_id = '${t.membershipId}') execute function ops.tp_fail()`);
    const failed = await owner.post(`/api/team/people/${t.membershipId}/remove-access`, { reassignTo: staffB.membershipId, reason: 'contract ended' });
    expect(failed.status).toBe(500);
    await h.db.query(`drop trigger tp_fail on ops.tasks; drop function ops.tp_fail()`);
    expect((await h.db.query(`select status from ops.memberships where id=$1`, [t.membershipId])).rows[0].status).toBe('active');
    expect((await h.db.query(`select count(*)::int n from ops.client_access where membership_id=$1 and revoked_at is null`, [t.membershipId])).rows[0].n).toBe(2);
    expect((await h.db.query(`select count(*)::int n from ops.sessions where user_id=$1 and revoked_at is null`, [t.userId])).rows[0].n).toBe(2);
    expect((await t.get('/api/clients')).status).toBe(200);

    const r = await owner.post(`/api/team/people/${t.membershipId}/remove-access`, { reassignTo: staffB.membershipId, reason: 'contract ended' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'suspended', alreadyRemoved: false, changed: true, grantsRevoked: 2, sessionsEnded: 2, tasksReassigned: 2, tasksUnassigned: 0, reassignedTo: staffB.membershipId });

    // Refused at once, on every session, with no way back in.
    expect((await t.get('/api/clients')).status).toBe(401);
    expect((await t.get(`/api/team/people/${t.membershipId}`)).status).toBe(401);
    expect((await h.app.inject({ method: 'GET', url: '/api/tasks', headers: { cookie: extraCookie } })).statusCode).toBe(401);
    const fresh = await signInAgain(t);
    const again = await h.app.inject({ method: 'GET', url: '/api/clients', headers: { cookie: fresh } });
    expect(again.statusCode).toBe(403);
    expect(again.json().code).toBe('suspended');
    // Gone from assignee pickers; work moved; finished work untouched.
    expect((await owner.get('/api/team/assignable')).body.map((p: { id: string }) => p.id)).not.toContain(t.membershipId);
    const tasks = await h.db.query(`select id, assignee_id, status from ops.tasks where id = any($1) order by title`, [[t1, t2, done]]);
    expect(Object.fromEntries(tasks.rows.map((x) => [x.id, [x.assignee_id, x.status]]))).toEqual({
      [t1]: [staffB.membershipId, 'in_progress'], [t2]: [staffB.membershipId, 'todo'], [done]: [t.membershipId, 'done'],
    });
    // The unrelated person in the other organization still has access.
    expect((await second.get('/api/me')).status).toBe(200);

    // Retrying changes nothing and says so.
    const retry = await owner.post(`/api/team/people/${t.membershipId}/remove-access`, { reassignTo: null, reason: 'contract ended' });
    expect(retry.status).toBe(200);
    expect(retry.body).toMatchObject({ status: 'suspended', alreadyRemoved: true, changed: true, grantsRevoked: 0, sessionsEnded: 1, tasksReassigned: 0, tasksUnassigned: 0 });
    // (The one session ended on retry is the fresh sign-in above.)
    const third = await owner.post(`/api/team/people/${t.membershipId}/remove-access`, { reassignTo: null, reason: 'contract ended' });
    expect(third.body).toMatchObject({ alreadyRemoved: true, changed: false, grantsRevoked: 0, sessionsEnded: 0, tasksReassigned: 0, tasksUnassigned: 0 });

    // Evidence: the audit log holds a summary of what was revoked.
    const ev = await h.db.query(`select actor_id, metadata from ops.audit_events where action='membership.access_removed' and outcome='succeeded' and subject_id=$1 order by occurred_at`, [t.membershipId]);
    expect(ev.rows.length).toBe(3);
    expect(ev.rows[0].actor_id).toBe(owner.membershipId);
    expect(ev.rows[0].metadata).toMatchObject({ reason: 'contract ended', from_status: 'active', to_status: 'suspended', grants_revoked: 2, sessions_ended: 2, tasks_reassigned: 2, tasks_unassigned: 0, reassigned_to: staffB.membershipId, repeat: false });
    expect(ev.rows[2].metadata).toMatchObject({ repeat: true, changed: false });
    const page = (await owner.get(`/api/team/people/${t.membershipId}`)).body;
    expect(page.person.status).toBe('suspended');
    expect(page.grants).toEqual([]);
    expect(page.tasks).toEqual([]);
    expect(page.checklist.find((i: { key: string }) => i.key === 'access').done).toBe(false);
    expect(page.activity.some((a: { action: string }) => a.action === 'membership.access_removed')).toBe(true);
  });

  it('access removal also revokes their open execution grants and cancels their open workflow runs (owner review E)', async () => {
    const t = await h.user('tp-runner@example.test', 'staff');
    await owner.stepUp();
    const q = (sql: string, args: unknown[]) => h.db.query(sql, args).then((r) => r.rows[0]);
    const fam = await q(`insert into ops.service_families (organization_id, key, title, created_by) values ($1,'tp_family','TP family',$2) returning id`, [h.orgId, owner.membershipId]);
    const item = await q(`insert into ops.catalog_items (organization_id, code, name, family_id, created_by) values ($1,'TP-RUN','TP run item',$2,$3) returning id`, [h.orgId, fam.id, owner.membershipId]);
    const ver = await q(`insert into ops.catalog_item_versions (organization_id, item_id, version, content_hash, created_by) values ($1,$2,1,'tp-hash',$3) returning id`, [h.orgId, item.id, owner.membershipId]);
    const grantRow = (status: string) => q(`insert into ops.execution_grants (organization_id, subject_kind, membership_id, scope_kind, scope_codes, action_classes, status, content_hash, expires_at, created_by, granted_by, granted_at)
        values ($1,'membership',$2,'catalog_item',array['TP-RUN'],array['draft'],$3,'tp-grant',now() + interval '30 days',$4,$5,$6) returning id`,
      [h.orgId, t.membershipId, status, owner.membershipId, status === 'active' ? owner.membershipId : null, status === 'active' ? new Date() : null]);
    const active = await grantRow('active');
    const requested = await grantRow('requested');
    const otherGrant = await q(`insert into ops.execution_grants (organization_id, subject_kind, membership_id, scope_kind, scope_codes, action_classes, status, content_hash, expires_at, created_by, granted_by, granted_at)
        values ($1,'membership',$2,'catalog_item',array['TP-RUN'],array['draft'],'active','tp-grant-b',now() + interval '30 days',$3,$3,now()) returning id`, [h.orgId, staffB.membershipId, owner.membershipId]);
    const run = async (assignee: string, status: string, key: string) => {
      const tid = await task(`Run task ${key}`, assignee, status === 'done' ? 'done' : 'in_progress');
      return (await q(`insert into ops.workflow_runs (organization_id, catalog_item_id, catalog_item_version_id, audience, client_id, project_id, task_id, mode, assignee_kind, assignee_id, status, idempotency_key, created_by, completed_at)
          values ($1,$2,$3,'client_service',$4,$5,$6,'human_delegate','membership',$7,$8,$9,$10,$11) returning id`,
        [h.orgId, item.id, ver.id, clientId, projectId, tid, assignee, status, `tp-run-${key}`, owner.membershipId, status === 'done' ? new Date() : null])).id as string;
    };
    const open1 = await run(t.membershipId, 'in_progress', 'open1');
    const open2 = await run(t.membershipId, 'awaiting_approval', 'open2');
    const finished = await run(t.membershipId, 'done', 'done1');
    const someoneElse = await run(staffB.membershipId, 'in_progress', 'other');

    const r = await owner.post(`/api/team/people/${t.membershipId}/remove-access`, { reassignTo: null, reason: 'contract ended' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'suspended', executionGrantsRevoked: 2, workflowRunsCancelled: 2 });
    const grants = await h.db.query(`select id, status, revoked_by, revoke_reason from ops.execution_grants where id = any($1)`, [[active.id, requested.id, otherGrant.id]]);
    const g = Object.fromEntries(grants.rows.map((x) => [x.id, x]));
    expect(g[active.id]).toMatchObject({ status: 'revoked', revoked_by: owner.membershipId, revoke_reason: 'access removed' });
    expect(g[requested.id].status).toBe('revoked');
    expect(g[otherGrant.id].status).toBe('active');
    const runs = await h.db.query(`select id, status, cancel_reason from ops.workflow_runs where id = any($1)`, [[open1, open2, finished, someoneElse]]);
    const rs = Object.fromEntries(runs.rows.map((x) => [x.id, x]));
    expect(rs[open1]).toMatchObject({ status: 'cancelled', cancel_reason: 'Access removed.' });
    expect(rs[open2].status).toBe('cancelled');
    expect(rs[finished].status).toBe('done');
    expect(rs[someoneElse].status).toBe('in_progress');
    const ev = (await h.db.query(`select metadata from ops.audit_events where action='membership.access_removed' and subject_id=$1 and outcome='succeeded'`, [t.membershipId])).rows[0].metadata;
    expect(ev).toMatchObject({ execution_grants_revoked: 2, workflow_runs_cancelled: 2 });
    expect((await h.db.query(`select count(*)::int n from ops.audit_events where action='workflow_run.cancel' and subject_id = any($1)`, [[open1, open2]])).rows[0].n).toBe(2);
    expect((await h.db.query(`select count(*)::int n from ops.audit_events where action='execution.grant_revoke' and subject_id = any($1)`, [[active.id, requested.id]])).rows[0].n).toBe(2);
  });

  it('leaving work unassigned flags it until someone takes it', async () => {
    const t = await h.user('tp-leaver2@example.test', 'staff');
    const t1 = await task('Menu photos', t.membershipId, 'in_progress');
    await owner.stepUp();
    const r = await owner.post(`/api/team/people/${t.membershipId}/remove-access`, { reassignTo: null, reason: 'moved on' });
    expect(r.body).toMatchObject({ tasksUnassigned: 1, tasksReassigned: 0 });
    const row = (await h.db.query(`select assignee_id, status, version from ops.tasks where id=$1`, [t1])).rows[0];
    expect(row).toMatchObject({ assignee_id: null, status: 'todo' });
    expect((await owner.get('/api/team')).body.flaggedTasks.map((x: { id: string }) => x.id)).toContain(t1);
    expect((await owner.get(`/api/team/people/${t.membershipId}`)).body.flaggedTasks.map((x: { id: string }) => x.id)).toEqual([t1]);
    // Assigning it clears the flag.
    expect((await owner.post(`/api/tasks/${t1}/assign`, { expectedVersion: row.version, assignee: { kind: 'membership', id: staffB.membershipId } })).status).toBe(200);
    expect((await owner.get('/api/team')).body.flaggedTasks.map((x: { id: string }) => x.id)).not.toContain(t1);
    // A removed person cannot be picked as an assignee.
    const t2 = await task('Spare', null);
    expect((await owner.post(`/api/tasks/${t2}/assign`, { expectedVersion: 1, assignee: { kind: 'membership', id: t.membershipId } })).status).toBe(400);
  });
});
