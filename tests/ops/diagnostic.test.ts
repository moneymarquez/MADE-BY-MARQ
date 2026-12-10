import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';
import { buildReport } from '../../server/ops/diagnostics';
import { migrate, rollbackTo } from '../../server/ops/db';

// DEV-125: business profile and universal business diagnostic v1, on
// fixtures only (synthetic companies, no providers involved).

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

describeDb('business profile and diagnostic', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let outsider: Session;
  let clientUser: Session;
  let clientId: string;
  let engagementId: string;
  let diagId: string;
  const ids: Record<string, string> = {};

  const profile = (over: Record<string, unknown> = {}) => ({
    basedOnVersion: null, businessName: 'Steam & Snow', industryText: 'mobile sauna rental', stageSituations: ['idea'], sizeBand: 'pre_revenue',
    geographies: ['Twin Cities, MN'], customerTypes: ['event planners', 'households'], goals: ['First 20 rentals this winter'], constraints: ['One trailer'], ...over,
  });
  const finding = (over: Record<string, unknown> = {}) => ({ dimension: 'market_demand', kind: 'opportunity', statement: 'Winter events want warm-up spaces.', evidenceLabel: 'assumption', severity: 2, confidence: 'medium', ...over });
  const approvalFor = async (id: string) => {
    await owner.stepUp();
    const list = ok(await owner.get('/api/approvals')) as Array<{ id: string; kind: string; subject_id: string; subject_hash: string }>;
    return list.find((a) => a.kind === 'diagnostic' && a.subject_id === id)!;
  };

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@example.test', 'owner');
    manager = await h.user('manager@example.test', 'manager');
    staff = await h.user('staff@example.test', 'staff');
    outsider = await h.user('outsider@example.test', 'staff');
    const lead = ok(await manager.post('/api/leads', { businessName: 'Steam & Snow', contactName: 'Sam', contactEmail: 'sam@steam.example' }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    clientId = conv.clientId;
    engagementId = conv.engagementId;
    clientUser = await h.user('sam@steam.example', 'client', { clientId });
    await owner.stepUp();
    ok(await owner.post(`/api/team/members/${staff.membershipId}/access`, { clientId, grant: true }));
  });
  afterAll(async () => { await h?.close(); });

  it('accepts any industry as free text (no enum) and validates NAICS', async () => {
    expect(ok(await staff.get(`/api/clients/${clientId}/profile`)).profile).toBeNull();
    // Drafting a diagnostic needs a profile first.
    expect((await staff.post(`/api/engagements/${engagementId}/diagnostics`, {})).status).toBe(409);
    expect((await staff.put(`/api/clients/${clientId}/profile`, profile({ naicsCode: '5' }))).status).toBe(400);
    expect((await staff.put(`/api/clients/${clientId}/profile`, profile({ naicsCode: '1234567' }))).status).toBe(400);
    expect((await staff.put(`/api/clients/${clientId}/profile`, profile({ naicsCode: '53ab' }))).status).toBe(400);
    expect((await staff.put(`/api/clients/${clientId}/profile`, profile({ stageSituations: [] }))).status).toBe(400);
    expect((await staff.put(`/api/clients/${clientId}/profile`, profile({ stageSituations: ['booming'] }))).status).toBe(400);
    expect((await staff.put(`/api/clients/${clientId}/profile`, profile({ industryText: '  ' }))).status).toBe(400);
    // Unknown fields are refused, not ignored.
    expect((await staff.put(`/api/clients/${clientId}/profile`, profile({ revenue: 100 }))).status).toBe(400);
    const v1 = ok(await staff.put(`/api/clients/${clientId}/profile`, profile()), 'profile v1');
    expect(v1.version).toBe(1);
    // Each save is a new version; a stale base is refused.
    expect((await staff.put(`/api/clients/${clientId}/profile`, profile({ naicsCode: '532289' }))).status).toBe(409);
    const v2 = ok(await staff.put(`/api/clients/${clientId}/profile`, profile({ basedOnVersion: 1, naicsCode: '532289' })), 'profile v2');
    expect(v2.version).toBe(2);
    const got = ok(await manager.get(`/api/clients/${clientId}/profile`));
    expect(got.profile.industry_text).toBe('mobile sauna rental');
    expect(got.profile.naics_code).toBe('532289');
    expect(got.versions.map((x: any) => x.version)).toEqual([2, 1]);
    // The database enforces the same rules.
    await expect(h.db.query(`update ops.business_profiles set naics_code='1' where client_id=$1`, [clientId])).rejects.toThrow(/check/);
    await expect(h.db.query(`update ops.business_profiles set stage_situations='{booming}' where client_id=$1`, [clientId])).rejects.toThrow(/check/);
  });

  it('an idea-stage profile with no financial data completes; missing history becomes unknown findings', async () => {
    const d = ok(await staff.post(`/api/engagements/${engagementId}/diagnostics`, {}), 'create');
    diagId = d.id;
    expect(d.version).toBe(1);
    // Only one open draft per engagement.
    expect((await manager.post(`/api/engagements/${engagementId}/diagnostics`, {})).status).toBe(409);
    const view = ok(await staff.get(`/api/diagnostics/${diagId}`));
    expect(view.diagnostic.profile_version).toBe(2);
    const unknowns = view.findings.filter((f: any) => f.kind === 'unknown');
    expect(unknowns.map((f: any) => f.dimension).sort()).toEqual(['payments_billing', 'pricing_profitability', 'retention', 'sales_conversion']);
    expect(view.report.unknowns).toHaveLength(4);
    expect(view.report.hard_blockers).toEqual([]);
    expect(ok(await staff.get(`/api/engagements/${engagementId}/diagnostic-readiness`))).toEqual({ diagnostic: 'draft' });
  });

  it('findings: dimension and kind validated; not-applicable needs a reason', async () => {
    expect((await staff.post(`/api/diagnostics/${diagId}/findings`, finding({ dimension: 'vibes' }))).status).toBe(400);
    expect((await staff.post(`/api/diagnostics/${diagId}/findings`, finding({ evidenceLabel: 'gut' }))).status).toBe(400);
    expect((await staff.post(`/api/diagnostics/${diagId}/findings`, finding({ notApplicable: true }))).status).toBe(400);
    expect((await staff.post(`/api/diagnostics/${diagId}/findings`, finding({ resolved: true }))).status).toBe(400);
    ids.opp = ok(await staff.post(`/api/diagnostics/${diagId}/findings`, finding())).id;
    ids.problem = ok(await staff.post(`/api/diagnostics/${diagId}/findings`, finding({ dimension: 'web_presence', kind: 'problem', statement: 'No website or booking page.', evidenceLabel: 'verified', evidence: { source: 'discovery call', date: '2026-12-01' }, rootCauseHypothesis: 'Not launched yet.', severity: 3 }))).id;
    ids.strength = ok(await manager.post(`/api/diagnostics/${diagId}/findings`, finding({ dimension: 'products_services', kind: 'strength', statement: 'Owner built the sauna trailer to code.', evidenceLabel: 'verified' }))).id;
    ids.blocker = ok(await staff.post(`/api/diagnostics/${diagId}/findings`, finding({ dimension: 'legal_industry_constraints', kind: 'blocker', statement: 'Event permit rules for mobile heat sources are unconfirmed.', evidenceLabel: 'research', evidence: { source: 'City permit page', url: 'https://example.test/permits' } }))).id;
    ids.specialist = ok(await staff.post(`/api/diagnostics/${diagId}/findings`, finding({ dimension: 'legal_industry_constraints', kind: 'specialist_needed', statement: 'Liability insurance needs a licensed broker.', evidenceLabel: 'verified' }))).id;
    ids.na = ok(await staff.post(`/api/diagnostics/${diagId}/findings`, finding({ dimension: 'staffing_training', kind: 'unknown', statement: 'No staff planned.', evidenceLabel: 'verified', notApplicable: true, notApplicableReason: 'Solo owner-operator' }))).id;
    ok(await staff.patch(`/api/diagnostic-findings/${ids.opp}`, { statement: 'Winter events want warm-up spaces nearby.' }));
  });

  it('recommendations need a rationale and a finding unless human-added', async () => {
    const base = { findingIds: [ids.problem], title: 'Booking website', decision: 'recommended', rationale: 'Customers cannot book today.' };
    expect((await staff.post(`/api/diagnostics/${diagId}/recommendations`, { ...base, rationale: '' })).status).toBe(400);
    expect((await staff.post(`/api/diagnostics/${diagId}/recommendations`, { ...base, rationale: '   ' })).status).toBe(400);
    const { rationale: _drop, ...noRationale } = base;
    void _drop;
    expect((await staff.post(`/api/diagnostics/${diagId}/recommendations`, noRationale)).status).toBe(400);
    expect((await staff.post(`/api/diagnostics/${diagId}/recommendations`, { ...base, findingIds: [] })).status).toBe(400);
    // A finding from another diagnostic (or made up) is refused.
    expect((await staff.post(`/api/diagnostics/${diagId}/recommendations`, { ...base, findingIds: ['00000000-0000-4000-8000-000000000000'] })).status).toBe(400);
    ids.rec = ok(await staff.post(`/api/diagnostics/${diagId}/recommendations`, { ...base, expectedImpact: 'Bookings start within 30 days', effortEstimate: '2 weeks', costEstimateMinor: 150000 })).id;
    ids.auto = ok(await staff.post(`/api/diagnostics/${diagId}/recommendations`, { findingIds: [ids.opp], itemKind: 'automation', itemCode: 'booking-reminders', title: 'Booking reminders', decision: 'optional', rationale: 'Reduces no-shows once bookings exist.' })).id;
    ids.human = ok(await staff.post(`/api/diagnostics/${diagId}/recommendations`, { findingIds: [], humanAdded: true, title: 'Owner coaching call', decision: 'recommended', rationale: 'Owner asked for a planning session.' })).id;
    ids.excl = ok(await staff.post(`/api/diagnostics/${diagId}/recommendations`, { findingIds: [ids.specialist], title: 'Insurance brokerage', decision: 'excluded', rationale: 'Licensed work: a broker, not us.' })).id;
    // The database refuses the same thing even if the server were bypassed.
    await expect(h.db.query(`update ops.diagnostic_recommendations set finding_ids='{}' where id=$1`, [ids.rec])).rejects.toThrow(/check/);
    await expect(h.db.query(`update ops.diagnostic_recommendations set rationale='' where id=$1`, [ids.rec])).rejects.toThrow(/check/);
    // A finding that is the only basis of a recommendation cannot be removed.
    expect((await staff.del(`/api/diagnostic-findings/${ids.problem}`)).status).toBe(409);
    expect((await staff.patch(`/api/diagnostic-recommendations/${ids.rec}`, { findingIds: [] })).status).toBe(400);
  });

  it('roadmap 30/60/90 with dependencies', async () => {
    expect((await staff.post(`/api/diagnostics/${diagId}/roadmap`, { windowDays: 45, title: 'x' })).status).toBe(400);
    ids.r30 = ok(await staff.post(`/api/diagnostics/${diagId}/roadmap`, { windowDays: 30, title: 'Launch booking page', recommendationId: ids.rec })).id;
    ids.r60 = ok(await staff.post(`/api/diagnostics/${diagId}/roadmap`, { windowDays: 60, title: 'Turn on reminders', dependsOn: [ids.r30], recommendationId: ids.auto })).id;
    ids.r90 = ok(await staff.post(`/api/diagnostics/${diagId}/roadmap`, { windowDays: 90, title: 'Review first season' })).id;
    expect((await staff.patch(`/api/diagnostic-roadmap-items/${ids.r30}`, { dependsOn: [ids.r30] })).status).toBe(400);
    ok(await staff.del(`/api/diagnostic-roadmap-items/${ids.r90}`));
    ids.r90 = ok(await staff.post(`/api/diagnostics/${diagId}/roadmap`, { windowDays: 90, title: 'Review first season', dependsOn: [ids.r60] })).id;
  });

  it('assembles the report sections from rows', async () => {
    const { report: r } = ok(await staff.get(`/api/diagnostics/${diagId}`));
    expect(Object.keys(r)).toEqual(expect.arrayContaining(['executive_summary', 'situation', 'verified_findings', 'assumptions_to_confirm', 'strengths', 'problems', 'opportunities', 'hard_blockers',
      'unknowns', 'specialists_needed', 'recommended_services', 'recommended_automations', 'effort_and_cost_assumptions', 'expected_impact', 'dependencies', 'roadmap', 'owner_decisions_required', 'draft_proposal']));
    expect(r.executive_summary.industry).toBe('mobile sauna rental');
    expect(r.situation.stage_situations).toEqual(['idea']);
    expect(r.assumptions_to_confirm.map((f: any) => f.id)).toEqual([ids.opp]);
    expect(r.strengths.map((f: any) => f.id)).toEqual([ids.strength]);
    expect(r.problems[0]).toMatchObject({ id: ids.problem, root_cause_hypothesis: 'Not launched yet.' });
    expect(r.hard_blockers.map((f: any) => f.id)).toEqual([ids.blocker]);
    expect(r.specialists_needed.map((f: any) => f.id)).toEqual([ids.specialist]);
    expect(r.not_applicable).toEqual([{ dimension: 'staffing_training', reason: 'Solo owner-operator' }]);
    // Not-applicable rows are not counted as findings.
    expect(r.unknowns).toHaveLength(4);
    expect(r.recommended_services.map((x: any) => x.title).sort()).toEqual(['Booking website', 'Owner coaching call']);
    expect(r.recommended_automations.map((x: any) => x.title)).toEqual(['Booking reminders']);
    expect(r.excluded.map((x: any) => x.title)).toEqual(['Insurance brokerage']);
    expect(r.effort_and_cost_assumptions[0]).toMatchObject({ title: 'Booking website', cost_status: 'unapproved' });
    expect(r.expected_impact[0]).toMatchObject({ evidence_label: 'hypothesis' });
    expect(r.roadmap['30'].map((x: any) => x.title)).toEqual(['Launch booking page']);
    expect(r.roadmap['60'][0].depends_on).toEqual(['Launch booking page']);
    expect(r.dependencies.map((x: any) => x.title).sort()).toEqual(['Review first season', 'Turn on reminders']);
    expect(r.owner_decisions_required.join(' ')).toMatch(/Approve this diagnostic/);
    expect(r.owner_decisions_required.join(' ')).toMatch(/hard blocker/);
    // Resolving the blocker removes it from hard blockers.
    ok(await staff.patch(`/api/diagnostic-findings/${ids.blocker}`, { resolved: true }));
    expect(ok(await staff.get(`/api/diagnostics/${diagId}`)).report.hard_blockers).toEqual([]);
    ok(await staff.patch(`/api/diagnostic-findings/${ids.blocker}`, { resolved: false }));
  });

  it('buildReport is a pure view over rows', () => {
    const r = buildReport({ diagnostic: { status: 'draft', profile_version: 1, engagement_id: 'e' }, profile: null, findings: [], recommendations: [], roadmap: [] });
    expect(r.hard_blockers).toEqual([]);
    expect(r.roadmap[30]).toEqual([]);
  });

  it('permissions: out-of-scope staff 404, clients refused, staff cannot approve', async () => {
    expect((await outsider.get(`/api/clients/${clientId}/profile`)).status).toBe(404);
    expect((await outsider.put(`/api/clients/${clientId}/profile`, profile({ basedOnVersion: 2 }))).status).toBe(404);
    expect((await outsider.get(`/api/engagements/${engagementId}/diagnostics`)).status).toBe(404);
    expect((await outsider.get(`/api/diagnostics/${diagId}`)).status).toBe(404);
    expect((await outsider.post(`/api/diagnostics/${diagId}/findings`, finding())).status).toBe(404);
    expect((await outsider.patch(`/api/diagnostic-findings/${ids.opp}`, { statement: 'x' })).status).toBe(404);
    expect((await outsider.del(`/api/diagnostic-recommendations/${ids.rec}`)).status).toBe(404);
    expect((await outsider.post(`/api/diagnostics/${diagId}/submit`, {})).status).toBe(404);
    // Missing looks the same as not yours.
    expect((await outsider.get(`/api/diagnostics/00000000-0000-4000-8000-000000000000`)).status).toBe(404);
    for (const r of [
      await clientUser.get(`/api/clients/${clientId}/profile`),
      await clientUser.get(`/api/diagnostics/${diagId}`),
      await clientUser.post(`/api/diagnostics/${diagId}/findings`, finding()),
    ]) expect(r.status).toBe(403);
  });

  it('submit freezes edits; approval binds the hash; stale hash refused', async () => {
    const sub = ok(await staff.post(`/api/diagnostics/${diagId}/submit`, {}), 'submit');
    expect(sub.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect((await staff.post(`/api/diagnostics/${diagId}/findings`, finding())).status).toBe(409);
    expect((await staff.patch(`/api/diagnostic-findings/${ids.opp}`, { statement: 'changed' })).status).toBe(409);
    expect((await manager.del(`/api/diagnostic-recommendations/${ids.rec}`)).status).toBe(409);
    expect((await staff.post(`/api/diagnostics/${diagId}/roadmap`, { windowDays: 30, title: 'late' })).status).toBe(409);
    expect((await staff.post(`/api/diagnostics/${diagId}/submit`, {})).status).toBe(409);
    const a = await approvalFor(diagId);
    expect(a.subject_hash).toBe(sub.contentHash);
    // Staff and managers cannot decide.
    expect((await staff.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash })).status).toBe(403);
    expect((await manager.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash })).status).toBe(403);
    // The owner opened an older view: refused.
    expect((await owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: 'f'.repeat(64) })).status).toBe(409);
    // Rejecting returns it to draft so it can be fixed.
    expect(ok(await owner.post(`/api/approvals/${a.id}/decide`, { approve: false, reason: 'Confirm demand first', subjectHash: a.subject_hash })).status).toBe('rejected');
    expect(ok(await staff.get(`/api/diagnostics/${diagId}`)).diagnostic.status).toBe('draft');
    ok(await staff.patch(`/api/diagnostic-findings/${ids.opp}`, { evidenceLabel: 'verified', evidence: { source: 'Three event planners on calls' } }));
    // Submitted again; a row changed behind the server's back: the approval is invalidated, not applied.
    ok(await staff.post(`/api/diagnostics/${diagId}/submit`, {}));
    const b = await approvalFor(diagId);
    await h.db.query(`update ops.diagnostic_findings set statement='tampered' where id=$1`, [ids.opp]);
    const inv = ok(await owner.post(`/api/approvals/${b.id}/decide`, { approve: true, subjectHash: b.subject_hash }));
    expect(inv.status).toBe('invalidated');
    expect(ok(await staff.get(`/api/diagnostics/${diagId}`)).diagnostic.status).toBe('draft');
    ok(await staff.patch(`/api/diagnostic-findings/${ids.opp}`, { statement: 'Winter events want warm-up spaces nearby.' }));
    // Clean submit and approve.
    const sub3 = ok(await staff.post(`/api/diagnostics/${diagId}/submit`, {}));
    const c = await approvalFor(diagId);
    expect(c.subject_hash).toBe(sub3.contentHash);
    expect(ok(await owner.post(`/api/approvals/${c.id}/decide`, { approve: true, subjectHash: c.subject_hash })).status).toBe('approved');
    const v = ok(await staff.get(`/api/diagnostics/${diagId}`));
    expect(v.diagnostic.status).toBe('approved');
    expect(v.diagnostic.content_hash).toBe(c.subject_hash);
    expect(ok(await staff.get(`/api/engagements/${engagementId}/diagnostic-readiness`))).toEqual({ diagnostic: 'approved' });
    // Approval never moves the engagement stage.
    expect((await h.db.query(`select stage from ops.engagements where id=$1`, [engagementId])).rows[0].stage).toBe('lead');
    // Approved rows are frozen.
    expect((await staff.patch(`/api/diagnostic-findings/${ids.opp}`, { statement: 'x' })).status).toBe(409);
  });

  it('a new version copies the rows and supersedes the old one on approval', async () => {
    const nv = ok(await staff.post(`/api/diagnostics/${diagId}/new-version`, {}), 'new version');
    expect(nv.version).toBe(2);
    // Only one open version at a time, by either path.
    expect((await staff.post(`/api/diagnostics/${diagId}/new-version`, {})).status).toBe(409);
    expect((await staff.post(`/api/engagements/${engagementId}/diagnostics`, {})).status).toBe(409);
    // A draft is edited directly, not copied.
    expect((await staff.post(`/api/diagnostics/${nv.id}/new-version`, {})).status).toBe(409);
    const v3 = ok(await staff.get(`/api/diagnostics/${nv.id}`));
    const v1 = ok(await staff.get(`/api/diagnostics/${diagId}`));
    expect(v3.findings).toHaveLength(v1.findings.length);
    expect(v3.recommendations).toHaveLength(v1.recommendations.length);
    // Links were remapped to the copied rows.
    const copiedIds = new Set(v3.findings.map((f: any) => f.id));
    for (const r of v3.recommendations) for (const f of r.finding_ids) expect(copiedIds.has(f)).toBe(true);
    const r60 = v3.roadmap.find((x: any) => x.window_days === 60);
    expect(v3.roadmap.map((x: any) => x.id)).toContain(r60.depends_on[0]);
    expect(v3.report.roadmap['60'][0].depends_on).toEqual(['Launch booking page']);
    ok(await staff.post(`/api/diagnostics/${nv.id}/findings`, finding({ dimension: 'social', kind: 'opportunity', statement: 'Short videos of the sauna in snow.' })));
    // The old approved version stays approved until the new one is approved.
    expect(ok(await staff.get(`/api/engagements/${engagementId}/diagnostic-readiness`))).toEqual({ diagnostic: 'approved' });
    ok(await staff.post(`/api/diagnostics/${nv.id}/submit`, {}));
    const a = await approvalFor(nv.id);
    expect(ok(await owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash })).status).toBe('approved');
    const after = ok(await staff.get(`/api/engagements/${engagementId}/diagnostics`));
    expect(after.diagnostics.map((d: any) => [d.version, d.status])).toEqual([[2, 'approved'], [1, 'superseded']]);
  });

  it('writes audit rows for create, submit, approve and profile saves', async () => {
    const rows = (await h.db.query(`select action, outcome from ops.audit_events where action like 'diagnostic.%' or action like 'business_profile.%' or (action='approval.decide' and metadata->>'kind'='diagnostic') order by occurred_at`)).rows;
    const actions = rows.map((r) => r.action);
    for (const a of ['business_profile.save', 'diagnostic.create', 'diagnostic.submit', 'diagnostic.reject', 'diagnostic.approve', 'diagnostic.new_version', 'approval.decide']) expect(actions).toContain(a);
    // The staff approval attempt was recorded as a denial.
    expect((await h.db.query(`select count(*)::int n from ops.audit_events where action='approval.decide' and outcome='denied'`)).rows[0].n).toBeGreaterThan(0);
  });

  it('the approvals kind check gains `diagnostic` and the down migration removes it', async () => {
    const def = (await h.db.query(`select pg_get_constraintdef(oid) d from pg_constraint where conname='approvals_kind_check'`)).rows[0].d as string;
    expect(def).toMatch(/diagnostic/);
    expect(def).toMatch(/document_send/);
    // Down with live data (diagnostic approvals exist), then up again.

    expect(await rollbackTo(h.db, '0014_scheduling')).toEqual(expect.arrayContaining(['0016_question_modules', '0015_diagnostics']));
    const back = (await h.db.query(`select pg_get_constraintdef(oid) d from pg_constraint where conname='approvals_kind_check'`)).rows[0].d as string;
    expect(back).not.toMatch(/diagnostic/);
    expect((await h.db.query(`select to_regclass('ops.diagnostics') t`)).rows[0].t).toBeNull();
    expect(await migrate(h.db)).toEqual(expect.arrayContaining(['0015_diagnostics', '0016_question_modules']));
    expect((await h.db.query(`select to_regclass('ops.diagnostics') t`)).rows[0].t).not.toBeNull();
  });
});
