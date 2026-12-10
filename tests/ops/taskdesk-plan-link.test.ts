import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, key, type Harness, type Session } from './harness';

// 1. "Do this with Task Desk" on a task from an approved generated plan: the
//    run links that task (no second task); a mismatched item or another
//    project's task is refused.
// 2. The D-29 checkpoint: a read-only count of approved diagnostics for real
//    companies. It never changes the advisory policy.
// SYNTHETIC companies, catalog items and diagnostics only; no provider is called.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const HALF = [{ label: 'Deposit', percent: 50, dueDays: 0 }, { label: 'Balance', percent: 50, dueDays: 30 }];

describeDb('Task Desk runs from generated plan tasks; D-29 checkpoint', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session; // no access to the companies
  let scopedStaff: Session; // access to the main company only
  const v: Record<string, string> = {};
  const st: Record<string, any> = {};
  let n = 0;

  const approve = async (kind: string, subjectId: string) => {
    const list = ok(await owner.get('/api/approvals')) as Array<{ id: string; kind: string; subject_id: string; subject_hash: string }>;
    const a = list.find((x) => x.kind === kind && x.subject_id === subjectId);
    if (!a) throw new Error(`no pending ${kind} approval for ${subjectId}`);
    return ok(await owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash, reason: null }), `approve ${kind}`);
  };
  const catalogItem = async (code: string, content: Record<string, unknown>) => {
    const r = ok(await manager.post('/api/catalog/items', { code, name: `Synthetic ${code}`, familyKey: 'td_link', phase: 'synthetic', complexity: 'basic', unit: 'flat',
      content: { description: 'Synthetic fixture', priceMinMinor: 10_000, priceMaxMinor: 10_000, executionModes: ['owner_manual', 'human_delegate', 'ai_agent'], ...content } }), `item ${code}`);
    ok(await manager.post(`/api/catalog/versions/${r.versionId}/submit`, {}), `submit ${code}`);
    await approve('catalog_version', r.versionId);
    return r as { id: string; versionId: string };
  };
  const company = async () => {
    n += 1;
    const lead = ok(await manager.post('/api/leads', { businessName: `Link Co ${n}`, contactName: `Lee ${n}`, contactEmail: `lee${n}@link${n}.example` }));
    return ok(await manager.post(`/api/leads/${lead.id}/convert`, {})) as { clientId: string; engagementId: string; contactId: string };
  };
  /** A company whose client accepted `lines`, with an approved generated plan. */
  const plannedProject = async (lines: string[]) => {
    const conv = await company();
    const p = ok(await manager.post(`/api/engagements/${conv.engagementId}/proposal-options`, { currency: 'usd', scope: 'Synthetic scope', paymentPlan: HALF, options: [{ name: 'Growth', lines: lines.map((id) => ({ catalogVersionId: id, quantity: 1 })) }] }), 'proposal');
    ok(await manager.post(`/api/proposals/${p.id}/submit`, {}), 'submit proposal');
    await approve('proposal', p.id);
    const hash = (await h.db.query(`select content_hash from ops.proposal_versions where id=$1`, [p.id])).rows[0].content_hash;
    ok(await manager.post(`/api/proposals/${p.id}/record-acceptance`, { contentHash: hash, contactId: conv.contactId, option: 'option-1' }), 'accept');
    const projectId = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,$4,$5) returning id`,
      [h.orgId, conv.clientId, conv.engagementId, `Link Co ${n} project`, owner.membershipId])).rows[0].id as string;
    const g = ok(await manager.post(`/api/projects/${projectId}/plan/generate`, {}), 'generate');
    ok(await manager.post(`/api/plans/${g.id}/submit`, {}), 'submit plan');
    await approve('plan', g.id);
    return { projectId, clientId: conv.clientId };
  };
  const taskByKey = async (projectId: string, k: string) =>
    (await h.db.query(`select id, title, status, version from ops.tasks where project_id=$1 and origin='milestone' and origin_ref=$2`, [projectId, k])).rows[0];
  const count = async (sql: string, params: unknown[] = []) => (await h.db.query(sql, params)).rows[0].n as number;
  const run = (s: Session, code: string, body: Record<string, unknown>) => s.post(`/api/task-desk/${code}/runs`, { idempotencyKey: key(), ...body });

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@tdlink.test', 'owner');
    manager = await h.user('manager@tdlink.test', 'manager');
    staff = await h.user('staff@tdlink.test', 'staff');
    scopedStaff = await h.user('scoped@tdlink.test', 'staff');
    await owner.stepUp();
    ok(await manager.post('/api/catalog/families', { key: 'td_link', title: 'Synthetic linked services' }));
    const a = await catalogItem('TL-SITE', { workflow: [{ key: 'brief', title: 'Site brief' }, { key: 'build', title: 'Build site' }] });
    v.SITE = a.versionId;
    await h.db.query(`update ops.catalog_items set source_id='FG-901' where id=$1`, [a.id]);
    v.SEO = (await catalogItem('TL-SEO', { workflow: ['Keyword research'] })).versionId;
    st.main = await plannedProject([v.SITE, v.SEO]);
    st.other = await plannedProject([v.SITE]);
    await h.db.query(`insert into ops.client_access (organization_id, membership_id, client_id, granted_by) values ($1,$2,$3,$4)`, [h.orgId, scopedStaff.membershipId, st.main.clientId, owner.membershipId]);
  }, 180_000);
  afterAll(async () => { await h?.close(); });

  it('task reads carry the catalog code from the plan provenance (project tasks and progress)', async () => {
    const rows = ok(await manager.get(`/api/tasks?projectId=${st.main.projectId}`)) as any[];
    const code = Object.fromEntries(rows.map((t) => [t.origin_ref, t.catalogCode]));
    expect(code).toEqual({ 'tl-site-brief': 'TL-SITE', 'tl-site-build': 'TL-SITE', 'tl-seo-s1': 'TL-SEO' });
    const pr = ok(await manager.get(`/api/projects/${st.main.projectId}/progress`));
    expect(Object.fromEntries(pr.tasks.map((t: any) => [t.key, t.catalogCode]))).toEqual(code);
    // A task that is not from a generated plan has no catalog code.
    ok(await manager.post(`/api/projects/${st.main.projectId}/tasks`, { title: 'Synthetic manual task' }), 'manual task');
    const manual = (ok(await manager.get(`/api/tasks?projectId=${st.main.projectId}`)) as any[]).find((t) => t.title === 'Synthetic manual task');
    expect(manual.catalogCode).toBeNull();
    st.manualTaskId = manual.id;
  });

  it('a generated task links to exactly one run, and the task count is unchanged', async () => {
    const pid = st.main.projectId;
    const brief = await taskByKey(pid, 'tl-site-brief');
    const tasksBefore = await count(`select count(*)::int n from ops.tasks where project_id=$1`, [pid]);
    const idem = key();
    const body = { mode: 'owner_manual', clientId: st.main.clientId, projectId: pid, taskId: brief.id, idempotencyKey: idem };
    const r = ok(await owner.post('/api/task-desk/TL-SITE/runs', body), 'linked run');
    expect(r.replayed).toBe(false);
    expect(r.run).toMatchObject({ task_id: brief.id, code: 'TL-SITE', project_id: pid, status: 'in_progress', task_status: 'in_progress' });
    // Replay returns the same run; a second run on the task is refused while one is open.
    expect(ok(await owner.post('/api/task-desk/TL-SITE/runs', body)).run.id).toBe(r.run.id);
    const again = await run(owner, 'TL-SITE', { mode: 'owner_manual', clientId: st.main.clientId, projectId: pid, taskId: brief.id });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('task_busy');
    expect(await count(`select count(*)::int n from ops.workflow_runs where task_id=$1`, [brief.id])).toBe(1);
    expect(await count(`select count(*)::int n from ops.tasks where project_id=$1`, [pid])).toBe(tasksBefore);
    expect(await count(`select count(*)::int n from ops.tasks where project_id=$1 and origin='workflow'`, [pid])).toBe(0);
    // A task still waiting for its prerequisite is linked but stays to do (DEV-141).
    const build = await taskByKey(pid, 'tl-site-build');
    const r2 = ok(await run(owner, 'TL-SITE', { mode: 'owner_manual', clientId: st.main.clientId, projectId: pid, taskId: build.id }), 'waiting task');
    expect(r2.run).toMatchObject({ task_id: build.id, task_status: 'todo' });
    expect(await count(`select count(*)::int n from ops.tasks where project_id=$1`, [pid])).toBe(tasksBefore);
    // A task outside any generated plan can still be linked to any workflow (as before).
    ok(await run(owner, 'TL-SEO', { mode: 'owner_manual', clientId: st.main.clientId, projectId: pid, taskId: st.manualTaskId }), 'manual task link');
  });

  it('a different catalog item than the task’s plan provenance is refused with 409, creating nothing', async () => {
    const pid = st.main.projectId;
    const seo = await taskByKey(pid, 'tl-seo-s1');
    const runs = await count(`select count(*)::int n from ops.workflow_runs`);
    const tasks = await count(`select count(*)::int n from ops.tasks`);
    const r = await run(owner, 'TL-SITE', { mode: 'owner_manual', clientId: st.main.clientId, projectId: pid, taskId: seo.id });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('catalog_mismatch');
    expect(r.body.error).toContain('TL-SEO');
    expect(await count(`select count(*)::int n from ops.workflow_runs`)).toBe(runs);
    expect(await count(`select count(*)::int n from ops.tasks`)).toBe(tasks);
    expect((await taskByKey(pid, 'tl-seo-s1')).version).toBe(seo.version);
  });

  it('another project’s task is refused (409 in scope, 404 out of scope)', async () => {
    const theirs = await taskByKey(st.other.projectId, 'tl-site-brief');
    const runs = await count(`select count(*)::int n from ops.workflow_runs`);
    const r = await run(owner, 'TL-SITE', { mode: 'owner_manual', clientId: st.main.clientId, projectId: st.main.projectId, taskId: theirs.id });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('task_project_mismatch');
    const m = await run(manager, 'TL-SITE', { mode: 'human_delegate', clientId: st.main.clientId, projectId: st.main.projectId, taskId: theirs.id, assignee: { kind: 'membership', id: scopedStaff.membershipId } });
    expect([404, 409]).toContain(m.status);
    expect(await count(`select count(*)::int n from ops.workflow_runs`)).toBe(runs);
    expect((await taskByKey(st.other.projectId, 'tl-site-brief')).version).toBe(theirs.version);
  });

  it('staff scoping: staff cannot start runs; task reads are scoped', async () => {
    const seo = await taskByKey(st.main.projectId, 'tl-seo-s1');
    for (const s of [scopedStaff, staff]) {
      const r = await run(s, 'TL-SEO', { mode: 'human_delegate', clientId: st.main.clientId, projectId: st.main.projectId, taskId: seo.id, assignee: { kind: 'membership', id: s.membershipId } });
      expect(r.status).toBe(403);
    }
    const mine = ok(await scopedStaff.get(`/api/tasks?projectId=${st.main.projectId}`)) as any[];
    expect(mine.find((t) => t.id === seo.id).catalogCode).toBe('TL-SEO');
    expect((await staff.get(`/api/tasks?projectId=${st.main.projectId}`)).status).toBe(404);
    expect((await scopedStaff.get(`/api/tasks?projectId=${st.other.projectId}`)).status).toBe(404);
    expect((ok(await staff.get('/api/tasks')) as any[]).some((t) => t.project_id === st.main.projectId)).toBe(false);
    expect(await count(`select count(*)::int n from ops.workflow_runs where task_id=$1`, [seo.id])).toBe(0);
  });

  // ── D-29 checkpoint ───────────────────────────────────────────────────
  /** A synthetic company with a diagnostic carrying `findings` findings,
   *  left as a draft, submitted, or approved. */
  const diagnostic = async (findings: number, stage: 'draft' | 'submitted' | 'approved', demo = false) => {
    const conv = await company();
    if (demo) {
      await h.db.query(`update ops.clients set is_demo=true where id=$1`, [conv.clientId]);
      await h.db.query(`update ops.engagements set is_demo=true where id=$1`, [conv.engagementId]);
    }
    ok(await manager.put(`/api/clients/${conv.clientId}/profile`, { basedOnVersion: null, businessName: `Link Co ${n}`, industryText: 'synthetic services', stageSituations: ['healthy_growth'] }), 'profile');
    const d = ok(await manager.post(`/api/engagements/${conv.engagementId}/diagnostics`, {}), 'diagnostic');
    for (let i = 0; i < findings; i += 1) ok(await manager.post(`/api/diagnostics/${d.id}/findings`, { dimension: 'web_presence', kind: 'problem', statement: `Synthetic finding ${i + 1}.`, evidenceLabel: 'verified' }), 'finding');
    if (stage !== 'draft') ok(await manager.post(`/api/diagnostics/${d.id}/submit`, {}), 'submit');
    if (stage === 'approved') await approve('diagnostic', d.id);
    return { ...conv, diagnosticId: d.id as string, name: `Link Co ${n}` };
  };
  const checkpoint = async (s: Session = owner) => ok(await s.get('/api/diagnostics/checkpoint'), 'checkpoint');
  /** Every row of every table in the ops schema, hashed per table (except
   *  sign-in sessions, whose last-seen time any request refreshes). */
  const snapshot = async () => {
    const tables = (await h.db.query(`select table_name from information_schema.tables where table_schema='ops' and table_type='BASE TABLE' and table_name <> 'sessions' order by table_name`)).rows.map((r: any) => r.table_name as string);
    const out: Record<string, string> = {};
    for (const t of tables) out[t] = (await h.db.query(`select count(*)::text || ':' || coalesce(md5(string_agg(x::text, '|' order by x::text)), '') as s from ops."${t}" x`)).rows[0].s;
    return out;
  };

  it('D-29: counts approved diagnostics for real companies only; reached flips at 5', async () => {
    expect(await checkpoint()).toMatchObject({ decision: 'D-29', policy: 'advisory', count: 0, threshold: 5, reached: false, evidence: [] });
    await diagnostic(2, 'approved', true); // practice company: not counted
    await diagnostic(1, 'submitted'); // not approved: not counted
    await diagnostic(1, 'draft'); // not approved: not counted
    expect((await checkpoint()).count).toBe(0);
    const real = [];
    for (let i = 0; i < 4; i += 1) real.push(await diagnostic(i + 1, 'approved'));
    // A proposal follows the first one.
    ok(await manager.post(`/api/engagements/${real[0].engagementId}/proposal-options`, { currency: 'usd', scope: 'Synthetic scope', paymentPlan: HALF, options: [{ name: 'Growth', lines: [{ catalogVersionId: v.SEO, quantity: 1 }] }] }), 'proposal');
    const four = await checkpoint();
    expect(four).toMatchObject({ count: 4, reached: false });
    expect(await checkpoint(manager)).toMatchObject({ count: 4, reached: false });
    st.real = real;
    st.four = four;
  });

  it('D-29: passing 5 changes no setting, row or config; the policy stays advisory', async () => {
    const cfgBefore = JSON.stringify(h.cfg);
    const orgsBefore = (await h.db.query(`select * from ops.organizations order by id`)).rows;
    const auditBefore = (await h.db.query(`select id from ops.audit_events`)).rows.map((r: any) => r.id as string);
    const fifth = await diagnostic(3, 'approved');
    const five = await checkpoint();
    expect(five).toMatchObject({ count: 5, threshold: 5, reached: true, policy: 'advisory' });
    const ev = Object.fromEntries(five.evidence.map((e: any) => [e.client, e]));
    expect(Object.keys(ev).sort()).toEqual([...st.real.map((r: any) => r.name), fifth.name].sort());
    expect(ev[st.real[0].name]).toMatchObject({ findings: 1, proposalFollowed: true, projectFollowed: false });
    expect(ev[st.real[3].name]).toMatchObject({ findings: 4, proposalFollowed: false });
    expect(ev[fifth.name].approvedAt).toBeTruthy();
    // Approving the fifth wrote only the diagnostic's own audit rows; nothing about a policy or setting.
    const actions = (await h.db.query(`select action from ops.audit_events where not (id = any($1::uuid[]))`, [auditBefore])).rows.map((r: any) => r.action as string);
    expect(actions).toContain('diagnostic.approve');
    expect(actions.filter((a) => /policy|setting|config|flag|require/i.test(a))).toEqual([]);
    expect((await h.db.query(`select * from ops.organizations order by id`)).rows).toEqual(orgsBefore);
    expect(JSON.stringify(h.cfg)).toBe(cfgBefore);
    // Reading the checkpoint once reached changes nothing anywhere in the database.
    const before = await snapshot();
    await checkpoint();
    await checkpoint(manager);
    expect(await snapshot()).toEqual(before);
    // Still advisory: a proposal for an engagement with no diagnostic is accepted.
    const bare = await company();
    expect(ok(await manager.get(`/api/engagements/${bare.engagementId}/diagnostic-readiness`))).toEqual({ diagnostic: 'none' });
    expect((await manager.post(`/api/engagements/${bare.engagementId}/proposal-options`, { currency: 'usd', scope: 'Synthetic scope', paymentPlan: HALF, options: [{ name: 'Growth', lines: [{ catalogVersionId: v.SEO, quantity: 1 }] }] })).status).toBe(200);
  });

  it('D-29: staff and client get 403', async () => {
    const client = await h.user('portal@tdlink.example', 'client', { clientId: st.main.clientId });
    expect((await staff.get('/api/diagnostics/checkpoint')).status).toBe(403);
    expect((await scopedStaff.get('/api/diagnostics/checkpoint')).status).toBe(403);
    expect((await client.get('/api/diagnostics/checkpoint')).status).toBe(403);
  });
});
