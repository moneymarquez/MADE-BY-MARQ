import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDb, migrate, type Db } from '../../server/ops/db';
import { createTestDatabase, describeDb, TEST_DB } from './harness';

// N-04 (FG-104, FG-105): scripts/ops-backup.sh and scripts/ops-restore-drill.sh
// against the local Postgres. Synthetic data only; nothing leaves this host.
// Skipped, with the missing tool named, where the Postgres client tools or
// an encryption tool are not installed. CI's ops job provides pg_dump and
// pg_restore (docker exec wrappers, .github/workflows/ci.yml) and psql.

const BACKUP = join(process.cwd(), 'scripts', 'ops-backup.sh');
const DRILL = join(process.cwd(), 'scripts', 'ops-restore-drill.sh');
const has = (tool: string) => spawnSync('bash', ['-c', `command -v ${tool}`], { stdio: 'ignore' }).status === 0;
const missing = ['bash', 'psql', 'pg_dump', 'pg_restore', 'tar', 'sha256sum', 'openssl'].filter((t) => !has(t));
const hasAge = has('age') && has('age-keygen');
const ready = missing.length === 0;
const why = ready ? '' : ` (skipped: missing ${missing.join(', ')})`;

interface Run { status: number | null; stdout: string; stderr: string; json: Record<string, any> | null }
const allOutput: string[] = [];
function run(script: string, args: string[], env: Record<string, string>): Run {
  // Only what the script needs: PATH, HOME, TMPDIR and the given variables.
  const r = spawnSync('bash', [script, ...args], {
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '/tmp', TMPDIR: tmpdir(), ...env },
    encoding: 'utf8',
    timeout: 90_000,
  });
  allOutput.push(r.stdout, r.stderr);
  const last = r.stdout.trim().split('\n').pop() ?? '';
  let json = null;
  try { json = JSON.parse(last); } catch { /* not JSON */ }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

describeDb('ops backup scripts and restore drill' + why, () => {
  const roleName = `bk_${randomBytes(6).toString('hex')}`;
  const password = `pw-${randomBytes(12).toString('hex')}`;
  const passphrase = `pass-${randomBytes(16).toString('hex')}`;
  let ageSecret = '';
  let ageRecipient = '';
  let keyDir = '';
  const dbs: { url: string; drop: () => Promise<void> }[] = [];
  let src: { url: string; drop: () => Promise<void> };
  let srcUrl = '';
  let srcDb: Db;
  let dir = '';
  const withRole = (url: string) => {
    const u = new URL(url);
    u.username = roleName;
    u.password = password;
    return u.toString();
  };
  async function scratch(): Promise<string> {
    const d = await createTestDatabase();
    dbs.push(d);
    return withRole(d.url);
  }
  const encEnv = (): Record<string, string> => (hasAge ? { OPS_BACKUP_AGE_RECIPIENT: ageRecipient } : { OPS_BACKUP_PASSPHRASE: passphrase });
  const decEnv = (): Record<string, string> => (hasAge ? { OPS_BACKUP_AGE_IDENTITY_FILE: join(keyDir, 'key.txt') } : { OPS_BACKUP_PASSPHRASE: passphrase });
  async function keyFacts(db: Db) {
    const one = async (sql: string) => (await db.query(sql)).rows[0];
    return {
      organizations: Number((await one('select count(*) n from ops.organizations')).n),
      clients: Number((await one('select count(*) n from ops.clients')).n),
      engagements: Number((await one('select count(*) n from ops.engagements')).n),
      approvals: Number((await one('select count(*) n from ops.approvals')).n),
      ledger: (await db.query(`select currency, kind, sum(amount_minor)::text s from ops.ledger_entries group by 1, 2 order by 1, 2`)).rows,
    };
  }

  beforeAll(async () => {
    if (!ready) return;
    const admin = new pg.Client({ connectionString: TEST_DB });
    await admin.connect();
    // A role with a distinctive password, so the leak check below can look for it.
    await admin.query(`create role ${roleName} login superuser password '${password}'`);
    await admin.end();
    keyDir = await mkdtemp(join(tmpdir(), 'ops-bk-key-'));
    if (hasAge) {
      spawnSync('age-keygen', ['-o', join(keyDir, 'key.txt')], { stdio: 'ignore' });
      const key = await readFile(join(keyDir, 'key.txt'), 'utf8');
      ageSecret = /AGE-SECRET-KEY-\S+/.exec(key)![0];
      ageRecipient = /public key: (age1\S+)/.exec(key)![1];
    }
    src = await createTestDatabase();
    srcUrl = withRole(src.url);
    srcDb = createDb(src.url, 3);
    await migrate(srcDb);
    const q = (sql: string, p: unknown[] = []) => srcDb.query(sql, p);
    const orgs = [];
    for (const slug of ['mbm', 'other']) orgs.push((await q(`insert into ops.organizations (slug, name) values ($1, $1) returning id`, [slug])).rows[0].id);
    const clients = [];
    for (const [i, n] of ['Acme', 'Bloom', 'Cedar'].entries()) {
      clients.push((await q(`insert into ops.clients (organization_id, name, normalized_name) values ($1, $2, lower($2)) returning id`, [orgs[i % 2], n])).rows[0]);
    }
    const cl = await q(`select id, organization_id from ops.clients order by name limit 2`);
    for (const c of cl.rows) await q(`insert into ops.engagements (organization_id, client_id, sequence, title) values ($1, $2, 1, 'Scaling')`, [c.organization_id, c.id]);
    for (const k of ['proposal', 'countersign']) {
      await q(`insert into ops.approvals (organization_id, kind, subject_type, subject_id, subject_hash) values ($1, $2, 'proposal', gen_random_uuid(), 'h')`, [orgs[0], k]);
    }
    const ledger: [string, number, string][] = [['payment', 150000, 'usd'], ['payment', 99, 'usd'], ['refund', -5000, 'usd'], ['agent_cost', 731, 'eur']];
    for (const [i, [kind, amt, cur]] of ledger.entries()) {
      await q(`insert into ops.ledger_entries (organization_id, kind, amount_minor, currency, dedupe_key) values ($1, $2, $3, $4, $5)`, [orgs[0], kind, amt, cur, `k${i}`]);
    }
    dir = await mkdtemp(join(tmpdir(), 'ops-bk-dir-'));
  }, 60_000);

  afterAll(async () => {
    if (!ready) return;
    await srcDb?.end();
    for (const d of [src, ...dbs]) await d?.drop();
    const admin = new pg.Client({ connectionString: TEST_DB });
    await admin.connect();
    await admin.query(`drop role if exists ${roleName}`);
    await admin.end();
    for (const d of [dir, keyDir]) if (d) await rm(d, { recursive: true, force: true });
  });

  it.runIf(ready)('backs up a synthetic database, restores it into a new one, and counts and ledger sums match', { timeout: 120_000 }, async () => {
    const b = run(BACKUP, [], { OPS_DATABASE_URL: srcUrl, OPS_BACKUP_DIR: dir, ...encEnv() });
    expect(b.status, b.stderr).toBe(0);
    expect(b.json).toMatchObject({ ok: true, encryption: hasAge ? 'age' : 'openssl' });
    const manifest = JSON.parse(await readFile(join(dir, b.json!.manifest), 'utf8'));
    expect(manifest).toMatchObject({ file: b.json!.file, sha256: b.json!.sha256, migration_level: expect.stringMatching(/^\d{4}_/) });
    expect(manifest.stats.ledger_sums).toEqual({ 'eur:agent_cost': '731', 'usd:payment': '150099', 'usd:refund': '-5000' });

    const target = await scratch();
    const d = run(DRILL, [], { OPS_DATABASE_URL: srcUrl, OPS_RESTORE_DATABASE_URL: target, OPS_BACKUP_DIR: dir, ...decEnv() });
    expect(d.status, d.stdout + d.stderr).toBe(0);
    expect(d.json).toMatchObject({
      ok: true,
      backup: b.json!.file,
      recovery_point: manifest.created_at,
      checks: { archive_sha256: true, dump_sha256: true, stats_match: true, migration_status: { pending: [], drift: [] } },
      restored: { organizations: 2, clients: 3, engagements: 2, approvals: 2, ledger_entries: 4 },
    });
    for (const step of ['safety', 'verify_hash', 'decrypt', 'extract', 'restore_schema', 'restore_ledger', 'migration_status', 'integrity']) {
      expect(typeof d.json!.timings_ms[step]).toBe('number');
    }
    // Independent of the scripts: query both databases directly.
    const t = createDb(target, 2);
    try {
      expect(await keyFacts(t)).toEqual(await keyFacts(srcDb));
    } finally {
      await t.end();
    }
  });

  it.runIf(ready)('the openssl passphrase mode round-trips, and the files-based migration check agrees', { timeout: 120_000 }, async () => {
    const d2 = await mkdtemp(join(tmpdir(), 'ops-bk-ssl-'));
    try {
      const b = run(BACKUP, [], { OPS_DATABASE_URL: srcUrl, OPS_BACKUP_DIR: d2, OPS_BACKUP_PASSPHRASE: passphrase });
      expect(b.status, b.stderr).toBe(0);
      expect(b.json!.encryption).toBe('openssl');
      const wrong = run(DRILL, [], { OPS_RESTORE_DATABASE_URL: await scratch(), OPS_BACKUP_DIR: d2, OPS_BACKUP_PASSPHRASE: 'x'.repeat(24) });
      expect(wrong.status).toBe(1);
      expect(wrong.json).toMatchObject({ ok: false, failed_step: 'decrypt' });
      const d = run(DRILL, ['--migration-check', 'files'], { OPS_RESTORE_DATABASE_URL: await scratch(), OPS_BACKUP_DIR: d2, OPS_BACKUP_PASSPHRASE: passphrase });
      expect(d.status, d.stdout + d.stderr).toBe(0);
      expect(d.json!.checks.migration_status).toEqual({ method: 'files', pending: [], drift: [] });
    } finally {
      await rm(d2, { recursive: true, force: true });
    }
  });

  it.runIf(ready)('a tampered archive fails the hash check and nothing is restored', { timeout: 60_000 }, async () => {
    const d2 = await mkdtemp(join(tmpdir(), 'ops-bk-tamper-'));
    try {
      await cp(dir, d2, { recursive: true });
      const archive = (await readdir(d2)).find((f) => /\.tar\.(age|enc)$/.test(f))!;
      const bytes = await readFile(join(d2, archive));
      bytes[bytes.length >> 1] ^= 0xff;
      await writeFile(join(d2, archive), bytes);
      const target = await scratch();
      const d = run(DRILL, [], { OPS_RESTORE_DATABASE_URL: target, OPS_BACKUP_DIR: d2, ...decEnv() });
      expect(d.status).toBe(1);
      expect(d.json).toMatchObject({ ok: false, failed_step: 'verify_hash', checks: { archive_sha256: false } });
      const t = createDb(target, 1);
      try {
        expect((await t.query(`select count(*) n from pg_namespace where nspname = 'ops'`)).rows[0].n).toBe('0');
      } finally {
        await t.end();
      }
    } finally {
      await rm(d2, { recursive: true, force: true });
    }
  });

  it.runIf(ready)('a manifest whose counts disagree with the restored data fails the integrity check', { timeout: 60_000 }, async () => {
    const d2 = await mkdtemp(join(tmpdir(), 'ops-bk-counts-'));
    try {
      await cp(dir, d2, { recursive: true });
      const mf = (await readdir(d2)).find((f) => f.endsWith('.manifest.json'))!;
      const text = await readFile(join(d2, mf), 'utf8');
      await writeFile(join(d2, mf), text.replace('"usd:payment" : "150099"', '"usd:payment" : "150100"'));
      const d = run(DRILL, [], { OPS_RESTORE_DATABASE_URL: await scratch(), OPS_BACKUP_DIR: d2, ...decEnv() });
      expect(d.status).toBe(1);
      expect(d.json).toMatchObject({ ok: false, failed_step: 'integrity', checks: { stats_match: false, stats_mismatched_keys: ['ledger_sums'] } });
    } finally {
      await rm(d2, { recursive: true, force: true });
    }
  });

  it.runIf(ready)('the restore refuses the source database (and any non-empty database) as its target', { timeout: 60_000 }, async () => {
    const before = await keyFacts(srcDb);
    // Same URL as OPS_DATABASE_URL.
    const same = run(DRILL, [], { OPS_DATABASE_URL: srcUrl, OPS_RESTORE_DATABASE_URL: srcUrl, OPS_BACKUP_DIR: dir, ...decEnv() });
    expect(same.status).toBe(2);
    expect(same.json).toMatchObject({ ok: false, failed_step: 'safety' });
    // A different spelling of the same database, and no OPS_DATABASE_URL:
    // the manifest's source identity still catches it.
    const respelled = new URL(srcUrl);
    respelled.searchParams.set('application_name', 'drill');
    const alias = run(DRILL, [], { OPS_RESTORE_DATABASE_URL: respelled.toString(), OPS_BACKUP_DIR: dir, ...decEnv() });
    expect(alias.status).toBe(2);
    expect(alias.json).toMatchObject({ ok: false, failed_step: 'safety' });
    expect(alias.json!.error).toMatch(/refused/);
    // A database that already has schema ops.
    const used = await scratch();
    const first = run(DRILL, [], { OPS_RESTORE_DATABASE_URL: used, OPS_BACKUP_DIR: dir, ...decEnv() });
    expect(first.status, first.stdout + first.stderr).toBe(0);
    const again = run(DRILL, [], { OPS_RESTORE_DATABASE_URL: used, OPS_BACKUP_DIR: dir, ...decEnv() });
    expect(again.status).toBe(2);
    expect(again.json!.error).toMatch(/already has schema ops/);
    expect(await keyFacts(srcDb)).toEqual(before);
  });

  it.runIf(ready)('refuses to back up without encryption configured', () => {
    const r = run(BACKUP, [], { OPS_DATABASE_URL: srcUrl, OPS_BACKUP_DIR: dir });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/no encryption configured/);
  });

  it.runIf(ready)('retention: the dry run lists old backups without deleting; the real run keeps the newest and unrelated files', async () => {
    const d2 = await mkdtemp(join(tmpdir(), 'ops-bk-ret-'));
    try {
      const old = ['ops-20200101T000000Z.tar.age', 'ops-20200101T000000Z.manifest.json', 'ops-20200102T000000Z.tar.enc', 'ops-20200102T000000Z.manifest.json'];
      const keep = ['ops-20990101T000000Z.tar.age', 'ops-20990101T000000Z.manifest.json', 'notes.txt', 'ops-20200101T000000Z.tar.age.bak'];
      for (const f of [...old, ...keep]) await writeFile(join(d2, f), 'x');
      const dry = run(BACKUP, ['prune', '--retention-days', '30', '--dry-run'], { OPS_BACKUP_DIR: d2 });
      expect(dry.status, dry.stderr).toBe(0);
      expect(dry.json).toMatchObject({ ok: true, dry_run: true, retention_days: 30 });
      expect([...dry.json!.would_delete].sort()).toEqual([...old].sort());
      expect((await readdir(d2)).sort()).toEqual([...old, ...keep].sort());

      const real = run(BACKUP, ['prune', '--retention-days', '30'], { OPS_BACKUP_DIR: d2 });
      expect(real.status).toBe(0);
      expect((await readdir(d2)).sort()).toEqual([...keep].sort());

      // The newest backup survives even when it is older than the window.
      const d3 = await mkdtemp(join(tmpdir(), 'ops-bk-ret2-'));
      for (const f of old) await writeFile(join(d3, f), 'x');
      run(BACKUP, ['prune', '--retention-days', '1'], { OPS_BACKUP_DIR: d3 });
      expect((await readdir(d3)).sort()).toEqual(['ops-20200102T000000Z.manifest.json', 'ops-20200102T000000Z.tar.enc']);
      await rm(d3, { recursive: true, force: true });
    } finally {
      await rm(d2, { recursive: true, force: true });
    }
  });

  // Runs last: checks everything the scripts printed in this file.
  it.runIf(ready)('no secret value appears in any output, log or manifest', async () => {
    expect(allOutput.join('').length).toBeGreaterThan(1000);
    const manifests = await Promise.all((await readdir(dir)).filter((f) => f.endsWith('.json')).map((f) => readFile(join(dir, f), 'utf8')));
    const haystack = [...allOutput, ...manifests].join('\n');
    const secrets = [password, passphrase, srcUrl, encodeURIComponent(password)];
    if (ageSecret) secrets.push(ageSecret);
    for (const s of secrets) expect(haystack.includes(s), 'a secret value was printed').toBe(false);
    expect(haystack).not.toMatch(/AGE-SECRET-KEY-|postgres(ql)?:\/\//);
  });
});
