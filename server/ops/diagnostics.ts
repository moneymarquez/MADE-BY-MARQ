import type { Queryable, Tx } from './db';
import { one, many, tx } from './db';
import type { Ctx, MembershipRef } from './context';
import { assertClientAccess, requireRole } from './authz';
import { audit, emitEvent } from './audit';
import { conflict, fromPg, invalid, notFound } from './errors';
import { contentHash } from './crypto';
import { requestApproval } from './commercial';

// Business profile and universal business diagnostic v1 (DEV-125; spec 12 §1).
//
// - The profile is versioned per client: every save is a new version.
//   Industry is free text; there is no list to choose from (§0.4).
// - A diagnostic belongs to an engagement and is drafted from the latest
//   profile version. Findings, recommendations and roadmap items change only
//   while it is a draft. Submitting asks the owner for a hash-bound approval
//   (kind `diagnostic`); approving supersedes the previously approved one.
//   Changing an approved diagnostic means a new version (a copied draft).
// - The report is assembled from rows on every read, never stored prose.
// - Readiness for a proposal is advisory only (D-29): nothing is blocked.

export const DIMENSIONS = [
  'identity_ownership', 'products_services', 'target_customers', 'market_demand', 'competition', 'branding',
  'web_presence', 'search', 'social', 'advertising', 'lead_generation', 'sales_conversion', 'retention',
  'reputation', 'pricing_profitability', 'payments_billing', 'fulfillment_ops', 'staffing_training', 'software',
  'automation_readiness', 'legal_industry_constraints', 'capacity', 'goals_opportunities',
] as const;
export const SITUATIONS = ['idea', 'early_launch', 'struggling', 'healthy_growth', 'overwhelmed', 'expansion'] as const;
export const SIZE_BANDS = ['pre_revenue', 'solo', 'small', 'mid', 'large'] as const;
export const FINDING_KINDS = ['strength', 'problem', 'opportunity', 'blocker', 'unknown', 'specialist_needed'] as const;
export const EVIDENCE_LABELS = ['verified', 'assumption', 'research', 'hypothesis'] as const;

export interface ProfileInput {
  basedOnVersion: number | null;
  businessName: string;
  industryText: string;
  naicsCode?: string | null;
  businessModel?: string | null;
  tags?: string[];
  stageSituations: string[];
  geographies?: string[];
  customerTypes?: string[];
  goals?: string[];
  constraints?: string[];
  sizeBand?: string | null;
  source?: 'intake' | 'staff' | 'import';
}

export interface FindingInput {
  dimension: string;
  kind: string;
  statement: string;
  evidenceLabel: string;
  evidence?: Record<string, string>;
  severity?: number;
  confidence?: 'low' | 'medium' | 'high';
  rootCauseHypothesis?: string | null;
  notApplicable?: boolean;
  notApplicableReason?: string | null;
  resolved?: boolean;
  sort?: number;
}

export interface RecommendationInput {
  findingIds: string[];
  itemKind?: 'service' | 'automation';
  itemCode?: string | null;
  title: string;
  decision: 'recommended' | 'optional' | 'excluded';
  rationale: string;
  expectedImpact?: string | null;
  effortEstimate?: string | null;
  costEstimateMinor?: number | null;
  humanAdded?: boolean;
  sort?: number;
}

export interface RoadmapInput {
  windowDays: 30 | 60 | 90;
  title: string;
  dependsOn?: string[];
  recommendationId?: string | null;
  sort?: number;
}

type DiagRow = { id: string; organization_id: string; client_id: string; engagement_id: string; profile_version: number; version: number; status: string; content_hash: string; based_on_id: string | null };

const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn();
  } catch (err) {
    throw fromPg(err) ?? err;
  }
};

// ── Profile ─────────────────────────────────────────────────────────────
export async function getProfile(ctx: Ctx, clientId: string) {
  await assertClientAccess(ctx, ctx.db, clientId);
  const profile = await one(ctx.db, `select p.*, m.display_name as created_by_name from ops.business_profiles p left join ops.memberships m on m.id=p.created_by
    where p.client_id=$1 order by p.version desc limit 1`, [clientId]);
  const versions = await many(ctx.db, `select version, created_at, source from ops.business_profiles where client_id=$1 order by version desc`, [clientId]);
  return { profile: profile ?? null, versions };
}

export async function saveProfile(ctx: Ctx, clientId: string, i: ProfileInput) {
  return wrap(() => tx(ctx.db, async (c) => {
    const m = await assertClientAccess(ctx, c, clientId);
    // Serialize concurrent saves for one client.
    await c.query(`select id from ops.clients where id=$1 for update`, [clientId]);
    const latest = await one<{ version: number }>(c, `select version from ops.business_profiles where client_id=$1 order by version desc limit 1`, [clientId]);
    const current = latest?.version ?? null;
    if (current !== i.basedOnVersion) throw conflict('stale', current ? `The profile is now at version ${current}; reload before saving.` : 'There is no saved profile yet; reload before saving.', { current });
    const situations = [...new Set(i.stageSituations)];
    const version = (current ?? 0) + 1;
    const row = (await one<{ id: string }>(c,
      `insert into ops.business_profiles (organization_id, client_id, version, business_name, industry_text, naics_code, business_model, tags, stage_situations,
         geographies, customer_types, goals, constraints, size_band, source, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) returning id`,
      [m.organizationId, clientId, version, i.businessName.trim(), i.industryText.trim(), i.naicsCode || null, i.businessModel?.trim() || null, i.tags ?? [], situations,
        JSON.stringify(i.geographies ?? []), JSON.stringify(i.customerTypes ?? []), JSON.stringify(i.goals ?? []), JSON.stringify(i.constraints ?? []),
        i.sizeBand ?? null, i.source ?? 'staff', m.id]))!;
    await audit(c, ctx, { action: 'business_profile.save', subjectType: 'business_profile', subjectId: row.id, outcome: 'succeeded', version, scope: { client_id: clientId } });
    return { id: row.id, version };
  }));
}

// ── Diagnostics ─────────────────────────────────────────────────────────
async function engagementScope(ctx: Ctx, q: Queryable, engagementId: string) {
  const e = await one<{ id: string; client_id: string; organization_id: string }>(q, `select id, client_id, organization_id from ops.engagements where id=$1`, [engagementId]);
  if (!e) throw notFound('engagement');
  const m = await assertClientAccess(ctx, q, e.client_id);
  return { e, m };
}

async function diagnosticScope(ctx: Ctx, q: Queryable, diagnosticId: string, lock = false): Promise<{ d: DiagRow; m: MembershipRef }> {
  const d = await one<DiagRow>(q, `select * from ops.diagnostics where id=$1${lock ? ' for update' : ''}`, [diagnosticId]);
  if (!d) throw notFound('diagnostic');
  const m = await assertClientAccess(ctx, q, d.client_id);
  return { d, m };
}

const requireDraft = (d: DiagRow) => {
  if (d.status !== 'draft') {
    throw conflict('bad_state', d.status === 'in_review'
      ? 'This diagnostic is waiting for owner approval and cannot be changed.'
      : `This diagnostic is ${d.status}. Start a new version to change it.`);
  }
};

/** Canonical content of a diagnostic: the profile version and every child
 *  row, in id order, without timestamps. The approval binds its hash. */
export async function diagnosticContent(q: Queryable, diagnosticId: string) {
  const d = (await one<{ profile_version: number; version: number; engagement_id: string }>(q, `select profile_version, version, engagement_id from ops.diagnostics where id=$1`, [diagnosticId]))!;
  const findings = await many(q, `select id, dimension, kind, statement, evidence_label, evidence, severity, confidence, root_cause_hypothesis,
      not_applicable, not_applicable_reason, (resolved_at is not null) as resolved, sort
    from ops.diagnostic_findings where diagnostic_id=$1 order by id`, [diagnosticId]);
  const recommendations = await many(q, `select id, (select coalesce(array_agg(x order by x), '{}') from unnest(finding_ids) x) as finding_ids, item_kind, item_code, title, decision, rationale,
      expected_impact, effort_estimate, cost_estimate_minor::text as cost_estimate_minor, human_added, sort
    from ops.diagnostic_recommendations where diagnostic_id=$1 order by id`, [diagnosticId]);
  const roadmap = await many(q, `select id, window_days, title, (select coalesce(array_agg(x order by x), '{}') from unnest(depends_on) x) as depends_on, recommendation_id, sort
    from ops.diagnostic_roadmap_items where diagnostic_id=$1 order by id`, [diagnosticId]);
  return { engagement_id: d.engagement_id, version: d.version, profile_version: d.profile_version, findings, recommendations, roadmap };
}

export async function rehash(c: Queryable, diagnosticId: string): Promise<string> {
  const h = contentHash(await diagnosticContent(c, diagnosticId));
  await c.query(`update ops.diagnostics set content_hash=$2, updated_at=now() where id=$1`, [diagnosticId, h]);
  return h;
}

/** Historical metrics that an idea-stage or pre-revenue business cannot
 *  have yet. They are recorded as `unknown`, never as failures (§1.2). */
const NO_HISTORY: Array<{ dimension: string; statement: string }> = [
  { dimension: 'pricing_profitability', statement: 'No revenue or margin history exists yet; pricing and profitability are unknown until the first sales.' },
  { dimension: 'sales_conversion', statement: 'No sales conversion history exists yet.' },
  { dimension: 'retention', statement: 'No customer retention history exists yet.' },
  { dimension: 'payments_billing', statement: 'No payment or billing history exists yet.' },
];

export async function createDiagnostic(ctx: Ctx, engagementId: string) {
  return wrap(() => tx(ctx.db, (c) => createDiagnosticIn(c, ctx, engagementId)));
}

/** Drafts a diagnostic inside the caller's transaction (also used by the
 *  adaptive questionnaire prefill, DEV-126). */
export async function createDiagnosticIn(c: Tx, ctx: Ctx, engagementId: string) {
  const { e, m } = await engagementScope(ctx, c, engagementId);
  await c.query(`select id from ops.engagements where id=$1 for update`, [engagementId]);
  const profile = await one<{ version: number; stage_situations: string[]; size_band: string | null }>(c,
    `select version, stage_situations, size_band from ops.business_profiles where client_id=$1 order by version desc limit 1`, [e.client_id]);
  if (!profile) throw conflict('no_profile', 'Save the business profile first; the diagnostic is drafted from it.');
  const open = await one<{ version: number }>(c, `select version from ops.diagnostics where engagement_id=$1 and status in ('draft','in_review')`, [engagementId]);
  if (open) throw conflict('open_draft', `Version ${open.version} is still open. Finish or submit it first.`);
  const last = await one<{ version: number }>(c, `select max(version)::int as version from ops.diagnostics where engagement_id=$1`, [engagementId]);
  const version = (last?.version ?? 0) + 1;
  const d = (await one<{ id: string }>(c,
    `insert into ops.diagnostics (organization_id, client_id, engagement_id, profile_version, version, content_hash, created_by)
     values ($1,$2,$3,$4,$5,'',$6) returning id`, [m.organizationId, e.client_id, engagementId, profile.version, version, m.id]))!;
  const noHistory = profile.stage_situations.includes('idea') || profile.size_band === 'pre_revenue';
  if (noHistory) {
    let sort = 0;
    for (const u of NO_HISTORY) {
      await c.query(`insert into ops.diagnostic_findings (organization_id, diagnostic_id, dimension, kind, statement, evidence_label, evidence, severity, confidence, sort)
        values ($1,$2,$3,'unknown',$4,'verified',$5,1,'high',$6)`,
        [m.organizationId, d.id, u.dimension, u.statement, JSON.stringify({ source: 'business_profile', record_id: `profile:v${profile.version}`, note: 'Idea stage or pre-revenue: no history to measure.' }), sort++]);
    }
  }
  await rehash(c, d.id);
  await audit(c, ctx, { action: 'diagnostic.create', subjectType: 'diagnostic', subjectId: d.id, outcome: 'succeeded', version, scope: { client_id: e.client_id, engagement_id: engagementId }, metadata: { profile_version: profile.version, seeded_unknowns: noHistory ? NO_HISTORY.length : 0 } });
  return { id: d.id, version };
}

/** Editing an approved diagnostic: a new draft version copying every row. */
export async function newVersion(ctx: Ctx, diagnosticId: string) {
  return wrap(() => tx(ctx.db, async (c) => {
    const { d, m } = await diagnosticScope(ctx, c, diagnosticId);
    await c.query(`select id from ops.engagements where id=$1 for update`, [d.engagement_id]);
    if (d.status !== 'approved') throw conflict('bad_state', d.status === 'draft' ? 'This version is still a draft; edit it directly.' : `Only the approved version can be copied; this one is ${d.status}.`);
    const open = await one<{ version: number }>(c, `select version from ops.diagnostics where engagement_id=$1 and status in ('draft','in_review')`, [d.engagement_id]);
    if (open) throw conflict('open_draft', `Version ${open.version} is already open.`);
    const last = (await one<{ version: number }>(c, `select max(version)::int as version from ops.diagnostics where engagement_id=$1`, [d.engagement_id]))!;
    const profile = (await one<{ version: number }>(c, `select version from ops.business_profiles where client_id=$1 order by version desc limit 1`, [d.client_id]))!;
    const version = last.version + 1;
    const nd = (await one<{ id: string }>(c,
      `insert into ops.diagnostics (organization_id, client_id, engagement_id, profile_version, version, based_on_id, content_hash, created_by)
       values ($1,$2,$3,$4,$5,$6,'',$7) returning id`, [m.organizationId, d.client_id, d.engagement_id, profile.version, version, d.id, m.id]))!;
    const fmap = new Map<string, string>();
    for (const f of await many<{ id: string }>(c, `select id from ops.diagnostic_findings where diagnostic_id=$1 order by sort, created_at`, [d.id])) {
      const r = (await one<{ id: string }>(c, `insert into ops.diagnostic_findings (organization_id, diagnostic_id, dimension, kind, statement, evidence_label, evidence, severity, confidence,
          root_cause_hypothesis, not_applicable, not_applicable_reason, resolved_at, sort)
        select organization_id, $2, dimension, kind, statement, evidence_label, evidence, severity, confidence, root_cause_hypothesis, not_applicable, not_applicable_reason, resolved_at, sort
        from ops.diagnostic_findings where id=$1 returning id`, [f.id, nd.id]))!;
      fmap.set(f.id, r.id);
    }
    const rmap = new Map<string, string>();
    for (const r of await many<{ id: string; finding_ids: string[] }>(c, `select id, finding_ids from ops.diagnostic_recommendations where diagnostic_id=$1 order by sort, created_at`, [d.id])) {
      const ids = r.finding_ids.map((x) => fmap.get(x)).filter((x): x is string => Boolean(x));
      const n = (await one<{ id: string }>(c, `insert into ops.diagnostic_recommendations (organization_id, diagnostic_id, finding_ids, item_kind, item_code, title, decision, rationale,
          expected_impact, effort_estimate, cost_estimate_minor, human_added, sort)
        select organization_id, $2, $3, item_kind, item_code, title, decision, rationale, expected_impact, effort_estimate, cost_estimate_minor, human_added, sort
        from ops.diagnostic_recommendations where id=$1 returning id`, [r.id, nd.id, ids]))!;
      rmap.set(r.id, n.id);
    }
    const items = await many<{ id: string; depends_on: string[]; recommendation_id: string | null }>(c, `select id, depends_on, recommendation_id from ops.diagnostic_roadmap_items where diagnostic_id=$1 order by sort, created_at`, [d.id]);
    const imap = new Map<string, string>();
    for (const it of items) {
      const n = (await one<{ id: string }>(c, `insert into ops.diagnostic_roadmap_items (organization_id, diagnostic_id, window_days, title, recommendation_id, sort)
        select organization_id, $2, window_days, title, $3, sort from ops.diagnostic_roadmap_items where id=$1 returning id`,
        [it.id, nd.id, it.recommendation_id ? rmap.get(it.recommendation_id) ?? null : null]))!;
      imap.set(it.id, n.id);
    }
    for (const it of items) {
      if (!it.depends_on.length) continue;
      await c.query(`update ops.diagnostic_roadmap_items set depends_on=$2 where id=$1`, [imap.get(it.id), it.depends_on.map((x) => imap.get(x)).filter(Boolean)]);
    }
    await rehash(c, nd.id);
    await audit(c, ctx, { action: 'diagnostic.new_version', subjectType: 'diagnostic', subjectId: nd.id, outcome: 'succeeded', version, scope: { client_id: d.client_id, engagement_id: d.engagement_id }, metadata: { based_on: d.id } });
    return { id: nd.id, version };
  }));
}

export async function listForEngagement(ctx: Ctx, engagementId: string) {
  const { e } = await engagementScope(ctx, ctx.db, engagementId);
  const diagnostics = await many(ctx.db, `select d.id, d.version, d.status, d.profile_version, d.created_at, d.approved_at, d.generated_by,
      (select count(*)::int from ops.diagnostic_findings f where f.diagnostic_id=d.id) as findings,
      (select count(*)::int from ops.diagnostic_recommendations r where r.diagnostic_id=d.id) as recommendations
    from ops.diagnostics d where d.engagement_id=$1 order by d.version desc`, [engagementId]);
  const profile = await one<{ version: number }>(ctx.db, `select version from ops.business_profiles where client_id=$1 order by version desc limit 1`, [e.client_id]);
  return { diagnostics, latestProfileVersion: profile?.version ?? null, readiness: readinessFrom(diagnostics as Array<{ status: string }>) };
}

function readinessFrom(rows: Array<{ status: string }>): { diagnostic: 'approved' | 'none' | 'draft' } {
  if (rows.some((r) => r.status === 'approved')) return { diagnostic: 'approved' };
  return { diagnostic: rows.length ? 'draft' : 'none' };
}

/** Advisory only (D-29): the UI shows a soft note; proposals are never blocked. */
export async function proposalReadiness(ctx: Ctx, engagementId: string) {
  await engagementScope(ctx, ctx.db, engagementId);
  const rows = await many<{ status: string }>(ctx.db, `select status from ops.diagnostics where engagement_id=$1 and status <> 'superseded'`, [engagementId]);
  return readinessFrom(rows);
}

export async function getDiagnostic(ctx: Ctx, diagnosticId: string) {
  const { d } = await diagnosticScope(ctx, ctx.db, diagnosticId);
  const [profile, findings, recommendations, roadmap, approval] = await Promise.all([
    one(ctx.db, `select * from ops.business_profiles where client_id=$1 and version=$2`, [d.client_id, d.profile_version]),
    many(ctx.db, `select * from ops.diagnostic_findings where diagnostic_id=$1 order by sort, created_at`, [diagnosticId]),
    many(ctx.db, `select * from ops.diagnostic_recommendations where diagnostic_id=$1 order by sort, created_at`, [diagnosticId]),
    many(ctx.db, `select * from ops.diagnostic_roadmap_items where diagnostic_id=$1 order by window_days, sort, created_at`, [diagnosticId]),
    one(ctx.db, `select id, status, requested_at, decided_at, reason from ops.approvals where kind='diagnostic' and subject_id=$1 order by requested_at desc limit 1`, [diagnosticId]),
  ]);
  const full = await one(ctx.db, `select * from ops.diagnostics where id=$1`, [diagnosticId]);
  return {
    diagnostic: full, profile, findings, recommendations, roadmap, approval: approval ?? null,
    report: buildReport({ diagnostic: full as Record<string, unknown>, profile: profile as Record<string, unknown>, findings: findings as Finding[], recommendations: recommendations as Rec[], roadmap: roadmap as Item[] }),
  };
}

// ── Report (a view over rows; spec 12 §1.3) ──────────────────────────────
type Finding = { id: string; dimension: string; kind: string; statement: string; evidence_label: string; evidence: Record<string, unknown>; severity: number; confidence: string; root_cause_hypothesis: string | null; not_applicable: boolean; not_applicable_reason: string | null; resolved_at: string | null };
type Rec = { id: string; finding_ids: string[]; item_kind: string; item_code: string | null; title: string; decision: string; rationale: string; expected_impact: string | null; effort_estimate: string | null; cost_estimate_minor: string | null; human_added: boolean };
type Item = { id: string; window_days: number; title: string; depends_on: string[]; recommendation_id: string | null };

export function buildReport(i: { diagnostic: Record<string, unknown>; profile: Record<string, unknown> | null; findings: Finding[]; recommendations: Rec[]; roadmap: Item[] }) {
  const applicable = i.findings.filter((f) => !f.not_applicable);
  const pick = (f: Finding) => ({ id: f.id, dimension: f.dimension, kind: f.kind, statement: f.statement, evidence_label: f.evidence_label, severity: f.severity, confidence: f.confidence });
  const byKind = (k: string) => applicable.filter((f) => f.kind === k).map(pick);
  const blockers = applicable.filter((f) => f.kind === 'blocker' && !f.resolved_at).map(pick);
  const kept = i.recommendations.filter((r) => r.decision !== 'excluded');
  const recView = (r: Rec) => ({
    id: r.id, title: r.title, item_code: r.item_code, decision: r.decision, rationale: r.rationale, human_added: r.human_added,
    findings: r.finding_ids.map((id) => i.findings.find((f) => f.id === id)?.statement).filter(Boolean),
  });
  const titleOf = new Map(i.roadmap.map((x) => [x.id, x.title]));
  const roadmapView = (w: number) => i.roadmap.filter((x) => x.window_days === w).map((x) => ({ id: x.id, title: x.title, depends_on: x.depends_on.map((d) => titleOf.get(d)).filter(Boolean), recommendation: i.recommendations.find((r) => r.id === x.recommendation_id)?.title ?? null }));
  const assumptions = applicable.filter((f) => f.evidence_label === 'assumption').map(pick);
  const specialists = byKind('specialist_needed');
  const decisions: string[] = [];
  if (i.diagnostic.status !== 'approved' && i.diagnostic.status !== 'superseded') decisions.push('Approve this diagnostic (owner, hash-bound).');
  if (blockers.length) decisions.push(`Decide how to handle ${blockers.length} unresolved hard blocker${blockers.length === 1 ? '' : 's'}.`);
  if (specialists.length) decisions.push(`Choose whether ${specialists.length} specialist need${specialists.length === 1 ? ' is' : 's are'} excluded from scope or added as third-party work.`);
  if (assumptions.length) decisions.push(`Confirm ${assumptions.length} assumption${assumptions.length === 1 ? '' : 's'} with the client.`);
  if (kept.some((r) => r.cost_estimate_minor !== null)) decisions.push('Cost estimates are unapproved until the service catalog prices are approved.');
  const p = i.profile ?? {};
  return {
    executive_summary: {
      business_name: p.business_name ?? null,
      industry: p.industry_text ?? null,
      situations: p.stage_situations ?? [],
      status: i.diagnostic.status,
      counts: Object.fromEntries(FINDING_KINDS.map((k) => [k, applicable.filter((f) => f.kind === k).length])),
      recommended: kept.filter((r) => r.decision === 'recommended').length,
      open_blockers: blockers.length,
    },
    situation: {
      profile_version: i.diagnostic.profile_version,
      industry_text: p.industry_text ?? null, naics_code: p.naics_code ?? null, business_model: p.business_model ?? null,
      stage_situations: p.stage_situations ?? [], size_band: p.size_band ?? null,
      geographies: p.geographies ?? [], customer_types: p.customer_types ?? [], goals: p.goals ?? [], constraints: p.constraints ?? [],
    },
    verified_findings: applicable.filter((f) => f.evidence_label === 'verified').map(pick),
    assumptions_to_confirm: assumptions,
    strengths: byKind('strength'),
    problems: applicable.filter((f) => f.kind === 'problem').map((f) => ({ ...pick(f), root_cause_hypothesis: f.root_cause_hypothesis })),
    opportunities: byKind('opportunity'),
    hard_blockers: blockers,
    unknowns: byKind('unknown'),
    specialists_needed: specialists,
    not_applicable: i.findings.filter((f) => f.not_applicable).map((f) => ({ dimension: f.dimension, reason: f.not_applicable_reason })),
    recommended_services: kept.filter((r) => r.item_kind === 'service').map(recView),
    recommended_automations: kept.filter((r) => r.item_kind === 'automation').map(recView),
    excluded: i.recommendations.filter((r) => r.decision === 'excluded').map(recView),
    effort_and_cost_assumptions: kept.filter((r) => r.effort_estimate || r.cost_estimate_minor !== null).map((r) => ({ title: r.title, effort_estimate: r.effort_estimate, cost_estimate_minor: r.cost_estimate_minor, cost_status: 'unapproved' })),
    expected_impact: kept.filter((r) => r.expected_impact).map((r) => ({ title: r.title, expected_impact: r.expected_impact, evidence_label: 'hypothesis' })),
    dependencies: i.roadmap.filter((x) => x.depends_on.length).map((x) => ({ title: x.title, depends_on: x.depends_on.map((d) => titleOf.get(d)).filter(Boolean) })),
    roadmap: { 30: roadmapView(30), 60: roadmapView(60), 90: roadmapView(90) },
    owner_decisions_required: decisions,
    draft_proposal: { engagement_id: i.diagnostic.engagement_id, available: false, note: 'The prefilled proposal builder arrives later; draft the proposal in the engagement’s proposal panel.' },
  };
}

// ── Child rows (draft only) ──────────────────────────────────────────────
async function childScope(ctx: Ctx, c: Tx, table: 'diagnostic_findings' | 'diagnostic_recommendations' | 'diagnostic_roadmap_items', id: string, what: string) {
  const row = await one<{ diagnostic_id: string }>(c, `select diagnostic_id from ops.${table} where id=$1`, [id]);
  if (!row) throw notFound(what);
  const s = await diagnosticScope(ctx, c, row.diagnostic_id, true);
  requireDraft(s.d);
  return s;
}

const findingCols = (i: Partial<FindingInput>) => {
  const map: Array<[keyof FindingInput, string, (v: unknown) => unknown]> = [
    ['dimension', 'dimension', (v) => v], ['kind', 'kind', (v) => v], ['statement', 'statement', (v) => String(v).trim()],
    ['evidenceLabel', 'evidence_label', (v) => v], ['evidence', 'evidence', (v) => JSON.stringify(v ?? {})], ['severity', 'severity', (v) => v],
    ['confidence', 'confidence', (v) => v], ['rootCauseHypothesis', 'root_cause_hypothesis', (v) => (v as string | null)?.trim() || null],
    ['notApplicable', 'not_applicable', (v) => v], ['notApplicableReason', 'not_applicable_reason', (v) => (v as string | null)?.trim() || null], ['sort', 'sort', (v) => v],
  ];
  return map.filter(([k]) => i[k] !== undefined).map(([k, col, f]) => [col, f(i[k])] as const);
};

export async function addFinding(ctx: Ctx, diagnosticId: string, i: FindingInput) {
  return wrap(() => tx(ctx.db, async (c) => {
    const { d, m } = await diagnosticScope(ctx, c, diagnosticId, true);
    requireDraft(d);
    if (i.notApplicable && !i.notApplicableReason?.trim()) throw invalid('Say why this dimension does not apply.');
    if (i.resolved && i.kind !== 'blocker') throw invalid('Only blockers can be marked resolved.');
    const cols = findingCols(i);
    const row = (await one<{ id: string }>(c,
      `insert into ops.diagnostic_findings (organization_id, diagnostic_id, ${cols.map(([k]) => k).join(', ')}${i.resolved ? ', resolved_at' : ''})
       values ($1, $2, ${cols.map((_, n) => `$${n + 3}`).join(', ')}${i.resolved ? ', now()' : ''}) returning id`,
      [m.organizationId, diagnosticId, ...cols.map(([, v]) => v)]))!;
    await rehash(c, diagnosticId);
    return { id: row.id };
  }));
}

export async function updateFinding(ctx: Ctx, findingId: string, i: Partial<FindingInput>) {
  return wrap(() => tx(ctx.db, async (c) => {
    const { d } = await childScope(ctx, c, 'diagnostic_findings', findingId, 'finding');
    const cur = (await one<{ kind: string; not_applicable: boolean; not_applicable_reason: string | null }>(c, `select kind, not_applicable, not_applicable_reason from ops.diagnostic_findings where id=$1`, [findingId]))!;
    const kind = i.kind ?? cur.kind;
    if ((i.notApplicable ?? cur.not_applicable) && !(i.notApplicableReason !== undefined ? i.notApplicableReason?.trim() : cur.not_applicable_reason)) throw invalid('Say why this dimension does not apply.');
    if (i.resolved && kind !== 'blocker') throw invalid('Only blockers can be marked resolved.');
    const cols = findingCols(i);
    const sets = cols.map(([k], n) => `${k}=$${n + 2}`);
    if (i.resolved !== undefined) sets.push(`resolved_at=${i.resolved ? 'coalesce(resolved_at, now())' : 'null'}`);
    else if (kind !== 'blocker') sets.push('resolved_at=null');
    if (sets.length) await c.query(`update ops.diagnostic_findings set ${sets.join(', ')} where id=$1`, [findingId, ...cols.map(([, v]) => v)]);
    await rehash(c, d.id);
    return { id: findingId };
  }));
}

export async function removeFinding(ctx: Ctx, findingId: string) {
  return wrap(() => tx(ctx.db, async (c) => {
    const { d } = await childScope(ctx, c, 'diagnostic_findings', findingId, 'finding');
    const orphan = await one<{ title: string }>(c, `select title from ops.diagnostic_recommendations where diagnostic_id=$1 and $2 = any(finding_ids) and not human_added and cardinality(finding_ids) = 1 limit 1`, [d.id, findingId]);
    if (orphan) throw conflict('in_use', `The recommendation “${orphan.title}” is based only on this finding. Link it to another finding or remove it first.`);
    await c.query(`update ops.diagnostic_recommendations set finding_ids=array_remove(finding_ids, $2) where diagnostic_id=$1 and $2 = any(finding_ids)`, [d.id, findingId]);
    await c.query(`delete from ops.diagnostic_findings where id=$1`, [findingId]);
    await rehash(c, d.id);
    return { removed: true };
  }));
}

async function checkFindings(c: Queryable, diagnosticId: string, ids: string[]) {
  if (!ids.length) return;
  const n = await one<{ n: number }>(c, `select count(*)::int n from ops.diagnostic_findings where diagnostic_id=$1 and id = any($2::uuid[])`, [diagnosticId, ids]);
  if (n!.n !== new Set(ids).size) throw invalid('A linked finding is not part of this diagnostic.');
}

const recRules = (findingIds: string[], humanAdded: boolean, rationale: string) => {
  if (!rationale.trim()) throw invalid('Every recommendation needs a rationale.');
  if (!humanAdded && !findingIds.length) throw invalid('Link at least one finding, or mark the recommendation as human-added with a rationale.');
};

export async function addRecommendation(ctx: Ctx, diagnosticId: string, i: RecommendationInput) {
  return wrap(() => tx(ctx.db, async (c) => {
    const { d, m } = await diagnosticScope(ctx, c, diagnosticId, true);
    requireDraft(d);
    const ids = [...new Set(i.findingIds)];
    recRules(ids, i.humanAdded ?? false, i.rationale);
    await checkFindings(c, diagnosticId, ids);
    const row = (await one<{ id: string }>(c,
      `insert into ops.diagnostic_recommendations (organization_id, diagnostic_id, finding_ids, item_kind, item_code, title, decision, rationale, expected_impact, effort_estimate, cost_estimate_minor, human_added, sort)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
      [m.organizationId, diagnosticId, ids, i.itemKind ?? 'service', i.itemCode?.trim() || null, i.title.trim(), i.decision, i.rationale.trim(),
        i.expectedImpact?.trim() || null, i.effortEstimate?.trim() || null, i.costEstimateMinor ?? null, i.humanAdded ?? false, i.sort ?? 0]))!;
    await rehash(c, diagnosticId);
    return { id: row.id };
  }));
}

export async function updateRecommendation(ctx: Ctx, recId: string, i: Partial<RecommendationInput>) {
  return wrap(() => tx(ctx.db, async (c) => {
    const { d } = await childScope(ctx, c, 'diagnostic_recommendations', recId, 'recommendation');
    const cur = (await one<{ finding_ids: string[]; human_added: boolean; rationale: string }>(c, `select finding_ids, human_added, rationale from ops.diagnostic_recommendations where id=$1`, [recId]))!;
    const ids = i.findingIds ? [...new Set(i.findingIds)] : cur.finding_ids;
    recRules(ids, i.humanAdded ?? cur.human_added, i.rationale ?? cur.rationale);
    if (i.findingIds) await checkFindings(c, d.id, ids);
    const map: Array<[keyof RecommendationInput, string, (v: unknown) => unknown]> = [
      ['findingIds', 'finding_ids', () => ids], ['itemKind', 'item_kind', (v) => v], ['itemCode', 'item_code', (v) => (v as string | null)?.trim() || null],
      ['title', 'title', (v) => String(v).trim()], ['decision', 'decision', (v) => v], ['rationale', 'rationale', (v) => String(v).trim()],
      ['expectedImpact', 'expected_impact', (v) => (v as string | null)?.trim() || null], ['effortEstimate', 'effort_estimate', (v) => (v as string | null)?.trim() || null],
      ['costEstimateMinor', 'cost_estimate_minor', (v) => v ?? null], ['humanAdded', 'human_added', (v) => v], ['sort', 'sort', (v) => v],
    ];
    const cols = map.filter(([k]) => i[k] !== undefined).map(([k, col, f]) => [col, f(i[k])] as const);
    if (cols.length) await c.query(`update ops.diagnostic_recommendations set ${cols.map(([k], n) => `${k}=$${n + 2}`).join(', ')} where id=$1`, [recId, ...cols.map(([, v]) => v)]);
    await rehash(c, d.id);
    return { id: recId };
  }));
}

export async function removeRecommendation(ctx: Ctx, recId: string) {
  return wrap(() => tx(ctx.db, async (c) => {
    const { d } = await childScope(ctx, c, 'diagnostic_recommendations', recId, 'recommendation');
    await c.query(`update ops.diagnostic_roadmap_items set recommendation_id=null where recommendation_id=$1`, [recId]);
    await c.query(`delete from ops.diagnostic_recommendations where id=$1`, [recId]);
    await rehash(c, d.id);
    return { removed: true };
  }));
}

async function checkRoadmapRefs(c: Queryable, diagnosticId: string, selfId: string | null, dependsOn: string[], recommendationId: string | null | undefined) {
  if (selfId && dependsOn.includes(selfId)) throw invalid('A roadmap item cannot depend on itself.');
  if (dependsOn.length) {
    const n = await one<{ n: number }>(c, `select count(*)::int n from ops.diagnostic_roadmap_items where diagnostic_id=$1 and id = any($2::uuid[])`, [diagnosticId, dependsOn]);
    if (n!.n !== dependsOn.length) throw invalid('A dependency is not part of this roadmap.');
  }
  if (recommendationId) {
    const r = await one(c, `select 1 from ops.diagnostic_recommendations where diagnostic_id=$1 and id=$2`, [diagnosticId, recommendationId]);
    if (!r) throw invalid('That recommendation is not part of this diagnostic.');
  }
}

export async function addRoadmapItem(ctx: Ctx, diagnosticId: string, i: RoadmapInput) {
  return wrap(() => tx(ctx.db, async (c) => {
    const { d, m } = await diagnosticScope(ctx, c, diagnosticId, true);
    requireDraft(d);
    const deps = [...new Set(i.dependsOn ?? [])];
    await checkRoadmapRefs(c, diagnosticId, null, deps, i.recommendationId);
    const row = (await one<{ id: string }>(c,
      `insert into ops.diagnostic_roadmap_items (organization_id, diagnostic_id, window_days, title, depends_on, recommendation_id, sort) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
      [m.organizationId, diagnosticId, i.windowDays, i.title.trim(), deps, i.recommendationId ?? null, i.sort ?? 0]))!;
    await rehash(c, diagnosticId);
    return { id: row.id };
  }));
}

export async function updateRoadmapItem(ctx: Ctx, itemId: string, i: Partial<RoadmapInput>) {
  return wrap(() => tx(ctx.db, async (c) => {
    const { d } = await childScope(ctx, c, 'diagnostic_roadmap_items', itemId, 'roadmap item');
    const deps = i.dependsOn ? [...new Set(i.dependsOn)] : undefined;
    await checkRoadmapRefs(c, d.id, itemId, deps ?? [], i.recommendationId);
    const cols: Array<[string, unknown]> = [];
    if (i.windowDays !== undefined) cols.push(['window_days', i.windowDays]);
    if (i.title !== undefined) cols.push(['title', i.title.trim()]);
    if (deps) cols.push(['depends_on', deps]);
    if (i.recommendationId !== undefined) cols.push(['recommendation_id', i.recommendationId]);
    if (i.sort !== undefined) cols.push(['sort', i.sort]);
    if (cols.length) await c.query(`update ops.diagnostic_roadmap_items set ${cols.map(([k], n) => `${k}=$${n + 2}`).join(', ')} where id=$1`, [itemId, ...cols.map(([, v]) => v)]);
    await rehash(c, d.id);
    return { id: itemId };
  }));
}

export async function removeRoadmapItem(ctx: Ctx, itemId: string) {
  return wrap(() => tx(ctx.db, async (c) => {
    const { d } = await childScope(ctx, c, 'diagnostic_roadmap_items', itemId, 'roadmap item');
    await c.query(`update ops.diagnostic_roadmap_items set depends_on=array_remove(depends_on, $2) where diagnostic_id=$1 and $2 = any(depends_on)`, [d.id, itemId]);
    await c.query(`delete from ops.diagnostic_roadmap_items where id=$1`, [itemId]);
    await rehash(c, d.id);
    return { removed: true };
  }));
}

// ── Approval ────────────────────────────────────────────────────────────
export async function submitDiagnostic(ctx: Ctx, diagnosticId: string) {
  return wrap(() => tx(ctx.db, async (c) => {
    const { d } = await diagnosticScope(ctx, c, diagnosticId, true);
    requireDraft(d);
    const n = (await one<{ n: number }>(c, `select count(*)::int n from ops.diagnostic_findings where diagnostic_id=$1`, [diagnosticId]))!;
    if (!n.n) throw conflict('empty', 'Add at least one finding before submitting.');
    const hash = await rehash(c, diagnosticId);
    await c.query(`update ops.diagnostics set status='in_review', updated_at=now() where id=$1`, [diagnosticId]);
    const r = await requestApproval(c, ctx, { organizationId: d.organization_id, kind: 'diagnostic', subjectType: 'diagnostic', subjectId: diagnosticId, subjectHash: hash, recipientScope: { client_id: d.client_id } });
    await audit(c, ctx, { action: 'diagnostic.submit', subjectType: 'diagnostic', subjectId: diagnosticId, outcome: 'succeeded', version: d.version, scope: { client_id: d.client_id, engagement_id: d.engagement_id }, metadata: { approval_id: r.id } });
    return { approvalId: r.id, contentHash: hash };
  }));
}

/** Called from approvals.decide for kind `diagnostic`. Returns a reason when
 *  the approval no longer matches the diagnostic (it is then invalidated). */
export async function applyDiagnosticDecision(c: Tx, ctx: Ctx, a: { subject_id: string; subject_hash: string }, approve: boolean, ownerId: string): Promise<string | null> {
  const d = await one<DiagRow>(c, `select * from ops.diagnostics where id=$1 for update`, [a.subject_id]);
  if (!d) return 'diagnostic no longer exists';
  const fresh = contentHash(await diagnosticContent(c, d.id));
  if (d.status !== 'in_review' || d.content_hash !== a.subject_hash || fresh !== a.subject_hash) {
    if (d.status === 'in_review') await c.query(`update ops.diagnostics set status='draft', content_hash=$2, updated_at=now() where id=$1`, [d.id, fresh]);
    return 'diagnostic changed or is no longer in review';
  }
  if (!approve) {
    await c.query(`update ops.diagnostics set status='draft', updated_at=now() where id=$1`, [d.id]);
    await audit(c, ctx, { action: 'diagnostic.reject', subjectType: 'diagnostic', subjectId: d.id, outcome: 'succeeded', version: d.version });
    return null;
  }
  await c.query(`update ops.diagnostics set status='superseded', updated_at=now() where engagement_id=$1 and status='approved'`, [d.engagement_id]);
  await c.query(`update ops.diagnostics set status='approved', approved_by=$2, approved_at=now(), updated_at=now() where id=$1`, [d.id, ownerId]);
  await audit(c, ctx, { action: 'diagnostic.approve', subjectType: 'diagnostic', subjectId: d.id, outcome: 'succeeded', version: d.version, scope: { client_id: d.client_id, engagement_id: d.engagement_id }, metadata: { content_hash: d.content_hash } });
  await emitEvent(c, { organizationId: d.organization_id, name: 'diagnostic.approved', dedupeKey: `diagnostic.approved:${d.id}`, engagementId: d.engagement_id, clientId: d.client_id, props: { version: d.version } });
  return null;
}

// ── D-29 checkpoint (advisory only) ──────────────────────────────────────
// The owner decided diagnostics stay advisory. After five real approved
// diagnostics the owner is shown the evidence and asked whether to make them
// required. This only READS: it changes no setting, flag or row, ever.
export const D29_THRESHOLD = 5;

/** Owner and manager. Counts currently approved diagnostics (one per
 *  engagement: approving a new version supersedes the old one), excluding
 *  practice (is_demo) companies and engagements. */
export async function diagnosticsCheckpoint(ctx: Ctx) {
  const m = requireRole(ctx, 'owner', 'manager');
  const rows = await many<{ id: string; client_id: string; client_name: string; engagement_id: string; version: number; approved_at: Date | null; findings: number; proposal: boolean; project: boolean }>(ctx.db,
    `select d.id, d.client_id, c.name as client_name, d.engagement_id, d.version, d.approved_at,
        (select count(*)::int from ops.diagnostic_findings f where f.diagnostic_id=d.id) as findings,
        exists (select 1 from ops.proposal_versions pv where pv.engagement_id=d.engagement_id) as proposal,
        exists (select 1 from ops.projects p where p.engagement_id=d.engagement_id) as project
       from ops.diagnostics d join ops.clients c on c.id=d.client_id join ops.engagements e on e.id=d.engagement_id
      where d.organization_id=$1 and d.status='approved' and not c.is_demo and not e.is_demo
      order by d.approved_at desc nulls last, d.id`, [m.organizationId]);
  return {
    decision: 'D-29',
    policy: 'advisory',
    count: rows.length,
    threshold: D29_THRESHOLD,
    reached: rows.length >= D29_THRESHOLD,
    evidence: rows.slice(0, 20).map((r) => ({
      diagnosticId: r.id, clientId: r.client_id, client: r.client_name, engagementId: r.engagement_id, version: r.version,
      approvedAt: r.approved_at, findings: r.findings, proposalFollowed: r.proposal, projectFollowed: r.project,
    })),
  };
}
