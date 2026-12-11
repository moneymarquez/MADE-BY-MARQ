import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';
import { score } from '../../server/ops/task-inbox';

// Task Desk inbox (master brief §9): real records only, grouped Needs me /
// Workforce / Client actions, ordered by an explainable priority, and
// scoped so staff see only their own work and clients see nothing.

type R = { status: number; body: any };
const ok = (r: R, what = '') => { if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

it('priority explains itself: revenue, overdue, unlocks and waiting', () => {
  const now = new Date('2026-12-11T12:00:00Z');
  const late = score({ kind: 'task', dueAt: new Date('2026-12-09T12:00:00Z'), unlocks: 2, waitingOn: 0, now });
  expect(late.priority).toBe(10 + 40 + 20);
  expect(late.why).toEqual(['Delivery work', 'Overdue by 2 days', 'Unlocks 2 tasks']);
  const proposal = score({ kind: 'proposal', dueAt: null, unlocks: 0, waitingOn: 0, now });
  expect(proposal).toEqual({ priority: 35, why: ['Revenue: proposal'] });
  const blocked = score({ kind: 'task', dueAt: null, unlocks: 0, waitingOn: 1, now });
  expect(blocked.priority).toBe(0);
  expect(blocked.why).toContain('Waiting on 1 task first');
  expect(score({ kind: 'task', dueAt: null, unlocks: 9, waitingOn: 0, now }).priority).toBe(40); // unlock bonus is capped
});

describeDb('task desk inbox', () => {
  let h: Harness;
  let owner: Session, staff: Session, other: Session;
  let projectId: string, clientId: string;

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@inbox.test', 'owner');
    staff = await h.user('staff@inbox.test', 'staff');
    other = await h.user('other@inbox.test', 'staff');
    const c = ok(await owner.post('/api/clients', { name: 'Inbox Bakery' }));
    clientId = c.id ?? c.client?.id;
    const e = ok(await owner.post(`/api/clients/${clientId}/engagements`, { title: 'Website' }));
    const engagementId = e.id ?? e.engagement?.id;
    projectId = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Bakery launch',$4) returning id`,
      [h.orgId, clientId, engagementId, owner.membershipId])).rows[0].id;
  });
  afterAll(() => h.close());

  it('starts empty for a new organization', async () => {
    const d = ok(await owner.get('/api/task-inbox'));
    expect(d.counts).toEqual({ needsMe: 0, workforce: 0, clientActions: 0 });
  });

  it('groups real tasks, orders them by priority and explains why', async () => {
    const design = ok(await owner.post(`/api/projects/${projectId}/tasks`, { title: 'Homepage design' }));
    const designId = design.id ?? design.task?.id;
    const build = ok(await owner.post(`/api/projects/${projectId}/tasks`, { title: 'Build pages', dependsOn: [designId] }));
    const buildId = build.id ?? build.task?.id;
    const staffTask = ok(await owner.post(`/api/projects/${projectId}/tasks`, { title: 'Collect photos' }));
    const staffTaskId = staffTask.id ?? staffTask.task?.id;
    await h.db.query(`update ops.tasks set assignee_kind='membership', assignee_id=$2, due_at=now() - interval '3 days' where id=$1`, [staffTaskId, staff.membershipId]);

    const d = ok(await owner.get('/api/task-inbox'));
    // Unassigned work lands with the owner; the design task unlocks the build, so it comes first.
    const titles = d.needsMe.map((i: any) => i.title);
    expect(titles.indexOf('Homepage design')).toBeLessThan(titles.indexOf('Build pages'));
    const homepage = d.needsMe.find((i: any) => i.title === 'Homepage design');
    expect(homepage).toMatchObject({ type: 'task', unlocks: 1, waitingOn: 0, client: 'Inbox Bakery', project: 'Bakery launch', href: `/app/projects/${projectId}` });
    expect(homepage.why).toContain('Unlocks 1 task');
    expect(d.needsMe.find((i: any) => i.title === 'Build pages').why).toContain('Waiting on 1 task first');
    // Assigned to a teammate: Workforce, overdue and explained.
    expect(d.workforce.map((i: any) => i.title)).toEqual(['Collect photos']);
    expect(d.workforce[0].why).toContain('Overdue by 3 days');
    expect(d.workforce[0].assignee).toBe('staff'); // the display name the harness gives a member
    expect(buildId).toBeTruthy();
  });

  it('staff see their own work under Needs me and nothing outside their access', async () => {
    const mine = ok(await staff.get('/api/task-inbox'));
    expect(mine.needsMe.map((i: any) => i.title)).toEqual(['Collect photos']);
    expect(mine.clientActions).toEqual([]);
    // No approvals for staff: only the owner decides.
    expect(mine.needsMe.every((i: any) => i.type !== 'approval')).toBe(true);
    const theirs = ok(await other.get('/api/task-inbox'));
    expect(theirs.counts).toEqual({ needsMe: 0, workforce: 0, clientActions: 0 });
  });

  it('lists pending approvals for the owner and onboarding items the client owes', async () => {
    const e = (await h.db.query(`select id from ops.engagements where client_id=$1 limit 1`, [clientId])).rows[0].id;
    const k = (await h.db.query(`insert into ops.onboarding_checklists (organization_id, client_id, engagement_id, basis) values ($1,$2,$3,'manual_authorized') returning id`, [h.orgId, clientId, e])).rows[0].id;
    await h.db.query(`insert into ops.onboarding_items (organization_id, checklist_id, key, title, audience, status) values
      ($1,$2,'logo','Upload your logo','client','requested'), ($1,$2,'brief','Kickoff notes','staff','requested'), ($1,$2,'photos','Product photos','client','accepted')`, [h.orgId, k]);
    const d = ok(await owner.get('/api/task-inbox'));
    expect(d.clientActions.map((i: any) => i.title)).toEqual(['Upload your logo']);
    expect(d.clientActions[0]).toMatchObject({ type: 'client_item', client: 'Inbox Bakery', assignee: 'Client', href: '/app/onboarding' });
  });

  it('refuses people who are not signed in', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/task-inbox' });
    expect(res.statusCode).toBe(401);
  });
});
