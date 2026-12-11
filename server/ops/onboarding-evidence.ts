import type { Queryable } from './db';
import { many, one } from './db';
import type { Ctx, MembershipRef } from './context';
import { assertClientAccess, internal, member } from './authz';
import { ApiError, notFound } from './errors';
import { runAgentTask } from './academy';

// The evidence a profile already holds (master brief §6), read from stored
// records only: discovery notes the owner typed, call notes, the business
// profile, LIE research (findings, website checks, profile fields), the
// client's domain, the proposal's services and submitted questionnaire
// answers. Both generators (questionnaire-generation.ts and
// business-plan-generation.ts) read the same list, and every generated item
// carries the refs of the evidence that produced it.

export type EvidenceSource = 'discovery' | 'note' | 'business_profile' | 'lie_finding' | 'lie_profile' | 'website' | 'proposal' | 'questionnaire';
export interface Evidence {
  source: EvidenceSource;
  ref: string;
  /** The text the rules read (lower-cased on use). */
  text: string;
  topic?: string;
  url?: string | null;
  /** Extra structured values (e.g. a questionnaire answer key). */
  key?: string;
}
export interface ServiceLine { code: string; name: string; department: string | null }
export interface EvidenceSet {
  clientName: string;
  evidence: Evidence[];
  services: ServiceLine[];
  /** True when the proposal names services (its scope is known). */
  scopeKnown: boolean;
  proposal: { id: string; version: number; status: string; scope: string; accepted: boolean } | null;
  answers: Record<string, string>;
  industry: string | null;
}

export const excerpt = (s: string, n = 160) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** The profile (engagement) for an internal member: 404 outside the
 *  organization or the member's client scope. */
export async function profileScope(ctx: Ctx, q: Queryable, engagementId: string): Promise<{ e: { id: string; organization_id: string; client_id: string; title: string }; m: MembershipRef }> {
  const m = internal(ctx);
  const e = await one<{ id: string; organization_id: string; client_id: string; title: string }>(q, `select id, organization_id, client_id, title from ops.engagements where id=$1`, [engagementId]);
  if (!e || e.organization_id !== m.organizationId) throw notFound('profile');
  await assertClientAccess(ctx, q, e.client_id);
  return { e, m };
}

export async function gatherEvidence(q: Queryable, orgId: string, engagementId: string, clientId: string): Promise<EvidenceSet> {
  const client = (await one<{ name: string; domain: string | null }>(q, `select name, domain from ops.clients where id=$1 and organization_id=$2`, [clientId, orgId]))!;
  const ev: Evidence[] = [];
  const discovery = await many<{ id: string; topic: string; body: string }>(q,
    `select id, topic, body from ops.onboarding_discovery where organization_id=$1 and engagement_id=$2 order by created_at, id`, [orgId, engagementId]);
  for (const d of discovery) ev.push({ source: 'discovery', ref: `discovery:${d.id}`, text: d.body, topic: d.topic });
  const notes = await many<{ id: string; body: string }>(q,
    `select id, body from ops.notes where organization_id=$1 and client_id=$2 and (engagement_id=$3 or engagement_id is null) order by created_at, id limit 50`, [orgId, clientId, engagementId]);
  for (const n of notes) ev.push({ source: 'note', ref: `note:${n.id}`, text: n.body });
  const bp = await one<{ version: number; industry_text: string; business_model: string | null; goals: unknown; constraints: unknown; customer_types: unknown }>(q,
    `select version, industry_text, business_model, goals, constraints, customer_types from ops.business_profiles where organization_id=$1 and client_id=$2 order by version desc limit 1`, [orgId, clientId]);
  if (bp) {
    const flat = (v: unknown) => (Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('; ') : '');
    ev.push({ source: 'business_profile', ref: `business_profile:v${bp.version}`, text: [bp.industry_text, bp.business_model ?? ''].filter(Boolean).join(' · '), key: 'industry' });
    if (flat(bp.goals)) ev.push({ source: 'business_profile', ref: `business_profile:v${bp.version}`, text: flat(bp.goals), topic: 'goal', key: 'goals' });
    if (flat(bp.constraints)) ev.push({ source: 'business_profile', ref: `business_profile:v${bp.version}`, text: flat(bp.constraints), topic: 'concern', key: 'constraints' });
    if (flat(bp.customer_types)) ev.push({ source: 'business_profile', ref: `business_profile:v${bp.version}`, text: flat(bp.customer_types), key: 'customers' });
  }
  if (client.domain) ev.push({ source: 'website', ref: `client:${clientId}:domain`, text: `Website on record: ${client.domain}`, url: `https://${client.domain}`, key: 'has_site' });
  // LIE research, when a researched opportunity handed off to this profile.
  let industry: string | null = bp?.industry_text ?? null;
  {
    const h = await one<{ opportunity_id: string; business_id: string; industry: string | null; website: string | null }>(q,
      `select h.opportunity_id, o.business_id, b.industry, b.website from ops.lie_handoffs h join ops.lie_opportunities o on o.id=h.opportunity_id and o.organization_id=h.organization_id
         join ops.lie_businesses b on b.id=o.business_id and b.organization_id=o.organization_id where h.organization_id=$1 and h.engagement_id=$2`, [orgId, engagementId]);
    if (h) {
      industry = industry ?? h.industry;
      if (h.industry) ev.push({ source: 'lie_profile', ref: `lie_business:${h.business_id}:industry`, text: h.industry, key: 'industry' });
      const findings = await many<{ id: string; customer_task: string; observed: string; source_url: string | null; status: string }>(q,
        `select id, customer_task, observed, source_url, status from ops.lie_findings where organization_id=$1 and business_id=$2 and status in ('open','confirmed','corrected','recheck') order by strength desc, created_at, id limit 10`, [orgId, h.business_id]);
      for (const f of findings) ev.push({ source: 'lie_finding', ref: `lie_finding:${f.id}`, text: `${f.customer_task}: ${f.observed}`, topic: f.customer_task, url: f.source_url });
      const site = await many<{ id: string; outcome: string; final_url: string | null; url: string | null; profile_match: string | null }>(q,
        `select id, outcome, final_url, url, profile_match from ops.lie_evidence where organization_id=$1 and business_id=$2 and kind='website' order by checked_at desc limit 3`, [orgId, h.business_id]);
      for (const s of site) {
        const okSite = s.outcome === 'ok';
        ev.push({ source: 'website', ref: `lie_evidence:${s.id}`, text: okSite ? `Website checked and reachable: ${s.final_url ?? s.url ?? ''}` : `Website check outcome: ${s.outcome.replace(/_/g, ' ')}`, url: s.final_url ?? s.url, key: okSite ? 'has_site' : s.outcome === 'not_found' ? 'no_site' : 'site_unclear' });
      }
      const prof = await one<{ version: number; data: Record<string, { value?: unknown }> }>(q, `select version, data from ops.lie_profiles where organization_id=$1 and opportunity_id=$2 order by version desc limit 1`, [orgId, h.opportunity_id]);
      for (const [k, v] of Object.entries(prof?.data ?? {})) {
        if (/note|internal|secret|token/i.test(k) || !v || (typeof v.value !== 'string' && typeof v.value !== 'number' && typeof v.value !== 'boolean')) continue;
        ev.push({ source: 'lie_profile', ref: `lie_profile:v${prof!.version}:${k}`, text: `${k.replace(/[_-]/g, ' ')}: ${String(v.value).slice(0, 500)}`, key: k });
      }
    }
  }
  // The proposal's services: the accepted option when there is one, else
  // every option of the newest proposal (the scope being discussed).
  const p = await one<{ id: string; version: number; status: string; scope: string; options: Array<{ key: string; lines: Array<{ code: string; name: string }> }> | null; accepted_option: string | null }>(q,
    `select id, version, status, scope, options, accepted_option from ops.proposal_versions where organization_id=$1 and engagement_id=$2 order by (status='accepted') desc, version desc limit 1`, [orgId, engagementId]);
  const codes = new Map<string, string>();
  if (p?.options) {
    const opts = p.accepted_option ? p.options.filter((o) => o.key === p.accepted_option) : p.options;
    for (const o of opts) for (const l of o.lines ?? []) if (l.code) codes.set(l.code, l.name);
  }
  const services: ServiceLine[] = [];
  if (codes.size) {
    const rows = await many<{ code: string; name: string; dept: string | null }>(q,
      `select i.code, i.name, ops.department_of_label(coalesce(i.department, f.title)) as dept from ops.catalog_items i join ops.service_families f on f.id=i.family_id where i.organization_id=$1 and i.code = any($2::text[]) order by i.code`, [orgId, [...codes.keys()]]);
    for (const r of rows) services.push({ code: r.code, name: r.name, department: r.dept });
    if (p) ev.push({ source: 'proposal', ref: `proposal:v${p.version}`, text: `${p.scope} · services: ${services.map((s) => `${s.code} ${s.name}`).join(', ')}`, key: 'services' });
  }
  // Submitted answers (link or call entry) feed the business plan.
  const sub = await one<{ id: string; answers: Record<string, string> }>(q,
    `select id, answers from ops.questionnaire_submissions where organization_id=$1 and engagement_id=$2 and status='submitted' order by submitted_at desc limit 1`, [orgId, engagementId]);
  const answers: Record<string, string> = {};
  if (sub) {
    for (const [k, v] of Object.entries(sub.answers ?? {})) {
      if (typeof v !== 'string' || !v.trim() || k === 'contact') continue;
      answers[k] = v;
      ev.push({ source: 'questionnaire', ref: `questionnaire_submission:${sub.id}:${k}`, text: v, key: k });
    }
  }
  return {
    clientName: client.name, evidence: ev, services, scopeKnown: services.length > 0,
    proposal: p ? { id: p.id, version: p.version, status: p.status, scope: p.scope, accepted: p.status === 'accepted' } : null,
    answers, industry,
  };
}

export interface AgentAttempt { agentId: string; taskId: string }
export interface AgentOutcome { requested: boolean; status: 'not_requested' | 'refused' | 'failed' | 'proposed'; reason: string | null; artifactVersionId: string | null; runId: string | null }

/** The agent-assisted path: only through runAgentTask (the supervised
 *  path: certification, assignment, budget, OPS_FLAG_AGENT_ACTIONS). Any
 *  refusal is returned in plain words; the caller then uses the rule-based
 *  result. An agent's output is a DRAFT artifact for a person to review,
 *  never merged automatically. */
export async function tryAgent(ctx: Ctx, attempt: AgentAttempt | null | undefined, capability: string, clientId: string): Promise<AgentOutcome> {
  if (!attempt) return { requested: false, status: 'not_requested', reason: null, artifactVersionId: null, runId: null };
  // The task must belong to this client: another client's run is never
  // recorded as this generation's agent result.
  const own = await one<{ id: string }>(ctx.db, `select t.id from ops.tasks t join ops.projects p on p.id=t.project_id where t.id=$1 and t.organization_id=$2 and p.client_id=$3`,
    [attempt.taskId, member(ctx).organizationId, clientId]);
  if (!own) return { requested: true, status: 'refused', reason: 'That task does not belong to this client.', artifactVersionId: null, runId: null };
  try {
    const r = await runAgentTask(ctx, attempt.agentId, attempt.taskId, capability, `${capability}:${attempt.taskId}:${attempt.agentId}:${Date.now()}`);
    const art = (r as { artifactVersionId?: string }).artifactVersionId ?? null;
    if (r.status === 'proposed') return { requested: true, status: 'proposed', reason: null, artifactVersionId: art, runId: r.runId ?? null };
    return { requested: true, status: r.status === 'failed' ? 'failed' : 'refused', reason: (r as { reason?: string | null }).reason ?? 'The agent did not produce a draft.', artifactVersionId: null, runId: r.runId ?? null };
  } catch (err) {
    if (err instanceof ApiError && err.status < 500) return { requested: true, status: 'refused', reason: err.message, artifactVersionId: null, runId: null };
    throw err;
  }
}
