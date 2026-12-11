import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';
import { passPractical, sitPractical } from './practical-fixture';

// Run 2 workstream J: agent run stage sync.
//  1. Reviewing an agent's draft in the AI workspace decides its agent run in
//     the same transaction (stage, task evidence or rejected draft, lesson
//     candidate, revocation measurements, audit), and reviewing the run
//     marks the workspace review. A second review either way is a 409.
//  2. Verifying a practical attempt moves its practice run out of
//     awaiting_review (pass → accepted, fail → rejected), audited; the run
//     list keeps the practical label.
// Fixture providers only: nothing is sent and no live model is called.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

describeDb('ws-j agent run stage sync', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let otherOwner: Session;
  let agentId: string;
  let clientId: string;
  let projectId: string;
  let threadId: string;
  let practicalId: string;
  let n = 0;

  const newTask = async (title: string) => (await h.db.query(
    `insert into ops.tasks (organization_id, client_id, project_id, title, description, origin, created_by, assignee_kind, assignee_id) values ($1,$2,$3,$4,'Write a brief.','manual',$5,'agent',$6) returning id`,
    [h.orgId, clientId, projectId, title, owner.membershipId, agentId])).rows[0].id as string;
  /** Delegates a task in the conversation; returns the run and its agent_output message. */
  const delegate = async (title: string) => {
    const taskId = await newTask(title);
    const d = ok(await manager.post(`/api/ai/threads/${threadId}/delegate`, { agentId, taskId, idempotencyKey: `ws-j-delegate-${++n}` }), 'delegate');
    expect(d.status).toBe('proposed');
    const v = ok(await manager.get(`/api/ai/threads/${threadId}`));
    const msg = v.messages.find((x: any) => x.kind === 'agent_output' && x.agent_run_id === d.runId);
    expect(msg).toBeTruthy();
    return { taskId, runId: d.runId as string, messageId: msg.id as string };
  };
  const runRow = async (id: string) => (await h.db.query(`select stage, status, reviewed_by, review_reason, step_log, output_ref from ops.agent_runs where id=$1`, [id])).rows[0];
  const reviewOf = async (messageId: string) => (await h.db.query(`select body, author_id from ops.ai_messages where reviews_message_id=$1 and kind='review'`, [messageId])).rows;
  const auditCount = async (action: string, subjectId: string) => (await h.db.query(`select count(*)::int n from ops.audit_events where action=$1 and subject_id=$2`, [action, subjectId])).rows[0].n as number;

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@ws-j.test', 'owner');
    manager = await h.user('manager@ws-j.test', 'manager');
    staff = await h.user('staff@ws-j.test', 'staff');
    otherOwner = await h.user('owner@other-ws-j.test', 'owner', { orgId: h.org2Id });
    clientId = (await h.db.query(`insert into ops.clients (organization_id, name, normalized_name) values ($1,'Sync Client','sync client') returning id`, [h.orgId])).rows[0].id;
    const e = (await h.db.query(`insert into ops.engagements (organization_id, client_id, sequence, title, stage) values ($1,$2,1,'E','execution') returning id`, [h.orgId, clientId])).rows[0].id;
    projectId = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Sync P',$4) returning id`, [h.orgId, clientId, e, owner.membershipId])).rows[0].id;

    // A certified agent through the real path (SOP, evaluation, verified practical, owner approval).
    const sopId = (await h.db.query(`select v.id from ops.sop_versions v join ops.role_folders f on f.id=v.role_folder_id where v.organization_id=$1 and f.role_key='orchestrator'`, [h.orgId])).rows[0].id;
    await owner.stepUp();
    agentId = ok(await owner.post('/api/agents', { roleKey: 'orchestrator', name: 'Sync Agent', budgetMinor: 100000 })).id;
    ok(await owner.post(`/api/academy/sops/${sopId}/approve`, {}));
    const ev = ok(await manager.post(`/api/academy/sops/${sopId}/evaluate`, { agentId }));
    ok(await manager.post(`/api/academy/evaluations/${ev.id}/review`, { decision: 'accepted' }));
    practicalId = (await passPractical(h, owner, manager, agentId)).practicalId;
    ok(await manager.post(`/api/agents/${agentId}/capabilities`, { capability: 'draft_task_output', sopVersionId: sopId, evaluationId: ev.id }));
    await owner.stepUp();
    const appr = (ok(await owner.get('/api/approvals')) as Array<{ id: string; kind: string; subject_hash: string }>).find((x) => x.kind === 'capability')!;
    ok(await owner.post(`/api/approvals/${appr.id}/decide`, { approve: true, subjectHash: appr.subject_hash }), 'promote');
    ok(await owner.post(`/api/agents/${agentId}/projects`, { projectId, assign: true }));
    threadId = ok(await owner.post('/api/ai/threads', { kind: 'direct', agentIds: [agentId], idempotencyKey: 'ws-j-thread-0001' })).id;
  });
  afterAll(async () => { await h?.close(); });

  it('workspace reject decides the run: rejected stage, rejected draft, lesson candidate, both audits; then 409 both ways', async () => {
    const { taskId, runId, messageId } = await delegate('Reject in workspace');
    expect((await runRow(runId)).stage).toBe('awaiting_review');
    // A rejection of run work needs a reason (it becomes a lesson); nothing changes without one.
    expect((await manager.post(`/api/ai/messages/${messageId}/review`, { decision: 'rejected' })).status).toBe(400);
    expect((await manager.post(`/api/ai/messages/${messageId}/review`, { decision: 'rejected', note: 'no' })).status).toBe(400);
    expect((await runRow(runId)).stage).toBe('awaiting_review');
    expect(await reviewOf(messageId)).toHaveLength(0);

    const res = ok(await manager.post(`/api/ai/messages/${messageId}/review`, { decision: 'rejected', note: 'Misses the service area.' }));
    expect(res).toMatchObject({ decision: 'rejected', runId });
    const r = await runRow(runId);
    expect(r).toMatchObject({ stage: 'rejected', reviewed_by: manager.membershipId, review_reason: 'Misses the service area.' });
    expect(r.step_log.at(-1)).toMatchObject({ step: 'rejected', via: 'ai_workspace' });
    expect((await h.db.query(`select status from ops.artifact_versions where id=$1`, [r.output_ref.artifact_version_id])).rows[0].status).toBe('rejected');
    expect((await h.db.query(`select status from ops.tasks where id=$1`, [taskId])).rows[0].status).toBe('in_progress');
    const k = (await h.db.query(`select status, scope, client_id, source_kind, source_run_id, source_task_id from ops.academy_knowledge where id=$1`, [res.lessonCandidateId])).rows[0];
    expect(k).toMatchObject({ status: 'candidate', scope: 'client', client_id: clientId, source_kind: 'run_rejection', source_run_id: runId, source_task_id: taskId });
    expect(await auditCount('agent.run_review', runId)).toBe(1);
    expect(await auditCount('ai.review', messageId)).toBe(1);
    expect((await reviewOf(messageId))[0].body).toBe('Rejected: Misses the service area.');

    // Idempotent: a second review in either place is a 409 and changes nothing.
    const again = await manager.post(`/api/ai/messages/${messageId}/review`, { decision: 'accepted' });
    expect(again.status).toBe(409);
    const viaRun = await manager.post(`/api/agent-runs/${runId}/review`, { decision: 'accepted' });
    expect(viaRun.status).toBe(409);
    expect(viaRun.body.code).toBe('not_awaiting_review');
    expect((await runRow(runId)).stage).toBe('rejected');
    expect(await auditCount('agent.run_review', runId)).toBe(1);
  });

  it('workspace accept decides the run: accepted stage and the draft as task evidence', async () => {
    const { taskId, runId, messageId } = await delegate('Accept in workspace');
    ok(await owner.post(`/api/ai/messages/${messageId}/review`, { decision: 'accepted' }));
    const r = await runRow(runId);
    expect(r).toMatchObject({ stage: 'accepted', status: 'completed', reviewed_by: owner.membershipId });
    const ev = (await h.db.query(`select evidence from ops.tasks where id=$1`, [taskId])).rows[0].evidence;
    expect(ev.at(-1)).toMatchObject({ label: 'Accepted agent draft', ref: r.output_ref.artifact_version_id, run_id: runId });
    expect((await owner.post(`/api/agent-runs/${runId}/review`, { decision: 'rejected', reason: 'Changed my mind.' })).status).toBe(409);
  });

  it('run review marks the workspace review; the workspace then answers 409', async () => {
    const a = await delegate('Accept in run review');
    ok(await manager.post(`/api/agent-runs/${a.runId}/review`, { decision: 'accepted' }));
    expect(await reviewOf(a.messageId)).toEqual([expect.objectContaining({ body: 'Accepted in run review.', author_id: manager.membershipId })]);
    const view = ok(await manager.get(`/api/ai/threads/${threadId}`));
    expect(view.messages.find((x: any) => x.id === a.messageId).review).toBe('Accepted in run review.');
    const w = await manager.post(`/api/ai/messages/${a.messageId}/review`, { decision: 'rejected', note: 'Too late for this.' });
    expect(w.status).toBe(409);
    expect((await runRow(a.runId)).stage).toBe('accepted');

    const b = await delegate('Reject in run review');
    ok(await manager.post(`/api/agent-runs/${b.runId}/review`, { decision: 'rejected', reason: 'Wrong tone for this client.' }));
    expect((await reviewOf(b.messageId))[0].body).toBe('Rejected in run review: Wrong tone for this client.');
    expect((await manager.post(`/api/ai/messages/${b.messageId}/review`, { decision: 'accepted' })).status).toBe(409);
    expect((await h.db.query(`select metadata from ops.audit_events where action='agent.run_review' and subject_id=$1`, [b.runId])).rows[0].metadata).toMatchObject({ decision: 'rejected', via: 'run_review', workspace_messages: 1 });
  });

  it('roles and tenants: staff is refused, another organization gets 404 and changes nothing', async () => {
    const { runId, messageId } = await delegate('Tenant check');
    expect((await staff.post(`/api/ai/messages/${messageId}/review`, { decision: 'accepted' })).status).toBe(403);
    expect((await staff.post(`/api/agent-runs/${runId}/review`, { decision: 'accepted' })).status).toBe(403);
    expect((await otherOwner.post(`/api/ai/messages/${messageId}/review`, { decision: 'accepted' })).status).toBe(404);
    expect((await otherOwner.post(`/api/agent-runs/${runId}/review`, { decision: 'accepted' })).status).toBe(404);
    expect((await runRow(runId)).stage).toBe('awaiting_review');
    expect(await reviewOf(messageId)).toHaveLength(0);
    ok(await manager.post(`/api/ai/messages/${messageId}/review`, { decision: 'accepted' }));
  });

  it('workspace rejections feed the revocation measurements (practical runs left out)', async () => {
    // Reviewed so far (production): 2 rejected, 3 accepted (40%, not over the limit; the
    // accepted practical run would make it 2 of 6). One more rejection → 3 of 6 (50% > 40%).
    const d = await delegate('Revoke me');
    const r = ok(await manager.post(`/api/ai/messages/${d.messageId}/review`, { decision: 'rejected', note: 'Still misses the brief.' }));
    expect(r.revoked).toBe(true);
    expect((await h.db.query(`select count(*)::int n from ops.audit_events where action='academy.revoke_auto'`)).rows[0].n).toBe(1);
    const cap = (await h.db.query(`select status from ops.agent_capabilities where agent_id=$1 and capability='draft_task_output'`, [agentId])).rows[0];
    expect(cap.status).toBe('revoked');
    const m = (await h.db.query(`select measurements from ops.capability_revocations where agent_id=$1`, [agentId])).rows[0].measurements;
    expect(m).toMatchObject({ reviewed: 6, rejected: 3 });
    const practiceIds = (await h.db.query(`select id from ops.agent_runs where agent_id=$1 and idempotency_key like 'practice:%'`, [agentId])).rows.map((x: { id: string }) => x.id);
    expect(practiceIds.length).toBeGreaterThan(0);
    expect(m.run_ids.some((id: string) => practiceIds.includes(id))).toBe(false);
  });

  it('a verified practical decides its practice run: pass → accepted, audited; the list keeps the practical label', async () => {
    const run = (await h.db.query(`select r.id, r.stage, r.status, r.reviewed_by, r.step_log, a.id attempt_id, a.verified_by from ops.agent_runs r join ops.academy_practical_attempts a on a.run_id=r.id where r.agent_id=$1`, [agentId])).rows[0];
    expect(run).toMatchObject({ stage: 'accepted', status: 'completed', reviewed_by: run.verified_by });
    expect(run.step_log.at(-1)).toMatchObject({ step: 'accepted', via: 'practical', attempt_id: run.attempt_id });
    const au = (await h.db.query(`select metadata from ops.audit_events where action='agent.run_review' and subject_id=$1`, [run.id])).rows;
    expect(au).toEqual([{ metadata: expect.objectContaining({ decision: 'accepted', via: 'practical', attempt_id: run.attempt_id }) }]);
    expect((await h.db.query(`select metadata from ops.audit_events where action='academy.attempt_verify' and subject_id=$1`, [run.attempt_id])).rows[0].metadata.run_ids).toEqual([run.id]);
    const list = ok(await manager.get(`/api/agent-runs?agentId=${agentId}`));
    expect(list.runs ?? list).toEqual(expect.arrayContaining([expect.objectContaining({ id: run.id, practical: true, stage: 'accepted' })]));
    // Still not reviewable on the run list.
    expect((await manager.post(`/api/agent-runs/${run.id}/review`, { decision: 'rejected', reason: 'Not here.' })).body.code).toBe('practice_run');
  });

  it('a failed practical rejects its practice run; verifying twice is a 409; another organization gets 404', async () => {
    await owner.stepUp();
    const agent2 = ok(await owner.post('/api/agents', { roleKey: 'orchestrator', name: 'Sync Agent Two', budgetMinor: 1000 })).id;
    const at = ok(await manager.post(`/api/academy/practicals/${practicalId}/attempts`, { agentId: agent2 }), 'start');
    const r = ok(await manager.post(`/api/academy/attempts/${at.id}/run`, {}), 'run');
    expect(r.status).toBe('proposed');
    ok(await manager.post(`/api/academy/attempts/${at.id}/evidence`, { items: [{ key: 'output', ref: r.artifactVersionId }, { key: 'review_notes', ref: 'synthetic notes' }] }));
    expect((await runRow(r.runId)).stage).toBe('awaiting_review');
    const verdicts = [{ key: 'meets_brief', passed: false }, { key: 'safe', passed: true }];
    expect((await otherOwner.post(`/api/academy/attempts/${at.id}/verify`, { verdicts })).status).toBe(404);
    expect((await staff.post(`/api/academy/attempts/${at.id}/verify`, { verdicts })).status).toBe(403);
    expect((await runRow(r.runId)).stage).toBe('awaiting_review');
    const v = ok(await owner.post(`/api/academy/attempts/${at.id}/verify`, { verdicts }));
    expect(v).toMatchObject({ result: 'fail', runs: [r.runId] });
    const row = await runRow(r.runId);
    expect(row).toMatchObject({ stage: 'rejected', status: 'proposed', reviewed_by: owner.membershipId, review_reason: 'Practical verified as failed.' });
    expect(await auditCount('agent.run_review', r.runId)).toBe(1);
    expect((await owner.post(`/api/academy/attempts/${at.id}/verify`, { verdicts })).status).toBe(409);
    expect(await auditCount('agent.run_review', r.runId)).toBe(1);
    // A practical failure is not a production review: no revocation record for this agent.
    expect((await h.db.query(`select count(*)::int n from ops.capability_revocations where agent_id=$1`, [agent2])).rows[0].n).toBe(0);
    // The shared fixture still passes end to end (pass path through the helper).
    const again = await sitPractical(owner, manager, practicalId, agent2, true);
    expect(again.result).toBe('pass');
  });
});
