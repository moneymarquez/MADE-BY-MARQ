import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';
import { assemble, evaluate, moduleHash, modelTags, type ModuleRow, type ProfileLike } from '../../server/ops/adaptive';
import { SYSTEM_MODULES } from '../../server/ops/adaptive-seed';
import { DIMENSIONS } from '../../server/ops/diagnostics';
import { migrate, rollbackTo } from '../../server/ops/db';

// DEV-126: adaptive questionnaires, on fixtures only (synthetic businesses,
// no providers). The seeded modules are drafts; the tests approve them as a
// fixture, the way the owner would in the approval queue.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

const rows = (status: ModuleRow['status'] = 'approved'): ModuleRow[] => SYSTEM_MODULES.map((s) => {
  const r = { key: s.key, version: 1, status, kind: s.kind, title: s.title, applies_when: s.appliesWhen, questions: s.questions, retired_keys: [] as string[] };
  return { ...r, content_hash: moduleHash(r) };
});

const dentalPlaybook: ModuleRow = {
  key: 'playbook-dental', version: 1, status: 'approved', kind: 'playbook', title: 'Dental practices (fixture)', retired_keys: [],
  applies_when: { match: 'any', naics_prefixes: ['6212'], industry_keywords: ['dental', 'dentist'] },
  questions: [
    { key: 'dental_recall', label: 'How do you remind patients about recall visits?', type: 'long_text', maps_to: 'retention' },
    { key: 'dental_insurers', label: 'Which insurance plans do you accept?', type: 'long_text', maps_to: 'payments_billing' },
  ],
};

const PROFILES: Record<string, ProfileLike> = {
  sauna: { industry_text: 'mobile sauna rental', business_model: 'We tow a wood-fired sauna to events and backyards and rent it by the day', stage_situations: ['idea'], size_band: 'pre_revenue', customer_types: ['event planners', 'households'] },
  pantry: { industry_text: 'community food pantry', business_model: 'Nonprofit run by volunteers, funded by donations and grants', stage_situations: ['overwhelmed'], size_band: 'small', customer_types: ['families in the neighborhood'] },
  saas: { industry_text: 'scheduling software', business_model: 'B2B SaaS subscription for small clinics', stage_situations: ['idea'], size_band: 'pre_revenue', customer_types: ['small businesses'] },
  dental: { industry_text: 'Dental practice', naics_code: '621210', business_model: 'General dentistry practice', stage_situations: ['healthy_growth', 'expansion'], size_band: 'small', customer_types: ['patients', 'families'] },
};

describe('adaptive assembly (pure)', () => {
  const keys = (p: ProfileLike, mods = rows()) => assemble(p, mods).questions.map((q) => q.key);

  it('every profile, known industry or not, gets a complete set covering all 23 dimensions', () => {
    for (const [name, p] of Object.entries(PROFILES)) {
      const set = assemble(p, [...rows(), dentalPlaybook]);
      expect(set.missingDimensions, name).toEqual([]);
      expect(Object.keys(set.coverage).sort()).toEqual([...DIMENSIONS].sort());
      for (const d of DIMENSIONS) expect(set.coverage[d], `${name}:${d}`).toBeGreaterThan(0);
      expect(set.questions.length).toBeGreaterThan(30);
      // The core always comes first.
      expect(set.questions[0].module).toBe('core');
    }
  });

  it('adapts to situation and business model; unknown industries get the "how you make money" block', () => {
    const sauna = assemble(PROFILES.sauna, [...rows(), dentalPlaybook]);
    expect(sauna.playbookMatched).toBe(false);
    expect(sauna.tags).toEqual(expect.arrayContaining(['service', 'local', 'b2c']));
    expect(sauna.modules.map((m) => m.key)).toEqual(['core', 'how-you-make-money', 'situation-idea', 'model-service', 'model-local']);
    expect(keys(PROFILES.sauna)).toEqual(expect.arrayContaining(['revenue_streams', 'idea_stage', 'booking_method', 'service_area']));

    const pantry = assemble(PROFILES.pantry, rows());
    expect(pantry.tags).toEqual(expect.arrayContaining(['nonprofit', 'local']));
    expect(pantry.questions.map((q) => q.key)).toEqual(expect.arrayContaining(['funding_mix', 'people_served', 'volunteers', 'time_sinks', 'revenue_streams']));
    expect(pantry.questions.map((q) => q.key)).not.toContain('idea_stage');

    const saas = assemble(PROFILES.saas, rows());
    expect(saas.tags).toEqual(expect.arrayContaining(['subscription', 'b2b', 'online']));
    expect(saas.questions.map((q) => q.key)).toEqual(expect.arrayContaining(['idea_stage', 'billing_cycle', 'buyer_roles', 'traffic_sources']));
    expect(saas.questions.map((q) => q.key)).not.toContain('service_area');

    // A matching approved playbook is added; the unknown-industry block is not.
    const dental = assemble(PROFILES.dental, [...rows(), dentalPlaybook]);
    expect(dental.playbookMatched).toBe(true);
    expect(dental.questions.map((q) => q.key)).toEqual(expect.arrayContaining(['dental_recall', 'growth_rate', 'expansion_type']));
    expect(dental.questions.map((q) => q.key)).not.toContain('revenue_streams');
    // Without the playbook the same practice is still complete.
    const plain = assemble(PROFILES.dental, rows());
    expect(plain.playbookMatched).toBe(false);
    expect(plain.missingDimensions).toEqual([]);
  });

  it('is deterministic and never uses drafts', () => {
    expect(assemble(PROFILES.saas, rows())).toEqual(assemble(PROFILES.saas, [...rows()].reverse()));
    const drafts = assemble(PROFILES.sauna, rows('draft'));
    expect(drafts.questions).toEqual([]);
    expect(drafts.coreApproved).toBe(false);
    expect(drafts.pending.map((m) => m.key)).toContain('core');
    // A draft playbook is pending, not asked.
    const pending = assemble(PROFILES.dental, [...rows(), { ...dentalPlaybook, status: 'draft' }]);
    expect(pending.questions.map((q) => q.key)).not.toContain('dental_recall');
    expect(pending.pending.map((m) => m.key)).toEqual(['playbook-dental']);
  });

  it('retired keys are never asked again', () => {
    const core = rows().find((m) => m.key === 'core')!;
    const v2 = { ...core, version: 2, questions: core.questions.filter((q) => q.key !== 'biggest_obstacle'), retired_keys: ['biggest_obstacle'] };
    const set = assemble(PROFILES.sauna, [...rows().map((m) => (m.key === 'core' ? { ...m, status: 'retired' as const } : m)), v2]);
    expect(set.questions.map((q) => q.key)).not.toContain('biggest_obstacle');
    expect(set.retiredKeys).toEqual(['biggest_obstacle']);
    expect(set.modules.find((m) => m.key === 'core')!.version).toBe(2);
    // Even if some other approved module still carried the key, it is not asked.
    const stray = { ...dentalPlaybook, key: 'custom-x', kind: 'custom' as const, applies_when: { industry_keywords: ['sauna'] }, questions: [{ key: 'biggest_obstacle', label: 'x', type: 'text' as const, maps_to: 'goals_opportunities' as const }] };
    expect(assemble(PROFILES.sauna, [...rows(), v2, stray]).questions.map((q) => q.key)).not.toContain('biggest_obstacle');
  });

  it('requiredIf, showIf and exclusive are enforced; hidden answers are dropped', () => {
    const qs = assemble(PROFILES.sauna, rows()).questions;
    let ev = evaluate(qs, { has_website: 'yes' });
    expect(ev.missing).toContain('website_url');
    ev = evaluate(qs, { has_website: 'no', website_url: 'https://tampered.example' });
    expect(ev.visible).not.toContain('website_url');
    expect(ev.clean.website_url).toBeUndefined();
    expect(ev.missing).not.toContain('website_url');
    // A hidden follow-up cannot be made to count by sending it anyway.
    ev = evaluate(qs, { paid_ads: 'no', ad_spend_monthly: 500 });
    expect(ev.clean.ad_spend_monthly).toBeUndefined();
    ev = evaluate(qs, { paid_ads: 'yes' });
    expect(ev.missing).toContain('ad_spend_monthly');
    ev = evaluate(qs, { demand_evidence: ['None yet', 'Research only'] });
    expect(ev.errors.demand_evidence).toMatch(/on its own/);
    ev = evaluate(qs, { demand_evidence: ['None yet'], team_size: 'many', legal_structure: 'Empire', target_launch: '2027-13-45' });
    expect(ev.clean.demand_evidence).toEqual(['None yet']);
    expect(Object.keys(ev.errors).sort()).toEqual(['legal_structure', 'target_launch', 'team_size']);
    expect(evaluate(qs, { team_size: '3' }).clean.team_size).toBe(3);
  });

  it('infers model tags without an industry list', () => {
    expect(modelTags({ industry_text: 'something nobody has heard of', stage_situations: ['idea'] })).toEqual([]);
    expect(modelTags({ industry_text: 'x', stage_situations: ['idea'], tags: ['Retail', 'B2B'] })).toEqual(['product', 'b2b']);
  });
});

describeDb('adaptive questionnaires (API)', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let outsider: Session;
  let clientUser: Session;
  let clientId: string;
  let engagementId: string;
  let aqId: string;
  let modules: any[];

  const submitAndApprove = async (id: string) => {
    const s = ok(await manager.post(`/api/question-modules/${id}/submit`, {}), 'submit module');
    const r = ok(await owner.post(`/api/approvals/${s.approvalId}/decide`, { approve: true, subjectHash: s.contentHash }), 'approve module');
    expect(r.status).toBe('approved');
  };
  const saunaModule = (over: Record<string, unknown> = {}) => ({
    key: 'sauna-safety', kind: 'custom', title: 'Mobile sauna safety', appliesWhen: { industry_keywords: ['sauna'] },
    questions: [{ key: 'heat_source', label: 'What heats the sauna?', type: 'choice', options: ['Wood', 'Electric', 'Gas'], required: true, maps_to: 'legal_industry_constraints' }],
    ...over,
  });

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('aq-owner@example.test', 'owner');
    manager = await h.user('aq-manager@example.test', 'manager');
    staff = await h.user('aq-staff@example.test', 'staff');
    outsider = await h.user('aq-outsider@example.test', 'staff');
    const lead = ok(await manager.post('/api/leads', { businessName: 'Steam & Snow', contactName: 'Sam', contactEmail: 'sam@steam.example' }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    clientId = conv.clientId;
    engagementId = conv.engagementId;
    clientUser = await h.user('sam@steam.example', 'client', { clientId });
    await owner.stepUp();
    ok(await owner.post(`/api/team/members/${staff.membershipId}/access`, { clientId, grant: true }));
    ok(await staff.put(`/api/clients/${clientId}/profile`, {
      basedOnVersion: null, businessName: 'Steam & Snow', industryText: 'mobile sauna rental', businessModel: 'We tow a sauna to events and backyards and rent it by the day',
      stageSituations: ['idea'], sizeBand: 'pre_revenue', customerTypes: ['event planners', 'households'],
    }), 'profile');
  });
  afterAll(async () => { await h?.close(); });

  it('seeds the generic modules as drafts; nothing is asked until the owner approves', async () => {
    expect((await staff.get('/api/question-modules')).status).toBe(403);
    expect((await clientUser.get('/api/question-modules')).status).toBe(403);
    modules = ok(await manager.get('/api/question-modules'));
    expect(modules).toHaveLength(SYSTEM_MODULES.length);
    expect(modules.every((m) => m.status === 'draft' && m.version === 1)).toBe(true);
    const pv = ok(await staff.get(`/api/clients/${clientId}/adaptive-preview`));
    expect(pv.questions).toEqual([]);
    expect(pv.pending.map((m: any) => m.key)).toEqual(expect.arrayContaining(['core', 'situation-idea', 'model-service']));
    const start = await staff.post(`/api/engagements/${engagementId}/adaptive-questionnaires`, {});
    expect(start.status).toBe(409);
    expect(start.body.code).toBe('modules_not_approved');
  });

  it('module drafts are validated: retired or taken keys, bad conditions, unscoped playbooks', async () => {
    expect((await staff.post('/api/question-modules', saunaModule())).status).toBe(403);
    expect((await manager.post('/api/question-modules', saunaModule({ questions: [{ key: 'offer_summary', label: 'x', type: 'text', maps_to: 'branding' }] }))).status).toBe(400);
    expect((await manager.post('/api/question-modules', saunaModule({ questions: [{ key: 'heat_source', label: 'x', type: 'text', maps_to: 'branding', showIf: { key: 'nope_nope', eq: 'yes' } }] }))).status).toBe(400);
    expect((await manager.post('/api/question-modules', saunaModule({ appliesWhen: {} }))).status).toBe(400);
    expect((await manager.post('/api/question-modules', saunaModule({ questions: [{ key: 'heat_source', label: 'x', type: 'text', options: ['a', 'b'], maps_to: 'branding' }] }))).status).toBe(400);
    expect((await manager.post('/api/question-modules', saunaModule({ questions: [{ key: 'heat_source', label: 'x', type: 'multi', options: ['a', 'b'], exclusive: ['c'], maps_to: 'branding' }] }))).status).toBe(400);
    expect((await manager.post('/api/question-modules', saunaModule({ questions: [{ key: 'heat_source', label: 'x', type: 'text', maps_to: 'vibes' }] }))).status).toBe(400);
    expect((await manager.post('/api/question-modules', saunaModule({ industry: 'sauna' }))).status).toBe(400);
  });

  it('a stale or tampered hash is refused; only the owner decides', async () => {
    const d = ok(await manager.post('/api/question-modules', saunaModule()), 'draft');
    expect(d.version).toBe(1);
    const s = ok(await manager.post(`/api/question-modules/${d.id}/submit`, {}));
    expect((await manager.post(`/api/approvals/${s.approvalId}/decide`, { approve: true, subjectHash: s.contentHash })).status).toBe(403);
    expect((await owner.post(`/api/approvals/${s.approvalId}/decide`, { approve: true, subjectHash: 'f'.repeat(64) })).status).toBe(409);
    // Changed behind the server's back: invalidated, not applied.
    await h.db.query(`update ops.question_modules set title='Tampered' where id=$1`, [d.id]);
    expect(ok(await owner.post(`/api/approvals/${s.approvalId}/decide`, { approve: true, subjectHash: s.contentHash })).status).toBe('invalidated');
    expect(ok(await manager.get(`/api/question-modules/${d.id}`)).module.status).toBe('draft');
    expect((await manager.post(`/api/question-modules/${d.id}/submit`, {})).status).toBe(409);
    // A clean new version goes through.
    const d2 = ok(await manager.post('/api/question-modules', saunaModule()), 'draft v2');
    expect(d2.version).toBe(2);
    // The draft is pending, never asked.
    for (const m of modules) await submitAndApprove(m.id);
    let pv = ok(await staff.get(`/api/clients/${clientId}/adaptive-preview`));
    expect(pv.questions.map((q: any) => q.key)).not.toContain('heat_source');
    expect(pv.pending.map((m: any) => m.key)).toEqual(['sauna-safety']);
    await submitAndApprove(d2.id);
    pv = ok(await staff.get(`/api/clients/${clientId}/adaptive-preview`));
    expect(pv.questions.map((q: any) => q.key)).toContain('heat_source');
    expect(pv.missingDimensions).toEqual([]);
    expect(pv.playbookMatched).toBe(false);
    expect(pv.modules.map((m: any) => m.key)).toEqual(['core', 'how-you-make-money', 'situation-idea', 'model-service', 'model-local', 'sauna-safety']);
    // The profile-free preview (owner/manager) adapts to any business.
    const np = ok(await manager.post('/api/question-modules/preview', { profile: { industryText: 'community food pantry', businessModel: 'Nonprofit, volunteers, donations', stageSituations: ['overwhelmed'] } }));
    expect(np.missingDimensions).toEqual([]);
    expect(np.questions.map((q: any) => q.key)).toContain('funding_mix');
    expect((await staff.post('/api/question-modules/preview', { profile: { industryText: 'x', stageSituations: ['idea'] } })).status).toBe(403);
  });

  it('staff fill it in with the client: requiredIf, exclusive and hidden answers on the server', async () => {
    const st = ok(await staff.post(`/api/engagements/${engagementId}/adaptive-questionnaires`, {}), 'start');
    aqId = st.id;
    expect((await staff.post(`/api/engagements/${engagementId}/adaptive-questionnaires`, {})).status).toBe(409);
    // Provenance: every module version is recorded, with foreign keys.
    const links = (await h.db.query(`select m.key, m.version from ops.adaptive_questionnaire_modules l join ops.question_modules m on m.id=l.module_id where l.questionnaire_id=$1 order by m.key`, [aqId])).rows;
    expect(links.map((x) => `${x.key}@${x.version}`)).toEqual(['core@1', 'how-you-make-money@1', 'model-local@1', 'model-service@1', 'sauna-safety@2', 'situation-idea@1']);
    let s = ok(await staff.put(`/api/adaptive-questionnaires/${aqId}/answers`, { answers: { has_website: 'yes', paid_ads: 'no', ad_spend_monthly: 900, demand_evidence: ['None yet', 'Research only'] } }));
    expect(s.missing).toContain('website_url');
    expect(s.errors.demand_evidence).toMatch(/on its own/);
    const stored = ok(await staff.get(`/api/adaptive-questionnaires/${aqId}`));
    expect(stored.questionnaire.answers.ad_spend_monthly).toBeUndefined();
    expect(stored.state.missing).toContain('website_url');
    expect((await staff.post(`/api/adaptive-questionnaires/${aqId}/submit`, {})).status).toBe(400);
    const answers = {
      owner_roles: 'Sam owns it and decides.', legal_structure: 'Not formed yet', offer_summary: 'Sauna rental for events and backyards.', ideal_customer: 'Event planners in winter.',
      demand_evidence: ['Conversations with potential customers'], has_website: 'no', website_url: 'https://hidden.example', lead_sources: 'Word of mouth.',
      has_customers: 'no', team_size: 1, licenses: 'Not sure', capacity_state: 'Not operating yet', goals_12m: 'Twenty rentals.', biggest_obstacle: 'Permits.',
      revenue_streams: 'Daily rental fee paid by the host.', idea_stage: 'Building or testing', heat_source: 'Wood', paid_ads: 'no',
    };
    s = ok(await staff.put(`/api/adaptive-questionnaires/${aqId}/answers`, { answers }));
    expect(s.missing).toEqual([]);
    // Bad shapes are refused by the schema.
    expect((await staff.put(`/api/adaptive-questionnaires/${aqId}/answers`, { answers: { 'Bad Key': 'x' } })).status).toBe(400);
    expect((await staff.put(`/api/adaptive-questionnaires/${aqId}/answers`, { answers: { owner_roles: { a: 1 } } })).status).toBe(400);
    ok(await staff.post(`/api/adaptive-questionnaires/${aqId}/submit`, {}), 'submit');
    const done = ok(await staff.get(`/api/adaptive-questionnaires/${aqId}`));
    expect(done.questionnaire.status).toBe('submitted');
    expect(done.questionnaire.answers.website_url).toBeUndefined();
    expect((await staff.put(`/api/adaptive-questionnaires/${aqId}/answers`, { answers })).status).toBe(409);
    // The questionnaire stage gate (guest submissions) is untouched.
    expect((await h.db.query(`select count(*)::int n from ops.questionnaire_submissions`)).rows[0].n).toBe(0);
  });

  it('retiring a key: never asked again, never reused, still readable', async () => {
    const core = ok(await manager.get(`/api/question-modules/${modules.find((m) => m.key === 'core').id}`)).module;
    const v2 = ok(await manager.post('/api/question-modules', { key: 'core', kind: 'core', title: core.title, appliesWhen: {}, questions: core.questions.filter((q: any) => q.key !== 'biggest_obstacle'), retiredKeys: ['biggest_obstacle'] }), 'core v2');
    // Kind cannot change between versions.
    expect((await manager.post('/api/question-modules', { key: 'core', kind: 'custom', title: 'x', appliesWhen: { industry_keywords: ['x'] }, questions: core.questions })).status).toBe(400);
    await submitAndApprove(v2.id);
    const list = ok(await manager.get('/api/question-modules'));
    expect(list.filter((m: any) => m.key === 'core').map((m: any) => [m.version, m.status])).toEqual([[2, 'approved'], [1, 'retired']]);
    const pv = ok(await staff.get(`/api/clients/${clientId}/adaptive-preview`));
    expect(pv.questions.map((q: any) => q.key)).not.toContain('biggest_obstacle');
    expect(pv.retiredKeys).toContain('biggest_obstacle');
    expect((await manager.post('/api/question-modules', saunaModule({ key: 'other', questions: [{ key: 'biggest_obstacle', label: 'x', type: 'text', maps_to: 'capacity' }] }))).status).toBe(400);
    expect((await manager.post('/api/question-modules', { key: 'core', kind: 'core', title: 'x', appliesWhen: {}, questions: core.questions })).status).toBe(400);
    // The pinned set answered earlier still shows the retired question and its answer.
    const old = ok(await staff.get(`/api/adaptive-questionnaires/${aqId}`)).questionnaire;
    expect(old.questions.map((q: any) => q.key)).toContain('biggest_obstacle');
    expect(old.answers.biggest_obstacle).toBe('Permits.');
  });

  it('scoping: out-of-scope staff get 404; clients are refused', async () => {
    for (const r of [
      await outsider.get(`/api/clients/${clientId}/adaptive-preview`),
      await outsider.get(`/api/engagements/${engagementId}/adaptive-questionnaires`),
      await outsider.post(`/api/engagements/${engagementId}/adaptive-questionnaires`, {}),
      await outsider.get(`/api/adaptive-questionnaires/${aqId}`),
      await outsider.put(`/api/adaptive-questionnaires/${aqId}/answers`, { answers: {} }),
      await outsider.post(`/api/adaptive-questionnaires/${aqId}/submit`, {}),
      await outsider.post(`/api/adaptive-questionnaires/${aqId}/prefill-diagnostic`, {}),
      await outsider.get(`/api/adaptive-questionnaires/00000000-0000-4000-8000-000000000000`),
    ]) expect(r.status).toBe(404);
    for (const r of [
      await clientUser.get(`/api/clients/${clientId}/adaptive-preview`),
      await clientUser.get(`/api/adaptive-questionnaires/${aqId}`),
      await clientUser.post(`/api/adaptive-questionnaires/${aqId}/prefill-diagnostic`, {}),
      await clientUser.post('/api/question-modules', saunaModule({ key: 'client-try' })),
    ]) expect(r.status).toBe(403);
  });

  it('prefill drafts unknown and assumption findings and approves nothing', async () => {
    const r = ok(await staff.post(`/api/adaptive-questionnaires/${aqId}/prefill-diagnostic`, {}), 'prefill');
    expect(r.created).toBe(true);
    expect((await staff.post(`/api/adaptive-questionnaires/${aqId}/prefill-diagnostic`, {})).status).toBe(409);
    const v = ok(await staff.get(`/api/diagnostics/${r.diagnosticId}`));
    expect(v.diagnostic.status).toBe('draft');
    const fromQ = v.findings.filter((f: any) => f.evidence.source === 'adaptive_questionnaire');
    expect(fromQ.length).toBe(r.findings);
    // Answers are assumptions until staff verify them.
    const answered = fromQ.filter((f: any) => f.kind !== 'unknown');
    expect(answered.length).toBeGreaterThan(5);
    expect(answered.every((f: any) => f.evidence_label === 'assumption')).toBe(true);
    expect(fromQ.find((f: any) => f.dimension === 'identity_ownership').statement).toMatch(/Sam owns it/);
    expect(fromQ.find((f: any) => f.dimension === 'web_presence')).toMatchObject({ kind: 'problem', evidence_label: 'assumption' });
    expect(fromQ.find((f: any) => f.kind === 'specialist_needed').dimension).toBe('legal_industry_constraints');
    // Unanswered dimensions become unknowns (no duplicates of the idea-stage ones).
    const unknownDims = fromQ.filter((f: any) => f.kind === 'unknown').map((f: any) => f.dimension);
    expect(unknownDims).toEqual(expect.arrayContaining(['competition', 'branding', 'social', 'software']));
    expect(unknownDims).not.toContain('pricing_profitability');
    const covered = new Set(v.findings.map((f: any) => f.dimension));
    for (const d of DIMENSIONS) expect(covered.has(d), d).toBe(true);
    // Nothing submitted or approved.
    expect((await h.db.query(`select count(*)::int n from ops.approvals where kind='diagnostic'`)).rows[0].n).toBe(0);
    expect(ok(await staff.get(`/api/engagements/${engagementId}/diagnostic-readiness`))).toEqual({ diagnostic: 'draft' });
    const audits = (await h.db.query(`select action from ops.audit_events where action like 'question_module.%' or action like 'adaptive_questionnaire.%'`)).rows.map((x) => x.action);
    for (const a of ['question_module.create', 'question_module.submit', 'question_module.approve', 'adaptive_questionnaire.start', 'adaptive_questionnaire.submit', 'adaptive_questionnaire.prefill']) expect(audits).toContain(a);
  });

  it('migration 0016: approvals kind check, down then up with live data', async () => {
    const def = async () => (await h.db.query(`select pg_get_constraintdef(oid) d from pg_constraint where conname='approvals_kind_check'`)).rows[0].d as string;
    expect(await def()).toMatch(/question_module/);
    // Later migrations (0017+) roll back first; 0016 must be among them.
    expect(await rollbackTo(h.db, '0015_diagnostics')).toContain('0016_question_modules');
    expect(await def()).not.toMatch(/question_module/);
    expect(await def()).toMatch(/'diagnostic'/);
    expect((await h.db.query(`select to_regclass('ops.question_modules') t`)).rows[0].t).toBeNull();
    // Prefilled findings stay with the diagnostic.
    expect((await h.db.query(`select count(*)::int n from ops.diagnostic_findings where evidence->>'source'='adaptive_questionnaire'`)).rows[0].n).toBeGreaterThan(0);
    expect(await migrate(h.db)).toContain('0016_question_modules');
    expect((await h.db.query(`select to_regclass('ops.adaptive_questionnaires') t`)).rows[0].t).not.toBeNull();
    expect(await def()).toMatch(/question_module/);
  });
});
