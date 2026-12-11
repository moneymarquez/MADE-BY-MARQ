import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, key, type Harness, type Session } from './harness';
import type { Ctx, Role } from '../../server/ops/context';
import { generate } from '../../server/ops/questionnaire-generation';
import { diffLines, diffPlans, draftPlan } from '../../server/ops/business-plan-generation';
import { classify } from '../../server/ops/registry-facts';
import { descriptionSteps } from '../../server/ops/task-guide';
import type { EvidenceSet } from '../../server/ops/onboarding-evidence';
import { seedConnectorCatalog, storeInstallationCredential } from '../../server/ops/connectors';

// Workstream H (run 2): evidence-based questionnaire generation, business
// plan generation / approval / diff, Explain and Guided Mode, owner
// authorization verification with dependency resumption, and registry
// facts. Synthetic fixtures only; no provider or model is live.

type R = { status: number; body: any };
const ok = (r: R, what = '') => { if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

const SET = (over: Partial<EvidenceSet> = {}): EvidenceSet => ({
  clientName: 'Synthetic Bakery', services: [], scopeKnown: false, proposal: null, answers: {}, industry: 'bakery',
  evidence: [
    { source: 'discovery', ref: 'discovery:d1', text: 'They have no website and take orders by phone; missed calls are a problem.', topic: 'discussed' },
    { source: 'discovery', ref: 'discovery:d2', text: 'Loved the clean look of a competitor site with big photos.', topic: 'liked' },
    { source: 'discovery', ref: 'discovery:d3', text: 'Wants 20 more catering leads a month.', topic: 'goal' },
    { source: 'lie_finding', ref: 'lie_finding:f1', text: 'book a tasting: no online booking found', topic: 'book a tasting' },
  ],
  ...over,
});

describe('H pure rules', () => {
  it('the questionnaire comes from evidence: signals, ordered modules and provenance, deterministic', () => {
    const g = generate(SET());
    const keys = g.questions.map((q) => q.key);
    expect(keys[0]).toBe('bizName');
    expect(keys[keys.length - 1]).toBe('contact');
    // Tailored modules sit right after the section they extend.
    expect(keys.indexOf('tWebsiteNone')).toBeGreaterThan(keys.indexOf('hours'));
    expect(keys.indexOf('tWebsiteNone')).toBeLessThan(keys.indexOf('vision'));
    expect(keys.indexOf('tGoalFirst')).toBeGreaterThan(keys.indexOf('vision'));
    expect(keys).toEqual(expect.arrayContaining(['tLikedWhy', 'tBookingHow', 'tOpsRepeat', 'tFinding1']));
    // Provenance names the exact evidence; nothing internal is in the questions.
    expect(g.provenance.tWebsiteNone!.map((p) => p.ref)).toContain('discovery:d1');
    expect(g.provenance.tFinding1).toEqual([{ source: 'lie_finding', ref: 'lie_finding:f1', excerpt: 'book a tasting: no online booking found' }]);
    expect(JSON.stringify(g.questions)).not.toMatch(/discovery:|lie_finding|competitor/);
    for (const q of g.questions.filter((x) => x.type === 'choice' && x.key.startsWith('t'))) expect(q.options).toContain('Not sure');
    expect(generate(SET())).toEqual(g);
    // Scope known: sections for services not in scope are left out, with the reason.
    const scoped = generate(SET({ scopeKnown: true, services: [{ code: 'X-1', name: 'Website', department: 'design' }], proposal: { id: 'p', version: 1, status: 'draft', scope: 's', accepted: false } }));
    expect(scoped.modules.find((m) => m.title === 'Marketing today')).toMatchObject({ included: false });
    expect(scoped.modules.find((m) => m.title === 'Brand and design')).toMatchObject({ included: true });
    expect(scoped.questions.some((q) => q.key === 'social')).toBe(false);
    expect(scoped.inputsHash).not.toBe(g.inputsHash);
  });

  it('the business plan draft uses records only: empty stays empty, baselines say Not recorded, targets are not promises', () => {
    const d = draftPlan(SET());
    expect(d.sections.costs).toBe('');
    expect(d.sections.offers).toBe('');
    expect(d.objectives).toHaveLength(1);
    expect(d.objectives[0]).toMatchObject({ measure: 'Qualified inquiries per month (CRM)', baseline: 'Not recorded', target: null, refs: ['discovery:d3'] });
    expect(d.provenance.visual_concepts).toEqual(['discovery:d2']);
    expect(d.milestones).toEqual([]);
    const s = draftPlan(SET({ answers: { avgTicket: '14', cogs: '5', dailyCustomers: '60' }, evidence: [...SET().evidence, { source: 'questionnaire', ref: 'qs:1:avgTicket', text: '14', key: 'avgTicket' }, { source: 'questionnaire', ref: 'qs:1:cogs', text: '5', key: 'cogs' }],
      services: [{ code: 'D-1', name: 'Website', department: 'design' }, { code: 'M-1', name: 'Ads', department: 'marketing' }], scopeKnown: true, proposal: { id: 'p', version: 2, status: 'accepted', scope: 'Website and ads', accepted: true } }));
    expect(s.sections.offers).toMatch(/Modeled, not a measurement: about \$9\.00 gross margin/);
    expect(s.departments).toEqual(['design', 'marketing']);
    expect(s.milestones.map((m) => [m.key, m.window, m.dependsOn])).toEqual([['ms-design', 'Target days 1–2', []], ['ms-marketing', 'Target days 1–7', ['ms-design']]]);
    expect(s.sections.timeline).toMatch(/Targets, not promises/);
  });

  it('diffs versions line by line and by structure', () => {
    expect(diffLines('a\nb\nc', 'a\nc\nd')).toEqual([{ op: 'same', text: 'a' }, { op: 'del', text: 'b' }, { op: 'same', text: 'c' }, { op: 'add', text: 'd' }]);
    const d = diffPlans({ sections: { identity: 'x' }, objectives: [], milestones: [], departments: ['design'] } as any, { sections: { identity: 'x', market: 'new' }, objectives: [{ key: 'o1' } as any], milestones: [], departments: ['seo'] } as any);
    expect(d.sections.find((s) => s.key === 'market')!.state).toBe('added');
    expect(d.objectives.map((o) => o.state)).toEqual(['added']);
    expect(d.departments).toEqual({ added: ['seo'], removed: ['design'] });
    expect(d.changed).toBe(1);
  });

  it('registry classification stays conditional until every core fact is verified', () => {
    expect(classify([]).classification).toBe('conditional_until_verified');
    const core = ['api_docs', 'auth', 'scopes', 'limits', 'pricing', 'terms', 'owner_only_steps', 'manual_fallback'];
    expect(classify(core.map((f) => ({ fact: f, verified_at: new Date() }))).classification).toBe('verified');
    expect(classify(core.map((f, i) => ({ fact: f, verified_at: i ? new Date() : null }))).missing).toEqual(['api_docs']);
  });

  it('task description steps drop the lines the Task Desk adds', () => {
    expect(descriptionSteps('Workflow FG-001 (Task Desk).\n1. Do this\n- Then that\nCompletion evidence: x')).toEqual(['Do this', 'Then that']);
  });
});

describeDb('H: generation, guided mode, authorizations, registry', () => {
  let h: Harness;
  let owner: Session, manager: Session, staff: Session, otherOwner: Session;
  const v: Record<string, any> = {};
  const audits = async (action: string, outcome = 'succeeded') => (await h.db.query(`select actor_id, subject_id, metadata from ops.audit_events where action=$1 and outcome=$2 order by occurred_at, id`, [action, outcome])).rows;
  const ctxFor = (s: Session, role: Role): Ctx => ({
    db: h.db, cfg: h.cfg, providers: h.providers, correlationId: 'ws-h-test', now: () => new Date(),
    principal: { kind: 'user', userId: s.userId, email: s.email, sessionId: 'test', aal: 'aal2', steppedUpAt: null, membership: { id: s.membershipId, organizationId: h.orgId, role, status: 'active', clientId: null, email: s.email, displayName: null } },
  });
  const approveKind = async (kind: string, subjectId: string) => {
    const a = (ok(await owner.get('/api/approvals')) as any[]).find((x) => x.kind === kind && x.subject_id === subjectId);
    return ok(await owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash }), 'decide');
  };

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@h.test', 'owner');
    manager = await h.user('manager@h.test', 'manager');
    staff = await h.user('staff@h.test', 'staff');
    otherOwner = await h.user('owner@other-h.test', 'owner', { orgId: h.org2Id });
    await owner.stepUp();
    // A profile with discovery notes and a proposal naming a design service.
    const lead = ok(await manager.post('/api/leads', { businessName: 'Harbor Bakery', contactName: 'Sam Lee', contactEmail: 'sam@harbor-bakery.example' }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    v.eng = conv.engagementId; v.client = conv.clientId; v.contact = conv.contactId;
    for (const [topic, body] of [['discussed', 'No website yet; most orders come by phone and missed calls hurt.'], ['liked', 'Liked a competitor with big product photos.'], ['goal', 'Wants 20 more catering leads every month.'], ['concern', 'Worried about the cost of ads.']]) {
      ok(await manager.post(`/api/onboarding/profiles/${v.eng}/discovery`, { topic, body }), 'discovery');
    }
    ok(await manager.post('/api/catalog/families', { key: 'h_design', title: 'Design studio' }));
    const item = ok(await manager.post('/api/catalog/items', { code: 'H-WEB', name: 'Website build', familyKey: 'h_design', phase: 'synthetic', complexity: 'basic', unit: 'flat', content: { description: 'Synthetic fixture', priceMinMinor: 100_000, priceMaxMinor: 100_000 } }));
    ok(await manager.post(`/api/catalog/versions/${item.versionId}/submit`, {}));
    await approveKind('catalog_version', item.versionId);
    ok(await manager.post(`/api/engagements/${v.eng}/proposal-options`, { currency: 'usd', scope: 'A new website', paymentPlan: [{ label: 'Deposit', percent: 100, dueDays: 0 }], options: [{ name: 'Essential', lines: [{ catalogVersionId: item.versionId, quantity: 1 }] }] }), 'proposal');
  }, 60_000);
  afterAll(async () => { await h?.close(); });

  it('generates a tailored DRAFT questionnaire with provenance; owner/manager only; scoped; idempotent', async () => {
    expect((await staff.post(`/api/onboarding/profiles/${v.eng}/questionnaire-generate`, {})).status).toBe(404); // staff without access to this company
    await h.db.query(`insert into ops.client_access (organization_id, client_id, membership_id, granted_by) values ($1,$2,$3,$4)`, [h.orgId, v.client, staff.membershipId, owner.membershipId]);
    expect((await staff.post(`/api/onboarding/profiles/${v.eng}/questionnaire-generate`, {})).status).toBe(403);
    expect((await audits('questionnaire.generate', 'denied')).map((x) => x.actor_id)).toEqual([staff.membershipId]);
    expect((await otherOwner.post(`/api/onboarding/profiles/${v.eng}/questionnaire-generate`, {})).status).toBe(404);
    expect((await otherOwner.get(`/api/onboarding/profiles/${v.eng}/questionnaire-generations`)).status).toBe(404);
    const g = ok(await manager.post(`/api/onboarding/profiles/${v.eng}/questionnaire-generate`, {}), 'generate');
    expect(g).toMatchObject({ status: 'draft', replayed: false, path: 'rule_based', agent: { status: 'not_requested' } });
    const list = ok(await staff.get(`/api/onboarding/profiles/${v.eng}/questionnaire-generations`));
    expect(list.canGenerate).toBe(false);
    const gen = list.generations[0];
    const keys = gen.questions.map((q: any) => q.key);
    expect(keys).toEqual(expect.arrayContaining(['tWebsiteNone', 'tLikedWhy', 'tGoalFirst', 'tConcern', 'tOpsRepeat']));
    // Design is in scope; marketing is not, so "Marketing today" is left out with a reason.
    expect(gen.modules.find((m: any) => m.title === 'Marketing today')).toMatchObject({ included: false });
    expect(gen.modules.find((m: any) => m.title === 'Brand and design')).toMatchObject({ included: true });
    const discovery = (await h.db.query(`select id, topic from ops.onboarding_discovery where engagement_id=$1`, [v.eng])).rows;
    expect(gen.provenance.tLikedWhy[0].ref).toBe(`discovery:${discovery.find((d: any) => d.topic === 'liked').id}`);
    // The client-facing version holds the questions only.
    const stored = (await h.db.query(`select questions, status from ops.questionnaire_versions where id=$1`, [g.versionId])).rows[0];
    expect(stored.status).toBe('draft');
    expect(JSON.stringify(stored.questions)).not.toMatch(/discovery:|provenance|competitor/);
    // Same evidence → the same draft.
    expect(ok(await manager.post(`/api/onboarding/profiles/${v.eng}/questionnaire-generate`, {}))).toMatchObject({ versionId: g.versionId, replayed: true });
    // The agent path is refused cleanly; the rule-based draft is used.
    const ag = ok(await manager.post(`/api/onboarding/profiles/${v.eng}/questionnaire-generate`, { agent: { agentId: '00000000-0000-4000-8000-000000000001', taskId: '00000000-0000-4000-8000-000000000002' } }));
    expect(ag.path).toBe('rule_based');
    expect(ag.agent).toMatchObject({ requested: true, status: 'refused' });
    expect(ag.agent.reason).toBeTruthy();
    // Review before publish: publish → review → private link (draft message only).
    ok(await manager.post(`/api/questionnaires/versions/${g.versionId}/publish`, {}));
    ok(await manager.post(`/api/onboarding/profiles/${v.eng}/questionnaire-review`, { versionId: g.versionId }));
    const link = ok(await manager.post(`/api/onboarding/profiles/${v.eng}/questionnaire-link`, { versionId: g.versionId, contactId: v.contact }));
    expect(link.sent).toBe(false);
    expect((await audits('questionnaire.generate')).length).toBe(2);
  });

  it('generates the business plan from records, keeps owner edits, diffs and is approved by the owner only', async () => {
    expect((await staff.post(`/api/onboarding/profiles/${v.eng}/plan/generate`, { basedOnVersion: 0 })).status).toBe(403);
    const g1 = ok(await manager.post(`/api/onboarding/profiles/${v.eng}/plan/generate`, { basedOnVersion: 0 }), 'gen1');
    expect(g1).toMatchObject({ version: 1, status: 'draft', path: 'rule_based' });
    expect((await manager.post(`/api/onboarding/profiles/${v.eng}/plan/generate`, { basedOnVersion: 0 })).status).toBe(409);
    let vs = ok(await manager.get(`/api/onboarding/profiles/${v.eng}/plan/versions`));
    const p1 = vs.versions[0];
    expect(p1.sections.objectives).toMatch(/20 more catering leads/);
    expect(p1.sections.offers).toBe(''); // no economics on record yet
    expect(p1.objectives[0]).toMatchObject({ measure: 'Qualified inquiries per month (CRM)', baseline: 'Not recorded' });
    expect(p1.departments).toEqual(['design']);
    expect(p1.milestones[0]).toMatchObject({ department: 'design', services: ['H-WEB'] });
    expect(p1.provenance.service_strategy[0]).toMatch(/^proposal:v1/);
    // A manual edit, then "fill" keeps it.
    ok(await manager.post(`/api/onboarding/profiles/${v.eng}/plan`, { basedOnVersion: 1, sections: { identity: 'Owner-written identity.', risks: '' }, changeSummary: 'Owner edit' }));
    vs = ok(await manager.get(`/api/onboarding/profiles/${v.eng}/plan/versions`));
    expect(vs.versions[0].objectives).toEqual(p1.objectives); // structure carries forward on a manual save
    const g3 = ok(await manager.post(`/api/onboarding/profiles/${v.eng}/plan/generate`, { basedOnVersion: 2 }));
    expect(g3.version).toBe(3);
    vs = ok(await manager.get(`/api/onboarding/profiles/${v.eng}/plan/versions`));
    expect(vs.versions[0].sections.identity).toBe('Owner-written identity.');
    expect(vs.versions[0].sections.risks).toMatch(/cost of ads/);
    expect(vs.versions[0].generation).toMatchObject({ mode: 'fill', filled: ['risks'] });
    // Unchanged records and plan → the same version (no empty new versions).
    expect(ok(await manager.post(`/api/onboarding/profiles/${v.eng}/plan/generate`, { basedOnVersion: 3 }))).toMatchObject({ version: 3, replayed: true });
    const diff = ok(await manager.get(`/api/onboarding/profiles/${v.eng}/plan/diff?from=1&to=2`));
    expect(diff.sections.find((s: any) => s.key === 'identity')).toMatchObject({ state: 'changed' });
    expect(diff.sections.find((s: any) => s.key === 'identity').lines).toContainEqual({ op: 'add', text: 'Owner-written identity.' });
    expect((await manager.get(`/api/onboarding/profiles/${v.eng}/plan/diff?from=1&to=9`)).status).toBe(404);
    expect((await otherOwner.get(`/api/onboarding/profiles/${v.eng}/plan/versions`)).status).toBe(404);
    // Approval: owner + step-up, bound to the exact latest hash.
    const latest = vs.versions[0];
    expect((await manager.post(`/api/onboarding/profiles/${v.eng}/plan/approve`, { version: 3, contentHash: latest.content_hash })).status).toBe(403);
    expect((await owner.post(`/api/onboarding/profiles/${v.eng}/plan/approve`, { version: 2, contentHash: latest.content_hash })).status).toBe(409);
    expect((await owner.post(`/api/onboarding/profiles/${v.eng}/plan/approve`, { version: 3, contentHash: 'f'.repeat(64) })).status).toBe(409);
    const a = ok(await owner.post(`/api/onboarding/profiles/${v.eng}/plan/approve`, { version: 3, contentHash: latest.content_hash }));
    expect(a).toMatchObject({ approved: true, replayed: false });
    vs = ok(await manager.get(`/api/onboarding/profiles/${v.eng}/plan/versions`));
    expect(vs.versions[0]).toMatchObject({ approved: true, status: 'ready' });
    expect((await audits('business_plan.approve')).map((x) => x.actor_id)).toEqual([owner.membershipId]);
    expect((await audits('business_plan.approve', 'denied')).map((x) => x.actor_id)).toEqual([manager.membershipId]);
    // The profile's plan stage reads the approved (ready) version.
    const prof = ok(await manager.get(`/api/onboarding/profiles/${v.eng}`));
    expect(prof.stages.find((s: any) => s.key === 'plan').state).toBe('done');
  });

  it('Explain and Guided Mode: steps, links, per-person progress and step evidence from real records', async () => {
    ok(await manager.post('/api/catalog/families', { key: 'h_seo', title: 'SEO' }));
    const content = {
      description: 'Connect Search Console and submit the sitemap.', executionModes: ['owner_manual', 'human_delegate', 'ai_agent'],
      manualInstructions: ['Open Google Search Console and add the property', 'Submit the sitemap', 'Record the coverage report'],
      aiInstructions: ['Draft the sitemap list for review.'],
      providers: [{ name: 'Google Search Console', docsUrl: 'https://developers.google.com/webmaster-tools', apiAvailability: 'documented', limitations: 'Quota per project', verified: false }],
      completionEvidence: ['Screenshot of the submitted sitemap'], acceptanceCriteria: ['Sitemap shows Success'], timeEstimateMinMinutes: 30, timeEstimateMaxMinutes: 60, costEstimateMinor: 0,
    };
    const it2 = ok(await manager.post('/api/catalog/items', { code: 'H-GSC', name: 'Search Console setup', familyKey: 'h_seo', phase: 'synthetic', complexity: 'basic', unit: 'flat', content }));
    v.gscVersion = it2.versionId;
    // The field-guide import sets each workflow's department; the API here does not, so set it as the import would.
    await h.db.query(`update ops.catalog_items set department='SEO' where organization_id=$1 and code='H-GSC'`, [h.orgId]);
    // A project for the profile's company and an owner-manual run (draft allowed).
    v.project = (await h.db.query(`insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Harbor launch',$4) returning id`, [h.orgId, v.client, v.eng, owner.membershipId])).rows[0].id;
    const run = ok(await owner.post('/api/task-desk/H-GSC/runs', { mode: 'owner_manual', clientId: v.client, projectId: v.project, idempotencyKey: key() }), 'run');
    v.taskA = run.run.task_id;
    v.runA = run.run.id;
    const g = ok(await manager.get(`/api/tasks/${v.taskA}/guide`), 'guide');
    expect(g.source).toMatchObject({ kind: 'workflow', code: 'H-GSC', status: 'draft' });
    expect(g.explain).toMatchObject({ objective: 'Connect Search Console and submit the sitemap.', doneLooksLike: ['Sitemap shows Success'], evidenceRequired: ['Screenshot of the submitted sitemap'], draft: true });
    expect(g.guided.steps.map((s: any) => s.text)).toEqual(content.manualInstructions);
    expect(g.guided.steps[0].links).toEqual([{ label: 'Google Search Console documentation', url: 'https://developers.google.com/webmaster-tools', verified: false, provider: 'Google Search Console' }]);
    expect(g.guided.bot).toMatchObject({ available: false, instructions: ['Draft the sitemap list for review.'] });
    expect(g.guided.bot.reasons.join(' ')).toMatch(/OPS_FLAG_AGENT_ACTIONS|No agent/);
    expect(g.details).toMatchObject({ department: 'seo', modes: { manual: { available: true }, assisted: { available: false }, autonomous: { available: false } } });
    expect(g.details.estimates).toMatchObject({ time: { minMinutes: 30, maxMinutes: 60, approved: false }, credits: { estimate: null, spentMinor: 0, runs: 0 }, externalCost: { minor: 0, approved: false }, pricing: null });
    expect(g.details.api.providers[0]).toMatchObject({ availability: 'documented', limits: 'Quota per project', verified: false });
    expect(g.details.api.classification).toMatchObject({ key: 'conditional_until_verified' });
    expect(g.details.takeover).toMatchObject({ activeId: null, canTakeOver: false });
    // Progress is per person.
    ok(await manager.put(`/api/tasks/${v.taskA}/guide/steps/s1`, { done: true, expectedVersion: 0 }));
    expect((await manager.put(`/api/tasks/${v.taskA}/guide/steps/s1`, { done: false, expectedVersion: 0 })).status).toBe(409);
    expect((await manager.put(`/api/tasks/${v.taskA}/guide/steps/s9`, { done: true, expectedVersion: 0 })).status).toBe(404);
    ok(await manager.post(`/api/tasks/${v.taskA}/guide/steps/s2/evidence`, { note: 'Sitemap submitted at 10:02' }));
    expect((await manager.post(`/api/tasks/${v.taskA}/guide/steps/s2/evidence`, { note: 'password: hunter2' })).status).toBe(400);
    expect((await manager.post(`/api/tasks/${v.taskA}/guide/steps/s2/evidence`, {})).status).toBe(400);
    const mg = ok(await manager.get(`/api/tasks/${v.taskA}/guide`));
    expect(mg.guided.progress).toEqual({ done: 1, total: 3 });
    expect(mg.guided.steps[1].evidence[0]).toMatchObject({ note: 'Sitemap submitted at 10:02' });
    expect(mg.details.verification).toContainEqual({ source: 'guided step 2', label: 'step evidence', ref: 'Sitemap submitted at 10:02' });
    const og = ok(await owner.get(`/api/tasks/${v.taskA}/guide`));
    expect(og.guided.progress).toEqual({ done: 0, total: 3 });
    expect(og.details.takeover.canTakeOver).toBe(true);
    expect((await audits('task_guide.step')).length).toBe(1);
    // A plain task: its own written steps; absent values say so.
    v.taskB = (await h.db.query(`insert into ops.tasks (organization_id, client_id, project_id, title, description, origin, created_by) values ($1,$2,$3,'Collect photos','1. Ask for product photos\n2. Upload them','manual',$4) returning id`, [h.orgId, v.client, v.project, owner.membershipId])).rows[0].id;
    const pg = ok(await manager.get(`/api/tasks/${v.taskB}/guide`));
    expect(pg.source.kind).toBe('task');
    expect(pg.guided.steps.map((s: any) => s.text)).toEqual(['Ask for product photos', 'Upload them']);
    expect(pg.explain.doneLooksLike).toEqual(['Not recorded']);
    expect(pg.details.estimates).toMatchObject({ time: null, externalCost: null });
    expect(pg.details.department).toBeNull();
    // Scope: other organization 404; staff see only companies they may access (granted above).
    expect((await otherOwner.get(`/api/tasks/${v.taskA}/guide`)).status).toBe(404);
    const outsider = await h.user('outsider@h.test', 'staff');
    expect((await outsider.get(`/api/tasks/${v.taskA}/guide`)).status).toBe(404);
    expect((await outsider.put(`/api/tasks/${v.taskA}/guide/steps/s1`, { done: true, expectedVersion: 0 })).status).toBe(404);
    expect((await staff.get(`/api/tasks/${v.taskA}/guide`)).status).toBe(200);
  });

  it('a task blocked on an owner authorization: verify records evidence and resumes only authorized work', async () => {
    const ownerCtx = ctxFor(owner, 'owner');
    await seedConnectorCatalog(ownerCtx);
    const mod = ok(await manager.post('/api/modules', { code: 'H-CONN', name: 'Synthetic search module', content: { description: 'Synthetic', requiredConnectors: ['google_search_console'], setupChecklist: [{ key: 'connect', title: 'Connect' }], testScenarios: [{ key: 'happy', description: 'Synthetic' }] } }), 'module');
    const sub = ok(await manager.post(`/api/module-versions/${mod.versionId}/submit`, {}));
    ok(await owner.post(`/api/approvals/${sub.approvalId}/decide`, { approve: true, subjectHash: sub.contentHash }));
    const gsc = (await h.db.query(`select id from ops.integration_connectors where organization_id=$1 and key='google_search_console'`, [h.orgId])).rows[0].id;
    v.inst = ok(await manager.post(`/api/clients/${v.client}/modules`, { moduleVersionId: mod.versionId, connectorIds: [gsc] }), 'install').id;
    // The guide offers the bound connector to managers (lead, run 2), not to staff.
    const opts = ok(await manager.get(`/api/tasks/${v.taskA}/guide`)).details.authorizationOptions;
    expect(opts).toEqual([expect.objectContaining({ installationId: v.inst, connectorKey: 'google_search_console' })]);
    const staffGuide = await staff.get(`/api/tasks/${v.taskA}/guide`);
    if (staffGuide.status === 200) expect(staffGuide.body.details.authorizationOptions).toEqual([]);
    // Task A has an owner-run in progress (authorized to run); task B has no run.
    expect((await staff.post(`/api/tasks/${v.taskA}/authorizations`, { installationId: v.inst, connectorKey: 'google_search_console' })).status).toBe(403);
    expect((await otherOwner.post(`/api/tasks/${v.taskA}/authorizations`, { installationId: v.inst, connectorKey: 'google_search_console' })).status).toBe(404);
    expect((await manager.post(`/api/tasks/${v.taskA}/authorizations`, { installationId: v.inst, connectorKey: 'buffer' })).status).toBe(404);
    const ra = ok(await manager.post(`/api/tasks/${v.taskA}/authorizations`, { installationId: v.inst, connectorKey: 'google_search_console', requiredScopes: ['webmasters'] }));
    const rb = ok(await manager.post(`/api/tasks/${v.taskB}/authorizations`, { installationId: v.inst, connectorKey: 'google_search_console' }));
    expect(rb.authorizationId).toBe(ra.authorizationId); // one shared requirement
    const status = async (id: string) => (await h.db.query(`select status from ops.tasks where id=$1`, [id])).rows[0].status;
    expect(await status(v.taskA)).toBe('blocked');
    expect(await status(v.taskB)).toBe('blocked');
    const guide = ok(await manager.get(`/api/tasks/${v.taskA}/guide`));
    expect(guide.details.authorizations[0]).toMatchObject({ connector_key: 'google_search_console', status: 'waiting', blocked_from: 'in_progress' });
    expect(guide.details.authorizations[0].guide.links.length).toBeGreaterThan(0);
    // Verify before the owner completes it: refused, recorded, nothing resumes.
    expect((await staff.post(`/api/task-authorizations/${ra.authorizationId}/verify`, {})).status).toBe(403);
    expect((await otherOwner.post(`/api/task-authorizations/${ra.authorizationId}/verify`, {})).status).toBe(404);
    const f = ok(await manager.post(`/api/task-authorizations/${ra.authorizationId}/verify`, {}));
    expect(f).toMatchObject({ status: 'failed', passed: false, resumed: [] });
    expect(await status(v.taskA)).toBe('blocked');
    // The owner completes it (the credential flow: sealed, server side); missing scope first.
    const SECRET = 'ya29.synthetic-secret-value-0123456789';
    await storeInstallationCredential(ownerCtx, { installationId: v.inst, connectorKey: 'google_search_console', secret: SECRET, scopes: ['openid'] });
    const f2 = ok(await manager.post(`/api/task-authorizations/${ra.authorizationId}/verify`, {}));
    expect(f2.checks[0].detail).toMatch(/lacks the required scope\(s\): webmasters/);
    await storeInstallationCredential(ownerCtx, { installationId: v.inst, connectorKey: 'google_search_console', secret: SECRET, scopes: ['openid', 'webmasters'] });
    const p = ok(await owner.post(`/api/task-authorizations/${ra.authorizationId}/verify`, {}));
    expect(p).toMatchObject({ status: 'verified', passed: true });
    expect(p.resumed.map((x: any) => [x.taskId, x.to])).toEqual([[v.taskA, 'in_progress'], [v.taskB, 'todo']]);
    expect(await status(v.taskA)).toBe('in_progress');
    expect(await status(v.taskB)).toBe('todo');
    // Evidence on the task, never the secret, anywhere in task or authorization records.
    const ev = (await h.db.query(`select evidence from ops.tasks where id=$1`, [v.taskA])).rows[0].evidence;
    expect(ev.some((e: any) => e.label === 'Authorization verified')).toBe(true);
    const dump = JSON.stringify([(await h.db.query(`select * from ops.tasks where project_id=$1`, [v.project])).rows, (await h.db.query(`select * from ops.task_authorizations`)).rows, (await h.db.query(`select metadata from ops.audit_events`)).rows]);
    expect(dump).not.toContain(SECRET);
    expect((await audits('task_authorization.verify')).length).toBe(1);
    expect((await audits('task_authorization.verify', 'denied')).length).toBe(2);
    expect(Object.fromEntries((await audits('task_authorization.resume')).map((x) => [x.subject_id, x.metadata.to]))).toEqual({ [v.taskA]: 'in_progress', [v.taskB]: 'todo' });
    // Idempotent: verifying again changes nothing.
    expect(ok(await owner.post(`/api/task-authorizations/${ra.authorizationId}/verify`, {}))).toMatchObject({ replayed: true, resumed: [] });
  });

  it('registry facts: source URL and verified_at per fact; edits clear verification; owner/manager edit', async () => {
    const r0 = ok(await staff.get('/api/registry/workflow/H-GSC/facts'));
    expect(r0).toMatchObject({ classification: 'conditional_until_verified', label: 'Conditional until verified', canEdit: false });
    expect(r0.facts.find((x: any) => x.key === 'api_docs')).toMatchObject({ value: null, verified: false, catalogHint: { url: 'https://developers.google.com/webmaster-tools' } });
    expect((await staff.put('/api/registry/workflow/H-GSC/facts/limits', { value: 'x', verified: false, expectedVersion: 0 })).status).toBe(403);
    expect((await otherOwner.get('/api/registry/workflow/H-GSC/facts')).status).toBe(404);
    expect((await manager.get('/api/registry/workflow/NOPE-1/facts')).status).toBe(404);
    expect((await manager.put('/api/registry/workflow/H-GSC/facts/limits', { value: '1,200 queries/min', verified: true, expectedVersion: 0 })).status).toBe(400);
    expect((await manager.put('/api/registry/workflow/H-GSC/facts/limits', { value: 'x', sourceUrl: 'http://insecure.example', verified: false, expectedVersion: 0 })).status).toBe(400);
    const s1 = ok(await manager.put('/api/registry/workflow/H-GSC/facts/limits', { value: '1,200 queries per minute per project', sourceUrl: 'https://developers.google.com/webmaster-tools/limits', verified: true, expectedVersion: 0 }));
    const lim = s1.facts.find((x: any) => x.key === 'limits');
    expect(lim).toMatchObject({ verified: true, version: 1, sourceUrl: 'https://developers.google.com/webmaster-tools/limits' });
    expect(lim.verifiedAt).toBeTruthy();
    expect((await manager.put('/api/registry/workflow/H-GSC/facts/limits', { value: 'changed', verified: false, expectedVersion: 0 })).status).toBe(409);
    const s2 = ok(await manager.put('/api/registry/workflow/H-GSC/facts/limits', { value: '2,000 queries per minute', sourceUrl: 'https://developers.google.com/webmaster-tools/limits', verified: false, expectedVersion: 1 }));
    expect(s2.facts.find((x: any) => x.key === 'limits')).toMatchObject({ verified: false, verifiedAt: null, version: 2 });
    expect((await audits('registry.fact_set')).map((x) => x.metadata.cleared_verification)).toEqual([false, true]);
    // The task guide shows the recorded limits, still labeled unverified.
    const g = ok(await manager.get(`/api/tasks/${v.taskA}/guide`));
    expect(g.details.api.limits).toMatchObject({ value: '2,000 queries per minute', verified: false });
    // Integrations: the connector catalog with classifications.
    ok(await owner.put('/api/registry/connector/google_search_console/facts/auth', { value: 'OAuth 2.0', sourceUrl: 'https://developers.google.com/identity/protocols/oauth2', verified: true, expectedVersion: 0 }));
    const c = ok(await staff.get('/api/registry/connectors'));
    expect(c.connectors.find((x: any) => x.key === 'google_search_console')).toMatchObject({ classification: 'conditional_until_verified', coreVerified: 1 });
    expect((await manager.get('/api/registry/connector/not_a_connector/facts')).status).toBe(404);
    expect((await manager.put('/api/registry/workflow/H-GSC/facts/terms', { value: 'api_key: sk_live_abc', verified: false, expectedVersion: 0 })).status).toBe(400);
  });
});
