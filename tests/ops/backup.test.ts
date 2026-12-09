import { execFileSync } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDb, migrationStatus, migrate, type Db } from '../../server/ops/db';
import { createTestDatabase, describeDb } from './harness';

// E03: the documented backup/restore procedure (ops/README.md) actually
// round-trips. Skipped when pg_dump is not installed.

const hasPgDump = (() => {
  try {
    execFileSync('pg_dump', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describeDb('backup and restore', () => {
  let src: { url: string; drop: () => Promise<void> };
  let dst: { url: string; drop: () => Promise<void> };
  let a: Db;
  let b: Db;
  beforeAll(async () => {
    src = await createTestDatabase();
    dst = await createTestDatabase();
    a = createDb(src.url, 3);
    b = createDb(dst.url, 3);
    // Fixture setup, not the procedure under test: migrating the source
    // database here keeps it out of the test's own time budget.
    await migrate(a);
  }, 30_000);
  afterAll(async () => {
    await a?.end();
    await b?.end();
    await src?.drop();
    await dst?.drop();
  });

  // Four external processes (two dumps, two restores) against a real
  // server. Measured in CI at 2.1-3.6 s, so vitest's 5 s default, meant for
  // in-process tests, leaves little headroom on a loaded runner. 20 s still
  // fails fast on a real hang.
  it.runIf(hasPgDump)('pg_dump (custom format) of schema ops + ledger restores with identical data and no pending migrations', { timeout: 20_000 }, async () => {
    const org = (await a.query(`insert into ops.organizations (slug,name) values ('mbm','MBM') returning id`)).rows[0].id;
    await a.query(`insert into ops.clients (organization_id, name, normalized_name) values ($1,'Acme','acme'), ($1,'Bloom','bloom')`, [org]);
    const dir = await mkdtemp(join(tmpdir(), 'ops-backup-'));
    // Two files: pg_dump's --table would otherwise override --schema.
    const data = join(dir, 'ops-schema.dump');
    const ledger = join(dir, 'ops-ledger.dump');
    execFileSync('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', '--schema=ops', `--file=${data}`, src.url]);
    execFileSync('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', '--table=public.ops_schema_migrations', `--file=${ledger}`, src.url]);
    for (const f of [data, ledger]) execFileSync('pg_restore', ['--no-owner', '--no-privileges', '--exit-on-error', `--dbname=${dst.url}`, f]);
    expect((await migrationStatus(b)).pending).toEqual([]);
    expect((await migrationStatus(b)).drift).toEqual([]);
    const names = (await b.query(`select name from ops.clients order by name`)).rows.map((r: { name: string }) => r.name);
    expect(names).toEqual(['Acme', 'Bloom']);
    // Constraints and triggers came back too.
    await expect(b.query(`insert into ops.clients (organization_id, name, normalized_name) values (gen_random_uuid(),'x','x')`)).rejects.toThrow(/foreign key/);
  });
});
