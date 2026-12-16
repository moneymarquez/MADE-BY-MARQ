# Made by Marq operations CRM — operator handoff

The internal CRM is a **separate service** from the public website. It lives in this repository and ships in the same Docker image, and it runs as a second application with its own origin, its own database schema, its own auth settings and its own provider credentials.

- **Owner setup checklist:** [`ops/owner-tasks/README.md`](owner-tasks/README.md). Everything that needs an account, a secret or an approval is listed there with exact variable names.
- Design and evidence: [`docs/crm/PROVENANCE.md`](../docs/crm/PROVENANCE.md), [`docs/crm/permissions.md`](../docs/crm/permissions.md), [`docs/crm/metric-dictionary.md`](../docs/crm/metric-dictionary.md), [`docs/crm/agent-inventory.md`](../docs/crm/agent-inventory.md).

Nothing here deploys, migrates or contacts anyone on its own. Every step below is a manual action the owner chooses to take.

## What runs

```
node dist-server/ops.js <command>

  serve            API + ops UI (dist-ops/) on :3100; also the outbox worker if OPS_EMBEDDED_WORKER=true
  worker           outbox worker only (emails, DocuSeal sends, checkout creation, retries)
  migrate          apply pending migrations from ops/db/migrations (advisory-locked, transactional)
  migrate:status   list applied, pending and drifted migrations (no changes)
  rollback <id|none> --approval-ref <ref> --confirm <id|none>
                       run down migrations newer than <id> (none = all). Destroys data in the dropped tables.
                       Needs an owner approval reference; production also needs OPS_ROLLBACK_APPROVAL_REF.
  bootstrap-owner <org-slug> "<Org name>" <email> [--username <name>]
                   print a single-use owner account-setup link (24 h); the owner
                   chooses the password on that page. No password is created here.
  seed-academy [org-slug]   create role folders and DRAFT SOP candidates (safe in every environment)
  seed-demo [org-slug]      demo data marked is_demo (development/test only; refused elsewhere)
  manifest         print the run manifest (no secrets)
```

| Path | What |
|---|---|
| `GET /healthz` | Liveness. No external calls. |
| `GET /readyz` | `200 ok` only when the database answers, the UI build is present and no migration is pending or drifted. The body includes the run manifest: version, environment, database host/name, origin, auth/provider/storage/Stripe modes and flags. It never shows secrets. |
| `/login` | Partner Login: sign in with username or email, password, then an authenticator code. Already signed in → `/app/overview`. Account setup from an invitation opens at `/login#/claim/<token>`. |
| `/reset-password` | Target of the "Forgot your password?" email (Supabase recovery link). |
| `/app/overview`, `/app/outreach[/pipeline\|leads\|companies\|client/<id>]`, `/app/onboarding`, `/app/projects[/<id>]`, `/app/team`, `/app/analytics` | The staff app's six sections. Gated on the server: no session → `302 /login?next=…`; a client contact → `302 /portal.html`. Every API call is authorized again. Old `/#/crm/…` style links redirect to these paths. |
| `/` | Sends you to `/login` or `/app/overview`. |
| `/portal.html` | Client portal (their own company only). |
| `/#/q/<token>` | Public questionnaire link (expiring, rotatable, no account). |
| `POST /api/webhooks/stripe/<org-slug>` | Stripe events, `stripe-signature` header, raw body. |
| `POST /api/webhooks/docuseal/<org-slug>` | DocuSeal events, `x-mbm-webhook-secret` header. |

**Sign-in sessions (#84).** A session lives in `ops.sessions` (Postgres), so it survives restarts and redeploys. It slides: every visit moves the idle window forward (`OPS_SESSION_IDLE_MINUTES`, default 7 days) and the cookie (`__Host-mbm_ops`, HttpOnly, Secure, SameSite=Lax, Path=/) gets a fresh `Max-Age` at most once an hour. An absolute cap (`OPS_SESSION_MAX_HOURS`, default 30 days) is set at sign-in and never extended. Both values have a 24-hour floor in config validation. Logout, password reset, suspension and offboarding end a session on the next request, as before; 2FA at sign-in and step-up are unchanged.

Defaults are zero side effects: `OPS_PROVIDER_MODE=fixture` makes no provider calls and blocks all outbound HTTP except the identity provider; every `OPS_FLAG_*` is off; fixture auth is refused on staging and production; live mode needs production **and** `OPS_LIVE_APPROVAL_REF`.

## Deploying on Dokploy (second application)

1. Build the image as usual (see [DEPLOYMENT.md](../DEPLOYMENT.md)). The build runs `npm run build:ops`; the image contains `dist-server/ops.js`, `dist-ops/` and `ops/db/migrations/`.
2. Dokploy → create a new application **from the same image tag** as the website.
   - Command: `node --enable-source-maps dist-server/ops.js serve`
   - Container port: `3100`
   - Health check: `GET /readyz`
   - Domain: its own https origin: `ops-staging.madebymarquez.com` for staging, `ops.madebymarquez.com` for production (owner decision, issue #12). Do not mount it under the website's domain.
3. Environment: set the variables from the owner checklist (OT-STAGING-01, then each provider entry). Secrets go only in Dokploy's environment settings.
4. Worker: either `OPS_EMBEDDED_WORKER=true` on this app, or a third app from the same image with command `node --enable-source-maps dist-server/ops.js worker` and the same environment. Run exactly one of the two in production to keep logs simple; running both is safe (jobs are leased with `SKIP LOCKED`).
5. Open a terminal on the app and run migrations (below), then `seed-academy`, then `bootstrap-owner … --username fluffyzebra` (exact steps: OT-AUTH-01).

Promote to production by pointing the production app at the **same image tag** after staging is verified.

## Migrations

Migrations live in `ops/db/migrations/NNNN_name.sql` with a matching `NNNN_name.down.sql`. They only touch schema `ops` plus the ledger table `public.ops_schema_migrations` (id, checksum, applied_at).

```sh
node dist-server/ops.js migrate:status     # review: pending, applied, drift
node dist-server/ops.js migrate            # apply (needs owner approval on staging/production)
```

- Each migration runs in its own transaction under advisory lock `7262021`, so two containers starting at once cannot both apply it.
- A changed file that was already applied shows as **drift**; `/readyz` then returns 503 and the service logs an error. Never edit an applied migration; add a new one.
- `serve` does not migrate by itself. It reports pending migrations through `/readyz`.

### Rollback

1. **Application rollback (preferred):** point the Dokploy app back at the previous image tag. Migrations are additive, so the previous version runs against the newer schema unless the release notes say otherwise.
2. **Schema rollback (destroys data in the dropped objects):** take a backup first (below), then
   `node dist-server/ops.js rollback 0004_delivery --approval-ref <ref> --confirm 0004_delivery` keeps 0001–0004 and runs the down files of everything newer. `rollback none … --confirm none` removes every ops table.
   - `<ref>` is the owner's written approval, for example the issue or PR number where the owner approved the rollback. Without it, or with a `--confirm` that doesn't repeat the target, the command refuses.
   - In production, set `OPS_ROLLBACK_APPROVAL_REF` to the same reference on the one-off container that runs the command. A mismatch is refused.
   - Every attempt writes a `migration.rollback` audit row (allowed, then succeeded or error). The final row can't be written when the rollback removes the audit table itself. Down files are tested in `tests/ops/migrations.test.ts` (apply → roll back → re-apply).
3. The website is unaffected either way: it does not read schema `ops`.

## Backup and restore

**Scripted, encrypted backups and a timed restore drill** are in `scripts/ops-backup.sh` and `scripts/ops-restore-drill.sh`. The runbook is [`docs/crm/runbooks/backup-and-restore.md`](../docs/crm/runbooks/backup-and-restore.md), covering scheduling, RPO/RTO, point-in-time recovery options and the quarterly drill. Nothing is scheduled until the owner does OT-BACKUP-01. The manual commands below still work and are what the scripts run.

Use the database provider's scheduled backups (Supabase daily backups or point-in-time recovery). In addition, before any migration or rollback, take a logical backup of just the ops data. The procedure below is the one exercised by `tests/ops/backup.test.ts`.

Use `pg_dump` and `pg_restore` of the **same major version as the database server** (`select version();`). A newer `pg_dump` writes settings an older server rejects; for example, a version 17+ dump fails to restore on 16 with `unrecognized configuration parameter "transaction_timeout"`.

```sh
# Two files: pg_dump's --table would otherwise override --schema.
pg_dump --format=custom --no-owner --no-privileges --schema=ops \
        --file=ops-$(date +%F).dump "$OPS_DATABASE_URL"
pg_dump --format=custom --no-owner --no-privileges --table=public.ops_schema_migrations \
        --file=ops-ledger-$(date +%F).dump "$OPS_DATABASE_URL"
```

Restore into an **empty** database (a fresh staging database, never over production in place):

```sh
pg_restore --no-owner --no-privileges --exit-on-error --dbname="$RESTORE_URL" ops-YYYY-MM-DD.dump
pg_restore --no-owner --no-privileges --exit-on-error --dbname="$RESTORE_URL" ops-ledger-YYYY-MM-DD.dump
OPS_DATABASE_URL="$RESTORE_URL" node dist-server/ops.js migrate:status   # expect no pending, no drift
```

Then start an ops app against the restored database with `OPS_PROVIDER_MODE=fixture` (so nothing is sent) and check `/readyz` and a few records. Store backup files like secrets: they contain client personal data.

Private files (onboarding uploads, released deliverables) live in the storage bucket, not the database. Back up the bucket separately with Supabase's storage tooling.

## Monitoring and errors

- Logs are JSON lines on stdout with `level`, `msg` and a `correlation_id`. They never contain secrets, tokens, questionnaire answers or provider payloads. Error responses show the user a reference id that matches the log line.
- Watch for `level: "error"`: unhandled request errors, `worker tick failed`, `migrations not current`, `blocked outbound request`.
- **Analytics → Operations** (owner/manager) shows queue depth, oldest pending job age, retrying and dead-lettered jobs, unprocessed and rejected webhooks, and provider events needing reconciliation. The owner can **Replay** a dead-lettered job there. The Overview shows a warning whenever something is dead-lettered or needs reconciliation.
- Dokploy's health check on `/readyz` restarts or flags the app when the database or migrations are not ready.
- There is no external alerting integration yet. Use Dokploy's notifications on failed health checks; an alert channel is an owner decision (add it to the checklist when chosen).

## Local development

```sh
pg_ctlcluster 16 main start            # or any Postgres 16
export OPS_ENVIRONMENT=development OPS_DATABASE_URL=postgres://postgres:postgres@localhost:5432/ops_dev
npm run build:ops && npm run ops:migrate && node dist-server/ops.js seed-academy && node dist-server/ops.js seed-demo
npm run ops:serve                      # http://localhost:3100 (fixture auth, fixture providers)
npm run dev:ops                        # UI with hot reload on :5174, proxying /api to :3100
```

Tests: `TEST_DATABASE_URL=postgres://… npx vitest run tests/ops`. Each test file creates and drops its own database. Browser tests need Playwright's Chromium and a built `dist-ops/`; CI installs both.

## Handoff summary

| Area | State |
|---|---|
| Entry points | Staff app, client portal, public questionnaire links, two webhook routes, CLI commands above |
| Allowed / denied flows | Covered by `tests/ops/*.test.ts` (see the PR's evidence table) |
| Idempotent effects | Transitions, sends, checkout creation, webhooks, imports, project creation and onboarding creation all dedupe by key; replays return the first result |
| Migrations | 0001–0006, each with a tested down file |
| Providers | Fixture by default. Real Resend, DocuSeal, Stripe and Supabase Storage adapters exist but are unverified against live accounts. No real calendar adapter (owner decision OT-CAL-01). Agent runs use a fixture model only. |
| Owner work | [`ops/owner-tasks/README.md`](owner-tasks/README.md) |
