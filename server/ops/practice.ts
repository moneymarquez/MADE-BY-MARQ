import type { Queryable, Tx } from './db';
import { one } from './db';
import type { Ctx } from './context';
import { audit } from './audit';
import { normalizeName } from './crypto';

// Practice environment (D-30, option A). A practice client is a client with
// `is_demo = true`. Work on it is safe by construction: it can NEVER send,
// charge, sign, spend or reach a live provider or model. This is enforced
// here, in code, at every exit point — the UI only reflects it:
//   - every outbox job handler (the provider layer, `wrapProvider` in
//     jobs.ts) refuses a job whose subject belongs to a practice client;
//   - the pay page never offers a checkout for a practice client;
//   - `authorizeExecution` denies external action classes on one;
//   - `agentGate` refuses agent runs in a practice project unless the
//     providers are fixtures (no live model call, no spend).
// Practice records are excluded from analytics by default.

export const PRACTICE_REASON = 'This is a practice (is_demo) client: messages, payments, signatures, spend and live provider calls are always refused.';
export const PRACTICE_CLIENT_NAME = 'Practice — Agent Academy';

export type PracticeRef =
  | { clientId: string }
  | { engagementId: string }
  | { projectId: string }
  | { taskId: string }
  | { deliveryId: string }
  | { agreementId: string }
  | { installmentId: string }
  | { appointmentId: string }
  | { proposalId: string };

/** The client behind a reference and whether it is a practice client.
 *  Unknown references resolve to null (callers decide; job guards let the
 *  handler report its own "not found"). */
export async function practiceOf(q: Queryable, ref: PracticeRef): Promise<{ clientId: string; isDemo: boolean } | null> {
  const [k, id] = Object.entries(ref)[0] as [string, string];
  const sql: Record<string, string> = {
    clientId: `select c.id, c.is_demo from ops.clients c where c.id=$1`,
    engagementId: `select c.id, c.is_demo from ops.engagements e join ops.clients c on c.id=e.client_id where e.id=$1`,
    projectId: `select c.id, c.is_demo from ops.projects p join ops.clients c on c.id=p.client_id where p.id=$1`,
    taskId: `select c.id, c.is_demo from ops.tasks t join ops.clients c on c.id=t.client_id where t.id=$1`,
    deliveryId: `select c.id, c.is_demo from ops.deliveries d join ops.clients c on c.id=d.client_id where d.id=$1`,
    agreementId: `select c.id, c.is_demo from ops.agreement_versions a join ops.clients c on c.id=a.client_id where a.id=$1`,
    installmentId: `select c.id, c.is_demo from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id join ops.clients c on c.id=s.client_id where i.id=$1`,
    appointmentId: `select c.id, c.is_demo from ops.appointments a join ops.clients c on c.id=a.client_id where a.id=$1`,
    proposalId: `select c.id, c.is_demo from ops.proposal_versions p join ops.clients c on c.id=p.client_id where p.id=$1`,
  };
  if (!sql[k] || typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const r = await one<{ id: string; is_demo: boolean }>(q, sql[k], [id]);
  return r ? { clientId: r.id, isDemo: r.is_demo } : null;
}

export async function isPractice(q: Queryable, ref: PracticeRef): Promise<boolean> {
  return (await practiceOf(q, ref))?.isDemo === true;
}

/** Payload keys of outbox jobs that name a client-bound subject. */
const JOB_KEYS = ['deliveryId', 'agreementId', 'installmentId', 'appointmentId', 'proposalId', 'projectId', 'engagementId', 'clientId', 'taskId'] as const;

/** The practice client an outbox job would act for, if any. */
export async function practiceJob(q: Queryable, payload: Record<string, unknown>): Promise<{ clientId: string; key: string } | null> {
  for (const k of JOB_KEYS) {
    const v = payload[k];
    if (typeof v !== 'string') continue;
    const p = await practiceOf(q, { [k]: v } as PracticeRef);
    if (p?.isDemo) return { clientId: p.clientId, key: k };
  }
  return null;
}

/** Records a refused external effect on a practice client. */
export async function auditPracticeRefusal(q: Queryable, ctx: Pick<Ctx, 'principal' | 'correlationId'>, a: { organizationId: string; action: string; subjectType: string; subjectId: string | null; clientId: string; detail?: Record<string, unknown> }) {
  await audit(q, ctx, { action: a.action, subjectType: a.subjectType, subjectId: a.subjectId, organizationId: a.organizationId, outcome: 'denied', metadata: { reason: 'practice_client', client_id: a.clientId, ...(a.detail ?? {}) } });
}

/** The organization's practice client, engagement and project (created once,
 *  with synthetic data only). The engagement skips the commercial steps
 *  ONLY because the client is a practice client; the reason is recorded. */
export async function ensurePracticeProject(c: Tx, ctx: Pick<Ctx, 'principal' | 'correlationId'>, orgId: string, actorId: string): Promise<{ clientId: string; engagementId: string; projectId: string; created: boolean }> {
  await c.query(`select pg_advisory_xact_lock(hashtext('practice:' || $1::text))`, [orgId]);
  const existing = await one<{ client_id: string; engagement_id: string; project_id: string }>(c,
    `select c.id as client_id, e.id as engagement_id, p.id as project_id from ops.clients c
       join ops.engagements e on e.client_id=c.id and e.is_demo join ops.projects p on p.engagement_id=e.id
      where c.organization_id=$1 and c.is_demo and c.normalized_name=$2 and c.archived_at is null order by p.created_at limit 1`, [orgId, normalizeName(PRACTICE_CLIENT_NAME)]);
  if (existing) return { clientId: existing.client_id, engagementId: existing.engagement_id, projectId: existing.project_id, created: false };
  let client = await one<{ id: string }>(c, `select id from ops.clients where organization_id=$1 and normalized_name=$2 and is_demo and archived_at is null`, [orgId, normalizeName(PRACTICE_CLIENT_NAME)]);
  client ??= (await one<{ id: string }>(c, `insert into ops.clients (organization_id, name, normalized_name, is_demo) values ($1,$2,$3,true) returning id`, [orgId, PRACTICE_CLIENT_NAME, normalizeName(PRACTICE_CLIENT_NAME)]))!;
  const seq = (await one<{ n: number }>(c, `select coalesce(max(sequence),0)+1 n from ops.engagements where client_id=$1`, [client.id]))!.n;
  const e = (await one<{ id: string }>(c,
    `insert into ops.engagements (organization_id, client_id, sequence, title, stage, is_demo, payment_gate, manual_onboarding_reason, manual_onboarding_by)
     values ($1,$2,$3,'Practice engagement (synthetic)','execution',true,false,'practice',$4) returning id`, [orgId, client.id, seq, actorId]))!;
  const p = (await one<{ id: string }>(c, `insert into ops.projects (organization_id, client_id, engagement_id, name, created_by) values ($1,$2,$3,'Practice project (synthetic)',$4) returning id`, [orgId, client.id, e.id, actorId]))!;
  await audit(c, ctx, { action: 'practice.project_create', subjectType: 'project', subjectId: p.id, organizationId: orgId, outcome: 'succeeded', metadata: { client_id: client.id, reason: 'practice' } });
  return { clientId: client.id, engagementId: e.id, projectId: p.id, created: true };
}
