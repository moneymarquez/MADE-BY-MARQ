import type { Queryable } from './db';
import { actorOf, orgOf, type Ctx } from './context';

// Audit events carry operational metadata only. Anything that could be a
// secret, a token, questionnaire content or a provider payload is removed
// before it reaches the table, and email addresses are reduced to their
// domain. Applied recursively so nested objects can't smuggle values in.

const DROP = /(token|secret|password|passwd|api[_-]?key|authorization|cookie|answers?|payload|body|signature|card|iban|ssn)/i;
const EMAIL = /([^\s@"]+)@([^\s@"]+\.[^\s@"]+)/g;

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[depth]';
  if (typeof value === 'string') return value.replace(EMAIL, '***@$2').slice(0, 500);
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = DROP.test(k) ? '[redacted]' : redact(v, depth + 1);
    return out;
  }
  return value;
}

export interface AuditInput {
  action: string;
  subjectType?: string;
  subjectId?: string | null;
  outcome: 'allowed' | 'denied' | 'error' | 'succeeded';
  version?: number;
  scope?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  organizationId?: string | null;
}

export async function audit(q: Queryable, ctx: Pick<Ctx, 'principal' | 'correlationId'>, a: AuditInput): Promise<void> {
  const actor = actorOf(ctx.principal);
  await q.query(
    `insert into ops.audit_events (organization_id, actor_kind, actor_id, action, subject_type, subject_id, scope,
       subject_version, correlation_id, outcome, metadata)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      a.organizationId !== undefined ? a.organizationId : orgOf(ctx.principal),
      actor.kind,
      actor.id,
      a.action,
      a.subjectType ?? null,
      a.subjectId ?? null,
      JSON.stringify(redact(a.scope ?? {})),
      a.version ?? null,
      ctx.correlationId,
      a.outcome,
      JSON.stringify(redact(a.metadata ?? {})),
    ],
  );
}

/** Stable analytics event (see docs/crm/metric-dictionary.md). Deduplicated
 *  by `dedupeKey`, so retries never double count. */
export async function emitEvent(
  q: Queryable,
  e: { organizationId: string; name: string; dedupeKey: string; engagementId?: string | null; clientId?: string | null; isDemo?: boolean; props?: Record<string, unknown>; occurredAt?: Date },
): Promise<void> {
  await q.query(
    `insert into ops.domain_events (organization_id, name, engagement_id, client_id, dedupe_key, is_demo, props, occurred_at)
     values ($1,$2,$3,$4,$5,$6,$7,coalesce($8, now())) on conflict (organization_id, dedupe_key) do nothing`,
    [e.organizationId, e.name, e.engagementId ?? null, e.clientId ?? null, e.dedupeKey, e.isDemo ?? false, JSON.stringify(redact(e.props ?? {})), e.occurredAt ?? null],
  );
}
