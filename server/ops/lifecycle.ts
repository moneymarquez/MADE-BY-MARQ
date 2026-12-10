import type { Queryable, Tx } from './db';
import { one, tx } from './db';
import type { Ctx } from './context';
import { actorOf } from './context';
import { conflict, denied, invalid, notFound, fromPg } from './errors';
import { audit, emitEvent } from './audit';
import { assertClientAccess, member } from './authz';
import { projectReadiness } from './readiness';

// The agency's single transition engine:
// Lead → Questionnaire → Meeting → Proposal → Agreement → Payment →
// Onboarding → Scaling project → Execution → Owner approval → Delivery →
// Ongoing service. Every guard reads AUTHORITATIVE records (submissions,
// provider-verified receipts, approvals) — never a notification.

export const STAGES = [
  'lead', 'questionnaire', 'meeting', 'proposal', 'agreement', 'payment', 'onboarding',
  'scaling_project', 'execution', 'owner_approval', 'delivery', 'ongoing_service',
] as const;
export type Stage = (typeof STAGES)[number] | 'closed';

export interface EngagementRow {
  id: string;
  organization_id: string;
  client_id: string;
  stage: Stage;
  status: string;
  version: number;
  payment_gate: boolean;
  manual_onboarding_reason: string | null;
  primary_contact_id: string | null;
  is_demo: boolean;
}

export function nextStage(s: Stage): Stage | null {
  const i = STAGES.indexOf(s as (typeof STAGES)[number]);
  return i >= 0 && i < STAGES.length - 1 ? STAGES[i + 1] : null;
}

/** Why `to` is not reachable yet. Empty array = allowed. */
export async function blockers(q: Queryable, e: EngagementRow, to: Stage): Promise<string[]> {
  const b: string[] = [];
  const has = async (sql: string, params: unknown[] = []) => Boolean(await one(q, sql, [e.organization_id, e.id, ...params]));
  switch (to) {
    case 'questionnaire': {
      const c = e.primary_contact_id
        ? await one<{ email: string | null }>(q, 'select email from ops.contacts where organization_id=$1 and id=$2', [e.organization_id, e.primary_contact_id])
        : undefined;
      if (!c?.email) b.push('Choose a primary contact with an email address.');
      break;
    }
    case 'meeting':
      if (!(await has(`select 1 from ops.questionnaire_submissions where organization_id=$1 and engagement_id=$2 and status='submitted'`)))
        b.push('No submitted questionnaire yet (an owner or manager can record an override with a reason).');
      break;
    case 'proposal':
      if (!(await has(`select 1 from ops.appointments where organization_id=$1 and engagement_id=$2 and status='completed' and attended and outcome is not null`)))
        b.push('Record attendance and the meeting outcome first.');
      break;
    case 'agreement':
      if (!(await has(`select 1 from ops.proposal_versions where organization_id=$1 and engagement_id=$2 and status='accepted' and accepted_hash = content_hash and approved_hash = content_hash`)))
        b.push('The client has not accepted an owner-approved proposal version.');
      break;
    case 'payment':
      if (!(await has(`select 1 from ops.agreement_versions where organization_id=$1 and engagement_id=$2 and status in ('client_signed','countersigned')`)))
        b.push('Waiting for the client signature (verified provider receipt).');
      break;
    case 'onboarding': {
      // Same facts and waivers as project creation (readiness.ts).
      const r = await projectReadiness(q, e.organization_id, e.id);
      const item = (k: string) => r.items.find((i) => i.key === k)!;
      const pay = item('payment_verified');
      const cs = item('countersigned');
      if (e.payment_gate) {
        if (!pay.met) b.push('First installment is not verified as paid.');
        if (!cs.met) b.push('Owner countersign is not complete.');
      } else {
        if (!e.manual_onboarding_reason) b.push('Manual onboarding needs an owner-recorded reason.');
        // Manual path: every unmet requirement needs its own owner waiver.
        if (!pay.met && !pay.waiver) b.push('First installment is not verified as paid, and the owner has not waived it.');
        if (!cs.met && !cs.waiver) b.push('Owner countersign is not complete, and the owner has not waived it.');
      }
      break;
    }
    case 'scaling_project':
      if (!(await has(`select 1 from ops.onboarding_checklists where organization_id=$1 and engagement_id=$2 and completed_at is not null`)))
        b.push('Client onboarding checklist is not complete.');
      break;
    case 'execution':
      if (!(await has(`select 1 from ops.plan_versions pv join ops.projects p on p.id=pv.project_id
                       where p.organization_id=$1 and p.engagement_id=$2 and pv.status='approved'`)))
        b.push('No owner-approved scaling plan yet.');
      break;
    case 'owner_approval':
      if (!(await has(`select 1 from ops.artifact_versions av join ops.artifacts a on a.id=av.artifact_id join ops.projects p on p.id=a.project_id
                       where p.organization_id=$1 and p.engagement_id=$2 and av.status in ('in_review','approved')`)))
        b.push('Submit a deliverable for review first.');
      break;
    case 'delivery':
      if (!(await has(`select 1 from ops.releases r join ops.projects p on p.id=r.project_id where p.organization_id=$1 and p.engagement_id=$2`)))
        b.push('Nothing has been released to the client yet.');
      break;
    case 'ongoing_service':
      if (!(await has(`select 1 from ops.service_plans where organization_id=$1 and engagement_id=$2 and status='active'`)))
        b.push('Activate a service plan first.');
      break;
    default:
      break;
  }
  return b;
}

export interface TransitionInput {
  engagementId: string;
  to: Stage;
  expectedVersion: number;
  idempotencyKey: string;
  reason?: string;
  override?: boolean;
}

/** Engine core, usable inside an existing transaction (system/provider
 *  actors call this after recording a verified receipt). */
export async function applyTransition(c: Tx, ctx: Ctx, input: TransitionInput, opts: { skipAccess?: boolean } = {}): Promise<{ engagement: EngagementRow; replayed: boolean }> {
  const e = await one<EngagementRow>(c, 'select * from ops.engagements where id=$1 for update', [input.engagementId]);
  const orgId = ctx.principal.kind === 'user' ? ctx.principal.membership?.organizationId : ctx.principal.organizationId;
  if (!e || e.organization_id !== orgId) throw notFound('engagement');
  if (!opts.skipAccess) await assertClientAccess(ctx, c, e.client_id);

  const prior = await one<{ to_stage: Stage }>(
    c,
    'select to_stage from ops.stage_transitions where organization_id=$1 and engagement_id=$2 and idempotency_key=$3',
    [e.organization_id, e.id, input.idempotencyKey],
  );
  if (prior) {
    if (prior.to_stage !== input.to) throw conflict('idempotency_mismatch', 'That request key was already used for a different change.');
    return { engagement: e, replayed: true };
  }
  if (e.version !== input.expectedVersion) {
    throw conflict('stale', 'This engagement changed since you loaded it — reload and try again.', { current_version: e.version, stage: e.stage });
  }
  if (e.status !== 'open') throw conflict('not_open', `This engagement is ${e.status}.`);

  let override = false;
  if (input.to === 'closed') {
    if (!input.reason) throw invalid('Give a reason for closing the engagement.');
  } else {
    if (nextStage(e.stage) !== input.to) throw conflict('illegal_transition', `Cannot move from ${e.stage} to ${input.to}.`);
    const reasons = await blockers(c, e, input.to);
    if (reasons.length) {
      const canOverride = input.override && input.to === 'meeting' && input.reason && ctx.principal.kind === 'user' && ['owner', 'manager'].includes(member(ctx).role);
      if (!canOverride) {
        await audit(ctx.db, ctx, { action: 'engagement.transition', subjectType: 'engagement', subjectId: e.id, outcome: 'denied', organizationId: e.organization_id, metadata: { to: input.to, reasons } });
        throw conflict('blocked', 'This step is blocked.', { reasons });
      }
      override = true;
    }
  }

  const actor = actorOf(ctx.principal);
  try {
    await c.query(
      `insert into ops.stage_transitions (organization_id, engagement_id, from_stage, to_stage, from_version, actor_kind, actor_id, reason, override, idempotency_key)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [e.organization_id, e.id, e.stage, input.to, e.version, actor.kind === 'guest' ? 'system' : actor.kind, actor.id, input.reason ?? null, override, input.idempotencyKey],
    );
  } catch (err) {
    // Unique (engagement, from_version): someone else transitioned first.
    if ((err as { code?: string }).code === '23505') throw conflict('stale', 'Someone else just moved this engagement.');
    throw fromPg(err) ?? err;
  }
  const closing = input.to === 'closed';
  const updated = await one<EngagementRow>(
    c,
    `update ops.engagements set stage = $2, version = version + 1, updated_at = now(),
            status = case when $3 then 'lost' else status end
      where id = $1 returning *`,
    [e.id, input.to, closing],
  );
  await audit(c, ctx, { action: 'engagement.transition', subjectType: 'engagement', subjectId: e.id, outcome: 'succeeded', version: updated!.version, organizationId: e.organization_id, metadata: { from: e.stage, to: input.to, override } });
  await emitEvent(c, {
    organizationId: e.organization_id,
    name: 'engagement.stage_entered',
    dedupeKey: `stage:${e.id}:${e.version}`,
    engagementId: e.id,
    clientId: e.client_id,
    isDemo: e.is_demo,
    props: { from: e.stage, to: input.to, override },
  });
  return { engagement: updated!, replayed: false };
}

export async function transition(ctx: Ctx, input: TransitionInput): Promise<{ engagement: EngagementRow; replayed: boolean }> {
  if (ctx.principal.kind === 'user') member(ctx);
  else if (ctx.principal.kind !== 'system' && ctx.principal.kind !== 'provider') throw denied();
  return tx(ctx.db, (c) => applyTransition(c, ctx, input));
}

/** System-initiated advance (after verified provider evidence). Idempotent
 *  by a semantic key; silently does nothing if the engagement is not at
 *  the expected source stage. */
export async function advanceIfAt(c: Tx, ctx: Ctx, engagementId: string, from: Stage, to: Stage, key: string): Promise<boolean> {
  const e = await one<EngagementRow>(c, 'select * from ops.engagements where id=$1', [engagementId]);
  if (!e || e.stage !== from || e.status !== 'open') return false;
  if ((await blockers(c, e, to)).length) return false;
  await applyTransition(c, ctx, { engagementId, to, expectedVersion: e.version, idempotencyKey: key }, { skipAccess: true });
  return true;
}
