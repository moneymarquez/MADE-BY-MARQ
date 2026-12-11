# WS-K: Work that runs on a schedule, without a person

**Branch:** `worktree-agent-aeee56e30060e5fcd` (from `claude/new-session-y02hvu` at `d2c423e`). **Migration:** 0045.

## Requirement map

| Requirement | What was built | Where |
|---|---|---|
| SEO monitors on a timer | `runScheduledSeoMonitors(db, cfg, providers, now)`: for each organization, inside a transaction holding a per-organization advisory lock (`pg_try_advisory_xact_lock(hashtext('seo-monitor:' \|\| org))`, same shape as `runScheduledMarketingMonitor`), it claims the due monitors (row lock, `skip locked`, schedule advanced before running, the same claim the "Run due" button uses) and runs them with no member: `seo_monitor_runs.started_by = null`, `trigger = 'schedule'`; monitor-triggered audits have `started_by = null`; rank observations have `recorded_by = null` (provider measurements only). The try-lock means a second worker skips an organization another worker is running, rather than waiting on it. Audited as the system (`actor_kind = 'system'`, reason `seo.monitor_schedule`): one `seo.monitor_run` per monitor (metadata `trigger: 'schedule'`) and one `seo.monitor_schedule` summary per organization when something ran. Nothing is written when nothing is due. | `server/ops/studio-tools/seo/monitors.ts` |
| Every existing gate | Unchanged code path (`runOne`): the fixture measures only reserved test hosts; keyword/rank data only for test sites or practice clients (`fixtureAllowed`); a real site gets PageSpeed only outside test and fixture mode, with `OPS_FLAG_SEO_PAGESPEED` on and `OPS_PAGESPEED_API_KEY` set, otherwise the run is recorded `not_allowed` with the reason and a `monitor_not_allowed` attention item. Disabled monitors never run. No flag was turned on. | `monitors.ts`, `providers.ts` (unchanged) |
| Org isolation | Every query of the scheduled path takes the organization id; the claim and `last_run_at` updates are org-scoped too (added `organization_id` to two updates that keyed on id only). The system context's principal carries the organization being run. | `monitors.ts` |
| Receptionist transcript retention on a schedule | `purgeExpiredReceptionistTranscripts(db, now)`: per organization, in its own transaction, clears (`transcript = null`) kept test transcripts older than their configuration's `recording.retentionDays`. Idempotent (a cleared transcript never matches again). Audited as the system: one `receptionist.transcript_purge` event per project with `cleared: n` (no transcript content). The view's on-open clearing now calls the same SQL helper (`clearExpiredTranscripts`), scoped to the one configuration. | `server/ops/studio-tools/automation/service.ts` |
| Worker tick survives a failing job | The periodic jobs are now a list (`periodicJobs(db, cfg, providers)`) run by `runPeriodicJobs(jobs, now, log)`: each job in its own try/catch, a failure logged as `{ level: 'error', msg: 'periodic job failed', job, error: message }` (the same message-only shape as the existing `worker tick failed` log, no data), and the rest still run; the outbox `runOnce` still runs after them. Before, one throwing periodic job aborted the rest of the periodic jobs and that tick's outbox pass. Per-organization SEO errors are returned, not thrown, and logged with the organization id. Order: calendar, reconciliation, growth, voice retention, marketing monitor, SEO monitors, receptionist retention. | `server/ops/worker.ts` |

### Migration 0045 (`0045_scheduled_seo_monitors`)

- `seo_monitor_runs.started_by` nullable; new `trigger text not null default 'manual' check in ('manual','schedule')`; check `(trigger = 'manual') = (started_by is not null)`.
- `seo_audit_runs.started_by` nullable only when `trigger = 'monitor'` (manual audits still need a member).
- `seo_observations.recorded_by` nullable only for `source_kind = 'provider'` (owner entries still name who recorded them).
- Down: scheduler-written rows are attributed to the monitor's (or the keyword's) creator so `not null` can be restored without data loss; observations are updated with the append-only trigger disabled for that statement only; any observation that still has no recorder is deleted.

## Shared-file edits

- `server/ops/worker.ts`: periodic jobs moved into `periodicJobs`/`runPeriodicJobs` (behaviour of existing jobs unchanged apart from isolation), two new jobs.
- `server/ops/studio-tools/seo/audits.ts`: `executeAudit`'s member parameter loosened to `{ organizationId, id: string | null }` (signature only).
- `server/ops/studio-tools/seo/keywords.ts`: `insertObservation`'s `by` may be null (type only).
- `server/ops/studio-tools/automation/service.ts`: new exported purge function; the view uses the shared helper.

## Tests

New `tests/ops/ws-k.test.ts` (5 tests): scheduled run for two organizations (4 monitors: fixture hosts in both orgs, a real host "not allowed" and never called, a rank monitor), runs/audits/issues/observations stay in their organization, system actor, `started_by` null, `trigger = 'schedule'`; nothing due → nothing run or audited; daily vs weekly cadence; two concurrent scheduled runs never double a slot; disabled monitors skipped; DB constraints (manual needs a member, schedule must not have one, manual audit needs a member) and "Run now" still records the member; receptionist retention clears only expired kept transcripts in each organization with each org's own retention days, idempotent, audited as the system without content; periodic tick with a throwing job logs it and still runs the following jobs (including the real SEO and receptionist jobs).

| Suite | Result |
|---|---|
| `tests/ops/ws-k.test.ts` | 5/5 |
| `tests/ops/migrations.test.ts` | 8/8 |
| `tests/ops/ws-g-seo.test.ts` | 14/14 |
| `tests/ops/ws-e.test.ts` | 18/18 |
| `tests/ops/ws-f-marketing.test.ts` (scheduled marketing monitor) | 17/17 |
| `npx tsc --noEmit -p tsconfig.server.json` | clean |
| `npm run lint` | clean (existing warnings only) |

There was no separate worker test file; the worker's periodic logic is covered in `ws-k.test.ts`.

## What is left

- Deploy: apply migration 0045 with the others (additive; existing rows satisfy the new checks). No new variables or flags.
- The SEO screens do not yet label a run as "scheduled"; the data (`seo_monitor_runs.trigger`) is there for the UI if wanted. `ws-e.md` still says retention runs only when the screen is opened: it now also runs on the worker's ten-minute periodic tick.
- Live PageSpeed on a schedule stays off until the owner sets the flag and key (OT-SEO-01); with it on, each due real-site monitor would call PageSpeed once per slot.
