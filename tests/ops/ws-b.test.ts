import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, key, type Harness, type Session } from './harness';
import { postAgentMessage } from '../../server/ops/ai-workspace';
import { acceptanceCriteria, requestTitle } from '../../server/ops/war-room';
import { enqueueGrowthChecks, periodKeys, runGrowthChecks } from '../../server/ops/growth';

// Run 2 WS-B (master brief §8, §14): War Room event notes from task changes
// (no model), @mentions that create real tracked assignments, runs only
// through the runner's gate, modes, pause, spend cap, summaries and usage;
// human team conversations with unread counts; the Client Growth Manager's
// memory with provenance, Monitor & Improve from real records only, and the
// deterministic scheduled checks within the contracted scope. Role, tenant
// and audit negatives throughout. No model is called.

type R = { status: number; body: any };
const ok = (r: R, what = '') => { if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

describeDb('WS-B: War Room, team conversations, Growth Manager', () => {
  let h: Harness;
  let owner: Session, manager: Session, staff: Session, outsider: Session, other: Session;
  let projectId: string, clientId: string, threadId: string, engagementId: string;
  let designAgent: string, seoAgent: string, gmAgent: string;
  let n = 0;
  const q = async (sql: string, p: unknown[] = []) => (await h.db.query(sql, p)).rows;
  const count = async (sql: string, p: unknown[] = []) => (await q(sql, p))[0].n as number;

  /** An activated project (same records the lifecycle writes; see studio.test.ts). */
  async function activated() {
    const name = `War Co ${++n}`;
    const p = ok(await manager.post('/api/onboarding/profiles', { businessName: name, contactName: 'Pat Doe', contactEmail: `pat${n}@war.example`, origin: 'cold_call' }), 'profile');
    const e = p.engagementId as string;
    const one = async (sql: string, params: unknown[]) => (await h.db.query(sql, params)).rows[0]?.id as string;
    const base = [h.orgId, p.clientId, e];
    const pv = await one(`insert into ops.proposal_versions (organization_id, client_id, engagement_id, version, status, currency, line_items, total_minor, scope, content_hash, approved_hash, accepted_hash, accepted_at, created_by)
        values ($1,$2,$3,1,'accepted','usd','[]',100000,'Scope','h1','h1','h1',now(),$4) returning id`, [...base, owner.membershipId]);
    const ag = await one(`insert into ops.agreement_versions (organization_id, client_id, engagement_id, proposal_version_id, version, status, template_ref, template_version, parties, content_hash, provider, provider_account, environment, client_signed_at, countersigned_at, countersigned_by, created_by)
        values ($1,$2,$3,$4,1,'countersigned','tpl','1','[]','h2','fixture','fixture','fixture',now(),now(),$5,$5) returning id`, [...base, pv, owner.membershipId]);
    const sc = await one(`insert into ops.billing_schedules (organization_id, client_id, engagement_id, agreement_version_id, currency, total_minor, merchant_account, livemode) values ($1,$2,$3,$4,'usd',100000,'acct_fixture',false) returning id`, [...base, ag]);
    await one(`insert into ops.billing_installments (organization_id, schedule_id, sequence, amount_minor, currency, due_at, status, paid_at, livemode) values ($1,$2,1,100000,'usd',now(),'paid',now(),false) returning id`, [h.orgId, sc]);
    await one(`insert into ops.onboarding_checklists (organization_id, client_id, engagement_id, basis, completed_at) values ($1,$2,$3,'payment_verified',now()) returning id`, base);
    await h.db.query(`update ops.engagements set stage='onboarding' where id=$1`, [e]);
    const a = ok(await owner.post(`/api/onboarding/profiles/${e}/activate`, { confirm: true }), 'activate');
    return { projectId: a.projectId as string, clientId: p.clientId as string, threadId: a.warRoomThreadId as string, gmAgent: a.growthManagerId as string, engagementId: e };
  }
  const agent = async (name: string, role: string, assignTo?: string) => {
    const id = (await q(`insert into ops.agent_identities (organization_id, role_folder_id, name, status, model_policy, budget_minor, created_by)
       select $1, f.id, $2, 'active', 'fixture', 1000, $3 from ops.role_folders f where f.organization_id=$1 and f.role_key=$4 returning id`, [h.orgId, name, owner.membershipId, role]))[0].id as string;
    if (assignTo) await q(`insert into ops.agent_assignments (organization_id, agent_id, project_id, granted_by) values ($1,$2,$3,$4)`, [h.orgId, id, assignTo, owner.membershipId]);
    return id;
  };
  const task = async (title: string, status = 'todo') => (await q(`insert into ops.tasks (organization_id, client_id, project_id, title, origin, status, created_by) values ($1,$2,$3,$4,'manual',$5,$6) returning id`,
    [h.orgId, clientId, projectId, title, status, owner.membershipId]))[0].id as string;
  const view = async (s: Session = owner) => ok(await s.get(`/api/war-rooms/${projectId}`), 'war room');
  const events = async (kind: string) => count(`select count(*)::int n from ops.war_room_events where project_id=$1 and kind=$2`, [projectId, kind]);
  const say = (s: Session, body: Record<string, unknown>) => s.post(`/api/war-rooms/${projectId}/messages`, { idempotencyKey: key(), ...body });

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@wsb.test', 'owner');
    manager = await h.user('manager@wsb.test', 'manager');
    staff = await h.user('staff@wsb.test', 'staff');
    outsider = await h.user('outsider@wsb.test', 'staff');
    other = await h.user('owner@other-wsb.test', 'owner', { orgId: h.org2Id });
    ({ projectId, clientId, threadId, gmAgent, engagementId } = await activated());
    await q(`insert into ops.client_access (organization_id, membership_id, client_id, granted_by) values ($1,$2,$3,$4)`, [h.orgId, staff.membershipId, clientId, owner.membershipId]);
    designAgent = await agent('Design Agent', 'design', projectId);
    seoAgent = await agent('SEO Agent', 'seo');
  });
  afterAll(async () => { await h?.close(); });

  it('opens with efficient mode, real participants and who can be mentioned; scoped by org and client', async () => {
    const v = await view();
    expect(v.threadId).toBe(threadId);
    expect(v.settings).toMatchObject({ mode: 'efficient', paused: false, budgetCapMinor: null, version: 0 });
    const names = v.mentionable.map((x: any) => x.name);
    expect(names).toEqual(expect.arrayContaining(['Design Agent', 'SEO Agent', 'owner', 'manager', 'staff']));
    expect(names).not.toContain('outsider');
    expect(v.mentionable.find((x: any) => x.id === gmAgent)).toMatchObject({ role: 'Growth Manager', growthManager: true });
    expect(v.mentionable.find((x: any) => x.id === designAgent)).toMatchObject({ department: 'design', assigned: true });
    expect(v.usage).toMatchObject({ runs: 0, spentMinor: 0, capMinor: null });
    expect(ok(await staff.get(`/api/war-rooms/${projectId}`)).canRun).toBe(false);
    expect((await outsider.get(`/api/war-rooms/${projectId}`)).status).toBe(404);
    expect((await other.get(`/api/war-rooms/${projectId}`)).status).toBe(404);
    expect(ok(await outsider.get('/api/war-rooms')).some((x: any) => x.projectId === projectId)).toBe(false);
    expect(ok(await staff.get('/api/war-rooms')).find((x: any) => x.projectId === projectId)).toMatchObject({ mode: 'efficient', paused: false });
  });

  it('writes event notes from task changes without any model: status, review requested, handoff, dependency unblocked', async () => {
    const a = await task('Brand board');
    const b = await task('Homepage layout');
    await q(`insert into ops.task_dependencies (organization_id, project_id, task_id, depends_on_task_id) values ($1,$2,$3,$4)`, [h.orgId, projectId, b, a]);
    await q(`update ops.tasks set status='in_progress' where id=$1`, [a]);
    await q(`update ops.tasks set status='in_review' where id=$1`, [a]);
    await q(`update ops.tasks set assignee_kind='membership', assignee_id=$2 where id=$1`, [a, staff.membershipId]);
    await q(`update ops.tasks set status='done' where id=$1`, [a]);
    await q(`update ops.tasks set description='no event for this' where id=$1`, [a]);
    expect(await events('status_changed')).toBe(2);
    expect(await events('review_requested')).toBe(1);
    expect(await events('handoff')).toBe(1);
    expect(await events('dependency_unblocked')).toBe(1);
    const bodies = (await q(`select x.body, x.author_kind from ops.war_room_events e join ops.ai_messages x on x.id=e.message_id where e.project_id=$1 order by x.seq`, [projectId]));
    expect(bodies.every((r: any) => r.author_kind === 'system')).toBe(true);
    expect(bodies.map((r: any) => r.body)).toEqual(expect.arrayContaining([
      '“Brand board” moved from waiting to in progress.', 'Review requested: “Brand board” is ready for review.',
      'Handoff: “Brand board” moved from nobody to staff.', 'Dependency unblocked: “Homepage layout” can start now that “Brand board” is done.',
    ]));
    expect(await count(`select count(*)::int n from ops.ai_messages where thread_id=$1 and author_kind='agent'`, [threadId])).toBe(0);
  });

  it('parses the request and its acceptance criteria deterministically', () => {
    const body = '@Design Agent please draft the homepage hero\n- Uses the approved palette\n- Mobile first\nDone when: owner signs off';
    expect(requestTitle(body, ['Design Agent'])).toBe('please draft the homepage hero');
    expect(acceptanceCriteria(body, 'x')).toEqual(['Uses the approved palette', 'Mobile first', 'owner signs off']);
    expect(acceptanceCriteria('just do it', 'just do it')).toEqual(['just do it']);
  });

  it('@agent with a request creates a real tracked assignment; efficient mode never starts a run', async () => {
    const att = await task('Logo files');
    const k = key();
    const body = { body: '@Design Agent draft the homepage hero\n- Uses the approved palette\n- Mobile first', mentions: [{ kind: 'agent', id: designAgent, assign: true }], attachments: [{ kind: 'task', id: att }], idempotencyKey: k };
    const r = ok(await staff.post(`/api/war-rooms/${projectId}/messages`, body), 'post');
    expect(r.assignments).toHaveLength(1);
    expect(r.assignments[0].run).toBeNull();
    expect(ok(await staff.post(`/api/war-rooms/${projectId}/messages`, body)).replayed).toBe(true);
    const t = (await q(`select title, assignee_kind, assignee_id, department, origin, origin_ref, evidence_required, description from ops.tasks where id=$1`, [r.assignments[0].taskId]))[0];
    expect(t).toMatchObject({ title: 'draft the homepage hero', assignee_kind: 'agent', assignee_id: designAgent, department: 'design', origin: 'manual', origin_ref: `war_room:${r.id}`, evidence_required: true });
    expect(t.description).toMatch(/Acceptance criteria:\n- Uses the approved palette\n- Mobile first/);
    const a = (await q(`select acceptance_criteria, message_id, target_kind from ops.war_room_assignments where id=$1`, [r.assignments[0].id]))[0];
    expect(a).toEqual({ acceptance_criteria: ['Uses the approved palette', 'Mobile first'], message_id: r.id, target_kind: 'agent' });
    expect(await count(`select count(*)::int n from ops.agent_runs where task_id=$1`, [r.assignments[0].taskId])).toBe(0);
    expect(await events('assignment_created')).toBe(1);
    const v = await view();
    const msg = v.messages.find((x: any) => x.id === r.id);
    expect(msg.mentions).toEqual([{ kind: 'agent', id: designAgent, name: 'Design Agent', assignmentId: r.assignments[0].id }]);
    expect(msg.attachments).toEqual([{ kind: 'task', id: att, label: 'Logo files' }]);
    expect(v.assignments[0]).toMatchObject({ title: 'draft the homepage hero', target_name: 'Design Agent', task_status: 'todo' });
    // A plain mention records a note and no assignment.
    ok(await say(manager, { body: '@SEO Agent FYI', mentions: [{ kind: 'agent', id: seoAgent, assign: false }] }));
    expect(await events('mention')).toBe(1);
    expect(await count(`select count(*)::int n from ops.war_room_assignments where agent_id=$1`, [seoAgent])).toBe(0);
    // Negatives: an agent picked per message outside Manual mode; unknown targets; other projects' records.
    expect((await say(manager, { body: 'x', agentIds: [designAgent] })).status).toBe(400);
    expect((await say(manager, { body: '@x', mentions: [{ kind: 'membership', id: outsider.membershipId, assign: false }] })).status).toBe(404);
    expect((await say(manager, { body: '@x', mentions: [{ kind: 'agent', id: '00000000-0000-4000-8000-000000000000', assign: true }] })).status).toBe(404);
    const foreign = await activated();
    const foreignTask = (await q(`insert into ops.tasks (organization_id, client_id, project_id, title, origin, created_by) values ($1,$2,$3,'Other','manual',$4) returning id`, [h.orgId, foreign.clientId, foreign.projectId, owner.membershipId]))[0].id;
    expect((await say(manager, { body: 'see this', attachments: [{ kind: 'task', id: foreignTask }] })).status).toBe(404);
    // Another client's Growth Manager is not mentionable here.
    expect((await say(manager, { body: '@gm', mentions: [{ kind: 'agent', id: foreign.gmAgent, assign: true }] })).status).toBe(404);
    expect((await say(outsider, { body: 'hello' })).status).toBe(404);
    expect((await other.post(`/api/war-rooms/${projectId}/messages`, { body: 'x', idempotencyKey: key() })).status).toBe(404);
    // A browser cannot post as an agent or pick a provider.
    expect((await say(manager, { body: 'x', authorKind: 'agent' })).status).toBe(400);
  });

  it('@person notifies in the app and can assign a task to them', async () => {
    const r = ok(await say(manager, { body: '@staff can you check the domain?\n- DNS points at the host @staff', mentions: [{ kind: 'membership', id: staff.membershipId, assign: true }] }));
    expect((await q(`select acceptance_criteria from ops.war_room_assignments where id=$1`, [r.assignments[0].id]))[0].acceptance_criteria).toEqual(['DNS points at the host']);
    const t = (await q(`select assignee_kind, assignee_id from ops.tasks where id=$1`, [r.assignments[0].taskId]))[0];
    expect(t).toEqual({ assignee_kind: 'membership', assignee_id: staff.membershipId });
    ok(await say(owner, { body: '@manager thoughts?', mentions: [{ kind: 'membership', id: manager.membershipId, assign: false }] }));
    const sn = ok(await staff.get('/api/notifications'));
    expect(sn.unread).toBe(1);
    expect(sn.items[0]).toMatchObject({ kind: 'assignment', href: `/app/scaling-map/project/${projectId}/war-room` });
    expect(sn.items[0].title).toMatch(/assigned you “can you check the domain\?”/);
    expect(ok(await manager.get('/api/notifications')).items[0].kind).toBe('mention');
    expect((await manager.post(`/api/notifications/${sn.items[0].id}/read`, {})).status).toBe(404); // not theirs
    ok(await staff.post(`/api/notifications/${sn.items[0].id}/read`, {}));
    expect(ok(await staff.get('/api/notifications')).unread).toBe(0);
    ok(await manager.post('/api/notifications/read-all', {}));
    expect(ok(await manager.get('/api/notifications')).unread).toBe(0);
    // People's assignments do not run.
    expect((await manager.post(`/api/war-room-assignments/${r.assignments[0].id}/run`, { idempotencyKey: key() })).status).toBe(400);
  });

  it('runs an assignment only through the runner gate; staff cannot; pause and resume are audited', async () => {
    const [a] = (await view()).assignments.filter((x: any) => x.agent_id === designAgent);
    expect((await staff.post(`/api/war-room-assignments/${a.id}/run`, { idempotencyKey: key() })).status).toBe(403);
    expect((await other.post(`/api/war-room-assignments/${a.id}/run`, { idempotencyKey: key() })).status).toBe(404);
    const rk = key();
    const r = ok(await manager.post(`/api/war-room-assignments/${a.id}/run`, { idempotencyKey: rk }));
    expect(r.status).toBe('refused');
    expect(r.reason).toMatch(/Capability "draft_task_output" is not active/);
    expect(ok(await manager.post(`/api/war-room-assignments/${a.id}/run`, { idempotencyKey: rk })).replayed).toBe(true);
    expect(await count(`select count(*)::int n from ops.agent_runs where task_id=$1 and status='refused'`, [a.task_id])).toBe(1);
    expect(await events('run_refused')).toBe(1);
    expect(await count(`select count(*)::int n from ops.ai_messages where thread_id=$1 and author_kind='agent'`, [threadId])).toBe(0);
    let v = await view();
    expect(v.assignments.find((x: any) => x.id === a.id)).toMatchObject({ last_run_status: 'refused' });
    expect(v.usage).toMatchObject({ runs: 1, refused: 1 });
    // Pause: staff cannot; manager can; runs are refused while paused.
    expect((await staff.post(`/api/war-rooms/${projectId}/pause`, { paused: true })).status).toBe(403);
    ok(await manager.post(`/api/war-rooms/${projectId}/pause`, { paused: true, reason: 'Client asked to hold' }));
    const p = await manager.post(`/api/war-room-assignments/${a.id}/run`, { idempotencyKey: key() });
    expect(p.status).toBe(409);
    expect(p.body.code).toBe('paused');
    v = await view();
    expect(v.settings).toMatchObject({ paused: true, pausedReason: 'Client asked to hold' });
    ok(await manager.post(`/api/war-rooms/${projectId}/pause`, { paused: false }));
    expect(await events('paused')).toBe(1);
    expect(await events('resumed')).toBe(1);
    expect(await count(`select count(*)::int n from ops.audit_events where action='war_room.pause' and outcome='succeeded'`)).toBe(1);
    expect(await count(`select count(*)::int n from ops.audit_events where action='war_room.run' and outcome='denied'`)).toBeGreaterThanOrEqual(2);
  });

  it('modes: owner only, step-up for the spend cap, deep specialists and manual picks run on send through the gate; cap stops runs', async () => {
    expect((await manager.put(`/api/war-rooms/${projectId}/settings`, { mode: 'deep', specialists: [designAgent], budgetCapMinor: null, expectedVersion: 2 })).status).toBe(403);
    expect(await count(`select count(*)::int n from ops.audit_events where action='war_room.settings' and outcome='denied'`)).toBe(1);
    expect((await owner.put(`/api/war-rooms/${projectId}/settings`, { mode: 'deep', specialists: [], budgetCapMinor: null, expectedVersion: 2 })).status).toBe(400);
    expect((await owner.put(`/api/war-rooms/${projectId}/settings`, { mode: 'deep', specialists: [designAgent], budgetCapMinor: null, expectedVersion: 0 })).body.code).toBe('stale');
    // Changing the cap needs a fresh step-up.
    await q(`update ops.sessions set stepped_up_at=null where user_id=$1`, [owner.userId]);
    expect((await owner.put(`/api/war-rooms/${projectId}/settings`, { mode: 'deep', specialists: [designAgent], budgetCapMinor: 0, expectedVersion: 2 })).status).toBe(401);
    await owner.stepUp();
    ok(await owner.put(`/api/war-rooms/${projectId}/settings`, { mode: 'deep', specialists: [designAgent], budgetCapMinor: 0, expectedVersion: 2 }));
    // Cap 0 is reached: the specialist's assignment is created but does not run.
    let r = ok(await say(manager, { body: '@Design Agent draft the about page', mentions: [{ kind: 'agent', id: designAgent, assign: true }] }));
    expect(r.assignments[0].run).toMatchObject({ status: 'refused' });
    expect(r.assignments[0].run.reason).toMatch(/spend cap/);
    expect(await count(`select count(*)::int n from ops.agent_runs where task_id=$1`, [r.assignments[0].taskId])).toBe(0);
    ok(await owner.put(`/api/war-rooms/${projectId}/settings`, { mode: 'deep', specialists: [designAgent], budgetCapMinor: 5000, expectedVersion: 3 }));
    r = ok(await say(manager, { body: '@Design Agent draft the services page', mentions: [{ kind: 'agent', id: designAgent, assign: true }] }));
    expect(r.assignments[0].run.status).toBe('refused'); // the runner's gate: not certified
    expect(await count(`select count(*)::int n from ops.agent_runs where task_id=$1 and status='refused'`, [r.assignments[0].taskId])).toBe(1);
    // Staff posting in deep mode creates the assignment but starts nothing.
    r = ok(await say(staff, { body: '@Design Agent draft FAQ', mentions: [{ kind: 'agent', id: designAgent, assign: true }] }));
    expect(r.assignments[0].run).toBeNull();
    // A non-specialist does not auto-run in deep mode.
    r = ok(await say(manager, { body: '@SEO Agent audit titles', mentions: [{ kind: 'agent', id: seoAgent, assign: true }] }));
    expect(r.assignments[0].run).toBeNull();
    // Manual: the person picks agents for this message; they run on send.
    ok(await owner.put(`/api/war-rooms/${projectId}/settings`, { mode: 'manual', specialists: [], budgetCapMinor: 5000, expectedVersion: 4 }));
    r = ok(await say(owner, { body: 'Draft meta descriptions for the top pages', agentIds: [seoAgent] }));
    expect(r.assignments).toHaveLength(1);
    expect(r.assignments[0].run.status).toBe('refused');
    expect(r.assignments[0].run.reason).toMatch(/not assigned to this project|not active/);
    expect(await events('mode_changed')).toBe(3);
    expect(await count(`select count(*)::int n from ops.audit_events where action='war_room.settings' and outcome='succeeded' and (metadata->>'capChanged')::boolean`)).toBe(2);
  });

  it('a review of an agent draft in the War Room is an accepted/rejected event; summary and usage are counted from records', async () => {
    const t = await task('Hero copy');
    await q(`update ops.tasks set assignee_kind='agent', assignee_id=$2 where id=$1`, [t, designAgent]);
    const run = (await q(`insert into ops.agent_runs (organization_id, agent_id, project_id, task_id, capability, model, prompt_version, status, cost_minor, idempotency_key)
       values ($1,$2,$3,$4,'draft_task_output','fixture','v1','proposed',40,$5) returning id`, [h.orgId, designAgent, projectId, t, key()]))[0].id;
    const out = await postAgentMessage(h.db, h.orgId, threadId, designAgent, { kind: 'agent_output', body: 'Draft ready for review.', agentRunId: run, taskId: t, key: key() });
    expect((await staff.post(`/api/ai/messages/${out}/review`, { decision: 'accepted' })).status).toBe(403);
    ok(await owner.post(`/api/ai/messages/${out}/review`, { decision: 'accepted', note: 'Good' }));
    expect(await events('run_accepted')).toBe(1);
    const s = ok(await manager.get(`/api/war-rooms/${projectId}/summary`));
    expect(s.available).toBe(true);
    expect(s.highlights).toMatchObject({ runsAccepted: 1, reviewsRequested: 1, handoffs: expect.any(Number) });
    expect(s.highlights.assignmentsCreated).toBeGreaterThanOrEqual(6);
    expect(s.decisions.map((d: any) => d.kind)).toEqual(expect.arrayContaining(['run_accepted', 'mode_changed', 'paused', 'resumed']));
    expect(s.openAssignments.length).toBeGreaterThan(0);
    expect(s.runs.costMinor).toBe(40);
    expect((await manager.get(`/api/war-rooms/${projectId}/summary?from=2026-12-10&to=2026-01-01`)).status).toBe(400);
    expect((await manager.get(`/api/war-rooms/${projectId}/summary?from=bad`)).status).toBe(400);
    expect((await outsider.get(`/api/war-rooms/${projectId}/summary`)).status).toBe(404);
    const u = (await view()).usage;
    expect(u).toMatchObject({ spentMinor: 40, capMinor: 5000, remainingMinor: 4960 });
    expect(u.byAgent.find((x: any) => x.agentId === designAgent).costMinor).toBe(40);
  });

  // ── Team conversations ────────────────────────────────────────────────
  it('team conversations: direct and group, unread counts, members only, clients never', async () => {
    const d = ok(await owner.post('/api/team-chat/threads', { kind: 'direct', memberIds: [staff.membershipId], idempotencyKey: key() }));
    expect(ok(await staff.post('/api/team-chat/threads', { kind: 'direct', memberIds: [owner.membershipId], idempotencyKey: key() })).id).toBe(d.id);
    ok(await staff.post(`/api/team-chat/threads/${d.id}/messages`, { body: 'Domain is pointed.', idempotencyKey: key() }));
    const mk = key();
    ok(await staff.post(`/api/team-chat/threads/${d.id}/messages`, { body: 'And SSL is on.', idempotencyKey: mk }));
    expect(ok(await staff.post(`/api/team-chat/threads/${d.id}/messages`, { body: 'And SSL is on.', idempotencyKey: mk })).replayed).toBe(true);
    let home = ok(await owner.get('/api/team-chat'));
    expect(home.threads.find((t: any) => t.id === d.id)).toMatchObject({ kind: 'direct', title: 'staff', unread: 2 });
    expect(home.unreadTotal).toBe(2);
    expect(ok(await staff.get('/api/team-chat')).threads.find((t: any) => t.id === d.id).unread).toBe(0);
    const th = ok(await owner.get(`/api/team-chat/threads/${d.id}`));
    expect(th.messages.map((m: any) => m.body)).toEqual(['Domain is pointed.', 'And SSL is on.']);
    ok(await owner.post(`/api/team-chat/threads/${d.id}/read`, {}));
    home = ok(await owner.get('/api/team-chat'));
    expect(home.threads.find((t: any) => t.id === d.id).unread).toBe(0);
    // Only members see a thread, the owner included.
    expect((await manager.get(`/api/team-chat/threads/${d.id}`)).status).toBe(404);
    expect((await manager.post(`/api/team-chat/threads/${d.id}/messages`, { body: 'peek', idempotencyKey: key() })).status).toBe(404);
    expect(ok(await manager.get('/api/team-chat')).threads.some((t: any) => t.id === d.id)).toBe(false);
    const g = ok(await manager.post('/api/team-chat/threads', { kind: 'group', title: 'Launch crew', memberIds: [staff.membershipId, outsider.membershipId], idempotencyKey: key() }));
    expect((await owner.get(`/api/team-chat/threads/${g.id}`)).status).toBe(404);
    ok(await manager.post(`/api/team-chat/threads/${g.id}/members`, { memberIds: [owner.membershipId] }));
    expect(ok(await owner.get(`/api/team-chat/threads/${g.id}`)).members).toHaveLength(4);
    expect((await owner.post(`/api/team-chat/threads/${d.id}/members`, { memberIds: [manager.membershipId] })).status).toBe(409);
    // Validation and tenancy.
    expect((await owner.post('/api/team-chat/threads', { kind: 'group', memberIds: [staff.membershipId, manager.membershipId], idempotencyKey: key() })).status).toBe(400);
    expect((await owner.post('/api/team-chat/threads', { kind: 'direct', memberIds: [staff.membershipId, manager.membershipId], idempotencyKey: key() })).status).toBe(400);
    expect((await owner.post('/api/team-chat/threads', { kind: 'direct', memberIds: [other.membershipId], idempotencyKey: key() })).status).toBe(404);
    expect((await other.get(`/api/team-chat/threads/${d.id}`)).status).toBe(404);
    const client = await h.user('client@wsb.test', 'client', { clientId });
    expect((await client.get('/api/team-chat')).status).toBe(403);
    expect((await client.get(`/api/war-rooms/${projectId}`)).status).toBe(403);
    expect((await client.get('/api/notifications')).status).toBe(403);
    expect((await owner.post('/api/team-chat/threads', { kind: 'direct', memberIds: [client.membershipId], idempotencyKey: key() })).status).toBe(404);
    // Message text never reaches the audit log.
    const meta = await q(`select metadata from ops.audit_events where action='team.message'`);
    expect(JSON.stringify(meta)).not.toMatch(/SSL/);
  });

  // ── Growth Manager ────────────────────────────────────────────────────
  it('Growth Manager: memory with provenance, real leads and cost per lead or "Not available", reviews by owner/manager', async () => {
    let g = ok(await staff.get(`/api/growth/projects/${projectId}`));
    expect(g.manager).toMatchObject({ agentId: gmAgent, status: 'pending', runningModel: false });
    const agreement = g.memory.find((x: any) => x.key === 'agreement');
    expect(agreement.items.map((x: any) => x.title)).toEqual(expect.arrayContaining(['Accepted proposal', 'Signed agreement']));
    expect(agreement.items.every((x: any) => x.source === 'activation' && x.refId)).toBe(true);
    expect(g.leads).toMatchObject({ available: false });
    expect(g.leads.ownerStep).toMatch(/Qualified leads/);
    expect(g.health.find((x: any) => x.key === 'website')).toMatchObject({ state: 'not_available' });
    expect(g.health.find((x: any) => x.key === 'crm')).toMatchObject({ state: 'ok' });
    expect(g.lastReview.available).toBe(false);
    expect(g.scope).toMatchObject({ active: true, basis: 'Project active' });
    expect((await outsider.get(`/api/growth/projects/${projectId}`)).status).toBe(404);
    expect((await other.get(`/api/growth/projects/${projectId}`)).status).toBe(404);
    // The legacy Studio route serves the same dashboard.
    expect(ok(await owner.get(`/api/studio/projects/${projectId}/growth`)).manager.agentId).toBe(gmAgent);
    // Leads from a recorded metric and readings; CPL from client-allocated ad spend.
    const metric = (await q(`insert into ops.growth_metrics (organization_id, client_id, dimension, label, unit, baseline_value, baseline_on, target_value, target_on, source, created_by)
        values ($1,$2,'acquisition','Qualified leads per month','leads',10,'2026-06-01',40,'2027-06-01','Client CRM export',$3) returning id`, [h.orgId, clientId, owner.membershipId]))[0].id;
    for (const [v, on] of [[20, '2026-10-31'], [24, '2026-11-30']] as const) await q(`insert into ops.growth_readings (organization_id, metric_id, value, measured_on, evidence, recorded_by) values ($1,$2,$3,$4,'CRM export',$5)`, [h.orgId, metric, v, on, owner.membershipId]);
    await q(`insert into ops.expenses (organization_id, category, description, amount_minor, incurred_on, allocation, client_id, created_by) values ($1,'advertising','Search ads',48000,'2026-11-15','client',$2,$3)`, [h.orgId, clientId, owner.membershipId]);
    g = ok(await owner.get(`/api/growth/projects/${projectId}`));
    expect(g.leads.available).toBe(true);
    expect(g.leads.points).toEqual([{ month: '2026-10', leads: 20, spendMinor: null, cplMinor: null }, { month: '2026-11', leads: 24, spendMinor: 48000, cplMinor: 2000 }]);
    // Reviews and memory: owner/manager only, references checked against the project.
    expect((await staff.post(`/api/growth/projects/${projectId}/review`, { focus: 'Lead quality' })).status).toBe(403);
    ok(await manager.post(`/api/growth/projects/${projectId}/review`, { focus: 'Lead quality from search ads', note: 'Check form spam.' }));
    g = ok(await owner.get(`/api/growth/projects/${projectId}`));
    expect(g.currentFocus).toMatchObject({ available: true, text: 'Lead quality from search ads' });
    expect(g.lastReview).toMatchObject({ available: true, by: 'manager' });
    const t = await task('Approved homepage design');
    ok(await manager.post(`/api/growth/projects/${projectId}/memory`, { category: 'approved_designs', title: 'Homepage v2', refType: 'task', refId: t }));
    ok(await manager.post(`/api/growth/projects/${projectId}/memory`, { category: 'experiments', title: 'Shorter form', note: 'Test 3 fields vs 6 from Jan.' }));
    const foreign = await activated();
    const foreignTask = (await q(`insert into ops.tasks (organization_id, client_id, project_id, title, origin, created_by) values ($1,$2,$3,'Other','manual',$4) returning id`, [h.orgId, foreign.clientId, foreign.projectId, owner.membershipId]))[0].id;
    expect((await manager.post(`/api/growth/projects/${projectId}/memory`, { category: 'approved_designs', title: 'x', refType: 'task', refId: foreignTask })).status).toBe(404);
    expect((await manager.post(`/api/growth/projects/${projectId}/memory`, { category: 'feedback', title: 'x' })).status).toBe(400);
    expect((await manager.post(`/api/growth/projects/${projectId}/memory`, { category: 'secrets', title: 'x', note: 'y' })).status).toBe(400);
    g = ok(await owner.get(`/api/growth/projects/${projectId}`));
    const design = g.memory.find((x: any) => x.key === 'approved_designs').items[0];
    expect(design).toMatchObject({ title: 'Homepage v2', refType: 'task', refId: t, source: 'person', recordedBy: 'manager' });
    ok(await manager.post(`/api/growth/memory/${design.id}/supersede`, {}));
    expect((await manager.post(`/api/growth/memory/${design.id}/supersede`, {})).status).toBe(409);
    expect(await count(`select count(*)::int n from ops.audit_events where action in ('growth.memory_add','growth.review','growth.memory_supersede') and outcome='succeeded'`)).toBe(4);
  });

  it('scheduled checks are deterministic, idempotent, scoped to the contract, and create opportunities that need approval', async () => {
    const now = new Date('2026-12-11T15:05:00Z');
    const keys = periodKeys(now);
    expect(keys).toEqual({ realtime: '2026-12-11T15:00', hourly: '2026-12-11T15', daily: '2026-12-11', weekly: '2026-W50', monthly: '2026-11' });
    // A service plan with a high-severity open issue; a failed delivery.
    const plan = (await q(`insert into ops.service_plans (organization_id, client_id, engagement_id, project_id, cadence, status, timezone, anchor_date, created_by) values ($1,$2,$3,$4,'monthly','active','UTC','2026-12-01',$5) returning id`,
      [h.orgId, clientId, engagementId, projectId, owner.membershipId]))[0].id;
    await q(`insert into ops.service_issues (organization_id, service_plan_id, title, severity, opened_by) values ($1,$2,'Contact form emails bounce','high',$3)`, [h.orgId, plan, owner.membershipId]);
    const r1 = await runGrowthChecks(h.db, h.orgId, 'hourly', keys.hourly, now);
    const mine = r1.find((x) => x.projectId === projectId)!;
    expect(mine.ran).toBe(true);
    expect(mine.findings).toBeGreaterThanOrEqual(2);
    expect((await runGrowthChecks(h.db, h.orgId, 'hourly', keys.hourly, now)).find((x) => x.projectId === projectId)!.ran).toBe(false);
    const f = await q(`select area, severity, check_key from ops.growth_findings where project_id=$1 order by check_key`, [projectId]);
    expect(f).toEqual(expect.arrayContaining([expect.objectContaining({ area: 'crm', severity: 'critical', check_key: 'health.crm' })]));
    let g = ok(await owner.get(`/api/growth/projects/${projectId}`));
    const routine = g.opportunities.find((o: any) => o.rule === 'service_issue.open');
    expect(routine).toMatchObject({ changeKind: 'routine', needsOwner: false, status: 'open', title: 'Resolve: Contact form emails bounce' });
    expect(g.health.find((x: any) => x.key === 'crm').state).toBe('critical');
    // Daily: lead drop → a strategy opportunity (owner approval with step-up).
    await q(`insert into ops.growth_readings (organization_id, metric_id, value, measured_on, evidence, recorded_by) select $1, id, 12, '2026-12-10', 'CRM export', $2 from ops.growth_metrics where client_id=$3`, [h.orgId, owner.membershipId, clientId]);
    await runGrowthChecks(h.db, h.orgId, 'daily', keys.daily, now);
    g = ok(await owner.get(`/api/growth/projects/${projectId}`));
    const strategy = g.opportunities.find((o: any) => o.rule === 'leads.drop');
    expect(strategy).toMatchObject({ changeKind: 'strategy', needsOwner: true });
    expect(g.findings.some((x: any) => x.title === 'Qualified leads fell from 24 to 12')).toBe(true);
    // Decisions: routine by a manager; strategy only by the owner with a fresh step-up.
    expect((await staff.post(`/api/growth/opportunities/${routine.id}/decide`, { decision: 'approved', expectedVersion: 1 })).status).toBe(403);
    const ar = ok(await manager.post(`/api/growth/opportunities/${routine.id}/decide`, { decision: 'approved', expectedVersion: 1 }));
    expect((await q(`select origin_ref, department from ops.tasks where id=$1`, [ar.taskId]))[0]).toEqual({ origin_ref: `growth:${routine.id}`, department: 'backend' });
    expect((await manager.post(`/api/growth/opportunities/${routine.id}/decide`, { decision: 'approved', expectedVersion: 2 })).body.code).toBe('invalid_transition');
    expect((await manager.post(`/api/growth/opportunities/${strategy.id}/decide`, { decision: 'approved', expectedVersion: 1 })).status).toBe(403);
    await q(`update ops.sessions set stepped_up_at=null where user_id=$1`, [owner.userId]);
    expect((await owner.post(`/api/growth/opportunities/${strategy.id}/decide`, { decision: 'approved', expectedVersion: 1 })).status).toBe(401);
    await owner.stepUp();
    expect((await owner.post(`/api/growth/opportunities/${strategy.id}/decide`, { decision: 'approved', expectedVersion: 9 })).body.code).toBe('stale');
    ok(await owner.post(`/api/growth/opportunities/${strategy.id}/decide`, { decision: 'rejected', note: 'Seasonal dip', expectedVersion: 1 }));
    expect(await count(`select count(*)::int n from ops.audit_events where action='growth.opportunity_decide' and outcome='denied'`)).toBeGreaterThanOrEqual(2);
    // A person proposes one too (staff with access may).
    ok(await staff.post(`/api/growth/projects/${projectId}/opportunities`, { area: 'seo', title: 'Add service-area pages', changeKind: 'routine' }));
    expect((await outsider.post(`/api/growth/projects/${projectId}/opportunities`, { area: 'seo', title: 'x y z', changeKind: 'routine' })).status).toBe(404);
    // Weekly and monthly write a strategy summary and a report (also a memory record).
    await runGrowthChecks(h.db, h.orgId, 'weekly', keys.weekly, now);
    await runGrowthChecks(h.db, h.orgId, 'monthly', keys.monthly, now);
    g = ok(await owner.get(`/api/growth/projects/${projectId}`));
    expect(g.lastStrategyCheck.available).toBe(true);
    expect(g.checks.find((c: any) => c.cadence === 'monthly')).toMatchObject({ period: '2026-11', findings: 1 });
    const report = g.memory.find((x: any) => x.key === 'performance').items.find((x: any) => x.title === 'Monthly report 2026-11');
    expect(report.source).toBe('check');
    expect(report.note).toMatch(/Qualified leads: 24\nCost per lead: 20.00 USD/);
    expect(g.coordination.length).toBeGreaterThan(0);
    // Out of contracted scope: acquisition not applicable → no lead findings.
    await q(`insert into ops.growth_scopes (organization_id, client_id, dimension, applicable, reason, updated_by) values ($1,$2,'acquisition',false,'Not purchased',$3)`, [h.orgId, clientId, owner.membershipId]);
    const later = new Date('2026-12-12T15:05:00Z');
    await runGrowthChecks(h.db, h.orgId, 'daily', periodKeys(later).daily, later);
    const run = (await q(`select skipped, findings from ops.growth_check_runs where project_id=$1 and cadence='daily' and period_key='2026-12-12'`, [projectId]))[0];
    expect(run.skipped).toContain('out_of_scope:leads');
    expect(await count(`select count(*)::int n from ops.growth_findings f join ops.growth_check_runs r on r.id=f.check_run_id where r.id=(select id from ops.growth_check_runs where project_id=$1 and cadence='daily' and period_key='2026-12-12') and f.area='leads'`, [projectId])).toBe(0);
    // A closed project with no active service plan is not monitored.
    await q(`update ops.service_plans set status='cancelled' where id=$1`, [plan]);
    await q(`update ops.projects set status='completed' where id=$1`, [projectId]);
    await runGrowthChecks(h.db, h.orgId, 'hourly', '2026-12-12T15', later);
    expect((await q(`select skipped, findings from ops.growth_check_runs where project_id=$1 and period_key='2026-12-12T15'`, [projectId]))[0]).toEqual({ skipped: ['no_active_contract'], findings: 0 });
    await q(`update ops.projects set status='active' where id=$1`, [projectId]);
    // No model was called by any check.
    expect(await count(`select count(*)::int n from ops.agent_runs where agent_id=$1`, [gmAgent])).toBe(0);
  });

  it('the worker queues each cadence once per period and runs it through the outbox', async () => {
    const now = new Date();
    await enqueueGrowthChecks(h.db, now);
    await enqueueGrowthChecks(h.db, now);
    expect(await count(`select count(*)::int n from ops.outbox_jobs where kind='growth.check' and organization_id=$1`, [h.orgId])).toBe(5);
    await h.work();
    expect(await count(`select count(*)::int n from ops.outbox_jobs where kind='growth.check' and status='done'`)).toBe(5);
    expect(await count(`select count(*)::int n from ops.growth_check_runs where project_id=$1 and period_key=$2`, [projectId, periodKeys(now).hourly])).toBe(1);
  });
});
