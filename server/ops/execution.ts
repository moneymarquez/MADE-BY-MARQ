import type { Queryable, Tx } from './db';
import { one, many, tx } from './db';
import type { Ctx } from './context';
import { requireRole } from './authz';
import { audit } from './audit';
import { conflict, invalid, notFound } from './errors';
import { contentHash } from './crypto';
import { requestApproval } from './commercial';
import { certification } from './academy';
import { CATALOG, isUsable, type ExecutionMode, type RegistryDef } from './catalog';
import { MODULES } from './modules';
import { PRACTICE_REASON } from './practice';

// Execution authorization: the gate every future execution will call.
// Nothing here executes anything.
//
// Every catalog item and automation module can be performed three ways:
//   owner_manual    the owner does it (normal RBAC);
//   human_delegate  a manager or staff member does it (normal RBAC, plus
//                   any optional limits the owner set in a grant);
//   ai_agent        a trained agent does it, ONLY within an owner-approved
//                   execution grant.
// Autonomy is not hard-coded to "draft only": it grows by grant. A grant
// names the agent, the codes it covers, the action classes (read → draft →
// write_internal → external_send / spend / code_change / deploy), a budget
// per period, an approval policy and an expiry, and depends on a CURRENT
// academy certification. The gate fails closed: any missing data, unknown
// value or internal error is a denial. Every decision is audited.

export const ACTION_CLASSES = ['read', 'draft', 'write_internal', 'external_send', 'spend', 'code_change', 'deploy'] as const;
export type ActionClass = (typeof ACTION_CLASSES)[number];
/** Classes that reach outside the platform (or change running code/money).
 *  For agents they also need OPS_FLAG_AGENT_ACTIONS on. */
export const EXTERNAL_ACTION_CLASSES: ReadonlySet<string> = new Set(['external_send', 'spend', 'code_change', 'deploy']);
export const APPROVAL_POLICIES = ['every_action', 'above_threshold', 'post_review'] as const;
export const BUDGET_PERIODS = ['day', 'week', 'month', 'total'] as const;

export type Subject = { kind: 'agent'; agentId: string } | { kind: 'membership'; membershipId: string };
export interface ExecutionRequest {
  subject: Subject;
  itemOrModuleCode: string;
  actionClass: string;
  estimatedCostMinor: number;
  /** Only needed if the same code exists as both an item and a module. */
  scope?: 'catalog_item' | 'automation_module';
  /** The client the work is for, when there is one. External action classes
   *  are always denied for a practice (is_demo) client (D-30). */
  clientId?: string;
}
export interface ExecutionDecision {
  decision: 'allowed' | 'needs_approval' | 'denied';
  reasons: string[];
  mode: ExecutionMode | null;
  grantId: string | null;
  postReview: boolean;
  budget: { capMinor: number; usedMinor: number; remainingMinor: number; period: string } | null;
}

interface GrantRow {
  id: string; status: string; agent_id: string | null; membership_id: string | null; scope_codes: string[]; action_classes: string[];
  budget_cap_minor: string; currency: string; budget_period: string; approval_policy: string; approval_threshold_minor: string | null;
  required_capability_id: string | null; expires_at: Date; revoked_at: Date | null; content_hash: string;
}

const deny = (reasons: string[], extra: Partial<ExecutionDecision> = {}): ExecutionDecision => ({ decision: 'denied', reasons, mode: null, grantId: null, postReview: false, budget: null, ...extra });
const RANK = { allowed: 2, needs_approval: 1, denied: 0 } as const;

/** Start of the budget period containing `now` (UTC); null = all time. */
export function periodStart(now: Date, period: string): Date | null {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (period === 'day') return d;
  if (period === 'week') return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86_400_000);
  if (period === 'month') return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  if (period === 'total') return null;
  throw new Error(`unknown budget period ${period}`);
}

async function periodUsage(q: Queryable, g: GrantRow, now: Date): Promise<number> {
  const r = await one<{ used: string }>(q,
    `select coalesce(sum(amount_minor),0)::bigint as used from ops.execution_usage where grant_id=$1 and ($2::timestamptz is null or occurred_at >= $2::timestamptz)`,
    [g.id, periodStart(now, g.budget_period)]);
  return Number(r?.used ?? 0);
}

/** Budget and approval policy of one live grant that covers the action. */
async function evaluateGrant(q: Queryable, g: GrantRow, req: ExecutionRequest, now: Date, mode: ExecutionMode): Promise<ExecutionDecision> {
  const cap = Number(g.budget_cap_minor);
  const used = await periodUsage(q, g, now);
  const budget = { capMinor: cap, usedMinor: used, remainingMinor: Math.max(0, cap - used), period: g.budget_period };
  if (used + req.estimatedCostMinor > cap) return deny([`Over budget: ${used} used of ${cap} this ${g.budget_period}; this action needs ${req.estimatedCostMinor}.`], { grantId: g.id, mode, budget });
  const base = { mode, grantId: g.id, budget, postReview: false };
  if (g.approval_policy === 'every_action') return { ...base, decision: 'needs_approval', reasons: ['The grant requires owner approval for every action.'] };
  if (g.approval_policy === 'above_threshold') {
    const t = Number(g.approval_threshold_minor);
    if (!Number.isFinite(t)) return deny(['The grant has no approval threshold.'], base);
    if (req.estimatedCostMinor > t) return { ...base, decision: 'needs_approval', reasons: [`Estimated cost ${req.estimatedCostMinor} is above the approval threshold ${t}.`] };
    return { ...base, decision: 'allowed', reasons: [`Within scope, budget and the approval threshold ${t}.`] };
  }
  if (g.approval_policy === 'post_review') return { ...base, decision: 'allowed', postReview: true, reasons: ['Within scope and budget; a person reviews the result afterwards.'] };
  return deny([`Unknown approval policy ${g.approval_policy}.`], base);
}

function liveStatus(g: GrantRow, now: Date): string | null {
  if (g.revoked_at || g.status === 'revoked') return 'The grant was revoked.';
  if (g.status === 'requested') return 'The grant is waiting for owner approval.';
  if (g.status === 'rejected') return 'The grant was rejected.';
  if (g.status !== 'active') return `The grant is ${g.status}.`;
  if (new Date(g.expires_at).getTime() <= now.getTime()) return 'The grant expired.';
  if (grantHash(g as unknown as Record<string, unknown>) !== g.content_hash) return 'The grant changed after the owner approved it.';
  return null;
}

async function grantsFor(q: Queryable, orgId: string, col: 'agent_id' | 'membership_id', subjectId: string, scope: string, code: string) {
  return many<GrantRow>(q, `select * from ops.execution_grants where organization_id=$1 and ${col}=$2 and scope_kind=$3 and $4 = any(scope_codes) order by created_at`, [orgId, subjectId, scope, code]);
}

async function decideInner(q: Queryable, ctx: Pick<Ctx, 'cfg' | 'now'>, orgId: string, req: ExecutionRequest, target: { kind: string; id: string } | null): Promise<ExecutionDecision> {
  const now = ctx.now();
  if (!(ACTION_CLASSES as readonly string[]).includes(req.actionClass)) return deny([`Unknown action class "${req.actionClass}".`]);
  if (!Number.isInteger(req.estimatedCostMinor) || req.estimatedCostMinor < 0) return deny(['The estimated cost must be a whole, non-negative amount.']);
  // 0. Practice environment: nothing external ever happens for a practice
  //    client, whoever asks (owner included). Unknown client = denied.
  if (req.clientId !== undefined) {
    const cl = await one<{ is_demo: boolean }>(q, `select is_demo from ops.clients where id=$1 and organization_id=$2`, [req.clientId, orgId]);
    if (!cl) return deny(['Unknown client.']);
    if (cl.is_demo && EXTERNAL_ACTION_CLASSES.has(req.actionClass)) return deny([PRACTICE_REASON]);
  }

  // 1. What is being performed, and is an approved version of it usable?
  const found = await many<{ kind: 'catalog_item' | 'automation_module'; id: string; active: boolean; version_id: string | null; execution_modes: string[] | null }>(q,
    `select 'catalog_item' as kind, i.id, i.active, v.id as version_id, v.execution_modes from ops.catalog_items i
       left join ops.catalog_item_versions v on v.item_id=i.id and v.status='approved' where i.organization_id=$1 and i.code=$2
     union all
     select 'automation_module', a.id, a.active, v.id, v.execution_modes from ops.automation_modules a
       left join ops.automation_module_versions v on v.module_id=a.id and v.status='approved' where a.organization_id=$1 and a.code=$2`,
    [orgId, req.itemOrModuleCode]);
  const matches = req.scope ? found.filter((f) => f.kind === req.scope) : found;
  if (!matches.length) return deny([`Unknown catalog item or module "${req.itemOrModuleCode}".`]);
  if (matches.length > 1) return deny(['That code is both a catalog item and a module; say which.']);
  const t = matches[0];
  if (target) Object.assign(target, { kind: t.kind, id: t.id });
  if (!t.active) return deny(['It is retired.']);
  if (!t.version_id) return deny(['It has no owner-approved version yet.']);
  const def: RegistryDef = t.kind === 'catalog_item' ? CATALOG : MODULES;
  const use = await isUsable(q, def, t.version_id, orgId);
  if (!use.usable) return deny([`Its approved version is not usable: ${use.reason}.`]);
  const modes = t.execution_modes ?? [];

  // 2a. A person: normal RBAC; optional owner-set limits for delegates.
  if (req.subject.kind === 'membership') {
    const mem = await one<{ id: string; role: string; status: string }>(q, `select id, role, status from ops.memberships where id=$1 and organization_id=$2`, [req.subject.membershipId, orgId]);
    if (!mem) return deny(['Unknown team member.']);
    if (mem.status !== 'active') return deny([`The team member is ${mem.status}.`]);
    if (mem.role === 'client') return deny(['Clients cannot perform catalog work.']);
    const mode: ExecutionMode = mem.role === 'owner' ? 'owner_manual' : 'human_delegate';
    if (!modes.includes(mode)) return deny([`This is not set up to be performed as ${mode}.`], { mode });
    if (mode === 'owner_manual') return { decision: 'allowed', reasons: ['The owner may perform it manually.'], mode, grantId: null, postReview: false, budget: null };
    const limits = (await grantsFor(q, orgId, 'membership_id', mem.id, t.kind, req.itemOrModuleCode)).filter((g) => !liveStatus(g, now));
    if (!limits.length) return { decision: 'allowed', reasons: ['A team member may perform it (role-based access).'], mode, grantId: null, postReview: false, budget: null };
    return best(await Promise.all(limits.map(async (g) => (g.action_classes.includes(req.actionClass) ? evaluateGrant(q, g, req, now, mode) : deny([`Action class "${req.actionClass}" is outside the owner's limits for this person.`], { grantId: g.id, mode })))));
  }

  // 2b. An agent: only within a live grant, with a current certification.
  const agent = await one<{ id: string; status: string; role_folder_id: string }>(q, `select id, status, role_folder_id from ops.agent_identities where id=$1 and organization_id=$2`, [req.subject.agentId, orgId]);
  if (!agent) return deny(['Unknown agent.']);
  const mode: ExecutionMode = 'ai_agent';
  if (agent.status !== 'active') return deny([`The agent is ${agent.status}.`], { mode });
  if (!modes.includes('ai_agent')) return deny(['This is not set up to be performed by an AI agent.'], { mode });
  const all = await grantsFor(q, orgId, 'agent_id', agent.id, t.kind, req.itemOrModuleCode);
  if (!all.length) return deny(['No execution grant covers this agent for it.'], { mode });
  const live = all.filter((g) => !liveStatus(g, now));
  if (!live.length) return deny([...new Set(all.map((g) => liveStatus(g, now)!))], { mode, grantId: all[all.length - 1].id });
  const inScope = live.filter((g) => g.action_classes.includes(req.actionClass));
  if (!inScope.length) return deny([`Action class "${req.actionClass}" is outside the grant's scope.`], { mode, grantId: live[0].id });
  // A catalog item can have its own approved practical: the agent must also
  // have passed it (human-verified, in a practice client, not expired).
  const practicalGap = t.kind === 'catalog_item' ? await catalogPracticalGap(q, orgId, agent.id, req.itemOrModuleCode, now) : null;
  const results: ExecutionDecision[] = [];
  for (const g of inScope) {
    if (!g.required_capability_id) { results.push(deny(['The grant names no required certification.'], { mode, grantId: g.id })); continue; }
    const cert = await certification(q, agent.id, agent.role_folder_id, { capabilityId: g.required_capability_id }, now);
    if (cert.reasons.length) { results.push(deny([`Certification is not current: ${cert.reasons.join(' ')}`], { mode, grantId: g.id })); continue; }
    if (practicalGap) { results.push(deny([practicalGap], { mode, grantId: g.id })); continue; }
    if (EXTERNAL_ACTION_CLASSES.has(req.actionClass) && !ctx.cfg.flags.agentActions) { results.push(deny(['External agent actions are switched off (OPS_FLAG_AGENT_ACTIONS).'], { mode, grantId: g.id })); continue; }
    results.push(await evaluateGrant(q, g, req, now, mode));
  }
  return best(results);
}

/** Null when every approved practical for this catalog code has a current
 *  passed, human-verified attempt by the agent; otherwise the reason. */
export async function catalogPracticalGap(q: Queryable, orgId: string, agentId: string, code: string, now: Date): Promise<string | null> {
  const ps = await many<{ key: string; title: string; certification_months: number }>(q,
    `select key, title, certification_months from ops.academy_practicals where organization_id=$1 and catalog_code=$2 and status='approved'`, [orgId, code]);
  for (const p of ps) {
    const ok = await one(q,
      `select 1 from ops.academy_practical_attempts a join ops.academy_practicals x on x.id=a.practical_id join ops.clients c on c.id=a.client_id
        where a.organization_id=$1 and a.agent_id=$2 and x.key=$3 and a.status='passed' and a.result='pass' and a.verified_by is not null and c.is_demo
          and a.verified_at + make_interval(months => $4) > $5::timestamptz`, [orgId, agentId, p.key, p.certification_months, now.toISOString()]);
    if (!ok) return `No current, human-verified pass of the practical "${p.title}" for ${code}.`;
  }
  return null;
}

function best(rs: ExecutionDecision[]): ExecutionDecision {
  if (!rs.length) return deny(['No decision could be made.']);
  return rs.reduce((a, b) => (RANK[b.decision] > RANK[a.decision] ? b : a));
}

/** The gate. Fail-closed; returns allowed | needs_approval | denied with
 *  reasons, and writes one audit row for every decision. */
export async function authorizeExecution(ctx: Pick<Ctx, 'db' | 'cfg' | 'now' | 'principal' | 'correlationId'>, orgId: string, req: ExecutionRequest): Promise<ExecutionDecision> {
  const target: { kind: string; id: string } = { kind: '', id: '' };
  let d: ExecutionDecision;
  try {
    d = await decideInner(ctx.db, ctx, orgId, req, target);
  } catch {
    d = deny(['The check could not be completed, so the action is refused.']);
  }
  await audit(ctx.db, ctx, {
    action: 'execution.authorize', subjectType: target.kind || 'execution_target', subjectId: target.id || null, organizationId: orgId,
    outcome: d.decision === 'allowed' ? 'allowed' : 'denied',
    metadata: {
      decision: d.decision, reasons: d.reasons, mode: d.mode, grant_id: d.grantId, post_review: d.postReview,
      subject_kind: req.subject.kind, subject_id: req.subject.kind === 'agent' ? req.subject.agentId : req.subject.membershipId,
      code: req.itemOrModuleCode, action_class: req.actionClass, estimated_cost_minor: req.estimatedCostMinor, client_id: req.clientId ?? null,
    },
  });
  return d;
}

/** Owner/manager check of what the gate would decide (audited like any decision). */
export async function checkExecution(ctx: Ctx, req: ExecutionRequest) {
  const m = requireRole(ctx, 'owner', 'manager');
  return authorizeExecution(ctx, m.organizationId, req);
}

/** Records spend against a grant (idempotent by key). For the executor that
 *  will run after an `allowed` decision; nothing calls it in production yet. */
export async function recordExecutionUsage(q: Queryable, orgId: string, u: { grantId: string; code: string; actionClass: string; amountMinor: number; idempotencyKey: string; occurredAt?: Date }) {
  const r = await q.query(`insert into ops.execution_usage (organization_id, grant_id, code, action_class, amount_minor, idempotency_key, occurred_at) values ($1,$2,$3,$4,$5,$6,coalesce($7, now())) on conflict (organization_id, idempotency_key) do nothing`,
    [orgId, u.grantId, u.code, u.actionClass, u.amountMinor, u.idempotencyKey, u.occurredAt ?? null]);
  return { recorded: (r.rowCount ?? 0) > 0 };
}

// ── Grants: requested by owner/manager, effective on owner approval ─────
export interface GrantInput {
  subject: Subject;
  scopeKind: 'catalog_item' | 'automation_module';
  scopeCodes: string[];
  actionClasses: ActionClass[];
  budgetCapMinor: number;
  currency?: string;
  budgetPeriod: (typeof BUDGET_PERIODS)[number];
  approvalPolicy: (typeof APPROVAL_POLICIES)[number];
  approvalThresholdMinor?: number | null;
  requiredCapabilityId?: string | null;
  expiresAt: string;
  reason?: string | null;
}

function grantHash(g: Record<string, unknown>): string {
  return contentHash({
    subject_kind: g.subject_kind, agent_id: g.agent_id ?? null, membership_id: g.membership_id ?? null, scope_kind: g.scope_kind,
    scope_codes: [...(g.scope_codes as string[])].sort(), action_classes: [...(g.action_classes as string[])].sort(),
    budget_cap_minor: Number(g.budget_cap_minor), currency: g.currency, budget_period: g.budget_period, approval_policy: g.approval_policy,
    approval_threshold_minor: g.approval_threshold_minor == null ? null : Number(g.approval_threshold_minor),
    required_capability_id: g.required_capability_id ?? null, expires_at: new Date(g.expires_at as string).toISOString(),
  });
}

export async function requestGrant(ctx: Ctx, i: GrantInput) {
  const m = requireRole(ctx, 'owner', 'manager');
  const expires = new Date(i.expiresAt);
  if (Number.isNaN(expires.getTime()) || expires.getTime() <= ctx.now().getTime()) throw invalid('A grant must expire in the future.');
  if (expires.getTime() > ctx.now().getTime() + 366 * 86_400_000) throw invalid('A grant can last at most one year; renew it after.');
  if ((i.approvalPolicy === 'above_threshold') !== (i.approvalThresholdMinor != null)) throw invalid('A threshold is given with, and only with, the above_threshold policy.');
  return tx(ctx.db, async (c) => {
    if (i.subject.kind === 'agent') {
      const a = await one(c, `select 1 from ops.agent_identities where id=$1 and organization_id=$2`, [i.subject.agentId, m.organizationId]);
      if (!a) throw notFound('agent');
      if (!i.requiredCapabilityId) throw invalid('An agent grant must name the certification (agent capability) it depends on.');
      if (!(await one(c, `select 1 from ops.agent_capabilities where id=$1 and agent_id=$2 and organization_id=$3`, [i.requiredCapabilityId, i.subject.agentId, m.organizationId]))) throw invalid('That certification does not belong to this agent.');
    } else {
      const mem = await one<{ role: string; status: string }>(c, `select role, status from ops.memberships where id=$1 and organization_id=$2`, [i.subject.membershipId, m.organizationId]);
      if (!mem) throw notFound('team member');
      if (mem.role === 'client' || mem.role === 'owner') throw invalid('Grants limit managers and staff; clients cannot be granted, and the owner needs none.');
    }
    const table = i.scopeKind === 'catalog_item' ? 'catalog_items' : 'automation_modules';
    const codes = [...new Set(i.scopeCodes)];
    const known = await many<{ code: string }>(c, `select code from ops.${table} where organization_id=$1 and active and code = any($2)`, [m.organizationId, codes]);
    const missing = codes.filter((x) => !known.some((k) => k.code === x));
    if (missing.length) throw invalid(`Unknown or retired codes: ${missing.join(', ')}.`);
    const row = (await one<Record<string, unknown> & { id: string }>(c,
      `insert into ops.execution_grants (organization_id, subject_kind, agent_id, membership_id, scope_kind, scope_codes, action_classes, budget_cap_minor, currency, budget_period, approval_policy, approval_threshold_minor, required_capability_id, expires_at, reason, content_hash, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'pending',$16) returning *`,
      [m.organizationId, i.subject.kind, i.subject.kind === 'agent' ? i.subject.agentId : null, i.subject.kind === 'membership' ? i.subject.membershipId : null,
        i.scopeKind, codes, [...new Set(i.actionClasses)], i.budgetCapMinor, i.currency ?? 'usd', i.budgetPeriod, i.approvalPolicy, i.approvalThresholdMinor ?? null,
        i.subject.kind === 'agent' ? i.requiredCapabilityId : null, expires.toISOString(), i.reason ?? null, m.id]))!;
    const hash = grantHash(row);
    await c.query(`update ops.execution_grants set content_hash=$2 where id=$1`, [row.id, hash]);
    const a = await requestApproval(c, ctx, { organizationId: m.organizationId, kind: 'execution_grant', subjectType: 'execution_grant', subjectId: row.id, subjectHash: hash });
    await audit(c, ctx, { action: 'execution.grant_request', subjectType: 'execution_grant', subjectId: row.id, outcome: 'succeeded', metadata: { subject_kind: i.subject.kind, scope_kind: i.scopeKind, codes, action_classes: i.actionClasses, policy: i.approvalPolicy } });
    return { id: row.id, status: 'requested', approvalId: a.id, contentHash: hash };
  });
}

/** Called by approvals.decide (owner + step-up already checked). */
export async function applyGrantDecision(c: Tx, ctx: Ctx, a: { subject_id: string; subject_hash: string; organization_id: string }, approve: boolean, ownerId: string): Promise<string | null> {
  const g = await one<Record<string, unknown> & { id: string; status: string; content_hash: string; expires_at: Date }>(c, `select * from ops.execution_grants where id=$1 and organization_id=$2 for update`, [a.subject_id, a.organization_id]);
  if (!g) return 'grant no longer exists';
  if (g.status !== 'requested' || g.content_hash !== a.subject_hash || grantHash(g) !== a.subject_hash) return 'grant changed or is no longer requested';
  if (new Date(g.expires_at).getTime() <= ctx.now().getTime()) return 'grant expired before it was approved';
  await c.query(`update ops.execution_grants set status=$2, granted_by=case when $3 then $4::uuid end, granted_at=case when $3 then now() end where id=$1`, [g.id, approve ? 'active' : 'rejected', approve, ownerId]);
  await audit(c, ctx, { action: approve ? 'execution.grant_approve' : 'execution.grant_reject', subjectType: 'execution_grant', subjectId: g.id, outcome: 'succeeded' });
  return null;
}

/** Owner revokes at once (a safety action: no step-up, like pausing an agent). */
export async function revokeGrant(ctx: Ctx, id: string, reason: string) {
  const m = requireRole(ctx, 'owner');
  return tx(ctx.db, async (c) => {
    const r = await c.query(`update ops.execution_grants set status='revoked', revoked_at=now(), revoked_by=$3, revoke_reason=$4 where id=$1 and organization_id=$2 and status in ('requested','active')`, [id, m.organizationId, m.id, reason]);
    if (!r.rowCount) throw conflict('bad_state', 'That grant is not active or requested.');
    await c.query(`update ops.approvals set status='invalidated', decided_at=now(), reason='grant revoked' where kind='execution_grant' and subject_id=$1 and status='pending'`, [id]);
    await audit(c, ctx, { action: 'execution.grant_revoke', subjectType: 'execution_grant', subjectId: id, outcome: 'succeeded', metadata: { reason } });
    return { ok: true };
  });
}

export async function listGrants(ctx: Ctx) {
  const m = requireRole(ctx, 'owner', 'manager');
  const rows = await many<GrantRow & Record<string, unknown>>(ctx.db, `select g.*, a.name as agent_name, mm.email as member_email from ops.execution_grants g
      left join ops.agent_identities a on a.id=g.agent_id left join ops.memberships mm on mm.id=g.membership_id where g.organization_id=$1 order by g.created_at desc`, [m.organizationId]);
  const now = ctx.now();
  const out = [];
  for (const g of rows) out.push({ ...g, effective: !liveStatus(g, now), used_this_period_minor: await periodUsage(ctx.db, g, now) });
  return out;
}
