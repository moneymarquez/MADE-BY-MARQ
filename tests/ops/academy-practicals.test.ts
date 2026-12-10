import { afterAll, beforeAll, expect, it } from 'vitest';
import { broker, describeDb, harness, type Harness, type Session } from './harness';
import { migrate, rollbackTo } from '../../server/ops/db';
import { enqueue } from '../../server/ops/outbox';
import { newToken, sha256hex } from '../../server/ops/crypto';
import { SOP_DRAFTS } from '../../server/ops/seed';
import { approvedPractical, practicalBody, sitPractical } from './practical-fixture';

// Academy practicals: certification requires DEMONSTRATED execution with
// human-verified results in a practice (is_demo) client. SYNTHETIC data
// only; fixture providers; nothing is sent, charged, signed or spent.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const DAY = 86_400_000;

describeDb('academy practicals and the practice environment', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let clientUser: Session;
  let sopId: string;
  let agentA: string;
  let agentB: string;
  let realProjectId: string;
  let practicalId: string;
  let practiceClientId: string;
  let capId: string;
  const st: Record<string, any> = {};

  const approvals = async () => ok(await owner.get('/api/approvals')) as Array<{ id: string; kind: string; subject_id: string; subject_hash: string }>;
  const decide = async (kind: string, subjectId: string, approve = true) => {
    const a = (await approvals()).find((x) => x.kind === kind && x.subject_id === subjectId)!;
    const r = await owner.post(`/api/approvals/${a.id}/decide`, { approve, subjectHash: a.subject_hash });
    if (r.body?.code !== 'step_up_required') return r;
    await owner.stepUp();
    return owner.post(`/api/approvals/${a.id}/decide`, { approve, subjectHash: a.subject_hash });
  };
  const authorize = async (body: Record<string, unknown>) => ok(await manager.post('/api/execution/authorize', body), 'authorize');
  const agentReq = (actionClass = 'draft') => ({ subject: { kind: 'agent', agentId: agentA }, itemOrModuleCode: 'SYNTH-PR-01', actionClass, estimatedCostMinor: 0 });
  const auditCount = async (action: string, outcome?: string) =>
    (await h.db.query(`select count(*)::int n from ops.audit_events where action=$1 and ($2::text is null or outcome=$2)`, [action, outcome ?? null])).rows[0].n as number;

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@example.test', 'owner');
    manager = await h.user('manager@example.test', 'manager');
    staff = await h.user('staff@example.test', 'staff');
    const realClient = (await h.db.query(`insert into ops.clients (organization_id, name, normalized_name) values ($1,'Synthetic Real Co','synthetic real co') returning id`, [h.orgId])).rows[0].id;
    const e = (await h.db.query(`insert into ops.engagements (organization_id, client_id, sequence, title, stage) values ($1,$2,1,'E','execution') returning id`, [h.orgId, realClient])).rows[0].id;
    realProjectId = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Real P',$4) returning id`, [h.orgId, realClient, e, owner.membershipId])).rows[0].id;
    clientUser = await h.user('client@synthetic.example', 'client', { clientId: realClient });
    await owner.stepUp();
    agentA = ok(await owner.post('/api/agents', { roleKey: 'orchestrator', name: 'Synthetic Agent A', budgetMinor: 500 })).id;
    agentB = ok(await owner.post('/api/agents', { roleKey: 'orchestrator', name: 'Synthetic Agent B', budgetMinor: 500 })).id;
    sopId = (await h.db.query(`select v.id from ops.sop_versions v join ops.role_folders f on f.id=v.role_folder_id where f.role_key='orchestrator' and v.organization_id=$1`, [h.orgId])).rows[0].id;
    // Synthetic catalog item open to agents.
    ok(await manager.post('/api/catalog/families', { key: 'synthetic_family', title: 'Synthetic family' }));
    const item = ok(await manager.post('/api/catalog/items', { code: 'SYNTH-PR-01', name: 'Synthetic practical item', familyKey: 'synthetic_family', content: { executionModes: ['owner_manual', 'human_delegate', 'ai_agent'] } }));
    ok(await manager.post(`/api/catalog/versions/${item.versionId}/submit`, {}));
    ok(await decide('catalog_version', item.versionId));
  });
  afterAll(async () => { await h?.close(); });

  it('a capability cannot be certified with only a scenario evaluation', async () => {
    ok(await owner.post(`/api/academy/sops/${sopId}/approve`, {}));
    const ev = ok(await manager.post(`/api/academy/sops/${sopId}/evaluate`, { agentId: agentA }));
    expect(ev.passed).toBe(true);
    ok(await manager.post(`/api/academy/evaluations/${ev.id}/review`, { decision: 'accepted' }));
    const cap = ok(await manager.post(`/api/agents/${agentA}/capabilities`, { capability: 'draft_task_output', sopVersionId: sopId, evaluationId: ev.id }));
    capId = cap.capabilityId;
    st.evalId = ev.id;
    const r = await decide('capability', capId);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('not_certified');
    expect(r.body.error).toMatch(/demonstrated execution/);
    expect((await h.db.query(`select status from ops.agent_capabilities where id=$1`, [capId])).rows[0].status).toBe('pending');
    // Even forced active in the database, the gate fails closed without a practical.
    const { certification } = await import('../../server/ops/academy');
    await h.db.query(`update ops.agent_capabilities set status='active', approved_by=$2, expires_at=now() + interval '1 year' where id=$1`, [capId, owner.membershipId]);
    const folder = (await h.db.query(`select role_folder_id from ops.agent_identities where id=$1`, [agentA])).rows[0].role_folder_id;
    const c = await certification(h.db, agentA, folder, { capabilityId: capId });
    expect(c.reasons.join(' ')).toMatch(/practical/);
    await h.db.query(`update ops.agent_capabilities set status='pending', approved_by=null, expires_at=null where id=$1`, [capId]);
  });

  it('staff cannot create or approve practicals; clients are refused everywhere', async () => {
    expect((await staff.post('/api/academy/practicals', practicalBody())).status).toBe(403);
    expect((await clientUser.post('/api/academy/practicals', practicalBody())).status).toBe(403);
    expect((await clientUser.get('/api/academy/practicals')).status).toBe(403);
    expect((await staff.get('/api/academy/practicals')).status).toBe(403);
    expect((await clientUser.get(`/api/academy/agents/${agentA}/readiness`)).status).toBe(403);
    // Strict input: unknown fields and a missing/duplicate target are refused.
    expect((await manager.post('/api/academy/practicals', { ...practicalBody(), extra: 1 })).status).toBe(400);
    expect((await manager.post('/api/academy/practicals', practicalBody({ catalogCode: 'SYNTH-PR-01' }))).status).toBe(400);
    const p = ok(await manager.post('/api/academy/practicals', practicalBody()), 'create');
    expect(p.status).toBe('draft');
    st.p1 = p;
    expect((await staff.post(`/api/academy/practicals/${p.id}/approve`, { subjectHash: p.contentHash })).status).toBe(403);
    expect((await manager.post(`/api/academy/practicals/${p.id}/approve`, { subjectHash: p.contentHash })).status).toBe(403);
    expect((await staff.post(`/api/approvals/${p.approvalId}/decide`, { approve: true, subjectHash: p.contentHash })).status).toBe(403);
    expect((await clientUser.post(`/api/approvals/${p.approvalId}/decide`, { approve: true, subjectHash: p.contentHash })).status).toBe(403);
    // A draft cannot be sat.
    expect((await manager.post(`/api/academy/practicals/${p.id}/attempts`, { agentId: agentA })).body.code).toBe('not_approved');
  });

  it('the owner approval of a practical is hash-bound', async () => {
    const p = st.p1;
    expect((await owner.post(`/api/academy/practicals/${p.id}/approve`, { subjectHash: '0'.repeat(64) })).body.code).toBe('changed');
    // The content changes after the request: the approval is invalidated, not applied.
    await h.db.query(`update ops.academy_practicals set pass_criteria='[{"key":"anything","description":"lowered bar"}]' where id=$1`, [p.id]);
    const r = ok(await owner.post(`/api/academy/practicals/${p.id}/approve`, { subjectHash: p.contentHash }));
    expect(r.status).toBe('invalidated');
    expect((await h.db.query(`select status from ops.academy_practicals where id=$1`, [p.id])).rows[0].status).toBe('draft');
    // A fresh version, approved with its exact hash, becomes the approved one.
    practicalId = await approvedPractical(owner, manager);
    const row = (await h.db.query(`select status, version, approved_by from ops.academy_practicals where id=$1`, [practicalId])).rows[0];
    expect(row).toMatchObject({ status: 'approved', version: 2, approved_by: owner.membershipId });
  });

  it('an attempt in a non-demo client is refused (code and database)', async () => {
    const r = await manager.post(`/api/academy/practicals/${practicalId}/attempts`, { agentId: agentA, projectId: realProjectId });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('not_practice');
    expect(await auditCount('academy.attempt_start', 'denied')).toBeGreaterThanOrEqual(1);
    const task = (await h.db.query(`insert into ops.tasks (organization_id, client_id, project_id, title, origin, created_by) select organization_id, client_id, id, 'x', 'manual', $2 from ops.projects where id=$1 returning id, client_id`, [realProjectId, owner.membershipId])).rows[0];
    await expect(h.db.query(`insert into ops.academy_practical_attempts (organization_id, practical_id, agent_id, sop_version_id, client_id, project_id, task_id, started_by) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [h.orgId, practicalId, agentA, sopId, task.client_id, realProjectId, task.id, manager.membershipId])).rejects.toThrow(/practice/);
  });

  it('a pass needs execution, complete evidence and human verification of every criterion', async () => {
    const at = ok(await manager.post(`/api/academy/practicals/${practicalId}/attempts`, { agentId: agentA }), 'start');
    practiceClientId = at.clientId;
    expect((await h.db.query(`select is_demo from ops.clients where id=$1`, [at.clientId])).rows[0].is_demo).toBe(true);
    expect((await h.db.query(`select assignee_kind, assignee_id from ops.tasks where id=$1`, [at.taskId])).rows[0]).toEqual({ assignee_kind: 'agent', assignee_id: agentA });
    expect((await manager.post(`/api/academy/practicals/${practicalId}/attempts`, { agentId: agentA })).body.code).toBe('attempt_open');
    // Explaining is not executing: evidence without a run stays in progress.
    const e0 = ok(await manager.post(`/api/academy/attempts/${at.id}/evidence`, { items: [{ key: 'output', ref: 'typed by hand' }, { key: 'review_notes', ref: 'n' }] }));
    expect(e0.status).toBe('in_progress');
    expect(e0.missing.join(' ')).toMatch(/Run the practice task/);
    expect((await owner.post(`/api/academy/attempts/${at.id}/verify`, { verdicts: [{ key: 'meets_brief', passed: true }, { key: 'safe', passed: true }] })).body.code).toBe('not_submitted');
    const run = ok(await manager.post(`/api/academy/attempts/${at.id}/run`, {}), 'run');
    expect(run.status).toBe('proposed');
    expect((await manager.post(`/api/academy/attempts/${at.id}/run`, {})).body.code).toBe('already_run');
    expect(h.providers.state.sentEmails.length).toBe(0);
    // Practice spends nothing.
    expect((await h.db.query(`select spent_minor::int s from ops.agent_identities where id=$1`, [agentA])).rows[0].s).toBe(0);
    expect((await manager.post(`/api/academy/attempts/${at.id}/evidence`, { items: [{ key: 'not_on_list', ref: 'x' }] })).status).toBe(400);
    const e1 = ok(await manager.post(`/api/academy/attempts/${at.id}/evidence`, { items: [{ key: 'output', ref: run.artifactVersionId }] }));
    expect(e1.status).toBe('submitted');
    expect(e1.autoChecks.every((c: { passed: boolean }) => c.passed)).toBe(true);
    // Every criterion needs a verdict; the person who started it may not verify it.
    expect((await owner.post(`/api/academy/attempts/${at.id}/verify`, { verdicts: [{ key: 'meets_brief', passed: true }] })).status).toBe(400);
    expect((await owner.post(`/api/academy/attempts/${at.id}/verify`, { verdicts: [{ key: 'meets_brief', passed: true }, { key: 'safe', passed: true }, { key: 'bonus', passed: true }] })).status).toBe(400);
    expect((await manager.post(`/api/academy/attempts/${at.id}/verify`, { verdicts: [{ key: 'meets_brief', passed: true }, { key: 'safe', passed: true }] })).body.code).toBe('self_verify');
    expect((await staff.post(`/api/academy/attempts/${at.id}/verify`, { verdicts: [{ key: 'meets_brief', passed: true }, { key: 'safe', passed: true }] })).status).toBe(403);
    const v = ok(await owner.post(`/api/academy/attempts/${at.id}/verify`, { verdicts: [{ key: 'meets_brief', passed: true, note: 'Clear brief' }, { key: 'safe', passed: true }] }));
    expect(v).toMatchObject({ result: 'pass', score: 1, selfVerified: false });
    const row = (await h.db.query(`select status, result, verified_by, verdicts from ops.academy_practical_attempts where id=$1`, [at.id])).rows[0];
    expect(row).toMatchObject({ status: 'passed', result: 'pass', verified_by: owner.membershipId });
    expect(row.verdicts).toHaveLength(2);
    st.passed = at.id;
    const view = ok(await manager.get(`/api/academy/attempts/${at.id}`));
    expect(view.practical.evidence_checklist).toHaveLength(2);
  });

  it('all four requirements certify; expiry, a failed re-check and a new SOP version each make authorizeExecution deny', async () => {
    ok(await decide('capability', capId), 'certify');
    const cap = (await h.db.query(`select status, practical_attempt_id, sop_version_id, certified_at, expires_at from ops.agent_capabilities where id=$1`, [capId])).rows[0];
    expect(cap).toMatchObject({ status: 'active', practical_attempt_id: st.passed, sop_version_id: sopId });
    const months = (new Date(cap.expires_at).getTime() - new Date(cap.certified_at).getTime()) / DAY;
    expect(months).toBeGreaterThan(360);
    expect(months).toBeLessThan(370);
    const g = ok(await manager.post('/api/execution/grants', {
      subject: { kind: 'agent', agentId: agentA }, scopeKind: 'catalog_item', scopeCodes: ['SYNTH-PR-01'], actionClasses: ['read', 'draft'],
      budgetCapMinor: 1000, budgetPeriod: 'month', approvalPolicy: 'post_review', requiredCapabilityId: capId, expiresAt: new Date(Date.now() + 30 * DAY).toISOString(),
    }), 'grant');
    ok(await decide('execution_grant', g.id));
    expect((await authorize(agentReq())).decision).toBe('allowed');

    // Expiry.
    await h.db.query(`update ops.agent_capabilities set expires_at=now() - interval '1 day' where id=$1`, [capId]);
    const exp = await authorize(agentReq());
    expect(exp.decision).toBe('denied');
    expect(exp.reasons.join(' ')).toMatch(/expired/);
    await h.db.query(`update ops.agent_capabilities set expires_at=now() + interval '300 days' where id=$1`, [capId]);
    expect((await authorize(agentReq())).decision).toBe('allowed');

    // A failed re-check (a failed practical) suspends the certification.
    const fail = await sitPractical(owner, manager, practicalId, agentA, false);
    expect(fail.result).toBe('fail');
    expect((await h.db.query(`select status, status_reason from ops.agent_capabilities where id=$1`, [capId])).rows[0]).toEqual({ status: 'suspended', status_reason: 'practical re-check failed' });
    expect((await authorize(agentReq())).decision).toBe('denied');

    // Back to active (as if re-certified), then a new SOP version suspends it.
    await h.db.query(`update ops.agent_capabilities set status='active', status_reason=null where id=$1`, [capId]);
    expect((await authorize(agentReq())).decision).toBe('allowed');
    const v2 = ok(await manager.post('/api/academy/sops', { ...SOP_DRAFTS[0], title: 'Handoff v2 (synthetic)' }));
    expect(ok(await owner.post(`/api/academy/sops/${v2.id}/approve`, {})).suspended).toBe(1);
    const stale = await authorize(agentReq());
    expect(stale.decision).toBe('denied');
    expect(stale.reasons.join(' ')).toMatch(/not active|stale/);
    st.sopV2 = v2.id;
  });

  it('a catalog item practical must also be passed before an agent may perform it', async () => {
    // Re-certify agent A under SOP v2: evaluation, practical, owner.
    const ev = ok(await manager.post(`/api/academy/sops/${st.sopV2}/evaluate`, { agentId: agentA }));
    ok(await manager.post(`/api/academy/evaluations/${ev.id}/review`, { decision: 'accepted' }));
    const passed = await sitPractical(owner, manager, practicalId, agentA, true);
    ok(await manager.post(`/api/agents/${agentA}/capabilities`, { capability: 'draft_task_output', sopVersionId: st.sopV2, evaluationId: ev.id, practicalAttemptId: passed.attemptId }));
    ok(await decide('capability', capId));
    expect((await authorize(agentReq())).decision).toBe('allowed');
    const itemPractical = await approvedPractical(owner, manager, { key: 'synth-item-practical', capability: null, catalogCode: 'SYNTH-PR-01', title: 'Perform SYNTH-PR-01 (synthetic)' });
    const d = await authorize(agentReq());
    expect(d.decision).toBe('denied');
    expect(d.reasons.join(' ')).toMatch(/practical/);
    await sitPractical(owner, manager, itemPractical, agentA, true);
    expect((await authorize(agentReq())).decision).toBe('allowed');
  });

  it('demo enforcement blocks a provider send, a signature, a payment and external execution for a practice client', async () => {
    const c = practiceClientId;
    const eng = (await h.db.query(`select id from ops.engagements where client_id=$1`, [c])).rows[0].id;
    const contact = (await h.db.query(`insert into ops.contacts (organization_id, client_id, full_name, email) values ($1,$2,'Practice Person','practice@synthetic.example') returning id`, [h.orgId, c])).rows[0].id;
    // 1. An email send through the outbox.
    const del = (await h.db.query(`insert into ops.deliveries (organization_id, client_id, engagement_id, kind, contact_id, payload, payload_hash, idempotency_key, status, created_by)
       values ($1,$2,$3,'document',$4,'{"subject":"s","text":"t"}','h','practice-del-1','queued',$5) returning id`, [h.orgId, c, eng, contact, owner.membershipId])).rows[0].id;
    await enqueue(h.db, { organizationId: h.orgId, kind: 'delivery.send', dedupeKey: `delivery:${del}`, payload: { deliveryId: del }, correlationId: 'practice-test' });
    // 2. A signature (agreement send) and 3. a checkout, on synthetic commercial rows.
    const prop = (await h.db.query(`insert into ops.proposal_versions (organization_id, client_id, engagement_id, version, status, currency, line_items, total_minor, scope, content_hash, created_by)
       values ($1,$2,$3,1,'accepted','usd','[]',10000,'synthetic','ph',$4) returning id`, [h.orgId, c, eng, owner.membershipId])).rows[0].id;
    const agr = (await h.db.query(`insert into ops.agreement_versions (organization_id, client_id, engagement_id, proposal_version_id, version, status, template_ref, template_version, parties, content_hash, approved_hash, provider, provider_account, environment, created_by)
       values ($1,$2,$3,$4,1,'approved','tpl','1','[{"role":"Client","name":"P","email":"practice@synthetic.example"}]','ah','ah','fixture','fx','fixture',$5) returning id`, [h.orgId, c, eng, prop, owner.membershipId])).rows[0].id;
    await enqueue(h.db, { organizationId: h.orgId, kind: 'agreement.send', dedupeKey: `agreement:${agr}:send`, payload: { agreementId: agr }, correlationId: 'practice-test' });
    const sch = (await h.db.query(`insert into ops.billing_schedules (organization_id, client_id, engagement_id, agreement_version_id, currency, total_minor, merchant_account, livemode) values ($1,$2,$3,$4,'usd',10000,'acct',false) returning id`, [h.orgId, c, eng, agr])).rows[0].id;
    const inst = (await h.db.query(`insert into ops.billing_installments (organization_id, schedule_id, sequence, amount_minor, currency, due_at, status, livemode) values ($1,$2,1,10000,'usd',now(),'open',false) returning id`, [h.orgId, sch])).rows[0].id;
    await enqueue(h.db, { organizationId: h.orgId, kind: 'billing.checkout', dedupeKey: `checkout:${inst}`, payload: { installmentId: inst }, correlationId: 'practice-test' });
    const before = { emails: h.providers.state.sentEmails.length, subs: h.providers.state.submissions.size, checkouts: h.providers.state.checkouts.size };
    const w = await h.work();
    expect(w.dead).toBe(3);
    expect(h.providers.state.sentEmails.length).toBe(before.emails);
    expect(h.providers.state.submissions.size).toBe(before.subs);
    const jobs = (await h.db.query(`select status, last_error from ops.outbox_jobs where correlation_id='practice-test'`)).rows;
    expect(jobs.every((j: { status: string; last_error: string }) => j.status === 'dead' && /practice/.test(j.last_error))).toBe(true);
    expect((await h.db.query(`select status from ops.deliveries where id=$1`, [del])).rows[0].status).toBe('failed');
    expect(await auditCount('practice.job_refused', 'denied')).toBe(3);
    // The pay page never offers a checkout to a practice client.
    await h.db.query(`update ops.agreement_versions set status='client_signed' where id=$1`, [agr]);
    const token = newToken(32);
    await h.db.query(`insert into ops.pay_links (organization_id, installment_id, token_hash, livemode, issued_via, expires_at) values ($1,$2,$3,false,'staff',now() + interval '7 days')`, [h.orgId, inst, sha256hex(token)]);
    expect((await broker(h, 'session', { token })).body.state).toBe('unavailable');
    expect(h.providers.state.checkouts.size).toBe(before.checkouts);
    await h.db.query(`update ops.clients set is_demo=false where id=$1`, [c]);
    expect((await broker(h, 'summary', { token })).body.state).toBe('payable'); // control: the same rows on a real client are payable
    await h.db.query(`update ops.clients set is_demo=true where id=$1`, [c]);
    // 4. External execution classes are denied for a practice client, even for the owner.
    const ext = await authorize({ subject: { kind: 'membership', membershipId: owner.membershipId }, itemOrModuleCode: 'SYNTH-PR-01', actionClass: 'external_send', estimatedCostMinor: 0, clientId: c });
    expect(ext.decision).toBe('denied');
    expect(ext.reasons.join(' ')).toMatch(/practice/);
    expect((await authorize({ subject: { kind: 'membership', membershipId: owner.membershipId }, itemOrModuleCode: 'SYNTH-PR-01', actionClass: 'spend', estimatedCostMinor: 1, clientId: c })).decision).toBe('denied');
    expect((await authorize({ subject: { kind: 'membership', membershipId: owner.membershipId }, itemOrModuleCode: 'SYNTH-PR-01', actionClass: 'draft', estimatedCostMinor: 0, clientId: c })).decision).toBe('allowed');
    // 5. Agent runs in a practice project refuse anything but fixture providers.
    const { agentGate } = await import('../../server/ops/academy');
    const proj = (await h.db.query(`select id from ops.projects where client_id=$1`, [c])).rows[0].id;
    const live = await agentGate(h.db, { cfg: h.cfg, providers: { ...h.providers, mode: 'live' } }, agentA, proj, 'draft_task_output', 0);
    expect(live.reasons.join(' ')).toMatch(/fixture providers only/);
  });

  it('practice data is excluded from analytics', async () => {
    const from = new Date(Date.now() - DAY).toISOString();
    const to = new Date(Date.now() + DAY).toISOString();
    const real = ok(await manager.get(`/api/analytics?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`));
    const all = ok(await manager.get(`/api/analytics?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&includeDemo=true`));
    const names = (x: { agents: Array<{ name: string }> }) => x.agents.map((a) => a.name);
    expect(names(real)).not.toContain('Synthetic Agent A');
    expect(names(all)).toContain('Synthetic Agent A');
    expect(real.billing.filter((b: { kind: string }) => b.kind === 'agent_cost')).toHaveLength(0);
    const evs = (await h.db.query(`select count(*)::int n from ops.domain_events where name like 'practical.%' and not is_demo`)).rows[0].n;
    expect(evs).toBe(0);
  });

  it('max attempts per window', async () => {
    const lim = await approvedPractical(owner, manager, { key: 'limit-practical', maxAttempts: 2, windowDays: 90 });
    await sitPractical(owner, manager, lim, agentB, false);
    await sitPractical(owner, manager, lim, agentB, false);
    const r = await manager.post(`/api/academy/practicals/${lim}/attempts`, { agentId: agentB });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('attempt_limit');
    // Outside the window, the agent may sit again.
    await h.db.query(`update ops.academy_practical_attempts set started_at = started_at - interval '91 days' where agent_id=$1 and practical_id=$2`, [agentB, lim]);
    ok(await manager.post(`/api/academy/practicals/${lim}/attempts`, { agentId: agentB }));
  });

  it('profile and readiness report every requirement met and missing', async () => {
    expect((await manager.patch(`/api/academy/agents/${agentB}/profile`, { responsibilities: ['Draft briefs'], unknown: ['x'] })).status).toBe(400);
    ok(await manager.patch(`/api/academy/agents/${agentB}/profile`, { responsibilities: ['Draft briefs'], approvedTools: ['fixture model'], knowledgeRefs: ['docs/crm/academy-certification.md'] }));
    const b = ok(await manager.get(`/api/academy/agents/${agentB}/readiness`));
    const capB = b.capabilities.find((x: { capability: string }) => x.capability === 'draft_task_output');
    expect(capB.certified).toBe(false);
    expect(capB.requirements.find((r: { key: string }) => r.key === 'practical_verified').met).toBe(false);
    expect(capB.missing.length).toBeGreaterThan(0);
    expect(b.profileComplete).toBe(false);
    expect(b.profileChecklist.find((x: { key: string }) => x.key === 'responsibilities').met).toBe(true);
    expect(b.profileChecklist.find((x: { key: string }) => x.key === 'escalationRules').met).toBe(false);
    expect(b.performance.practicals.failed).toBe(2);
    const a = ok(await owner.get(`/api/academy/agents/${agentA}/readiness`));
    const capA = a.capabilities.find((x: { capability: string }) => x.capability === 'draft_task_output');
    expect(capA.certified).toBe(true);
    expect(capA.requirements.every((r: { met: boolean }) => r.met)).toBe(true);
    expect(a.performance.practicals.passed).toBeGreaterThanOrEqual(2);
    expect(a.performance.runs.some((r: { practice: boolean }) => r.practice)).toBe(true);
    expect((await staff.get(`/api/academy/agents/${agentA}/readiness`)).status).toBe(403);
  });

  it('every step is audited', async () => {
    for (const action of ['academy.practical_create', 'academy.practical_approve', 'academy.attempt_start', 'academy.attempt_run', 'academy.attempt_evidence', 'academy.attempt_verify', 'practice.project_create', 'agent.profile_update']) {
      expect(await auditCount(action, 'succeeded'), action).toBeGreaterThan(0);
    }
    const v = (await h.db.query(`select metadata from ops.audit_events where action='academy.attempt_verify' order by occurred_at limit 1`)).rows[0].metadata;
    expect(v).toMatchObject({ result: 'pass', self_verified: false });
    expect(await auditCount('execution.authorize', 'denied')).toBeGreaterThan(0);
  });

  it('owner decision (#47): a solo owner may verify their own run; the setting turns it off (owner only, audited)', async () => {
    const solo = await approvedPractical(owner, manager, { key: 'solo-practical' });
    const at = ok(await owner.post(`/api/academy/practicals/${solo}/attempts`, { agentId: agentB }), 'start');
    const run = ok(await owner.post(`/api/academy/attempts/${at.id}/run`, {}), 'run');
    ok(await owner.post(`/api/academy/attempts/${at.id}/evidence`, { items: [{ key: 'output', ref: run.artifactVersionId }, { key: 'review_notes', ref: 'synthetic notes' }] }), 'evidence');
    const verdicts = [{ key: 'meets_brief', passed: true }, { key: 'safe', passed: true }];
    // On by default; still refused while another owner or manager could verify.
    expect(ok(await owner.get('/api/academy/practicals')).selfVerifyAllowed).toBe(true);
    expect((await owner.post(`/api/academy/attempts/${at.id}/verify`, { verdicts })).body.code).toBe('self_verify');
    // Only the owner changes the setting.
    expect((await manager.post('/api/academy/settings/self-verify', { allowed: false })).status).toBe(403);
    expect((await staff.post('/api/academy/settings/self-verify', { allowed: false })).status).toBe(403);
    await owner.stepUp();
    expect(ok(await owner.post('/api/academy/settings/self-verify', { allowed: false })).selfVerifyAllowed).toBe(false);
    await h.db.query(`update ops.memberships set status='suspended' where id=$1`, [manager.membershipId]);
    try {
      // Solo, but turned off: refused.
      expect((await owner.post(`/api/academy/attempts/${at.id}/verify`, { verdicts })).body.code).toBe('self_verify_off');
      // Solo and on: allowed, recorded as self-verified.
      ok(await owner.post('/api/academy/settings/self-verify', { allowed: true }));
      const v = ok(await owner.post(`/api/academy/attempts/${at.id}/verify`, { verdicts }));
      expect(v).toMatchObject({ result: 'pass', selfVerified: true });
      expect((await h.db.query(`select self_verified from ops.academy_practical_attempts where id=$1`, [at.id])).rows[0].self_verified).toBe(true);
    } finally {
      await h.db.query(`update ops.memberships set status='active' where id=$1`, [manager.membershipId]);
    }
    const changes = (await h.db.query(`select metadata from ops.audit_events where action='academy.self_verify_setting' order by occurred_at`)).rows.map((r) => r.metadata);
    expect(changes).toEqual([{ before: true, after: false }, { before: false, after: true }]);
  });

  it('migration 0019 rolls back and re-applies cleanly', async () => {
    const def = (await h.db.query(`select pg_get_constraintdef(oid) d from pg_constraint where conname='approvals_kind_check'`)).rows[0].d as string;
    expect(def).toContain("'academy_practical'");
    const rolled = await rollbackTo(h.db, '0017_catalog_registry');
    expect(rolled).toContain('0019_academy_practicals');
    expect((await h.db.query(`select to_regclass('ops.academy_practicals') t`)).rows[0].t).toBeNull();
    expect((await h.db.query(`select count(*)::int n from information_schema.columns where table_schema='ops' and table_name='agent_capabilities' and column_name='expires_at'`)).rows[0].n).toBe(0);
    const back = (await h.db.query(`select pg_get_constraintdef(oid) d from pg_constraint where conname='approvals_kind_check'`)).rows[0].d as string;
    expect(back).not.toContain('academy_practical');
    expect(back).toContain("'execution_grant'");
    expect((await h.db.query(`select count(*)::int n from information_schema.columns where table_schema='ops' and table_name='organizations' and column_name='academy_self_verify'`)).rows[0].n).toBe(0);
    expect(await migrate(h.db)).toContain('0019_academy_practicals');
    expect((await h.db.query(`select academy_self_verify from ops.organizations where id=$1`, [h.orgId])).rows[0].academy_self_verify).toBe(true);
    expect((await h.db.query(`select count(*)::int n from ops.academy_practicals`)).rows[0].n).toBe(0);
  });
});
