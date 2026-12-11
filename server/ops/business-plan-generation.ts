import { many, one, tx } from './db';
import type { Ctx } from './context';
import { requireOwnerStepUp } from './authz';
import { audit } from './audit';
import { conflict, denied, invalid, notFound } from './errors';
import { contentHash } from './crypto';
import { PLAN_SECTIONS, planHash } from './onboarding-flow';
import { excerpt, gatherEvidence, profileScope, tryAgent, type AgentAttempt, type Evidence, type EvidenceSet } from './onboarding-evidence';
import { signalsOf } from './questionnaire-generation';

// Business plan generation (master brief §6, MB-7.8 context). The business
// plan is the versioned document in business_plan_versions (0029); this
// module completes it with:
//   - a deterministic draft built only from stored records: the submitted
//     questionnaire, discovery notes, call notes, LIE research and the
//     proposal's scope (onboarding-evidence.ts). A section with no evidence
//     stays EMPTY (it is never padded), so proposal readiness stays honest;
//   - structured objectives (each with its success measure and the actual
//     baseline when the client gave one, else "Not recorded"), milestones
//     per department with the brief's accelerated target windows (targets,
//     not promises) and the departments in scope;
//   - per-section provenance (the evidence refs behind each section);
//   - owner approval bound to the version's content hash (owner + fresh
//     step-up, audited);
//   - a diff between any two versions.
// plan-generation.ts is the separate DELIVERY plan (tasks from the accepted
// proposal after activation); this is the pre-sale business plan.

export interface Objective { key: string; title: string; measure: string; baseline: string; target: string | null; refs: string[] }
export interface Milestone { key: string; title: string; department: string; services: string[]; window: string; dependsOn: string[] }
export interface PlanDraft { sections: Record<string, string>; objectives: Objective[]; milestones: Milestone[]; departments: string[]; provenance: Record<string, string[]>; inputsHash: string }

const DEPT_ORDER = ['design', 'seo', 'backend', 'automation', 'marketing'] as const;
// Master brief §8 accelerated targets, shown as targets, never promises.
const WINDOWS: Record<string, { title: string; window: string; dependsOn: string[] }> = {
  design: { title: 'Brand and website design', window: 'Target days 1–2', dependsOn: [] },
  seo: { title: 'Search foundation', window: 'Target days 1–3', dependsOn: ['design'] },
  backend: { title: 'Website launch and business systems', window: 'Target days 1–4 (website launch target day 1)', dependsOn: ['design'] },
  automation: { title: 'Automations and follow-up', window: 'Target days 1–4', dependsOn: ['backend'] },
  marketing: { title: 'Marketing strategy, creative and authorized launch', window: 'Target days 1–7', dependsOn: ['design'] },
};
const MEASURES: Array<[RegExp, string, string[]]> = [
  [/\b(lead|inquir|enquir|call|form)/, 'Qualified inquiries per month (CRM)', ['dailyCustomers']],
  [/\b(book|appointment|reservation)/, 'Booked appointments per month', ['dailyCustomers']],
  [/\b(customer|client|regular|foot traffic)/, 'New customers per month', ['dailyCustomers']],
  [/\b(revenue|sales|income|money|profit)/, 'Monthly revenue', ['avgTicket', 'dailyCustomers']],
  [/\b(review|rating|reputation)/, 'Review count and average rating', []],
  [/\b(google|search|rank|seo|found)/, 'Search impressions and clicks (Search Console)', []],
  [/\b(time|hours|manual|automat)/, 'Hours of manual work per week', []],
];

const lines = (xs: Array<string | null | undefined>) => xs.filter((x): x is string => Boolean(x && x.trim())).join('\n');
const ans = (set: EvidenceSet, k: string) => set.answers[k]?.trim() || null;
const money = (s: string | null) => (s && /^\d+(\.\d+)?$/.test(s) ? Number(s) : null);

/** Pure: a draft plan from an evidence set. */
export function draftPlan(set: EvidenceSet): PlanDraft {
  const ev = set.evidence;
  const sig = signalsOf(set);
  const prov: Record<string, string[]> = {};
  const S: Record<string, string> = {};
  const put = (key: string, text: string, refs: string[]) => {
    if (!text.trim()) return;
    S[key] = text.slice(0, 20000);
    prov[key] = [...new Set(refs)];
  };
  const by = (pred: (e: Evidence) => boolean) => ev.filter(pred);
  const refsOf = (es: Evidence[]) => es.map((e) => e.ref);
  const qa = (keys: string[]) => by((e) => e.source === 'questionnaire' && keys.includes(e.key ?? ''));
  const bullet = (es: Evidence[], n = 6) => es.slice(0, n).map((e) => `- ${excerpt(e.text, 240)}`);

  // Identity and ownership.
  const idQ = qa(['bizName', 'bizType', 'howLong', 'location', 'hours']);
  const industry = by((e) => e.key === 'industry');
  put('identity', lines([
    `${set.clientName}.`,
    industry[0] ? `Industry (as recorded): ${excerpt(industry[0].text, 200)}.` : null,
    ans(set, 'bizType') ? `What the client says the business is: ${ans(set, 'bizType')}.` : null,
    ans(set, 'howLong') ? `Open for: ${ans(set, 'howLong')}.` : null,
    ans(set, 'location') ? `Location: ${ans(set, 'location')}.` : null,
    ans(set, 'hours') ? `Hours: ${ans(set, 'hours')}.` : null,
  ]), [...refsOf(industry), ...refsOf(idQ)]);
  // Market, competitors and customers.
  const mkQ = qa(['typicalCustomer', 'driveDistance', 'different', 'whyPick', 'busiest']);
  const cust = by((e) => e.key === 'customers');
  put('market', lines([
    ...mkQ.map((e) => `- ${labelOf(e.key!)}: ${excerpt(e.text, 300)}`),
    ...cust.map((e) => `- Customer types on the business profile: ${excerpt(e.text, 300)}`),
  ]), [...refsOf(mkQ), ...refsOf(cust)]);
  // Offers and economics (actual answers; one modeled figure, labeled).
  const ecQ = qa(['avgTicket', 'cogs', 'fixedCosts', 'staffing', 'dailyCustomers']);
  const t = money(ans(set, 'avgTicket'));
  const c = money(ans(set, 'cogs'));
  put('offers', lines([
    ...ecQ.map((e) => `- ${labelOf(e.key!)}: ${excerpt(e.text, 200)} (client answer, not verified)`),
    t !== null && c !== null ? `- Modeled, not a measurement: about $${(t - c).toFixed(2)} gross margin per sale (average ticket minus cost to make it, both client answers).` : null,
  ]), refsOf(ecQ));
  // Bottlenecks.
  const bnQ = qa(['bottleneck']);
  const concerns = by((e) => e.topic === 'concern' && e.source !== 'lie_finding');
  const findings = by((e) => e.source === 'lie_finding');
  put('bottlenecks', lines([
    ...bnQ.map((e) => `- The client's hardest part right now: ${excerpt(e.text, 240)}`),
    ...bullet(concerns).map((x) => `${x} (concern raised)`),
    ...findings.slice(0, 5).map((e) => `- Research finding to confirm: ${excerpt(e.text, 240)}`),
  ]), [...refsOf(bnQ), ...refsOf(concerns), ...refsOf(findings.slice(0, 5))]);
  // Objectives (structured + text).
  const goals = by((e) => e.topic === 'goal' && e.source !== 'lie_finding');
  const vision = qa(['vision']);
  const objectives: Objective[] = [...goals, ...vision].slice(0, 6).map((e, i) => {
    const text = e.text.toLowerCase();
    const m = MEASURES.find(([re]) => re.test(text));
    const baseKeys = m?.[2] ?? [];
    const base = baseKeys.map((k) => (ans(set, k) ? `${labelOf(k)}: ${ans(set, k)} (client answer)` : null)).filter(Boolean).join('; ');
    return { key: `objective-${i + 1}`, title: excerpt(e.text, 200), measure: m?.[1] ?? 'Not recorded: agree a measure with the client', baseline: base || 'Not recorded', target: null, refs: [e.ref, ...baseKeys.flatMap((k) => qa([k]).map((x) => x.ref))] };
  });
  put('objectives', lines(objectives.map((o) => `- ${o.title} — measure: ${o.measure}; baseline: ${o.baseline}; target: to agree with the client.`)), objectives.flatMap((o) => o.refs));
  put('success_metrics', lines(objectives.map((o) => `- ${o.measure} (baseline: ${o.baseline}).`)), objectives.flatMap((o) => o.refs));
  // Service strategy and departments from the proposal scope.
  const departments = DEPT_ORDER.filter((d) => set.services.some((s) => s.department === d));
  const propRef = set.proposal ? [`proposal:v${set.proposal.version}`] : [];
  put('service_strategy', lines([
    set.proposal ? `Proposal version ${set.proposal.version} (${set.proposal.status}): ${excerpt(set.proposal.scope, 400)}` : null,
    ...departments.map((d) => `- ${cap(d)}: ${set.services.filter((s) => s.department === d).map((s) => `${s.code} ${s.name}`).join(', ')}`),
    ...set.services.filter((s) => !s.department).map((s) => `- ${s.code} ${s.name} (no department recorded)`),
  ]), propRef);
  // Milestones per department, with dependencies inside the plan only.
  const milestones: Milestone[] = departments.map((d) => ({
    key: `ms-${d}`, title: WINDOWS[d].title, department: d, services: set.services.filter((s) => s.department === d).map((s) => s.code), window: WINDOWS[d].window,
    dependsOn: WINDOWS[d].dependsOn.filter((x) => departments.includes(x as (typeof DEPT_ORDER)[number])).map((x) => `ms-${x}`),
  }));
  put('timeline', lines([
    ...milestones.map((m) => `- ${m.title} (${cap(m.department)}): ${m.window}${m.dependsOn.length ? `, after ${m.dependsOn.map((x) => cap(x.slice(3))).join(' and ')}` : ''}.`),
    milestones.length ? 'Targets, not promises: access, approvals, verification and platform limits can move them.' : null,
  ]), propRef);
  // Conversion psychology.
  const conv = [...(sig.get('bookings') ?? []), ...(sig.get('reviews') ?? [])].filter((e) => e.source !== 'questionnaire');
  const whyPick = qa(['whyPick', 'retention']);
  put('conversion', lines([
    ...whyPick.map((e) => `- ${labelOf(e.key!)}: ${excerpt(e.text, 240)}`),
    ...bullet(conv, 4),
  ]), [...refsOf(whyPick), ...refsOf(conv)]);
  // Visual concepts (references only; mockups are not generated here).
  const liked = by((e) => e.topic === 'liked');
  const colors = qa(['brandColors']);
  put('visual_concepts', lines([
    ...bullet(liked).map((x) => `${x} (the client liked)`),
    ...colors.map((e) => `- Brand colors chosen by the client: ${e.text}`),
  ]), [...refsOf(liked), ...refsOf(colors)]);
  // Operations and automation.
  const ops = (sig.get('operations') ?? []).filter((e) => e.source !== 'lie_finding');
  const staffing = qa(['staffing']);
  put('operations', lines([
    ...staffing.map((e) => `- Staffing: ${e.text} (client answer)`),
    ...bullet(ops, 5),
  ]), [...refsOf(staffing), ...refsOf(ops)]);
  // Evidence: what every section rests on.
  const used = [...new Set(Object.values(prov).flat())];
  const counts = (src: string) => used.filter((r) => r.startsWith(src)).length;
  put('evidence', used.length ? lines([
    'Actual baselines are client answers and stored records; nothing here is a measurement taken by Made by Marq unless it says so.',
    `- Discovery notes: ${counts('discovery:')} · call notes: ${counts('note:')} · questionnaire answers: ${counts('questionnaire_submission:')} · research findings: ${counts('lie_finding:')} · website checks: ${counts('lie_evidence:') + counts('client:')} · proposal: ${counts('proposal:')}`,
  ]) : '', used);
  // Costs: the proposal's price only (delivery costs are owner-only, elsewhere).
  put('costs', set.proposal ? `Proposal version ${set.proposal.version} is the price reference. Internal delivery cost and margin are on the owner's proposal cost panel and are not copied here.` : '', propRef);
  // Risks: what is uncertain or missing.
  const regulated = sig.get('regulated') ?? [];
  const missing = ['avgTicket', 'dailyCustomers', 'fixedCosts'].filter((k) => !ans(set, k)).map(labelOf);
  put('risks', lines([
    ...bullet(concerns, 4).map((x) => `${x} (client concern)`),
    regulated.length ? '- Licensed or regulated work: claims, reviews and advertising need the applicable rules confirmed by a qualified specialist.' : null,
    Object.keys(set.answers).length && missing.length ? `- No baseline yet for: ${missing.join(', ')}. Results cannot be compared without them.` : null,
  ]), [...refsOf(concerns.slice(0, 4)), ...refsOf(regulated)]);
  const sections = Object.fromEntries(PLAN_SECTIONS.map((s) => [s.key, S[s.key] ?? '']));
  const inputsHash = contentHash({ evidence: ev.map((e) => [e.source, e.ref, e.text, e.topic ?? null, e.key ?? null]), services: set.services.map((s) => [s.code, s.department]) });
  return { sections, objectives, milestones, departments, provenance: prov, inputsHash };
}

const LABELS: Record<string, string> = {
  typicalCustomer: 'Typical customer', driveDistance: 'How far customers travel', different: 'What makes them different', whyPick: 'Why customers pick them', busiest: 'Busiest time',
  avgTicket: 'Average ticket ($)', cogs: 'Cost to make what they sell ($)', fixedCosts: 'Monthly fixed costs ($)', staffing: 'Staffing', dailyCustomers: 'Customers on a normal day', retention: 'Repeat customers',
};
const labelOf = (k: string) => LABELS[k] ?? k.replace(/([A-Z])/g, ' $1').toLowerCase();
const cap = (s: string) => (s === 'seo' ? 'SEO' : s.charAt(0).toUpperCase() + s.slice(1));

type PlanRow = { id: string; version: number; status: string; sections: Record<string, string>; objectives: Objective[]; milestones: Milestone[]; departments: string[]; provenance: Record<string, string[]>; generation: Record<string, unknown> | null; content_hash: string; approved_at: Date | null; approved_hash: string | null; change_summary: string; created_at: Date };

/** Owner or manager: a new plan version drafted from the records. `fill`
 *  (default) writes only sections that are empty in the latest version, so
 *  owner edits are kept; `replace` rewrites every section that has
 *  evidence. Every generation is a new version based on a specific prior
 *  version (stale = 409); identical inputs and result replay. */
export async function generatePlan(ctx: Ctx, engagementId: string, i: { basedOnVersion: number; mode?: 'fill' | 'replace'; agent?: AgentAttempt | null }) {
  const { e, m } = await profileScope(ctx, ctx.db, engagementId);
  if (m.role !== 'owner' && m.role !== 'manager') {
    await audit(ctx.db, ctx, { action: 'business_plan.generate', subjectType: 'engagement', subjectId: engagementId, outcome: 'denied', metadata: { reason: 'role' } });
    throw denied('Only an owner or manager generates the business plan.');
  }
  const agent = await tryAgent(ctx, i.agent, 'business_plan_generation', e.client_id);
  return tx(ctx.db, async (c) => {
    await c.query(`select id from ops.engagements where id=$1 for update`, [engagementId]);
    const latest = await one<PlanRow>(c, `select * from ops.business_plan_versions where organization_id=$1 and engagement_id=$2 order by version desc limit 1`, [m.organizationId, engagementId]);
    const current = latest?.version ?? 0;
    if (current !== i.basedOnVersion) throw conflict('stale', `The plan is now at version ${current}; reload before generating.`, { current });
    const set = await gatherEvidence(c, m.organizationId, engagementId, e.client_id);
    const d = draftPlan(set);
    const mode = i.mode ?? 'fill';
    const sections: Record<string, string> = {};
    const provenance: Record<string, string[]> = { ...(latest?.provenance ?? {}) };
    const filled: string[] = [];
    for (const s of PLAN_SECTIONS) {
      const prev = latest?.sections?.[s.key] ?? '';
      const take = d.sections[s.key] && (mode === 'replace' || !prev.trim());
      sections[s.key] = take ? d.sections[s.key]! : prev;
      if (take && d.sections[s.key] !== prev) { filled.push(s.key); provenance[s.key] = d.provenance[s.key] ?? []; }
    }
    const body = { sections, objectives: d.objectives, milestones: d.milestones, departments: d.departments };
    const hash = planHash(body);
    if (latest && latest.content_hash === hash) {
      return { id: latest.id, version: latest.version, status: latest.status, replayed: true, filled: [], path: 'rule_based', agent, evidence: set.evidence.length };
    }
    if (!Object.values(sections).some((v) => v.trim()) && !d.objectives.length && !d.milestones.length) {
      throw conflict('no_evidence', 'There is nothing on record to build a plan from yet. Add discovery notes, a submitted questionnaire or a proposal first.');
    }
    const path = agent.status === 'proposed' ? 'agent_assisted' : 'rule_based';
    const generation = { path, inputs_hash: d.inputsHash, mode, filled, at: ctx.now().toISOString(), agent: agent.requested ? agent : null };
    const v = (await one<{ id: string }>(c, `insert into ops.business_plan_versions (organization_id, client_id, engagement_id, version, based_on_version, sections, status, change_summary, content_hash, created_by, objectives, milestones, departments, provenance, generation)
       values ($1,$2,$3,$4,$5,$6,'draft',$7,$8,$9,$10,$11,$12,$13,$14) returning id`,
    [m.organizationId, e.client_id, engagementId, current + 1, current || null, JSON.stringify(sections),
      `Generated from records (${path.replace('_', '-')}, ${mode === 'fill' ? 'empty sections filled' : 'sections replaced'})`, hash, m.id,
      JSON.stringify(d.objectives), JSON.stringify(d.milestones), d.departments, JSON.stringify(provenance), JSON.stringify(generation)]))!;
    await audit(c, ctx, { action: 'business_plan.generate', subjectType: 'business_plan_version', subjectId: v.id, outcome: 'succeeded', version: current + 1, scope: { client_id: e.client_id, engagement_id: engagementId },
      metadata: { path, mode, filled: filled.join(','), objectives: d.objectives.length, milestones: d.milestones.length, evidence: set.evidence.length, agent: agent.status } });
    return { id: v.id, version: current + 1, status: 'draft', replayed: false, filled, path, agent, evidence: set.evidence.length };
  });
}

/** Every version, newest first, with structure, provenance and approval. */
export async function planVersions(ctx: Ctx, engagementId: string) {
  const { m } = await profileScope(ctx, ctx.db, engagementId);
  const rows = await many<PlanRow & { created_by_name: string | null; approved_by_name: string | null }>(ctx.db,
    `select b.id, b.version, b.based_on_version, b.status, b.sections, b.objectives, b.milestones, b.departments, b.provenance, b.generation, b.content_hash, b.change_summary, b.created_at,
       b.approved_at, b.approved_hash, coalesce(cm.display_name, cm.email) as created_by_name, coalesce(am.display_name, am.email) as approved_by_name
     from ops.business_plan_versions b left join ops.memberships cm on cm.id=b.created_by left join ops.memberships am on am.id=b.approved_by
     where b.organization_id=$1 and b.engagement_id=$2 order by b.version desc limit 50`, [m.organizationId, engagementId]);
  return {
    sections: PLAN_SECTIONS,
    versions: rows.map((r) => ({ ...r, approved: Boolean(r.approved_hash && r.approved_hash === r.content_hash) })),
    canGenerate: m.role === 'owner' || m.role === 'manager',
    canApprove: m.role === 'owner',
  };
}

/** Owner + fresh step-up: approves the exact latest version (hash-bound). */
export async function approvePlan(ctx: Ctx, engagementId: string, i: { version: number; contentHash: string }) {
  const { e } = await profileScope(ctx, ctx.db, engagementId);
  const m = await requireOwnerStepUp(ctx, ctx.db, 'business_plan.approve');
  return tx(ctx.db, async (c) => {
    await c.query(`select id from ops.engagements where id=$1 for update`, [engagementId]);
    const latest = await one<PlanRow>(c, `select * from ops.business_plan_versions where organization_id=$1 and engagement_id=$2 order by version desc limit 1 for update`, [m.organizationId, engagementId]);
    if (!latest) throw notFound('business plan');
    if (latest.version !== i.version) throw conflict('stale', `Only the latest version (${latest.version}) can be approved.`, { current: latest.version });
    const fresh = planHash(latest);
    const legacy = contentHash(latest.sections);
    if (latest.content_hash !== i.contentHash || (fresh !== latest.content_hash && legacy !== latest.content_hash)) throw conflict('changed', 'This version is not the one you reviewed. Reload and review it again.');
    if (latest.approved_hash === latest.content_hash) return { id: latest.id, version: latest.version, approved: true, replayed: true };
    if (!Object.values(latest.sections ?? {}).some((v) => String(v).trim())) throw conflict('empty_plan', 'Write or generate at least one section before approving the plan.');
    await c.query(`update ops.business_plan_versions set approved_by=$2, approved_at=now(), approved_hash=content_hash, status='ready' where id=$1`, [latest.id, m.id]);
    await audit(c, ctx, { action: 'business_plan.approve', subjectType: 'business_plan_version', subjectId: latest.id, outcome: 'succeeded', version: latest.version, scope: { client_id: e.client_id, engagement_id: engagementId }, metadata: { content_hash: latest.content_hash } });
    return { id: latest.id, version: latest.version, approved: true, replayed: false };
  });
}

// ── Diff (pure) ─────────────────────────────────────────────────────────
export type LineOp = { op: 'same' | 'add' | 'del'; text: string };
/** Line diff by longest common subsequence (bounded). */
export function diffLines(a: string, b: string): LineOp[] {
  const x = a ? a.split('\n') : [];
  const y = b ? b.split('\n') : [];
  if (x.length * y.length > 250_000) return [...x.map((t) => ({ op: 'del' as const, text: t })), ...y.map((t) => ({ op: 'add' as const, text: t }))];
  const L = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) L[i]![j] = x[i] === y[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
  const out: LineOp[] = [];
  let i = 0, j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) { out.push({ op: 'same', text: x[i]! }); i++; j++; }
    else if (L[i + 1]![j]! >= L[i]![j + 1]!) out.push({ op: 'del', text: x[i++]! });
    else out.push({ op: 'add', text: y[j++]! });
  }
  while (i < x.length) out.push({ op: 'del', text: x[i++]! });
  while (j < y.length) out.push({ op: 'add', text: y[j++]! });
  return out;
}

type Diffable = Pick<PlanRow, 'sections' | 'objectives' | 'milestones' | 'departments'>;
export function diffPlans(a: Diffable, b: Diffable) {
  const sections = PLAN_SECTIONS.map((s) => {
    const x = a.sections?.[s.key] ?? '';
    const y = b.sections?.[s.key] ?? '';
    const state = x === y ? 'unchanged' : !x.trim() ? 'added' : !y.trim() ? 'removed' : 'changed';
    return { key: s.key, label: s.label, state, lines: state === 'unchanged' ? [] : diffLines(x, y) };
  });
  const keyed = <T extends { key: string }>(xs: T[] = [], ys: T[] = []) => {
    const ax = new Map(xs.map((o) => [o.key, o]));
    const by = new Map(ys.map((o) => [o.key, o]));
    return [
      ...ys.filter((o) => !ax.has(o.key)).map((o) => ({ key: o.key, state: 'added' as const, after: o })),
      ...xs.filter((o) => !by.has(o.key)).map((o) => ({ key: o.key, state: 'removed' as const, before: o })),
      ...ys.filter((o) => ax.has(o.key) && contentHash(ax.get(o.key)) !== contentHash(o)).map((o) => ({ key: o.key, state: 'changed' as const, before: ax.get(o.key), after: o })),
    ];
  };
  const da = new Set(a.departments ?? []);
  const db = new Set(b.departments ?? []);
  return {
    sections,
    objectives: keyed(a.objectives, b.objectives),
    milestones: keyed(a.milestones, b.milestones),
    departments: { added: [...db].filter((d) => !da.has(d)), removed: [...da].filter((d) => !db.has(d)) },
    changed: sections.filter((s) => s.state !== 'unchanged').length,
  };
}

export async function planDiff(ctx: Ctx, engagementId: string, from: number, to: number) {
  const { m } = await profileScope(ctx, ctx.db, engagementId);
  if (from === to) throw invalid('Choose two different versions to compare.');
  const rows = await many<PlanRow>(ctx.db, `select version, sections, objectives, milestones, departments from ops.business_plan_versions where organization_id=$1 and engagement_id=$2 and version = any($3::int[])`, [m.organizationId, engagementId, [from, to]]);
  const a = rows.find((r) => r.version === from);
  const b = rows.find((r) => r.version === to);
  if (!a || !b) throw notFound('plan version');
  return { from, to, ...diffPlans(a, b) };
}
