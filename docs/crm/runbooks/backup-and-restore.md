# Runbook: ops database backups, restore drills and point-in-time recovery

Field guide FG-104 (assets and backups) and FG-105 (point-in-time recovery), brief N-04. The owner steps are in [OT-BACKUP-01](../../../ops/owner-tasks/README.md#ot-backup-01--off-host-ops-backups-and-restore-drills).

Evidence labels as in [`PROGRESS.md`](../PROGRESS.md): **confirmed** (a test or command in this repository showed it), **inferred**, **unverified** (needs a live service or the owner). Nothing here has run against a real database, bucket or Dokploy instance.

## 1. What is built

| Piece | What it does | Status |
|---|---|---|
| [`scripts/ops-backup.sh`](../../../scripts/ops-backup.sh) | Encrypted logical backup of schema `ops` plus the migration ledger `public.ops_schema_migrations`, with a sha-256 manifest, an optional S3-compatible upload and local retention. | **confirmed** against local Postgres 16 (`tests/ops/backup-restore.test.ts`) |
| [`scripts/ops-restore-drill.sh`](../../../scripts/ops-restore-drill.sh) | Restores a backup into an empty scratch database, verifies it, and prints a timed JSON report. | **confirmed** against local Postgres 16 |
| [`scripts/ops-backup-stats.sql`](../../../scripts/ops-backup-stats.sql) | The integrity fingerprint both scripts compute: counts, ledger sums, row counts per table, schema object counts, migration ledger. Counts and sums only, no client data. | **confirmed** |
| S3-compatible upload (for example Cloudflare R2) | `aws s3 cp --endpoint-url …` when its variables are set. | **unverified**: never run against a real bucket |
| Scheduling | None. Nothing runs by default. The owner schedules it (§4). | n/a |
| Point-in-time recovery (WAL archiving) | Not built. Options in §6. | n/a |

**Back up `OPS_GOOGLE_TOKEN_KEY` separately.** Google Calendar refresh tokens are stored in the database encrypted with `OPS_GOOGLE_TOKEN_KEY`, and the key is **not** in the backup. Keep a copy of the key in your password manager, apart from the backups. Without it, restored tokens can't be decrypted and every Google connection must be made again.

**"Off-host" depends on the S3 upload, which is not verified yet.** Until the S3-compatible upload has run against a real bucket (OT-BACKUP-01), backups exist only on the backup host's local disk, so they are **not** off-host: losing that host loses them.

**Not covered:** files in the storage bucket (onboarding uploads, released deliverables). They are not in the database. FG-104's "sample assets" step needs the bucket's own backup (see `ops/README.md`, OT-STORAGE-01). The website has no database of its own to back up.

### How a backup works

1. One read-only `REPEATABLE READ` transaction on `OPS_DATABASE_URL` exports its snapshot. Both `pg_dump` runs (`--snapshot`) and the integrity counts use it, so they describe the same moment. That moment is the backup's **recovery point** (`created_at` in the manifest).
2. `pg_dump --format=custom --no-owner --no-privileges` writes two files: schema `ops`, and the table `public.ops_schema_migrations` (two files, because `--table` would override `--schema`). Nothing else in the database is read.
3. The two dumps are put in one tar and encrypted:
   - **age** (preferred) when `OPS_BACKUP_AGE_RECIPIENT` is set. Only the public key is on the backup host; the private key is needed only for restores. age is authenticated encryption.
   - **openssl** otherwise, with `OPS_BACKUP_PASSPHRASE` (AES-256-CBC, PBKDF2 with 600,000 iterations). CBC is not authenticated: integrity relies on the manifest hash, so keep manifests where an attacker who can change archives can't change them too.
   - With neither set, the script refuses. There is no unencrypted mode.
4. `ops-<UTC timestamp>.manifest.json` is written last, next to `ops-<timestamp>.tar.age` (or `.tar.enc`). It holds the file name, size, sha-256, encryption, `created_at`, `migration_level` (the newest applied migration), the source database's name and server identity, the `pg_dump` version, each dump's sha-256 and the integrity fingerprint.
5. Uploads: the local directory always keeps a copy. The S3 target runs only when `OPS_BACKUP_S3_BUCKET` is set, and then refuses unless the endpoint and both keys are set too.
6. Retention (optional): `--retention-days N` deletes local files named `ops-<timestamp>.*` older than N days. It never deletes the newest backup or any other file. `prune --dry-run` only lists what it would delete.

### How the drill works

Each step is timed (milliseconds in `timings_ms`):

| Step | Check | On failure |
|---|---|---|
| `safety` | The target is not the source: not the same URL as `OPS_DATABASE_URL`; not the same database (name and server identity) as the manifest's source or the live `OPS_DATABASE_URL`; and it has no schema `ops` and no migration ledger yet. | exit 2, nothing written |
| `verify_hash` | Archive size and sha-256 equal the manifest's. | exit 1, nothing restored |
| `decrypt` | age identity or openssl passphrase works. | exit 1 |
| `extract` | Each dump's sha-256 equals the manifest's. | exit 1 |
| `restore_schema`, `restore_ledger` | `pg_restore --exit-on-error --single-transaction`. Constraints are recreated after the data, so foreign keys and checks are validated against the restored rows. | exit 1 |
| `migration_status` | The app's own `node dist-server/ops.js migrate:status` when the app is built on that host (only `OPS_ENVIRONMENT=development` and the scratch URL are passed to it); otherwise the same comparison in shell (`--migration-check files`). Drift fails. Pending fails unless `--allow-pending` (an older backup restored with newer code). | exit 1 |
| `integrity` | The fingerprint recomputed on the restored copy equals the manifest's: counts of organizations, clients, engagements, approvals and ledger entries; ledger sums per currency and kind; row counts of every ops table; numbers of tables, indexes, constraints and triggers; no unvalidated constraints; the migration ledger. Mismatched keys are named. | exit 1 |

The report also gives `recovery_point` and `backup_age_seconds` (how much data a restore of this backup would lose right now) and `total_ms`. `total_ms` doesn't include provisioning a database, downloading the archive off-host or repointing the app, so add those when you estimate RTO.

## 2. Configuration (names only)

Values go only in the secret settings of the job that runs the script (Dokploy → the job's environment). Never in a file, this repository, an issue or a chat.

| Variable | Used by | Secret? |
|---|---|---|
| `OPS_DATABASE_URL` | backup (source); drill (optional, to refuse it as target) | **yes** |
| `OPS_BACKUP_DIR` | both: local directory for archives and manifests | no |
| `OPS_BACKUP_AGE_RECIPIENT` | backup: age public key (`age1…`) | no |
| `OPS_BACKUP_AGE_IDENTITY_FILE` or `OPS_BACKUP_AGE_IDENTITY` | drill: age private key (a mounted file, or the key itself) | **yes**; keep it off the backup host |
| `OPS_BACKUP_PASSPHRASE` | both, openssl mode only (at least 20 characters) | **yes** |
| `OPS_BACKUP_RETENTION_DAYS` | backup: default for `--retention-days` | no |
| `OPS_BACKUP_S3_BUCKET`, `OPS_BACKUP_S3_ENDPOINT`, `OPS_BACKUP_S3_PREFIX` | backup: S3-compatible target (**unverified**) | no |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | backup: S3 target keys, scoped to write to that one bucket | **yes** |
| `OPS_RESTORE_DATABASE_URL` | drill: the empty scratch database | **yes** |
| `OPS_MIGRATIONS_DIR` | drill: optional, for `--migration-check files` outside the repository | no |

**Where it runs (inferred).** The app image (`node:…-alpine`) has no `bash`, `pg_dump` or `age`, so the scripts need their own job container. That container needs `bash`, `psql`/`pg_dump`/`pg_restore` of the **same major version as the server** (16; see `ops/README.md`), `tar`, GNU `coreutils`, `age` or `openssl`, and `aws` only for the S3 target. An official `postgres:16` image plus `apt-get install age` would meet that (**unverified**). The database URL is passed to `psql`/`pg_dump` on the command line, so other processes in the same container can see it: run the job in its own container.

## 3. Running by hand

```sh
# backup (prints a JSON summary; logs on stderr)
scripts/ops-backup.sh --retention-days 35

# list what retention would delete, delete nothing
scripts/ops-backup.sh prune --retention-days 35 --dry-run

# drill the newest backup into an empty scratch database
OPS_RESTORE_DATABASE_URL=… scripts/ops-restore-drill.sh            # or --backup ops-20270101T030000Z
```

For a backup that only exists off-host, download the archive **and** its manifest into `OPS_BACKUP_DIR` first (for example `aws s3 cp --endpoint-url "$OPS_BACKUP_S3_ENDPOINT" s3://<bucket>/<prefix>/ops-<ts>.manifest.json .`, **unverified**), then run the drill.

A real recovery (not a drill) is the same restore into a new, empty production database, followed by pointing the ops app's `OPS_DATABASE_URL` at it. It needs the owner's written approval, like a schema rollback (`ops/README.md`).

## 4. Scheduling in Dokploy (owner steps)

Dokploy's own features are **unverified** here: no Dokploy instance exists yet (OT-STAGING-01), and its API is not used by any code. FG-104 links Dokploy's backup API reference, but nobody has checked it against a running instance. Check each step below in the Dokploy UI before relying on it.

1. **Option A: Dokploy's scheduled jobs (unverified).** If your Dokploy version can run a command on a schedule in a container, create a job from an image that has the tools in §2, with this repository's `scripts/` available, the variables in §2, and the command `scripts/ops-backup.sh --retention-days <N>`. Daily.
2. **Option B: Dokploy's built-in database backups (unverified).** If Dokploy manages the Postgres service, it may offer scheduled backups to S3-compatible storage. That's a whole-database dump with Dokploy's own format and retention. It doesn't write this manifest and the drill can't check it, so keep option A as well, or drill Dokploy's backups by hand.
3. **Quarterly drill:** a second job, run once a quarter (or by hand), with `OPS_RESTORE_DATABASE_URL` pointing at a scratch database that you create empty each time and drop afterwards. Never point it at staging or production.
4. **Alerts:** whatever runs the job must tell you when it exits non-zero or doesn't run. How Dokploy notifies (email, Slack, webhook) is **unverified**.

Off-host means a different provider or account from the database host, so a lost server or account doesn't take the backups with it. Cloudflare R2 fits the stack (S3-compatible API, an endpoint per account). R2's S3 compatibility with `aws s3 cp`, its lifecycle rules for remote retention and its pricing are all **unverified**. Remote retention isn't done by the script: set a lifecycle rule on the bucket (**unverified** for R2), and give the job's key write-only access if the provider supports that (**unverified**).

## 5. Recovery objectives (owner decision)

Decide these in OT-BACKUP-01:

- **RPO** (how much recent data you can afford to lose). A daily backup means up to 24 hours plus the job's runtime. The data at stake includes payments (also kept in Stripe), signatures (also in DocuSeal), notes, tasks and approvals (only here).
- **RTO** (how long the ops app can be down). Measured from the drill's `total_ms` plus provisioning, download and repointing. On local Postgres the synthetic restore took about 1 to 2 seconds (**confirmed**, tiny data). A real one will be longer.
- **Retention:** how many days of daily backups, local and remote.

If the RPO you choose is shorter than the backup interval, daily logical backups aren't enough. You'd need point-in-time recovery (§6), or a managed database that offers it.

## 6. Point-in-time recovery options (not built)

FG-105 asks for base backups plus continuous WAL archiving, restoring to a chosen timestamp before a bad change. Nothing below is implemented or verified. Every capability is as described by each project's documentation, which hasn't been checked from this environment.

| Option | How it works | Trade-offs (all **unverified**) |
|---|---|---|
| **WAL-G** to object storage (R2 or another S3-compatible store) | `archive_command` ships each WAL segment; periodic base backups; restore a base backup and replay WAL up to `recovery_target_time`. | Single binary, S3-compatible targets. Needs `archive_mode` and superuser-level server config, so it must run on or beside the Postgres server, not in the app. Covers the **whole cluster**, not only schema `ops`. You run and monitor it yourself (archive lag, failed pushes). |
| **pgBackRest** to object storage | Same model, with full, differential and incremental backups, parallel restore, retention and verification built in. | More features and more configuration. Same server-level access and whole-cluster scope. Self-run. |
| **Managed Postgres with PITR** (a provider that offers it as a feature) | The provider runs base backups and WAL retention; you choose a timestamp in its UI. | Least operational work. Costs money; the PITR window and restore time depend on the plan; it moves the database off the Dokploy host. `ops/README.md` mentions Supabase point-in-time recovery; its plan, price and window are **unverified**. |
| **Keep daily logical backups only** | What §1 provides. | Simplest. RPO is the backup interval, and there's no "restore to 14:05". |

Whichever you choose, the FG-105 drill is the same: make a synthetic bad change on a staging copy, restore to a timestamp just before it, and record the recovered state and the missed interval (the gap between the target time and the last change actually recovered).

## 7. Quarterly drill procedure

1. Create an **empty** scratch database (not staging, not production). Use a name like `ops_drill_2027q1`.
2. Run the drill job (§4 step 3) or `scripts/ops-restore-drill.sh` against the newest **off-host** copy (download it first). That tests the off-host copy, not only the local one.
3. Expect `"ok": true` and exit 0. Any other result is an incident: keep the report, fix the cause, and run it again.
4. Optional: start an ops app against the scratch database with `OPS_PROVIDER_MODE=fixture` and check `/readyz` and a few records (`ops/README.md`).
5. Drop the scratch database. Delete the downloaded archive and any decrypted files.
6. Record the evidence (§8) in OT-BACKUP-01.

## 8. Evidence to keep

For each drill, in OT-BACKUP-01's evidence line (never with secrets):

- the date, who ran it, and which backup (`backup`, `recovery_point`, `migration_level`);
- the drill's JSON report (no secrets or client data in it; counts and sums only), or at least `ok`, `timings_ms`, `total_ms` and `backup_age_seconds`;
- the measured RTO: `total_ms` plus provisioning, download and repoint time;
- the RPO actually achieved: the time between the backup's `recovery_point` and the drill;
- where the off-host copy came from (provider and bucket name, not keys);
- for a PITR drill (if built): the target timestamp, the last recovered change and the missed interval.
