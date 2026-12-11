import type { Queryable } from './db';
import { many, one, tx } from './db';
import type { Ctx, MembershipRef } from './context';
import { audit } from './audit';
import { conflict, unprocessable } from './errors';
import { projectScope } from './delivery';
import { addDays, localDay, requireRoleAudited } from './analytics-period';

// Accelerated delivery targets (master brief §8, MB-8.9; G3).
//
// A target is a day set by the owner or a manager for the whole project or
// for one milestone of the project's approved plan (ops.delivery_targets,
// audited). When none is set, a milestone's own due date in the approved
// plan is used and labelled "Plan date". Otherwise: "No target set"; no
// date is ever invented. Targets are targets, not promises.
//
// Status is computed on every read from the real tasks (never stored):
//   done        every task in scope is done, the last one on or before the target day
//   done_late   every task in scope is done, the last one after the target day
//   late        work is open and the target day has passed
//   at_risk     work is open and: a task in scope is blocked; or at most
//               AT_RISK_DAYS days are left and some open task is not in
//               review; or the share of time used is more than PACE_GAP
//               ahead of the share of tasks done or in review
//   on_track    otherwise
//   not_measurable  no task records this work yet
// Scope: a milestone = its milestone task and every task it (transitively)
// waits for; the project = all its tasks. Cancelled tasks are left out. The
// day a task was done is the local day of its last update while done.
// Days are local to the business time zone (OPS_SCHEDULE_TIMEZONE).

export const AT_RISK_DAYS = 2;
export const PACE_GAP = 0.25;

export type TargetStatus = 'done' | 'done_late' | 'late' | 'at_risk' | 'on_track' | 'not_measurable' | 'no_target';
export interface ScopeTask { status: string; doneOn: string | null }

const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export function targetStatus(i: { targetOn: string | null; today: string; startOn: string; tasks: ScopeTask[] }): { status: TargetStatus; reason: string } {
  const tasks = i.tasks.filter((t) => t.status !== 'cancelled');
  if (!i.targetOn) return { status: 'no_target', reason: 'No target set.' };
  if (!tasks.length) return { status: 'not_measurable', reason: 'No task records this work yet, so progress cannot be measured.' };
  const open = tasks.filter((t) => t.status !== 'done');
  const done = tasks.length - open.length;
  if (!open.length) {
    const last = tasks.map((t) => t.doneOn ?? i.today).sort().at(-1)!;
    return last <= i.targetOn
      ? { status: 'done', reason: `Done ${last}, on or before the target.` }
      : { status: 'done_late', reason: `Done ${last}, ${dayDiff(i.targetOn, last)} day(s) after the target.` };
  }
  const tally = `${done} of ${tasks.length} task${tasks.length === 1 ? '' : 's'} done`;
  if (i.today > i.targetOn) return { status: 'late', reason: `Target passed ${dayDiff(i.targetOn, i.today)} day(s) ago; ${tally}.` };
  const blocked = open.filter((t) => t.status === 'blocked').length;
  if (blocked) return { status: 'at_risk', reason: `${blocked} task${blocked === 1 ? ' is' : 's are'} blocked; ${tally}.` };
  const left = dayDiff(i.today, i.targetOn);
  if (left <= AT_RISK_DAYS && open.some((t) => t.status !== 'in_review')) return { status: 'at_risk', reason: `${left} day(s) left and work is not yet in review; ${tally}.` };
  const span = dayDiff(i.startOn, i.targetOn);
  if (span > 0) {
    const used = Math.min(1, Math.max(0, dayDiff(i.startOn, i.today) / span));
    const share = (done + open.filter((t) => t.status === 'in_review').length) / tasks.length;
    if (used - share > PACE_GAP) return { status: 'at_risk', reason: `${Math.round(used * 100)}% of the time used, ${Math.round(share * 100)}% of tasks done or in review.` };
  }
  return { status: 'on_track', reason: `${left} day(s) left; ${tally}.` };
}

/** The approved brief's accelerated targets, shown as guidance only. */
export const ACCELERATED_GUIDE = [
  { area: 'Website launch (design, development, mobile, lead capture, basic SEO, tracking, tests)', days: 'Day 1' },
  { area: 'Brand and design', days: 'Days 1–2' },
  { area: 'Search foundation', days: 'Days 1–3' },
  { area: 'Business systems', days: 'Days 1–4' },
  { area: 'Marketing strategy, creative, audience, tracking, authorized launch', days: 'Days 1–7' },
  { area: 'Monitoring', days: 'From day 2' },
];

export interface MapTask { id: string; status: string; updated_at: Date; origin: string; origin_ref: string | null; depends_on: string[] }

/** The delivery block of the Scaling Map header. */
export async function deliveryView(q: Queryable, ctx: Ctx, m: MembershipRef, project: { id: string; created_at: Date; activated_at: Date | null }, tasks: MapTask[]) {
  const tz = ctx.cfg.scheduling.timezone;
  const today = localDay(ctx.now(), tz);
  const startOn = localDay(new Date(project.activated_at ?? project.created_at), tz);
  const plan = await one<{ id: string; version: number }>(q, `select id, version from ops.plan_versions where organization_id=$1 and project_id=$2 and status='approved'`, [m.organizationId, project.id]);
  const milestones = plan ? await many<{ key: string; title: string; due_at: Date | null }>(q,
    `select key, title, due_at from ops.plan_milestones where organization_id=$1 and plan_version_id=$2 order by due_at nulls last, key`, [m.organizationId, plan.id]) : [];
  const set = await many<{ milestone_key: string | null; target_on: string; note: string | null; version: number; updated_at: Date; set_by_name: string | null }>(q,
    `select t.milestone_key, to_char(t.target_on, 'YYYY-MM-DD') target_on, t.note, t.version, t.updated_at, coalesce(mm.display_name, mm.email) set_by_name
       from ops.delivery_targets t left join ops.memberships mm on mm.id=t.set_by where t.organization_id=$1 and t.project_id=$2`, [m.organizationId, project.id]);
  const live = tasks.filter((t) => t.status !== 'cancelled');
  const byId = new Map(live.map((t) => [t.id, t]));
  const asScope = (ts: MapTask[]): ScopeTask[] => ts.map((t) => ({ status: t.status, doneOn: t.status === 'done' ? localDay(new Date(t.updated_at), tz) : null }));
  const scopeOf = (key: string) => {
    const root = live.find((t) => t.origin === 'milestone' && t.origin_ref === key);
    if (!root) return [];
    const seen = new Map<string, MapTask>([[root.id, root]]);
    const walk = (t: MapTask) => { for (const d of t.depends_on) { const x = byId.get(d); if (x && !seen.has(x.id)) { seen.set(x.id, x); walk(x); } } };
    walk(root);
    return [...seen.values()];
  };
  const entry = (key: string | null, title: string, planDue: Date | null, scope: MapTask[]) => {
    const s = set.find((x) => x.milestone_key === key);
    const planOn = planDue ? localDay(new Date(planDue), tz) : null;
    const targetOn = s?.target_on ?? planOn;
    return {
      milestoneKey: key, title, targetOn, source: s ? 'set' : planOn ? 'plan' : null, planOn,
      note: s?.note ?? null, version: s?.version ?? 0, setBy: s?.set_by_name ?? null, updatedAt: s?.updated_at ?? null,
      ...targetStatus({ targetOn, today, startOn, tasks: asScope(scope) }),
    };
  };
  return {
    today, timezone: tz, startOn, canSet: m.role === 'owner' || m.role === 'manager',
    plan: plan ? { id: plan.id, version: plan.version } : null,
    project: entry(null, 'Project delivery', null, live),
    milestones: milestones.map((x) => entry(x.key, x.title, x.due_at, scopeOf(x.key))),
    guide: ACCELERATED_GUIDE,
    caution: 'Targets, not promises: complexity, access, verification, approvals, platform constraints and search ranking lag can move them.',
  };
}

/** PUT /api/studio/projects/:id/targets: set or clear (targetOn null) the
 *  project's or a milestone's target. Owner or manager; staff read only. */
export async function setDeliveryTarget(ctx: Ctx, projectId: string, i: { milestoneKey: string | null; targetOn: string | null; note?: string | null; expectedVersion: number }) {
  await requireRoleAudited(ctx, 'delivery_target.set', 'owner', 'manager');
  return tx(ctx.db, async (c) => {
    const { m } = await projectScope(c, ctx, projectId);
    await c.query(`select id from ops.projects where id=$1 for update`, [projectId]);
    if (i.milestoneKey) {
      const ok = await one(c, `select 1 from ops.plan_milestones ms join ops.plan_versions pv on pv.id=ms.plan_version_id
        where pv.organization_id=$1 and pv.project_id=$2 and pv.status='approved' and ms.key=$3`, [m.organizationId, projectId, i.milestoneKey]);
      if (!ok) throw unprocessable('unknown_milestone', 'That milestone is not in the approved plan of this project.');
    }
    const key = i.milestoneKey ?? null;
    const cur = await one<{ id: string; target_on: string; version: number }>(c,
      `select id, to_char(target_on,'YYYY-MM-DD') target_on, version from ops.delivery_targets where organization_id=$1 and project_id=$2 and coalesce(milestone_key,'')=coalesce($3,'')`,
      [m.organizationId, projectId, key]);
    if ((cur?.version ?? 0) !== i.expectedVersion) throw conflict('stale', 'This target changed since you opened it. Reload and try again.');
    const note = i.note?.trim() || null;
    if (i.targetOn === null) {
      if (!cur) return { ok: true, cleared: false };
      await c.query(`delete from ops.delivery_targets where id=$1`, [cur.id]);
      await audit(c, ctx, { action: 'delivery_target.clear', subjectType: 'project', subjectId: projectId, outcome: 'succeeded', metadata: { milestone: key, from: cur.target_on } });
      return { ok: true, cleared: true };
    }
    const today = localDay(ctx.now(), ctx.cfg.scheduling.timezone);
    if (!cur && i.targetOn < addDays(today, -1)) throw unprocessable('past_target', 'A new target cannot be more than a day in the past (one day allows for time zones).');
    const r = cur
      ? await c.query(`update ops.delivery_targets set target_on=$2, note=$3, version=version+1, set_by=$4, updated_at=now() where id=$1 returning version`, [cur.id, i.targetOn, note, m.id])
      : await c.query(`insert into ops.delivery_targets (organization_id, project_id, milestone_key, target_on, note, set_by) values ($1,$2,$3,$4,$5,$6) returning version`,
        [m.organizationId, projectId, key, i.targetOn, note, m.id]);
    await audit(c, ctx, { action: 'delivery_target.set', subjectType: 'project', subjectId: projectId, outcome: 'succeeded', version: r.rows[0].version,
      metadata: { milestone: key, from: cur?.target_on ?? null, to: i.targetOn, note: note !== null } });
    return { ok: true, version: r.rows[0].version };
  });
}
