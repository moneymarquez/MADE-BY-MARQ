import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, key, type Harness, type Session } from './harness';
import { migrate, rollbackTo } from '../../server/ops/db';
import { passPractical } from './practical-fixture';
import { fieldGuideRows } from '../../server/ops/taskdesk';

// Task Desk: the owner's Automation Field Guide (137 workflows) imported
// into the Service Catalog as DRAFTS, and workflow runs in the three
// execution modes, each of which creates or links exactly one project task.
// SYNTHETIC companies, projects and agents only; no provider is called.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

describeDb('task desk', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session; // no access to the fixture company
  let doer: Session; // staff who is delegated work
  let clientUser: Session;
  let agentId: string;
  let capId: string;
  const st: Record<string, any> = {};
  const DAY = 86_400_000;

  const approveKind = async (kind: string, subjectId: string, yes = true) => {
    const list = ok(await owner.get('/api/approvals')) as Array<{ id: string; kind: string; subject_id: string; subject_hash: string }>;
    const a = list.find((x) => x.kind === kind && x.subject_id === subjectId);
    if (!a) throw new Error(`no pending ${kind} approval for ${subjectId}`);
    return ok(await owner.post(`/api/approvals/${a.id}/decide`, { approve: yes, subjectHash: a.subject_hash }), 'decide');
  };
  const approveWorkflow = async (code: string) => {
    const d = ok(await manager.get(`/api/task-desk/${code}`));
    ok(await manager.post(`/api/catalog/versions/${d.draft_version.id}/submit`, {}), 'submit');
    await approveKind('catalog_version', d.draft_version.id);
    return d.draft_version.id as string;
  };
  const project = async (name: string) => {
    const clientId = (await h.db.query(`insert into ops.clients (organization_id, name, normalized_name) values ($1,$2,lower($2)) returning id`, [h.orgId, name])).rows[0].id;
    const eng = (await h.db.query(`insert into ops.engagements (organization_id, client_id, sequence, title) values ($1,$2,1,$3) returning id`, [h.orgId, clientId, `${name} engagement`])).rows[0].id;
    const projectId = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,$4,$5) returning id`, [h.orgId, clientId, eng, `${name} project`, owner.membershipId])).rows[0].id;
    return { clientId, projectId };
  };
  const count = async (sql: string, params: unknown[] = []) => (await h.db.query(sql, params)).rows[0].n as number;
  const run = (s: Session, code: string, body: Record<string, unknown>) => s.post(`/api/task-desk/${code}/runs`, { idempotencyKey: key(), ...body });

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@example.test', 'owner');
    manager = await h.user('manager@example.test', 'manager');
    staff = await h.user('staff@example.test', 'staff');
    doer = await h.user('doer@example.test', 'staff');
    await owner.stepUp();
    st.fx = await project('Synthetic Fixture Co');
    st.other = await project('Synthetic Other Co');
    st.internal = await project('Made by Marq internal (synthetic)');
    clientUser = await h.user('client@synthetic.example', 'client', { clientId: st.fx.clientId });
    // A certified agent, through the existing Academy path.
    const sopId = (await h.db.query(`select v.id from ops.sop_versions v join ops.role_folders f on f.id=v.role_folder_id where f.role_key='orchestrator' and v.organization_id=$1`, [h.orgId])).rows[0].id;
    agentId = ok(await owner.post('/api/agents', { roleKey: 'orchestrator', name: 'Synthetic agent', budgetMinor: 0 })).id;
    ok(await owner.post(`/api/academy/sops/${sopId}/approve`, {}));
    const ev = ok(await manager.post(`/api/academy/sops/${sopId}/evaluate`, { agentId }));
    ok(await manager.post(`/api/academy/evaluations/${ev.id}/review`, { decision: 'accepted' }));
    await passPractical(h, owner, manager, agentId); // demonstrated execution, human-verified (0019)
    capId = ok(await manager.post(`/api/agents/${agentId}/capabilities`, { capability: 'draft_task_output', sopVersionId: sopId, evaluationId: ev.id })).capabilityId;
    await approveKind('capability', capId);
    ok(await owner.post(`/api/agents/${agentId}/projects`, { projectId: st.fx.projectId, assign: true }));
  }, 60_000);
  afterAll(async () => { await h?.close(); });

  it('the committed file has 137 rows with no prices, costs or hours', async () => {
    const rows = (await fieldGuideRows()) as Array<{ code: string; sourceId: string; content: Record<string, unknown> }>;
    expect(rows).toHaveLength(137);
    expect(rows.map((r) => r.sourceId).sort()).toEqual(Array.from({ length: 137 }, (_, i) => `FG-${String(i + 1).padStart(3, '0')}`));
    for (const r of rows) {
      for (const k of ['priceMinMinor', 'priceMaxMinor', 'costEstimateMinor', 'timeEstimateMinMinutes', 'timeEstimateMaxMinutes']) expect(r.content[k], `${r.code} ${k}`).toBeUndefined();
      expect((r.content.executionModes as string[])[0]).toBe('owner_manual');
      for (const p of r.content.providers as Array<{ verified: boolean }>) expect(p.verified).toBe(false);
    }
  });

  it('dry run of all 137 writes nothing to the catalog; only the owner imports', async () => {
    expect((await manager.post('/api/task-desk/import-field-guide', { mode: 'dry_run' })).status).toBe(403);
    expect((await clientUser.post('/api/task-desk/import-field-guide', { mode: 'dry_run' })).status).toBe(403);
    const dry = ok(await owner.post('/api/task-desk/import-field-guide', { mode: 'dry_run' }), 'dry run');
    expect(dry.manifest).toMatchObject({ total: 137, accepted: 137, creates: 137, new_versions: 0, rejected: [] });
    expect(dry.manifest.families_to_create).toHaveLength(9);
    expect(await count(`select count(*)::int n from ops.catalog_items`)).toBe(0);
    expect(await count(`select count(*)::int n from ops.catalog_item_versions`)).toBe(0);
    expect(await count(`select count(*)::int n from ops.service_families`)).toBe(0);
    st.batch = dry.batchId;
  });

  it('apply creates 137 draft items, FG-001…FG-137 exactly once, prices null; re-import is idempotent', async () => {
    const applied = ok(await owner.post('/api/task-desk/import-field-guide', { mode: 'apply', batchId: st.batch }), 'apply');
    expect(applied).toMatchObject({ created: 137, versions: 137, skipped: [], replayed: false });
    const ids = (await h.db.query(`select source_id, code from ops.catalog_items order by source_id`)).rows;
    expect(ids.map((r) => r.source_id)).toEqual(Array.from({ length: 137 }, (_, i) => `FG-${String(i + 1).padStart(3, '0')}`));
    expect(ids.every((r) => r.code === r.source_id)).toBe(true);
    const v = (await h.db.query(`select count(*)::int n, count(*) filter (where status='draft' and source='owner_catalog')::int drafts,
        count(*) filter (where price_min_minor is null and price_max_minor is null and cost_estimate_minor is null and time_estimate_min_minutes is null and time_estimate_max_minutes is null)::int no_price,
        count(*) filter (where source_ref = 'field-guide v1 ' || (select source_id from ops.catalog_items i where i.id=item_id))::int traced
      from ops.catalog_item_versions`)).rows[0];
    expect(v).toEqual({ n: 137, drafts: 137, no_price: 137, traced: 137 });
    expect(await count(`select count(*)::int n from ops.approvals where kind='catalog_version'`)).toBe(0); // nothing approved automatically
    const aud = (await h.db.query(`select audience, count(*)::int n from ops.catalog_items group by audience order by audience`)).rows;
    expect(aud).toEqual([{ audience: 'client_service', n: 88 }, { audience: 'internal_build', n: 49 }]);
    const fg56 = (await h.db.query(`select i.department, i.group_name, f.key, v.implementation_status, v.ai_instructions, v.manual_instructions, v.providers
        from ops.catalog_items i join ops.service_families f on f.id=i.family_id join ops.catalog_item_versions v on v.item_id=i.id where i.code='FG-056'`)).rows[0];
    expect(fg56).toMatchObject({ department: 'Design studio', key: 'design_studio', implementation_status: 'description_only' });
    expect(fg56.manual_instructions).toHaveLength(4);
    expect(fg56.providers[0]).toMatchObject({ verified: false });
    // Replays: the same batch, and a fresh dry run of the same file.
    expect(ok(await owner.post('/api/task-desk/import-field-guide', { mode: 'apply', batchId: st.batch })).replayed).toBe(true);
    const again = ok(await owner.post('/api/task-desk/import-field-guide', { mode: 'dry_run' }));
    expect(again.manifest).toMatchObject({ accepted: 0, creates: 0, new_versions: 0 });
    expect(again.manifest.unchanged).toHaveLength(137);
    expect(await count(`select count(*)::int n from ops.catalog_item_versions`)).toBe(137);
  });

  it('a changed source makes a new draft version of that workflow only', async () => {
    const rows = (await fieldGuideRows()) as Array<{ code: string; content: Record<string, unknown> }>;
    const changed = rows.map((r) => (r.code === 'FG-010' ? { ...r, content: { ...r.content, aiInstructions: ['Synthetic changed bot workflow (test only).'] } } : r));
    const dry = ok(await owner.post('/api/catalog/import/dry-run', { format: 'json', source: 'owner_catalog', rows: changed }));
    expect(dry.manifest).toMatchObject({ accepted: 1, creates: 0, new_versions: 1 });
    expect(dry.manifest.unchanged).toHaveLength(136);
    ok(await owner.post(`/api/catalog/import/${dry.batchId}/apply`, {}));
    const vs = (await h.db.query(`select v.version, v.status, v.ai_instructions from ops.catalog_item_versions v join ops.catalog_items i on i.id=v.item_id where i.code='FG-010' order by v.version`)).rows;
    expect(vs.map((x) => [x.version, x.status])).toEqual([[1, 'retired'], [2, 'draft']]);
    expect(vs[1].ai_instructions).toEqual(['Synthetic changed bot workflow (test only).']);
    expect(await count(`select count(*)::int n from ops.catalog_items`)).toBe(137);
  });

  it('the desk lists departments → groups → workflows with search, filters and counts', async () => {
    const all = ok(await staff.get('/api/task-desk'));
    expect(all.counts).toMatchObject({ total: 137, shown: 137, audience: { client_service: 88, internal_build: 49 }, state: { draft: 137 } });
    expect(all.departments).toHaveLength(9);
    expect(all.departments[0].name).toBe('Strategy & research');
    expect(all.canImport).toBe(false);
    const internal = ok(await staff.get('/api/task-desk?audience=internal_build'));
    expect(internal.counts.shown).toBe(49);
    const found = ok(await staff.get('/api/task-desk?q=keyword'));
    expect(found.departments.flatMap((d: any) => d.groups.flatMap((g: any) => g.workflows.map((w: any) => w.code)))).toContain('FG-028');
    expect(ok(await staff.get('/api/task-desk?mode=ai_agent')).counts.shown).toBe(123);
    expect((await staff.get('/api/task-desk?audience=nope')).status).toBe(400);
    expect((await clientUser.get('/api/task-desk')).status).toBe(403);
    const d = ok(await staff.get('/api/task-desk/FG-028'));
    expect(d.state).toBe('draft');
    expect(d.guide).toMatchObject({ status: 'draft', badge: 'Draft, not reviewed' });
    expect(d.guide.answers.map((a: any) => a.question)).toContain('How to do it by hand');
    expect(d.version.content.providers.length).toBeGreaterThan(0);
    expect(d.version.price_status).toBe('unapproved');
    expect(d.modes.owner_manual).toMatchObject({ available: false });
    expect((await clientUser.get('/api/task-desk/FG-028')).status).toBe(403);
    expect((await staff.get('/api/task-desk/NOPE-1')).status).toBe(404);
  });

  it('internal builds are never usable in a proposal, even when approved', async () => {
    st.v002 = await approveWorkflow('FG-002'); // internal_build
    const u = ok(await manager.get(`/api/catalog/versions/${st.v002}/usable`));
    expect(u).toEqual({ usable: false, reason: 'this is a Made by Marq internal build, not a client service' });
    st.v004 = await approveWorkflow('FG-004'); // client_service
    expect(ok(await manager.get(`/api/catalog/versions/${st.v004}/usable`)).usable).toBe(true);
    expect(ok(await manager.get('/api/task-desk/FG-004')).guide).toMatchObject({ status: 'approved', badge: null });
    expect(ok(await manager.get('/api/task-desk/FG-002')).usable_in_proposal).toBe(false);
  });

  it('owner_manual works on a draft and creates exactly one task; only the owner may', async () => {
    expect((await run(manager, 'FG-003', { mode: 'owner_manual', clientId: st.fx.clientId, projectId: st.fx.projectId })).status).toBe(403);
    expect((await run(owner, 'FG-003', { mode: 'owner_manual', projectId: st.fx.projectId })).status).toBe(400); // client service needs a company
    expect((await run(owner, 'FG-003', { mode: 'owner_manual', clientId: st.fx.clientId, projectId: st.other.projectId })).status).toBe(400);
    const k = key();
    const r = ok(await owner.post('/api/task-desk/FG-003/runs', { mode: 'owner_manual', clientId: st.fx.clientId, projectId: st.fx.projectId, idempotencyKey: k }), 'owner run');
    expect(r.replayed).toBe(false);
    expect(r.run).toMatchObject({ code: 'FG-003', mode: 'owner_manual', status: 'in_progress', client_id: st.fx.clientId, assignee_id: owner.membershipId, catalog_version_status: 'draft', task_status: 'in_progress' });
    const tasks = (await h.db.query(`select * from ops.tasks where origin='workflow' and origin_ref=$1`, [r.run.id])).rows;
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ id: r.run.task_id, project_id: st.fx.projectId, client_id: st.fx.clientId, assignee_kind: 'membership', assignee_id: owner.membershipId, evidence_required: true });
    expect(tasks[0].title).toBe('FG-003 Products and customer segments');
    // Idempotent replay: same run, no second task.
    const again = ok(await owner.post('/api/task-desk/FG-003/runs', { mode: 'owner_manual', clientId: st.fx.clientId, projectId: st.fx.projectId, idempotencyKey: k }));
    expect(again).toMatchObject({ replayed: true, run: { id: r.run.id, task_id: r.run.task_id } });
    expect(await count(`select count(*)::int n from ops.tasks where origin='workflow'`)).toBe(1);
    st.ownerRun = r.run;
  });

  it('completion requires evidence and moves the task to done through the task path', async () => {
    const id = st.ownerRun.id;
    const no = await owner.post(`/api/workflow-runs/${id}/complete`, {});
    expect(no.status).toBe(409);
    expect(no.body.code).toBe('evidence_required');
    expect((await owner.post(`/api/workflow-runs/${id}/evidence`, {})).status).toBe(400);
    ok(await owner.post(`/api/workflow-runs/${id}/evidence`, { note: 'Offer-to-buyer map reviewed with the synthetic owner.', label: 'Offer-to-buyer map' }), 'evidence');
    const done = ok(await owner.post(`/api/workflow-runs/${id}/complete`, {}), 'complete');
    expect(done.run).toMatchObject({ status: 'done', task_status: 'done' });
    expect(done.run.completed_at).toBeTruthy();
    const t = (await h.db.query(`select status, evidence from ops.tasks where id=$1`, [st.ownerRun.task_id])).rows[0];
    expect(t.status).toBe('done');
    expect(t.evidence).toEqual([{ label: 'Offer-to-buyer map', ref: 'Offer-to-buyer map reviewed with the synthetic owner.' }]);
    expect((await owner.post(`/api/workflow-runs/${id}/complete`, {})).status).toBe(409);
  });

  it('human_delegate needs an approved version; the delegate finishes into review, a manager completes', async () => {
    const draft = await run(manager, 'FG-005', { mode: 'human_delegate', clientId: st.fx.clientId, projectId: st.fx.projectId, assignee: { kind: 'membership', id: doer.membershipId } });
    expect(draft.status).toBe(409);
    expect(draft.body.code).toBe('not_approved');
    expect((await run(staff, 'FG-004', { mode: 'human_delegate', clientId: st.fx.clientId, projectId: st.fx.projectId, assignee: { kind: 'membership', id: doer.membershipId } })).status).toBe(403);
    expect((await run(manager, 'FG-004', { mode: 'human_delegate', clientId: st.fx.clientId, projectId: st.fx.projectId })).status).toBe(400);
    const r = ok(await run(manager, 'FG-004', { mode: 'human_delegate', clientId: st.fx.clientId, projectId: st.fx.projectId, assignee: { kind: 'membership', id: doer.membershipId } }), 'delegate');
    expect(r.run).toMatchObject({ mode: 'human_delegate', status: 'in_progress', assignee_id: doer.membershipId, catalog_version_status: 'approved' });
    expect(r.run.authorization).toMatchObject({ decision: 'allowed', mode: 'human_delegate' });
    expect(await count(`select count(*)::int n from ops.tasks where origin_ref=$1`, [r.run.id])).toBe(1);
    // The delegate now sees the company (through the assigned task) and does the work.
    ok(await doer.get(`/api/workflow-runs/${r.run.id}`));
    const done = ok(await doer.post(`/api/workflow-runs/${r.run.id}/complete`, { fileRef: 'synthetic://demand-model-v1.xlsx' }), 'delegate complete');
    expect(done.run).toMatchObject({ status: 'needs_review', task_status: 'in_review' });
    const fin = ok(await manager.post(`/api/workflow-runs/${r.run.id}/complete`, {}));
    expect(fin.run).toMatchObject({ status: 'done', task_status: 'done' });
  });

  it('internal builds run without a company, on an internal project, and never for a client', async () => {
    expect((await run(owner, 'FG-002', { mode: 'owner_manual', clientId: st.fx.clientId, projectId: st.fx.projectId })).status).toBe(400);
    const r = ok(await run(owner, 'FG-002', { mode: 'owner_manual', projectId: st.internal.projectId }), 'internal run');
    expect(r.run).toMatchObject({ audience: 'internal_build', client_id: null, project_id: st.internal.projectId });
    expect(await count(`select count(*)::int n from ops.tasks where origin_ref=$1`, [r.run.id])).toBe(1);
    st.internalRun = r.run;
  });

  it('ai_agent: denied with no grant (nothing created)', async () => {
    await approveWorkflow('FG-001');
    const before = await count(`select count(*)::int n from ops.tasks`);
    const d = await run(manager, 'FG-001', { mode: 'ai_agent', clientId: st.fx.clientId, projectId: st.fx.projectId, assignee: { kind: 'agent', id: agentId } });
    expect(d.status).toBe(409);
    expect(d.body.code).toBe('execution_denied');
    expect(d.body.details.reasons.join(' ')).toMatch(/No execution grant/);
    expect(await count(`select count(*)::int n from ops.tasks`)).toBe(before);
    expect(await count(`select count(*)::int n from ops.workflow_runs where mode='ai_agent'`)).toBe(0);
    // A draft workflow cannot go to an agent at all; nor an agent not on the project.
    expect((await run(manager, 'FG-006', { mode: 'ai_agent', clientId: st.fx.clientId, projectId: st.fx.projectId, assignee: { kind: 'agent', id: agentId } })).body.code).toBe('not_approved');
    expect((await run(manager, 'FG-001', { mode: 'ai_agent', clientId: st.other.clientId, projectId: st.other.projectId, assignee: { kind: 'agent', id: agentId } })).status).toBe(400);
  });

  it('ai_agent with an every_action grant waits for the owner; approve → in progress, a stale hash is refused, reject → cancelled', async () => {
    const g = ok(await manager.post('/api/execution/grants', {
      subject: { kind: 'agent', agentId }, scopeKind: 'catalog_item', scopeCodes: ['FG-001'], actionClasses: ['draft'], budgetCapMinor: 1000, budgetPeriod: 'month',
      approvalPolicy: 'every_action', requiredCapabilityId: capId, expiresAt: new Date(Date.now() + 30 * DAY).toISOString(), reason: 'Synthetic test grant',
    }));
    await approveKind('execution_grant', g.id);
    st.grant1 = g.id;
    const r = ok(await run(manager, 'FG-001', { mode: 'ai_agent', clientId: st.fx.clientId, projectId: st.fx.projectId, assignee: { kind: 'agent', id: agentId } }), 'agent run');
    expect(r.run).toMatchObject({ status: 'awaiting_approval', assignee_kind: 'agent', assignee_id: agentId, task_status: 'todo' });
    expect(r.run.authorization).toMatchObject({ decision: 'needs_approval', grantId: g.id, actionClass: 'draft' });
    const list = ok(await owner.get('/api/approvals')) as any[];
    const a = list.find((x) => x.kind === 'workflow_run' && x.subject_id === r.run.id);
    expect(a).toBeTruthy();
    expect(r.run.approval_id).toBe(a.id);
    expect((await manager.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash })).status).toBe(403);
    const stale = await owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: '0'.repeat(64) });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('changed');
    expect(ok(await owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash })).status).toBe('approved');
    const after = ok(await manager.get(`/api/workflow-runs/${r.run.id}`));
    expect(after).toMatchObject({ status: 'in_progress', task_status: 'in_progress' });
    // The agent's actual work goes through the existing supervised path only.
    expect((await h.db.query(`select assignee_kind, assignee_id from ops.tasks where id=$1`, [r.run.task_id])).rows[0]).toEqual({ assignee_kind: 'agent', assignee_id: agentId });
    // Reject: the run and its task are cancelled.
    const r2 = ok(await run(manager, 'FG-001', { mode: 'ai_agent', clientId: st.fx.clientId, projectId: st.fx.projectId, assignee: { kind: 'agent', id: agentId } }));
    await approveKind('workflow_run', r2.run.id, false);
    expect(ok(await manager.get(`/api/workflow-runs/${r2.run.id}`))).toMatchObject({ status: 'cancelled', task_status: 'cancelled' });
    // A revoked grant invalidates a pending approval at decision time.
    const r3 = ok(await run(manager, 'FG-001', { mode: 'ai_agent', clientId: st.fx.clientId, projectId: st.fx.projectId, assignee: { kind: 'agent', id: agentId } }));
    ok(await owner.post(`/api/execution/grants/${g.id}/revoke`, { reason: 'Synthetic revoke' }));
    const d3 = await approveKind('workflow_run', r3.run.id);
    expect(d3.status).toBe('invalidated');
    expect(ok(await manager.get(`/api/workflow-runs/${r3.run.id}`)).status).toBe('awaiting_approval');
    ok(await manager.post(`/api/workflow-runs/${r3.run.id}/cancel`, { reason: 'Grant revoked (synthetic)' }));
  });

  it('ai_agent within a post_review grant and budget is allowed at once; over budget is denied', async () => {
    const g = ok(await manager.post('/api/execution/grants', {
      subject: { kind: 'agent', agentId }, scopeKind: 'catalog_item', scopeCodes: ['FG-001'], actionClasses: ['draft'], budgetCapMinor: 100, budgetPeriod: 'month',
      approvalPolicy: 'post_review', requiredCapabilityId: capId, expiresAt: new Date(Date.now() + 30 * DAY).toISOString(), reason: 'Synthetic test grant 2',
    }));
    await approveKind('execution_grant', g.id);
    const r = ok(await run(manager, 'FG-001', { mode: 'ai_agent', clientId: st.fx.clientId, projectId: st.fx.projectId, assignee: { kind: 'agent', id: agentId }, estimatedCostMinor: 40 }), 'allowed');
    expect(r.run).toMatchObject({ status: 'in_progress', task_status: 'in_progress', approval_id: null });
    expect(r.run.authorization).toMatchObject({ decision: 'allowed', postReview: true, grantId: g.id });
    expect((await h.db.query(`select amount_minor::int a from ops.execution_usage where idempotency_key=$1`, [`workflow_run:${r.run.id}`])).rows[0]).toEqual({ a: 40 });
    const over = await run(manager, 'FG-001', { mode: 'ai_agent', clientId: st.fx.clientId, projectId: st.fx.projectId, assignee: { kind: 'agent', id: agentId }, estimatedCostMinor: 70 });
    expect(over.status).toBe(409);
    expect(over.body.details.reasons.join(' ')).toMatch(/Over budget/);
    // Agent runs and their tasks: one task each.
    const agentRuns = (await h.db.query(`select r.id, (select count(*)::int from ops.tasks t where t.origin_ref = r.id::text) n from ops.workflow_runs r where r.mode='ai_agent'`)).rows;
    expect(agentRuns.length).toBe(4);
    expect(agentRuns.every((x) => x.n === 1)).toBe(true);
    // Completion is by a person after review, with evidence.
    ok(await manager.post(`/api/workflow-runs/${r.run.id}/complete`, { note: 'Owner-confirmed profile (synthetic review).' }));
  });

  it('linking an existing task instead of creating one', async () => {
    const t = ok(await owner.post(`/api/projects/${st.fx.projectId}/tasks`, { title: 'Synthetic existing task' }));
    const r = ok(await run(owner, 'FG-007', { mode: 'owner_manual', clientId: st.fx.clientId, projectId: st.fx.projectId, taskId: t.id }));
    expect(r.run.task_id).toBe(t.id);
    expect(await count(`select count(*)::int n from ops.tasks where origin='workflow' and origin_ref=$1`, [r.run.id])).toBe(0);
    expect((await run(owner, 'FG-008', { mode: 'owner_manual', clientId: st.fx.clientId, projectId: st.fx.projectId, taskId: t.id })).body.code).toBe('task_busy');
  });

  it('staff out of scope get 404; clients are refused; the project lists its runs', async () => {
    const id = st.ownerRun.id;
    expect((await staff.get(`/api/workflow-runs/${id}`)).status).toBe(404);
    expect((await staff.post(`/api/workflow-runs/${id}/evidence`, { note: 'x' })).status).toBe(404);
    expect((await staff.post(`/api/workflow-runs/${id}/cancel`, { reason: 'x' })).status).toBe(404);
    expect((await staff.get(`/api/projects/${st.fx.projectId}/workflow-runs`)).status).toBe(404);
    expect((await staff.post('/api/task-desk/FG-003/runs', { mode: 'owner_manual', clientId: st.fx.clientId, projectId: st.fx.projectId, idempotencyKey: key() })).status).toBe(403);
    expect((await clientUser.get(`/api/workflow-runs/${id}`)).status).toBe(403);
    expect((await clientUser.post('/api/task-desk/FG-003/runs', { mode: 'owner_manual', clientId: st.fx.clientId, projectId: st.fx.projectId, idempotencyKey: key() })).status).toBe(403);
    const runs = ok(await manager.get(`/api/projects/${st.fx.projectId}/workflow-runs`));
    expect(runs.length).toBeGreaterThanOrEqual(6);
    expect(runs.every((x: any) => x.project_id === st.fx.projectId)).toBe(true);
    // Strict bodies.
    expect((await run(owner, 'FG-003', { mode: 'owner_manual', clientId: st.fx.clientId, projectId: st.fx.projectId, extra: 1 })).status).toBe(400);
    expect((await owner.post('/api/task-desk/FG-003/runs', { mode: 'owner_manual', clientId: st.fx.clientId, projectId: st.fx.projectId, idempotencyKey: 'short' })).status).toBe(400);
  });

  it('writes audit rows for every step', async () => {
    const rows = (await h.db.query(`select action, outcome, count(*)::int n from ops.audit_events where action like 'workflow_run.%' or (action='task.create' and metadata ? 'workflow_run_id') group by 1,2`)).rows;
    const n = (action: string, outcome = 'succeeded') => rows.find((r) => r.action === action && r.outcome === outcome)?.n ?? 0;
    expect(n('workflow_run.create')).toBeGreaterThanOrEqual(8);
    expect(n('workflow_run.create', 'denied')).toBeGreaterThanOrEqual(2);
    expect(n('workflow_run.evidence')).toBeGreaterThanOrEqual(3);
    expect(n('workflow_run.complete')).toBeGreaterThanOrEqual(3);
    expect(n('workflow_run.approve')).toBe(1);
    expect(n('workflow_run.reject')).toBe(1);
    expect(n('workflow_run.cancel')).toBe(1);
    expect(n('task.create')).toBeGreaterThanOrEqual(7);
    expect(await count(`select count(*)::int n from ops.audit_events where action='execution.authorize' and metadata->>'code'='FG-001'`)).toBeGreaterThanOrEqual(5);
  });

  it('migration 0018 rolls down (runs and kinds gone, tasks kept) and back up', async () => {
    const def = async () => (await h.db.query(`select pg_get_constraintdef(oid) d from pg_constraint where conname='approvals_kind_check'`)).rows[0].d as string;
    expect(await def()).toContain("'workflow_run'");
    const tasks = await count(`select count(*)::int n from ops.tasks`);
    expect(await rollbackTo(h.db, '0017_catalog_registry')).toContain('0018_task_desk');
    expect(await def()).not.toContain('workflow_run');
    expect(await def()).toContain("'execution_grant'");
    expect((await h.db.query(`select to_regclass('ops.workflow_runs') t`)).rows[0].t).toBeNull();
    expect(await count(`select count(*)::int n from ops.tasks`)).toBe(tasks);
    expect(await count(`select count(*)::int n from ops.tasks where origin='workflow'`)).toBe(0);
    expect(await count(`select count(*)::int n from information_schema.columns where table_schema='ops' and table_name='catalog_items' and column_name='source_id'`)).toBe(0);
    expect(await count(`select count(*)::int n from ops.catalog_items`)).toBe(137);
    expect(await migrate(h.db)).toContain('0018_task_desk');
    expect(await def()).toContain("'workflow_run'");
    expect((await h.db.query(`select to_regclass('ops.workflow_runs') t`)).rows[0].t).not.toBeNull();
  });
});
