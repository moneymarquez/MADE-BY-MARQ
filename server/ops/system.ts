import { many, one, migrationStatus } from './db';
import type { Ctx } from './context';
import { assertClientAccess, internal, requireRole } from './authz';
import { audit } from './audit';
import { ApiError, notFound } from './errors';
import { runManifest } from './config';

// Owner tools: the audit log, the system status view, and staff download of
// client onboarding uploads (DEV-006, DEV-009).

export interface AuditQuery {
  actorId?: string;
  action?: string;
  outcome?: 'allowed' | 'denied' | 'error' | 'succeeded';
  from?: string;
  to?: string;
  before?: string;
  limit?: number;
}

/** Owner-only, organization-scoped audit log, newest first. Rows are shown
 *  as stored: secrets and answers were already redacted when written. */
export async function auditLog(ctx: Ctx, q: AuditQuery) {
  const m = requireRole(ctx, 'owner');
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 200);
  const where = ['a.organization_id = $1'];
  const params: unknown[] = [m.organizationId];
  const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  if (q.actorId) add('a.actor_id = ?', q.actorId);
  if (q.action) add(`a.action like ? || '%'`, q.action);
  if (q.outcome) add('a.outcome = ?', q.outcome);
  if (q.from) add('a.occurred_at >= ?', q.from);
  if (q.to) add('a.occurred_at < ?', q.to);
  if (q.before) add('a.occurred_at < ?', q.before);
  params.push(limit + 1);
  const rows = await many<{ id: string; occurred_at: Date; actor_kind: string; actor_id: string | null; actor_name: string | null; action: string; outcome: string; subject_type: string | null; subject_id: string | null; metadata: unknown }>(ctx.db,
    `select a.id, a.occurred_at, a.actor_kind, a.actor_id, coalesce(mb.display_name, mb.email) as actor_name, a.action, a.outcome, a.subject_type, a.subject_id, a.metadata
       from ops.audit_events a left join ops.memberships mb on a.actor_kind = 'user' and mb.id = a.actor_id and mb.organization_id = a.organization_id
      where ${where.join(' and ')} order by a.occurred_at desc, a.id desc limit $${params.length}`, params);
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  return { events: page, nextBefore: more ? page[page.length - 1].occurred_at : null };
}

/** Owner-only system view: migrations, flags, provider modes, queue and the
 *  last signed webhook per provider. Names and states only, never secrets. */
export async function systemStatus(ctx: Ctx) {
  const m = requireRole(ctx, 'owner');
  let migrations: { applied: number; pending: string[]; drift: string[] } | { error: string };
  try {
    const s = await migrationStatus(ctx.db);
    migrations = { applied: s.applied.length, pending: s.pending, drift: s.drift };
  } catch {
    migrations = { error: 'unreachable' };
  }
  const queue = (await one<{ pending: number; dead: number; oldest_s: number | null }>(ctx.db,
    `select count(*) filter (where status in ('pending','leased'))::int pending, count(*) filter (where status='dead')::int dead,
            extract(epoch from now() - min(created_at) filter (where status in ('pending','leased')))::int oldest_s
       from ops.outbox_jobs where organization_id=$1`, [m.organizationId]))!;
  const webhooks = await many<{ provider: string; environment: string; last_received_at: Date; rejected_30d: number; reconcile_30d: number }>(ctx.db,
    `select provider, environment, max(received_at) last_received_at,
            count(*) filter (where outcome='rejected' and received_at > now() - interval '30 days')::int rejected_30d,
            count(*) filter (where outcome='needs_reconciliation' and received_at > now() - interval '30 days')::int reconcile_30d
       from ops.provider_receipts where organization_id=$1 group by provider, environment order by provider, environment`, [m.organizationId]);
  const manifest = runManifest(ctx.cfg) as Record<string, unknown>;
  return {
    environment: ctx.cfg.environment,
    version: ctx.cfg.version,
    providerMode: ctx.cfg.providerMode,
    authMode: ctx.cfg.auth.mode,
    storageMode: ctx.cfg.storage.mode,
    stripeMode: ctx.cfg.stripe.mode,
    flags: ctx.cfg.flags,
    embeddedWorker: manifest.embedded_worker,
    migrations,
    queue,
    webhooks,
  };
}

/** Staff download of a client's onboarding upload. Same scope as the client
 *  record; the file is streamed by the server, never a public URL. */
export async function onboardingFile(ctx: Ctx, itemId: string) {
  const m = internal(ctx);
  const it = await one<{ client_id: string; storage_key: string | null; title: string }>(ctx.db,
    `select ch.client_id, i.storage_key, i.title from ops.onboarding_items i join ops.onboarding_checklists ch on ch.id=i.checklist_id
      where i.id=$1 and i.organization_id=$2`, [itemId, m.organizationId]);
  if (!it) throw notFound('file');
  await assertClientAccess(ctx, ctx.db, it.client_id);
  if (!it.storage_key) throw notFound('file');
  const obj = await ctx.providers.storage.get(it.storage_key);
  if (!obj) throw new ApiError(503, 'storage_unavailable', 'The file is temporarily unavailable. Try again shortly.');
  await audit(ctx.db, ctx, { action: 'onboarding.file_download', subjectType: 'onboarding_item', subjectId: itemId, outcome: 'succeeded' });
  const name = it.storage_key.split('/').pop()!.replace(/^\d+-/, '');
  return { ...obj, filename: name };
}
