import { z } from 'zod';
import type { Queryable } from './db';
import { one, many, tx } from './db';
import type { Ctx } from './context';
import type { MembershipRef } from './context';
import { assertClientAccess, internal, requireOwnerStepUp, requireRole } from './authz';
import { audit } from './audit';
import { conflict, invalid, notFound } from './errors';
import { namedFlagOn } from './config';
import { SECRETISH } from './academy';
import {
  COMMON_COLUMNS, CODE_RE, FLAG_NAME_RE, FAMILY_KEY_RE, importApply, importDryRun, insertVersion, isUsable, moduleContentSchema,
  normalizeContent, rehashDraft, versionView, type ModuleContent, type RegistryDef, type RegistryImportDef,
} from './catalog';

// Automation module registry (DEV-160 schema part), reusable integration
// connectors and per-client installations (DEV-161 schema part); plan M-121
// and spec 12 §4. Tables ship empty: the owner supplies the module catalog.
//
// - A module version uses the same versioned, owner-approved machinery as
//   catalog items (catalog.ts); its run cost model is unapproved until the
//   owner approves the version.
// - integration_connectors are defined ONCE per provider/capability and
//   reused by every client; an installation binds to connectors by id.
//   Rows hold env-var NAMES (credential_ref_names) and never a secret.
// - Installations move through eight states, enforced here (TRANSITIONS).


export const MODULES: RegistryDef = {
  label: 'module',
  approvalKind: 'module_version',
  subjectType: 'automation_module_version',
  audit: 'module',
  parentTable: 'automation_modules',
  versionTable: 'automation_module_versions',
  parentFk: 'module_id',
  importSource: 'automation_modules',
  schema: moduleContentSchema as z.ZodType<Record<string, unknown>>,
  columns: [
    ...COMMON_COLUMNS,
    ['capabilities', 'capabilities', 'array'], ['requiredConnectors', 'required_connectors', 'array'], ['setupChecklist', 'setup_checklist', 'json'],
    ['consentRequirements', 'consent_requirements', 'json'], ['testScenarios', 'test_scenarios', 'json'], ['runCostModel', 'run_cost_model', 'object'],
  ],
  ownerInput: ['description', 'workflow', 'capabilities', 'setupChecklist', 'testScenarios', 'runCostModel', 'qualityStandards', 'acceptanceCriteria', 'outcomes'],
  parentSql: `select * from ops.automation_modules where id=$1 and organization_id=$2`,
  snapshot: (p) => ({ code: p.code, name: p.name, family: p.family_key ?? null, feature_flag: p.feature_flag ?? null }),
};

// ── Modules ──────────────────────────────────────────────────────────────
export interface ModuleInput { code: string; name: string; familyKey?: string | null; featureFlag?: string | null; content?: ModuleContent; sourceRef?: string | null }

export async function listModules(ctx: Ctx) {
  const m = internal(ctx);
  return many(ctx.db, `select a.id, a.code, a.name, a.family_key, a.implementation_status, a.code_ref, a.feature_flag, a.active, a.retired_at,
      (select json_build_object('id', v.id, 'version', v.version) from ops.automation_module_versions v where v.module_id=a.id and v.status='approved') as approved_version,
      (select json_build_object('id', v.id, 'version', v.version) from ops.automation_module_versions v where v.module_id=a.id and v.status='draft') as draft_version
     from ops.automation_modules a where a.organization_id=$1 order by a.code`, [m.organizationId]);
}

export async function getModule(ctx: Ctx, id: string) {
  const m = internal(ctx);
  const parent = await one<Record<string, unknown>>(ctx.db, MODULES.parentSql, [id, m.organizationId]);
  if (!parent) throw notFound('module');
  const versions = await many<Record<string, unknown>>(ctx.db, `select * from ops.automation_module_versions where module_id=$1 order by version desc`, [id]);
  const views = [];
  for (const v of versions) views.push({ ...versionView(MODULES, v), usable: v.status === 'approved' ? (await isUsable(ctx.db, MODULES, String(v.id), m.organizationId)).usable : false });
  return { module: { ...parent, flag_on: namedFlagOn(ctx.cfg, parent.feature_flag as string | null) }, versions: views };
}

export async function createModule(ctx: Ctx, i: ModuleInput) {
  const m = requireRole(ctx, 'owner', 'manager');
  const content = normalizeContent(MODULES, i.content ?? {});
  return tx(ctx.db, async (c) => {
    if (await one(c, `select 1 from ops.automation_modules where organization_id=$1 and code=$2`, [m.organizationId, i.code])) throw conflict('code_taken', `Code ${i.code} is taken or retired; codes are never reused.`);
    const row = (await one<{ id: string }>(c, `insert into ops.automation_modules (organization_id, code, name, family_key, feature_flag, created_by) values ($1,$2,$3,$4,$5,$6) returning id`,
      [m.organizationId, i.code, i.name, i.familyKey ?? null, i.featureFlag ?? null, m.id]))!;
    const parent = (await one<Record<string, unknown>>(c, MODULES.parentSql, [row.id, m.organizationId]))!;
    const v = await insertVersion(c, MODULES, m.organizationId, parent, content, m.id, { source: 'staff', sourceRef: i.sourceRef ?? null });
    await audit(c, ctx, { action: 'module.create', subjectType: 'automation_module', subjectId: row.id, outcome: 'succeeded', metadata: { code: i.code } });
    return { id: row.id, versionId: v.id, version: v.version };
  });
}

/** `available` needs a reference to code that exists (DEV-160 Fail rule). */
export async function updateModule(ctx: Ctx, id: string, p: { name?: string; familyKey?: string | null; featureFlag?: string | null; implementationStatus?: 'planned' | 'available'; codeRef?: string | null }) {
  const m = requireRole(ctx, 'owner', 'manager');
  return tx(ctx.db, async (c) => {
    const cur = await one<Record<string, unknown>>(c, `${MODULES.parentSql} for update`, [id, m.organizationId]);
    if (!cur) throw notFound('module');
    if (!cur.active) throw conflict('retired', 'This module is retired.');
    const status = p.implementationStatus ?? cur.implementation_status;
    const codeRef = p.codeRef !== undefined ? p.codeRef : cur.code_ref;
    if (status === 'available' && !codeRef) throw invalid('A module can be marked available only with a reference to the code that implements it.');
    await c.query(`update ops.automation_modules set name=$3, family_key=$4, feature_flag=$5, implementation_status=$6, code_ref=$7, updated_at=now() where id=$1 and organization_id=$2`,
      [id, m.organizationId, p.name ?? cur.name, p.familyKey !== undefined ? p.familyKey : cur.family_key, p.featureFlag !== undefined ? p.featureFlag : cur.feature_flag, status, codeRef]);
    await rehashDraft(c, MODULES, id, m.organizationId);
    await audit(c, ctx, { action: 'module.update', subjectType: 'automation_module', subjectId: id, outcome: 'succeeded', metadata: { fields: Object.keys(p) } });
    return { ok: true };
  });
}

export async function retireModule(ctx: Ctx, id: string) {
  return tx(ctx.db, async (c) => {
    const m = await requireOwnerStepUp(ctx, c, 'module.retire');
    const r = await c.query(`update ops.automation_modules set active=false, retired_at=coalesce(retired_at, now()), updated_at=now() where id=$1 and organization_id=$2`, [id, m.organizationId]);
    if (!r.rowCount) throw notFound('module');
    await c.query(`update ops.automation_module_versions set status='retired', updated_at=now() where module_id=$1 and status in ('approved','draft')`, [id]);
    await c.query(`update ops.approvals set status='invalidated', decided_at=now(), reason='module retired' where kind='module_version' and status='pending' and subject_id in (select id from ops.automation_module_versions where module_id=$1)`, [id]);
    await audit(c, ctx, { action: 'module.retire', subjectType: 'automation_module', subjectId: id, outcome: 'succeeded' });
    return { ok: true };
  });
}

export const moduleImportRow = z.object({
  code: z.string().regex(CODE_RE, 'code must look like AUTO-01'),
  name: z.string().trim().min(1).max(200),
  familyKey: z.string().regex(FAMILY_KEY_RE).nullish(),
  featureFlag: z.string().regex(FLAG_NAME_RE).nullish(),
  sourceRef: z.string().trim().min(1).max(300),
  content: moduleContentSchema.default({}),
}).strict();

export const MODULE_IMPORT: RegistryImportDef = {
  def: MODULES,
  rowSchema: moduleImportRow as unknown as z.ZodType<Record<string, unknown>>,
  parentFields: [['name', 'name'], ['familyKey', 'family_key'], ['featureFlag', 'feature_flag']],
  existing: (q, orgId, codes) => many(q, `select * from ops.automation_modules where organization_id=$1 and code = any($2)`, [orgId, codes]),
  createParent: async (c, orgId, actorId, row) => (await one<{ id: string }>(c,
    `insert into ops.automation_modules (organization_id, code, name, family_key, feature_flag, created_by) values ($1,$2,$3,$4,$5,$6) returning id`,
    [orgId, row.code, row.name, row.familyKey ?? null, row.featureFlag ?? null, actorId]))!.id,
};
export const moduleImportDryRun = (ctx: Ctx, i: Parameters<typeof importDryRun>[2]) => importDryRun(ctx, MODULE_IMPORT, i);
export const moduleImportApply = (ctx: Ctx, batchId: string) => importApply(ctx, MODULE_IMPORT, batchId);

// ── Connectors (one per provider/capability, reused by every client) ───
export const CREDENTIAL_NAME_RE = /^[A-Z][A-Z0-9_]*$/;

/** Names only. Refuses anything that looks like a secret value instead of
 *  the NAME of the variable that holds it. */
export function assertCredentialNames(names: string[]): void {
  for (const n of names) {
    if (!CREDENTIAL_NAME_RE.test(n) || n.length > 80) throw invalid('Credential references must be environment variable NAMES like STRIPE_SECRET_KEY, never values.');
    if (SECRETISH.test(n) || /^(AKIA|ASIA)[A-Z0-9]{12,}$/.test(n) || (n.length >= 24 && !n.includes('_'))) throw invalid('That looks like a secret value. Store the name of the variable that holds it.');
  }
}

function assertNoSecrets(value: unknown, what: string): void {
  const s = JSON.stringify(value ?? null);
  if (SECRETISH.test(s) || /"[^"]*(secret|token|password|api[_-]?key|private[_-]?key)[^"]*"\s*:\s*"[^"]+"/i.test(s)) throw invalid(`${what} looks like it contains a secret. Keep secrets in the environment and store only their names.`);
}

export interface ConnectorInput { key: string; name: string; providerKind: string; capabilities?: string[]; credentialRefNames?: string[]; flagName?: string | null; notes?: string | null }

export async function listConnectors(ctx: Ctx) {
  const m = internal(ctx);
  const rows = await many<Record<string, unknown>>(ctx.db, `select * from ops.integration_connectors where organization_id=$1 order by key`, [m.organizationId]);
  return rows.map((r) => ({ ...r, flag_on: namedFlagOn(ctx.cfg, r.flag_name as string | null) }));
}

export async function createConnector(ctx: Ctx, i: ConnectorInput) {
  const m = requireRole(ctx, 'owner', 'manager');
  assertCredentialNames(i.credentialRefNames ?? []);
  assertNoSecrets({ notes: i.notes, capabilities: i.capabilities }, 'This connector');
  return tx(ctx.db, async (c) => {
    const r = (await one<{ id: string }>(c, `insert into ops.integration_connectors (organization_id, key, name, provider_kind, capabilities, credential_ref_names, flag_name, notes, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
      [m.organizationId, i.key, i.name, i.providerKind, i.capabilities ?? [], i.credentialRefNames ?? [], i.flagName ?? null, i.notes ?? null, m.id]))!;
    await audit(c, ctx, { action: 'connector.create', subjectType: 'integration_connector', subjectId: r.id, outcome: 'succeeded', metadata: { key: i.key, status: 'planned' } });
    return { id: r.id, status: 'planned' };
  });
}

/** Status moves planned ↔ fixture freely (owner/manager); `live_ready`
 *  needs the owner with step-up and a named flag that is ON. */
export async function updateConnector(ctx: Ctx, id: string, p: Partial<Omit<ConnectorInput, 'key'>> & { status?: 'planned' | 'fixture' | 'live_ready' }) {
  if (p.credentialRefNames) assertCredentialNames(p.credentialRefNames);
  assertNoSecrets({ notes: p.notes, capabilities: p.capabilities }, 'This connector');
  return tx(ctx.db, async (c) => {
    const m: MembershipRef = p.status === 'live_ready' ? await requireOwnerStepUp(ctx, c, 'connector.live_ready') : requireRole(ctx, 'owner', 'manager');
    const cur = await one<Record<string, unknown>>(c, `select * from ops.integration_connectors where id=$1 and organization_id=$2 for update`, [id, m.organizationId]);
    if (!cur) throw notFound('connector');
    const flagName = p.flagName !== undefined ? p.flagName : (cur.flag_name as string | null);
    if (p.status === 'live_ready' && !namedFlagOn(ctx.cfg, flagName)) throw conflict('flag_off', `Turn on ${flagName ?? 'a feature flag for this connector'} before marking it live-ready.`);
    await c.query(`update ops.integration_connectors set name=$3, provider_kind=$4, capabilities=$5, credential_ref_names=$6, flag_name=$7, notes=$8, status=$9, updated_at=now() where id=$1 and organization_id=$2`,
      [id, m.organizationId, p.name ?? cur.name, p.providerKind ?? cur.provider_kind, p.capabilities ?? cur.capabilities, p.credentialRefNames ?? cur.credential_ref_names, flagName, p.notes !== undefined ? p.notes : cur.notes, p.status ?? cur.status]);
    await audit(c, ctx, { action: 'connector.update', subjectType: 'integration_connector', subjectId: id, outcome: 'succeeded', metadata: { fields: Object.keys(p), status: p.status ?? cur.status } });
    return { ok: true };
  });
}

// ── Client installations: eight states, server-enforced ─────────────────
export const INSTALL_STATES = ['planned', 'configured', 'tested', 'approved', 'live', 'paused', 'failed', 'retired'] as const;
export type InstallState = (typeof INSTALL_STATES)[number];
/** Allowed moves. `paused` resumes only to the state it paused from. */
export const TRANSITIONS: Record<InstallState, InstallState[]> = {
  planned: ['configured', 'paused', 'failed', 'retired'],
  configured: ['tested', 'paused', 'failed', 'retired'],
  tested: ['approved', 'paused', 'failed', 'retired'],
  approved: ['live', 'paused', 'failed', 'retired'],
  live: ['paused', 'failed', 'retired'],
  paused: ['planned', 'configured', 'tested', 'approved', 'live', 'failed', 'retired'],
  failed: ['planned', 'retired'],
  retired: [],
};

type InstallRow = { id: string; organization_id: string; client_id: string; module_version_id: string; status: InstallState; checklist_progress: Array<{ key: string; done: boolean; by?: string; at?: string; evidence?: string | null }>; config: Record<string, unknown>; last_test: { mode: string; passed: boolean } | null; paused_from: InstallState | null; version: number };

async function loadInstall(q: Queryable, ctx: Ctx, id: string, lock = false): Promise<{ row: InstallRow; m: MembershipRef }> {
  const m = requireRole(ctx, 'owner', 'manager');
  const row = await one<InstallRow>(q, `select * from ops.client_module_installations where id=$1 and organization_id=$2${lock ? ' for update' : ''}`, [id, m.organizationId]);
  if (!row) throw notFound('installation');
  return { row, m };
}

async function moduleVersionFor(q: Queryable, orgId: string, versionId: string) {
  return (await one<{ id: string; module_id: string; setup_checklist: Array<{ key: string }>; consent_requirements: Array<{ key: string }>; test_scenarios: Array<{ key: string }>; required_connectors: string[]; status: string; feature_flag: string | null; code: string }>(q,
    `select v.*, a.feature_flag, a.code from ops.automation_module_versions v join ops.automation_modules a on a.id=v.module_id where v.id=$1 and v.organization_id=$2`, [versionId, orgId]))!;
}

export async function listInstallations(ctx: Ctx, clientId: string) {
  const m = await assertClientAccess(ctx, ctx.db, clientId);
  return many(ctx.db, `select i.*, a.code as module_code, a.name as module_name, v.version as module_version,
      (select coalesce(json_agg(ic.connector_id), '[]') from ops.installation_connectors ic where ic.installation_id=i.id) as connector_ids
     from ops.client_module_installations i join ops.automation_module_versions v on v.id=i.module_version_id join ops.automation_modules a on a.id=v.module_id
     where i.organization_id=$1 and i.client_id=$2 order by i.created_at`, [m.organizationId, clientId]);
}

export async function getInstallation(ctx: Ctx, id: string) {
  const { row, m } = await loadInstall(ctx.db, ctx, id);
  const transitions = await many(ctx.db, `select from_status, to_status, actor_id, reason, created_at from ops.module_transitions where installation_id=$1 order by created_at`, [id]);
  const connectors = await many(ctx.db, `select c.id, c.key, c.status from ops.installation_connectors ic join ops.integration_connectors c on c.id=ic.connector_id where ic.installation_id=$1 and ic.organization_id=$2`, [id, m.organizationId]);
  return { installation: row, transitions, connectors, allowed_next: TRANSITIONS[row.status] };
}

export async function createInstallation(ctx: Ctx, i: { clientId: string; projectId?: string | null; moduleVersionId: string; config?: Record<string, unknown>; connectorIds?: string[] }) {
  const m = requireRole(ctx, 'owner', 'manager');
  assertNoSecrets(i.config ?? {}, 'This configuration');
  return tx(ctx.db, async (c) => {
    await assertClientAccess(ctx, c, i.clientId);
    const use = await isUsable(c, MODULES, i.moduleVersionId, m.organizationId);
    if (!use.usable) throw conflict('not_approved', `This module version cannot be installed: ${use.reason}.`);
    const mv = await moduleVersionFor(c, m.organizationId, i.moduleVersionId);
    const conns = i.connectorIds?.length ? await many<{ id: string; key: string }>(c, `select id, key from ops.integration_connectors where organization_id=$1 and id = any($2)`, [m.organizationId, i.connectorIds]) : [];
    if (conns.length !== (i.connectorIds?.length ?? 0)) throw notFound('connector');
    const stray = conns.filter((x) => !mv.required_connectors.includes(x.key));
    if (stray.length) throw invalid(`Connector(s) ${stray.map((x) => x.key).join(', ')} are not required by this module.`);
    const r = (await one<{ id: string }>(c, `insert into ops.client_module_installations (organization_id, client_id, project_id, module_version_id, config, created_by) values ($1,$2,$3,$4,$5,$6) returning id`,
      [m.organizationId, i.clientId, i.projectId ?? null, i.moduleVersionId, JSON.stringify(i.config ?? {}), m.id]))!;
    for (const x of conns) await c.query(`insert into ops.installation_connectors (organization_id, installation_id, connector_id) values ($1,$2,$3)`, [m.organizationId, r.id, x.id]);
    await c.query(`insert into ops.module_transitions (organization_id, installation_id, from_status, to_status, actor_id, reason) values ($1,$2,null,'planned',$3,'created')`, [m.organizationId, r.id, m.id]);
    await audit(c, ctx, { action: 'module_install.create', subjectType: 'module_installation', subjectId: r.id, outcome: 'succeeded', scope: { client_id: i.clientId }, metadata: { module: mv.code } });
    return { id: r.id, status: 'planned' };
  });
}

/** Mark one setup-checklist or consent step done (or undone), with evidence. */
export async function setChecklistStep(ctx: Ctx, id: string, i: { key: string; done: boolean; evidence?: string | null }) {
  return tx(ctx.db, async (c) => {
    const { row, m } = await loadInstall(c, ctx, id, true);
    if (row.status !== 'planned' && row.status !== 'configured') throw conflict('bad_state', `The checklist is fixed once the installation is ${row.status}.`);
    const mv = await moduleVersionFor(c, m.organizationId, row.module_version_id);
    const keys = [...mv.setup_checklist.map((s) => s.key), ...mv.consent_requirements.map((s) => `consent:${s.key}`)];
    if (!keys.includes(i.key)) throw invalid(`Unknown checklist step ${i.key}.`);
    assertNoSecrets({ evidence: i.evidence }, 'This evidence');
    const progress = row.checklist_progress.filter((p) => p.key !== i.key);
    progress.push({ key: i.key, done: i.done, by: m.id, at: ctx.now().toISOString(), evidence: i.evidence ?? null });
    await c.query(`update ops.client_module_installations set checklist_progress=$2, version=version+1, updated_at=now() where id=$1`, [id, JSON.stringify(progress)]);
    await audit(c, ctx, { action: 'module_install.checklist', subjectType: 'module_installation', subjectId: id, outcome: 'succeeded', metadata: { key: i.key, done: i.done } });
    return { ok: true };
  });
}

/** Record a test run. The mode comes from the server's provider mode, not
 *  the caller: fixture runs reach `tested` but never count toward `live`. */
export async function recordTest(ctx: Ctx, id: string, results: Array<{ key: string; passed: boolean }>) {
  return tx(ctx.db, async (c) => {
    const { row, m } = await loadInstall(c, ctx, id, true);
    if (row.status !== 'configured' && row.status !== 'tested') throw conflict('bad_state', `Tests are recorded on a configured installation (this one is ${row.status}).`);
    const mv = await moduleVersionFor(c, m.organizationId, row.module_version_id);
    const required = mv.test_scenarios.map((s) => s.key);
    if (!required.length) throw conflict('no_scenarios', 'This module version has no test scenarios yet (owner input needed).');
    const byKey = new Map(results.map((r) => [r.key, r.passed]));
    // A failing connector check (`connector:<key>`, connectors/index.ts) fails the run too.
    const passed = required.every((k) => byKey.get(k) === true) && results.every((r) => !r.key.startsWith('connector:') || r.passed);
    const test = { mode: ctx.providers.mode === 'fixture' ? 'fixture' : ctx.providers.mode, passed, at: ctx.now().toISOString(), by: m.id, results };
    await c.query(`update ops.client_module_installations set last_test=$2, version=version+1, updated_at=now() where id=$1`, [id, JSON.stringify(test)]);
    await audit(c, ctx, { action: 'module_install.test', subjectType: 'module_installation', subjectId: id, outcome: 'succeeded', metadata: { mode: test.mode, passed } });
    return test;
  });
}

/** The only way an installation changes state. Skipping a state, or a
 *  move whose requirement is not met, is refused (and audited). */
export async function transitionInstallation(ctx: Ctx, id: string, to: InstallState, i: { reason?: string | null; expectedVersion: number }) {
  const deny = async (orgId: string | null, from: string, why: string, code = 'transition_refused') => {
    await audit(ctx.db, ctx, { action: 'module_install.transition', subjectType: 'module_installation', subjectId: id, outcome: 'denied', organizationId: orgId, metadata: { from, to, reason: why } });
    return conflict(code, why);
  };
  // Approve and go-live are owner + step-up; everything else owner/manager.
  return tx(ctx.db, async (c) => {
    const sensitive = to === 'approved' || to === 'live';
    const m: MembershipRef = sensitive ? await requireOwnerStepUp(ctx, c, `module_install.${to}`) : requireRole(ctx, 'owner', 'manager');
    const row = await one<InstallRow>(c, `select * from ops.client_module_installations where id=$1 and organization_id=$2 for update`, [id, m.organizationId]);
    if (!row) throw notFound('installation');
    if (row.version !== i.expectedVersion) throw conflict('stale', 'This installation changed since you opened it. Reload and try again.');
    const from = row.status;
    if (!TRANSITIONS[from].includes(to)) throw await deny(m.organizationId, from, `An installation cannot move from ${from} to ${to}.`);
    if (from === 'paused' && to !== 'failed' && to !== 'retired' && to !== row.paused_from) throw await deny(m.organizationId, from, `A paused installation resumes to ${row.paused_from} only.`);
    const mv = await moduleVersionFor(c, m.organizationId, row.module_version_id);
    if (to === 'configured') {
      const keys = [...mv.setup_checklist.map((s) => s.key), ...mv.consent_requirements.map((s) => `consent:${s.key}`)];
      if (!mv.setup_checklist.length) throw await deny(m.organizationId, from, 'This module version has no setup checklist yet (owner input needed).');
      const done = new Set(row.checklist_progress.filter((p) => p.done).map((p) => p.key));
      const open = keys.filter((k) => !done.has(k));
      if (open.length) throw await deny(m.organizationId, from, `Finish every checklist step first (${open.join(', ')}).`);
    }
    if (to === 'tested' && !row.last_test?.passed) throw await deny(m.organizationId, from, 'Record a passing test run first.');
    if (to === 'live') {
      const client = await one<{ is_demo: boolean }>(c, `select is_demo from ops.clients where id=$1`, [row.client_id]);
      const conns = await many<{ key: string; status: string }>(c, `select k.key, k.status from ops.installation_connectors ic join ops.integration_connectors k on k.id=ic.connector_id where ic.installation_id=$1`, [id]);
      const why: string[] = [];
      if (client?.is_demo) why.push('a practice client can never go live');
      if (!namedFlagOn(ctx.cfg, mv.feature_flag)) why.push(`the module's feature flag (${mv.feature_flag ?? 'none set'}) is off`);
      if (ctx.providers.mode === 'fixture') why.push('providers are in fixture mode');
      if (!row.last_test?.passed || row.last_test.mode === 'fixture') why.push('no passing non-fixture test run');
      const bound = new Set(conns.map((x) => x.key));
      const missing = mv.required_connectors.filter((k) => !bound.has(k));
      if (missing.length) why.push(`required connectors not bound (${missing.join(', ')})`);
      const notReady = conns.filter((x) => x.status !== 'live_ready').map((x) => x.key);
      if (notReady.length) why.push(`connectors not live-ready (${notReady.join(', ')})`);
      const done = new Set(row.checklist_progress.filter((p) => p.done).map((p) => p.key));
      const consent = mv.consent_requirements.map((s) => `consent:${s.key}`).filter((k) => !done.has(k));
      if (consent.length) why.push(`consent requirements not met (${consent.join(', ')})`);
      if (why.length) throw await deny(m.organizationId, from, `Cannot go live: ${why.join('; ')}.`);
    }
    if ((to === 'paused' || to === 'failed' || to === 'retired') && !i.reason?.trim()) throw invalid('Give a reason.');
    const sets: string[] = ['status=$2', 'version=version+1', 'updated_at=now()'];
    const params: unknown[] = [id, to];
    if (to === 'paused') { params.push(i.reason, from); sets.push(`paused_reason=$${params.length - 1}`, `paused_from=$${params.length}`); }
    else { sets.push('paused_reason=null', 'paused_from=null'); }
    if (to === 'approved') { params.push(m.id); sets.push(`approved_by=$${params.length}`, 'approved_at=now()'); }
    if (to === 'live') sets.push('live_at=now()');
    if (to === 'failed') { params.push(i.reason); sets.push(`last_error=$${params.length}`); }
    await c.query(`update ops.client_module_installations set ${sets.join(', ')} where id=$1`, params);
    await c.query(`insert into ops.module_transitions (organization_id, installation_id, from_status, to_status, actor_id, reason) values ($1,$2,$3,$4,$5,$6)`, [m.organizationId, id, from, to, m.id, i.reason ?? null]);
    await audit(c, ctx, { action: 'module_install.transition', subjectType: 'module_installation', subjectId: id, outcome: 'succeeded', scope: { client_id: row.client_id }, metadata: { from, to } });
    return { id, status: to, version: row.version + 1 };
  });
}

