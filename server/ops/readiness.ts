import type { Queryable } from './db';
import { many } from './db';
import { contentHash } from './crypto';

// The ONE project-readiness policy (DEV-101). createProject, the New Project
// candidate list and the manual-onboarding stage gate all read it, so the
// list never offers a project the server would refuse, and vice versa.
//
// A commercial project needs all four:
//   proposal_accepted   the client accepted an owner-approved version, by
//                       exact hash (the lifecycle 'agreement' gate's rule);
//   payment_verified    installment 1 paid by a signed provider receipt, in
//                       the schedule's own mode (live/test never mix);
//   countersigned       the owner countersigned the agreement;
//   onboarding_complete the onboarding checklist is complete.
//
// Only payment_verified and countersigned may be waived, and only by an
// explicit per-requirement waiver: an approved ops.approvals row
//   kind 'manual_onboarding', subject_type 'project_requirement:<key>',
//   subject_id the engagement, subject_hash = waiverHash(engagement, key),
// decided by the owner with fresh step-up and audited
// ('project.requirement_waived'). The older engagement-level row
// (subject_type 'engagement', written by manual onboarding before DEV-101)
// is NOT a waiver: it records why onboarding skipped the payment gate, not
// which commercial requirement was excused, so it fails closed here.

export const REQUIREMENTS = ['proposal_accepted', 'payment_verified', 'countersigned', 'onboarding_complete'] as const;
export type Requirement = (typeof REQUIREMENTS)[number];
export const WAIVABLE = ['payment_verified', 'countersigned'] as const;
export type WaivableRequirement = (typeof WAIVABLE)[number];

export interface Waiver { approvalId: string; reason: string; decidedBy: string; decidedByName: string | null; decidedAt: string }
export interface ReadinessItem { key: Requirement; met: boolean; waiver: Waiver | null }
export interface Readiness { items: ReadinessItem[]; ready: boolean; missing: Requirement[] }

export const waiverSubjectType = (r: WaivableRequirement) => `project_requirement:${r}`;
/** Binds a waiver to one engagement and one requirement. */
export const waiverHash = (engagementId: string, r: WaivableRequirement) => contentHash({ engagement_id: engagementId, requirement: r });

const isWaivable = (k: string): k is WaivableRequirement => (WAIVABLE as readonly string[]).includes(k);

/** Readiness for many engagements of one organization (same rules as
 *  projectReadiness; one query per fact, not per engagement). */
export async function projectReadinessMany(q: Queryable, orgId: string, engagementIds: string[]): Promise<Map<string, Readiness>> {
  const out = new Map<string, Readiness>();
  if (!engagementIds.length) return out;
  const facts = await many<{ id: string; proposal_accepted: boolean; payment_verified: boolean; countersigned: boolean; onboarding_complete: boolean }>(q,
    `select e.id,
            exists (select 1 from ops.proposal_versions pv where pv.organization_id=e.organization_id and pv.engagement_id=e.id
                     and pv.status='accepted' and pv.accepted_hash = pv.content_hash and pv.approved_hash = pv.content_hash) as proposal_accepted,
            exists (select 1 from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id
                     where s.organization_id=e.organization_id and s.engagement_id=e.id and i.sequence=1 and i.status='paid' and i.livemode = s.livemode) as payment_verified,
            exists (select 1 from ops.agreement_versions a where a.organization_id=e.organization_id and a.engagement_id=e.id and a.status='countersigned') as countersigned,
            exists (select 1 from ops.onboarding_checklists oc where oc.organization_id=e.organization_id and oc.engagement_id=e.id and oc.completed_at is not null) as onboarding_complete
       from ops.engagements e where e.organization_id=$1 and e.id = any($2::uuid[])`, [orgId, engagementIds]);
  const rows = await many<{ id: string; subject_type: string; subject_id: string; subject_hash: string; reason: string | null; decided_by: string | null; decided_by_name: string | null; decided_at: Date | null }>(q,
    `select a.id, a.subject_type, a.subject_id, a.subject_hash, a.reason, a.decided_by, a.decided_at,
            coalesce(m.display_name, m.email) as decided_by_name
       from ops.approvals a
       left join ops.memberships m on m.id=a.decided_by and m.organization_id=a.organization_id
      where a.organization_id=$1 and a.subject_id = any($2::uuid[]) and a.kind='manual_onboarding' and a.status='approved'
        and a.subject_type in ('project_requirement:payment_verified','project_requirement:countersigned')
      order by a.decided_at asc`, [orgId, engagementIds]);
  const waivers = new Map<string, Waiver>();
  for (const w of rows) {
    const key = w.subject_type.slice('project_requirement:'.length);
    // Fail closed: a waiver must be complete and bound to this engagement + requirement.
    if (!isWaivable(key) || !w.decided_by || !w.decided_at || !w.reason || w.reason.trim().length < 5) continue;
    if (w.subject_hash !== waiverHash(w.subject_id, key)) continue;
    const k = `${w.subject_id}:${key}`;
    if (!waivers.has(k)) waivers.set(k, { approvalId: w.id, reason: w.reason, decidedBy: w.decided_by, decidedByName: w.decided_by_name, decidedAt: new Date(w.decided_at).toISOString() });
  }
  for (const f of facts) {
    const items: ReadinessItem[] = REQUIREMENTS.map((key) => ({ key, met: f[key], waiver: isWaivable(key) ? waivers.get(`${f.id}:${key}`) ?? null : null }));
    const missing = items.filter((i) => !i.met && !i.waiver).map((i) => i.key);
    out.set(f.id, { items, ready: missing.length === 0, missing });
  }
  return out;
}

/** The authoritative project-readiness policy for one engagement. An
 *  engagement outside `orgId` reads as nothing met. */
export async function projectReadiness(q: Queryable, orgId: string, engagementId: string): Promise<Readiness> {
  const r = (await projectReadinessMany(q, orgId, [engagementId])).get(engagementId);
  if (r) return r;
  const items = REQUIREMENTS.map((key) => ({ key, met: false, waiver: null }));
  return { items, ready: false, missing: [...REQUIREMENTS] };
}
