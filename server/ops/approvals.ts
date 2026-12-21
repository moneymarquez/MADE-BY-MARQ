import { one, many, tx } from './db';
import type { Ctx } from './context';
import { member, requireOwnerStepUp, requireRole } from './authz';
import { audit, emitEvent } from './audit';
import { conflict, notFound } from './errors';
import { enqueue } from './outbox';
import { applyPlanApproval, applyReleaseDecision } from './delivery';
import { applyCapabilityDecision } from './academy';
import { applyDiagnosticDecision } from './diagnostics';
import { applyModuleDecision } from './adaptive';
import { decideLaunch } from './studio-tools/marketing/campaigns';
import { applyVersionDecision, CATALOG } from './catalog';
import { MODULES } from './modules';
import { applyGrantDecision } from './execution';
import { applyPracticalDecision } from './practicals';
import { applyRunDecision } from './taskdesk';
import { checkOptionsApproval } from './proposals';

import { applyConnectorActionDecision } from './connectors/authorizations';
import { applyBatchDecision } from './growth-engine/pipeline';

// One owner approval queue. Every decision is owner + fresh step-up, binds
// the exact subject hash that was requested, and records actor and reason.

export async function pendingApprovals(ctx: Ctx) {
  const m = requireRole(ctx, 'owner', 'manager');
  return many(ctx.db, `select a.*, coalesce(rm.display_name, rm.email, ai.name, a.requested_by_kind) as requested_by_name,
      extract(epoch from (now() - a.requested_at))::int as age_seconds
     from ops.approvals a left join ops.memberships rm on rm.id=a.requested_by left join ops.agent_identities ai on ai.id=a.requested_by
     where a.organization_id=$1 and a.status='pending' order by a.requested_at`, [m.organizationId]);
}

/** `confirmPriceLines` (proposal options only): the owner's explicit, per-line
 *  confirmation of prices the catalog no longer approves ("option-1/line-2"). */
export async function decide(ctx: Ctx, approvalId: string, approve: boolean, reason: string | null, subjectHashSeen: string, opts: { confirmPriceLines?: string[] } = {}) {
  // A campaign launch request is decided by the campaign's own rule (budget
  // terms, spend cap, fresh step-up); the queue routes to it. Nothing launches.
  const kind = await one<{ kind: string; subject_id: string }>(ctx.db, `select kind, subject_id from ops.approvals where id=$1 and organization_id=$2`, [approvalId, member(ctx).organizationId]);
  if (kind?.kind === 'marketing_launch') return decideLaunch(ctx, kind.subject_id, { approve, reason, subjectHash: subjectHashSeen });
  return tx(ctx.db, async (c) => {
    const owner = await requireOwnerStepUp(ctx, c, 'approval.decide');
    const a = await one<{ id: string; organization_id: string; kind: string; subject_type: string; subject_id: string; subject_hash: string; status: string; recipient_scope: Record<string, string>; requested_at: Date }>(
      c, `select * from ops.approvals where id=$1 and organization_id=$2 for update`, [approvalId, owner.organizationId]);
    if (!a) throw notFound('approval');
    if (a.status !== 'pending') throw conflict('decided', `This request is already ${a.status}.`);
    if (subjectHashSeen !== a.subject_hash) throw conflict('changed', 'The item changed since you opened it — review it again.');
    const invalidate = async (why: string) => {
      await c.query(`update ops.approvals set status='invalidated', decided_by=$2, decided_at=now(), reason=$3 where id=$1`, [a.id, owner.id, why]);
      return { status: 'invalidated', reason: why };
    };
    switch (a.kind) {
      case 'proposal': {
        const p = await one<{ content_hash: string; status: string; options: unknown[] | null }>(c, `select content_hash, status, options from ops.proposal_versions where id=$1 for update`, [a.subject_id]);
        if (!p || p.content_hash !== a.subject_hash || p.status !== 'draft') return invalidate('proposal changed or is no longer a draft');
        if (approve && p.options) {
          // DEV-132: gates again, then every line's price against the catalog.
          const confirmations = await checkOptionsApproval(c, ctx, a.subject_id, opts.confirmPriceLines ?? []);
          if (confirmations.length) {
            await c.query(`update ops.proposal_versions set price_confirmations=$2 where id=$1`,
              [a.subject_id, JSON.stringify(confirmations.map((x) => ({ ...x, confirmedBy: owner.id, confirmedAt: ctx.now().toISOString() })))]);
            await audit(c, ctx, { action: 'proposal.price_confirm', subjectType: 'proposal_version', subjectId: a.subject_id, outcome: 'succeeded', metadata: { lines: confirmations } });
          }
        }
        await c.query(`update ops.proposal_versions set status=$2, approved_by=$3, approved_at=case when $4 then now() end, approved_hash=case when $4 then content_hash end where id=$1`,
          [a.subject_id, approve ? 'approved' : 'rejected', owner.id, approve]);
        break;
      }
      case 'agreement_send': {
        const g = await one<{ content_hash: string; status: string }>(c, `select content_hash, status from ops.agreement_versions where id=$1 for update`, [a.subject_id]);
        if (!g || g.content_hash !== a.subject_hash || g.status !== 'draft') return invalidate('agreement changed or is no longer a draft');
        if (approve) {
          await c.query(`update ops.agreement_versions set status='approved', approved_by=$2, approved_at=now(), approved_hash=content_hash where id=$1`, [a.subject_id, owner.id]);
          await enqueue(c, { organizationId: a.organization_id, kind: 'agreement.send', dedupeKey: `agreement:${a.subject_id}:send`, payload: { agreementId: a.subject_id }, correlationId: ctx.correlationId, maxAttempts: 5 });
        } else {
          await c.query(`update ops.agreement_versions set status='cancelled' where id=$1`, [a.subject_id]);
        }
        break;
      }
      case 'plan': {
        const v = await one<{ content_hash: string; status: string }>(c, `select content_hash, status from ops.plan_versions where id=$1`, [a.subject_id]);
        if (!v || v.content_hash !== a.subject_hash || v.status !== 'submitted') return invalidate('plan revision changed');
        if (approve) await applyPlanApproval(c, ctx, a.subject_id, owner.id);
        else await c.query(`update ops.plan_versions set status='rejected' where id=$1`, [a.subject_id]);
        break;
      }
      case 'delivery_release':
        await applyReleaseDecision(c, ctx, a, approve, owner.id, reason);
        break;
      case 'capability':
        await applyCapabilityDecision(c, a.subject_id, approve, owner.id, ctx.now());
        break;
      case 'diagnostic': {
        const why = await applyDiagnosticDecision(c, ctx, a, approve, owner.id);
        if (why) return invalidate(why);
        break;
      }
      case 'question_module': {
        const why = await applyModuleDecision(c, ctx, a, approve, owner.id);
        if (why) return invalidate(why);
        break;
      }
      case 'catalog_version':
      case 'module_version': {
        const why = await applyVersionDecision(c, ctx, a.kind === 'catalog_version' ? CATALOG : MODULES, a, approve, owner.id);
        if (why) return invalidate(why);
        break;
      }
      case 'execution_grant': {
        const why = await applyGrantDecision(c, ctx, a, approve, owner.id);
        if (why) return invalidate(why);
        break;
      }
      case 'academy_practical': {
        const why = await applyPracticalDecision(c, ctx, a, approve, owner.id);
        if (why) return invalidate(why);
        break;
      }
      case 'workflow_run': {
        const why = await applyRunDecision(c, ctx, a, approve);
        if (why) return invalidate(why);
        break;
      }
      // N-02: spend-, publish- and DNS-bound connector actions. The approval
      // is bound to the payload hash (client, provider account, audience or
      // target, budget ceiling, content) and the approval expiry.
      case 'ad_change':
      case 'publish':
      case 'dns_change': {
        const why = await applyConnectorActionDecision(c, ctx, a, approve, owner.id);
        if (why) return invalidate(why);
        break;
      }
      // Growth engine: an exact batch of drafts (no future items). Re-checked
      // against the drafts, the policy version and opt-outs at decision time.
      case 'growth_batch': {
        const why = await applyBatchDecision(c, ctx, a, approve, owner.id, reason);
        if (why) return invalidate(why);
        break;
      }
      default:
        throw conflict('unsupported', `Approvals of kind ${a.kind} are decided where they are created.`);
    }
    await c.query(`update ops.approvals set status=$2, decided_by=$3, decided_at=now(), reason=$4 where id=$1`, [a.id, approve ? 'approved' : 'rejected', owner.id, reason]);
    await audit(c, ctx, { action: 'approval.decide', subjectType: a.subject_type, subjectId: a.subject_id, outcome: 'succeeded', metadata: { kind: a.kind, approve, reason } });
    await emitEvent(c, { organizationId: a.organization_id, name: 'approval.decided', dedupeKey: `approval.decided:${a.id}`, props: { kind: a.kind, approve, latency_s: Math.round((ctx.now().getTime() - new Date(a.requested_at).getTime()) / 1000) } });
    return { status: approve ? 'approved' : 'rejected' };
  });
}

export async function myApprovalsView(ctx: Ctx) {
  member(ctx);
  return pendingApprovals(ctx);
}
