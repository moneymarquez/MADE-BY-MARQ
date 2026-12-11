import type { Db, Queryable } from './db';
import { many, one, tx } from './db';
import type { Ctx } from './context';
import { requireOwnerStepUp } from './authz';
import { audit } from './audit';
import { conflict, denied, invalid, notFound } from './errors';
import { projectScope } from './delivery';
import { enqueue } from './outbox';
import { inSeq, recordEvent } from './war-room';
import { randomUUID } from 'node:crypto';

// Client Growth Manager: Monitor & Improve (master brief §8; run 2 WS-B).
//
// The Growth Manager is a persistent identity (agent_identities +
// growth_managers, created at activation) with scoped memory records that
// REFERENCE the client's records or hold a person's note, each with its
// provenance. It is not a running model. Monitoring is a set of
// deterministic checks on the existing outbox worker:
//   real-time  every 10 minutes: new delivery failures, failed integrations, new lead readings
//   hourly     system health per area against thresholds; rule opportunities
//   daily      anomalies: overdue and blocked work, delivery failure spikes, lead drops
//   weekly     strategy check: progress, lead trajectory against target, cost per lead
//   monthly    report for the previous month (recorded as a finding and a memory record)
// Checks record findings and rule-based improvement opportunities, and write
// War Room notes; they never call a model. Agent work happens only through a
// War Room assignment and academy.runAgentTask. Checks run only within the
// contracted scope: an active project or an active service plan, and never
// for an area the client's growth scope marks "not applicable".

export const MEMORY_CATEGORIES = ['business', 'goals', 'approved_designs', 'performance', 'feedback', 'experiments', 'budget', 'agreement'] as const;
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];
const MEMORY_LABEL: Record<MemoryCategory, string> = {
  business: 'Business', goals: 'Goals', approved_designs: 'Approved designs', performance: 'Performance', feedback: 'Feedback', experiments: 'Experiments', budget: 'Budget', agreement: 'Agreement',
};
export const CADENCES = ['realtime', 'hourly', 'daily', 'weekly', 'monthly'] as const;
export type Cadence = (typeof CADENCES)[number];
const CADENCE_TEXT: Record<Cadence, string> = {
  realtime: 'Every 10 minutes: new delivery failures, failed integrations and new lead readings',
  hourly: 'Hourly: system health against thresholds',
  daily: 'Daily: anomalies (overdue or blocked work, failure spikes, lead drops)',
  weekly: 'Weekly: strategy check (progress, lead trajectory, cost per lead)',
  monthly: 'Monthly: report for the previous month',
};
export const AREAS = ['website', 'marketing', 'seo', 'automation', 'crm'] as const;
type Area = (typeof AREAS)[number] | 'leads' | 'delivery' | 'report' | 'other';
const AREA_LABEL: Record<string, string> = { website: 'Website', marketing: 'Marketing', seo: 'SEO', automation: 'Automation', crm: 'CRM and client communication', leads: 'Leads', delivery: 'Delivery', report: 'Report', other: 'Other' };
const AREA_DIMENSION: Record<string, string> = { website: 'website_ux', marketing: 'marketing_search', seo: 'marketing_search', automation: 'operations', crm: 'operations', leads: 'acquisition' };
const AREA_DEPARTMENT: Record<string, string | null> = { website: 'design', marketing: 'marketing', seo: 'seo', automation: 'automation', crm: 'backend', leads: 'marketing', delivery: null, other: null };
export const CHANGE_KINDS = ['routine', 'spend', 'strategy', 'sensitive'] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

const monthKey = (d: Date) => d.toISOString().slice(0, 7);
const na = (reason: string, ownerStep?: string) => ({ available: false as const, reason, ownerStep: ownerStep ?? null });

// ── Scope ───────────────────────────────────────────────────────────────
interface ProjectRef { id: string; organization_id: string; client_id: string; engagement_id: string; status: string }

async function contractScope(q: Queryable, p: ProjectRef) {
  const [scopes, plan] = await inSeq([
    () => many<{ dimension: string; applicable: boolean; reason: string | null }>(q, `select dimension, applicable, reason from ops.growth_scopes where organization_id=$1 and client_id=$2`, [p.organization_id, p.client_id]),
    () => one<{ status: string; cadence: string }>(q, `select status, cadence from ops.service_plans where organization_id=$1 and project_id=$2 order by created_at desc limit 1`, [p.organization_id, p.id]),
  ]);
  const off = new Map(scopes.filter((s) => !s.applicable).map((s) => [s.dimension, s.reason]));
  const building = p.status === 'active' || p.status === 'paused';
  const ongoing = plan?.status === 'active';
  return {
    active: building || ongoing,
    basis: building ? `Project ${p.status}` : ongoing ? `Active ${plan!.cadence} service plan` : null,
    reason: building || ongoing ? null : 'The project is closed and there is no active service plan, so no ongoing monitoring is contracted.',
    outOfScope: (area: string) => {
      const dim = AREA_DIMENSION[area];
      return dim && off.has(dim) ? (off.get(dim) || 'Marked not applicable in the client’s growth scope.') : null;
    },
    servicePlan: plan ? { status: plan.status, cadence: plan.cadence } : null,
  };
}

// ── Signals ─────────────────────────────────────────────────────────────
type HealthState = 'ok' | 'warning' | 'critical' | 'not_available' | 'out_of_scope';
interface Health { key: string; label: string; state: HealthState; detail: string; signals: string[]; ownerStep: string | null }

function areaOfFamily(family: string | null): (typeof AREAS)[number] {
  const f = (family ?? '').toLowerCase();
  if (/^(website|site|hosting|web)/.test(f)) return 'website';
  if (/^(marketing|ads|social|campaign)/.test(f)) return 'marketing';
  if (/^(seo|local|search|listing)/.test(f)) return 'seo';
  if (/^(crm|receptionist|messaging|inbox|chat)/.test(f)) return 'crm';
  return 'automation';
}

async function installations(q: Queryable, p: ProjectRef) {
  return many<{ id: string; name: string; family_key: string | null; status: string; last_error: string | null; updated_at: Date; last_health_at: Date | null }>(q,
    `select i.id, m.name, m.family_key, i.status, i.last_error, i.updated_at, i.last_health_at
       from ops.client_module_installations i join ops.automation_module_versions v on v.id=i.module_version_id join ops.automation_modules m on m.id=v.module_id
      where i.organization_id=$1 and i.client_id=$2 and (i.project_id is null or i.project_id=$3) and i.status <> 'retired' order by m.name`, [p.organization_id, p.client_id, p.id]);
}

async function deliveryFailures(q: Queryable, p: ProjectRef, since: Date) {
  return many<{ id: string; kind: string; last_error: string | null; at: Date }>(q,
    `select d.id, d.kind, d.last_error, coalesce(d.queued_at, d.created_at) as at from ops.deliveries d
      where d.organization_id=$1 and d.client_id=$2 and d.status='failed' and coalesce(d.queued_at, d.created_at) >= $3 order by at desc limit 50`, [p.organization_id, p.client_id, since]);
}

async function healthOf(q: Queryable, p: ProjectRef, now: Date, scope: Awaited<ReturnType<typeof contractScope>>): Promise<Health[]> {
  const week = new Date(now.getTime() - 7 * 86400_000);
  const [inst, failures, issues, deadJobs] = await inSeq([
    () => installations(q, p),
    () => deliveryFailures(q, p, week),
    () => many<{ title: string; severity: string }>(q, `select i.title, i.severity from ops.service_issues i join ops.service_plans s on s.id=i.service_plan_id where i.organization_id=$1 and s.project_id=$2 and i.status='open'`, [p.organization_id, p.id]),
    () => one<{ n: number }>(q, `select count(*)::int n from ops.outbox_jobs j join ops.deliveries d on d.id::text = j.payload->>'deliveryId'
        where j.organization_id=$1 and d.client_id=$2 and j.status='dead' and j.created_at >= $3`, [p.organization_id, p.client_id, week]),
  ]);
  const out: Health[] = [];
  for (const area of AREAS) {
    const label = AREA_LABEL[area];
    const why = scope.outOfScope(area);
    if (why) { out.push({ key: area, label, state: 'out_of_scope', detail: `Outside the contracted scope: ${why}`, signals: [], ownerStep: null }); continue; }
    const mine = inst.filter((x) => areaOfFamily(x.family_key) === area);
    const signals = mine.map((x) => `${x.name}: ${x.status.replace(/_/g, ' ')}${x.last_error ? ` (${x.last_error.slice(0, 120)})` : ''}`);
    let state: HealthState = 'ok';
    if (mine.some((x) => x.status === 'failed')) state = 'critical';
    else if (mine.some((x) => x.status === 'paused')) state = 'warning';
    if (area === 'crm') {
      if (failures.length) signals.push(`${failures.length} failed client deliver${failures.length === 1 ? 'y' : 'ies'} in the last 7 days`);
      if (deadJobs?.n) signals.push(`${deadJobs.n} dead-lettered send job(s) in the last 7 days`);
      for (const i of issues) signals.push(`Open service issue (${i.severity}): ${i.title}`);
      if (failures.length >= 3 || issues.some((i) => i.severity === 'high')) state = 'critical';
      else if ((failures.length || issues.length || deadJobs?.n) && state === 'ok') state = 'warning';
      out.push({ key: area, label, state, detail: signals.length ? (state === 'ok' ? 'No failures or open issues.' : `${signals.length} signal(s) need attention.`) : 'No delivery failures and no open service issues in the last 7 days.', signals, ownerStep: null });
      continue;
    }
    if (!mine.length) {
      const step: Record<string, string> = {
        website: 'No uptime or performance monitor is connected for this client. Install a website module in Catalog → Modules to track it.',
        marketing: 'No ad account or marketing module is connected for this client. Connect one in Catalog → Modules once the client grants access.',
        seo: 'Search Console and Business Profile are not connected for this client. Connect them in Catalog → Modules once the client grants access.',
        automation: 'No automation modules are installed for this client.',
      };
      out.push({ key: area, label, state: 'not_available', detail: 'Not measured.', signals: [], ownerStep: step[area] });
      continue;
    }
    const live = mine.filter((x) => x.status === 'live').length;
    out.push({ key: area, label, state, detail: state === 'ok' ? `${live} of ${mine.length} module(s) live; none failed or paused.` : state === 'critical' ? 'A module failed.' : 'A module is paused.', signals, ownerStep: null });
  }
  return out;
}

interface LeadPoint { month: string; leads: number | null; spendMinor: number | null; cplMinor: number | null }
async function leadsOf(q: Queryable, p: ProjectRef, now: Date) {
  const metric = await one<{ id: string; label: string; unit: string; source: string; baseline_value: string; baseline_on: string; target_value: string; target_on: string | null }>(q,
    `select id, label, unit, source, baseline_value::text, baseline_on::text, target_value::text, target_on::text from ops.growth_metrics
      where organization_id=$1 and client_id=$2 and dimension='acquisition' and archived_at is null and label ~* 'lead'
      order by (label ~* 'qualified') desc, created_at limit 1`, [p.organization_id, p.client_id]);
  if (!metric) return { ...na('No qualified-leads metric is recorded for this client, so leads and cost per lead are not measured.', 'Add an acquisition metric named “Qualified leads” in Analytics → Client growth and record monthly readings with their evidence.'), points: [] as LeadPoint[] };
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1));
  const [readings, spend] = await inSeq([
    () => many<{ month: string; value: string; measured_on: string }>(q,
      `select distinct on (to_char(measured_on, 'YYYY-MM')) to_char(measured_on, 'YYYY-MM') as month, value::text, measured_on::text from ops.growth_readings
        where metric_id=$1 and measured_on >= $2 order by to_char(measured_on, 'YYYY-MM'), measured_on desc`, [metric.id, from]),
    () => many<{ month: string; amount: string }>(q,
      `select to_char(incurred_on, 'YYYY-MM') as month, sum(amount_minor)::text amount from ops.expenses
        where organization_id=$1 and client_id=$2 and allocation='client' and category='advertising' and voided_at is null and incurred_on >= $3 group by 1`, [p.organization_id, p.client_id, from]),
  ]);
  const months = [...new Set([...readings.map((r) => r.month), ...spend.map((s) => s.month)])].sort();
  const points: LeadPoint[] = months.map((month) => {
    const r = readings.find((x) => x.month === month);
    const s = spend.find((x) => x.month === month);
    const leads = r ? Number(r.value) : null;
    const spendMinor = s ? Number(s.amount) : null;
    return { month, leads, spendMinor, cplMinor: leads && spendMinor != null && leads > 0 ? Math.round(spendMinor / leads) : null };
  });
  return {
    available: readings.length > 0, reason: readings.length ? null : 'The qualified-leads metric has no readings yet.', ownerStep: readings.length ? null : 'Record a monthly reading with its evidence in Analytics → Client growth.',
    metric: { id: metric.id, label: metric.label, unit: metric.unit, source: metric.source, baseline: Number(metric.baseline_value), baselineOn: metric.baseline_on, target: Number(metric.target_value), targetOn: metric.target_on },
    cpl: spend.length ? { available: true, reason: null } : { available: false, reason: 'No advertising spend is recorded for this client (Analytics → Expenses, allocated to the client), so cost per lead is not measured.' },
    points,
  };
}

// ── Memory ──────────────────────────────────────────────────────────────
/** The activation references become memory records (idempotent). */
export async function seedGrowthMemory(q: Queryable, orgId: string, projectId: string) {
  await q.query(`insert into ops.growth_memory (organization_id, growth_manager_id, project_id, category, title, ref_type, ref_id, source, dedupe_key)
    select g.organization_id, g.id, g.project_id,
           case r.key when 'proposal' then 'agreement' when 'agreement' then 'agreement' when 'scaling_plan' then 'goals' else 'business' end,
           case r.key when 'proposal' then 'Accepted proposal' when 'agreement' then 'Signed agreement' when 'business_plan' then 'Business plan'
                      when 'scaling_plan' then 'Scaling plan' when 'questionnaire' then 'Questionnaire answers' else r.key end,
           case r.key when 'proposal' then 'proposal_version' when 'agreement' then 'agreement_version' when 'business_plan' then 'business_plan_version'
                      when 'scaling_plan' then 'plan_version' when 'questionnaire' then 'questionnaire_submission' else 'record' end,
           r.value::uuid, 'activation', 'gm:' || g.id || ':activation:' || r.key
      from ops.growth_managers g, jsonb_each_text(g.memory_refs) r
     where g.organization_id=$1 and g.project_id=$2 and r.value ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    on conflict do nothing`, [orgId, projectId]);
}

const REF_CHECK: Record<string, string> = {
  artifact: `select 1 from ops.artifacts where id=$1 and organization_id=$2 and project_id=$3`,
  task: `select 1 from ops.tasks where id=$1 and organization_id=$2 and project_id=$3`,
  plan_version: `select 1 from ops.plan_versions where id=$1 and organization_id=$2 and project_id=$3`,
  growth_metric: `select 1 from ops.growth_metrics g join ops.projects p on p.client_id=g.client_id where g.id=$1 and g.organization_id=$2 and p.id=$3`,
  proposal_version: `select 1 from ops.proposal_versions v join ops.projects p on p.engagement_id=v.engagement_id where v.id=$1 and v.organization_id=$2 and p.id=$3`,
  agreement_version: `select 1 from ops.agreement_versions v join ops.projects p on p.engagement_id=v.engagement_id where v.id=$1 and v.organization_id=$2 and p.id=$3`,
};
export const MEMORY_REF_TYPES = Object.keys(REF_CHECK) as [string, ...string[]];

async function managerOf(q: Queryable, orgId: string, projectId: string) {
  return one<{ id: string; agent_id: string; name: string; status: string; current_focus: string | null; last_review_at: Date | null; war_room_thread_id: string | null; created_at: Date; reviewer: string | null }>(q,
    `select g.id, g.agent_id, a.name, a.status, g.current_focus, g.last_review_at, g.war_room_thread_id, g.created_at,
            (select coalesce(mm.display_name, mm.email) from ops.growth_memory gm join ops.memberships mm on mm.id=gm.recorded_by
              where gm.growth_manager_id=g.id and gm.dedupe_key like 'review:%' order by gm.created_at desc limit 1) as reviewer
       from ops.growth_managers g join ops.agent_identities a on a.id=g.agent_id where g.organization_id=$1 and g.project_id=$2`, [orgId, projectId]);
}

async function editor(ctx: Ctx, projectId: string, action: string, q: Queryable = ctx.db) {
  const { p, m } = await projectScope(q as never, ctx, projectId);
  if (m.role !== 'owner' && m.role !== 'manager') {
    await audit(ctx.db, ctx, { action, subjectType: 'project', subjectId: projectId, outcome: 'denied', metadata: { role: m.role } });
    throw denied('Owners and managers keep the Growth Manager’s records.');
  }
  return { p: p as ProjectRef, m };
}

export async function addMemory(ctx: Ctx, projectId: string, i: { category: MemoryCategory; title: string; note?: string | null; refType?: string | null; refId?: string | null }) {
  return tx(ctx.db, async (c) => {
    const { m } = await editor(ctx, projectId, 'growth.memory_add', c);
    const gm = await managerOf(c, m.organizationId, projectId);
    if (!gm) throw conflict('no_growth_manager', 'The Growth Manager is created when the owner activates the project.');
    if ((i.refType && !i.refId) || (!i.refType && i.refId)) throw invalid('A reference needs both its type and its id.');
    if (!i.note?.trim() && !i.refId) throw invalid('Write a note or reference a record.');
    if (i.refType && !(await one(c, REF_CHECK[i.refType], [i.refId, m.organizationId, projectId]))) throw notFound('record');
    const r = (await one<{ id: string }>(c, `insert into ops.growth_memory (organization_id, growth_manager_id, project_id, category, title, note, ref_type, ref_id, source, recorded_by, dedupe_key)
        values ($1,$2,$3,$4,$5,$6,$7,$8,'person',$9,$10) returning id`,
      [m.organizationId, gm.id, projectId, i.category, i.title.trim(), i.note?.trim() || null, i.refType ?? null, i.refId ?? null, m.id, `person:${randomUUID()}`]))!;
    await audit(c, ctx, { action: 'growth.memory_add', subjectType: 'growth_memory', subjectId: r.id, outcome: 'succeeded', scope: { project_id: projectId }, metadata: { category: i.category, ref: i.refType ?? null } });
    return r;
  });
}

export async function supersedeMemory(ctx: Ctx, id: string) {
  const row = await one<{ project_id: string; organization_id: string; superseded_at: Date | null }>(ctx.db, `select project_id, organization_id, superseded_at from ops.growth_memory where id=$1`, [id]);
  if (!row) throw notFound('memory record');
  const { m } = await editor(ctx, row.project_id, 'growth.memory_supersede');
  if (row.organization_id !== m.organizationId) throw notFound('memory record');
  if (row.superseded_at) throw conflict('superseded', 'This record was already retired.');
  await ctx.db.query(`update ops.growth_memory set superseded_at=now() where id=$1 and superseded_at is null`, [id]);
  await audit(ctx.db, ctx, { action: 'growth.memory_supersede', subjectType: 'growth_memory', subjectId: id, outcome: 'succeeded' });
  return { ok: true };
}

/** A person's review: sets the last review time and the current focus. */
export async function recordReview(ctx: Ctx, projectId: string, i: { focus: string; note?: string | null }) {
  return tx(ctx.db, async (c) => {
    const { m } = await editor(ctx, projectId, 'growth.review', c);
    const gm = await managerOf(c, m.organizationId, projectId);
    if (!gm) throw conflict('no_growth_manager', 'The Growth Manager is created when the owner activates the project.');
    await c.query(`update ops.growth_managers set current_focus=$2, last_review_at=$3 where id=$1`, [gm.id, i.focus.trim(), ctx.now()]);
    await c.query(`insert into ops.growth_memory (organization_id, growth_manager_id, project_id, category, title, note, source, recorded_by, dedupe_key) values ($1,$2,$3,'performance',$4,$5,'person',$6,$7)`,
      [m.organizationId, gm.id, projectId, `Review: ${i.focus.trim()}`.slice(0, 200), i.note?.trim() || i.focus.trim(), m.id, `review:${randomUUID()}`]);
    await audit(c, ctx, { action: 'growth.review', subjectType: 'growth_manager', subjectId: gm.id, outcome: 'succeeded', scope: { project_id: projectId } });
    return { ok: true };
  });
}

// ── Opportunities ───────────────────────────────────────────────────────
export async function createOpportunity(ctx: Ctx, projectId: string, i: { area: Area; title: string; detail?: string | null; changeKind: ChangeKind }) {
  return tx(ctx.db, async (c) => {
    const { m } = await projectScope(c, ctx, projectId);
    const r = (await one<{ id: string }>(c, `insert into ops.growth_opportunities (organization_id, project_id, source, area, title, detail, change_kind, created_by, dedupe_key)
        values ($1,$2,'person',$3,$4,$5,$6,$7,$8) returning id`, [m.organizationId, projectId, i.area, i.title.trim(), i.detail?.trim() || null, i.changeKind, m.id, `person:${randomUUID()}`]))!;
    await recordEvent(c, m.organizationId, projectId, { kind: 'opportunity', body: `Improvement opportunity proposed: “${i.title.trim()}” (${AREA_LABEL[i.area] ?? i.area}, ${i.changeKind === 'routine' ? 'routine' : `${i.changeKind}: needs the owner’s approval`}).`, detail: { opportunity_id: r.id } });
    await audit(c, ctx, { action: 'growth.opportunity_create', subjectType: 'growth_opportunity', subjectId: r.id, outcome: 'succeeded', metadata: { area: i.area, change_kind: i.changeKind } });
    return r;
  });
}

const NEXT: Record<string, string[]> = { open: ['approved', 'rejected', 'dismissed'], approved: ['done'] };

/** Spend, strategy and sensitive changes are decided by the owner with a
 *  fresh step-up; routine ones by an owner or manager. Approval creates
 *  the work as a task (no agent runs from here). */
export async function decideOpportunity(ctx: Ctx, id: string, i: { decision: 'approved' | 'rejected' | 'dismissed' | 'done'; note?: string | null; expectedVersion: number }) {
  return tx(ctx.db, async (c) => {
    const o = await one<{ id: string; project_id: string; organization_id: string; status: string; change_kind: string; area: string; title: string; detail: string | null; version: number }>(c,
      `select * from ops.growth_opportunities where id=$1 for update`, [id]);
    if (!o) throw notFound('opportunity');
    const { p, m } = await editor(ctx, o.project_id, 'growth.opportunity_decide', c);
    if (o.organization_id !== m.organizationId) throw notFound('opportunity');
    if (o.version !== i.expectedVersion) throw conflict('stale', 'This opportunity changed; reload and try again.', { current: o.version });
    if (!(NEXT[o.status] ?? []).includes(i.decision)) throw conflict('invalid_transition', `An opportunity that is ${o.status} cannot be marked ${i.decision}.`);
    if (o.change_kind !== 'routine' && (i.decision === 'approved' || i.decision === 'rejected')) await requireOwnerStepUp(ctx, c, 'growth.opportunity_decide');
    let taskId: string | null = null;
    if (i.decision === 'approved') {
      taskId = (await one<{ id: string }>(c, `insert into ops.tasks (organization_id, client_id, project_id, title, description, origin, origin_ref, department, created_by)
          values ($1,$2,$3,$4,$5,'manual',$6,$7,$8) returning id`,
        [m.organizationId, p.client_id, o.project_id, o.title.slice(0, 300), `${o.detail ?? ''}\n\nApproved improvement opportunity from Monitor & Improve.${i.note?.trim() ? ` Note: ${i.note.trim()}` : ''}`.trim(), `growth:${o.id}`, AREA_DEPARTMENT[o.area] ?? null, m.id]))!.id;
    }
    await c.query(`update ops.growth_opportunities set status=$2, decided_by=$3, decided_at=now(), decision_note=$4, task_id=coalesce($5, task_id), version=version+1, updated_at=now() where id=$1`,
      [o.id, i.decision, m.id, i.note?.trim() || null, taskId]);
    await recordEvent(c, m.organizationId, o.project_id, { kind: 'opportunity', taskId, body: `Opportunity “${o.title}” ${i.decision}${taskId ? '; a task was created for it' : ''}.`, detail: { opportunity_id: o.id, decision: i.decision } });
    await audit(c, ctx, { action: 'growth.opportunity_decide', subjectType: 'growth_opportunity', subjectId: o.id, outcome: 'succeeded', metadata: { decision: i.decision, change_kind: o.change_kind } });
    return { ok: true, taskId, version: o.version + 1 };
  });
}

/** A rule-created opportunity, once per dedupe key. */
async function ruleOpportunity(q: Queryable, p: ProjectRef, r: { rule: string; key: string; area: Area; title: string; detail: string; changeKind: ChangeKind; findingId: string | null }) {
  const row = await one<{ id: string }>(q, `insert into ops.growth_opportunities (organization_id, project_id, source, rule_key, finding_id, area, title, detail, change_kind, dedupe_key)
      values ($1,$2,'rule',$3,$4,$5,$6,$7,$8,$9) on conflict (organization_id, dedupe_key) do nothing returning id`,
    [p.organization_id, p.id, r.rule, r.findingId, r.area, r.title.slice(0, 300), r.detail.slice(0, 4000), r.changeKind, `rule:${p.id}:${r.key}`]);
  if (row) await recordEvent(q, p.organization_id, p.id, { kind: 'opportunity', body: `Improvement opportunity from the ${r.rule} rule: “${r.title}”${r.changeKind === 'routine' ? '' : ' (needs the owner’s approval)'}.`, detail: { opportunity_id: row.id } });
  return row?.id ?? null;
}

// ── Dashboard ───────────────────────────────────────────────────────────
export async function growthDashboard(ctx: Ctx, projectId: string) {
  const { p, m } = await projectScope(ctx.db, ctx, projectId);
  const proj = p as ProjectRef;
  const gm = await managerOf(ctx.db, m.organizationId, projectId);
  const now = ctx.now();
  const scope = await contractScope(ctx.db, proj);
  const [memory, health, leads, opps, runs, findings, coordination] = await Promise.all([
    gm ? many<{ id: string; category: MemoryCategory; title: string; note: string | null; ref_type: string | null; ref_id: string | null; source: string; recorded_by: string | null; created_at: Date }>(ctx.db,
      `select g.id, g.category, g.title, g.note, g.ref_type, g.ref_id, g.source, coalesce(mm.display_name, mm.email) as recorded_by, g.created_at
         from ops.growth_memory g left join ops.memberships mm on mm.id=g.recorded_by
        where g.organization_id=$1 and g.project_id=$2 and g.superseded_at is null order by g.created_at desc limit 200`, [m.organizationId, projectId]) : Promise.resolve([]),
    healthOf(ctx.db, proj, now, scope),
    leadsOf(ctx.db, proj, now),
    many<{ id: string; source: string; rule_key: string | null; area: string; title: string; detail: string | null; change_kind: string; status: string; task_id: string | null; decided_at: Date | null; decision_note: string | null; decided_by: string | null; version: number; created_at: Date }>(ctx.db,
      `select o.id, o.source, o.rule_key, o.area, o.title, o.detail, o.change_kind, o.status, o.task_id, o.decided_at, o.decision_note, coalesce(mm.display_name, mm.email) as decided_by, o.version, o.created_at
         from ops.growth_opportunities o left join ops.memberships mm on mm.id=o.decided_by
        where o.organization_id=$1 and o.project_id=$2 order by (o.status in ('open','approved')) desc, o.created_at desc limit 100`, [m.organizationId, projectId]),
    many<{ cadence: Cadence; period_key: string; ran_at: Date; findings: number; skipped: string[] }>(ctx.db,
      `select distinct on (cadence) cadence, period_key, ran_at, findings, skipped from ops.growth_check_runs where organization_id=$1 and project_id=$2 order by cadence, ran_at desc`, [m.organizationId, projectId]),
    many<{ id: string; area: string; severity: string; title: string; detail: string | null; created_at: Date; cadence: string }>(ctx.db,
      `select f.id, f.area, f.severity, f.title, f.detail, f.created_at, r.cadence from ops.growth_findings f join ops.growth_check_runs r on r.id=f.check_run_id
        where f.organization_id=$1 and f.project_id=$2 order by f.created_at desc limit 20`, [m.organizationId, projectId]),
    many<{ id: string; kind: string; body: string; created_at: Date }>(ctx.db,
      `select e.id, e.kind, coalesce(x.body, '') as body, e.created_at from ops.war_room_events e left join ops.ai_messages x on x.id=e.message_id
        where e.organization_id=$1 and e.project_id=$2 order by e.created_at desc limit 8`, [m.organizationId, projectId]),
  ]);
  const weekly = runs.find((r) => r.cadence === 'weekly');
  return {
    manager: gm ? { agentId: gm.agent_id, name: gm.name, status: gm.status, createdAt: gm.created_at, runningModel: false, warRoomThreadId: gm.war_room_thread_id } : null,
    scope: { active: scope.active, basis: scope.basis, reason: scope.reason, servicePlan: scope.servicePlan },
    lastReview: gm?.last_review_at ? { available: true, at: gm.last_review_at, by: gm.reviewer } : na('No review recorded yet. An owner or manager records one here with the current focus.'),
    currentFocus: gm?.current_focus ? { available: true, text: gm.current_focus } : na('No focus recorded yet.'),
    lastStrategyCheck: weekly ? { available: true, at: weekly.ran_at, findings: weekly.findings } : na('The weekly strategy check has not run yet. It runs on the worker once a week.'),
    memory: MEMORY_CATEGORIES.map((k) => ({ key: k, label: MEMORY_LABEL[k], items: memory.filter((x) => x.category === k).map((x) => ({ id: x.id, title: x.title, note: x.note, refType: x.ref_type, refId: x.ref_id, source: x.source, recordedBy: x.recorded_by, at: x.created_at })) })),
    leads,
    health,
    opportunities: opps.map((o) => ({ id: o.id, source: o.source, rule: o.rule_key, area: o.area, areaLabel: AREA_LABEL[o.area] ?? o.area, title: o.title, detail: o.detail, changeKind: o.change_kind,
      needsOwner: o.change_kind !== 'routine', status: o.status, taskId: o.task_id, decidedAt: o.decided_at, decidedBy: o.decided_by, decisionNote: o.decision_note, version: o.version, createdAt: o.created_at })),
    checks: CADENCES.map((c) => { const r = runs.find((x) => x.cadence === c); return { cadence: c, text: CADENCE_TEXT[c], lastRunAt: r?.ran_at ?? null, period: r?.period_key ?? null, findings: r?.findings ?? null, skipped: r?.skipped ?? [] }; }),
    findings,
    coordination,
    canEdit: m.role === 'owner' || m.role === 'manager',
    isOwner: m.role === 'owner',
    memoryRefTypes: MEMORY_REF_TYPES,
  };
}

// ── Scheduled checks ────────────────────────────────────────────────────
function isoWeek(d: Date) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear();
  const w = Math.ceil(((t.getTime() - Date.UTC(y, 0, 1)) / 86400_000 + 1) / 7);
  return `${y}-W${String(w).padStart(2, '0')}`;
}

export function periodKeys(now: Date): Record<Cadence, string> {
  const iso = now.toISOString();
  const tenMin = `${iso.slice(0, 15)}0`;
  const prevMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return { realtime: tenMin, hourly: iso.slice(0, 13), daily: iso.slice(0, 10), weekly: isoWeek(now), monthly: monthKey(prevMonth) };
}

/** Called from the worker's periodic tick: one job per cadence and period
 *  for each organization with a Growth Manager. Dedupe keys keep several
 *  workers from doubling them. */
export async function enqueueGrowthChecks(db: Db, now = new Date()) {
  const orgs = await many<{ organization_id: string }>(db, `select distinct organization_id from ops.growth_managers`);
  const keys = periodKeys(now);
  for (const o of orgs) {
    for (const c of CADENCES) {
      await enqueue(db, { organizationId: o.organization_id, kind: 'growth.check', dedupeKey: `growth.check:${c}:${keys[c]}`, payload: { cadence: c, period: keys[c] }, correlationId: `growth:${c}:${keys[c]}`, maxAttempts: 3 });
    }
  }
}

interface Finding { area: Area; key: string; severity: 'info' | 'warning' | 'critical'; title: string; detail?: string; evidence?: Record<string, unknown>; opportunity?: { rule: string; key: string; area: Area; title: string; detail: string; changeKind: ChangeKind } }

/** Runs one cadence for every Growth Manager project of the organization.
 *  Idempotent per (project, cadence, period). Deterministic; no model. */
export async function runGrowthChecks(db: Db, orgId: string, cadence: Cadence, period: string, now = new Date()) {
  const projects = await many<ProjectRef>(db, `select p.id, p.organization_id, p.client_id, p.engagement_id, p.status from ops.projects p join ops.growth_managers g on g.project_id=p.id where p.organization_id=$1`, [orgId]);
  const out: Array<{ projectId: string; findings: number; skipped: string[]; ran: boolean }> = [];
  for (const p of projects) {
    out.push(await tx(db, async (c) => {
      const run = await one<{ id: string }>(c, `insert into ops.growth_check_runs (organization_id, project_id, cadence, period_key, ran_at) values ($1,$2,$3,$4,$5)
          on conflict (organization_id, project_id, cadence, period_key) do nothing returning id`, [orgId, p.id, cadence, period, now]);
      if (!run) return { projectId: p.id, findings: 0, skipped: [], ran: false };
      const scope = await contractScope(c, p);
      if (!scope.active) {
        await c.query(`update ops.growth_check_runs set skipped=$2 where id=$1`, [run.id, JSON.stringify(['no_active_contract'])]);
        return { projectId: p.id, findings: 0, skipped: ['no_active_contract'], ran: true };
      }
      const skipped = [...AREAS, 'leads'].filter((a) => scope.outOfScope(a)).map((a) => `out_of_scope:${a}`);
      const found = await CHECKS[cadence](c, p, now, scope, period);
      const kept = found.filter((f) => !scope.outOfScope(f.area));
      let n = 0;
      for (const f of kept) {
        const row = await one<{ id: string }>(c, `insert into ops.growth_findings (organization_id, project_id, check_run_id, area, check_key, severity, title, detail, evidence) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
            on conflict (check_run_id, check_key) do nothing returning id`, [orgId, p.id, run.id, f.area, f.key, f.severity, f.title.slice(0, 300), f.detail?.slice(0, 4000) ?? null, JSON.stringify(f.evidence ?? {})]);
        if (!row) continue;
        n++;
        if (f.severity !== 'info' || cadence === 'weekly' || cadence === 'monthly') {
          await recordEvent(c, orgId, p.id, { kind: 'finding', body: `${cadence === 'realtime' ? 'Real-time' : cadence[0].toUpperCase() + cadence.slice(1)} check: ${f.title}`, detail: { finding_id: row.id, severity: f.severity } });
        }
        if (f.opportunity) await ruleOpportunity(c, p, { ...f.opportunity, findingId: row.id });
        if (cadence === 'monthly' && f.area === 'report') {
          await c.query(`insert into ops.growth_memory (organization_id, growth_manager_id, project_id, category, title, note, ref_type, ref_id, source, dedupe_key)
              select $1, g.id, $2, 'performance', $3, $4, 'growth_finding', $5, 'check', $6 from ops.growth_managers g where g.project_id=$2 on conflict do nothing`,
            [orgId, p.id, `Monthly report ${period}`, f.detail ?? f.title, row.id, `report:${p.id}:${period}`]);
        }
      }
      await c.query(`update ops.growth_check_runs set findings=$2, skipped=$3 where id=$1`, [run.id, n, JSON.stringify(skipped)]);
      return { projectId: p.id, findings: n, skipped, ran: true };
    }));
  }
  return out;
}

type Check = (q: Queryable, p: ProjectRef, now: Date, scope: Awaited<ReturnType<typeof contractScope>>, period: string) => Promise<Finding[]>;

const CHECKS: Record<Cadence, Check> = {
  // Since the previous real-time sweep (or the last 10 minutes).
  async realtime(q, p, now) {
    const last = await one<{ ran_at: Date }>(q, `select ran_at from ops.growth_check_runs where project_id=$1 and cadence='realtime' and ran_at < $2 order by ran_at desc limit 1`, [p.id, now]);
    const since = last?.ran_at ?? new Date(now.getTime() - 10 * 60_000);
    const [fails, inst, readings] = await inSeq([
      () => deliveryFailures(q, p, since),
      () => installations(q, p),
      () => many<{ label: string; value: string; measured_on: string }>(q, `select m.label, r.value::text, r.measured_on::text from ops.growth_readings r join ops.growth_metrics m on m.id=r.metric_id
          where m.organization_id=$1 and m.client_id=$2 and m.dimension='acquisition' and r.created_at > $3`, [p.organization_id, p.client_id, since]),
    ]);
    const out: Finding[] = [];
    if (fails.length) out.push({ area: 'crm', key: 'delivery.failed', severity: fails.length >= 3 ? 'critical' : 'warning', title: `${fails.length} client deliver${fails.length === 1 ? 'y' : 'ies'} failed`, detail: fails.map((f) => `${f.kind}: ${f.last_error ?? 'no error recorded'}`).join('\n'), evidence: { deliveries: fails.map((f) => f.id) } });
    for (const i of inst.filter((x) => x.status === 'failed' && new Date(x.updated_at) > since)) {
      out.push({ area: areaOfFamily(i.family_key), key: `installation.failed.${i.id.slice(0, 8)}`, severity: 'critical', title: `${i.name} failed`, detail: i.last_error ?? undefined, evidence: { installation: i.id } });
    }
    if (readings.length) out.push({ area: 'leads', key: 'leads.recorded', severity: 'info', title: `New lead reading${readings.length > 1 ? 's' : ''} recorded`, detail: readings.map((r) => `${r.label}: ${r.value} (${r.measured_on})`).join('\n') });
    return out;
  },
  async hourly(q, p, now, scope) {
    const health = await healthOf(q, p, now, scope);
    const inst = await installations(q, p);
    const issues = await many<{ id: string; title: string; severity: string }>(q, `select i.id, i.title, i.severity from ops.service_issues i join ops.service_plans s on s.id=i.service_plan_id where i.organization_id=$1 and s.project_id=$2 and i.status='open'`, [p.organization_id, p.id]);
    const out: Finding[] = health.filter((h) => h.state === 'warning' || h.state === 'critical').map((h) => ({
      area: h.key as Area, key: `health.${h.key}`, severity: h.state as 'warning' | 'critical', title: `${h.label}: ${h.detail}`, detail: h.signals.join('\n'), evidence: { state: h.state },
    }));
    for (const i of inst.filter((x) => x.status === 'failed')) {
      out.push({ area: areaOfFamily(i.family_key), key: `fix.installation.${i.id.slice(0, 8)}`, severity: 'warning', title: `${i.name} needs a fix`, detail: i.last_error ?? undefined,
        opportunity: { rule: 'installation.failed', key: `installation.failed:${i.id}`, area: areaOfFamily(i.family_key), title: `Fix ${i.name}`, detail: `The module failed${i.last_error ? `: ${i.last_error}` : '.'} Re-test it after the fix.`, changeKind: 'routine' } });
    }
    for (const i of issues) {
      out.push({ area: 'crm', key: `issue.${i.id.slice(0, 8)}`, severity: i.severity === 'high' ? 'critical' : 'warning', title: `Open service issue: ${i.title}`,
        opportunity: { rule: 'service_issue.open', key: `service_issue:${i.id}`, area: 'crm', title: `Resolve: ${i.title}`, detail: `Open service issue (${i.severity} severity).`, changeKind: 'routine' } });
    }
    return out;
  },
  async daily(q, p, now) {
    const day = new Date(now.getTime() - 86400_000);
    const week = new Date(now.getTime() - 8 * 86400_000);
    const [tasks, recent, prior, readings] = await inSeq([
      () => one<{ overdue: number; blocked: number }>(q, `select count(*) filter (where due_at < $2 and status in ('todo','in_progress','blocked','in_review'))::int overdue, count(*) filter (where status='blocked')::int blocked from ops.tasks where project_id=$1`, [p.id, now]),
      () => deliveryFailures(q, p, day),
      () => deliveryFailures(q, p, week),
      () => many<{ value: string; measured_on: string }>(q, `select r.value::text, r.measured_on::text from ops.growth_readings r join ops.growth_metrics m on m.id=r.metric_id
          where m.organization_id=$1 and m.client_id=$2 and m.dimension='acquisition' and m.archived_at is null and m.label ~* 'lead' order by r.measured_on desc limit 2`, [p.organization_id, p.client_id]),
    ]);
    const out: Finding[] = [];
    if (tasks?.overdue) out.push({ area: 'delivery', key: 'tasks.overdue', severity: 'warning', title: `${tasks.overdue} open task(s) past their due date`, evidence: { overdue: tasks.overdue } });
    if (tasks?.blocked) out.push({ area: 'delivery', key: 'tasks.blocked', severity: 'info', title: `${tasks.blocked} task(s) blocked`, evidence: { blocked: tasks.blocked } });
    const priorDays = prior.length - recent.length;
    const avg = priorDays / 7;
    if (recent.length >= 2 && recent.length > 2 * avg) {
      out.push({ area: 'crm', key: 'delivery.spike', severity: 'warning', title: `Delivery failures spiked: ${recent.length} in the last day (7-day average ${avg.toFixed(1)})`,
        opportunity: { rule: 'delivery.failures', key: `delivery.failures:${now.toISOString().slice(0, 10)}`, area: 'crm', title: 'Check contact data and email delivery', detail: `${recent.length} deliveries failed in one day. Check addresses and the sending setup before anything is resent.`, changeKind: 'routine' } });
    }
    if (readings.length === 2) {
      const [latest, before] = readings.map((r) => Number(r.value));
      if (before > 0 && latest < before * 0.75) {
        out.push({ area: 'leads', key: 'leads.drop', severity: 'warning', title: `Qualified leads fell from ${before} to ${latest}`, evidence: { before, latest, on: readings[0].measured_on },
          opportunity: { rule: 'leads.drop', key: `leads.drop:${readings[0].measured_on}`, area: 'leads', title: 'Review acquisition after the drop in qualified leads', detail: `The latest reading (${latest}, ${readings[0].measured_on}) is more than 25% below the previous one (${before}). Review channels and the website’s lead capture before changing spend or strategy.`, changeKind: 'strategy' } });
      }
    }
    return out;
  },
  async weekly(q, p, now) {
    const week = new Date(now.getTime() - 7 * 86400_000);
    const [done, open, opps] = await inSeq([
      () => one<{ n: number }>(q, `select count(*)::int n from ops.war_room_events where project_id=$1 and kind='status_changed' and detail->>'to'='done' and created_at >= $2`, [p.id, week]),
      () => one<{ n: number }>(q, `select count(*)::int n from ops.tasks where project_id=$1 and status in ('todo','in_progress','blocked','in_review')`, [p.id]),
      () => one<{ n: number }>(q, `select count(*)::int n from ops.growth_opportunities where project_id=$1 and status='open'`, [p.id]),
    ]);
    const leads = await leadsOf(q, p, now);
    const out: Finding[] = [{ area: 'report', key: 'weekly.summary', severity: 'info', title: `Weekly strategy check: ${done?.n ?? 0} task(s) finished, ${open?.n ?? 0} open, ${opps?.n ?? 0} open opportunit${opps?.n === 1 ? 'y' : 'ies'}`,
      evidence: { done: done?.n ?? 0, open: open?.n ?? 0, opportunities: opps?.n ?? 0 } }];
    if ('metric' in leads && leads.metric && leads.points.length) {
      const last = [...leads.points].reverse().find((x) => x.leads != null);
      const mt = leads.metric;
      if (last && mt.targetOn) {
        const span = new Date(mt.targetOn).getTime() - new Date(mt.baselineOn).getTime();
        const at = new Date(`${last.month}-28T00:00:00Z`).getTime() - new Date(mt.baselineOn).getTime();
        if (span > 0 && at > 0) {
          const expected = mt.baseline + (mt.target - mt.baseline) * Math.min(1, at / span);
          const behind = mt.target > mt.baseline ? last.leads! < expected * 0.9 : last.leads! > expected * 1.1;
          if (behind) out.push({ area: 'leads', key: 'leads.behind_target', severity: 'warning', title: `${mt.label} behind the planned trajectory (${last.leads} in ${last.month}, about ${Math.round(expected)} expected)`,
            opportunity: { rule: 'leads.behind_target', key: `leads.behind_target:${last.month}`, area: 'leads', title: `Strategy review: ${mt.label} behind target`, detail: `Baseline ${mt.baseline} on ${mt.baselineOn}, target ${mt.target} by ${mt.targetOn}. ${last.month}: ${last.leads}. A change of strategy needs the owner’s approval.`, changeKind: 'strategy' } });
        }
      }
      const cpl = leads.points.filter((x) => x.cplMinor != null);
      if (cpl.length >= 2) {
        const [a, b] = cpl.slice(-2);
        if (b.cplMinor! > a.cplMinor! * 1.3) out.push({ area: 'marketing', key: 'cpl.rising', severity: 'warning', title: `Cost per lead rose from ${(a.cplMinor! / 100).toFixed(2)} to ${(b.cplMinor! / 100).toFixed(2)} USD (${b.month})`,
          opportunity: { rule: 'cpl.rising', key: `cpl.rising:${b.month}`, area: 'marketing', title: 'Review advertising spend: cost per lead rose', detail: `Cost per lead ${a.month}: ${(a.cplMinor! / 100).toFixed(2)} USD; ${b.month}: ${(b.cplMinor! / 100).toFixed(2)} USD. Any change of spend needs the owner’s approval.`, changeKind: 'spend' } });
      }
      const wasted = leads.points.find((x) => x.spendMinor && x.leads === 0);
      if (wasted) out.push({ area: 'marketing', key: 'spend.no_leads', severity: 'warning', title: `Advertising spend with no qualified leads in ${wasted.month}`,
        opportunity: { rule: 'spend.no_leads', key: `spend.no_leads:${wasted.month}`, area: 'marketing', title: `Pause or rework spend that produced no leads (${wasted.month})`, detail: `${(wasted.spendMinor! / 100).toFixed(2)} USD recorded, 0 qualified leads.`, changeKind: 'spend' } });
    }
    return out;
  },
  // The report covers the previous calendar month (the period key).
  async monthly(q, p, _now, _scope, period) {
    const from = new Date(`${period}-01T00:00:00Z`);
    const to = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
    const [done, spend, findings, opps] = await inSeq([
      () => one<{ n: number }>(q, `select count(*)::int n from ops.war_room_events where project_id=$1 and kind='status_changed' and detail->>'to'='done' and created_at >= $2 and created_at < $3`, [p.id, from, to]),
      () => one<{ cost: string; runs: number }>(q, `select coalesce(sum(cost_minor),0)::text cost, count(*)::int runs from ops.agent_runs where project_id=$1 and created_at >= $2 and created_at < $3`, [p.id, from, to]),
      () => many<{ severity: string; n: number }>(q, `select severity, count(*)::int n from ops.growth_findings where project_id=$1 and created_at >= $2 and created_at < $3 group by severity`, [p.id, from, to]),
      () => one<{ opened: number; decided: number }>(q, `select count(*) filter (where created_at >= $2 and created_at < $3)::int opened, count(*) filter (where decided_at >= $2 and decided_at < $3)::int decided from ops.growth_opportunities where project_id=$1`, [p.id, from, to]),
    ]);
    const leads = await leadsOf(q, p, to);
    const point = leads.points.find((x) => x.month === period);
    const f = (s: string) => findings.find((x) => x.severity === s)?.n ?? 0;
    const lines = [
      `Tasks finished: ${done?.n ?? 0}`,
      `Agent runs: ${spend?.runs ?? 0}, recorded cost ${(Number(spend?.cost ?? 0) / 100).toFixed(2)} USD`,
      `Qualified leads: ${point?.leads ?? 'not measured'}`,
      `Cost per lead: ${point?.cplMinor != null ? `${(point.cplMinor / 100).toFixed(2)} USD` : 'not measured'}`,
      `Findings: ${f('critical')} critical, ${f('warning')} warning, ${f('info')} info`,
      `Opportunities: ${opps?.opened ?? 0} opened, ${opps?.decided ?? 0} decided`,
    ];
    return [{ area: 'report', key: 'monthly.report', severity: 'info', title: `Monthly report for ${period} recorded`, detail: lines.join('\n'),
      evidence: { tasksDone: done?.n ?? 0, agentCostMinor: Number(spend?.cost ?? 0), leads: point?.leads ?? null, cplMinor: point?.cplMinor ?? null } }];
  },
};
