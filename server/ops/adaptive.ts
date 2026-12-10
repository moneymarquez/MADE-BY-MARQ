import { z } from 'zod';
import type { Queryable, Tx } from './db';
import { one, many, tx } from './db';
import type { Ctx } from './context';
import { assertClientAccess, requireRole } from './authz';
import { audit } from './audit';
import { conflict, fromPg, invalid, notFound } from './errors';
import { contentHash } from './crypto';
import { requestApproval } from './commercial';
import { DIMENSIONS, SITUATIONS, SIZE_BANDS, createDiagnosticIn, rehash } from './diagnostics';
import { SYSTEM_MODULES } from './adaptive-seed';

// Adaptive questionnaires (DEV-126; spec 12 §2 and §11; owner decision D-36).
//
// - A question module is a versioned package of questions with declarative
//   `applies_when` conditions over the business profile. Industry is never a
//   gate: there is no industry list. A business that matches no playbook
//   still gets the universal core (all 23 diagnostic dimensions), its
//   situation modules, its business-model modules and the "how your business
//   makes money" block.
// - `assemble(profile, modules)` is pure and deterministic. It uses APPROVED
//   module versions only; drafts are listed as pending, never asked.
// - `evaluate(questions, answers)` runs on the server for every save and
//   submit: hidden answers (showIf false) are dropped, `requiredIf` is
//   enforced, an `exclusive` option must be picked alone, and values are
//   checked against their type.
// - A retired question key is never asked again and can never be reused;
//   answers already given under it stay readable in their pinned set.
// - Approval of a module version is owner-only and hash-bound (approval kind
//   `question_module`), decided in approvals.decide.
// - A submitted questionnaire can prefill a DRAFT diagnostic: answers become
//   `assumption` findings, unanswered dimensions become `unknown` findings.
//   Nothing is submitted or approved by the prefill.

export const QUESTION_TYPES = ['text', 'long_text', 'number', 'money', 'percent', 'choice', 'multi', 'yes_no', 'date'] as const;
export const MODULE_KINDS = ['core', 'situation', 'business_model', 'playbook', 'custom'] as const;
export const MODEL_TAGS = ['service', 'product', 'subscription', 'marketplace', 'b2b', 'b2c', 'nonprofit', 'local', 'online'] as const;
export type ModuleKind = (typeof MODULE_KINDS)[number];
export type Dimension = (typeof DIMENSIONS)[number];

export type Cond =
  | { key: string; eq?: string | number | boolean; in?: string[]; gt?: number; lt?: number; answered?: boolean }
  | { all: Cond[] }
  | { any: Cond[] };

export interface AdaptiveQuestion {
  key: string;
  label: string;
  help?: string;
  section?: string;
  type: (typeof QUESTION_TYPES)[number];
  options?: string[];
  required?: boolean;
  requiredIf?: Cond;
  showIf?: Cond;
  exclusive?: string[];
  maps_to: Dimension;
  appliesTo?: { situations?: string[]; tags?: string[] };
}

export interface AppliesWhen {
  match?: 'all' | 'any';
  situations?: string[];
  business_model_tags?: string[];
  size_bands?: string[];
  customer_types?: string[];
  naics_prefixes?: string[];
  industry_keywords?: string[];
  client_ids?: string[];
  when_no_playbook?: boolean;
}

export interface ModuleRow {
  id?: string;
  key: string;
  version: number;
  status: 'draft' | 'approved' | 'retired';
  kind: ModuleKind;
  title: string;
  applies_when: AppliesWhen;
  questions: AdaptiveQuestion[];
  retired_keys: string[];
  content_hash?: string;
}

export interface ProfileLike {
  client_id?: string | null;
  industry_text: string;
  naics_code?: string | null;
  business_model?: string | null;
  tags?: string[] | null;
  stage_situations: string[];
  customer_types?: unknown;
  size_band?: string | null;
}

export type Answer = string | number | string[];
export type AssembledQuestion = AdaptiveQuestion & { module: string; module_version: number };

// ── Validation schemas (shared with the routes) ─────────────────────────
const qkey = z.string().regex(/^[a-z][a-z0-9_]{1,40}$/, 'Question keys are lower-case letters, digits and underscores');
const leaf = z.object({
  key: qkey,
  eq: z.union([z.string().max(200), z.number(), z.boolean()]).optional(),
  in: z.array(z.string().max(200)).min(1).max(30).optional(),
  gt: z.number().optional(),
  lt: z.number().optional(),
  answered: z.boolean().optional(),
}).strict().refine((c) => ['eq', 'in', 'gt', 'lt', 'answered'].filter((k) => (c as Record<string, unknown>)[k] !== undefined).length === 1, 'A condition needs exactly one of eq, in, gt, lt or answered');
export const condSchema: z.ZodType<Cond> = z.lazy(() => z.union([
  leaf,
  z.object({ all: z.array(condSchema).min(1).max(10) }).strict(),
  z.object({ any: z.array(condSchema).min(1).max(10) }).strict(),
])) as z.ZodType<Cond>;

export const questionSchema = z.object({
  key: qkey,
  label: z.string().trim().min(1).max(300),
  help: z.string().trim().max(500).optional(),
  section: z.string().trim().max(80).optional(),
  type: z.enum(QUESTION_TYPES),
  options: z.array(z.string().trim().min(1).max(120)).min(2).max(20).optional(),
  required: z.boolean().optional(),
  requiredIf: condSchema.optional(),
  showIf: condSchema.optional(),
  exclusive: z.array(z.string().trim().min(1).max(120)).min(1).max(5).optional(),
  maps_to: z.enum(DIMENSIONS),
  appliesTo: z.object({ situations: z.array(z.enum(SITUATIONS)).max(6).optional(), tags: z.array(z.enum(MODEL_TAGS)).max(9).optional() }).strict().optional(),
}).strict().superRefine((q, c) => {
  const hasOptions = q.type === 'choice' || q.type === 'multi';
  if (hasOptions && !q.options) c.addIssue({ code: 'custom', message: `Question "${q.key}" needs options` });
  if (!hasOptions && q.options) c.addIssue({ code: 'custom', message: `Question "${q.key}" (${q.type}) takes no options` });
  if (q.options && new Set(q.options).size !== q.options.length) c.addIssue({ code: 'custom', message: `Question "${q.key}" repeats an option` });
  if (q.exclusive && (q.type !== 'multi' || !q.exclusive.every((x) => q.options?.includes(x)))) c.addIssue({ code: 'custom', message: `Exclusive options of "${q.key}" must be options of a multi-choice question` });
});

export const appliesWhenSchema = z.object({
  match: z.enum(['all', 'any']).optional(),
  situations: z.array(z.enum(SITUATIONS)).max(6).optional(),
  business_model_tags: z.array(z.enum(MODEL_TAGS)).max(9).optional(),
  size_bands: z.array(z.enum(SIZE_BANDS)).max(5).optional(),
  customer_types: z.array(z.string().trim().min(2).max(60)).max(20).optional(),
  naics_prefixes: z.array(z.string().regex(/^[0-9]{2,6}$/)).max(20).optional(),
  industry_keywords: z.array(z.string().trim().min(2).max(60)).max(30).optional(),
  client_ids: z.array(z.string().uuid()).max(20).optional(),
  when_no_playbook: z.boolean().optional(),
}).strict();

export const moduleInputSchema = z.object({
  key: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
  kind: z.enum(MODULE_KINDS),
  title: z.string().trim().min(1).max(200),
  appliesWhen: appliesWhenSchema,
  questions: z.array(questionSchema).min(1).max(60),
  retiredKeys: z.array(qkey).max(100).optional(),
}).strict();
export type ModuleInput = z.infer<typeof moduleInputSchema>;

export const answerValue = z.union([z.string().max(4000), z.number().finite(), z.boolean(), z.array(z.string().max(200)).max(20), z.null()]);
export const answersSchema = z.record(qkey, answerValue).refine((o) => Object.keys(o).length <= 200, 'Too many answers');

// ── Profile reading ─────────────────────────────────────────────────────
const lower = (v: unknown) => (Array.isArray(v) ? v.map(String).join(' \n ') : typeof v === 'string' ? v : '').toLowerCase();
const TAG_SYNONYMS: Record<string, string> = { retail: 'product', ecommerce: 'online', 'e-commerce': 'online', online_only: 'online', field_service: 'local', non_profit: 'nonprofit', saas: 'subscription', membership: 'subscription' };

/** Business-model tags: explicit profile tags first, then deterministic
 *  keyword inference from the free-text business model, industry and
 *  customer types. Inference only adds modules; it never removes any. */
export function modelTags(p: ProfileLike): string[] {
  const tags = new Set<string>();
  for (const t of p.tags ?? []) {
    const k = t.trim().toLowerCase().replace(/\s+/g, '_');
    const v = TAG_SYNONYMS[k] ?? k;
    if ((MODEL_TAGS as readonly string[]).includes(v)) tags.add(v);
  }
  const text = `${p.business_model ?? ''} \n ${p.industry_text}`.toLowerCase();
  // "…for small clinics" names the customer, not the business: what the
  // business itself is or does is read without "for …" phrases.
  const own = text.replace(/\bfor\b[^.,;\n]*/g, ' ');
  const cust = lower(p.customer_types);
  const rules: Array<[string, RegExp, string]> = [
    ['nonprofit', /\b(non-?profit|not-for-profit|charit|501\s?\(?c\)?|ngo|food (pantry|bank)|mutual aid|donation|ministry)/, text],
    ['subscription', /\b(subscription|saas|membership|recurring|retainer|monthly plan)/, text],
    ['marketplace', /\b(marketplace|two-sided|platform (connecting|for)|matchmaking)/, text],
    ['product', /\b(product|retail|shop|store|e-?commerce|merch|goods|manufactur|wholesale|bakery|brewery|apparel)/, own],
    ['service', /\b(service|consult|agency|practice|clinic|repair|clean|rental|rent|coach|salon|dental|dentist|therap|legal|account|contractor|studio|care|tutor|plumb|landscap|install)/, own],
    ['local', /\b(mobile|on-?site|field|home service|local|in-person|storefront|clinic|practice|pantry|restaurant|salon|delivery|neighborhood|plumb|landscap)/, own],
    ['online', /\b(online|e-?commerce|saas|software|app\b|digital|remote|virtual|web-?based)/, text],
    ['b2b', /\b(b2b|business(es)?|compan(y|ies)|enterprise|firms|organizations|clinics|practices|agencies)\b/, cust],
    ['b2b', /\b(b2b|for (small )?businesses|for companies)\b/, text],
    ['b2c', /\b(consumer|household|individual|famil|patient|resident|people|homeowner|parent|student|guest|neighbor)/, cust],
    ['b2c', /\bb2c\b/, text],
  ];
  for (const [tag, re, hay] of rules) if (re.test(hay)) tags.add(tag);
  // "Online-only" means no in-person delivery.
  if (tags.has('local')) tags.delete('online');
  return MODEL_TAGS.filter((t) => tags.has(t));
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function matches(aw: AppliesWhen, p: ProfileLike, tags: string[], noPlaybook: boolean): boolean {
  const text = `${p.industry_text} \n ${p.business_model ?? ''}`.toLowerCase();
  const cust = lower(p.customer_types);
  const checks: boolean[] = [];
  if (aw.situations?.length) checks.push(aw.situations.some((s) => p.stage_situations.includes(s)));
  if (aw.business_model_tags?.length) checks.push(aw.business_model_tags.some((t) => tags.includes(t)));
  if (aw.size_bands?.length) checks.push(Boolean(p.size_band && aw.size_bands.includes(p.size_band)));
  if (aw.customer_types?.length) checks.push(aw.customer_types.some((k) => cust.includes(k.toLowerCase())));
  if (aw.naics_prefixes?.length) checks.push(Boolean(p.naics_code && aw.naics_prefixes.some((x) => p.naics_code!.startsWith(x))));
  if (aw.industry_keywords?.length) checks.push(aw.industry_keywords.some((k) => new RegExp(`\\b${escapeRe(k.toLowerCase())}`).test(text)));
  if (aw.client_ids?.length) checks.push(Boolean(p.client_id && aw.client_ids.includes(p.client_id)));
  if (aw.when_no_playbook) checks.push(noPlaybook);
  if (!checks.length) return true;
  return aw.match === 'any' ? checks.some(Boolean) : checks.every(Boolean);
}

// ── Assembly (pure) ──────────────────────────────────────────────────────
const KIND_RANK: Record<ModuleKind, number> = { core: 0, situation: 1, business_model: 2, playbook: 3, custom: 4 };
const conditionCount = (aw: AppliesWhen) => Object.entries(aw).filter(([k, v]) => k !== 'match' && (Array.isArray(v) ? v.length : Boolean(v))).length;

function moduleOrder(a: ModuleRow, b: ModuleRow): number {
  const k = KIND_RANK[a.kind] - KIND_RANK[b.kind];
  if (k) return k;
  const rank = (m: ModuleRow) => {
    if (m.kind === 'core') return conditionCount(m.applies_when);
    if (m.kind === 'situation') return Math.min(...(m.applies_when.situations ?? []).map((s) => SITUATIONS.indexOf(s as (typeof SITUATIONS)[number])).filter((i) => i >= 0), 99);
    if (m.kind === 'business_model') return Math.min(...(m.applies_when.business_model_tags ?? []).map((t) => MODEL_TAGS.indexOf(t as (typeof MODEL_TAGS)[number])).filter((i) => i >= 0), 99);
    return 0;
  };
  return rank(a) - rank(b) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

export function moduleHash(m: Pick<ModuleRow, 'key' | 'version' | 'kind' | 'title' | 'applies_when' | 'questions' | 'retired_keys'>): string {
  return contentHash({ key: m.key, version: m.version, kind: m.kind, title: m.title, applies_when: m.applies_when, questions: m.questions, retired_keys: [...m.retired_keys].sort() });
}

/** The ordered question set for a profile. Pure and deterministic: the same
 *  profile and modules always give the same set. Only approved modules are
 *  used; drafts that would apply are reported as `pending`. */
export function assemble(profile: ProfileLike, modules: ModuleRow[]) {
  const tags = modelTags(profile);
  const latest = (status: ModuleRow['status']) => {
    const by = new Map<string, ModuleRow>();
    for (const m of modules) if (m.status === status && (!by.has(m.key) || by.get(m.key)!.version < m.version)) by.set(m.key, m);
    return by;
  };
  const approved = latest('approved');
  // Retired keys take effect once a version that retires them was approved.
  const retired = new Set(modules.filter((m) => m.status !== 'draft').flatMap((m) => m.retired_keys));
  const pool = [...approved.values()];
  const playbooks = pool.filter((m) => m.kind === 'playbook' && matches(m.applies_when, profile, tags, false));
  const noPlaybook = playbooks.length === 0;
  const chosen = pool.filter((m) => (m.kind === 'playbook' ? playbooks.includes(m) : matches(m.applies_when, profile, tags, noPlaybook))).sort(moduleOrder);

  const seen = new Set<string>();
  const questions: AssembledQuestion[] = [];
  for (const m of chosen) {
    for (const q of m.questions) {
      if (retired.has(q.key) || m.retired_keys.includes(q.key) || seen.has(q.key)) continue;
      if (q.appliesTo?.situations?.length && !q.appliesTo.situations.some((s) => profile.stage_situations.includes(s))) continue;
      if (q.appliesTo?.tags?.length && !q.appliesTo.tags.some((t) => tags.includes(t))) continue;
      seen.add(q.key);
      questions.push({ ...q, section: q.section ?? m.title, module: m.key, module_version: m.version });
    }
  }
  const coverage = Object.fromEntries(DIMENSIONS.map((d) => [d, questions.filter((q) => q.maps_to === d).length])) as Record<Dimension, number>;
  const pending = [...latest('draft').values()]
    .filter((d) => (approved.get(d.key)?.version ?? 0) < d.version)
    .filter((d) => (d.kind === 'playbook' ? matches(d.applies_when, profile, tags, false) : matches(d.applies_when, profile, tags, noPlaybook)))
    .sort(moduleOrder)
    .map((d) => ({ id: d.id ?? null, key: d.key, version: d.version, kind: d.kind, title: d.title, questions: d.questions.length }));
  return {
    questions,
    modules: chosen.map((m) => ({ id: m.id ?? null, key: m.key, version: m.version, kind: m.kind, title: m.title, content_hash: m.content_hash ?? moduleHash(m) })),
    tags,
    playbookMatched: !noPlaybook,
    coreApproved: chosen.some((m) => m.kind === 'core' && conditionCount(m.applies_when) === 0),
    coverage,
    missingDimensions: DIMENSIONS.filter((d) => coverage[d] === 0),
    retiredKeys: [...retired].sort(),
    pending,
  };
}

// ── Evaluation (server-side; the UI uses the same rules for display) ────
export function test(c: Cond, answers: Record<string, Answer>): boolean {
  if ('all' in c) return c.all.every((x) => test(x, answers));
  if ('any' in c) return c.any.some((x) => test(x, answers));
  const v = answers[c.key];
  if (c.answered !== undefined) return (v !== undefined) === c.answered;
  if (v === undefined) return false;
  if (c.eq !== undefined) return Array.isArray(v) ? v.includes(String(c.eq)) : String(v) === String(c.eq);
  if (c.in) return Array.isArray(v) ? v.some((x) => c.in!.includes(x)) : c.in.includes(String(v));
  if (c.gt !== undefined) return typeof v === 'number' && v > c.gt;
  if (c.lt !== undefined) return typeof v === 'number' && v < c.lt;
  return false;
}

type Norm = { value?: Answer; error?: string };
function normalize(q: AdaptiveQuestion, raw: unknown): Norm {
  if (raw === undefined || raw === null || raw === '' || (Array.isArray(raw) && raw.length === 0)) return {};
  switch (q.type) {
    case 'text':
    case 'long_text': {
      if (typeof raw !== 'string') return { error: 'Enter text.' };
      const s = raw.trim().slice(0, q.type === 'text' ? 1000 : 4000);
      return s ? { value: s } : {};
    }
    case 'number':
    case 'money':
    case 'percent': {
      const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^-?\d+(\.\d+)?$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
      if (!Number.isFinite(n)) return { error: 'Enter a number.' };
      if ((q.type === 'money' || q.type === 'percent') && n < 0) return { error: 'Enter zero or more.' };
      if (q.type === 'percent' && n > 100) return { error: 'Enter a percentage from 0 to 100.' };
      if (Math.abs(n) > 1e12) return { error: 'That number is too large.' };
      return { value: n };
    }
    case 'choice':
      if (typeof raw !== 'string' || !q.options?.includes(raw)) return { error: 'Choose one of the options.' };
      return { value: raw };
    case 'multi': {
      if (!Array.isArray(raw) || !raw.every((x) => typeof x === 'string' && q.options?.includes(x))) return { error: 'Choose from the options.' };
      const picked = q.options!.filter((o) => (raw as string[]).includes(o));
      const alone = (q.exclusive ?? []).find((x) => picked.includes(x));
      if (alone && picked.length > 1) return { error: `"${alone}" must be chosen on its own.` };
      return { value: picked };
    }
    case 'yes_no':
      if (raw === true || raw === 'yes') return { value: 'yes' };
      if (raw === false || raw === 'no') return { value: 'no' };
      return { error: 'Answer yes or no.' };
    case 'date':
      if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(Date.parse(`${raw}T00:00:00Z`))) return { error: 'Enter a date.' };
      return { value: raw };
  }
}

/** Walks the questions in order. Hidden questions (showIf false) are not
 *  asked and their answers are dropped; a question is required when
 *  `required`, or when its `requiredIf` holds over the answers so far. */
export function evaluate(questions: AdaptiveQuestion[], answers: Record<string, unknown>) {
  const clean: Record<string, Answer> = {};
  const visible: string[] = [];
  const required: string[] = [];
  const missing: string[] = [];
  const errors: Record<string, string> = {};
  for (const q of questions) {
    if (q.showIf && !test(q.showIf, clean)) continue;
    visible.push(q.key);
    const n = normalize(q, answers?.[q.key]);
    if (n.error) errors[q.key] = n.error;
    else if (n.value !== undefined) clean[q.key] = n.value;
    const req = Boolean(q.required) || Boolean(q.requiredIf && test(q.requiredIf, clean));
    if (req) {
      required.push(q.key);
      if (clean[q.key] === undefined && !errors[q.key]) missing.push(q.key);
    }
  }
  return { clean, visible, required, missing, errors };
}

const condKeys = (c: Cond): string[] => ('all' in c ? c.all.flatMap(condKeys) : 'any' in c ? c.any.flatMap(condKeys) : [c.key]);

// ── Database layer ──────────────────────────────────────────────────────
const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn();
  } catch (err) {
    throw fromPg(err) ?? err;
  }
};

/** Seeds the system's generic modules as DRAFT version 1, once per key. */
export async function ensureSeedModules(q: Queryable, orgId: string) {
  for (const s of SYSTEM_MODULES) {
    const row = { key: s.key, version: 1, kind: s.kind, title: s.title, applies_when: s.appliesWhen, questions: s.questions, retired_keys: [] as string[] };
    await q.query(`insert into ops.question_modules (organization_id, key, version, status, kind, title, applies_when, questions, retired_keys, content_hash, source)
      values ($1,$2,1,'draft',$3,$4,$5,$6,'{}',$7,'system') on conflict (organization_id, key, version) do nothing`,
    [orgId, s.key, s.kind, s.title, JSON.stringify(s.appliesWhen), JSON.stringify(s.questions), moduleHash(row)]);
  }
}

async function loadModules(q: Queryable, orgId: string): Promise<ModuleRow[]> {
  return many<ModuleRow>(q, `select id, key, version, status, kind, title, applies_when, questions, retired_keys, content_hash from ops.question_modules where organization_id=$1 order by key, version`, [orgId]);
}

export async function listModules(ctx: Ctx) {
  const m = requireRole(ctx, 'owner', 'manager');
  await ensureSeedModules(ctx.db, m.organizationId);
  return many(ctx.db, `select qm.id, qm.key, qm.version, qm.status, qm.kind, qm.title, qm.applies_when, qm.source, qm.content_hash, qm.created_at, qm.approved_at,
      jsonb_array_length(qm.questions) as question_count, cardinality(qm.retired_keys) as retired_count,
      (select a.status from ops.approvals a where a.kind='question_module' and a.subject_id=qm.id order by a.requested_at desc limit 1) as approval_status
    from ops.question_modules qm where qm.organization_id=$1 order by array_position(array['core','situation','business_model','playbook','custom'], qm.kind), qm.key, qm.version desc`, [m.organizationId]);
}

export async function getModule(ctx: Ctx, id: string) {
  const m = requireRole(ctx, 'owner', 'manager');
  const row = await one(ctx.db, `select * from ops.question_modules where id=$1 and organization_id=$2`, [id, m.organizationId]);
  if (!row) throw notFound('question module');
  const approval = await one(ctx.db, `select id, status, requested_at, decided_at, reason from ops.approvals where kind='question_module' and subject_id=$1 order by requested_at desc limit 1`, [id]);
  return { module: row, approval: approval ?? null };
}

export async function createModuleDraft(ctx: Ctx, input: ModuleInput) {
  const m = requireRole(ctx, 'owner', 'manager');
  return wrap(() => tx(ctx.db, async (c) => {
    await ensureSeedModules(c, m.organizationId);
    // Serialize module creation per organization so key checks are reliable.
    await c.query(`select pg_advisory_xact_lock(hashtext('question_modules:' || $1))`, [m.organizationId]);
    const all = await loadModules(c, m.organizationId);
    const same = all.filter((x) => x.key === input.key);
    if (same.length && same[0].kind !== input.kind) throw invalid(`Module "${input.key}" is a ${same[0].kind} module; its kind cannot change.`);
    const keys = new Set<string>();
    for (const q of input.questions) {
      if (keys.has(q.key)) throw invalid(`Question key "${q.key}" is repeated.`);
      keys.add(q.key);
    }
    // A retired key is never reused, in this module or any other.
    const retiredAnywhere = new Set(all.flatMap((x) => x.retired_keys));
    const retired = new Set([...same.flatMap((x) => x.retired_keys), ...(input.retiredKeys ?? [])]);
    const reused = input.questions.find((q) => retiredAnywhere.has(q.key) || retired.has(q.key));
    if (reused) throw invalid(`Question key "${reused.key}" was retired and can never be reused. Choose a new key.`);
    // A question key belongs to one module.
    const owner = new Map<string, string>();
    for (const x of all) if (x.key !== input.key) for (const q of x.questions) owner.set(q.key, x.key);
    const taken = input.questions.find((q) => owner.has(q.key));
    if (taken) throw invalid(`Question key "${taken.key}" already belongs to module "${owner.get(taken.key)}".`);
    if ((input.kind === 'playbook' || input.kind === 'custom') && conditionCount(input.appliesWhen) === 0) {
      throw invalid('A playbook or custom module needs at least one condition in "applies when".');
    }
    // Conditions may refer to this module's questions or any other module's.
    const known = new Set([...keys, ...owner.keys()]);
    for (const q of input.questions) {
      for (const k of [...(q.showIf ? condKeys(q.showIf) : []), ...(q.requiredIf ? condKeys(q.requiredIf) : [])]) {
        if (!known.has(k)) throw invalid(`Question "${q.key}" depends on "${k}", which no module asks.`);
        if (k === q.key) throw invalid(`Question "${q.key}" cannot depend on itself.`);
      }
    }
    const version = (same.reduce((a, x) => Math.max(a, x.version), 0)) + 1;
    const row = { key: input.key, version, kind: input.kind, title: input.title.trim(), applies_when: input.appliesWhen, questions: input.questions as AdaptiveQuestion[], retired_keys: [...retired].sort() };
    const hash = moduleHash(row);
    const ins = (await one<{ id: string }>(c, `insert into ops.question_modules (organization_id, key, version, status, kind, title, applies_when, questions, retired_keys, content_hash, source, created_by)
      values ($1,$2,$3,'draft',$4,$5,$6,$7,$8,$9,'staff',$10) returning id`,
    [m.organizationId, row.key, version, row.kind, row.title, JSON.stringify(row.applies_when), JSON.stringify(row.questions), row.retired_keys, hash, m.id]))!;
    await audit(c, ctx, { action: 'question_module.create', subjectType: 'question_module', subjectId: ins.id, outcome: 'succeeded', version, metadata: { key: row.key, kind: row.kind } });
    return { id: ins.id, key: row.key, version, contentHash: hash };
  }));
}

export async function submitModule(ctx: Ctx, id: string) {
  const m = requireRole(ctx, 'owner', 'manager');
  return wrap(() => tx(ctx.db, async (c) => {
    const row = await one<ModuleRow & { id: string; organization_id: string }>(c, `select * from ops.question_modules where id=$1 and organization_id=$2 for update`, [id, m.organizationId]);
    if (!row) throw notFound('question module');
    if (row.status !== 'draft') throw conflict('bad_state', `This module version is ${row.status}; create a new version to change it.`);
    const newer = await one(c, `select 1 from ops.question_modules where organization_id=$1 and key=$2 and version > $3`, [m.organizationId, row.key, row.version]);
    if (newer) throw conflict('superseded', 'A newer version of this module exists; submit that one.');
    const fresh = moduleHash(row);
    if (fresh !== row.content_hash) throw conflict('changed', 'This module changed outside the app; it cannot be submitted.');
    const r = await requestApproval(c, ctx, { organizationId: m.organizationId, kind: 'question_module', subjectType: 'question_module', subjectId: id, subjectHash: fresh, recipientScope: { key: row.key, version: row.version } });
    await audit(c, ctx, { action: 'question_module.submit', subjectType: 'question_module', subjectId: id, outcome: 'succeeded', version: row.version, metadata: { approval_id: r.id, key: row.key } });
    return { approvalId: r.id, contentHash: fresh };
  }));
}

/** Called from approvals.decide for kind `question_module`. Returns a
 *  reason when the approval no longer matches the module version. */
export async function applyModuleDecision(c: Tx, ctx: Ctx, a: { subject_id: string; subject_hash: string; organization_id: string }, approve: boolean, ownerId: string): Promise<string | null> {
  const row = await one<ModuleRow & { id: string }>(c, `select * from ops.question_modules where id=$1 and organization_id=$2 for update`, [a.subject_id, a.organization_id]);
  if (!row) return 'question module no longer exists';
  if (row.status !== 'draft' || row.content_hash !== a.subject_hash || moduleHash(row) !== a.subject_hash) return 'question module changed or is no longer a draft';
  if (!approve) {
    await audit(c, ctx, { action: 'question_module.reject', subjectType: 'question_module', subjectId: row.id, outcome: 'succeeded', version: row.version });
    return null;
  }
  await c.query(`update ops.question_modules set status='retired' where organization_id=$1 and key=$2 and status='approved'`, [a.organization_id, row.key]);
  await c.query(`update ops.question_modules set status='approved', approved_by=$2, approved_at=now() where id=$1`, [row.id, ownerId]);
  await audit(c, ctx, { action: 'question_module.approve', subjectType: 'question_module', subjectId: row.id, outcome: 'succeeded', version: row.version, metadata: { key: row.key, content_hash: row.content_hash } });
  return null;
}

const profileFields = `client_id, version, industry_text, naics_code, business_model, tags, stage_situations, customer_types, size_band`;

/** Owner/manager: what a hypothetical profile would be asked (no client). */
export async function previewForProfile(ctx: Ctx, p: ProfileLike) {
  const m = requireRole(ctx, 'owner', 'manager');
  await ensureSeedModules(ctx.db, m.organizationId);
  return assemble(p, await loadModules(ctx.db, m.organizationId));
}

export async function previewForClient(ctx: Ctx, clientId: string) {
  const m = await assertClientAccess(ctx, ctx.db, clientId);
  const p = await one<ProfileLike & { version: number }>(ctx.db, `select ${profileFields} from ops.business_profiles where client_id=$1 order by version desc limit 1`, [clientId]);
  if (!p) throw conflict('no_profile', 'Save the business profile first; the questions adapt to it.');
  await ensureSeedModules(ctx.db, m.organizationId);
  return { profileVersion: p.version, ...assemble(p, await loadModules(ctx.db, m.organizationId)) };
}

async function engagementScope(ctx: Ctx, q: Queryable, engagementId: string) {
  const e = await one<{ id: string; client_id: string }>(q, `select id, client_id from ops.engagements where id=$1`, [engagementId]);
  if (!e) throw notFound('engagement');
  const m = await assertClientAccess(ctx, q, e.client_id);
  return { e, m };
}

type AqRow = { id: string; organization_id: string; client_id: string; engagement_id: string; profile_version: number; questions: AssembledQuestion[]; content_hash: string; module_versions: unknown[]; answers: Record<string, Answer>; status: string; prefilled_diagnostic_id: string | null };

async function aqScope(ctx: Ctx, q: Queryable, id: string, lock = false) {
  const r = await one<AqRow>(q, `select * from ops.adaptive_questionnaires where id=$1${lock ? ' for update' : ''}`, [id]);
  if (!r) throw notFound('questionnaire');
  const m = await assertClientAccess(ctx, q, r.client_id);
  return { r, m };
}

export async function listForEngagement(ctx: Ctx, engagementId: string) {
  await engagementScope(ctx, ctx.db, engagementId);
  return many(ctx.db, `select id, status, profile_version, module_versions, jsonb_array_length(questions) as question_count, created_at, submitted_at, prefilled_diagnostic_id, prefilled_at
    from ops.adaptive_questionnaires where engagement_id=$1 order by created_at desc`, [engagementId]);
}

/** Composes and pins the question set for an engagement ("fill in with the
 *  client" mode: staff enter the answers during a call). */
export async function startAdaptive(ctx: Ctx, engagementId: string) {
  return wrap(() => tx(ctx.db, async (c) => {
    const { e, m } = await engagementScope(ctx, c, engagementId);
    await c.query(`select id from ops.engagements where id=$1 for update`, [engagementId]);
    const p = await one<ProfileLike & { version: number }>(c, `select ${profileFields} from ops.business_profiles where client_id=$1 order by version desc limit 1`, [e.client_id]);
    if (!p) throw conflict('no_profile', 'Save the business profile first; the questions adapt to it.');
    const open = await one(c, `select 1 from ops.adaptive_questionnaires where engagement_id=$1 and status='draft'`, [engagementId]);
    if (open) throw conflict('open_draft', 'A questionnaire for this engagement is still open. Finish or submit it first.');
    await ensureSeedModules(c, m.organizationId);
    const set = assemble(p, await loadModules(c, m.organizationId));
    if (!set.coreApproved) throw conflict('modules_not_approved', 'The owner has not approved the core question module yet. Submit it from Team → Question modules.');
    const hash = contentHash({ questions: set.questions, modules: set.modules, profile_version: p.version });
    const row = (await one<{ id: string }>(c, `insert into ops.adaptive_questionnaires (organization_id, client_id, engagement_id, profile_version, questions, content_hash, module_versions, created_by)
      values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
    [m.organizationId, e.client_id, engagementId, p.version, JSON.stringify(set.questions), hash, JSON.stringify(set.modules), m.id]))!;
    for (const mod of set.modules) {
      await c.query(`insert into ops.adaptive_questionnaire_modules (organization_id, questionnaire_id, module_id) values ($1,$2,$3)`, [m.organizationId, row.id, mod.id]);
    }
    await audit(c, ctx, { action: 'adaptive_questionnaire.start', subjectType: 'adaptive_questionnaire', subjectId: row.id, outcome: 'succeeded', scope: { client_id: e.client_id, engagement_id: engagementId },
      metadata: { profile_version: p.version, modules: set.modules.map((x) => `${x.key}@${x.version}`).join(','), questions: set.questions.length, playbook: set.playbookMatched } });
    return { id: row.id, questions: set.questions.length, modules: set.modules, playbookMatched: set.playbookMatched };
  }));
}

export async function getAdaptive(ctx: Ctx, id: string) {
  const { r } = await aqScope(ctx, ctx.db, id);
  const ev = evaluate(r.questions, r.answers);
  return { questionnaire: r, state: { visible: ev.visible, required: ev.required, missing: ev.missing } };
}

export async function saveAnswers(ctx: Ctx, id: string, answers: Record<string, unknown>) {
  return wrap(() => tx(ctx.db, async (c) => {
    const { r } = await aqScope(ctx, c, id, true);
    if (r.status !== 'draft') throw conflict('already_submitted', 'This questionnaire was already submitted.');
    // Saving keeps only valid answers to visible questions; errors are
    // returned so the form can show them beside the question.
    const ev = evaluate(r.questions, answers);
    await c.query(`update ops.adaptive_questionnaires set answers=$2, updated_at=now() where id=$1`, [id, JSON.stringify(ev.clean)]);
    return { saved: Object.keys(ev.clean).length, visible: ev.visible, required: ev.required, missing: ev.missing, errors: ev.errors };
  }));
}

export async function submitAdaptive(ctx: Ctx, id: string, answers?: Record<string, unknown>) {
  return wrap(() => tx(ctx.db, async (c) => {
    const { r, m } = await aqScope(ctx, c, id, true);
    if (r.status !== 'draft') throw conflict('already_submitted', 'This questionnaire was already submitted.');
    const ev = evaluate(r.questions, answers ?? r.answers);
    if (Object.keys(ev.errors).length) throw invalid('Some answers are not valid.', { errors: ev.errors });
    if (ev.missing.length) throw invalid('Please answer the required questions.', { missing: ev.missing });
    await c.query(`update ops.adaptive_questionnaires set answers=$2, status='submitted', submitted_by=$3, submitted_at=now(), updated_at=now() where id=$1`, [id, JSON.stringify(ev.clean), m.id]);
    await audit(c, ctx, { action: 'adaptive_questionnaire.submit', subjectType: 'adaptive_questionnaire', subjectId: id, outcome: 'succeeded', scope: { client_id: r.client_id, engagement_id: r.engagement_id }, metadata: { answered: Object.keys(ev.clean).length } });
    return { submitted: true, answered: Object.keys(ev.clean).length };
  }));
}

const show = (v: Answer) => (Array.isArray(v) ? v.join(', ') : String(v));

/** A few deterministic readings of core answers; everything else is filed
 *  as an `opportunity` to classify, and every statement is an assumption. */
function classify(q: AdaptiveQuestion, v: Answer): { kind: string; statement: string } | null {
  if (q.key === 'has_website' && v === 'no') return { kind: 'problem', statement: 'The business has no website (client answer, to confirm).' };
  if (q.key === 'capacity_state' && v === 'We are over capacity') return { kind: 'problem', statement: 'The business reports being over capacity (client answer, to confirm).' };
  if (q.key === 'demand_evidence' && Array.isArray(v) && v.includes('None yet')) return { kind: 'unknown', statement: 'No evidence of demand yet (client answer).' };
  if (q.key === 'licenses' && (v === 'Not sure' || v === 'Yes, but I am not sure they are current')) return { kind: 'specialist_needed', statement: 'Licensing, permit or insurance status is uncertain; a qualified specialist should confirm what applies.' };
  return null;
}

/** Prefills the engagement's DRAFT diagnostic (creating one if none is
 *  open). Answers become `assumption` findings until staff verify them;
 *  dimensions with no answer become `unknown` findings. Never submits or
 *  approves anything. */
export async function prefillDiagnostic(ctx: Ctx, id: string) {
  return wrap(() => tx(ctx.db, async (c) => {
    const { r, m } = await aqScope(ctx, c, id, true);
    if (r.status !== 'submitted') throw conflict('not_submitted', 'Submit the questionnaire before prefilling the diagnostic.');
    if (r.prefilled_diagnostic_id) throw conflict('already_prefilled', 'This questionnaire already prefilled a diagnostic.');
    await c.query(`select id from ops.engagements where id=$1 for update`, [r.engagement_id]);
    let d = await one<{ id: string; status: string }>(c, `select id, status from ops.diagnostics where engagement_id=$1 and status in ('draft','in_review') for update`, [r.engagement_id]);
    if (d?.status === 'in_review') throw conflict('in_review', 'The open diagnostic is waiting for owner approval. Prefill after it is decided.');
    let created = false;
    if (!d) {
      const n = await createDiagnosticIn(c, ctx, r.engagement_id);
      d = { id: n.id, status: 'draft' };
      created = true;
    }
    const ev = evaluate(r.questions, r.answers);
    const existing = new Set((await many<{ dimension: string }>(c, `select distinct dimension from ops.diagnostic_findings where diagnostic_id=$1`, [d.id])).map((x) => x.dimension));
    const sortBase = (await one<{ n: number }>(c, `select coalesce(max(sort), -1)::int + 1 as n from ops.diagnostic_findings where diagnostic_id=$1`, [d.id]))!.n;
    const modules = (r.module_versions as Array<{ key: string; version: number }>).map((x) => `${x.key}@${x.version}`).join(', ');
    const rows: Array<{ dimension: string; kind: string; statement: string; label: string; keys: string[] }> = [];
    for (const dim of DIMENSIONS) {
      const answered = r.questions.filter((q) => q.maps_to === dim && ev.clean[q.key] !== undefined);
      if (!answered.length) {
        if (!existing.has(dim)) rows.push({ dimension: dim, kind: 'unknown', statement: 'Not answered in the adaptive questionnaire; ask the client.', label: 'verified', keys: r.questions.filter((q) => q.maps_to === dim).map((q) => q.key) });
        continue;
      }
      const plain: string[] = [];
      for (const q of answered) {
        const k = classify(q, ev.clean[q.key]);
        if (k) rows.push({ dimension: dim, kind: k.kind, statement: k.statement, label: 'assumption', keys: [q.key] });
        else plain.push(q.key);
      }
      if (plain.length) {
        const text = plain.map((k) => { const q = r.questions.find((x) => x.key === k)!; return `${q.label} ${show(ev.clean[k])}`; }).join(' · ');
        rows.push({ dimension: dim, kind: 'opportunity', statement: `Client answers, to classify and confirm: ${text}`.slice(0, 2000), label: 'assumption', keys: plain });
      }
    }
    let sort = sortBase;
    for (const f of rows) {
      await c.query(`insert into ops.diagnostic_findings (organization_id, diagnostic_id, dimension, kind, statement, evidence_label, evidence, severity, confidence, sort)
        values ($1,$2,$3,$4,$5,$6,$7,1,'low',$8)`,
      [m.organizationId, d.id, f.dimension, f.kind, f.statement, f.label,
        JSON.stringify({ source: 'adaptive_questionnaire', record_id: `adaptive_questionnaire:${r.id}`, question_keys: f.keys.join(','), modules }), sort++]);
    }
    await rehash(c, d.id);
    await c.query(`update ops.adaptive_questionnaires set prefilled_diagnostic_id=$2, prefilled_at=now(), updated_at=now() where id=$1`, [r.id, d.id]);
    await audit(c, ctx, { action: 'adaptive_questionnaire.prefill', subjectType: 'diagnostic', subjectId: d.id, outcome: 'succeeded', scope: { client_id: r.client_id, engagement_id: r.engagement_id },
      metadata: { questionnaire_id: r.id, findings: rows.length, unknowns: rows.filter((x) => x.kind === 'unknown').length, created } });
    return { diagnosticId: d.id, created, findings: rows.length, unknowns: rows.filter((x) => x.kind === 'unknown').length };
  }));
}
