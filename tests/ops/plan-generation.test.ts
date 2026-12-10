import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';
import { computeHealth, expandTemplate, findCycle, type TemplateService } from '../../server/ops/plan-generation';

// DEV-140 (plans generated from the accepted option's services) and DEV-141
// (dependencies, blocked reasons, gates, progress and health). Synthetic
// catalog items, companies and diagnostics only; no provider is called.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const HALF = [{ label: 'Deposit', percent: 50, dueDays: 0 }, { label: 'Balance', percent: 50, dueDays: 30 }];
const DAY = 86_400_000;

const svc = (code: string, over: Partial<TemplateService> = {}): TemplateService => ({
  code, name: `Synthetic ${code}`, sourceId: null, catalogItemId: `i-${code}`, catalogVersionId: `v-${code}`, catalogVersion: 1, workflow: [], manualInstructions: [],
  dependencies: [], prerequisites: [], agentRoles: [], executionModes: ['owner_manual', 'human_delegate'], approvalRequirements: [], ...over,
});

describe('template expansion (pure)', () => {
  it('string steps chain; object steps name dependencies; prerequisites link items', () => {
    const ex = expandTemplate([
      svc('A-1', { workflow: [{ key: 'x', title: 'X', role: 'manager', capabilities: ['cap_x'] }, { key: 'y', title: 'Y', dependsOn: [] }, { key: 'z', title: 'Z', dependsOn: ['x', 'y'] }] }),
      svc('B-1', { workflow: ['One', 'Two'], dependencies: ['A-1'], agentRoles: ['seo_analyst'], executionModes: ['ai_agent'] }),
      svc('C-1', { prerequisites: ['FG-9'], approvalRequirements: ['Owner signs off'] }),
      svc('D-1', { sourceId: 'FG-9' }),
    ], [], new Date('2027-01-01T00:00:00Z'));
    const deps = Object.fromEntries(ex.items.map((i) => [i.key, i.dependsOn]));
    expect(deps).toEqual({
      'a-1-x': [], 'a-1-y': [], 'a-1-z': ['a-1-x', 'a-1-y'], 'b-1-s1': ['a-1-z'], 'b-1-s2': ['b-1-s1'], 'c-1-deliver': ['d-1-deliver'], 'd-1-deliver': [],
    });
    expect(ex.items.find((i) => i.key === 'a-1-x')).toMatchObject({ role: 'manager', capabilities: ['cap_x'], catalogCode: 'A-1' });
    expect(ex.items.find((i) => i.key === 'b-1-s1')).toMatchObject({ role: 'seo_analyst', capabilities: ['seo_analyst'] });
    expect(ex.items.find((i) => i.key === 'c-1-deliver')).toMatchObject({ role: 'staff', gate: ['Owner signs off'] });
    expect(ex.milestones.map((m) => [m.key, m.items])).toEqual([['a-1', ['a-1-x', 'a-1-y', 'a-1-z']], ['b-1', ['b-1-s1', 'b-1-s2']], ['c-1', ['c-1-deliver']], ['d-1', ['d-1-deliver']]]);
  });

  it('a cross-item cycle is rejected with its path; unknown steps are refused', () => {
    let err: any;
    try { expandTemplate([svc('A-1', { dependencies: ['B-1'] }), svc('B-1', { dependencies: ['A-1'] })], [], new Date()); } catch (e) { err = e; }
    expect(err).toMatchObject({ status: 422, code: 'dependency_cycle', details: { cycle: ['a-1-deliver', 'b-1-deliver', 'a-1-deliver'] } });
    expect(err.message).toContain('Deliver Synthetic A-1 → Deliver Synthetic B-1 → Deliver Synthetic A-1');
    expect(() => expandTemplate([svc('A-1', { workflow: [{ key: 'x', title: 'X', dependsOn: ['nope'] }] })], [], new Date())).toThrow(/not a step/);
    expect(findCycle([{ key: 'a', dependsOn: ['b'] }, { key: 'b', dependsOn: [] }])).toBeNull();
  });

  it('health: on track, at risk (overdue or blocked) and off track (> 7 days overdue), citing items', () => {
    const now = new Date('2027-02-01T00:00:00Z');
    const t = (id: string, status: string, due: number | null, waitingFor: Array<{ id: string; title: string }> = []) =>
      ({ id, title: `Task ${id}`, status, due_at: due === null ? null : new Date(now.getTime() + due * DAY), waitingFor });
    expect(computeHealth([t('1', 'todo', 3), t('2', 'done', -30)], now)).toEqual({ status: 'on_track', reasons: [] });
    const risk = computeHealth([t('1', 'todo', -2), t('2', 'blocked', null, [{ id: '9', title: 'Task 9' }])], now);
    expect(risk.status).toBe('at_risk');
    expect(risk.reasons.map((r) => [r.kind, r.taskId, r.message])).toEqual([
      ['overdue', '1', '“Task 1” is 2 days overdue.'], ['blocked', '2', '“Task 2” is blocked, waiting for “Task 9”.'],
    ]);
    expect(computeHealth([t('1', 'in_progress', -8)], now).status).toBe('off_track');
    // Owner decision: 7 days overdue = off track; 6 days is at risk.
    expect(computeHealth([t('1', 'in_progress', -7)], now).status).toBe('off_track');
    expect(computeHealth([t('1', 'in_progress', -6)], now).status).toBe('at_risk');
    expect(computeHealth([t('1', 'blocked', -1)], now).status).toBe('off_track');
  });
});

describeDb('plan generation, dependencies and health (DEV-140, DEV-141)', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let scopedStaff: Session;
  const v: Record<string, string> = {};
  const st: Record<string, any> = {};

  const approvalFor = async (kind: string, subjectId: string) => {
    const list = ok(await owner.get('/api/approvals')) as Array<{ id: string; kind: string; subject_id: string; subject_hash: string }>;
    return list.find((a) => a.kind === kind && a.subject_id === subjectId)!;
  };
  const approve = async (kind: string, subjectId: string) => {
    const a = await approvalFor(kind, subjectId);
    return ok(await owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash, reason: null }), `approve ${kind}`);
  };
  const catalogItem = async (code: string, content: Record<string, unknown>) => {
    const r = ok(await manager.post('/api/catalog/items', { code, name: `Synthetic ${code}`, familyKey: 'plan_gen', phase: 'synthetic', complexity: 'basic', unit: 'flat', content: { description: 'Synthetic fixture', priceMinMinor: 10_000, priceMaxMinor: 10_000, ...content } }), `item ${code}`);
    ok(await manager.post(`/api/catalog/versions/${r.versionId}/submit`, {}), `submit ${code}`);
    expect((await approve('catalog_version', r.versionId)).status).toBe('approved');
    return r as { id: string; versionId: string };
  };
  let n = 0;
  /** A synthetic company whose client accepted `lines` (or nothing), with a project row. */
  const projectWith = async (lines: string[] | null, roadmap?: (diagId: string, recId: string) => Promise<void>) => {
    n += 1;
    const lead = ok(await manager.post('/api/leads', { businessName: `Plan Co ${n}`, contactName: `Pat ${n}`, contactEmail: `pat${n}@plan${n}.example` }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    if (roadmap) {
      ok(await manager.put(`/api/clients/${conv.clientId}/profile`, { basedOnVersion: null, businessName: `Plan Co ${n}`, industryText: 'synthetic services', stageSituations: ['healthy_growth'] }));
      const d = ok(await manager.post(`/api/engagements/${conv.engagementId}/diagnostics`, {}));
      const f = ok(await manager.post(`/api/diagnostics/${d.id}/findings`, { dimension: 'web_presence', kind: 'problem', statement: 'Synthetic: thin site.', evidenceLabel: 'verified' }));
      const rec = ok(await manager.post(`/api/diagnostics/${d.id}/recommendations`, { findingIds: [f.id], itemKind: 'service', itemCode: 'PG-SITE', title: 'Synthetic rebuild', decision: 'recommended', rationale: 'Synthetic' }));
      await roadmap(d.id, rec.id);
      ok(await manager.post(`/api/diagnostics/${d.id}/submit`, {}), 'submit diagnostic');
      await approve('diagnostic', d.id);
    }
    if (lines) {
      const p = ok(await manager.post(`/api/engagements/${conv.engagementId}/proposal-options`, { currency: 'usd', scope: 'Synthetic scope', paymentPlan: HALF, options: [{ name: 'Growth', lines: lines.map((id) => ({ catalogVersionId: id, quantity: 1 })) }] }), 'proposal');
      ok(await manager.post(`/api/proposals/${p.id}/submit`, {}), 'submit proposal');
      await approve('proposal', p.id);
      const hash = (await h.db.query(`select content_hash from ops.proposal_versions where id=$1`, [p.id])).rows[0].content_hash;
      ok(await manager.post(`/api/proposals/${p.id}/record-acceptance`, { contentHash: hash, contactId: conv.contactId, option: 'option-1' }), 'accept');
    }
    const projectId = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,$4,$5) returning id`,
      [h.orgId, conv.clientId, conv.engagementId, `Plan Co ${n} project`, owner.membershipId])).rows[0].id as string;
    return { projectId, clientId: conv.clientId as string, engagementId: conv.engagementId as string };
  };
  const milestones = async (planId: string) => (await h.db.query(`select key, title, depends_on, due_at from ops.plan_milestones where plan_version_id=$1 order by key`, [planId])).rows;
  const tasksOf = async (projectId: string) => (await h.db.query(`select id, title, origin_ref, status, version, description, due_at from ops.tasks where project_id=$1 order by origin_ref`, [projectId])).rows;
  const approvePlan = async (planId: string) => {
    ok(await manager.post(`/api/plans/${planId}/submit`, {}), 'submit plan');
    return approve('plan', planId);
  };

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@plangen.test', 'owner');
    manager = await h.user('manager@plangen.test', 'manager');
    staff = await h.user('staff@plangen.test', 'staff');
    scopedStaff = await h.user('scoped@plangen.test', 'staff');
    await owner.stepUp();
    ok(await manager.post('/api/catalog/families', { key: 'plan_gen', title: 'Synthetic plan services' }));
    const site = await catalogItem('PG-SITE', { workflow: [
      { key: 'brief', title: 'Site brief', role: 'manager', capabilities: ['discovery_interview'] },
      { key: 'design', title: 'Design pages', role: 'staff', capabilities: ['web_design'] },
      { key: 'build', title: 'Build site', dependsOn: ['design'], role: 'web_builder', capabilities: ['web_build', 'copywriting'] },
    ] });
    v.SITE = site.versionId;
    // The source FG id is set by the field-guide importer, outside the approved hash.
    await h.db.query(`update ops.catalog_items set source_id='FG-140' where id=$1`, [site.id]);
    v.SEO = (await catalogItem('PG-SEO', { workflow: ['Keyword research', 'On-page fixes'], dependencies: ['PG-SITE'], agentRoles: ['seo_analyst'], executionModes: ['owner_manual', 'human_delegate', 'ai_agent'], approvalRequirements: ['Owner reviews the keyword list'] })).versionId;
    v.CYC = (await catalogItem('PG-CYC', { workflow: [{ key: 'a', title: 'Step A', dependsOn: ['b'] }, { key: 'b', title: 'Step B', dependsOn: ['a'] }] })).versionId;
  }, 120_000);
  afterAll(async () => { await h?.close(); });

  it('the generated plan equals the template expansion of the accepted option plus the roadmap', async () => {
    const p = await projectWith([v.SITE, v.SEO], async (diagId, recId) => {
      const r30 = ok(await manager.post(`/api/diagnostics/${diagId}/roadmap`, { windowDays: 30, title: 'Launch booking page', recommendationId: recId })).id;
      ok(await manager.post(`/api/diagnostics/${diagId}/roadmap`, { windowDays: 60, title: 'Turn on reminders', dependsOn: [r30] }));
    });
    st.main = p;
    const g = ok(await manager.post(`/api/projects/${p.projectId}/plan/generate`, {}), 'generate');
    expect(g).toMatchObject({ version: 1, status: 'draft', replayed: false, tasks: 7 });
    st.planId = g.id;
    const rows = await milestones(g.id);
    expect(rows.map((r: any) => [r.key, r.title, [...r.depends_on].sort()])).toEqual([
      ['pg-seo-s1', 'Keyword research', ['pg-site-build']],
      ['pg-seo-s2', 'On-page fixes', ['pg-seo-s1']],
      ['pg-site-brief', 'Site brief', []],
      ['pg-site-build', 'Build site', ['pg-site-design']],
      ['pg-site-design', 'Design pages', ['pg-site-brief']],
      ['roadmap-30-1', 'Launch booking page', ['pg-site-build']],
      ['roadmap-60-1', 'Turn on reminders', ['roadmap-30-1']],
    ]);
    // Exactly the pure expansion of the same sources.
    const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
    const pv = (await h.db.query(`select provenance, status from ops.plan_versions where id=$1`, [g.id])).rows[0];
    expect(pv.status).toBe('draft');
    const sources = (await h.db.query(`select v.id, v.version, v.item_id, v.workflow, v.manual_instructions, v.dependencies, v.prerequisites, v.agent_roles, v.execution_modes, v.approval_requirements, i.code, i.name, i.source_id
        from ops.catalog_item_versions v join ops.catalog_items i on i.id=v.item_id where v.id = any($1::uuid[])`, [[v.SITE, v.SEO]])).rows;
    const services = [v.SITE, v.SEO].map((id) => sources.find((s: any) => s.id === id)).map((r: any) => ({
      code: r.code, name: r.name, sourceId: r.source_id, catalogItemId: r.item_id, catalogVersionId: r.id, catalogVersion: r.version, workflow: r.workflow, manualInstructions: r.manual_instructions,
      dependencies: r.dependencies, prerequisites: r.prerequisites, agentRoles: r.agent_roles, executionModes: r.execution_modes, approvalRequirements: r.approval_requirements,
    }));
    const rm = (await h.db.query(`select r.id, r.window_days, r.title, r.depends_on, rec.item_code, r.sort from ops.diagnostic_roadmap_items r left join ops.diagnostic_recommendations rec on rec.id=r.recommendation_id join ops.diagnostics d on d.id=r.diagnostic_id where d.engagement_id=$1`, [p.engagementId])).rows
      .map((r: any) => ({ id: r.id, windowDays: r.window_days, title: r.title, dependsOn: r.depends_on, itemCode: r.item_code, sort: r.sort }));
    const ex = expandTemplate(services, rm, today);
    expect(Object.values(pv.provenance.generated.items)).toEqual(expect.arrayContaining(ex.items));
    expect(Object.keys(pv.provenance.generated.items).sort()).toEqual(ex.items.map((i) => i.key).sort());
    expect(rows.find((r: any) => r.key === 'roadmap-30-1').due_at.toISOString()).toBe(new Date(today.getTime() + 30 * DAY).toISOString());
    // Generating again with nothing changed returns the same draft.
    expect(ok(await manager.post(`/api/projects/${p.projectId}/plan/generate`, {}))).toMatchObject({ id: g.id, replayed: true });
    // Nothing becomes a task before the owner approves.
    expect(await tasksOf(p.projectId)).toEqual([]);
  });

  it('approval creates the tasks exactly once (concurrent and repeated decisions, and a re-approved revision)', async () => {
    const p = st.main;
    ok(await manager.post(`/api/plans/${st.planId}/submit`, {}), 'submit');
    const a = await approvalFor('plan', st.planId);
    const both = await Promise.all([1, 2].map(() => owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash, reason: null })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash, reason: null })).status).toBe(409);
    const tasks = await tasksOf(p.projectId);
    expect(tasks.map((t: any) => t.origin_ref)).toEqual(['pg-seo-s1', 'pg-seo-s2', 'pg-site-brief', 'pg-site-build', 'pg-site-design', 'roadmap-30-1', 'roadmap-60-1']);
    const deps = (await h.db.query(`select count(*)::int n from ops.task_dependencies where project_id=$1`, [p.projectId])).rows[0].n;
    expect(deps).toBe(6);
    // A later revision with the same keys (the existing editor) adds no tasks.
    const plan = ok(await manager.get(`/api/projects/${p.projectId}/plan`));
    const latest = plan.versions[0];
    const rev = ok(await manager.post(`/api/projects/${p.projectId}/plan`, { basedOnVersion: latest.version, objectives: [], baseline: {}, targets: [], strategy: 'Same', priorities: [], deliverables: [],
      milestones: latest.milestones.map((m: any) => ({ key: m.key, title: m.title, dueAt: m.due_at, dependsOn: m.depends_on })), changeSummary: 'same keys' }));
    await approvePlan(rev.id);
    expect((await tasksOf(p.projectId)).length).toBe(7);
    expect((await h.db.query(`select count(*)::int n from ops.task_dependencies where project_id=$1`, [p.projectId])).rows[0].n).toBe(6);
  });

  it('each task carries its role, capabilities, catalog code and source FG id', async () => {
    const tasks = await tasksOf(st.main.projectId);
    const build = tasks.find((t: any) => t.origin_ref === 'pg-site-build');
    expect(build.description).toContain('Role: web_builder. Capabilities: web_build, copywriting.');
    expect(build.description).toContain('Catalog item: PG-SITE (FG-140).');
    expect(tasks.find((t: any) => t.origin_ref === 'pg-seo-s1').description).toContain('Approval needed: Owner reviews the keyword list');
    const pr = ok(await manager.get(`/api/projects/${st.main.projectId}/progress`));
    const by = (k: string) => pr.tasks.find((t: any) => t.key === k);
    expect(by('pg-site-build')).toMatchObject({ role: 'web_builder', capabilities: ['web_build', 'copywriting'], catalogCode: 'PG-SITE', sourceId: 'FG-140', milestone: 'pg-site' });
    expect(by('pg-site-brief')).toMatchObject({ role: 'manager', capabilities: ['discovery_interview'] });
    expect(by('pg-seo-s2')).toMatchObject({ role: 'seo_analyst', capabilities: ['seo_analyst'], catalogCode: 'PG-SEO', sourceId: null });
    expect(by('roadmap-30-1')).toMatchObject({ role: 'manager', catalogCode: null });
    // Gates (approvals) appear on the timeline.
    expect(pr.timeline.filter((x: any) => x.kind === 'gate').map((x: any) => [x.title, x.status])).toEqual([['Plan revision 1', 'approved'], ['Plan revision 2', 'approved']]);
    expect(pr.timeline.some((x: any) => x.kind === 'task_gate' && x.title.includes('Owner reviews the keyword list'))).toBe(true);
  });

  it('starting a task with an unmet prerequisite is refused, naming the prerequisite', async () => {
    const tasks = await tasksOf(st.main.projectId);
    const design = tasks.find((t: any) => t.origin_ref === 'pg-site-design');
    const r = await manager.post(`/api/tasks/${design.id}/move`, { status: 'in_progress', expectedVersion: design.version });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('prerequisites');
    expect(r.body.error).toContain('waiting for “Site brief”');
    const pr = ok(await manager.get(`/api/projects/${st.main.projectId}/progress`));
    expect(pr.tasks.find((t: any) => t.key === 'pg-site-design')).toMatchObject({ blocked: true, waitingFor: [{ title: 'Site brief', status: 'todo' }] });
    expect((await h.db.query(`select status from ops.tasks where id=$1`, [design.id])).rows[0].status).toBe('todo');
  });

  it('milestone and project progress equal the computation from the task rows', async () => {
    const pid = st.main.projectId;
    const move = async (key: string, status: string) => {
      const t = (await tasksOf(pid)).find((x: any) => x.origin_ref === key);
      ok(await manager.post(`/api/tasks/${t.id}/move`, { status, expectedVersion: t.version }), `${key} → ${status}`);
    };
    await move('pg-site-brief', 'done');
    await move('pg-site-design', 'in_progress');
    await move('pg-site-design', 'done');
    await move('roadmap-60-1', 'cancelled');
    const pr = ok(await manager.get(`/api/projects/${pid}/progress`));
    const rows = await tasksOf(pid);
    const counted = rows.filter((t: any) => t.status !== 'cancelled');
    const done = counted.filter((t: any) => t.status === 'done').length;
    expect(pr.progress).toEqual({ total: counted.length, done, percent: Math.round((done / counted.length) * 100) });
    expect(pr.progress).toEqual({ total: 6, done: 2, percent: 33 });
    expect(pr.milestones.map((m: any) => [m.key, m.done, m.total, m.progress])).toEqual([
      ['pg-site', 2, 3, 67], ['pg-seo', 0, 2, 0], ['roadmap-30', 0, 1, 0], ['roadmap-60', 0, 0, 0],
    ]);
    expect(pr.tasks.find((t: any) => t.key === 'pg-site-build')).toMatchObject({ blocked: false, waitingFor: [] });
  });

  it('a dependency cycle is rejected with its path and nothing is stored', async () => {
    const p = await projectWith([v.CYC]);
    const r = await manager.post(`/api/projects/${p.projectId}/plan/generate`, {});
    expect(r.status).toBe(422);
    expect(r.body.code).toBe('dependency_cycle');
    expect(r.body.details.cycle).toEqual(['pg-cyc-a', 'pg-cyc-b', 'pg-cyc-a']);
    expect(r.body.error).toContain('Step A → Step B → Step A');
    expect((await h.db.query(`select count(*)::int n from ops.plan_versions where project_id=$1`, [p.projectId])).rows[0].n).toBe(0);
  });

  it('generating without an accepted option is refused', async () => {
    const p = await projectWith(null);
    const r = await manager.post(`/api/projects/${p.projectId}/plan/generate`, {});
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('no_accepted_option');
    expect((await h.db.query(`select count(*)::int n from ops.plan_versions where project_id=$1`, [p.projectId])).rows[0].n).toBe(0);
  });

  it('owner and manager only: scoped staff and clients get 403; unscoped staff and another organization get 404', async () => {
    const p = await projectWith([v.SITE]);
    await h.db.query(`insert into ops.client_access (organization_id, membership_id, client_id, granted_by) values ($1,$2,$3,$4)`, [h.orgId, scopedStaff.membershipId, p.clientId, owner.membershipId]);
    const client = await h.user(`portal${n}@plan.example`, 'client', { clientId: p.clientId });
    const foreignManager = await h.user('manager@other-plangen.example', 'manager', { orgId: h.org2Id });
    const gen = (s: Session) => s.post(`/api/projects/${p.projectId}/plan/generate`, {});
    expect((await gen(scopedStaff)).status).toBe(403);
    expect((await gen(client)).status).toBe(403);
    expect((await gen(staff)).status).toBe(404);
    expect((await gen(foreignManager)).status).toBe(404);
    expect((await foreignManager.get(`/api/projects/${p.projectId}/progress`)).status).toBe(404);
    expect((await staff.get(`/api/projects/${p.projectId}/progress`)).status).toBe(404);
    expect(ok(await scopedStaff.get(`/api/projects/${p.projectId}/progress`)).canGenerate).toBe(false);
    expect((await h.db.query(`select count(*)::int n from ops.plan_versions where project_id=$1`, [p.projectId])).rows[0].n).toBe(0);
    expect(ok(await owner.post(`/api/projects/${p.projectId}/plan/generate`, {})).tasks).toBe(3);
  });

  // Last: the fake clock only moves forward (owner step-ups expire with it).
  it('health reasons cite the overdue and blocked items (fake clock)', async () => {
    const pid = st.main.projectId;
    expect(ok(await manager.get(`/api/projects/${pid}/progress`)).health).toEqual({ status: 'on_track', reasons: [] });
    h.clock.advance(33 * DAY);
    const risk = ok(await manager.get(`/api/projects/${pid}/progress`)).health;
    expect(risk.status).toBe('at_risk');
    expect(risk.reasons).toHaveLength(1);
    expect(risk.reasons[0]).toMatchObject({ kind: 'overdue', title: 'Launch booking page' });
    expect(risk.reasons[0].message).toMatch(/^“Launch booking page” is [23] days overdue\.$/);
    const build = (await tasksOf(pid)).find((t: any) => t.origin_ref === 'pg-site-build');
    ok(await manager.post(`/api/tasks/${build.id}/move`, { status: 'blocked', expectedVersion: build.version }));
    const blocked = ok(await manager.get(`/api/projects/${pid}/progress`)).health;
    expect(blocked.reasons.map((r: any) => [r.kind, r.title])).toEqual([['overdue', 'Launch booking page'], ['blocked', 'Build site']]);
    h.clock.advance(7 * DAY);
    const off = ok(await manager.get(`/api/projects/${pid}/progress`)).health;
    expect(off.status).toBe('off_track');
    expect(off.reasons.find((r: any) => r.kind === 'overdue').daysOverdue).toBeGreaterThan(7);
  });
});
