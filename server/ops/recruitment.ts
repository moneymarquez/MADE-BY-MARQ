import type { Ctx } from './context';
import { many, one, tx } from './db';
import { audit } from './audit';
import { conflict, invalid, notFound } from './errors';
import { normalizeEmail } from './crypto';
import { requireRoleAudited, type Period } from './analytics-period';
import { percentile, rate } from './analytics-calc';

// Recruitment pipeline and analytics (MB-4.6; brief §4 "Recruitment
// applicants/interviews/hiring into Team", measured apart from client
// acquisition). Owner and manager only; staff and clients get 403. Personal
// data is minimal: a name, an optional email, the role and the source.
// Archiving a candidate removes the email and notes. Interviews are records
// only: no calendar invitation or email is sent from here.

export const STAGES = ['applied', 'screened', 'interviewed', 'offered', 'hired', 'declined'] as const;
export type Stage = (typeof STAGES)[number];
export const FORWARD: Stage[] = ['applied', 'screened', 'interviewed', 'offered', 'hired'];
export const SOURCES = ['referral', 'job_board', 'social', 'website', 'outreach', 'agency', 'other'] as const;
export const INTERVIEW_FORMATS = ['phone', 'video', 'in_person'] as const;
export const INTERVIEW_STATUSES = ['scheduled', 'completed', 'cancelled', 'no_show'] as const;

/** Allowed moves: one step forward, or declined from any open stage. */
export function canMove(from: Stage, to: Stage): boolean {
  if (from === 'hired' || from === 'declined') return false;
  if (to === 'declined') return true;
  return FORWARD.indexOf(to) === FORWARD.indexOf(from) + 1;
}

const gate = (ctx: Ctx, action: string) => requireRoleAudited(ctx, action, 'owner', 'manager');

export async function listCandidates(ctx: Ctx, f: { stage?: Stage; includeArchived?: boolean }) {
  const m = await gate(ctx, 'recruitment.view');
  return many(ctx.db,
    `select c.id, c.full_name, c.email, c.role, c.source, c.stage, c.applied_at, c.stage_changed_at, c.decline_reason, c.note, c.version, c.archived_at,
            (select count(*)::int from ops.recruitment_interviews i where i.candidate_id=c.id) interviews,
            (select min(i.scheduled_at) from ops.recruitment_interviews i where i.candidate_id=c.id and i.status='scheduled') next_interview
       from ops.recruitment_candidates c
      where c.organization_id=$1 and ($2::text is null or c.stage=$2) and ($3 or c.archived_at is null)
      order by c.stage_changed_at desc limit 500`, [m.organizationId, f.stage ?? null, f.includeArchived ?? false]);
}

export async function createCandidate(ctx: Ctx, i: { fullName: string; email?: string | null; role: string; source: (typeof SOURCES)[number]; appliedAt?: string | null; note?: string | null }) {
  const m = await gate(ctx, 'recruitment.candidate_create');
  const email = i.email ? normalizeEmail(i.email) : null;
  if (i.email && !email) throw invalid('That email address does not look right.');
  const now = ctx.now();
  const applied = i.appliedAt ? new Date(i.appliedAt) : now;
  if (Number.isNaN(+applied) || +applied > +now + 60_000) throw invalid('The application date cannot be in the future.');
  return tx(ctx.db, async (c) => {
    const row = (await one<{ id: string }>(c,
      `insert into ops.recruitment_candidates (organization_id, full_name, email, role, source, applied_at, stage_changed_at, note, created_by)
       values ($1,$2,$3,$4,$5,$6,$6,$7,$8) returning id`, [m.organizationId, i.fullName.trim(), email, i.role.trim(), i.source, applied, i.note?.trim() || null, m.id]))!;
    await c.query(`insert into ops.recruitment_stage_events (organization_id, candidate_id, from_stage, to_stage, at, by_membership) values ($1,$2,null,'applied',$3,$4)`, [m.organizationId, row.id, applied, m.id]);
    await audit(c, ctx, { action: 'recruitment.candidate_create', subjectType: 'recruitment_candidate', subjectId: row.id, outcome: 'succeeded', metadata: { source: i.source } });
    return { id: row.id };
  });
}

export async function moveCandidate(ctx: Ctx, id: string, i: { to: Stage; reason?: string | null; expectedVersion: number }) {
  const m = await gate(ctx, 'recruitment.candidate_move');
  return tx(ctx.db, async (c) => {
    const cur = await one<{ stage: Stage; version: number; archived_at: Date | null }>(c,
      `select stage, version, archived_at from ops.recruitment_candidates where id=$1 and organization_id=$2 for update`, [id, m.organizationId]);
    if (!cur || cur.archived_at) throw notFound('candidate');
    if (cur.version !== i.expectedVersion) throw conflict('stale', 'Someone else changed this candidate. Reload and try again.');
    if (!canMove(cur.stage, i.to)) throw invalid(`A candidate cannot move from ${cur.stage} to ${i.to}.`);
    if (i.to === 'declined' && !i.reason?.trim()) throw invalid('Say why the candidate was declined.');
    const now = ctx.now();
    await c.query(`update ops.recruitment_candidates set stage=$2, stage_changed_at=$3, decline_reason=$4, version=version+1, updated_at=now() where id=$1`,
      [id, i.to, now, i.to === 'declined' ? i.reason!.trim() : null]);
    await c.query(`insert into ops.recruitment_stage_events (organization_id, candidate_id, from_stage, to_stage, at, by_membership, reason) values ($1,$2,$3,$4,$5,$6,$7)`,
      [m.organizationId, id, cur.stage, i.to, now, m.id, i.reason?.trim() || null]);
    await audit(c, ctx, { action: 'recruitment.candidate_move', subjectType: 'recruitment_candidate', subjectId: id, outcome: 'succeeded', version: cur.version + 1, metadata: { from: cur.stage, to: i.to } });
    return { stage: i.to, version: cur.version + 1 };
  });
}

/** Archive: keeps the pipeline facts for analytics, removes the email and notes. */
export async function archiveCandidate(ctx: Ctx, id: string) {
  const m = await gate(ctx, 'recruitment.candidate_archive');
  return tx(ctx.db, async (c) => {
    const r = await c.query(`update ops.recruitment_candidates set archived_at=now(), email=null, note=null, version=version+1, updated_at=now() where id=$1 and organization_id=$2 and archived_at is null`, [id, m.organizationId]);
    if (!r.rowCount) throw notFound('candidate');
    await c.query(`update ops.recruitment_interviews set note=null, updated_at=now() where candidate_id=$1 and organization_id=$2`, [id, m.organizationId]);
    await audit(c, ctx, { action: 'recruitment.candidate_archive', subjectType: 'recruitment_candidate', subjectId: id, outcome: 'succeeded' });
    return { archived: true };
  });
}

export async function listInterviews(ctx: Ctx, candidateId: string) {
  const m = await gate(ctx, 'recruitment.view');
  if (!(await one(ctx.db, `select 1 from ops.recruitment_candidates where id=$1 and organization_id=$2`, [candidateId, m.organizationId]))) throw notFound('candidate');
  return many(ctx.db, `select i.id, i.scheduled_at, i.minutes, i.format, i.status, i.note, i.version, i.interviewer_id, coalesce(mm.display_name, mm.email) interviewer
      from ops.recruitment_interviews i left join ops.memberships mm on mm.id=i.interviewer_id where i.organization_id=$1 and i.candidate_id=$2 order by i.scheduled_at`, [m.organizationId, candidateId]);
}

export async function scheduleInterview(ctx: Ctx, candidateId: string, i: { scheduledAt: string; minutes: number; format: (typeof INTERVIEW_FORMATS)[number]; interviewerId?: string | null; note?: string | null }) {
  const m = await gate(ctx, 'recruitment.interview_schedule');
  const at = new Date(i.scheduledAt);
  if (Number.isNaN(+at)) throw invalid('That time is not valid.');
  return tx(ctx.db, async (c) => {
    const cand = await one<{ stage: Stage; archived_at: Date | null }>(c, `select stage, archived_at from ops.recruitment_candidates where id=$1 and organization_id=$2 for update`, [candidateId, m.organizationId]);
    if (!cand || cand.archived_at) throw notFound('candidate');
    if (cand.stage === 'hired' || cand.stage === 'declined') throw invalid('This candidate is no longer in the pipeline.');
    if (i.interviewerId && !(await one(c, `select 1 from ops.memberships where id=$1 and organization_id=$2 and role in ('owner','manager','staff') and status='active'`, [i.interviewerId, m.organizationId])))
      throw invalid('The interviewer must be an active team member.');
    const r = (await one<{ id: string }>(c,
      `insert into ops.recruitment_interviews (organization_id, candidate_id, scheduled_at, minutes, format, interviewer_id, note, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [m.organizationId, candidateId, at, i.minutes, i.format, i.interviewerId ?? null, i.note?.trim() || null, m.id]))!;
    await audit(c, ctx, { action: 'recruitment.interview_schedule', subjectType: 'recruitment_interview', subjectId: r.id, outcome: 'succeeded', metadata: { candidate_id: candidateId, format: i.format, calendar: 'not_sent' } });
    return { id: r.id, calendarInvitation: 'not_sent' as const };
  });
}

export async function updateInterview(ctx: Ctx, id: string, i: { status: (typeof INTERVIEW_STATUSES)[number]; note?: string | null; expectedVersion: number }) {
  const m = await gate(ctx, 'recruitment.interview_update');
  return tx(ctx.db, async (c) => {
    const cur = await one<{ version: number; status: string }>(c, `select version, status from ops.recruitment_interviews where id=$1 and organization_id=$2 for update`, [id, m.organizationId]);
    if (!cur) throw notFound('interview');
    if (cur.version !== i.expectedVersion) throw conflict('stale', 'Someone else changed this interview. Reload and try again.');
    if (cur.status !== 'scheduled' && i.status !== cur.status) throw invalid('Only a scheduled interview can change status.');
    await c.query(`update ops.recruitment_interviews set status=$2, note=coalesce($3, note), version=version+1, updated_at=now() where id=$1`, [id, i.status, i.note?.trim() || null]);
    await audit(c, ctx, { action: 'recruitment.interview_update', subjectType: 'recruitment_interview', subjectId: id, outcome: 'succeeded', version: cur.version + 1, metadata: { status: i.status } });
    return { status: i.status, version: cur.version + 1 };
  });
}

// ── Analytics ───────────────────────────────────────────────────────────
export interface StageEvent { candidateId: string; from: Stage | null; to: Stage; at: Date | string }

/** Funnel for a cohort (candidates who applied in the period): how many
 *  ever reached each forward stage, with step conversion, and median time
 *  in each stage over completed stays (entered and left). */
export function recruitmentFunnel(cohort: Array<{ id: string; source: string; role: string; stage: Stage }>, events: StageEvent[]) {
  const reached = new Map<string, Set<Stage>>();
  for (const e of events) { const s = reached.get(e.candidateId) ?? new Set<Stage>(); s.add(e.to); reached.set(e.candidateId, s); }
  const ids = new Set(cohort.map((c) => c.id));
  // Every move is recorded and moves are one step forward, so "reached" is the set of stages entered.
  const count = (st: Stage) => cohort.filter((c) => st === 'applied' || Boolean(reached.get(c.id)?.has(st))).length;
  const stages = FORWARD.map((st, i) => {
    const n = count(st);
    const prevStage = i ? FORWARD[i - 1] : null;
    return { stage: st, candidates: n, fromPrevious: prevStage ? rate(n, count(prevStage), `candidates ${prevStage}`) : null };
  });
  // Time in stage: from entering a stage to the next event of the same candidate.
  const byCand = new Map<string, StageEvent[]>();
  for (const e of events) if (ids.has(e.candidateId)) byCand.set(e.candidateId, [...(byCand.get(e.candidateId) ?? []), e]);
  const stays = new Map<Stage, number[]>();
  for (const evs of byCand.values()) {
    const s = [...evs].sort((a, b) => +new Date(a.at) - +new Date(b.at));
    for (let k = 0; k + 1 < s.length; k++) {
      const hours = Math.max(0, (+new Date(s[k + 1].at) - +new Date(s[k].at)) / 3_600_000);
      stays.set(s[k].to, [...(stays.get(s[k].to) ?? []), hours]);
    }
  }
  const timeInStage = FORWARD.slice(0, -1).map((st) => {
    const xs = stays.get(st) ?? [];
    const med = percentile(xs, 0.5);
    return { stage: st, completedStays: xs.length, medianHours: med === null ? null : Math.round(med * 10) / 10 };
  });
  const declined = cohort.filter((c) => c.stage === 'declined').length;
  const hired = stages[stages.length - 1].candidates;
  return { applied: cohort.length, stages, timeInStage, declined, hired, hireRate: rate(hired, cohort.length, 'candidates who applied') };
}

export async function recruitmentAnalytics(ctx: Ctx, p: Period) {
  const m = await gate(ctx, 'recruitment.analytics');
  const cohort = await many<{ id: string; source: string; role: string; stage: Stage }>(ctx.db,
    `select id, source, role, stage from ops.recruitment_candidates where organization_id=$1 and applied_at >= $2 and applied_at < $3`, [m.organizationId, p.from, p.to]);
  const events = cohort.length ? await many<{ candidateId: string; from: Stage | null; to: Stage; at: Date }>(ctx.db,
    `select candidate_id "candidateId", from_stage "from", to_stage "to", at from ops.recruitment_stage_events where organization_id=$1 and candidate_id = any($2::uuid[]) order by at`,
    [m.organizationId, cohort.map((c) => c.id)]) : [];
  const interviews = (await one<{ scheduled: number; completed: number; no_show: number; cancelled: number }>(ctx.db,
    `select count(*)::int scheduled, count(*) filter (where status='completed')::int completed, count(*) filter (where status='no_show')::int no_show, count(*) filter (where status='cancelled')::int cancelled
       from ops.recruitment_interviews where organization_id=$1 and scheduled_at >= $2 and scheduled_at < $3`, [m.organizationId, p.from, p.to]))!;
  const by = (k: 'source' | 'role') => [...new Set(cohort.map((c) => c[k]))].map((v) => {
    const sub = cohort.filter((c) => c[k] === v);
    const f = recruitmentFunnel(sub, events.filter((e) => sub.some((s) => s.id === e.candidateId)));
    return { key: v, applied: f.applied, hired: f.hired, hireRate: f.hireRate };
  }).sort((a, b) => b.applied - a.applied || a.key.localeCompare(b.key));
  return { ...recruitmentFunnel(cohort, events), interviews, bySource: by('source'), byRole: by('role'),
    definitions: { cohort: 'Candidates whose application date is in the period.', timeInStage: 'Median hours from entering a stage to the next recorded move, over candidates who have left that stage.' } };
}
