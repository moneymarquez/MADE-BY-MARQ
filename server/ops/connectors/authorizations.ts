import type { Ctx } from '../context';
import type { Queryable, Tx } from '../db';
import { one, many, tx } from '../db';
import { requestApproval } from '../commercial';
import { requireRole } from '../authz';
import { audit } from '../audit';
import { conflict, denied, notFound } from '../errors';
import { contentHash, newToken, sha256hex } from '../crypto';
import { authorizeExecution, recordExecutionUsage, type ActionClass, type Subject } from '../execution';
import {
  AUTHORIZATION_TTL_MS, actionPayloadHash, refuse,
  type ActionPayload, type AuthorizationClaim, type AuthorizationStore, type ConnectorAuthorization, type ConnectorScope, type Family,
} from './base';

// Durable, single-use connector action authorizations and the N-02
// spend-, publish- and DNS-bound owner approvals (FG-109).
//
//   request   authorizeConnectorAction (index.ts) computes the exact payload
//             of the call (account, audience/target, budget ceiling,
//             content) with the same guard rule the adapter uses, asks
//             authorizeExecution, and stores one row here. If the class is
//             external (external_send, spend, deploy, code_change) or the
//             gate says needs_approval (every_action / above_threshold),
//             it opens an owner approval of kind ad_change, publish or
//             dns_change bound to the payload hash and an approval expiry.
//   approve   approvals.decide (owner + fresh step-up + matching hash) calls
//             applyConnectorActionDecision.
//   issue     issueConnectorAuthorization re-checks the gate, the approval
//             and the hash, and issues ONE bearer token. Only its sha-256
//             is stored. The raw token never crosses HTTP.
//   consume   the guarded adapter method claims the token atomically
//             (`update ... where consumed_at is null and expires_at > now()
//             returning`) after checking it is unaltered, for this
//             installation/connector/class, and that the call's payload
//             hashes to the approved one.

/** Guarded connector methods and the approval kind each needs. */
export const CONNECTOR_ACTIONS = {
  'ads.createPausedCampaign': { family: 'ads', kind: 'ad_change' },
  'ads.pauseCampaign': { family: 'ads', kind: 'ad_change' },
  'social.createPost': { family: 'social', kind: 'publish' },
  'site.applyDnsChange': { family: 'site', kind: 'dns_change' },
} as const satisfies Record<string, { family: Family; kind: string }>;
export type ConnectorActionMethod = keyof typeof CONNECTOR_ACTIONS;
export const CONNECTOR_APPROVAL_KINDS = ['ad_change', 'publish', 'dns_change'] as const;
export const APPROVAL_TTL_DEFAULT_MINUTES = 24 * 60;
export const APPROVAL_TTL_MAX_MINUTES = 7 * 24 * 60;

export interface AuthorizationRow {
  id: string; organization_id: string; client_id: string; installation_id: string; connector_key: string; family: string; method: string;
  approval_kind: string; action_class: string; subject_kind: string; subject_id: string; provider_account_ref: string; target: string | null;
  budget_minor: string; content: unknown; payload_hash: string; status: string; approval_id: string | null; approval_expires_at: Date;
  grant_id: string | null; decision: Record<string, unknown>; token_hash: string | null; issued_at: Date | null; expires_at: Date | null;
  consumed_at: Date | null; completed_at: Date | null; created_at: Date;
}

/** Who may use connectors: owner/manager people, or a system/agent
 *  principal of the organization (executors). Clients and staff never. */
export function connectorOrg(ctx: Ctx): string {
  const p = ctx.principal;
  if (p.kind === 'user') return requireRole(ctx, 'owner', 'manager').organizationId;
  if ((p.kind === 'system' || p.kind === 'agent') && p.organizationId) return p.organizationId;
  throw denied();
}

export async function loadInstallation(q: Queryable, orgId: string, installationId: string) {
  const row = await one<{ id: string; client_id: string; status: string; module_code: string }>(q,
    `select i.id, i.client_id, i.status, a.code as module_code from ops.client_module_installations i
       join ops.automation_module_versions v on v.id=i.module_version_id join ops.automation_modules a on a.id=v.module_id
     where i.id=$1 and i.organization_id=$2`, [installationId, orgId]);
  if (!row) throw notFound('installation');
  if (row.status === 'retired') throw conflict('retired', 'This installation is retired.');
  return row;
}

const payloadOfRow = (r: AuthorizationRow): ActionPayload => ({ accountRef: r.provider_account_ref, target: r.target, budgetMinor: Number(r.budget_minor), content: r.content ?? null });
const rowPayloadHash = (r: AuthorizationRow) => actionPayloadHash({
  organizationId: r.organization_id, clientId: r.client_id, installationId: r.installation_id, connectorKey: r.connector_key, method: r.method, actionClass: r.action_class, payload: payloadOfRow(r),
});
/** What the owner's approval is bound to: the row, its payload hash, who
 *  acts, and the approval expiry. */
export const approvalSubjectHash = (r: Pick<AuthorizationRow, 'id' | 'payload_hash' | 'approval_kind' | 'subject_kind' | 'subject_id' | 'approval_expires_at'>) => contentHash({
  authorization_id: r.id, payload_hash: r.payload_hash, kind: r.approval_kind, subject_kind: r.subject_kind, subject_id: r.subject_id,
  approval_expires_at: new Date(r.approval_expires_at).toISOString(),
});

const subjectId = (s: Subject) => (s.kind === 'agent' ? s.agentId : s.membershipId);
const subjectOf = (r: AuthorizationRow): Subject => (r.subject_kind === 'agent' ? { kind: 'agent', agentId: r.subject_id } : { kind: 'membership', membershipId: r.subject_id });

/** The acting subject when the caller names none: the signed-in member, or the agent principal. */
export function defaultSubject(ctx: Ctx): Subject {
  const p = ctx.principal;
  if (p.kind === 'user' && p.membership) return { kind: 'membership', membershipId: p.membership.id };
  if (p.kind === 'agent') return { kind: 'agent', agentId: p.agentId };
  throw conflict('subject_required', 'Say who performs this action.');
}

export interface StoreRequestInput {
  orgId: string;
  installation: { id: string; client_id: string; module_code: string };
  connectorKey: string;
  method: ConnectorActionMethod;
  actionClass: ActionClass;
  subject: Subject;
  payload: ActionPayload;
  approvalTtlMinutes: number;
}

/** Asks the gate and records the request; opens an owner approval when one
 *  is needed. Called by authorizeConnectorAction after it computed the payload. */
export async function recordActionRequest(ctx: Ctx, i: StoreRequestInput) {
  const spec = CONNECTOR_ACTIONS[i.method];
  const decision = await authorizeExecution(ctx, i.orgId, { subject: i.subject, itemOrModuleCode: i.installation.module_code, actionClass: i.actionClass, estimatedCostMinor: i.payload.budgetMinor, scope: 'automation_module', clientId: i.installation.client_id });
  const payloadHash = actionPayloadHash({ organizationId: i.orgId, clientId: i.installation.client_id, installationId: i.installation.id, connectorKey: i.connectorKey, method: i.method, actionClass: i.actionClass, payload: i.payload });
  const auditBase = { action: 'connector.authorize_request', subjectType: 'module_installation', subjectId: i.installation.id, organizationId: i.orgId, scope: { client_id: i.installation.client_id } };
  const meta = { method: i.method, connector: i.connectorKey, action_class: i.actionClass, budget_minor: i.payload.budgetMinor, payload_hash: payloadHash, gate: decision.decision };
  if (decision.decision === 'denied') {
    await audit(ctx.db, ctx, { ...auditBase, outcome: 'denied', metadata: { ...meta, reasons: decision.reasons } });
    return { status: 'denied' as const, decision, authorizationId: null, approvalId: null, payloadHash, subjectHash: null, approvalExpiresAt: null };
  }
  // External classes always need the owner; so does a grant whose policy
  // asks for approval (every_action, above_threshold over the threshold).
  const needsApproval = decision.decision === 'needs_approval' || ['external_send', 'spend', 'deploy', 'code_change'].includes(i.actionClass);
  const approvalExpiresAt = new Date(ctx.now().getTime() + i.approvalTtlMinutes * 60_000);
  const p = ctx.principal;
  const requestedBy = p.kind === 'user' ? p.membership?.id ?? null : p.kind === 'agent' ? p.agentId : null;
  return tx(ctx.db, async (c) => {
    const row = (await one<AuthorizationRow>(c,
      `insert into ops.connector_action_authorizations (organization_id, client_id, installation_id, connector_key, family, method, approval_kind, action_class,
         subject_kind, subject_id, provider_account_ref, target, budget_minor, content, payload_hash, status, approval_expires_at, grant_id, decision, requested_by, requested_by_kind)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16,$17,$18,$19,$20,$21) returning *`,
      [i.orgId, i.installation.client_id, i.installation.id, i.connectorKey, spec.family, i.method, spec.kind, i.actionClass, i.subject.kind, subjectId(i.subject),
        i.payload.accountRef, i.payload.target, i.payload.budgetMinor, JSON.stringify(i.payload.content ?? null), payloadHash, needsApproval ? 'awaiting_approval' : 'approved',
        approvalExpiresAt.toISOString(), decision.grantId, JSON.stringify({ decision: decision.decision, reasons: decision.reasons, mode: decision.mode, post_review: decision.postReview }),
        requestedBy, p.kind === 'agent' ? 'agent' : p.kind === 'user' ? 'user' : 'system']))!;
    const subjectHash = approvalSubjectHash(row);
    let approvalId: string | null = null;
    if (needsApproval) {
      const a = await requestApproval(c, ctx, {
        organizationId: i.orgId, kind: spec.kind, subjectType: 'connector_action_authorization', subjectId: row.id, subjectHash,
        // What the owner sees in the queue (no secret is part of a payload).
        recipientScope: {
          client_id: i.installation.client_id, installation_id: i.installation.id, connector: i.connectorKey, method: i.method, action_class: i.actionClass,
          provider_account: i.payload.accountRef, target: i.payload.target, budget_minor: i.payload.budgetMinor, approval_expires_at: approvalExpiresAt.toISOString(), payload_hash: payloadHash,
        },
      });
      approvalId = a.id;
      await c.query(`update ops.connector_action_authorizations set approval_id=$2 where id=$1`, [row.id, a.id]);
    }
    await audit(c, ctx, { ...auditBase, outcome: 'succeeded', metadata: { ...meta, authorization_id: row.id, approval_id: approvalId, status: row.status } });
    return { status: needsApproval ? ('needs_approval' as const) : ('approved' as const), decision, authorizationId: row.id, approvalId, payloadHash, subjectHash, approvalExpiresAt: approvalExpiresAt.toISOString() };
  });
}

/** Called by approvals.decide (owner + fresh step-up + matching hash already checked). */
export async function applyConnectorActionDecision(c: Tx, ctx: Ctx, a: { id: string; subject_id: string; subject_hash: string; organization_id: string }, approve: boolean, _ownerId: string): Promise<string | null> {
  const r = await one<AuthorizationRow>(c, `select * from ops.connector_action_authorizations where id=$1 and organization_id=$2 for update`, [a.subject_id, a.organization_id]);
  if (!r) return 'the connector action no longer exists';
  const invalidate = async (why: string) => {
    if (r.status === 'awaiting_approval') await c.query(`update ops.connector_action_authorizations set status='invalidated', updated_at=now() where id=$1`, [r.id]);
    return why;
  };
  if (r.status !== 'awaiting_approval' || r.approval_id !== a.id) return 'the connector action is no longer waiting for this approval';
  if (rowPayloadHash(r) !== r.payload_hash || approvalSubjectHash(r) !== a.subject_hash) return invalidate('the connector action changed after it was requested');
  if (new Date(r.approval_expires_at).getTime() <= ctx.now().getTime()) return invalidate('the approval expired before it was decided');
  await c.query(`update ops.connector_action_authorizations set status=$2, updated_at=now() where id=$1`, [r.id, approve ? 'approved' : 'rejected']);
  await audit(c, ctx, { action: approve ? 'connector.action_approve' : 'connector.action_reject', subjectType: 'connector_action_authorization', subjectId: r.id, outcome: 'succeeded', metadata: { kind: r.approval_kind, method: r.method, payload_hash: r.payload_hash } });
  return null;
}

/** Issues the single-use token for an approved (or gate-allowed) action.
 *  Re-checks the gate, the approval, the hash and the expiry; issues at
 *  most once. Server-side only: the raw token is never sent over HTTP. */
export async function issueConnectorAuthorization(ctx: Ctx, authorizationId: string): Promise<ConnectorAuthorization> {
  const orgId = connectorOrg(ctx);
  const r = await one<AuthorizationRow>(ctx.db, `select * from ops.connector_action_authorizations where id=$1 and organization_id=$2`, [authorizationId, orgId]);
  if (!r) throw notFound('connector authorization');
  if (r.status === 'issued') throw conflict('already_issued', 'A token was already issued for this action; request a new authorization.');
  if (r.status === 'awaiting_approval') throw conflict('needs_approval', 'The owner has not approved this action yet.', { approval_id: r.approval_id });
  if (r.status !== 'approved') throw conflict('not_approved', `This action was ${r.status}; request a new authorization.`);
  if (new Date(r.approval_expires_at).getTime() <= ctx.now().getTime()) {
    await ctx.db.query(`update ops.connector_action_authorizations set status='invalidated', updated_at=now() where id=$1 and status='approved'`, [r.id]);
    throw conflict('expired', 'The approval expired; request a new authorization.');
  }
  if (rowPayloadHash(r) !== r.payload_hash) throw conflict('changed', 'The action changed after it was approved; request a new authorization.');
  if (r.approval_id) {
    const a = await one<{ status: string; subject_hash: string; kind: string }>(ctx.db, `select status, subject_hash, kind from ops.approvals where id=$1 and organization_id=$2`, [r.approval_id, orgId]);
    if (!a || a.status !== 'approved' || a.kind !== r.approval_kind || a.subject_hash !== approvalSubjectHash(r)) throw conflict('not_approved', 'The owner approval does not match this action.');
  }
  // The gate again: a grant revoked or a budget used up since the request stops it here.
  const inst = await loadInstallation(ctx.db, orgId, r.installation_id);
  const gate = await authorizeExecution(ctx, orgId, { subject: subjectOf(r), itemOrModuleCode: inst.module_code, actionClass: r.action_class, estimatedCostMinor: Number(r.budget_minor), scope: 'automation_module', clientId: inst.client_id });
  if (gate.decision === 'denied') throw conflict('denied', `The execution gate refused: ${gate.reasons.join(' ')}`);
  if (gate.decision === 'needs_approval' && !r.approval_id) throw conflict('needs_approval', 'This action now needs owner approval; request a new authorization.');
  const token = newToken(32);
  const expires = new Date(Math.min(ctx.now().getTime() + AUTHORIZATION_TTL_MS, new Date(r.approval_expires_at).getTime()));
  const upd = await one<{ id: string }>(ctx.db,
    `update ops.connector_action_authorizations set status='issued', token_hash=$2, issued_at=now(), expires_at=$3, grant_id=coalesce($4, grant_id), updated_at=now()
      where id=$1 and status='approved' returning id`, [r.id, sha256hex(token), expires.toISOString(), gate.grantId]);
  if (!upd) throw conflict('already_issued', 'A token was already issued for this action; request a new authorization.');
  const grantId = gate.grantId ?? r.grant_id;
  await audit(ctx.db, ctx, { action: 'connector.authorize', subjectType: 'module_installation', subjectId: r.installation_id, organizationId: orgId, outcome: 'allowed', scope: { client_id: r.client_id },
    metadata: { decision_id: r.id, method: r.method, action_class: r.action_class, budget_minor: Number(r.budget_minor), payload_hash: r.payload_hash, grant_id: grantId, approval_id: r.approval_id } });
  return Object.freeze({
    decisionId: r.id, token, organizationId: orgId, installationId: r.installation_id, connectorKey: r.connector_key, actionClass: r.action_class as ActionClass,
    budgetMinor: Number(r.budget_minor), payloadHash: r.payload_hash, grantId, expiresAt: expires.toISOString(),
  });
}

/** The status of one authorization (never the token or its hash). */
export async function connectorAuthorizationStatus(ctx: Ctx, id: string) {
  const orgId = connectorOrg(ctx);
  const r = await one<AuthorizationRow & { approval_status: string | null }>(ctx.db,
    `select x.*, a.status as approval_status from ops.connector_action_authorizations x left join ops.approvals a on a.id=x.approval_id where x.id=$1 and x.organization_id=$2`, [id, orgId]);
  if (!r) throw notFound('connector authorization');
  const now = ctx.now().getTime();
  let state: string = r.status;
  if (r.status === 'issued') state = r.completed_at ? 'consumed' : r.consumed_at ? 'in_use' : new Date(r.expires_at!).getTime() <= now ? 'expired' : 'issued';
  else if ((r.status === 'awaiting_approval' || r.status === 'approved') && new Date(r.approval_expires_at).getTime() <= now) state = 'expired';
  return {
    id: r.id, status: state, kind: r.approval_kind, method: r.method, connector: r.connector_key, action_class: r.action_class,
    client_id: r.client_id, installation_id: r.installation_id, subject: subjectOf(r),
    payload: { provider_account: r.provider_account_ref, target: r.target, budget_minor: Number(r.budget_minor), content: r.content },
    payload_hash: r.payload_hash, approval_id: r.approval_id, approval_status: r.approval_status, approval_expires_at: r.approval_expires_at,
    issued_at: r.issued_at, expires_at: r.expires_at, consumed_at: r.completed_at ? r.consumed_at : null, decision: r.decision, created_at: r.created_at,
  };
}

export async function listConnectorAuthorizations(ctx: Ctx, installationId: string) {
  const orgId = connectorOrg(ctx);
  const rows = await many<{ id: string }>(ctx.db, `select id from ops.connector_action_authorizations where organization_id=$1 and installation_id=$2 order by created_at desc limit 200`, [orgId, installationId]);
  return Promise.all(rows.map((r) => connectorAuthorizationStatus(ctx, r.id)));
}

/** The durable store the guarded adapter claims tokens from. */
export function dbAuthorizationStore(ctx: Ctx): AuthorizationStore {
  return {
    async claim({ provider, scope, connectorKey, rule, input, payload }): Promise<AuthorizationClaim> {
      const auth = input.authorization as ConnectorAuthorization;
      const r = await one<AuthorizationRow>(ctx.db, `select * from ops.connector_action_authorizations where token_hash=$1`, [sha256hex(auth.token)]);
      if (!r) refuse(provider, 'the authorization was not issued by the execution gate.');
      const same = auth.decisionId === r.id && auth.organizationId === r.organization_id && auth.installationId === r.installation_id && auth.connectorKey === r.connector_key
        && auth.actionClass === r.action_class && auth.budgetMinor === Number(r.budget_minor) && auth.payloadHash === r.payload_hash
        && (auth.grantId ?? null) === (r.grant_id ?? null) && auth.expiresAt === new Date(r.expires_at!).toISOString();
      if (!same) refuse(provider, 'the authorization was altered.');
      if (r.completed_at) refuse(provider, 'the authorization was already used.');
      if (r.consumed_at) refuse(provider, 'the authorization is being used by another call.');
      if (new Date(r.expires_at!).getTime() <= ctx.now().getTime()) refuse(provider, 'the authorization expired.');
      if (r.organization_id !== scope.organizationId || r.installation_id !== scope.installationId || r.client_id !== scope.clientId) refuse(provider, 'the authorization is for a different installation.');
      if (r.connector_key !== connectorKey) refuse(provider, `the authorization is for ${r.connector_key}, not ${connectorKey}.`);
      if (r.method !== rule.method) refuse(provider, `the authorization is for ${r.method}, not ${rule.method}.`);
      if (!rule.classes.includes(r.action_class as ActionClass)) refuse(provider, `this needs a ${rule.classes.join(' or ')} authorization, not ${r.action_class}.`);
      if (rule.budget) {
        const b = input.budgetMinor;
        if (typeof b !== 'number' || !Number.isInteger(b) || b < 0) refuse(provider, 'budgetMinor (a whole, non-negative amount) is required.');
        if (b > Number(r.budget_minor)) refuse(provider, `budgetMinor ${b} is above the authorized ${r.budget_minor}.`);
      }
      const h = actionPayloadHash({ organizationId: scope.organizationId, clientId: scope.clientId, installationId: scope.installationId, connectorKey, method: rule.method, actionClass: r.action_class, payload });
      if (h !== r.payload_hash) refuse(provider, 'the action differs from what was approved (account, audience, budget, target or content changed); it needs a new approval.');
      // The atomic, cross-process claim: exactly one caller wins.
      const won = await one<{ claimed: string }>(ctx.db,
        `update ops.connector_action_authorizations set consumed_at=now(), updated_at=now()
          where id=$1 and status='issued' and consumed_at is null and expires_at > now() returning consumed_at::text as claimed`, [r.id]);
      if (!won) refuse(provider, 'the authorization was already used or expired.');
      return {
        async complete() {
          await ctx.db.query(`update ops.connector_action_authorizations set completed_at=now(), updated_at=now() where id=$1 and consumed_at=$2::timestamptz`, [r.id, won.claimed]);
          if (r.action_class === 'spend' && r.grant_id && Number(r.budget_minor) > 0) {
            await recordExecutionUsage(ctx.db, r.organization_id, { grantId: r.grant_id, code: `connector:${r.method}`, actionClass: 'spend', amountMinor: Number(r.budget_minor), idempotencyKey: `connector-authorization:${r.id}` });
          }
          await audit(ctx.db, ctx, { action: 'connector.consume', subjectType: 'module_installation', subjectId: r.installation_id, organizationId: r.organization_id, outcome: 'succeeded', scope: { client_id: r.client_id },
            metadata: { decision_id: r.id, method: r.method, action_class: r.action_class, budget_minor: Number(r.budget_minor), payload_hash: r.payload_hash } });
        },
        async release() {
          // A failed call did not use the authorization; a retry may.
          await ctx.db.query(`update ops.connector_action_authorizations set consumed_at=null, updated_at=now() where id=$1 and consumed_at=$2::timestamptz and completed_at is null`, [r.id, won.claimed]);
        },
      };
    },
  };
}

export type { ConnectorScope };
