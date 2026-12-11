import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, key, type Harness, type Session } from './harness';
import { postAgentMessage, providerOf } from '../../server/ops/ai-workspace';

// AI workspace: persistent threads of every kind, honest "why no reply"
// system messages (never a fabricated agent reply), provider from the agent
// record, staff isolation, delegation through the existing runner gates and
// review of agent work. No model is called.

type R = { status: number; body: any };
const ok = (r: R, what = '') => { if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

describeDb('AI workspace', () => {
  let h: Harness;
  let owner: Session, manager: Session, staff: Session, staff2: Session;
  let sales: string, support: string, paused: string;
  let clientId: string, projectId: string, taskId: string;

  const agent = async (name: string, role: string, status: string, policy: string) => (await h.db.query(
    `insert into ops.agent_identities (organization_id, role_folder_id, name, status, model_policy, budget_minor, created_by)
     select $1, f.id, $2, $3, $4, 1000, $5 from ops.role_folders f where f.organization_id=$1 and f.role_key=$6 returning id`,
    [h.orgId, name, status, policy, owner.membershipId, role])).rows[0].id as string;

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@example.test', 'owner');
    manager = await h.user('manager@example.test', 'manager');
    staff = await h.user('staff@example.test', 'staff');
    staff2 = await h.user('staff2@example.test', 'staff');
    const roles = (await h.db.query(`select role_key from ops.role_folders where organization_id=$1 order by role_key`, [h.orgId])).rows.map((r: any) => r.role_key);
    const other = roles.find((r: string) => r !== 'orchestrator')!;
    sales = await agent('Sales Agent', other, 'active', 'anthropic:claude-test');
    support = await agent('Support Agent', other, 'active', 'openai:gpt-test');
    paused = await agent('Analytics Agent', other, 'paused', 'fixture');
    await agent('Orchestrator', 'orchestrator', 'pending', 'fixture');
    clientId = (await h.db.query(`insert into ops.clients (organization_id, name, normalized_name, status) values ($1,'Brightside Wellness','brightside wellness','active') returning id`, [h.orgId])).rows[0].id;
    const e = (await h.db.query(`insert into ops.engagements (organization_id, client_id, sequence, title, stage) values ($1,$2,1,'E','execution') returning id`, [h.orgId, clientId])).rows[0].id;
    projectId = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Website development',$4) returning id`, [h.orgId, clientId, e, owner.membershipId])).rows[0].id;
    taskId = (await h.db.query(`insert into ops.tasks (organization_id, client_id, project_id, title, description, origin, created_by) values ($1,$2,$3,'Draft homepage copy','x','manual',$4) returning id`, [h.orgId, clientId, projectId, owner.membershipId])).rows[0].id;
  });
  afterAll(async () => { await h?.close(); });

  it('lists agents with the provider taken from each agent record', async () => {
    const w = ok(await owner.get('/api/ai/workspace'));
    const s = w.agents.find((a: any) => a.id === sales);
    expect(s).toMatchObject({ name: 'Sales Agent', status: 'active', provider: 'anthropic', model: 'claude-test', capabilities: [] });
    expect(w.agents.find((a: any) => a.id === support).provider).toBe('openai');
    expect(w.orchestrator.available).toBe(false);
    expect(w.orchestrator.reason).toMatch(/pending/);
    expect(providerOf('somevendor:x').provider).toBe('unknown');
  });

  it('creates every kind of conversation, idempotently, and keeps its history', async () => {
    const k = key();
    const direct = ok(await owner.post('/api/ai/threads', { kind: 'direct', agentIds: [sales], idempotencyKey: k }));
    expect(ok(await owner.post('/api/ai/threads', { kind: 'direct', agentIds: [sales], idempotencyKey: k })).replayed).toBe(true);
    // A second direct conversation with the same agent reuses the thread.
    expect(ok(await owner.post('/api/ai/threads', { kind: 'direct', agentIds: [sales], idempotencyKey: key() })).id).toBe(direct.id);
    const group = ok(await owner.post('/api/ai/threads', { kind: 'group', agentIds: [sales, support], idempotencyKey: key() }));
    const orchT = ok(await owner.post('/api/ai/threads', { kind: 'orchestrator', agentIds: [], idempotencyKey: key() }));
    await h.db.query(`insert into ops.agent_assignments (organization_id, agent_id, project_id, granted_by) values ($1,$2,$3,$4)`, [h.orgId, support, projectId, owner.membershipId]);
    const proj = ok(await owner.post('/api/ai/threads', { kind: 'project', agentIds: [], projectId, idempotencyKey: key() }));
    const pv = ok(await owner.get(`/api/ai/threads/${proj.id}`));
    expect(pv.thread).toMatchObject({ kind: 'project', title: 'Website development', projectName: 'Website development' });
    expect(pv.participants.some((p: any) => p.kind === 'agent' && p.id === support)).toBe(true);
    expect((await owner.post('/api/ai/threads', { kind: 'direct', agentIds: [sales, support], idempotencyKey: key() })).status).toBe(400);
    expect((await owner.post('/api/ai/threads', { kind: 'group', agentIds: [sales], idempotencyKey: key() })).status).toBe(400);
    expect((await owner.post('/api/ai/threads', { kind: 'project', agentIds: [], idempotencyKey: key() })).status).toBe(400);

    const mk = key();
    ok(await owner.post(`/api/ai/threads/${group.id}/messages`, { body: 'Who can draft the homepage?', idempotencyKey: mk }));
    expect(ok(await owner.post(`/api/ai/threads/${group.id}/messages`, { body: 'Who can draft the homepage?', idempotencyKey: mk })).replayed).toBe(true);
    const gv = ok(await owner.get(`/api/ai/threads/${group.id}`));
    expect(gv.messages.map((x: any) => x.kind)).toEqual(['text', 'system']);
    const w = ok(await owner.get('/api/ai/workspace'));
    expect(w.threads.map((t: any) => t.id)).toEqual(expect.arrayContaining([direct.id, group.id, orchT.id, proj.id]));
    expect(w.threads.find((t: any) => t.id === group.id).lastMessage.kind).toBe('system');
  });

  it('never fabricates an agent reply: it says exactly why no agent answered', async () => {
    const t = ok(await owner.post('/api/ai/threads', { kind: 'direct', agentIds: [paused], idempotencyKey: key() }));
    const r = ok(await owner.post(`/api/ai/threads/${t.id}/messages`, { body: 'Status?', idempotencyKey: key() }));
    expect(r.reply).toBeNull();
    expect(r.note).toBe('No reply: Analytics Agent is paused.');
    const t2 = ok(await owner.post('/api/ai/threads', { kind: 'direct', agentIds: [sales], idempotencyKey: key() }));
    expect(ok(await owner.post(`/api/ai/threads/${t2.id}/messages`, { body: 'Hi', idempotencyKey: key() })).note).toBe('No reply: Sales Agent holds no certified capability.');
    const o = ok(await owner.post('/api/ai/threads', { kind: 'orchestrator', agentIds: [], idempotencyKey: key() }));
    expect(ok(await owner.post(`/api/ai/threads/${o.id}/messages`, { body: 'Plan my week', idempotencyKey: key() })).note).toMatch(/^No reply: The orchestrator agent is pending\./);
    const v = ok(await owner.get(`/api/ai/threads/${t.id}`));
    expect(v.messages.filter((x: any) => x.author_kind === 'agent')).toHaveLength(0);
  });

  it('a browser cannot post as an agent or choose a provider', async () => {
    const t = ok(await owner.post('/api/ai/threads', { kind: 'direct', agentIds: [support], idempotencyKey: key() }));
    expect((await owner.post(`/api/ai/threads/${t.id}/messages`, { body: 'x', idempotencyKey: key(), authorKind: 'agent', authorId: support })).status).toBe(400);
    expect((await owner.post(`/api/ai/threads/${t.id}/messages`, { body: 'x', idempotencyKey: key(), provider: 'openai' })).status).toBe(400);
    // Agent-to-agent messages are written server-side and carry the agent's own provider.
    const id = await postAgentMessage(h.db, h.orgId, t.id, support, { body: 'Handing the summary to Sales Agent.', key: key() });
    const m = (await h.db.query(`select author_kind, provider, model from ops.ai_messages where id=$1`, [id])).rows[0];
    expect(m).toEqual({ author_kind: 'agent', provider: 'openai', model: 'gpt-test' });
    await expect(postAgentMessage(h.db, h.orgId, t.id, sales, { body: 'not in thread', key: key() })).rejects.toThrow(/not part/);
  });

  it('keeps staff to their own conversations and accessible projects', async () => {
    const mine = ok(await staff.post('/api/ai/threads', { kind: 'direct', agentIds: [sales], idempotencyKey: key() }));
    expect((await staff2.get(`/api/ai/threads/${mine.id}`)).status).toBe(404);
    expect((await staff2.post(`/api/ai/threads/${mine.id}/messages`, { body: 'peek', idempotencyKey: key() })).status).toBe(404);
    expect(ok(await staff2.get('/api/ai/workspace')).threads.some((t: any) => t.id === mine.id)).toBe(false);
    expect(ok(await owner.get(`/api/ai/threads/${mine.id}`)).thread.id).toBe(mine.id);
    // Project conversations need access to the company.
    expect((await staff.post('/api/ai/threads', { kind: 'project', agentIds: [], projectId, idempotencyKey: key() })).status).toBe(404);
    await h.db.query(`insert into ops.client_access (organization_id, membership_id, client_id, granted_by) values ($1,$2,$3,$4)`, [h.orgId, staff.membershipId, clientId, owner.membershipId]);
    const pt = ok(await staff.post('/api/ai/threads', { kind: 'project', agentIds: [], projectId, idempotencyKey: key() }));
    expect((await staff2.get(`/api/ai/threads/${pt.id}`)).status).toBe(404);
    expect((await staff.post(`/api/ai/threads/${pt.id}/delegate`, { agentId: support, taskId, idempotencyKey: key() })).status).toBe(403);
  });

  it('delegates only through the runner gates and records refusals honestly', async () => {
    const t = ok(await manager.post('/api/ai/threads', { kind: 'group', agentIds: [sales, support], idempotencyKey: key() }));
    // Sales Agent is not assigned to the project.
    const a = ok(await manager.post(`/api/ai/threads/${t.id}/delegate`, { agentId: sales, taskId, idempotencyKey: key() }));
    expect(a).toMatchObject({ status: 'refused', reason: 'Agent is not assigned to this project.', runId: null });
    // Support Agent is assigned, but the task is not assigned to it: the runner refuses.
    const b = ok(await manager.post(`/api/ai/threads/${t.id}/delegate`, { agentId: support, taskId, idempotencyKey: key() }));
    expect(b.status).toBe('refused');
    expect(b.reason).toMatch(/Assign the task/);
    // Assigned task, but no certification: the runner records a refused run with its reasons.
    await h.db.query(`update ops.tasks set assignee_kind='agent', assignee_id=$2 where id=$1`, [taskId, support]);
    const ck = key();
    const c = ok(await manager.post(`/api/ai/threads/${t.id}/delegate`, { agentId: support, taskId, idempotencyKey: ck }));
    expect(c.status).toBe('refused');
    expect(c.reason).toMatch(/Capability "draft_task_output" is not active/);
    expect(c.runId).toBeTruthy();
    expect(ok(await manager.post(`/api/ai/threads/${t.id}/delegate`, { agentId: support, taskId, idempotencyKey: ck })).replayed).toBe(true);
    const v = ok(await manager.get(`/api/ai/threads/${t.id}`));
    expect(v.messages.filter((x: any) => x.kind === 'delegation_request')).toHaveLength(3);
    expect(v.messages.filter((x: any) => x.kind === 'agent_output')).toHaveLength(0);
    expect((await h.db.query(`select count(*)::int n from ops.agent_runs where agent_id=$1 and status='refused'`, [support])).rows[0].n).toBe(1);
  });

  it('reviews agent work only, once, by an owner or manager', async () => {
    const t = ok(await owner.post('/api/ai/threads', { kind: 'direct', agentIds: [support], idempotencyKey: key() }));
    const run = (await h.db.query(`insert into ops.agent_runs (organization_id, agent_id, project_id, task_id, capability, model, prompt_version, status, idempotency_key)
       values ($1,$2,$3,$4,'draft_task_output','fixture','v1','proposed',$5) returning id`, [h.orgId, support, projectId, taskId, key()])).rows[0].id;
    const out = await postAgentMessage(h.db, h.orgId, t.id, support, { kind: 'agent_output', body: 'Draft ready for review.', agentRunId: run, taskId, key: key() });
    const text = ok(await owner.get(`/api/ai/threads/${t.id}`)).messages.find((x: any) => x.kind === 'text');
    if (text) expect((await owner.post(`/api/ai/messages/${text.id}/review`, { decision: 'accepted' })).status).toBe(400);
    expect((await staff.post(`/api/ai/messages/${out}/review`, { decision: 'accepted' })).status).toBe(403);
    ok(await owner.post(`/api/ai/messages/${out}/review`, { decision: 'rejected', note: 'Needs the service area.' }));
    expect((await owner.post(`/api/ai/messages/${out}/review`, { decision: 'accepted' })).status).toBe(409);
    const v = ok(await owner.get(`/api/ai/threads/${t.id}`));
    expect(v.messages.find((x: any) => x.id === out)).toMatchObject({ provider: 'openai', review: 'Rejected: Needs the service area.' });
    const auditRow = (await h.db.query(`select metadata from ops.audit_events where action='ai.review' order by occurred_at desc limit 1`)).rows[0];
    expect(JSON.stringify(auditRow.metadata)).not.toMatch(/service area/);
  });
});

describeDb('AI workspace with agent actions off', () => {
  let h: Harness;
  afterAll(async () => { await h?.close(); });
  it('explains the switched-off flag instead of replying', async () => {
    h = await harness({ OPS_FLAG_AGENT_ACTIONS: '0' });
    const owner = await h.user('owner@example.test', 'owner');
    const a = (await h.db.query(`insert into ops.agent_identities (organization_id, role_folder_id, name, status, created_by)
       select $1, f.id, 'Sales Agent', 'active', $2 from ops.role_folders f where f.organization_id=$1 limit 1 returning id`, [h.orgId, owner.membershipId])).rows[0].id;
    const t = ok(await owner.post('/api/ai/threads', { kind: 'direct', agentIds: [a], idempotencyKey: key() }));
    const r = ok(await owner.post(`/api/ai/threads/${t.id}/messages`, { body: 'Hello', idempotencyKey: key() }));
    expect(r.note).toBe('No reply: agent actions are switched off (OPS_FLAG_AGENT_ACTIONS).');
    const w = ok(await owner.get('/api/ai/workspace'));
    expect(w.flags.agentActions).toBe(false);
    expect(w.orchestrator.reason).toMatch(/switched off/);
  });
});
