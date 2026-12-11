import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDb, migrate, migrationStatus, readMigrations, rollbackTo, MIGRATIONS_DIR, type Db } from '../../server/ops/db';
import { createTestDatabase, describeDb } from './harness';

// A01/E03: versioned, checksummed, reversible migrations; concurrent migrators;
// drift detection; tenant integrity enforced by the database itself.

describeDb('migrations', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let url: string;
  beforeAll(async () => {
    const t = await createTestDatabase();
    drop = t.drop;
    url = t.url;
    db = createDb(t.url, 5);
  });
  afterAll(async () => { await db?.end(); await drop?.(); });

  it('every up migration has a down migration', async () => {
    const files = await readMigrations();
    expect(files.length).toBeGreaterThanOrEqual(5);
    for (const f of files) expect(f.down, `${f.id} has no .down.sql`).toBeTruthy();
  });

  it('two concurrent migrators apply each migration exactly once', async () => {
    const [a, b] = await Promise.all([migrate(db), migrate(db)]);
    const files = await readMigrations();
    expect([...a, ...b].sort()).toEqual(files.map((f) => f.id).sort());
    const st = await migrationStatus(db);
    expect(st.pending).toEqual([]);
    expect(st.drift).toEqual([]);
    expect(await migrate(db)).toEqual([]); // idempotent
  });

  it('rolls all the way down and back up cleanly', async () => {
    const rolled = await rollbackTo(db, null);
    expect(rolled.length).toBeGreaterThanOrEqual(5);
    const s = await db.query(`select count(*)::int n from information_schema.schemata where schema_name='ops'`);
    expect(s.rows[0].n).toBe(0);
    await migrate(db);
    expect((await migrationStatus(db)).pending).toEqual([]);
  });

  it('upgrades a database at 0025 (production today) with existing data to the latest schema', async () => {
    // The production database stops at 0025_ai_workspace; the master run adds 0027–0033.
    await migrate(db);
    await rollbackTo(db, '0025_ai_workspace');
    const org = (await db.query(`insert into ops.organizations (name, slug) values ('Upgrade Org', 'upgrade-org') returning id`)).rows[0].id;
    const client = (await db.query(`insert into ops.clients (organization_id, name, normalized_name) values ($1, 'Existing Client', 'existing client') returning id`, [org])).rows[0].id;
    const applied = await migrate(db);
    expect(applied.length).toBeGreaterThan(0);
    expect(applied.every((id) => id > '0025_ai_workspace')).toBe(true);
    expect((await migrationStatus(db)).pending).toEqual([]);
    expect((await db.query(`select name from ops.clients where id=$1`, [client])).rows[0].name).toBe('Existing Client');
    await db.query(`delete from ops.clients where id=$1`, [client]);
    await db.query(`delete from ops.organizations where id=$1`, [org]);
  });

  it('a migrator on a fresh connection applies files that rely on the search path (resume after 0023)', async () => {
    await rollbackTo(db, '0023_lead_qualification');
    // A new pool: no connection has run an earlier file's `set search_path`.
    const fresh = createDb(url, 2);
    try {
      const applied = await migrate(fresh);
      expect(applied[0]).toBe('0024_lead_intelligence');
      expect((await migrationStatus(fresh)).pending).toEqual([]);
    } finally {
      await fresh.end();
    }
  });

  it('refuses to run when an applied migration changed on disk', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ops-mig-'));
    await cp(MIGRATIONS_DIR, dir, { recursive: true });
    const first = (await readMigrations(dir))[0];
    const path = join(dir, `${first.id}.sql`);
    await writeFile(path, (await readFile(path, 'utf8')) + '\n-- edited after release\n');
    expect((await migrationStatus(db, dir)).drift).toEqual([first.id]);
    await expect(migrate(db, dir)).rejects.toThrow(/changed on disk/);
  });

  it('composite tenant keys stop cross-organization references', async () => {
    const o1 = (await db.query(`insert into ops.organizations (slug,name) values ('t1','T1') returning id`)).rows[0].id;
    const o2 = (await db.query(`insert into ops.organizations (slug,name) values ('t2','T2') returning id`)).rows[0].id;
    const c2 = (await db.query(`insert into ops.clients (organization_id, name, normalized_name) values ($1,'C','c') returning id`, [o2])).rows[0].id;
    await expect(db.query(`insert into ops.engagements (organization_id, client_id, sequence, title) values ($1,$2,1,'E')`, [o1, c2])).rejects.toThrow(/foreign key/);
    // One open engagement per client.
    await db.query(`insert into ops.engagements (organization_id, client_id, sequence, title) values ($1,$2,1,'E')`, [o2, c2]);
    await expect(db.query(`insert into ops.engagements (organization_id, client_id, sequence, title) values ($1,$2,2,'E2')`, [o2, c2])).rejects.toThrow(/engagements_one_open/);
  });

  it('audit events are append-only: update, delete and truncate are refused', async () => {
    const id = (await db.query(`insert into ops.audit_events (actor_kind, action, correlation_id, outcome) values ('system','test.append','c1','succeeded') returning id`)).rows[0].id;
    await expect(db.query(`update ops.audit_events set outcome='denied' where id=$1`, [id])).rejects.toThrow(/append-only/);
    await expect(db.query(`delete from ops.audit_events where id=$1`, [id])).rejects.toThrow(/append-only/);
    await expect(db.query(`truncate ops.audit_events`)).rejects.toThrow(/append-only/);
  });
});
