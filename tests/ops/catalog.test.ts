import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, type Harness, type Session } from './harness';
import { migrate, rollbackTo } from '../../server/ops/db';
import { parseCsv } from '../../server/ops/catalog';

// DEV-130 / DEV-160 / DEV-161 schema parts: service catalog, module
// registry, connectors and installations. SYNTHETIC fixtures only: every
// code, name and amount below is made up for the test and says so. The
// real catalogs come from the owner later; the tables ship empty.

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

describeDb('service catalog, module registry and installations', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  let staff: Session;
  let clientUser: Session;
  let clientId: string;
  const st: Record<string, any> = {};

  const approval = async (kind: string, subjectId: string) => {
    const list = ok(await owner.get('/api/approvals')) as Array<{ id: string; kind: string; subject_id: string; subject_hash: string }>;
    return list.find((a) => a.kind === kind && a.subject_id === subjectId);
  };
  const approve = async (kind: string, subjectId: string) => {
    const a = (await approval(kind, subjectId))!;
    return ok(await owner.post(`/api/approvals/${a.id}/decide`, { approve: true, subjectHash: a.subject_hash }), 'decide');
  };

  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@example.test', 'owner');
    manager = await h.user('manager@example.test', 'manager');
    staff = await h.user('staff@example.test', 'staff');
    clientId = (await h.db.query(`insert into ops.clients (organization_id, name, normalized_name) values ($1,'Synthetic Client Co','synthetic client co') returning id`, [h.orgId])).rows[0].id;
    clientUser = await h.user('client@synthetic.example', 'client', { clientId });
    // Step-up stays fresh for OPS_STEP_UP_MINUTES; the test runs in seconds.
    await owner.stepUp();
    await staff.stepUp();
  });
  afterAll(async () => { await h?.close(); });

  it('ships empty: no families, items, modules, connectors, installations or grants', async () => {
    for (const t of ['service_families', 'catalog_items', 'catalog_item_versions', 'automation_modules', 'automation_module_versions', 'integration_connectors', 'client_module_installations', 'execution_grants', 'execution_usage']) {
      expect((await h.db.query(`select count(*)::int n from ops.${t}`)).rows[0].n, t).toBe(0);
    }
  });

  it('clients are refused; staff read but cannot edit', async () => {
    expect((await clientUser.get('/api/catalog/items')).status).toBe(403);
    expect((await clientUser.get('/api/modules')).status).toBe(403);
    expect((await clientUser.get('/api/connectors')).status).toBe(403);
    expect((await clientUser.post('/api/catalog/families', { key: 'synthetic_x', title: 'X' })).status).toBe(403);
    expect(ok(await staff.get('/api/catalog/items'))).toEqual([]);
    expect((await staff.post('/api/catalog/families', { key: 'synthetic_x', title: 'X' })).status).toBe(403);
    ok(await manager.post('/api/catalog/families', { key: 'synthetic_family', title: 'Synthetic test family' }), 'family');
  });

  it('validates execution modes, complexity, ranges and secrets', async () => {
    const base = { code: 'TEST-01', name: 'Synthetic test service A', familyKey: 'synthetic_family', phase: 'synthetic phase', complexity: 'basic' };
    expect((await manager.post('/api/catalog/items', { ...base, content: { executionModes: [] } })).status).toBe(400);
    expect((await manager.post('/api/catalog/items', { ...base, content: { executionModes: ['robot'] } })).status).toBe(400);
    expect((await manager.post('/api/catalog/items', { ...base, content: { executionModes: ['ai_agent', 'ai_agent'] } })).status).toBe(400);
    expect((await manager.post('/api/catalog/items', { ...base, complexity: 'expert' })).status).toBe(400);
    expect((await manager.post('/api/catalog/items', { ...base, tier: 'growth' })).status).toBe(400);
    expect((await manager.post('/api/catalog/items', { ...base, content: { priceMinMinor: 200, priceMaxMinor: 100 } })).status).toBe(400);
    expect((await manager.post('/api/catalog/items', { ...base, content: { description: 'use api_key: abc123' } })).status).toBe(400);
    expect((await manager.post('/api/catalog/items', { ...base, familyKey: 'nope' })).status).toBe(400);
    const r = ok(await manager.post('/api/catalog/items', { ...base, content: { description: 'Synthetic fixture description', priceMinMinor: 100, priceMaxMinor: 200 } }), 'create');
    st.itemId = r.id;
    st.v1 = r.versionId;
    const got = ok(await staff.get(`/api/catalog/items/${st.itemId}`));
    const v = got.versions[0];
    expect(v.status).toBe('draft');
    expect(v.content.executionModes).toEqual(['owner_manual', 'human_delegate']);
    expect(v.price_status).toBe('unapproved');
    expect(v.needs_owner_input).toEqual(expect.arrayContaining(['workflow', 'costEstimateMinor', 'acceptanceCriteria', 'unit']));
    expect(v.needs_owner_input).not.toContain('description');
    // The database enforces the same rules.
    await expect(h.db.query(`update ops.catalog_item_versions set execution_modes='{}' where id=$1`, [st.v1])).rejects.toThrow(/check/);
    await expect(h.db.query(`update ops.catalog_item_versions set execution_modes='{robot}' where id=$1`, [st.v1])).rejects.toThrow(/check/);
    await expect(h.db.query(`update ops.catalog_items set complexity='expert' where id=$1`, [st.itemId])).rejects.toThrow(/check/);
    // Codes are unique and never reused.
    expect((await manager.post('/api/catalog/items', base)).status).toBe(409);
  });

  it('a draft is not usable in a proposal; approval is hash-bound and owner-only', async () => {
    expect(ok(await staff.get(`/api/catalog/versions/${st.v1}/usable`)).usable).toBe(false);
    expect((await staff.post(`/api/catalog/versions/${st.v1}/submit`, {})).status).toBe(403);
    const sub = ok(await manager.post(`/api/catalog/versions/${st.v1}/submit`, {}), 'submit');
    // Staff and managers cannot decide.
    expect((await staff.post(`/api/approvals/${sub.approvalId}/decide`, { approve: true, subjectHash: sub.contentHash })).status).toBe(403);
    expect((await manager.post(`/api/approvals/${sub.approvalId}/decide`, { approve: true, subjectHash: sub.contentHash })).status).toBe(403);
    // A stale hash is refused.
    expect((await owner.post(`/api/approvals/${sub.approvalId}/decide`, { approve: true, subjectHash: 'f'.repeat(64) })).body.code).toBe('changed');
    // Editing the draft (or the item) after submitting invalidates the request.
    ok(await manager.patch(`/api/catalog/versions/${st.v1}`, { costEstimateMinor: 50 }), 'edit');
    expect(await approval('catalog_version', st.v1)).toBeUndefined();
    expect((await owner.post(`/api/approvals/${sub.approvalId}/decide`, { approve: true, subjectHash: sub.contentHash })).body.code).toBe('decided');
    const sub2 = ok(await manager.post(`/api/catalog/versions/${st.v1}/submit`, {}));
    ok(await manager.patch(`/api/catalog/items/${st.itemId}`, { unit: 'flat' }), 'item edit');
    expect(await approval('catalog_version', st.v1)).toBeUndefined();
    expect((await owner.post(`/api/approvals/${sub2.approvalId}/decide`, { approve: true, subjectHash: sub2.contentHash })).body.code).toBe('decided');
    ok(await manager.post(`/api/catalog/versions/${st.v1}/submit`, {}));
    expect((await approve('catalog_version', st.v1)).status).toBe('approved');
    const use = ok(await staff.get(`/api/catalog/versions/${st.v1}/usable`));
    expect(use).toEqual({ usable: true, reason: null });
    const row = (await h.db.query(`select status, approved_by, approved_at from ops.catalog_item_versions where id=$1`, [st.v1])).rows[0];
    expect(row.status).toBe('approved');
    expect(row.approved_by).toBe(owner.membershipId);
    expect(row.approved_at).not.toBeNull();
    // Approved content is never edited in place.
    expect((await manager.patch(`/api/catalog/versions/${st.v1}`, { costEstimateMinor: 60 })).status).toBe(409);
  });

  it('a new version needs re-approval; changing the item makes the approval stale', async () => {
    const v2 = ok(await manager.post(`/api/catalog/items/${st.itemId}/versions`, { priceMaxMinor: 300, executionModes: ['owner_manual', 'human_delegate', 'ai_agent'] }), 'v2');
    expect(v2.version).toBe(2);
    expect((await manager.post(`/api/catalog/items/${st.itemId}/versions`, {})).status).toBe(409); // one open draft
    expect(ok(await staff.get(`/api/catalog/versions/${v2.id}/usable`)).usable).toBe(false);
    expect(ok(await staff.get(`/api/catalog/versions/${st.v1}/usable`)).usable).toBe(true);
    ok(await manager.post(`/api/catalog/versions/${v2.id}/submit`, {}));
    await approve('catalog_version', v2.id);
    expect(ok(await staff.get(`/api/catalog/versions/${v2.id}/usable`)).usable).toBe(true);
    expect(ok(await staff.get(`/api/catalog/versions/${st.v1}/usable`)).usable).toBe(false);
    const item = ok(await staff.get(`/api/catalog/items/${st.itemId}`));
    expect(item.versions.map((v: any) => [v.version, v.status])).toEqual([[2, 'approved'], [1, 'retired']]);
    // Phase and complexity are separate fields; changing one after approval
    // makes the approved version unusable until a new version is approved.
    ok(await manager.patch(`/api/catalog/items/${st.itemId}`, { complexity: 'advanced' }));
    const u = ok(await staff.get(`/api/catalog/versions/${v2.id}/usable`));
    expect(u.usable).toBe(false);
    expect(u.reason).toMatch(/changed after approval/);
    const v3 = ok(await manager.post(`/api/catalog/items/${st.itemId}/versions`, {}));
    ok(await manager.post(`/api/catalog/versions/${v3.id}/submit`, {}));
    await approve('catalog_version', v3.id);
    expect(ok(await staff.get(`/api/catalog/versions/${v3.id}/usable`)).usable).toBe(true);
    st.v3 = v3.id;
  });

  it('import dry run writes nothing to the catalog; apply (owner + step-up) creates drafts only', async () => {
    const before = (await h.db.query(`select (select count(*) from ops.catalog_items)::int i, (select count(*) from ops.catalog_item_versions)::int v, (select count(*) from ops.service_families)::int f`)).rows[0];
    const rows = [
      { code: 'TEST-10', name: 'Synthetic imported service', familyKey: 'synthetic_imported', familyTitle: 'Synthetic imported family', complexity: 'intermediate', sourceRef: 'synthetic-fixture §1', content: { description: 'Synthetic', executionModes: ['owner_manual', 'ai_agent'] } },
      { code: 'bad code', name: 'Malformed', familyKey: 'synthetic_family', sourceRef: 'synthetic-fixture §2' },
      { code: 'TEST-11', name: 'Missing source', familyKey: 'synthetic_family' },
      { code: 'TEST-12', name: 'Unknown family', familyKey: 'synthetic_missing', sourceRef: 'synthetic-fixture §3' },
      { code: 'TEST-10', name: 'Repeat', familyKey: 'synthetic_family', sourceRef: 'synthetic-fixture §4' },
      { code: 'TEST-13', name: 'Bad modes', familyKey: 'synthetic_family', sourceRef: 'synthetic-fixture §5', content: { executionModes: ['robot'] } },
    ];
    const dry = ok(await manager.post('/api/catalog/import/dry-run', { format: 'json', rows }), 'dry run');
    expect(dry.status).toBe('dry_run');
    expect(dry.manifest.total).toBe(6);
    expect(dry.manifest.accepted).toBe(1);
    expect(dry.manifest.rejected.map((r: any) => r.line).sort()).toEqual([2, 3, 4, 5, 6]);
    expect(dry.manifest.families_to_create).toEqual(['synthetic_imported']);
    const after = (await h.db.query(`select (select count(*) from ops.catalog_items)::int i, (select count(*) from ops.catalog_item_versions)::int v, (select count(*) from ops.service_families)::int f`)).rows[0];
    expect(after).toEqual(before);
    // Same source → same batch.
    expect(ok(await manager.post('/api/catalog/import/dry-run', { format: 'json', rows })).batchId).toBe(dry.batchId);
    expect((await manager.post(`/api/catalog/import/${dry.batchId}/apply`, {})).status).toBe(403);
    const applied = ok(await owner.post(`/api/catalog/import/${dry.batchId}/apply`, {}), 'apply');
    expect(applied).toMatchObject({ created: 1, versions: 1, replayed: false });
    const v = (await h.db.query(`select v.status, v.source, v.source_ref, v.import_batch_id, v.execution_modes from ops.catalog_item_versions v join ops.catalog_items i on i.id=v.item_id where i.code='TEST-10'`)).rows;
    expect(v).toEqual([{ status: 'draft', source: 'import', source_ref: 'synthetic-fixture §1', import_batch_id: dry.batchId, execution_modes: ['owner_manual', 'ai_agent'] }]);
    expect(ok(await owner.post(`/api/catalog/import/${dry.batchId}/apply`, {})).replayed).toBe(true);
    // Re-importing identical content adds nothing.
    const again = ok(await manager.post('/api/catalog/import/dry-run', { format: 'json', source: 'owner_catalog', rows: [rows[0]] }));
    expect(again.manifest.unchanged).toEqual([]);
    expect(again.manifest.rejected[0].reason).toMatch(/open draft/);
  });

  it('CSV import parses quoted cells and lists, and reports malformed rows', async () => {
    expect(parseCsv('a,"b,c","d ""e"""\r\n1,2,3\n')).toEqual([['a', 'b,c', 'd "e"'], ['1', '2', '3']]);
    const csv = [
      'code,name,family_key,phase,complexity,unit,source_ref,description,execution_modes,price_min_minor,price_max_minor,dependencies',
      'TEST-20,"Synthetic CSV service, one",synthetic_family,synthetic phase,basic,flat,synthetic.csv row 2,"Synthetic, quoted",owner_manual|human_delegate|ai_agent,10,20,TEST-01',
      'TEST-21,Synthetic CSV service two,synthetic_family,,advanced,monthly,synthetic.csv row 3,,owner_manual,,,',
    ].join('\n');
    const dry = ok(await manager.post('/api/catalog/import/dry-run', { format: 'csv', source: 'owner_catalog', csv }), 'csv dry run');
    expect(dry.manifest.accepted).toBe(1);
    expect(dry.manifest.rejected).toEqual([expect.objectContaining({ line: 2, code: 'TEST-21', reason: expect.stringMatching(/unit/) })]);
    ok(await owner.post(`/api/catalog/import/${dry.batchId}/apply`, {}));
    const row = (await h.db.query(`select i.name, v.description, v.execution_modes, v.price_min_minor, v.dependencies, v.source, v.status from ops.catalog_items i join ops.catalog_item_versions v on v.item_id=i.id where i.code='TEST-20'`)).rows[0];
    expect(row).toEqual({ name: 'Synthetic CSV service, one', description: 'Synthetic, quoted', execution_modes: ['owner_manual', 'human_delegate', 'ai_agent'], price_min_minor: '10', dependencies: ['TEST-01'], source: 'owner_catalog', status: 'draft' });
  });

  it('a retired code is never reused', async () => {
    expect((await manager.post(`/api/catalog/items/${st.itemId}/retire`, {})).status).toBe(403);
    ok(await owner.post(`/api/catalog/items/${st.itemId}/retire`, {}));
    expect(ok(await staff.get(`/api/catalog/versions/${st.v3}/usable`)).usable).toBe(false);
    expect((await manager.post('/api/catalog/items', { code: 'TEST-01', name: 'Again', familyKey: 'synthetic_family' })).status).toBe(409);
    const dry = ok(await manager.post('/api/catalog/import/dry-run', { format: 'json', rows: [{ code: 'TEST-01', name: 'Synthetic test service A', familyKey: 'synthetic_family', sourceRef: 'synthetic' }] }));
    expect(dry.manifest.rejected[0].reason).toMatch(/retired/);
  });

  it('connectors store credential NAMES only and are never live by default', async () => {
    const c = { key: 'synthetic_provider', name: 'Synthetic provider (test fixture)', providerKind: 'synthetic', capabilities: ['send_test'] };
    for (const bad of [['sk_live_abc123'], ['stripe_secret_key'], ['AKIAIOSFODNN7EXAMPLE'], ['WHSEC123ABCDEFGHIJKLMNOPQRSTUV'], ['API KEY']]) {
      expect((await manager.post('/api/connectors', { ...c, credentialRefNames: bad })).status, bad[0]).toBe(400);
    }
    expect((await manager.post('/api/connectors', { ...c, notes: 'password: hunter2' })).status).toBe(400);
    const r = ok(await manager.post('/api/connectors', { ...c, credentialRefNames: ['SYNTH_PROVIDER_API_KEY'], flagName: 'OPS_FLAG_SYNTH_PROVIDER' }), 'connector');
    expect(r.status).toBe('planned');
    st.connectorId = r.id;
    await expect(h.db.query(`update ops.integration_connectors set credential_ref_names='{sk_live_x}' where id=$1`, [r.id])).rejects.toThrow(/check/);
    await expect(h.db.query(`update ops.integration_connectors set status='live' where id=$1`, [r.id])).rejects.toThrow(/check/);
    expect((await manager.patch(`/api/connectors/${r.id}`, { status: 'live_ready' })).status).toBe(403);
    expect((await owner.patch(`/api/connectors/${r.id}`, { status: 'live_ready' })).body.code).toBe('flag_off');
    ok(await manager.patch(`/api/connectors/${r.id}`, { status: 'fixture' }));
    expect(ok(await staff.get('/api/connectors'))[0]).toMatchObject({ key: 'synthetic_provider', status: 'fixture', flag_on: false, credential_ref_names: ['SYNTH_PROVIDER_API_KEY'] });
  });

  it('modules: available needs a code reference; installation needs an approved version', async () => {
    const content = {
      description: 'Synthetic module fixture', capabilities: ['synthetic_capability'], requiredConnectors: ['synthetic_provider'],
      setupChecklist: [{ key: 'connect', title: 'Connect the synthetic provider' }], consentRequirements: [{ key: 'recording', title: 'Synthetic consent' }],
      testScenarios: [{ key: 'happy', description: 'Synthetic happy path' }], runCostModel: { usageBasis: 'synthetic unit' },
    };
    expect((await manager.post('/api/modules', { code: 'SYNTH-01', name: 'Synthetic module', content: { ...content, requiredConnectors: ['Bad Key'] } })).status).toBe(400);
    const m = ok(await manager.post('/api/modules', { code: 'SYNTH-01', name: 'Synthetic module', featureFlag: 'OPS_FLAG_SYNTH_MODULE', content }), 'module');
    st.moduleId = m.id;
    st.mv = m.versionId;
    expect((await manager.patch(`/api/modules/${m.id}`, { implementationStatus: 'available' })).status).toBe(400);
    await expect(h.db.query(`update ops.automation_modules set implementation_status='available' where id=$1`, [m.id])).rejects.toThrow(/check/);
    const view = ok(await staff.get(`/api/modules/${m.id}`));
    expect(view.module.implementation_status).toBe('planned');
    expect(view.versions[0].needs_owner_input).toEqual(expect.arrayContaining(['workflow', 'acceptanceCriteria']));
    expect((await manager.post(`/api/clients/${clientId}/modules`, { moduleVersionId: m.versionId })).body.code).toBe('not_approved');
    ok(await manager.post(`/api/module-versions/${m.versionId}/submit`, {}));
    await approve('module_version', m.versionId);
    expect((await manager.post(`/api/clients/${clientId}/modules`, { moduleVersionId: m.versionId, config: { api_key: 'abc' } })).status).toBe(400);
    const inst = ok(await manager.post(`/api/clients/${clientId}/modules`, { moduleVersionId: m.versionId, connectorIds: [st.connectorId], config: { greeting: 'Synthetic hello' } }), 'install');
    expect(inst.status).toBe('planned');
    st.inst = inst.id;
    expect((await clientUser.get(`/api/clients/${clientId}/modules`)).status).toBe(403);
  });

  it('installation transitions are enforced; illegal moves are refused', async () => {
    const tr = async (s: Session, to: string, extra: Record<string, unknown> = {}) => {
      const cur = ok(await manager.get(`/api/module-installations/${st.inst}`)).installation.version;
      return s.post(`/api/module-installations/${st.inst}/transition`, { to, expectedVersion: cur, ...extra });
    };
    expect((await tr(manager, 'tested')).status).toBe(409); // skipping configured
    expect((await tr(manager, 'live')).status).toBe(403); // owner only
    expect((await tr(manager, 'configured')).body.error).toMatch(/connect/);
    ok(await manager.post(`/api/module-installations/${st.inst}/checklist`, { key: 'connect', done: true, evidence: 'synthetic evidence' }));
    expect((await manager.post(`/api/module-installations/${st.inst}/checklist`, { key: 'unknown', done: true })).status).toBe(400);
    expect((await tr(manager, 'configured')).body.error).toMatch(/consent:recording/);
    ok(await manager.post(`/api/module-installations/${st.inst}/checklist`, { key: 'consent:recording', done: true }));
    expect((await manager.post(`/api/module-installations/${st.inst}/transition`, { to: 'configured', expectedVersion: 1 })).body.code).toBe('stale');
    expect(ok(await tr(manager, 'configured')).status).toBe('configured');
    expect((await tr(manager, 'approved')).status).toBe(403);
    expect((await tr(owner, 'approved')).status).toBe(409); // skipping tested
    expect((await tr(manager, 'tested')).body.error).toMatch(/passing test/);
    const t = ok(await manager.post(`/api/module-installations/${st.inst}/test`, { results: [{ key: 'happy', passed: true }] }));
    expect(t.mode).toBe('fixture');
    expect(ok(await tr(manager, 'tested')).status).toBe('tested');
    expect(ok(await tr(owner, 'approved')).status).toBe('approved');
    // Fixture tests never count toward live; flag off; connector not live-ready.
    const live = await tr(owner, 'live');
    expect(live.status).toBe(409);
    expect(live.body.error).toMatch(/feature flag/);
    expect(live.body.error).toMatch(/fixture/);
    expect(live.body.error).toMatch(/live-ready/);
    expect((await tr(manager, 'paused')).status).toBe(400); // reason required
    expect(ok(await tr(manager, 'paused', { reason: 'Synthetic pause' })).status).toBe('paused');
    expect((await tr(manager, 'tested')).status).toBe(409); // resumes only where it paused
    expect(ok(await tr(owner, 'approved')).status).toBe('approved');
    expect(ok(await tr(manager, 'retired', { reason: 'Synthetic end' })).status).toBe('retired');
    expect((await tr(manager, 'planned')).status).toBe(409);
    const hist = ok(await manager.get(`/api/module-installations/${st.inst}`)).transitions.map((x: any) => x.to_status);
    expect(hist).toEqual(['planned', 'configured', 'tested', 'approved', 'paused', 'approved', 'retired']);
    await expect(h.db.query(`update ops.module_transitions set to_status='live' where installation_id=$1`, [st.inst])).rejects.toThrow(/append-only/);
    await expect(h.db.query(`update ops.client_module_installations set status='installed' where id=$1`, [st.inst])).rejects.toThrow(/check/);
    const denied = (await h.db.query(`select count(*)::int n from ops.audit_events where action='module_install.transition' and outcome='denied'`)).rows[0].n;
    expect(denied).toBeGreaterThan(3);
  });

  it('the approvals kind list gains the new kinds; migrations go down and up with data', async () => {
    const def = (await h.db.query(`select pg_get_constraintdef(oid) d from pg_constraint where conname='approvals_kind_check'`)).rows[0].d as string;
    for (const k of ['diagnostic', 'question_module', 'catalog_version', 'module_version', 'execution_grant']) expect(def).toContain(`'${k}'`);
    const rolled = await rollbackTo(h.db, '0016_question_modules');
    expect(rolled).toEqual(['0017_catalog_registry']);
    const back = (await h.db.query(`select pg_get_constraintdef(oid) d from pg_constraint where conname='approvals_kind_check'`)).rows[0].d as string;
    expect(back).toContain("'question_module'");
    expect(back).toContain("'diagnostic'");
    expect(back).not.toContain('catalog_version');
    expect((await h.db.query(`select to_regclass('ops.catalog_items') t`)).rows[0].t).toBeNull();
    expect((await h.db.query(`select count(*)::int n from ops.import_batches where source in ('catalog_items','automation_modules')`)).rows[0].n).toBe(0);
    expect(await migrate(h.db)).toEqual(['0017_catalog_registry']);
    expect((await h.db.query(`select count(*)::int n from ops.catalog_items`)).rows[0].n).toBe(0);
  });
});
