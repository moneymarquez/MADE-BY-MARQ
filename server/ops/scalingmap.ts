import { many, one } from './db';
import type { Ctx } from './context';
import type { MembershipRef } from './context';
import { assertClientAccess, clientScope, internal } from './authz';
import { pendingApprovals } from './approvals';
import { FLAG_ENV, type OpsFlags } from './config';
import { blockers, nextStage, STAGES, type EngagementRow, type Stage } from './lifecycle';

// Scaling Map v1 (DEV-120, docs/crm/plan/12-scaling-engine-spec.md §5).
// Read-only. Phases are display groups over the twelve lifecycle stages
// (no backend change). Every figure is computed here, never in the
// browser, from existing tables: engagements, the lifecycle blockers,
// approvals, projects, plan milestones, tasks and releases. Each item says
// whether it is live data (`data: 'live'`, with a `source`) or a planned
// capability (`data: 'planned'`) that does not exist on main yet.

export const PHASES = [
  { key: 'attract', label: 'Attract', stages: ['lead', 'questionnaire'] },
  { key: 'diagnose', label: 'Diagnose', stages: ['meeting'] },
  { key: 'commit', label: 'Commit', stages: ['proposal', 'agreement', 'payment'] },
  { key: 'launch', label: 'Launch', stages: ['onboarding', 'scaling_project'] },
  { key: 'build', label: 'Build', stages: ['execution', 'owner_approval', 'delivery'] },
  { key: 'grow', label: 'Grow', stages: ['ongoing_service'] },
] as const satisfies ReadonlyArray<{ key: string; label: string; stages: ReadonlyArray<(typeof STAGES)[number]> }>;

export type PhaseKey = (typeof PHASES)[number]['key'];

export function phaseOf(stage: Stage): PhaseKey | null {
  return PHASES.find((p) => (p.stages as readonly string[]).includes(stage))?.key ?? null;
}

const DAY_MS = 86_400_000;
const live = (table: string, extra: Record<string, unknown> = {}) => ({ data: 'live' as const, source: { table, ...extra } });

/** Capabilities the map will show once they exist. Never presented as data. */
const PLANNED = [
  { key: 'diagnostic', label: 'Approved business diagnostic', ref: 'DEV-125', note: 'Diagnostics are not built yet, so no client has one.' },
  { key: 'service_catalog', label: 'Service Catalog and selected services', ref: 'DEV-130', note: 'Services are not catalogued yet; proposals use free-form line items.' },
  { key: 'modules', label: 'Automation modules and their installations', ref: 'DEV-160, DEV-161', note: 'No module registry or installations exist yet.' },
  { key: 'agent_readiness', label: 'Agents per lifecycle step', ref: 'DEV-150', note: 'The agent registry screen is not built yet.' },
  { key: 'kpis', label: 'KPI baseline, target and current', ref: 'DEV-060', note: 'No KPIs recorded.' },
  { key: 'explain', label: 'Explain for each item', ref: 'DEV-121', note: 'Guides are not written yet.' },
].map((p) => ({ ...p, data: 'planned' as const }));

const FLAG_LABELS: Record<keyof OpsFlags, string> = {
  email: 'Email sending',
  outreach: 'Outreach',
  payments: 'Payments (Stripe)',
  calendar: 'Calendar (Google)',
  agentActions: 'Agent actions',
  whatsapp: 'WhatsApp',
  reminders: 'Appointment reminders',
  remindersAuto: 'Automatic reminders (no per-message approval)',
  reconciliation: 'Daily Stripe reconciliation job',
};

/** Which integrations are live. Names, flag names and states only, never a
 *  value from the environment. */
export function integrations(ctx: Ctx) {
  const mode = ctx.providers.mode;
  const byMode = (on: boolean) => (!on ? 'off' : mode === 'live' ? 'live' : mode);
  type Row = { key: string; name: string; state: string; control: string; note?: string };
  const rows: Row[] = (Object.keys(FLAG_ENV) as Array<keyof OpsFlags>).map((k) => ({
    key: k,
    name: FLAG_LABELS[k],
    state: byMode(ctx.cfg.flags[k]),
    control: FLAG_ENV[k],
    ...(k === 'payments' && ctx.cfg.pay.paused ? { note: 'Paused by the owner (OPS_PAYMENTS_PAUSE).' } : {}),
  }));
  rows.push({ key: 'esign', name: 'E-signature (DocuSeal)', state: byMode(true), control: 'OPS_PROVIDER_MODE' });
  rows.push({ key: 'storage', name: 'File storage', state: ctx.cfg.storage.mode === 'fixture' ? 'fixture' : 'live', control: 'OPS_STORAGE_MODE' });
  return { providerMode: mode, all: rows.map((r) => ({ ...r, ...live('run_manifest') })), notLive: rows.filter((r) => r.state !== 'live').map((r) => ({ ...r, ...live('run_manifest') })) };
}

type ApprovalRow = { id: string; kind: string; subject_type: string; subject_id: string; requested_at: Date; client_id: string | null; client_name: string | null };

/** Pending approvals resolved to their company, restricted to what the
 *  member may see (approvals with no company, e.g. agent capabilities,
 *  are visible to owners and managers only). */
async function scopedApprovals(ctx: Ctx, m: MembershipRef, clientId: string | null): Promise<ApprovalRow[]> {
  const scope = clientScope(m, 'x.client_id', 3);
  const broad = m.role === 'owner' || m.role === 'manager';
  return many<ApprovalRow>(ctx.db,
    `select a.id, a.kind, a.subject_type, a.subject_id, a.requested_at, x.client_id, c.name as client_name
       from ops.approvals a
       left join lateral (
         select client_id from ops.proposal_versions where a.subject_type='proposal_version' and id=a.subject_id
         union all select client_id from ops.agreement_versions where a.subject_type='agreement_version' and id=a.subject_id
         union all select client_id from ops.plan_versions where a.subject_type='plan_version' and id=a.subject_id
         union all select client_id from ops.artifact_versions where a.subject_type='artifact_version' and id=a.subject_id
         union all select client_id from ops.deliveries where a.subject_type='delivery' and id=a.subject_id
         limit 1) x on true
       left join ops.clients c on c.id = x.client_id
      where a.organization_id=$1 and a.status='pending' and ($2::uuid is null or x.client_id = $2)
        and (case when x.client_id is null then ${broad ? 'true' : 'false'} else ${scope.sql} end)
      order by a.requested_at`,
    [m.organizationId, clientId, ...scope.params]);
}

function byKind(rows: Array<{ kind: string; requested_at: Date | string }>, now: Date) {
  const out = new Map<string, { kind: string; count: number; oldestDays: number }>();
  for (const r of rows) {
    const age = Math.floor((now.getTime() - new Date(r.requested_at).getTime()) / DAY_MS);
    const cur = out.get(r.kind) ?? { kind: r.kind, count: 0, oldestDays: 0 };
    cur.count += 1;
    cur.oldestDays = Math.max(cur.oldestDays, age);
    out.set(r.kind, cur);
  }
  return [...out.values()].map((x) => ({ ...x, ...live('approvals', { filter: `status=pending, kind=${x.kind}` }) }));
}

type OpenRow = EngagementRow & { client_name: string; title: string; stage_since: Date };

/** The company map. Owners and managers see the organization; staff see
 *  only the companies they may open (clientScope). */
export async function companyMap(ctx: Ctx, opts: { includeDemo?: boolean } = {}) {
  const m = internal(ctx);
  const includeDemo = opts.includeDemo ?? false;
  const scope = clientScope(m, 'e.client_id', 3);
  const where = `e.organization_id=$1 and e.status='open' and c.archived_at is null and ($2 or not e.is_demo) and ${scope.sql}`;
  const params = [m.organizationId, includeDemo, ...scope.params];
  const counts = await many<{ stage: string; n: number }>(ctx.db,
    `select e.stage, count(*)::int as n from ops.engagements e join ops.clients c on c.id=e.client_id where ${where} group by e.stage`, params);
  const open = await many<OpenRow>(ctx.db,
    `select e.*, c.name as client_name,
            coalesce((select max(t.created_at) from ops.stage_transitions t where t.engagement_id=e.id and t.to_stage=e.stage), e.created_at) as stage_since
       from ops.engagements e join ops.clients c on c.id=e.client_id
      where ${where} order by stage_since, e.id limit 500`, params);

  const now = ctx.now();
  const n = (s: string) => counts.find((x) => x.stage === s)?.n ?? 0;
  const phases = PHASES.map((p) => ({
    key: p.key,
    label: p.label,
    count: p.stages.reduce((a, s) => a + n(s), 0),
    stages: p.stages.map((s) => ({ stage: s, count: n(s), ...live('engagements', { filter: `status=open, stage=${s}${includeDemo ? '' : ', not demo'}` }) })),
    ...live('engagements', { filter: `status=open, stage in (${p.stages.join(', ')})` }),
  }));

  // Bottlenecks: open engagements whose next step is blocked, with the
  // lifecycle engine's own blocker text, oldest first.
  const bottlenecks: Array<Record<string, unknown> & { stage: string }> = [];
  for (const e of open) {
    const next = nextStage(e.stage);
    if (!next) continue;
    const reasons = await blockers(ctx.db, e, next);
    if (!reasons.length) continue;
    bottlenecks.push({
      engagementId: e.id,
      clientId: e.client_id,
      clientName: e.client_name,
      title: e.title,
      stage: e.stage,
      phase: phaseOf(e.stage),
      next,
      blockers: reasons,
      since: e.stage_since,
      ageDays: Math.floor((now.getTime() - new Date(e.stage_since).getTime()) / DAY_MS),
      ...live('engagements', { id: e.id, blockers: 'lifecycle.blockers' }),
    });
  }
  const blockedByStage = STAGES.map((s) => ({ stage: s, blocked: bottlenecks.filter((b) => b.stage === s).length }))
    .filter((x) => x.blocked > 0).sort((a, b) => b.blocked - a.blocked);

  // Owners and managers: the owner approval queue itself. Staff: only
  // approvals about companies they may open.
  const approvals = (m.role === 'staff' ? await scopedApprovals(ctx, m, null) : await pendingApprovals(ctx)) as Array<{ kind: string; requested_at: Date }>;
  const total = counts.reduce((a, x) => a + x.n, 0);
  return {
    generatedAt: now.toISOString(),
    role: m.role,
    scope: m.role === 'staff' ? 'your companies' : 'organization',
    includeDemo,
    empty: total === 0,
    total,
    phases,
    bottlenecks,
    blockedByStage,
    truncated: open.length === 500,
    approvals: { total: approvals.length, byKind: byKind(approvals, now) },
    integrations: integrations(ctx),
    planned: PLANNED,
  };
}

type GateRow = { proposal: string | null; agreement: string | null; payment: string | null; onboarding: string | null; plan: string | null; releases: number };

const GATES: Array<{ key: keyof GateRow; label: string; table: string }> = [
  { key: 'proposal', label: 'Proposal accepted', table: 'proposal_versions' },
  { key: 'agreement', label: 'Agreement signed', table: 'agreement_versions' },
  { key: 'payment', label: 'Payment verified', table: 'billing_installments' },
  { key: 'onboarding', label: 'Onboarding complete', table: 'onboarding_checklists' },
  { key: 'plan', label: 'Plan approved', table: 'plan_versions' },
  { key: 'releases', label: 'Deliveries released', table: 'releases' },
];

/** The client map: one company's engagements, gates, blockers, milestones
 *  and pending approvals. Scoped like the client record (404 otherwise). */
export async function clientMap(ctx: Ctx, clientId: string) {
  const m = await assertClientAccess(ctx, ctx.db, clientId);
  const client = (await one<{ id: string; name: string; status: string; is_demo: boolean }>(ctx.db,
    `select id, name, status, is_demo from ops.clients where organization_id=$1 and id=$2`, [m.organizationId, clientId]))!;
  const engagements = await many<EngagementRow & { title: string; sequence: number; closed_from: Stage | null }>(ctx.db,
    `select e.*, (select t.from_stage from ops.stage_transitions t where t.engagement_id=e.id and t.to_stage='closed' order by t.created_at desc limit 1) as closed_from
       from ops.engagements e where e.organization_id=$1 and e.client_id=$2 order by e.sequence desc`, [m.organizationId, clientId]);

  const out = [];
  for (const e of engagements) {
    const reached = (e.stage === 'closed' ? e.closed_from : e.stage) ?? 'lead';
    const at = PHASES.findIndex((p) => p.key === phaseOf(reached));
    const journey = PHASES.map((p, i) => ({
      key: p.key,
      label: p.label,
      state: i < at ? 'done' : i === at ? 'current' : 'upcoming',
      stages: p.stages.map((s) => {
        const si = STAGES.indexOf(s);
        const ri = STAGES.indexOf(reached as (typeof STAGES)[number]);
        return { stage: s, state: si < ri ? 'done' : si === ri ? 'current' : 'upcoming' };
      }),
    }));
    const next = e.status === 'open' ? nextStage(e.stage) : null;
    const reasons = next ? await blockers(ctx.db, e, next) : [];
    const g = (await one<GateRow>(ctx.db,
      `select
         (select id::text from ops.proposal_versions where organization_id=$1 and engagement_id=$2 and status='accepted' and accepted_hash=content_hash and approved_hash=content_hash limit 1) as proposal,
         (select id::text from ops.agreement_versions where organization_id=$1 and engagement_id=$2 and status in ('client_signed','countersigned') limit 1) as agreement,
         (select i.id::text from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id where s.organization_id=$1 and s.engagement_id=$2 and i.sequence=1 and i.status='paid' limit 1) as payment,
         (select id::text from ops.onboarding_checklists where organization_id=$1 and engagement_id=$2 and completed_at is not null limit 1) as onboarding,
         (select pv.id::text from ops.plan_versions pv join ops.projects p on p.id=pv.project_id where p.organization_id=$1 and p.engagement_id=$2 and pv.status='approved' limit 1) as plan,
         (select count(*)::int from ops.releases r join ops.projects p on p.id=r.project_id where p.organization_id=$1 and p.engagement_id=$2) as releases`,
      [m.organizationId, e.id]))!;
    const gates = GATES.map((x) => {
      const v = g[x.key];
      const met = x.key === 'releases' ? Number(v) > 0 : Boolean(v);
      return {
        key: x.key,
        label: x.label,
        met,
        ...(x.key === 'releases' ? { detail: `${Number(v)} released` } : {}),
        ...(x.key === 'payment' && !met && !e.payment_gate && e.manual_onboarding_reason ? { detail: 'Not required: manual onboarding was authorized.' } : {}),
        ...live(x.table, met && x.key !== 'releases' ? { id: v } : { engagementId: e.id }),
      };
    });

    const project = await one<{ id: string; name: string; status: string }>(ctx.db,
      `select id, name, status from ops.projects where organization_id=$1 and engagement_id=$2`, [m.organizationId, e.id]);
    let milestones: unknown[] = [];
    let tasks: unknown[] = [];
    let plan: { id: string; version: number; status: string } | null = null;
    if (project) {
      plan = (await one<{ id: string; version: number; status: string }>(ctx.db,
        `select id, version, status from ops.plan_versions where organization_id=$1 and project_id=$2
          order by (status='approved') desc, version desc limit 1`, [m.organizationId, project.id])) ?? null;
      if (plan) {
        const ms = await many<{ id: string; key: string; title: string; due_at: Date | null; progress: number; depends_on: string[] }>(ctx.db,
          `select id, key, title, due_at, progress, depends_on from ops.plan_milestones where organization_id=$1 and plan_version_id=$2 order by due_at nulls last, key`,
          [m.organizationId, plan.id]);
        const title = new Map(ms.map((x) => [x.key, x.title]));
        milestones = ms.map((x) => ({
          key: x.key, title: x.title, dueAt: x.due_at, progress: x.progress,
          dependsOn: x.depends_on.map((k) => ({ key: k, title: title.get(k) ?? k })),
          ...live('plan_milestones', { id: x.id, planVersion: plan!.version, planStatus: plan!.status }),
        }));
      }
      const ts = await many<{ id: string; title: string; status: string; due_at: Date | null; depends_on: string[] | null }>(ctx.db,
        `select t.id, t.title, t.status, t.due_at,
                (select array_agg(d2.title order by d2.title) from ops.task_dependencies d join ops.tasks d2 on d2.id=d.depends_on_task_id where d.task_id=t.id) as depends_on
           from ops.tasks t where t.organization_id=$1 and t.project_id=$2 and t.status <> 'cancelled' order by t.due_at nulls last, t.created_at limit 100`,
        [m.organizationId, project.id]);
      tasks = ts.map((t) => ({ id: t.id, title: t.title, status: t.status, dueAt: t.due_at, dependsOn: t.depends_on ?? [], ...live('tasks', { id: t.id }) }));
    }

    out.push({
      id: e.id,
      title: e.title,
      sequence: e.sequence,
      status: e.status,
      stage: e.stage,
      phase: phaseOf(reached),
      isDemo: e.is_demo,
      next,
      journey,
      blockers: reasons.map((text) => ({ text, ...live('engagements', { id: e.id, blockers: 'lifecycle.blockers' }) })),
      gates,
      project: project ? { ...project, plan, ...live('projects', { id: project.id }) } : null,
      milestones,
      tasks,
      ...live('engagements', { id: e.id }),
    });
  }

  const approvals = await scopedApprovals(ctx, m, clientId);
  const current = out.find((e) => e.status === 'open' || e.status === 'paused') ?? out[0] ?? null;
  const now = ctx.now();
  return {
    generatedAt: now.toISOString(),
    client: { ...client, ...live('clients', { id: client.id }) },
    current: current ? { engagementId: current.id, stage: current.stage, phase: current.phase } : null,
    engagements: out,
    approvals: approvals.map((a) => ({
      id: a.id, kind: a.kind, subjectType: a.subject_type, requestedAt: a.requested_at,
      ageDays: Math.floor((now.getTime() - new Date(a.requested_at).getTime()) / DAY_MS),
      ...live('approvals', { id: a.id }),
    })),
    planned: PLANNED.filter((p) => ['diagnostic', 'service_catalog', 'modules', 'kpis'].includes(p.key)),
  };
}
