import pg from 'pg';
import { readdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

// Postgres access for the ops surface. One pool per process; every
// business change goes through `tx`, which is also where outbox rows and
// audit events are written so they commit or roll back together.

export type Db = pg.Pool;
export type Tx = pg.PoolClient;
export type Queryable = Pick<pg.PoolClient, 'query'>;

export function createDb(url: string, max = 10): Db {
  const pool = new pg.Pool({ connectionString: url, max, application_name: 'mbm-ops' });
  // Never let an idle-client error crash the process.
  pool.on('error', () => {});
  return pool;
}

export async function tx<T>(db: Db, fn: (c: Tx) => Promise<T>, isolation: 'read committed' | 'serializable' = 'read committed'): Promise<T> {
  const client = await db.connect();
  try {
    await client.query(`begin isolation level ${isolation}`);
    await client.query('set local search_path = ops, public');
    const out = await fn(client);
    await client.query('commit');
    return out;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function one<T extends pg.QueryResultRow>(q: Queryable, sql: string, params: unknown[] = []): Promise<T | undefined> {
  const r = await q.query<T>(sql, params);
  return r.rows[0];
}

export async function many<T extends pg.QueryResultRow>(q: Queryable, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await q.query<T>(sql, params)).rows;
}

// ── Migrations ──────────────────────────────────────────────────────────
// Files in ops/db/migrations named NNNN_name.sql, applied in order, each in
// its own transaction, recorded with a checksum. A changed checksum for an
// applied file is a hard error (history must not be rewritten). Down files
// (NNNN_name.down.sql) are used only by `rollbackTo`.

export const MIGRATIONS_DIR = join(process.cwd(), 'ops', 'db', 'migrations');

interface MigrationFile { id: string; up: string; down?: string; checksum: string }

export async function readMigrations(dir = MIGRATIONS_DIR): Promise<MigrationFile[]> {
  const names = (await readdir(dir)).sort();
  const files: MigrationFile[] = [];
  for (const n of names) {
    const m = /^(\d{4}_[a-z0-9_]+)\.sql$/.exec(n);
    if (!m) continue;
    const up = await readFile(join(dir, n), 'utf8');
    const downName = `${m[1]}.down.sql`;
    const down = names.includes(downName) ? await readFile(join(dir, downName), 'utf8') : undefined;
    files.push({ id: m[1], up, down, checksum: createHash('sha256').update(up).digest('hex') });
  }
  return files;
}

// `create table if not exists` races when two containers start at once
// (both pass the existence check, one hits a catalog unique violation), so
// ledger creation takes the same advisory lock as applying migrations.
async function ensureLedger(db: Db): Promise<void> {
  const exists = await one(db, `select to_regclass('public.ops_schema_migrations') t`);
  if ((exists as { t: string | null } | undefined)?.t) return;
  const c = await db.connect();
  try {
    await c.query('begin');
    await c.query('select pg_advisory_xact_lock(7262021)');
    await c.query(`create table if not exists public.ops_schema_migrations (
      id text primary key, checksum text not null, applied_at timestamptz not null default now())`);
    await c.query('commit');
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export async function migrationStatus(db: Db, dir = MIGRATIONS_DIR): Promise<{ applied: string[]; pending: string[]; drift: string[] }> {
  await ensureLedger(db);
  const files = await readMigrations(dir);
  const rows = await many<{ id: string; checksum: string }>(db, 'select id, checksum from public.ops_schema_migrations order by id');
  const byId = new Map(rows.map((r) => [r.id, r.checksum]));
  return {
    applied: rows.map((r) => r.id),
    pending: files.filter((f) => !byId.has(f.id)).map((f) => f.id),
    drift: files.filter((f) => byId.has(f.id) && byId.get(f.id) !== f.checksum).map((f) => f.id),
  };
}

export async function migrate(db: Db, dir = MIGRATIONS_DIR): Promise<string[]> {
  await ensureLedger(db);
  const status = await migrationStatus(db, dir);
  if (status.drift.length) throw new Error(`Applied migrations changed on disk: ${status.drift.join(', ')}`);
  const files = await readMigrations(dir);
  const applied: string[] = [];
  for (const f of files) {
    if (!status.pending.includes(f.id)) continue;
    const client = await db.connect();
    try {
      await client.query('begin');
      // Serialize concurrent migrators (two containers starting at once).
      await client.query('select pg_advisory_xact_lock(7262021)');
      // Some migration files rely on the schema search path instead of
      // qualifying names; a pooled connection that never ran an earlier
      // file's `set search_path` would otherwise miss schema ops. Set it for
      // every migration (files that set it themselves still win).
      await client.query('set local search_path to ops, public');
      const done = await one(client, 'select 1 from public.ops_schema_migrations where id = $1', [f.id]);
      if (!done) {
        await client.query(f.up);
        await client.query('insert into public.ops_schema_migrations (id, checksum) values ($1, $2)', [f.id, f.checksum]);
        applied.push(f.id);
      }
      await client.query('commit');
    } catch (err) {
      await client.query('rollback').catch(() => {});
      throw new Error(`Migration ${f.id} failed: ${(err as Error).message}`);
    } finally {
      client.release();
    }
  }
  return applied;
}

/** Roll back every applied migration after `targetId` (exclusive), newest
 *  first. `targetId = null` rolls back everything. */
export async function rollbackTo(db: Db, targetId: string | null, dir = MIGRATIONS_DIR): Promise<string[]> {
  await ensureLedger(db);
  const files = await readMigrations(dir);
  const rows = await many<{ id: string }>(db, 'select id from public.ops_schema_migrations order by id desc');
  const rolled: string[] = [];
  for (const r of rows) {
    if (targetId !== null && r.id <= targetId) break;
    const f = files.find((x) => x.id === r.id);
    if (!f?.down) throw new Error(`No down migration for ${r.id}`);
    await tx(db, async (c) => {
      await c.query(f.down as string);
      await c.query('delete from public.ops_schema_migrations where id = $1', [r.id]);
    });
    rolled.push(r.id);
  }
  return rolled;
}
