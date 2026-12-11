import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, key, type Harness, type Session } from './harness';
import { graphProblems, receptionistTemplate, simulate, type Graph } from '../../server/ops/studio-tools/automation/graph';
import { defaultReceptionist, firstSlot, runScript, withinHours, type ReceptionistConfig } from '../../server/ops/studio-tools/automation/receptionist';
import { matchIntegrations } from '../../server/ops/studio-tools/backend/service';
import { fixtureHealth, httpHealth, publicHttpsUrl, publicOnlyLookup } from '../../server/ops/studio-tools/backend/health';

// Run 2 workstream E (MB-7.5 Automation and Backend): workflow documents
// with versions, the deterministic simulator (side effects recorded as
// "would do", never executed), revisions, pause/resume, takeover/return,
// receptionist configuration and scripted test conversations through the
// fixture voice adapter, Backend environments/checks/integrations/costs and
// both global dashboards. Roles, tenant scope and audit rows are checked.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const noAi = async () => ({ output: 'x', costMinor: 0, label: 'test' });

const G: Graph = {
  nodes: [
    { key: 'start', label: 'New lead', type: 'trigger', x: 0, y: 0, instructions: '', config: { event: 'Form submitted' } },
    { key: 'big', label: 'Big job?', type: 'condition', x: 0, y: 0, instructions: '', config: { field: 'lead.budget', op: 'gt', value: 1000 } },
    { key: 'tag', label: 'Tag', type: 'action', x: 0, y: 0, instructions: '', config: { operation: 'set_field', service: '', field: 'lead.tier', value: 'priority {{lead.name}}' } },
    { key: 'ai', label: 'Draft reply', type: 'ai_step', x: 0, y: 0, instructions: 'Write a reply', config: { outputField: 'reply', fixtureOutput: 'Hello!', agentId: null, code: null } },
    { key: 'ok', label: 'Approve', type: 'human_approval', x: 0, y: 0, instructions: '', config: { approver: 'owner', question: 'Send it?' } },
    { key: 'send', label: 'Send', type: 'action', x: 0, y: 0, instructions: 'To {{lead.email}}: {{reply}}', config: { operation: 'send_message', service: 'Email', field: null, value: null } },
    { key: 'small', label: 'Notify', type: 'action', x: 0, y: 0, instructions: 'Small lead {{lead.name}}', config: { operation: 'notify_team', service: 'Slack', field: null, value: null } },
  ],
  edges: [
    { from: 'start', to: 'big', branch: null }, { from: 'big', to: 'tag', branch: 'true' }, { from: 'tag', to: 'ai', branch: null },
    { from: 'ai', to: 'ok', branch: null }, { from: 'ok', to: 'send', branch: null }, { from: 'big', to: 'small', branch: 'false' },
  ],
};

describe('workflow graph and simulator (pure)', () => {
  it('validates structure: one trigger, branches only from conditions, no loops', () => {
    expect(graphProblems(G)).toEqual([]);
    expect(graphProblems({ nodes: G.nodes, edges: [...G.edges, { from: 'send', to: 'big', branch: null }] })).toEqual(['The workflow has a loop. Connections must not lead back to an earlier step.']);
    expect(graphProblems({ nodes: G.nodes, edges: [{ from: 'big', to: 'tag', branch: null }] })[0]).toMatch(/needs a branch/);
    expect(graphProblems({ nodes: [...G.nodes, { ...G.nodes[0], key: 'start2' }], edges: [] })).toContain('A workflow has exactly one trigger.');
    expect(graphProblems({ nodes: G.nodes, edges: [{ from: 'tag', to: 'start', branch: null }] })[0]).toMatch(/Nothing can lead into the trigger/);
    expect(graphProblems(receptionistTemplate())).toEqual([]);
  });

  it('runs deterministic steps, records side effects as would-do and stops at an approval', async () => {
    const r = await simulate(G, { data: { lead: { name: 'Ana', budget: 5000, email: 'ana@example.test' } } }, noAi);
    expect(r.status).toBe('stopped');
    expect(r.steps.map((s) => [s.nodeKey, s.outcome])).toEqual([['start', 'ran'], ['big', 'ran'], ['tag', 'ran'], ['ai', 'ai_output'], ['ok', 'waiting_approval']]);
    expect(r.data).toMatchObject({ lead: { tier: 'priority Ana' }, reply: 'x' });
    const done = await simulate(G, { data: { lead: { name: 'Ana', budget: 5000, email: 'ana@example.test' } }, approvals: { ok: true } }, noAi);
    expect(done.status).toBe('passed');
    const send = done.steps.find((s) => s.nodeKey === 'send')!;
    expect(send.outcome).toBe('would_do');
    expect(send.detail).toContain('Not performed in a test');
    expect(send.detail).toContain('To ana@example.test: x');
    const rejected = await simulate(G, { data: { lead: { budget: 5000 } }, approvals: { ok: false } }, noAi);
    expect(rejected.steps.map((s) => s.nodeKey)).not.toContain('send');
    const small = await simulate(G, { data: { lead: { name: 'Bo', budget: 10 } } }, noAi);
    expect(small.status).toBe('passed');
    expect(small.steps.map((s) => s.nodeKey)).toEqual(['start', 'big', 'small']);
    const failing = await simulate(G, { data: { lead: { budget: 5000 } } }, async () => { throw new Error('no output'); });
    expect(failing).toMatchObject({ status: 'failed', error: 'Draft reply: no output' });
  });
});

const RC = (): ReceptionistConfig => ({
  ...defaultReceptionist('America/New_York'),
  businessHours: { mon: [{ open: '09:00', close: '17:00' }], tue: [{ open: '09:00', close: '17:00' }], wed: [], thu: [], fri: [], sat: [], sun: [] },
  greeting: 'Thanks for calling Harbor Dental.',
  knowledge: [{ id: 'parking', question: 'Where do I park?', answer: 'Parking is behind the building.', keywords: ['park'] }],
  qualificationQuestions: [{ id: 'q1', question: 'May I have your name?', field: 'name', required: true }, { id: 'q2', question: 'Are you a new patient?', field: 'new_patient', required: true }],
  booking: { enabled: true, serviceName: 'cleaning', appointmentMinutes: 60, leadTimeHours: 2, bufferMinutes: 0 },
  transfer: { mode: 'warm', targetE164: '+15555550100' },
  escalation: { keywords: ['emergency'], action: 'transfer', message: 'Let me get the doctor.' },
});

describe('receptionist script (pure)', () => {
  const monday10 = new Date('2026-12-14T15:00:00Z'); // Mon 10:00 New York
  it('business hours and first slot follow the rules in the client time zone', () => {
    const c = RC();
    expect(withinHours(c, monday10)).toBe(true);
    expect(withinHours(c, new Date('2026-12-14T23:00:00Z'))).toBe(false);
    expect(firstSlot(c, monday10)!.toISOString()).toBe('2026-12-14T17:00:00.000Z'); // 12:00 local
    expect(firstSlot(c, new Date('2026-12-15T21:00:00Z'))!.toISOString()).toBe('2026-12-21T14:00:00.000Z'); // next Monday 09:00
    expect(firstSlot({ ...c, businessHours: { ...c.businessHours, mon: [], tue: [] } }, monday10)).toBeNull();
  });
  it('qualifies, answers from knowledge, books and confirms', () => {
    const { turns, outcome } = runScript(RC(), ['I need a cleaning', 'Ana Silva', 'Where do I park?', 'yes', 'yes'], monday10);
    expect(turns[0]).toMatchObject({ role: 'agent', text: 'Thanks for calling Harbor Dental.' });
    expect(outcome.answers).toEqual({ reason: 'I need a cleaning', name: 'Ana Silva', new_patient: 'yes' });
    expect(outcome.knowledgeUsed).toEqual(['parking']);
    expect(outcome.confirmed).toBe(true);
    expect(outcome.flow.map((f) => [f.stage, f.status])).toEqual([['call', 'done'], ['ai', 'done'], ['qualify', 'done'], ['schedule', 'would_do'], ['crm', 'would_do'], ['confirmation', 'would_do']]);
  });
  it('escalates by keyword: transfer inside hours, a message outside', () => {
    expect(runScript(RC(), ['This is an emergency'], monday10).outcome.transfer).toEqual({ mode: 'warm', to: '+15555550100' });
    const after = runScript(RC(), ['emergency!'], new Date('2026-12-14T23:30:00Z'));
    expect(after.outcome).toMatchObject({ withinHours: false, transfer: null, tookMessage: true });
    expect(after.turns[0].text).toBe('Thanks for calling. We are closed right now.');
  });
});

describe('backend pure rules', () => {
  it('only public https addresses; fixture health never sends', async () => {
    expect(publicHttpsUrl('https://example.com')).toBeTruthy();
    for (const u of ['http://example.com', 'https://localhost', 'https://10.0.0.1', 'https://db.internal', 'https://user:pw@example.com']) expect(publicHttpsUrl(u)).toBeNull();
    expect(await fixtureHealth.check('https://shop.example.com', new Date(0))).toMatchObject({ mode: 'fixture', ok: true, detail: 'Fixture result: no request was sent.' });
    expect((await fixtureHealth.check('https://down.example.com', new Date(0))).ok).toBe(false);
  });
  it('the live checker never reaches a private address, whatever the name says', async () => {
    expect(publicHttpsUrl('https://example.com:8443/')).toBeNull();
    // "localhost.example" style names: the name looks public, the address is not.
    const err = await new Promise<Error | null>((res) => publicOnlyLookup('localhost', {}, (e) => res(e)));
    expect(err?.message).toBe('private_address');
    const r = await httpHealth.check('https://127.0.0.1.nip.io/', new Date(0));
    expect(r.ok).toBe(false);
    expect(r.statusCode).toBeNull();
  });
  it('integrations match the purchased scope only', () => {
    const m = matchIntegrations([{ label: 'Service: Shopify store build (SHOP-1)', text: 'shop-1 shopify store build ecommerce' }]);
    expect(m.map((x) => x.t.key)).toEqual(['shopify_store', 'shopify_payments']);
    expect(matchIntegrations([])).toEqual([]);
  });
});

describeDb('workstream E: Automation and Backend Studio', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let other: Session;
  let projectId: string;
  let clientId: string;
  let otherProject: string;

  const audits = async (action: string, outcome = 'succeeded') => (await h.db.query(`select subject_id, metadata from ops.audit_events where action=$1 and outcome=$2 order by occurred_at`, [action, outcome])).rows;
  const project = async (s: Session, name: string, orgId: string, by: string) => {
    const lead = ok(await s.post('/api/leads', { businessName: name, contactName: 'Pat', contactEmail: `pat@${name.replace(/\s/g, '').toLowerCase()}.example` }), 'lead');
    const conv = ok(await s.post(`/api/leads/${lead.id}/convert`, {}), 'convert');
    const pid = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,$4,$5) returning id`, [orgId, conv.clientId, conv.engagementId, name, by])).rows[0].id as string;
    return { pid, clientId: conv.clientId as string, engagementId: conv.engagementId as string };
  };

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@wse.test', 'owner');
    manager = await h.user('manager@wse.test', 'manager');
    staff = await h.user('staff@wse.test', 'staff');
    other = await h.user('owner@other-wse.test', 'owner', { orgId: h.org2Id });
    await owner.stepUp();
    const p = await project(manager, 'Harbor Shop', h.orgId, owner.membershipId);
    projectId = p.pid;
    clientId = p.clientId;
    // Purchased scope: an accepted option with a Shopify store service.
    const approve = async (kind: string, subjectId: string) => {
      const a = (ok(await owner.get('/api/approvals')) as any[]).find((x) => x.kind === kind && x.subject_id === subjectId);
      ok(await owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash, reason: null }));
    };
    ok(await manager.post('/api/catalog/families', { key: 'wse_svc', title: 'WS-E services' }));
    const item = ok(await manager.post('/api/catalog/items', { code: 'WSE-SHOP', name: 'Shopify store build', familyKey: 'wse_svc', phase: 'synthetic', complexity: 'basic', unit: 'flat', content: { description: 'Synthetic', priceMinMinor: 100_000, priceMaxMinor: 100_000 } }));
    ok(await manager.post(`/api/catalog/versions/${item.versionId}/submit`, {}));
    await approve('catalog_version', item.versionId);
    await h.db.query(`insert into ops.proposal_versions (organization_id, client_id, engagement_id, version, status, currency, line_items, total_minor, scope, content_hash, options, accepted_option, accepted_at, created_by)
      values ($1,$2,$3,1,'accepted','usd','[]',100000,'Store','h',$4,'option-1',now(),$5)`,
    [h.orgId, clientId, p.engagementId, JSON.stringify([{ key: 'option-1', name: 'Store', lines: [{ catalogVersionId: item.versionId }] }]), owner.membershipId]);
    const o = await project(other, 'Other Co', h.org2Id, other.membershipId);
    otherProject = o.pid;
  });
  afterAll(async () => { await h?.close(); });

  let wf: string;
  it('creates a versioned workflow; saves new versions with optimistic locking; refuses invalid graphs', async () => {
    const c = ok(await staff.post(`/api/studio-tools/automation/projects/${projectId}/workflows`, { name: 'Lead follow-up', category: 'sales' }).then(async (r) => {
      // Staff without client access cannot see the project (404), then can once granted.
      expect(r.status).toBe(404);
      await h.db.query(`insert into ops.client_access (organization_id, client_id, membership_id, granted_by) values ($1,$2,$3,$4)`, [h.orgId, clientId, staff.membershipId, owner.membershipId]);
      return staff.post(`/api/studio-tools/automation/projects/${projectId}/workflows`, { name: 'Lead follow-up', category: 'sales' });
    }));
    wf = c.id;
    let v = ok(await staff.get(`/api/studio-tools/automation/workflows/${wf}`));
    expect(v).toMatchObject({ state: 'draft', currentVersion: 1, version: 1, problems: [] });
    expect(v.graph.nodes).toHaveLength(1);
    const s = ok(await staff.put(`/api/studio-tools/automation/workflows/${wf}/graph`, { graph: G, expectedVersion: 1, note: 'First draft' }));
    expect(s).toMatchObject({ currentVersion: 2, version: 2 });
    expect((await staff.put(`/api/studio-tools/automation/workflows/${wf}/graph`, { graph: G, expectedVersion: 1 })).body.code).toBe('stale');
    const bad = await staff.put(`/api/studio-tools/automation/workflows/${wf}/graph`, { graph: { nodes: G.nodes, edges: [...G.edges, { from: 'send', to: 'big', branch: null }] }, expectedVersion: 2 });
    expect(bad.status).toBe(400);
    expect((await staff.put(`/api/studio-tools/automation/workflows/${wf}/graph`, { graph: { nodes: [{ key: 'X', type: 'trigger' }], edges: [] }, expectedVersion: 2 })).status).toBe(400);
    v = ok(await owner.get(`/api/studio-tools/automation/workflows/${wf}`));
    expect(v.versions.map((x: any) => x.version)).toEqual([2, 1]);
    expect(v.connectedServices.map((x: any) => x.name)).toEqual(['Email', 'Slack']);
    // Versions are immutable in the database.
    await expect(h.db.query(`update ops.automation_workflow_versions set note='x' where workflow_id=$1`, [wf])).rejects.toThrow(/immutable/);
    expect((await audits('automation.workflow.save')).length).toBe(1);
    // Other organization: 404 everywhere.
    expect((await other.get(`/api/studio-tools/automation/workflows/${wf}`)).status).toBe(404);
    expect((await other.get(`/api/studio-tools/automation/projects/${projectId}/workflows`)).status).toBe(404);
    expect((await owner.get(`/api/studio-tools/automation/projects/${otherProject}/workflows`)).status).toBe(404);
  });

  it('test runs: deterministic, idempotent, would-do side effects, fixture cost 0 with its label', async () => {
    const k = key();
    const body = { data: { lead: { name: 'Ana', budget: 5000, email: 'ana@example.test' } }, approvals: { ok: true }, idempotencyKey: k };
    const r = ok(await staff.post(`/api/studio-tools/automation/workflows/${wf}/test-runs`, body));
    expect(r).toMatchObject({ status: 'passed', version: 2, costMinor: 0, replayed: false });
    expect(r.costLabel).toMatch(/^0 recorded: Fixture output \(no model called, no cost\)/);
    expect(r.steps.find((x: any) => x.nodeKey === 'send').outcome).toBe('would_do');
    const again = ok(await staff.post(`/api/studio-tools/automation/workflows/${wf}/test-runs`, body));
    expect(again).toMatchObject({ id: r.id, replayed: true });
    const v = ok(await staff.get(`/api/studio-tools/automation/workflows/${wf}`));
    expect(v.state).toBe('testing'); // first test moves a draft to testing
    expect(v.history).toMatchObject({ runs: 1, failed: 0, costMinor: 0 });
    expect(v.canMarkRunning).toBeNull();
    expect(Number((await h.db.query(`select count(*) n from ops.ledger_entries where subject_type='automation_run'`)).rows[0].n)).toBe(0);
    // An AI step with an uncertified agent falls back to the fixture output and says why.
    const roleKey = (await h.db.query(`select role_key from ops.role_folders where organization_id=$1 order by role_key limit 1`, [h.orgId])).rows[0].role_key;
    const agent = ok(await owner.post('/api/agents', { roleKey, name: 'Automation drafter', budgetMinor: 0 }), 'agent').id as string;
    {
      const g2 = structuredClone(G);
      (g2.nodes[3] as any).config.agentId = agent;
      (g2.nodes[3] as any).config.code = 'WSE-SHOP';
      const cur = ok(await staff.get(`/api/studio-tools/automation/workflows/${wf}`));
      ok(await staff.put(`/api/studio-tools/automation/workflows/${wf}/graph`, { graph: g2, expectedVersion: cur.version }));
      const g = ok(await staff.post(`/api/studio-tools/automation/workflows/${wf}/test-runs`, { ...body, idempotencyKey: key() }));
      expect(g.steps.find((x: any) => x.nodeKey === 'ai').source).toMatch(/the agent gate did not allow the agent/);
      expect((await audits('execution.authorize', 'denied')).length).toBeGreaterThan(0);
      const back = ok(await staff.get(`/api/studio-tools/automation/workflows/${wf}`));
      ok(await staff.put(`/api/studio-tools/automation/workflows/${wf}/graph`, { graph: G, expectedVersion: back.version }));
      ok(await staff.post(`/api/studio-tools/automation/workflows/${wf}/test-runs`, { ...body, idempotencyKey: key() }));
    }
  });

  it('marking running is owner only and needs a passing test of the current version; editing sends it back to testing', async () => {
    let v = ok(await owner.get(`/api/studio-tools/automation/workflows/${wf}`));
    const den = await manager.post(`/api/studio-tools/automation/workflows/${wf}/state`, { action: 'mark_running', reason: 'n8n on client VPS', expectedVersion: v.version });
    expect(den.status).toBe(403);
    expect((await audits('automation.workflow.mark_running', 'denied')).length).toBe(1);
    expect((await owner.post(`/api/studio-tools/automation/workflows/${wf}/state`, { action: 'mark_running', reason: null, expectedVersion: v.version })).status).toBe(400);
    ok(await owner.post(`/api/studio-tools/automation/workflows/${wf}/state`, { action: 'mark_running', reason: 'n8n on client VPS', expectedVersion: v.version }));
    v = ok(await owner.get(`/api/studio-tools/automation/workflows/${wf}`));
    expect(v).toMatchObject({ state: 'running', runningNote: 'n8n on client VPS' });
    const g = structuredClone(G);
    g.nodes[0].label = 'New lead form';
    ok(await staff.put(`/api/studio-tools/automation/workflows/${wf}/graph`, { graph: g, expectedVersion: v.version }));
    v = ok(await owner.get(`/api/studio-tools/automation/workflows/${wf}`));
    expect(v.state).toBe('testing');
    expect(v.canMarkRunning).toMatch(/passing test/);
    expect((await owner.post(`/api/studio-tools/automation/workflows/${wf}/state`, { action: 'mark_running', reason: 'x', expectedVersion: v.version })).body.code).toBe('untested');
  });

  it('pause/resume (owner or manager), block, revisions on nodes', async () => {
    let v = ok(await owner.get(`/api/studio-tools/automation/workflows/${wf}`));
    expect((await staff.post(`/api/studio-tools/automation/workflows/${wf}/state`, { action: 'pause', reason: 'x', expectedVersion: v.version })).status).toBe(403);
    ok(await manager.post(`/api/studio-tools/automation/workflows/${wf}/state`, { action: 'pause', reason: 'Client asked to wait', expectedVersion: v.version }));
    v = ok(await owner.get(`/api/studio-tools/automation/workflows/${wf}`));
    expect(v).toMatchObject({ state: 'paused', pausedFrom: 'testing', pausedReason: 'Client asked to wait' });
    ok(await manager.post(`/api/studio-tools/automation/workflows/${wf}/state`, { action: 'resume', expectedVersion: v.version }));
    v = ok(await owner.get(`/api/studio-tools/automation/workflows/${wf}`));
    expect(v.state).toBe('testing');
    ok(await staff.post(`/api/studio-tools/automation/workflows/${wf}/state`, { action: 'block', reason: 'Waiting for CRM access', expectedVersion: v.version }));
    const dash = ok(await manager.get('/api/studio-tools/automation/dashboard'));
    expect(dash.counts).toMatchObject({ blocked: 1, running: 0, testing: 0, total: 1 });
    expect(dash.attention[0]).toMatchObject({ id: wf, blocked: 'Waiting for CRM access', clientName: 'Harbor Shop' });
    // Revisions: only for nodes in the current version.
    expect((await staff.post(`/api/studio-tools/automation/workflows/${wf}/revisions`, { nodeKey: 'nope', body: 'x' })).status).toBe(400);
    const rv = ok(await staff.post(`/api/studio-tools/automation/workflows/${wf}/revisions`, { nodeKey: 'ai', body: 'Make the reply shorter.' }));
    v = ok(await owner.get(`/api/studio-tools/automation/workflows/${wf}`));
    expect(v.revisions[0]).toMatchObject({ node_key: 'ai', status: 'open' });
    ok(await staff.post(`/api/studio-tools/automation/workflows/${wf}/revisions/${rv.id}/resolve`, { status: 'done', note: 'Shortened.' }));
    expect((await staff.post(`/api/studio-tools/automation/workflows/${wf}/revisions/${rv.id}/resolve`, { status: 'done' })).body.code).toBe('resolved');
    expect((await other.post(`/api/studio-tools/automation/workflows/${wf}/revisions`, { nodeKey: 'ai', body: 'x' })).status).toBe(404);
  });

  it('takeover / return (owner only): others cannot edit while taken over; return restores the state', async () => {
    let v = ok(await owner.get(`/api/studio-tools/automation/workflows/${wf}`));
    ok(await owner.post(`/api/studio-tools/automation/workflows/${wf}/state`, { action: 'unblock', expectedVersion: v.version }));
    expect((await manager.post(`/api/studio-tools/automation/workflows/${wf}/takeover`, { reason: 'x' })).status).toBe(403);
    ok(await owner.post(`/api/studio-tools/automation/workflows/${wf}/takeover`, { reason: 'Fixing the approval step' }));
    v = ok(await staff.get(`/api/studio-tools/automation/workflows/${wf}`));
    expect(v).toMatchObject({ state: 'paused', pausedFrom: 'testing' });
    expect(v.takeover).toMatchObject({ reason: 'Fixing the approval step', byYou: false });
    expect(v.can.edit).toBe(false);
    const g = structuredClone(G);
    g.nodes[4].label = 'Owner approves';
    expect((await staff.put(`/api/studio-tools/automation/workflows/${wf}/graph`, { graph: g, expectedVersion: v.version })).status).toBe(403);
    ok(await owner.put(`/api/studio-tools/automation/workflows/${wf}/graph`, { graph: g, expectedVersion: v.version }));
    expect((await owner.post(`/api/studio-tools/automation/workflows/${wf}/takeover`, { reason: 'again' })).body.code).toBe('already_taken_over');
    ok(await owner.post(`/api/studio-tools/automation/workflows/${wf}/return`, { note: 'Approval step fixed.' }));
    v = ok(await staff.get(`/api/studio-tools/automation/workflows/${wf}`));
    expect(v).toMatchObject({ state: 'testing', takeover: null });
    expect(v.can.edit).toBe(true);
    expect((await audits('automation.return'))[0].metadata).toMatchObject({ restored: true });
  });

  it('time-saving estimate only from owner-entered assumptions', async () => {
    let v = ok(await owner.get(`/api/studio-tools/automation/workflows/${wf}`));
    expect(v.timeSaving).toBeNull();
    expect((await manager.put(`/api/studio-tools/automation/workflows/${wf}/assumptions`, { assumptions: { minutesSavedPerRun: 6, runsPerMonth: 100 } })).status).toBe(403);
    ok(await owner.put(`/api/studio-tools/automation/workflows/${wf}/assumptions`, { assumptions: { minutesSavedPerRun: 6, runsPerMonth: 100, note: 'Owner estimate' } }));
    v = ok(await owner.get(`/api/studio-tools/automation/workflows/${wf}`));
    expect(v.timeSaving).toMatchObject({ hoursPerMonth: 10, basis: 'Estimate from the owner’s assumptions; not measured.' });
  });

  it('receptionist: config in the VoiceAgentConfig shape, recording needs the owner with step-up, scripted tests through the fixture voice adapter', async () => {
    let r = ok(await staff.get(`/api/studio-tools/automation/projects/${projectId}/receptionist`));
    expect(r).toMatchObject({ saved: false, version: 0, provider: { chosen: null } });
    expect(r.config.recording.enabled).toBe(false);
    expect(r.comparison.verified).toBe(false);
    expect(r.comparison.candidates).toContain('Retell AI');
    expect((await staff.post(`/api/studio-tools/automation/projects/${projectId}/receptionist/tests`, { callerTurns: ['hi'] })).body.code).toBe('not_configured');
    const cfg = RC();
    ok(await staff.put(`/api/studio-tools/automation/projects/${projectId}/receptionist`, { config: cfg, expectedVersion: 0 }));
    expect((await staff.put(`/api/studio-tools/automation/projects/${projectId}/receptionist`, { config: cfg, expectedVersion: 0 })).body.code).toBe('stale');
    expect((await staff.put(`/api/studio-tools/automation/projects/${projectId}/receptionist`, { config: { ...cfg, transfer: { mode: 'cold', targetE164: '555' } }, expectedVersion: 1 })).status).toBe(400);
    // Recording: staff and manager refused (audited); missing disclosure refused.
    const rec = { ...cfg, recording: { enabled: true, disclosureText: 'This call may be recorded.', retentionDays: 7 } };
    expect((await manager.put(`/api/studio-tools/automation/projects/${projectId}/receptionist`, { config: rec, expectedVersion: 1 })).status).toBe(403);
    expect((await audits('receptionist.recording', 'denied')).length).toBe(1);
    expect((await owner.put(`/api/studio-tools/automation/projects/${projectId}/receptionist`, { config: { ...rec, recording: { ...rec.recording, disclosureText: null } }, expectedVersion: 1 })).status).toBe(400);
    // Recording off: the transcript is shown but not kept.
    const t1 = ok(await staff.post(`/api/studio-tools/automation/projects/${projectId}/receptionist/tests`, { callerTurns: ['I need a cleaning', 'Ana', 'Where do I park?', 'yes', 'yes'], at: '2026-12-14T15:00:00Z' }));
    expect(t1.transcriptKept).toBe(false);
    expect(t1.transcript.length).toBeGreaterThan(5);
    expect(t1.outcome.confirmed).toBe(true);
    expect(t1.adapter).toMatchObject({ connectorKey: 'voice_receptionist', mode: 'fixture' });
    expect((await h.db.query(`select transcript from ops.receptionist_tests where id=$1`, [t1.id])).rows[0].transcript).toBeNull();
    // The fixture adapter saw signed webhook events for this client only.
    const calls = h.providers && (await import('../../server/ops/connectors/base')).fixtureWorld(h.providers).calls.filter((c) => c.family === 'voice');
    expect(calls!.map((c) => c.method)).toEqual(expect.arrayContaining(['saveAgentConfigDraft', 'receiveWebhook', 'transcript']));
    // Owner turns recording on: then the transcript is kept.
    ok(await owner.put(`/api/studio-tools/automation/projects/${projectId}/receptionist`, { config: rec, expectedVersion: 1 }));
    const t2 = ok(await staff.post(`/api/studio-tools/automation/projects/${projectId}/receptionist/tests`, { callerTurns: ['This is an emergency'], at: '2026-12-14T15:00:00Z' }));
    expect(t2).toMatchObject({ transcriptKept: true, outcome: { transfer: { mode: 'warm', to: '+15555550100' } } });
    r = ok(await staff.get(`/api/studio-tools/automation/projects/${projectId}/receptionist`));
    expect(r.tests.map((x: any) => x.transcriptKept)).toEqual([true, false]);
    expect((await audits('receptionist.test')).length).toBe(2);
    expect((await other.get(`/api/studio-tools/automation/projects/${projectId}/receptionist`)).status).toBe(404);
  });

  it('backend: environments (owner/manager), fixture health, checks with evidence, scope-matched integrations, owner-only steps', async () => {
    let b = ok(await staff.get(`/api/studio-tools/backend/projects/${projectId}`));
    expect(b.environments.map((e: any) => [e.kind, e.status])).toEqual([['staging', 'not_set_up'], ['production', 'not_set_up']]);
    expect(b.healthChecker.mode).toBe('fixture');
    expect(b.integrations.groups.map((g: any) => g.key)).toEqual(['commerce']);
    expect(b.integrations.groups[0].items.map((x: any) => x.key)).toEqual(['shopify_store', 'shopify_payments']);
    expect(b.integrations.groups[0].items[0].matchedBy).toEqual(['Service: Shopify store build (WSE-SHOP)']);
    expect(b.integrations.addable).toEqual([]); // staff cannot add
    expect((await staff.put(`/api/studio-tools/backend/projects/${projectId}/environments/staging`, { url: 'https://staging.harbor.example', status: 'building', lastDeployAt: null, lastDeployNote: null, expectedVersion: 0 })).status).toBe(403);
    expect((await manager.put(`/api/studio-tools/backend/projects/${projectId}/environments/staging`, { url: 'https://localhost', status: 'building', lastDeployAt: null, lastDeployNote: null, expectedVersion: 0 })).status).toBe(400);
    ok(await manager.put(`/api/studio-tools/backend/projects/${projectId}/environments/staging`, { url: 'https://staging.harbor.example', status: 'live', lastDeployAt: '2026-12-10T10:00:00Z', lastDeployNote: 'First deploy', expectedVersion: 0 }));
    const hc = ok(await manager.post(`/api/studio-tools/backend/projects/${projectId}/environments/staging/health`, {}));
    expect(hc).toMatchObject({ mode: 'fixture', ok: true, statusCode: 200 });
    expect((await manager.post(`/api/studio-tools/backend/projects/${projectId}/environments/production/health`, {})).body.code).toBe('no_url');
    // Checks need evidence for a result.
    expect((await staff.put(`/api/studio-tools/backend/projects/${projectId}/checks/testing/journeys`, { status: 'passed', evidence: null, evidenceUrl: null, expectedVersion: 0 })).status).toBe(400);
    expect((await staff.put(`/api/studio-tools/backend/projects/${projectId}/checks/testing/journeys`, { status: 'done', evidence: 'x', evidenceUrl: null, expectedVersion: 0 })).status).toBe(400);
    ok(await staff.put(`/api/studio-tools/backend/projects/${projectId}/checks/testing/journeys`, { status: 'passed', evidence: 'Signed up, booked, paid in test mode.', evidenceUrl: null, expectedVersion: 0 }));
    ok(await staff.put(`/api/studio-tools/backend/projects/${projectId}/checks/infrastructure/db-backups`, { status: 'failed', evidence: 'No backup schedule found.', evidenceUrl: null, expectedVersion: 0 }));
    const cc = ok(await staff.post(`/api/studio-tools/backend/projects/${projectId}/checks/testing`, { category: 'errors', title: 'Checkout errors logged' }));
    expect(cc.key).toMatch(/^custom-/);
    // Integration steps: owner-only blockers.
    expect((await staff.put(`/api/studio-tools/backend/projects/${projectId}/integrations/shopify_payments/steps/kyc`, { done: true, note: null, expectedVersion: 0 })).status).toBe(403);
    ok(await staff.put(`/api/studio-tools/backend/projects/${projectId}/integrations/shopify_store/steps/products`, { done: true, note: '42 products', expectedVersion: 0 }));
    ok(await owner.put(`/api/studio-tools/backend/projects/${projectId}/integrations/shopify_payments/steps/kyc`, { done: true, note: 'Verified', expectedVersion: 0 }));
    expect((await staff.put(`/api/studio-tools/backend/projects/${projectId}/integrations/stripe/steps/products`, { done: true, note: null, expectedVersion: 0 })).status).toBe(404); // not in scope
    expect((await staff.post(`/api/studio-tools/backend/projects/${projectId}/integrations`, { key: 'stripe', reason: 'x' })).status).toBe(403);
    ok(await manager.post(`/api/studio-tools/backend/projects/${projectId}/integrations`, { key: 'stripe', reason: 'Client also sells subscriptions' }));
    b = ok(await manager.get(`/api/studio-tools/backend/projects/${projectId}`));
    const store = b.integrations.groups[0].items.find((x: any) => x.key === 'shopify_store');
    expect(store.progress).toEqual({ done: 1, total: 6, percent: 17 });
    expect(store.ownerBlockers).toEqual(['account access', 'spend approval']);
    expect(b.integrations.groups[0].items.find((x: any) => x.key === 'stripe').addedReason).toBe('Client also sells subscriptions');
    expect(b.testing.summary).toMatchObject({ good: 1, failed: 0 });
    expect(b.infrastructure.summary.failed).toBe(1);
    expect((await other.get(`/api/studio-tools/backend/projects/${projectId}`)).status).toBe(404);
    expect((await audits('backend.integration.step', 'denied')).length).toBe(1);
  });

  it('backend costs are owner only and show only recorded costs', async () => {
    expect((await manager.get(`/api/studio-tools/backend/projects/${projectId}/costs`)).status).toBe(403);
    let c = ok(await owner.get(`/api/studio-tools/backend/projects/${projectId}/costs`));
    expect(c).toMatchObject({ expensesRecorded: false, agentRuns: null });
    await h.db.query(`insert into ops.expenses (organization_id, category, description, vendor, amount_minor, incurred_on, allocation, client_id, created_by) values ($1,'infrastructure','Hosting December','Host Co',2500,'2026-12-01','client',$2,$3)`, [h.orgId, clientId, owner.membershipId]);
    c = ok(await owner.get(`/api/studio-tools/backend/projects/${projectId}/costs`));
    expect(c.byCategory).toEqual([{ category: 'infrastructure', totalMinor: 2500 }]);
    expect(c.automationTests.totalMinor).toBe(0);
  });

  it('backend dashboard: health, test progress and attention from records, scoped by client access', async () => {
    const d = ok(await manager.get('/api/studio-tools/backend/dashboard'));
    expect(d.systemHealth.counts).toMatchObject({ fixtureOnly: 1, liveOk: 0, notChecked: 0 });
    expect(d.testProgress[0]).toMatchObject({ clientName: 'Harbor Shop', passed: 1, applicable: 11 });
    expect(d.attention.map((a: any) => a.kind)).toContain('check');
    const o = ok(await other.get('/api/studio-tools/backend/dashboard'));
    expect(o.systemHealth.environments).toEqual([]);
    expect(ok(await other.get('/api/studio-tools/automation/dashboard')).counts.total).toBe(0);
    // A client-portal login never reaches these routes.
    const client = await h.user('client@wse.test', 'client', { clientId });
    expect([401, 403]).toContain((await client.get('/api/studio-tools/backend/dashboard')).status);
  });
});
