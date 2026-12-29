import { z } from 'zod';
import type { Queryable, Tx } from './db';
import { one, many, tx } from './db';
import type { Ctx } from './context';
import { internal, requireOwnerStepUp, requireRole } from './authz';
import { audit, emitEvent } from './audit';
import { conflict, invalid, notFound } from './errors';
import { contentHash } from './crypto';
import { requestApproval } from './commercial';
import { SECRETISH } from './academy';

// Service catalog (DEV-130 schema part, plan M-117) and the versioned
// registry machinery it shares with automation modules (modules.ts).
//
// Rules (D-27, D-28, spec 12 §0.5 and §3):
// - A stable code per item, never reused. Phase and complexity are two
//   separate fields; proposal options (Essential/Growth/Scale) are a third,
//   separate concept that does not live in the catalog.
// - Content is versioned. Every version starts as a draft. The owner
//   approves each exact content hash through the approval queue; prices,
//   costs and hours are "unapproved" until then, and a version is usable in
//   a proposal only while approved and unchanged (usableInProposal).
// - Fields the source does not give stay null/empty and are reported as
//   needing owner input. Nothing is invented: the tables ship empty.
// - Every item states how it may be performed: by the owner manually, by a
//   human delegate, and/or by an authorized AI agent (execution.ts).

export const EXECUTION_MODES = ['owner_manual', 'human_delegate', 'ai_agent'] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];
export const DEFAULT_EXECUTION_MODES: ExecutionMode[] = ['owner_manual', 'human_delegate'];
export const COMPLEXITIES = ['basic', 'intermediate', 'advanced'] as const;
export const UNITS = ['flat', 'per_location', 'per_month', 'pct_ad_spend', 'hourly'] as const;
export const SOURCES = ['owner_catalog', 'staff', 'import'] as const;
export const CODE_RE = /^[A-Z][A-Z0-9]{0,15}(-[A-Z0-9]{1,16}){0,3}$/;
export const FAMILY_KEY_RE = /^[a-z][a-z0-9_]{1,40}$/;
export const CONNECTOR_KEY_RE = /^[a-z][a-z0-9_]{1,62}$/;
export const FLAG_NAME_RE = /^OPS_FLAG_[A-Z0-9_]{1,60}$/;

type ColKind = 'text' | 'json' | 'array' | 'int' | 'object';

// ── Content schemas (shared by routes and the importer) ────────────────
const text = (max: number) => z.string().trim().min(1).max(max);
const minor = z.number().int().min(0).max(1e12);
const minutes = z.number().int().min(0).max(1_000_000);
const jsonList = z.array(z.union([text(2000), z.record(z.string(), z.unknown())])).max(100);
const slug = z.string().regex(/^[a-z][a-z0-9_-]{0,60}$/, 'lowercase letters, digits, - and _');
const executionModes = z.array(z.enum(EXECUTION_MODES)).min(1, 'Choose at least one execution mode').max(3)
  .refine((a) => new Set(a).size === a.length, 'Each execution mode once');
const keyedStep = z.object({ key: slug, title: text(300), evidence: text(300).optional() }).strict();

const baseContent = {
  description: text(10_000).nullable(),
  workflow: jsonList,
  tools: z.array(text(120)).max(50),
  inputs: jsonList,
  sopRefs: z.array(text(200)).max(50),
  agentRoles: z.array(slug).max(20),
  timeEstimateMinMinutes: minutes.nullable(),
  timeEstimateMaxMinutes: minutes.nullable(),
  dependencies: z.array(z.string().regex(CODE_RE, 'must be an item or module code')).max(50),
  qualityStandards: jsonList,
  acceptanceCriteria: jsonList,
  outcomes: jsonList,
  currency: z.string().regex(/^[a-z]{3}$/),
  executionModes,
};
// Task Desk (0018): how to perform a catalog item, in any of the three
// execution modes. Every field is optional and backward compatible.
export const AUDIENCES = ['client_service', 'internal_build'] as const;
export type Audience = (typeof AUDIENCES)[number];
export const IMPLEMENTATION_STATUSES = ['description_only', 'fixture', 'implemented', 'verified_staging', 'verified_production'] as const;
export const VERIFICATION_STATUSES = ['unverified', 'fixture_tested', 'verified_staging', 'verified_production'] as const;
export const API_AVAILABILITY = ['documented', 'partial', 'none', 'unverified', 'internal'] as const;
const httpsUrl = z.string().trim().max(500).regex(/^https:\/\/[^\s"'<>]+$/, 'must be an https:// link');
export const providerSchema = z.object({
  name: text(120),
  websiteUrl: httpsUrl.optional(),
  docsUrl: httpsUrl.optional(),
  apiAvailability: z.enum(API_AVAILABILITY).default('unverified'),
  requiresOwnerApproval: z.boolean().optional(),
  authRequirements: text(500).optional(),
  limitations: text(500).optional(),
  verified: z.boolean().default(false),
}).strict();
const textList = z.array(text(2000)).max(100);
export const taskDeskContent = {
  applicability: textList,
  requiredInformation: textList,
  prerequisites: textList,
  manualInstructions: textList,
  aiInstructions: textList,
  providers: z.array(providerSchema).max(30),
  approvalRequirements: textList,
  completionEvidence: textList,
  trainingRequirements: textList,
  knownGaps: textList,
  implementationStatus: z.enum(IMPLEMENTATION_STATUSES).nullable(),
  verificationStatus: z.enum(VERIFICATION_STATUSES).nullable(),
  sourceClassification: text(200).nullable(),
  agentActionClass: z.enum(['draft', 'write_internal']).nullable(),
};
export const TASK_DESK_COLUMNS: Array<[string, string, ColKind]> = [
  ['applicability', 'applicability', 'json'], ['requiredInformation', 'required_information', 'json'], ['prerequisites', 'prerequisites', 'json'],
  ['manualInstructions', 'manual_instructions', 'json'], ['aiInstructions', 'ai_instructions', 'json'], ['providers', 'providers', 'json'],
  ['approvalRequirements', 'approval_requirements', 'json'], ['completionEvidence', 'completion_evidence', 'json'], ['trainingRequirements', 'training_requirements', 'json'],
  ['knownGaps', 'known_gaps', 'json'], ['implementationStatus', 'implementation_status', 'text'], ['verificationStatus', 'verification_status', 'text'],
  ['sourceClassification', 'source_classification', 'text'], ['agentActionClass', 'agent_action_class', 'text'],
];
const TASK_DESK_KEYS = new Set(TASK_DESK_COLUMNS.map(([k]) => k));
/** Fields left out of the content hash while empty (added after versions were approved). */
const OPTIONAL_HASH_KEYS = new Set([...TASK_DESK_KEYS, 'terms', 'costBreakdown']);

// Package terms (0055): what the client buys, approved with the price.
export const FEE_TYPES = ['one_time', 'setup', 'recurring'] as const;
export const INTERVALS = ['month', 'year'] as const;
export const COST_KINDS = ['labor', 'software', 'third_party', 'contractor', 'other'] as const;
const lines = (max: number) => z.array(text(300)).max(max);
export const termsSchema = z.object({
  summary: text(500).nullable(),
  deliverables: lines(30),
  exclusions: lines(30),
  clientProvides: lines(20),
  turnaroundMinDays: z.number().int().min(1).max(365).nullable(),
  turnaroundMaxDays: z.number().int().min(1).max(365).nullable(),
  revisionRounds: z.number().int().min(0).max(20).nullable(),
  feeType: z.enum(FEE_TYPES),
  interval: z.enum(INTERVALS).nullable(),
  thirdPartyFees: z.array(z.object({
    name: text(120),
    // null: not known yet. Flagged, never counted as zero.
    amountMinor: minor.nullable(),
    recurs: z.enum(['one_time', ...INTERVALS]),
    paidBy: z.enum(['client', 'made_by_marq']),
    note: text(300).nullable().optional(),
  }).strict()).max(20),
}).partial().strict();
export const costPartSchema = z.object({
  label: text(120),
  kind: z.enum(COST_KINDS),
  // null: unknown. The estimate is then incomplete, never zero.
  amountMinor: minor.nullable(),
  note: text(300).nullable().optional(),
}).strict();
export type Terms = z.infer<typeof termsSchema>;
export type CostPart = z.infer<typeof costPartSchema>;

export const catalogContentSchema = z.object({
  ...baseContent,
  priceMinMinor: minor.nullable(),
  priceMaxMinor: minor.nullable(),
  costEstimateMinor: minor.nullable(),
  ...taskDeskContent,
  terms: termsSchema.nullable(),
  costBreakdown: z.array(costPartSchema).max(30),
}).partial().strict();

/** A cost breakdown's total, or null with the parts nobody knows yet. */
export function breakdownTotal(parts: CostPart[]): { totalMinor: number | null; unknown: string[] } {
  const unknown = parts.filter((p) => p.amountMinor == null).map((p) => p.label);
  return { totalMinor: parts.length && !unknown.length ? parts.reduce((s, p) => s + (p.amountMinor as number), 0) : null, unknown };
}
export const moduleContentSchema = z.object({
  ...baseContent,
  capabilities: z.array(slug).max(50),
  requiredConnectors: z.array(z.string().regex(CONNECTOR_KEY_RE, 'must be a connector key')).max(30),
  setupChecklist: z.array(keyedStep).max(100),
  consentRequirements: z.array(keyedStep).max(30),
  testScenarios: z.array(z.object({ key: slug, description: text(500) }).strict()).max(50),
  runCostModel: z.object({
    setupMinMinor: minor, setupMaxMinor: minor, monthlyMinMinor: minor, monthlyMaxMinor: minor,
    usageBasis: text(120), usageUnitMinor: minor, notes: text(1000),
  }).partial().strict().nullable(),
}).partial().strict();
export type CatalogContent = z.infer<typeof catalogContentSchema>;
export type ModuleContent = z.infer<typeof moduleContentSchema>;
type Content = Record<string, unknown>;

// ── Registry definition (catalog items and automation modules) ─────────
export interface RegistryDef {
  label: string;
  approvalKind: 'catalog_version' | 'module_version';
  subjectType: 'catalog_item_version' | 'automation_module_version';
  audit: 'catalog' | 'module';
  parentTable: 'catalog_items' | 'automation_modules';
  versionTable: 'catalog_item_versions' | 'automation_module_versions';
  parentFk: 'item_id' | 'module_id';
  importSource: 'catalog_items' | 'automation_modules';
  schema: z.ZodType<Content>;
  columns: Array<[string, string, ColKind]>;
  /** Fields the owner must supply before the content is complete. */
  ownerInput: string[];
  parentSql: string;
  snapshot: (p: Record<string, unknown>) => Record<string, unknown>;
}

export const COMMON_COLUMNS: Array<[string, string, ColKind]> = [
  ['description', 'description', 'text'], ['workflow', 'workflow', 'json'], ['tools', 'tools', 'array'], ['inputs', 'inputs', 'json'],
  ['sopRefs', 'sop_refs', 'array'], ['agentRoles', 'agent_roles', 'array'], ['timeEstimateMinMinutes', 'time_estimate_min_minutes', 'int'],
  ['timeEstimateMaxMinutes', 'time_estimate_max_minutes', 'int'], ['dependencies', 'dependencies', 'array'], ['qualityStandards', 'quality_standards', 'json'],
  ['acceptanceCriteria', 'acceptance_criteria', 'json'], ['outcomes', 'outcomes', 'json'], ['currency', 'currency', 'text'], ['executionModes', 'execution_modes', 'array'],
];

export const CATALOG: RegistryDef = {
  label: 'catalog item',
  approvalKind: 'catalog_version',
  subjectType: 'catalog_item_version',
  audit: 'catalog',
  parentTable: 'catalog_items',
  versionTable: 'catalog_item_versions',
  parentFk: 'item_id',
  importSource: 'catalog_items',
  schema: catalogContentSchema as z.ZodType<Content>,
  columns: [...COMMON_COLUMNS, ['priceMinMinor', 'price_min_minor', 'int'], ['priceMaxMinor', 'price_max_minor', 'int'], ['costEstimateMinor', 'cost_estimate_minor', 'int'], ...TASK_DESK_COLUMNS,
    ['terms', 'terms', 'object'], ['costBreakdown', 'cost_breakdown', 'json']],
  ownerInput: ['description', 'workflow', 'timeEstimateMinMinutes', 'timeEstimateMaxMinutes', 'priceMinMinor', 'priceMaxMinor', 'costEstimateMinor', 'qualityStandards', 'acceptanceCriteria', 'outcomes'],
  parentSql: `select i.*, f.key as family_key from ops.catalog_items i join ops.service_families f on f.id=i.family_id where i.id=$1 and i.organization_id=$2`,
  snapshot: (p) => ({ code: p.code, name: p.name, family: p.family_key, phase: p.phase ?? null, complexity: p.complexity ?? null, unit: p.unit ?? null }),
};

/** A pending or approved version's content with defaults filled in. */
export function normalizeContent(def: RegistryDef, input: Content): Content {
  const out: Content = {};
  for (const [k, , kind] of def.columns) {
    const v = input[k];
    if (v !== undefined) out[k] = v;
    else if (k === 'currency') out[k] = 'usd';
    else if (k === 'executionModes') out[k] = [...DEFAULT_EXECUTION_MODES];
    else out[k] = kind === 'json' || kind === 'array' ? [] : null;
  }
  const extra = def.columns.map(([k]) => k);
  for (const k of Object.keys(input)) if (!extra.includes(k)) throw invalid(`Unknown field ${k}.`);
  const range = (a: string, b: string, what: string) => {
    if (out[a] != null && out[b] != null && Number(out[a]) > Number(out[b])) throw invalid(`The ${what} minimum is above its maximum.`);
  };
  range('timeEstimateMinMinutes', 'timeEstimateMaxMinutes', 'time estimate');
  range('priceMinMinor', 'priceMaxMinor', 'price');
  const t = out.terms as Terms | null | undefined;
  if (t) {
    if (t.turnaroundMinDays != null && t.turnaroundMaxDays != null && t.turnaroundMinDays > t.turnaroundMaxDays) throw invalid('The turnaround minimum is above its maximum.');
    if (t.feeType === 'recurring' && !t.interval) throw invalid('A recurring fee needs an interval (month or year).');
    if (t.feeType !== 'recurring' && t.interval) throw invalid('Only a recurring fee has an interval.');
  }
  // The cost estimate follows the breakdown: its total when every part is
  // known, otherwise none (an unknown part is never counted as zero).
  const parts = out.costBreakdown as CostPart[] | undefined;
  if (parts?.length) {
    const b = breakdownTotal(parts);
    if (input.costEstimateMinor != null && input.costEstimateMinor !== b.totalMinor) {
      throw invalid(b.totalMinor === null ? `The cost estimate can't be set while parts of the breakdown are unknown (${b.unknown.join(', ')}).` : 'The cost estimate must equal the cost breakdown total.');
    }
    out.costEstimateMinor = b.totalMinor;
  }
  const cm = out.runCostModel as Record<string, number> | null | undefined;
  if (cm) {
    if (cm.setupMinMinor != null && cm.setupMaxMinor != null && cm.setupMinMinor > cm.setupMaxMinor) throw invalid('The setup cost minimum is above its maximum.');
    if (cm.monthlyMinMinor != null && cm.monthlyMaxMinor != null && cm.monthlyMinMinor > cm.monthlyMaxMinor) throw invalid('The monthly cost minimum is above its maximum.');
  }
  if (SECRETISH.test(JSON.stringify(out))) throw invalid('This content looks like it contains a credential. Remove it; rows hold names, never secrets.');
  return out;
}

function rowContent(def: RegistryDef, row: Record<string, unknown>): Content {
  const out: Content = {};
  for (const [k, col, kind] of def.columns) out[k] = kind === 'int' && row[col] != null ? Number(row[col]) : row[col] ?? (kind === 'json' || kind === 'array' ? [] : null);
  return out;
}

const toDb = (kind: ColKind, v: unknown) => (kind === 'json' ? JSON.stringify(v ?? []) : kind === 'object' ? (v == null ? null : JSON.stringify(v)) : v ?? null);

/** Task Desk fields (0018) are left out of the hash while empty, so a
 *  version approved before they existed keeps its approved hash. */
export function hashVersion(def: RegistryDef, parent: Record<string, unknown>, content: Content): string {
  const c: Content = {};
  for (const [k, v] of Object.entries(content)) if (!(OPTIONAL_HASH_KEYS.has(k) && (v == null || (Array.isArray(v) && v.length === 0)))) c[k] = v;
  return contentHash({ registry: def.parentTable, parent: def.snapshot(parent), content: c });
}

/** Which owner-supplied fields are still empty (null or an empty list). */
export function needsOwnerInput(def: RegistryDef, content: Content, parent?: Record<string, unknown>): string[] {
  const missing = def.ownerInput.filter((k) => content[k] == null || (Array.isArray(content[k]) && (content[k] as unknown[]).length === 0));
  if (parent && def === CATALOG) for (const k of ['phase', 'complexity', 'unit']) if (parent[k] == null) missing.push(k);
  return missing;
}

async function loadParent(q: Queryable, def: RegistryDef, parentId: string, orgId: string): Promise<Record<string, unknown>> {
  const p = await one<Record<string, unknown>>(q, def.parentSql, [parentId, orgId]);
  if (!p) throw notFound(def.label);
  return p;
}

export async function insertVersion(c: Tx, def: RegistryDef, orgId: string, parent: Record<string, unknown>, content: Content, actorId: string, src: { source: (typeof SOURCES)[number]; sourceRef?: string | null; importBatchId?: string | null }) {
  const n = (await one<{ n: number }>(c, `select coalesce(max(version),0)+1 n from ops.${def.versionTable} where ${def.parentFk}=$1`, [parent.id]))!.n;
  const cols = def.columns.map(([, col]) => col);
  const vals = def.columns.map(([k, , kind]) => toDb(kind, content[k]));
  const base = ['organization_id', def.parentFk, 'version', 'content_hash', 'source', 'source_ref', 'import_batch_id', 'created_by'];
  const all = [...base, ...cols];
  const params = [orgId, parent.id, n, hashVersion(def, parent, content), src.source, src.sourceRef ?? null, src.importBatchId ?? null, actorId, ...vals];
  const row = (await one<{ id: string }>(c, `insert into ops.${def.versionTable} (${all.join(', ')}) values (${all.map((_, i) => `$${i + 1}`).join(',')}) returning id`, params))!;
  return { id: row.id, version: n };
}

async function loadVersion(q: Queryable, def: RegistryDef, versionId: string, orgId: string, lock = false) {
  const v = await one<Record<string, unknown> & { id: string; status: string; content_hash: string; version: number }>(q, `select * from ops.${def.versionTable} where id=$1 and organization_id=$2${lock ? ' for update' : ''}`, [versionId, orgId]);
  if (!v) throw notFound(`${def.label} version`);
  return v;
}

/** Edit an open draft. Any pending approval for it becomes stale. */
export async function updateDraftVersion(ctx: Ctx, def: RegistryDef, versionId: string, patch: Content) {
  const m = requireRole(ctx, 'owner', 'manager');
  return tx(ctx.db, async (c) => {
    const v = await loadVersion(c, def, versionId, m.organizationId, true);
    if (v.status !== 'draft') throw conflict('bad_state', `This version is ${v.status}; start a new version to change it.`);
    const parent = await loadParent(c, def, String(v[def.parentFk]), m.organizationId);
    const content = normalizeContent(def, { ...rowContent(def, v), ...patch });
    const sets = def.columns.map(([, col], i) => `${col}=$${i + 3}`);
    const vals = def.columns.map(([k, , kind]) => toDb(kind, content[k]));
    const hash = hashVersion(def, parent, content);
    await c.query(`update ops.${def.versionTable} set ${sets.join(', ')}, content_hash=$${vals.length + 3}, updated_at=now() where id=$1 and organization_id=$2`, [v.id, m.organizationId, ...vals, hash]);
    await invalidatePending(c, def, v.id, 'draft edited');
    await audit(c, ctx, { action: `${def.audit}.version_edit`, subjectType: def.subjectType, subjectId: v.id, outcome: 'succeeded', version: v.version });
    return { id: v.id, version: v.version, contentHash: hash };
  });
}

async function invalidatePending(c: Tx, def: RegistryDef, versionId: string, why: string) {
  await c.query(`update ops.approvals set status='invalidated', decided_at=now(), reason=$3 where kind=$1 and subject_id=$2 and status='pending'`, [def.approvalKind, versionId, why]);
}

/** Re-hash an item's open draft after the item itself changed. */
export async function rehashDraft(c: Tx, def: RegistryDef, parentId: string, orgId: string) {
  const d = await one<Record<string, unknown> & { id: string }>(c, `select * from ops.${def.versionTable} where ${def.parentFk}=$1 and status='draft'`, [parentId]);
  if (!d) return;
  const parent = await loadParent(c, def, parentId, orgId);
  const content = { ...rowContent(def, d) };
  await c.query(`update ops.${def.versionTable} set content_hash=$2, updated_at=now() where id=$1`, [d.id, hashVersion(def, parent, content)]);
  await invalidatePending(c, def, d.id, 'item changed');
}

/** Start a new draft from the latest version (approved content is never edited in place). */
export async function newVersion(ctx: Ctx, def: RegistryDef, parentId: string, patch: Content = {}) {
  const m = requireRole(ctx, 'owner', 'manager');
  return tx(ctx.db, async (c) => {
    const parent = await loadParent(c, def, parentId, m.organizationId);
    if (!parent.active) throw conflict('retired', `This ${def.label} is retired.`);
    if (await one(c, `select 1 from ops.${def.versionTable} where ${def.parentFk}=$1 and status='draft'`, [parentId])) throw conflict('open_draft', 'There is already an open draft; edit it instead.');
    const last = await one<Record<string, unknown>>(c, `select * from ops.${def.versionTable} where ${def.parentFk}=$1 order by version desc limit 1`, [parentId]);
    const base = last ? { ...rowContent(def, last) } : {};
    const content = normalizeContent(def, { ...base, ...patch });
    const v = await insertVersion(c, def, m.organizationId, parent, content, m.id, { source: 'staff' });
    await audit(c, ctx, { action: `${def.audit}.version_create`, subjectType: def.subjectType, subjectId: v.id, outcome: 'succeeded', version: v.version });
    return v;
  });
}

/** Ask the owner to approve this exact content (hash-bound). */
export async function submitVersion(ctx: Ctx, def: RegistryDef, versionId: string) {
  const m = requireRole(ctx, 'owner', 'manager');
  return tx(ctx.db, async (c) => {
    const v = await loadVersion(c, def, versionId, m.organizationId, true);
    if (v.status !== 'draft') throw conflict('bad_state', `This version is ${v.status}.`);
    const parent = await loadParent(c, def, String(v[def.parentFk]), m.organizationId);
    if (!parent.active) throw conflict('retired', `This ${def.label} is retired.`);
    const hash = hashVersion(def, parent, { ...rowContent(def, v) });
    if (hash !== v.content_hash) await c.query(`update ops.${def.versionTable} set content_hash=$2 where id=$1`, [v.id, hash]);
    const a = await requestApproval(c, ctx, { organizationId: m.organizationId, kind: def.approvalKind, subjectType: def.subjectType, subjectId: v.id, subjectHash: hash });
    await audit(c, ctx, { action: `${def.audit}.version_submit`, subjectType: def.subjectType, subjectId: v.id, outcome: 'succeeded', version: v.version });
    return { approvalId: a.id, contentHash: hash };
  });
}

/** Called by approvals.decide (owner + step-up already checked). Returns a
 *  reason when the approval must be invalidated instead. */
export async function applyVersionDecision(c: Tx, ctx: Ctx, def: RegistryDef, a: { subject_id: string; subject_hash: string; organization_id: string }, approve: boolean, ownerId: string): Promise<string | null> {
  const v = await one<Record<string, unknown> & { id: string; status: string; content_hash: string; version: number }>(c, `select * from ops.${def.versionTable} where id=$1 and organization_id=$2 for update`, [a.subject_id, a.organization_id]);
  if (!v) return `${def.label} version no longer exists`;
  const parent = await one<Record<string, unknown>>(c, def.parentSql, [v[def.parentFk], a.organization_id]);
  const fresh = parent ? hashVersion(def, parent, { ...rowContent(def, v) }) : null;
  if (v.status !== 'draft' || !parent?.active || v.content_hash !== a.subject_hash || fresh !== a.subject_hash) return `${def.label} version changed or is no longer a draft`;
  if (!approve) {
    await audit(c, ctx, { action: `${def.audit}.version_reject`, subjectType: def.subjectType, subjectId: v.id, outcome: 'succeeded', version: v.version });
    return null;
  }
  await c.query(`update ops.${def.versionTable} set status='retired', updated_at=now() where ${def.parentFk}=$1 and status='approved'`, [v[def.parentFk]]);
  await c.query(`update ops.${def.versionTable} set status='approved', approved_by=$2, approved_at=now(), updated_at=now() where id=$1`, [v.id, ownerId]);
  await audit(c, ctx, { action: `${def.audit}.version_approve`, subjectType: def.subjectType, subjectId: v.id, outcome: 'succeeded', version: v.version, metadata: { content_hash: v.content_hash } });
  await emitEvent(c, { organizationId: a.organization_id, name: `${def.audit}.version_approved`, dedupeKey: `${def.audit}.version_approved:${v.id}`, props: { version: v.version } });
  return null;
}

/** True only for an approved version whose item is active and whose
 *  content (including the item's code, family, phase, complexity and unit)
 *  still hashes to what the owner approved. Anything else: false. */
export async function isUsable(q: Queryable, def: RegistryDef, versionId: string, orgId: string): Promise<{ usable: boolean; reason: string | null }> {
  const v = await one<Record<string, unknown> & { status: string; content_hash: string }>(q, `select * from ops.${def.versionTable} where id=$1 and organization_id=$2`, [versionId, orgId]);
  if (!v) return { usable: false, reason: 'not found' };
  if (v.status !== 'approved') return { usable: false, reason: `version is ${v.status}; the owner must approve it first` };
  const parent = await one<Record<string, unknown>>(q, def.parentSql, [v[def.parentFk], orgId]);
  if (!parent?.active) return { usable: false, reason: `${def.label} is retired` };
  const fresh = hashVersion(def, parent, { ...rowContent(def, v) });
  if (fresh !== v.content_hash) return { usable: false, reason: `the ${def.label} changed after approval; approve a new version` };
  return { usable: true, reason: null };
}

/** Usable in a proposal: approved, unchanged, and a client service.
 *  Internal builds (Made by Marq's own work) never are. */
export async function usableInProposal(ctx: Ctx, versionId: string) {
  const m = internal(ctx);
  const a = await one<{ audience: string }>(ctx.db, `select i.audience from ops.catalog_item_versions v join ops.catalog_items i on i.id=v.item_id where v.id=$1 and v.organization_id=$2`, [versionId, m.organizationId]);
  if (a && a.audience !== 'client_service') return { usable: false, reason: 'this is a Made by Marq internal build, not a client service' };
  return isUsable(ctx.db, CATALOG, versionId, m.organizationId);
}

export function versionView(def: RegistryDef, v: Record<string, unknown>, parent?: Record<string, unknown>) {
  const content = { ...rowContent(def, v) };
  const approved = v.status === 'approved';
  return {
    id: v.id, version: v.version, status: v.status, content_hash: v.content_hash, approved_by: v.approved_by, approved_at: v.approved_at,
    source: v.source, source_ref: v.source_ref, import_batch_id: v.import_batch_id, created_at: v.created_at, updated_at: v.updated_at,
    content,
    // D-28: prices, costs and hours are unapproved until this version is.
    price_status: approved ? 'approved' : 'unapproved',
    estimate_status: approved ? 'approved' : 'unapproved',
    needs_owner_input: needsOwnerInput(def, content, parent),
  };
}

// ── Families ─────────────────────────────────────────────────────────────
export async function listFamilies(ctx: Ctx) {
  const m = internal(ctx);
  return many(ctx.db, `select id, key, title, description, sort, active from ops.service_families where organization_id=$1 order by sort, key`, [m.organizationId]);
}

export async function createFamily(ctx: Ctx, i: { key: string; title: string; description?: string | null; sort?: number }) {
  const m = requireRole(ctx, 'owner', 'manager');
  return tx(ctx.db, async (c) => {
    const f = (await one<{ id: string }>(c, `insert into ops.service_families (organization_id, key, title, description, sort, created_by) values ($1,$2,$3,$4,$5,$6) returning id`,
      [m.organizationId, i.key, i.title, i.description ?? null, i.sort ?? 0, m.id]))!;
    await audit(c, ctx, { action: 'catalog.family_create', subjectType: 'service_family', subjectId: f.id, outcome: 'succeeded', metadata: { key: i.key } });
    return f;
  });
}

// ── Items ────────────────────────────────────────────────────────────────
export interface ItemInput { code: string; name: string; familyKey: string; phase?: string | null; complexity?: (typeof COMPLEXITIES)[number] | null; unit?: (typeof UNITS)[number] | null; content?: CatalogContent; sourceRef?: string | null }

export async function listItems(ctx: Ctx, f: { familyKey?: string; active?: boolean } = {}) {
  const m = internal(ctx);
  return many(ctx.db, `select i.id, i.code, i.name, f.key as family_key, i.phase, i.complexity, i.unit, i.active, i.retired_at, i.audience, i.department, i.group_name, i.source_id,
      (select json_build_object('id', v.id, 'version', v.version) from ops.catalog_item_versions v where v.item_id=i.id and v.status='approved') as approved_version,
      (select json_build_object('id', v.id, 'version', v.version) from ops.catalog_item_versions v where v.item_id=i.id and v.status='draft') as draft_version
     from ops.catalog_items i join ops.service_families f on f.id=i.family_id
     where i.organization_id=$1 and ($2::text is null or f.key=$2) and ($3::boolean is null or i.active=$3) order by i.code`, [m.organizationId, f.familyKey ?? null, f.active ?? null]);
}

export async function getItem(ctx: Ctx, id: string) {
  const m = internal(ctx);
  const parent = await loadParent(ctx.db, CATALOG, id, m.organizationId);
  const versions = await many<Record<string, unknown>>(ctx.db, `select * from ops.catalog_item_versions where item_id=$1 order by version desc`, [id]);
  const views = [];
  for (const v of versions) views.push({ ...versionView(CATALOG, v, parent), usable_in_proposal: v.status === 'approved' ? (await isUsable(ctx.db, CATALOG, String(v.id), m.organizationId)).usable : false });
  return { item: parent, versions: views };
}

async function familyId(q: Queryable, orgId: string, key: string): Promise<string> {
  const f = await one<{ id: string }>(q, `select id from ops.service_families where organization_id=$1 and key=$2`, [orgId, key]);
  if (!f) throw invalid(`Unknown family "${key}". Create the family first.`);
  return f.id;
}

export async function createItem(ctx: Ctx, i: ItemInput) {
  const m = requireRole(ctx, 'owner', 'manager');
  const content = normalizeContent(CATALOG, i.content ?? {});
  return tx(ctx.db, async (c) => {
    const fid = await familyId(c, m.organizationId, i.familyKey);
    if (await one(c, `select 1 from ops.catalog_items where organization_id=$1 and code=$2`, [m.organizationId, i.code])) throw conflict('code_taken', `Code ${i.code} is taken or retired; codes are never reused.`);
    const item = (await one<{ id: string }>(c, `insert into ops.catalog_items (organization_id, code, name, family_id, phase, complexity, unit, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [m.organizationId, i.code, i.name, fid, i.phase ?? null, i.complexity ?? null, i.unit ?? null, m.id]))!;
    const parent = await loadParent(c, CATALOG, item.id, m.organizationId);
    const v = await insertVersion(c, CATALOG, m.organizationId, parent, content, m.id, { source: 'staff', sourceRef: i.sourceRef ?? null });
    await audit(c, ctx, { action: 'catalog.item_create', subjectType: 'catalog_item', subjectId: item.id, outcome: 'succeeded', metadata: { code: i.code } });
    return { id: item.id, versionId: v.id, version: v.version };
  });
}

export async function updateItem(ctx: Ctx, id: string, p: { name?: string; familyKey?: string; phase?: string | null; complexity?: (typeof COMPLEXITIES)[number] | null; unit?: (typeof UNITS)[number] | null }) {
  const m = requireRole(ctx, 'owner', 'manager');
  return tx(ctx.db, async (c) => {
    const cur = await loadParent(c, CATALOG, id, m.organizationId);
    if (!cur.active) throw conflict('retired', 'This catalog item is retired.');
    const fid = p.familyKey ? await familyId(c, m.organizationId, p.familyKey) : cur.family_id;
    await c.query(`update ops.catalog_items set name=$3, family_id=$4, phase=$5, complexity=$6, unit=$7, updated_at=now() where id=$1 and organization_id=$2`,
      [id, m.organizationId, p.name ?? cur.name, fid, p.phase !== undefined ? p.phase : cur.phase, p.complexity !== undefined ? p.complexity : cur.complexity, p.unit !== undefined ? p.unit : cur.unit]);
    await rehashDraft(c, CATALOG, id, m.organizationId);
    await audit(c, ctx, { action: 'catalog.item_update', subjectType: 'catalog_item', subjectId: id, outcome: 'succeeded', metadata: { fields: Object.keys(p) } });
    return { ok: true };
  });
}

/** Retire an item: it leaves proposals and its code is never reused. */
export async function retireItem(ctx: Ctx, id: string) {
  return tx(ctx.db, async (c) => {
    const m = await requireOwnerStepUp(ctx, c, 'catalog.item_retire');
    await loadParent(c, CATALOG, id, m.organizationId);
    await c.query(`update ops.catalog_items set active=false, retired_at=coalesce(retired_at, now()), updated_at=now() where id=$1`, [id]);
    await c.query(`update ops.catalog_item_versions set status='retired', updated_at=now() where item_id=$1 and status in ('approved','draft')`, [id]);
    await c.query(`update ops.approvals set status='invalidated', decided_at=now(), reason='item retired' where kind='catalog_version' and status='pending' and subject_id in (select id from ops.catalog_item_versions where item_id=$1)`, [id]);
    await audit(c, ctx, { action: 'catalog.item_retire', subjectType: 'catalog_item', subjectId: id, outcome: 'succeeded' });
    return { ok: true };
  });
}

// ── Import: dry run → owner apply (drafts only) ─────────────────────────
// Reuses import_batches like the lead importer: the dry run validates and
// stores a manifest (no catalog writes); apply is owner + step-up and
// creates UNAPPROVED DRAFT rows only. Malformed rows are reported, never
// skipped silently. Re-running the same source is idempotent.

export interface RegistryImportDef {
  def: RegistryDef;
  rowSchema: z.ZodType<Record<string, unknown>>;
  /** Item-level fields a row may set (compared with an existing item). */
  parentFields: Array<[string, string]>;
  createParent: (c: Tx, orgId: string, actorId: string, row: Record<string, unknown>) => Promise<string>;
  existing: (q: Queryable, orgId: string, codes: string[]) => Promise<Array<Record<string, unknown>>>;
  /** Extra per-row checks against current state (e.g. family exists). */
  check?: (q: Queryable, orgId: string, row: Record<string, unknown>) => Promise<string | null>;
  /** Rows that carry a sourceId may replace an item's open draft when that
   *  draft itself came from an import (a changed source → a new draft
   *  version; the old draft is retired and stays in the history). */
  supersedeImportedDrafts?: boolean;
}

/** The item's open draft, if any, and whether this row may supersede it. */
async function openDraft(q: Queryable, imp: RegistryImportDef, parentId: string, row: Record<string, unknown>) {
  const d = await one<{ id: string; source: string; import_batch_id: string | null; content_hash: string }>(q, `select id, source, import_batch_id, content_hash from ops.${imp.def.versionTable} where ${imp.def.parentFk}=$1 and status='draft'`, [parentId]);
  if (!d) return { draft: null, supersede: false };
  return { draft: d, supersede: Boolean(imp.supersedeImportedDrafts && row.sourceId && d.import_batch_id && d.source !== 'staff') };
}

export const catalogImportRow = z.object({
  code: z.string().regex(CODE_RE, 'code must look like WEB-01'),
  name: text(200),
  familyKey: z.string().regex(FAMILY_KEY_RE, 'family key must be lowercase'),
  familyTitle: text(120).optional(),
  phase: text(80).nullish(),
  complexity: z.enum(COMPLEXITIES).nullish(),
  unit: z.enum(UNITS).nullish(),
  sourceRef: text(300),
  audience: z.enum(AUDIENCES).optional(),
  department: text(120).nullish(),
  groupName: text(120).nullish(),
  sourceId: z.string().regex(/^[A-Z]{2,8}-[0-9]{1,6}$/, 'source id must look like FG-001').nullish(),
  content: catalogContentSchema.default({}),
}).strict();

export const CATALOG_IMPORT: RegistryImportDef = {
  def: CATALOG,
  rowSchema: catalogImportRow as unknown as z.ZodType<Record<string, unknown>>,
  parentFields: [['name', 'name'], ['familyKey', 'family_key'], ['phase', 'phase'], ['complexity', 'complexity'], ['unit', 'unit'], ['audience', 'audience'], ['department', 'department'], ['groupName', 'group_name'], ['sourceId', 'source_id']],
  supersedeImportedDrafts: true,
  existing: (q, orgId, codes) => many(q, `select i.*, f.key as family_key from ops.catalog_items i join ops.service_families f on f.id=i.family_id where i.organization_id=$1 and i.code = any($2)`, [orgId, codes]),
  check: async (q, orgId, row) => {
    if (row.sourceId && (await one(q, `select 1 from ops.catalog_items where organization_id=$1 and source_id=$2`, [orgId, row.sourceId]))) return `source ${row.sourceId} is already imported under another code`;
    if (row.familyTitle) return null;
    return (await one(q, `select 1 from ops.service_families where organization_id=$1 and key=$2`, [orgId, row.familyKey])) ? null : `unknown family "${row.familyKey}" (give familyTitle to create it)`;
  },
  createParent: async (c, orgId, actorId, row) => {
    let f = await one<{ id: string }>(c, `select id from ops.service_families where organization_id=$1 and key=$2`, [orgId, row.familyKey]);
    if (!f) f = (await one<{ id: string }>(c, `insert into ops.service_families (organization_id, key, title, created_by) values ($1,$2,$3,$4) returning id`, [orgId, row.familyKey, row.familyTitle, actorId]))!;
    return (await one<{ id: string }>(c, `insert into ops.catalog_items (organization_id, code, name, family_id, phase, complexity, unit, audience, department, group_name, source_id, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
      [orgId, row.code, row.name, f.id, row.phase ?? null, row.complexity ?? null, row.unit ?? null, row.audience ?? 'client_service', row.department ?? null, row.groupName ?? null, row.sourceId ?? null, actorId]))!.id;
  },
};

/** Minimal RFC 4180 CSV reader (quoted fields, doubled quotes, CRLF). */
export function parseCsv(textIn: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < textIn.length; i++) {
    const ch = textIn[i];
    if (quoted) {
      if (ch === '"' && textIn[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && textIn[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  if (quoted) throw invalid('The CSV has an unclosed quote.');
  row.push(field);
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

const snakeToCamel = (s: string) => s.trim().replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase());

/** CSV → JSON rows. Item columns map by name (code, name, family_key, …);
 *  every other column is a content field (snake_case). A cell starting with
 *  [ or { is JSON; list fields otherwise split on "|"; numbers parse;
 *  empty cells are left out (null). */
export function csvToRows(def: RegistryDef, parentKeys: string[], csv: string): Array<Record<string, unknown>> {
  const [header, ...body] = parseCsv(csv);
  if (!header) return [];
  const keys = header.map(snakeToCamel);
  const kinds = new Map(def.columns.map(([k, , kind]) => [k, kind]));
  return body.map((cells) => {
    const row: Record<string, unknown> = {};
    const content: Record<string, unknown> = {};
    keys.forEach((k, i) => {
      const raw = (cells[i] ?? '').trim();
      if (raw === '') return;
      let v: unknown = raw;
      if (raw.startsWith('[') || raw.startsWith('{')) {
        try { v = JSON.parse(raw); } catch { v = raw; }
      } else if (kinds.get(k) === 'array' || kinds.get(k) === 'json') v = raw.split('|').map((x) => x.trim()).filter(Boolean);
      else if (kinds.get(k) === 'int') v = /^-?\d+$/.test(raw) ? Number(raw) : raw;
      if (parentKeys.includes(k)) row[k] = v;
      else content[k] = v;
    });
    return { ...row, content };
  });
}

function issues(e: z.ZodError): string {
  return e.issues.map((i) => `${i.path.join('.') || 'row'}: ${i.message}`).join('; ');
}

export async function importDryRun(ctx: Ctx, imp: RegistryImportDef, i: { format: 'json' | 'csv'; source: 'owner_catalog' | 'import'; rows?: unknown[]; csv?: string }) {
  const m = requireRole(ctx, 'owner', 'manager');
  const parentKeys = [...imp.parentFields.map(([k]) => k), 'code', 'familyTitle', 'sourceRef'];
  const raw: unknown[] = i.format === 'csv' ? csvToRows(imp.def, parentKeys, i.csv ?? '') : i.rows ?? [];
  if (raw.length > 2000) throw invalid('At most 2000 rows per import.');
  const rejected: Array<{ line: number; code: string | null; reason: string }> = [];
  const accepted: Array<{ line: number; row: Record<string, unknown>; content: Content; action: 'create' | 'new_version' }> = [];
  const unchanged: string[] = [];
  const seen = new Set<string>();
  const parsed: Array<{ line: number; row: Record<string, unknown> }> = [];
  raw.forEach((r, idx) => {
    const line = idx + 1;
    const res = imp.rowSchema.safeParse(r);
    const code = (r as { code?: unknown })?.code;
    if (!res.success) { rejected.push({ line, code: typeof code === 'string' ? code : null, reason: issues(res.error) }); return; }
    if (seen.has(String(res.data.code))) { rejected.push({ line, code: String(res.data.code), reason: 'repeated code in this file' }); return; }
    seen.add(String(res.data.code));
    parsed.push({ line, row: res.data });
  });
  const existing = new Map((await imp.existing(ctx.db, m.organizationId, parsed.map((p) => String(p.row.code)))).map((e) => [String(e.code), e]));
  for (const { line, row } of parsed) {
    const code = String(row.code);
    let content: Content;
    try { content = normalizeContent(imp.def, row.content as Content); } catch (e) { rejected.push({ line, code, reason: (e as Error).message }); continue; }
    const cur = existing.get(code);
    if (!cur) {
      const why = imp.check ? await imp.check(ctx.db, m.organizationId, row) : null;
      if (why) { rejected.push({ line, code, reason: why }); continue; }
      accepted.push({ line, row, content, action: 'create' });
      continue;
    }
    if (!cur.active) { rejected.push({ line, code, reason: 'this code is retired and is never reused' }); continue; }
    const diff = imp.parentFields.filter(([k, col]) => row[k] !== undefined && (row[k] ?? null) !== (cur[col] ?? null)).map(([k]) => k);
    if (diff.length) { rejected.push({ line, code, reason: `item fields differ from the existing item (${diff.join(', ')}); edit the item first` }); continue; }
    const od = await openDraft(ctx.db, imp, String(cur.id), row);
    if (od.draft && !od.supersede) { rejected.push({ line, code, reason: 'the item has an open draft; finish or edit it first' }); continue; }
    const last = await one<{ content_hash: string }>(ctx.db, `select content_hash from ops.${imp.def.versionTable} where ${imp.def.parentFk}=$1 order by version desc limit 1`, [cur.id]);
    if (last?.content_hash === hashVersion(imp.def, cur, content)) { unchanged.push(code); continue; }
    accepted.push({ line, row, content, action: 'new_version' });
  }
  const manifest = {
    format: i.format, source: i.source, total: raw.length, accepted: accepted.length, rejected,
    creates: accepted.filter((a) => a.action === 'create').length, new_versions: accepted.filter((a) => a.action === 'new_version').length, unchanged,
    families_to_create: [...new Set(accepted.filter((a) => a.row.familyTitle).map((a) => String(a.row.familyKey)))],
    needs_owner_input: accepted.map((a) => ({ code: a.row.code, fields: needsOwnerInput(imp.def, a.content) })).filter((x) => x.fields.length),
  };
  const digest = contentHash({ registry: imp.def.importSource, source: i.source, rows: raw });
  return tx(ctx.db, async (c) => {
    const prior = await one<{ id: string; status: string }>(c, `select id, status from ops.import_batches where organization_id=$1 and source=$2 and source_digest=$3`, [m.organizationId, imp.def.importSource, digest]);
    if (prior) return { batchId: prior.id, status: prior.status, manifest };
    const b = (await one<{ id: string }>(c, `insert into ops.import_batches (organization_id, source, manifest, source_digest, created_by) values ($1,$2,$3,$4,$5) returning id`,
      [m.organizationId, imp.def.importSource, JSON.stringify({ ...manifest, rows: accepted.map((a) => ({ line: a.line, row: a.row, action: a.action })) }), digest, m.id]))!;
    await audit(c, ctx, { action: `${imp.def.audit}.import_dry_run`, subjectType: 'import_batch', subjectId: b.id, outcome: 'succeeded', metadata: { total: manifest.total, accepted: manifest.accepted, rejected: rejected.length } });
    return { batchId: b.id, status: 'dry_run', manifest };
  });
}

/** Owner + step-up. Creates unapproved DRAFT versions only; rows that no
 *  longer fit (someone changed the item since the dry run) are reported. */
export async function importApply(ctx: Ctx, imp: RegistryImportDef, batchId: string) {
  return tx(ctx.db, async (c) => {
    const m = await requireOwnerStepUp(ctx, c, `${imp.def.audit}.import_apply`);
    const b = await one<{ id: string; status: string; source: string; manifest: { source: 'owner_catalog' | 'import'; rows: Array<{ line: number; row: Record<string, unknown> }> } }>(c,
      `select * from ops.import_batches where id=$1 and organization_id=$2 and source=$3 for update`, [batchId, m.organizationId, imp.def.importSource]);
    if (!b) throw notFound('import');
    if (b.status === 'applied') return { batchId, created: 0, versions: 0, skipped: [], replayed: true };
    if (b.status !== 'dry_run') throw conflict('bad_state', `Import is ${b.status}.`);
    let created = 0;
    let versions = 0;
    const skipped: Array<{ line: number; code: string; reason: string }> = [];
    for (const { line, row } of b.manifest.rows) {
      const code = String(row.code);
      const content = normalizeContent(imp.def, imp.rowSchema.parse(row).content as Content);
      let [cur] = await imp.existing(c, m.organizationId, [code]);
      if (cur && !cur.active) { skipped.push({ line, code, reason: 'retired' }); continue; }
      if (cur) {
        const od = await openDraft(c, imp, String(cur.id), row);
        if (od.draft && !od.supersede) { skipped.push({ line, code, reason: 'open draft' }); continue; }
        if (od.draft) {
          const p = await loadParent(c, imp.def, String(cur.id), m.organizationId);
          if (od.draft.content_hash === hashVersion(imp.def, p, content)) { skipped.push({ line, code, reason: 'unchanged' }); continue; }
          await c.query(`update ops.${imp.def.versionTable} set status='retired', updated_at=now() where id=$1`, [od.draft.id]);
          await invalidatePending(c, imp.def, od.draft.id, 'superseded by a newer import');
        }
      }
      if (!cur) {
        const why = imp.check ? await imp.check(c, m.organizationId, row) : null;
        if (why) { skipped.push({ line, code, reason: why }); continue; }
        await imp.createParent(c, m.organizationId, m.id, row);
        [cur] = await imp.existing(c, m.organizationId, [code]);
        created++;
      }
      const parent = await loadParent(c, imp.def, String(cur.id), m.organizationId);
      await insertVersion(c, imp.def, m.organizationId, parent, content, m.id, { source: b.manifest.source === 'owner_catalog' ? 'owner_catalog' : 'import', sourceRef: String(row.sourceRef), importBatchId: b.id });
      versions++;
    }
    await c.query(`update ops.import_batches set status='applied', approved_by=$2, approved_at=now(), applied_at=now() where id=$1`, [b.id, m.id]);
    await audit(c, ctx, { action: `${imp.def.audit}.import_apply`, subjectType: 'import_batch', subjectId: b.id, outcome: 'succeeded', metadata: { created, versions, skipped: skipped.length } });
    return { batchId, created, versions, skipped, replayed: false };
  });
}

export const catalogImportDryRun = (ctx: Ctx, i: Parameters<typeof importDryRun>[2]) => importDryRun(ctx, CATALOG_IMPORT, i);
export const catalogImportApply = (ctx: Ctx, batchId: string) => importApply(ctx, CATALOG_IMPORT, batchId);
