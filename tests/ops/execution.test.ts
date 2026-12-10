import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';
import { authorizeExecution, periodStart, recordExecutionUsage } from '../../server/ops/execution';
import { passPractical } from './practical-fixture';

// Execution authorization (the autonomy foundation): owner manual, human
// delegate and certified AI agent within an owner-approved grant. SYNTHETIC
// fixtures only; nothing executes. Every decision must be audited.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

describeDb('execution authorization', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let clientUser: Session;
  let agentId: string;
  let capId: string;
  const st: Record<string, any> = {};
  const DAY = 86_400_000;

  const approveKind = async (kind: string, subjectId: string, yes = true) => {
    const list = ok(await owner.get('/api/approvals')) as Array<{ id: string; kind: string; subject_id: string; subject_hash: string }>;
    const a = list.find((x) => x.kind === kind && x.subject_id === subjectId)!;
    return ok(await owner.post(`/api/approvals/${a.id}/decide`, { approve: yes, subjectHash: a.subject_hash }), 'decide');
  };
  const agentReq = (actionClass: string, estimatedCostMinor = 0, code = 'SYNTH-EX-01') => ({ subject: { kind: 'agent', agentId }, itemOrModuleCode: code, actionClass, estimatedCostMinor });
  let calls = 0;
  const check = async (body: unknown) => { calls++; return ok(await manager.post('/api/execution/authorize', body), 'authorize'); };
  const grant = (over: Record<string, unknown> = {}) => ({
    subject: { kind: 'agent', agentId }, scopeKind: 'catalog_item', scopeCodes: ['SYNTH-EX-01'], actionClasses: ['read', 'draft', 'write_internal', 'external_send'],
    budgetCapMinor: 1000, budgetPeriod: 'month', approvalPolicy: 'every_action', requiredCapabilityId: capId,
    expiresAt: new Date(Date.now() + 30 * DAY).toISOString(), reason: 'Synthetic test grant', ...over,
  });

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@example.test', 'owner');
    manager = await h.user('manager@example.test', 'manager');
    staff = await h.user('staff@example.test', 'staff');
    const clientId = (await h.db.query(`insert into ops.clients (organization_id, name, normalized_name) values ($1,'Synthetic Client','synthetic client') returning id`, [h.orgId])).rows[0].id;
    clientUser = await h.user('client@synthetic.example', 'client', { clientId });
    await owner.stepUp();
    await staff.stepUp();
    // Synthetic catalog: one item open to AI agents, one human-only, one owner-only.
    ok(await manager.post('/api/catalog/families', { key: 'synthetic_family', title: 'Synthetic family' }));
    for (const [code, modes] of [['SYNTH-EX-01', ['owner_manual', 'human_delegate', 'ai_agent']], ['SYNTH-EX-02', ['owner_manual', 'human_delegate']], ['SYNTH-EX-03', ['owner_manual']]] as const) {
      const it = ok(await manager.post('/api/catalog/items', { code, name: `Synthetic ${code}`, familyKey: 'synthetic_family', content: { executionModes: modes } }), code);
      ok(await manager.post(`/api/catalog/versions/${it.versionId}/submit`, {}));
      await approveKind('catalog_version', it.versionId);
    }
    // A certified agent, through the existing Academy path.
    const sopId = (await h.db.query(`select v.id from ops.sop_versions v join ops.role_folders f on f.id=v.role_folder_id where f.role_key='orchestrator' and v.organization_id=$1`, [h.orgId])).rows[0].id;
    agentId = ok(await owner.post('/api/agents', { roleKey: 'orchestrator', name: 'Synthetic agent', budgetMinor: 0 })).id;
    ok(await owner.post(`/api/academy/sops/${sopId}/approve`, {}));
    const ev = ok(await manager.post(`/api/academy/sops/${sopId}/evaluate`, { agentId }));
    ok(await manager.post(`/api/academy/evaluations/${ev.id}/review`, { decision: 'accepted' }));
    await passPractical(h, owner, manager, agentId); // demonstrated execution, human-verified
    const cap = ok(await manager.post(`/api/agents/${agentId}/capabilities`, { capability: 'draft_task_output', sopVersionId: sopId, evaluationId: ev.id }));
    capId = cap.capabilityId;
    await approveKind('capability', capId);
  });
  afterAll(async () => { await h?.close(); });

  it('denies an agent with no grant, and anything unknown (fail-closed)', async () => {
    const d = await check(agentReq('draft'));
    expect(d.decision).toBe('denied');
    expect(d.reasons.join(' ')).toMatch(/No execution grant/);
    expect((await check(agentReq('launch_rockets'))).reasons.join(' ')).toMatch(/Unknown action class/);
    expect((await check(agentReq('draft', 0, 'NOPE-99'))).reasons.join(' ')).toMatch(/Unknown catalog item/);
    expect((await check({ subject: { kind: 'agent', agentId: '00000000-0000-4000-8000-000000000000' }, itemOrModuleCode: 'SYNTH-EX-01', actionClass: 'draft', estimatedCostMinor: 0 })).reasons).toEqual(['Unknown agent.']);
    // An item not set up for agents is refused even before grants.
    expect((await check(agentReq('draft', 0, 'SYNTH-EX-02'))).reasons.join(' ')).toMatch(/not set up to be performed by an AI agent/);
  });

  it('owner and human delegates need no grant beyond RBAC; clients are refused', async () => {
    const ownerD = await check({ subject: { kind: 'membership', membershipId: owner.membershipId }, itemOrModuleCode: 'SYNTH-EX-03', actionClass: 'external_send', estimatedCostMinor: 0 });
    expect(ownerD).toMatchObject({ decision: 'allowed', mode: 'owner_manual' });
    const staffD = await check({ subject: { kind: 'membership', membershipId: staff.membershipId }, itemOrModuleCode: 'SYNTH-EX-02', actionClass: 'write_internal', estimatedCostMinor: 0 });
    expect(staffD).toMatchObject({ decision: 'allowed', mode: 'human_delegate' });
    expect((await check({ subject: { kind: 'membership', membershipId: staff.membershipId }, itemOrModuleCode: 'SYNTH-EX-03', actionClass: 'read', estimatedCostMinor: 0 })).decision).toBe('denied');
    expect((await check({ subject: { kind: 'membership', membershipId: clientUser.membershipId }, itemOrModuleCode: 'SYNTH-EX-02', actionClass: 'read', estimatedCostMinor: 0 })).reasons).toEqual(['Clients cannot perform catalog work.']);
    // The client role cannot reach the gate or the grants at all.
    expect((await clientUser.post('/api/execution/authorize', agentReq('read'))).status).toBe(403);
    expect((await clientUser.get('/api/execution/grants')).status).toBe(403);
    expect((await staff.get('/api/execution/grants')).status).toBe(403);
    expect((await staff.post('/api/execution/authorize', agentReq('read'))).status).toBe(403);
  });

  it('grants are requested by owner/manager and take effect only on owner approval', async () => {
    expect((await staff.post('/api/execution/grants', grant())).status).toBe(403);
    expect((await manager.post('/api/execution/grants', grant({ requiredCapabilityId: null }))).status).toBe(400);
    expect((await manager.post('/api/execution/grants', grant({ expiresAt: new Date(Date.now() - DAY).toISOString() }))).status).toBe(400);
    expect((await manager.post('/api/execution/grants', grant({ scopeCodes: ['NOPE-99'] }))).status).toBe(400);
    expect((await manager.post('/api/execution/grants', grant({ actionClasses: ['launch'] }))).status).toBe(400);
    expect((await manager.post('/api/execution/grants', grant({ approvalPolicy: 'above_threshold' }))).status).toBe(400);
    expect((await manager.post('/api/execution/grants', grant({ subject: { kind: 'membership', membershipId: clientUser.membershipId }, requiredCapabilityId: null }))).status).toBe(400);
    const g = ok(await manager.post('/api/execution/grants', grant()), 'grant');
    expect(g.status).toBe('requested');
    st.g1 = g.id;
    expect((await check(agentReq('draft'))).reasons.join(' ')).toMatch(/waiting for owner approval/);
    // Staff cannot approve; a stale hash is refused.
    expect((await staff.post(`/api/approvals/${g.approvalId}/decide`, { approve: true, subjectHash: g.contentHash })).status).toBe(403);
    expect((await owner.post(`/api/approvals/${g.approvalId}/decide`, { approve: true, subjectHash: '0'.repeat(64) })).body.code).toBe('changed');
    await approveKind('execution_grant', g.id);
    const row = (await h.db.query(`select status, granted_by from ops.execution_grants where id=$1`, [g.id])).rows[0];
    expect(row).toEqual({ status: 'active', granted_by: owner.membershipId });
  });

  it('every_action needs approval; out-of-scope classes are denied', async () => {
    const d = await check(agentReq('draft', 10));
    expect(d).toMatchObject({ decision: 'needs_approval', mode: 'ai_agent', grantId: st.g1 });
    expect((await check(agentReq('deploy'))).reasons.join(' ')).toMatch(/outside the grant's scope/);
    expect((await check(agentReq('spend', 1))).decision).toBe('denied');
  });

  it('a revoked grant is denied; only the owner revokes', async () => {
    expect((await manager.post(`/api/execution/grants/${st.g1}/revoke`, { reason: 'x' })).status).toBe(403);
    ok(await owner.post(`/api/execution/grants/${st.g1}/revoke`, { reason: 'Synthetic revoke' }));
    expect((await check(agentReq('draft'))).reasons).toEqual(['The grant was revoked.']);
  });

  it('above_threshold: allowed within scope and budget, approval above the threshold', async () => {
    const g = ok(await manager.post('/api/execution/grants', grant({ approvalPolicy: 'above_threshold', approvalThresholdMinor: 50 })));
    await approveKind('execution_grant', g.id);
    st.g2 = g.id;
    const a = await check(agentReq('write_internal', 10));
    expect(a).toMatchObject({ decision: 'allowed', grantId: g.id, budget: { capMinor: 1000, usedMinor: 0, remainingMinor: 1000, period: 'month' } });
    expect((await check(agentReq('external_send', 60))).decision).toBe('needs_approval');
  });

  it('budget: over the period cap is denied (usage ledger)', async () => {
    const now = new Date();
    expect((await recordExecutionUsage(h.db, h.orgId, { grantId: st.g2, code: 'SYNTH-EX-01', actionClass: 'write_internal', amountMinor: 990, idempotencyKey: 'synthetic-usage-1' })).recorded).toBe(true);
    expect((await recordExecutionUsage(h.db, h.orgId, { grantId: st.g2, code: 'SYNTH-EX-01', actionClass: 'write_internal', amountMinor: 990, idempotencyKey: 'synthetic-usage-1' })).recorded).toBe(false);
    // Usage before this period does not count.
    await recordExecutionUsage(h.db, h.orgId, { grantId: st.g2, code: 'SYNTH-EX-01', actionClass: 'draft', amountMinor: 5000, idempotencyKey: 'synthetic-usage-old', occurredAt: new Date(periodStart(now, 'month')!.getTime() - DAY) });
    const over = await check(agentReq('write_internal', 20));
    expect(over.decision).toBe('denied');
    expect(over.reasons.join(' ')).toMatch(/Over budget/);
    expect(await check(agentReq('write_internal', 10))).toMatchObject({ decision: 'allowed', budget: { usedMinor: 990, remainingMinor: 10 } });
  });

  it('external actions are denied while OPS_FLAG_AGENT_ACTIONS is off', async () => {
    h.cfg.flags.agentActions = false;
    try {
      const d = await check(agentReq('external_send', 1));
      expect(d.decision).toBe('denied');
      expect(d.reasons.join(' ')).toMatch(/OPS_FLAG_AGENT_ACTIONS/);
      expect((await check(agentReq('write_internal', 1))).decision).toBe('allowed');
    } finally {
      h.cfg.flags.agentActions = true;
    }
  });

  it('an uncertified agent is denied (suspended capability or a paused agent)', async () => {
    await h.db.query(`update ops.agent_capabilities set status='suspended' where id=$1`, [capId]);
    const d = await check(agentReq('draft', 1));
    expect(d.decision).toBe('denied');
    expect(d.reasons.join(' ')).toMatch(/Certification is not current/);
    await h.db.query(`update ops.agent_capabilities set status='active' where id=$1`, [capId]);
    ok(await owner.post(`/api/agents/${agentId}/status`, { status: 'paused' }));
    expect((await check(agentReq('draft', 1))).reasons).toEqual(['The agent is paused.']);
    ok(await owner.post(`/api/agents/${agentId}/status`, { status: 'active' }));
    expect((await check(agentReq('draft', 1))).decision).toBe('allowed');
  });

  it('a grant tampered with after approval is denied', async () => {
    await h.db.query(`update ops.execution_grants set budget_cap_minor=999999 where id=$1`, [st.g2]);
    expect((await check(agentReq('draft', 1))).reasons).toContain('The grant changed after the owner approved it.');
    await h.db.query(`update ops.execution_grants set budget_cap_minor=1000 where id=$1`, [st.g2]);
  });

  it('post_review and owner limits on a human delegate', async () => {
    const g = ok(await manager.post('/api/execution/grants', grant({ subject: { kind: 'membership', membershipId: staff.membershipId }, requiredCapabilityId: null, scopeCodes: ['SYNTH-EX-02'], actionClasses: ['read'], approvalPolicy: 'post_review' })));
    await approveKind('execution_grant', g.id);
    const s = (actionClass: string) => check({ subject: { kind: 'membership', membershipId: staff.membershipId }, itemOrModuleCode: 'SYNTH-EX-02', actionClass, estimatedCostMinor: 0 });
    expect(await s('read')).toMatchObject({ decision: 'allowed', postReview: true, mode: 'human_delegate' });
    expect((await s('write_internal')).reasons.join(' ')).toMatch(/outside the owner's limits/);
  });

  it('an expired grant is denied', async () => {
    h.clock.advance(31 * DAY);
    const d = await authorizeExecution({ db: h.db, cfg: h.cfg, now: () => h.clock.now, principal: { kind: 'system', organizationId: h.orgId, reason: 'test' }, correlationId: 'synthetic-test' }, h.orgId, agentReq('draft', 1) as never);
    calls++;
    expect(d.decision).toBe('denied');
    expect(d.reasons).toContain('The grant expired.');
  });

  it('writes an audit row for every decision', async () => {
    const rows = (await h.db.query(`select outcome, metadata from ops.audit_events where action='execution.authorize' order by occurred_at`)).rows;
    expect(rows.length).toBe(calls);
    const decisions = new Set(rows.map((r) => r.metadata.decision));
    expect([...decisions].sort()).toEqual(['allowed', 'denied', 'needs_approval']);
    for (const r of rows) expect(r.outcome).toBe(r.metadata.decision === 'allowed' ? 'allowed' : 'denied');
    expect(rows.every((r) => typeof r.metadata.action_class === 'string' && typeof r.metadata.subject_kind === 'string')).toBe(true);
    for (const a of ['execution.grant_request', 'execution.grant_approve', 'execution.grant_revoke']) {
      expect((await h.db.query(`select count(*)::int n from ops.audit_events where action=$1`, [a])).rows[0].n, a).toBeGreaterThan(0);
    }
  });
});
