# Workstream J: agent run stage sync

**Branch:** `worktree-agent-aa872fc605a428bb2` · **Migration:** none · **Browser port:** 3221
**Closes:** the two code gaps listed under "What is left" in `ws-a.md` (AI-workspace review not linked to run review; practical verification not moving the practice run).

No model is called and nothing is sent. Tests use the fixture providers only.

## Requirement map

| Requirement | What was built | Files | Tests |
|---|---|---|---|
| Reviewing a draft in the AI workspace decides its agent run | `reviewRun` was split into a transaction-level helper, `reviewRunTx(c, ctx, m, runId, input, { fromMessageId })`, which does everything the run review did before: lock the run, refuse practice runs (409 `practice_run`) and runs not awaiting review (409 `not_awaiting_review`), check `expectedVersion`, accept (task evidence, `stage=accepted`, `status=completed`) or reject (artifact version rejected, task back to in progress, lesson candidate with provenance), audit `agent.run_review` (now with `via` and `workspace_messages`), and run the revocation measurement. The workspace `review` calls it in its own transaction whenever the `agent_output` message has an `agent_run_id` (every Delegate result does). A rejection of run work needs a note of at least 5 characters (400 otherwise; it becomes the lesson). An optional `lessonScope` was added to the review body. The step log records `via: ai_workspace` or `via: run_review`. | `server/ops/agent-runtime.ts` (`reviewRunTx`, `checkReviewReason`, `markWorkspaceReviews`), `server/ops/ai-workspace.ts` (`review`), `server/ops/ai-routes.ts` (body schema) | `ws-j.test.ts`: "workspace reject decides the run…", "workspace accept decides the run…"; `ai-workspace.test.ts` (unchanged, passes) |
| The reverse: reviewing the run marks the workspace review | Inside `reviewRunTx`, every unreviewed `agent_output` message of the run gets a `review` message ("Accepted in run review." / "Rejected in run review: …") with the same idempotency key the workspace uses (`review:<message id>`), plus the War Room `run_accepted`/`run_rejected` event when the thread is a War Room. The message the workspace itself is reviewing is skipped (the workspace writes it with the person's note). | `server/ops/agent-runtime.ts` (`markWorkspaceReviews`) | `ws-j.test.ts`: "run review marks the workspace review…" |
| Idempotent; a second review is a 409 | Workspace: already reviewed → 409 `already_reviewed`; run already decided → 409 `not_awaiting_review`. Run review of a run decided in the workspace → 409. Nothing changes and no second audit row is written. Concurrency: the run row is locked (`for update`) before any change, so the two paths serialize. | as above | `ws-j.test.ts`: 409 checks in the first three tests |
| Same side effects including revocation measurements | `afterReview` now has a transaction-level variant `afterReviewTx`, called inside the review transaction (both paths), so revocation is atomic with the review. Practice runs (`idempotency_key like 'practice:%'`) are left out of the measurement window: they are decided by practical verification, not production review. | `server/ops/academy-loop.ts` | `ws-j.test.ts`: "workspace rejections feed the revocation measurements (practical runs left out)" |
| Verifying a practical moves its practice run out of `awaiting_review` | `verifyAttempt` calls `decidePracticeRuns` in the verifying transaction: runs with key `practice:<attempt id>` still awaiting review move to `accepted` (pass; `status=completed`) or `rejected` (fail), with `reviewed_by`, `reviewed_at`, a review reason, a step-log entry (`via: practical`, `attempt_id`) and one `agent.run_review` audit row each. The `academy.attempt_verify` audit and the response carry `run_ids`/`runs`. A refused practice run stays refused. The run list still labels these runs `practical` (the key is unchanged), and `reviewRun` still refuses them. The automatic `in_scope` check accepts `completed` as well as `proposed`. The Academy verify message says when the run was accepted or rejected. | `server/ops/practicals.ts` (`verifyAttempt`, `decidePracticeRuns`, `autoChecks`), `ops-app/src/panels.tsx` (verify message) | `ws-j.test.ts`: "a verified practical decides its practice run…", "a failed practical rejects its practice run; verifying twice is a 409; another organization gets 404"; `ws-a-runtime.test.ts` review test now also asserts the certification practical's run is `accepted` |
| Role, organization, client scope | Unchanged gates: the workspace review requires owner/manager and loads the thread within the organization (`loadThread`); `reviewRun`/`reviewRunTx` lock the run by id **and** organization; `verifyAttempt` requires owner/manager and loads the attempt by organization. Staff → 403, another organization → 404, with nothing changed. | | `ws-j.test.ts`: "roles and tenants…" and the practical tenant checks |
| UI: a rejection needs a reason | Rejecting a draft in the AI workspace or in a War Room opens an in-app dialog ("Reject this draft?", "Why reject it", required) and the result message says that the run was rejected and the reason is a lesson candidate (or that the capability was revoked). Shared helper `reviewDraft`. The workspace message list's scroll sentinel moved out of the `<ol>` (axe `list` violation found by the new browser test). | `ops-app/src/studio/review-draft.ts` (new), `ops-app/src/ui/ai-workspace.tsx`, `ops-app/src/studio/war-room.tsx` | `browser-ws-j.test.ts` (port 3221): reject by dialog at 1280x800, axe on the dialog and after, no sideways scroll, run rejected in the DB with the reason |

## Shared-file edits

- `server/ops/agent-runtime.ts` (ws-A): `reviewRun` refactored into `reviewRunTx` + `checkReviewReason` + `markWorkspaceReviews`; imports `afterReviewTx` and War Room `onReview`. Behaviour of `POST /api/agent-runs/:id/review` is unchanged apart from writing the workspace review and running the revocation check inside the same transaction.
- `server/ops/academy-loop.ts` (ws-A): `afterReview` wraps the new `afterReviewTx`; practice runs excluded from the revocation window.
- `server/ops/ai-workspace.ts`, `server/ops/ai-routes.ts`: `review` links to the run; optional `lessonScope` in the body.
- `server/ops/practicals.ts`: `decidePracticeRuns` hook in `verifyAttempt`; `in_scope` check accepts `completed`.
- `ops-app/src/ui/ai-workspace.tsx`, `ops-app/src/studio/war-room.tsx` (ws-B): reject asks for a reason through `reviewDraft`; sentinel moved out of the list.
- `ops-app/src/panels.tsx`: verify result message mentions the run.
- `tests/ops/ws-a-runtime.test.ts`: the `agent.run_review` audit count now excludes `via: practical` rows (the certification practical's run is audited as reviewed), and asserts that run is `accepted`.

No migration.

## Tests run

- `ws-j.test.ts` 7/7; `browser-ws-j.test.ts` 1/1.
- Affected suites: `ws-a-runtime`, `academy`, `academy-practicals`, `ai-workspace`, `ws-b`, `ws-c-voice`, `execution`, `taskdesk`, `migrations`, `analytics-calc`, `dashboard`, `ws-j`: 141/141. Browser: `browser-ws-j`, `browser-ws-a`, `browser-ws-b`, `browser-home`, `browser-team`: 22/22 (after `npm run build:ops`).
- Full `tests/ops`: 88 files, 884/884.
- `npx tsc --noEmit -p tsconfig.server.json`, `npx tsc -p tsconfig.ops-app.json --noEmit`: clean. `npm run lint`: exit 0, no new warnings in the touched files.

## What is left

- Training performance (`academy-loop.trainingPerformance`) now counts verified practice runs as reviewed (accepted/rejected) in its per-agent totals; it already reports `practice_runs` separately. If the owner wants those totals to be production-only, filter them there.
- Runs decided before this change (practice runs left in `awaiting_review`, workspace reviews that never moved their run) are not backfilled. A one-off data fix would be: for each verified attempt, apply its result to the run with key `practice:<attempt id>`; for each workspace `review` message whose run is still `awaiting_review`, decide the run. Not done here to avoid writing review decisions nobody made through the new path.
- Studio takeover cancelling in-flight runs (also listed in `ws-a.md`) is outside this workstream.
