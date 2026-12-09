import { randomUUID } from 'node:crypto';
import type { Db, Queryable } from './db';
import { one, many, tx } from './db';

// Transactional outbox + durable worker.
//
//  enqueue   inside the business transaction; (organization_id, dedupe_key)
//            is unique, so the same semantic effect is queued once.
//  lease     FOR UPDATE SKIP LOCKED; an expired lease is re-claimable, so
//            a crashed worker's job resumes exactly once more.
//  complete  only by the current lease owner.
//  fail      bounded exponential backoff with jitter; after max_attempts
//            the job is dead-lettered (status 'dead').
//  replay    operator action: a dead job is re-queued as a NEW row that
//            points at the original (history is kept).

export interface OutboxJob {
  id: string;
  organization_id: string;
  kind: string;
  dedupe_key: string;
  payload: Record<string, unknown>;
  status: string;
  attempts: number;
  max_attempts: number;
  correlation_id: string;
  lease_owner: string | null;
}

export interface EnqueueInput {
  organizationId: string;
  kind: string;
  dedupeKey: string;
  payload?: Record<string, unknown>;
  correlationId: string;
  runAfter?: Date;
  maxAttempts?: number;
}

export async function enqueue(q: Queryable, j: EnqueueInput): Promise<{ id: string; created: boolean }> {
  const ins = await one<{ id: string }>(
    q,
    `insert into ops.outbox_jobs (organization_id, kind, dedupe_key, payload, correlation_id, run_after, max_attempts)
     values ($1,$2,$3,$4,$5,coalesce($6, now()),$7)
     on conflict (organization_id, dedupe_key) do nothing returning id`,
    [j.organizationId, j.kind, j.dedupeKey, JSON.stringify(j.payload ?? {}), j.correlationId, j.runAfter ?? null, j.maxAttempts ?? 8],
  );
  if (ins) return { id: ins.id, created: true };
  const existing = await one<{ id: string }>(q, 'select id from ops.outbox_jobs where organization_id = $1 and dedupe_key = $2', [j.organizationId, j.dedupeKey]);
  return { id: existing!.id, created: false };
}

export async function lease(db: Db, owner: string, limit = 10, leaseSeconds = 60): Promise<OutboxJob[]> {
  return many<OutboxJob>(
    db,
    `update ops.outbox_jobs j set status = 'leased', lease_owner = $1, lease_expires_at = now() + make_interval(secs => $3),
            attempts = j.attempts + 1
       where j.id in (
         select id from ops.outbox_jobs
          where (status = 'pending' and run_after <= now()) or (status = 'leased' and lease_expires_at < now())
          order by run_after
          for update skip locked
          limit $2)
     returning j.*`,
    [owner, limit, leaseSeconds],
  );
}

export async function complete(q: Queryable, id: string, owner: string): Promise<boolean> {
  const r = await q.query(
    `update ops.outbox_jobs set status = 'done', completed_at = now(), lease_owner = null, lease_expires_at = null, last_error = null
      where id = $1 and status = 'leased' and lease_owner = $2`,
    [id, owner],
  );
  return r.rowCount === 1;
}

export function backoffSeconds(attempts: number, rand = Math.random()): number {
  const base = Math.min(3600, 5 * 2 ** Math.max(0, attempts - 1));
  return Math.round(base * (0.8 + 0.4 * rand));
}

export async function fail(q: Queryable, job: Pick<OutboxJob, 'id' | 'attempts' | 'max_attempts'>, owner: string, error: string, retryable = true): Promise<'retry' | 'dead'> {
  const dead = !retryable || job.attempts >= job.max_attempts;
  await q.query(
    `update ops.outbox_jobs set status = $3, last_error = $4, lease_owner = null, lease_expires_at = null,
            run_after = now() + make_interval(secs => $5)
      where id = $1 and lease_owner = $2`,
    [job.id, owner, dead ? 'dead' : 'pending', error.slice(0, 500), dead ? 0 : backoffSeconds(job.attempts)],
  );
  return dead ? 'dead' : 'retry';
}

export async function replay(db: Db, organizationId: string, id: string, correlationId: string): Promise<string> {
  return tx(db, async (c) => {
    const job = await one<OutboxJob>(c, `select * from ops.outbox_jobs where id = $1 and organization_id = $2 for update`, [id, organizationId]);
    if (!job) throw new Error('not_found');
    if (job.status !== 'dead') throw new Error('not_dead');
    const newKey = `${job.dedupe_key}#replay:${randomUUID()}`;
    await c.query(`update ops.outbox_jobs set status = 'cancelled', last_error = coalesce(last_error,'') || ' [replayed]' where id = $1`, [id]);
    const r = await one<{ id: string }>(
      c,
      `insert into ops.outbox_jobs (organization_id, kind, dedupe_key, payload, correlation_id, max_attempts, replayed_from)
       values ($1,$2,$3,$4,$5,$6,$7) returning id`,
      [organizationId, job.kind, newKey, JSON.stringify(job.payload), correlationId, job.max_attempts, id],
    );
    return r!.id;
  });
}

export type JobHandler = (job: OutboxJob, helpers: { db: Db; owner: string }) => Promise<void>;

/** Raised by a handler when retrying cannot help (bad payload, permanent
 *  provider rejection). The job dead-letters immediately. */
export class PermanentJobError extends Error {}

export async function runOnce(db: Db, handlers: Record<string, JobHandler>, owner: string, limit = 10): Promise<{ done: number; retried: number; dead: number }> {
  const jobs = await lease(db, owner, limit);
  const out = { done: 0, retried: 0, dead: 0 };
  for (const job of jobs) {
    const h = handlers[job.kind];
    try {
      if (!h) throw new PermanentJobError(`no handler for ${job.kind}`);
      await h(job, { db, owner });
      if (await complete(db, job.id, owner)) out.done++;
    } catch (err) {
      const r = await fail(db, job, owner, (err as Error).message ?? String(err), !(err instanceof PermanentJobError));
      if (r === 'dead') out.dead++;
      else out.retried++;
    }
  }
  return out;
}
