# Workstream A: agent runtime and the Academy loop

**Branch:** `worktree-agent-a7dfef9a1907825a1` · **Migration:** 0036 · **Browser port:** 3211
**Brief sections:** §7, §8, §9, §14 · **Rows:** MB-8.5, MB-14.5, MB-14.6, MB-6.4 (runtime side)

No model is called anywhere. The fixture gateway is the default and is the only gateway the tests use. The live adapters are code that is built only when the provider mode, a flag, a provider, a model, a key and a price are all present.

## Requirement map

| Row | What was built | Files | Tests |
|---|---|---|---|
| MB-8.5 Budget and cost per task, caps | Caps per task and per project (new `agent_budget_caps`), plus the agent's existing `budget_minor`. Only the owner sets them, with step-up; changes check the version (409 `stale`) and audit `from`/`to`. A run is refused before it starts when the estimate plus other in-flight reservations would pass any cap; this is checked under row locks on the project, task and agent. Each run records cost, input/output tokens, provider, model and whether the price is verified. Spend goes to `agent_runs.cost_minor`, the agent's `spent_minor` and the `agent_cost` ledger. A breach on actual cost cancels the run and discards the draft. Practice projects never spend. The AI workforce tab shows each cap with spent, reserved and remaining. | `ops/db/migrations/0036_agent_runtime.sql` (+ `.down.sql`), `server/ops/agent-runtime.ts` (`capsFor`, `setBudgetCap`, `budgets`), `server/ops/model-gateway.ts` (`MODEL_PRICES`, `costFor`), `server/ops/agent-runtime-routes.ts`, `ops-app/src/team/Runtime.tsx` (`BudgetsPanel`) | `ws-a-runtime.test.ts`: "budgets: owner-only caps …"; `browser-ws-a.test.ts`: AI workforce at 390/1280 ("of $0.10") |
| MB-14.5 Approval, pause, cancellation, evidence, permissions, injection defense, no secrets | Lifecycle `queued → running → awaiting_review → accepted / rejected`, or `cancelled / failed / refused`. Each run has a timestamp per stage, the triggering member, a step log and an idempotency key (a replay returns the same run). An owner or manager can cancel. A queued run stops at once; a running run gets a cancel request that the gateway checkpoint respects, and the run keeps its recorded cost. Pause/resume per agent per project (`agent_assignments.paused_at`); pausing stops that agent's runs on the project. Review: accept appends the draft to the task's evidence; reject needs a reason, marks the artifact version rejected, returns the task to in progress and creates an Academy lesson candidate with provenance. Runs start only for a certified capability (`agentGate`) on an assigned task. The context holds only the task and the text artifacts of that task's project, plus approved knowledge in scope (agency, the task's client or the task's department). Every document is wrapped as `<untrusted_document>` with nested tags neutralized. Credentials are redacted before anything enters the context; the task description reaches the model only as a redacted untrusted document. If a secret pattern survives, the run is refused. Proposed actions outside the capability are refused. Practical runs (from certification) cannot be reviewed here (409 `practice_run`); they are verified on the practical attempt. | `server/ops/agent-runtime.ts` (`startAgentRun`, `cancelRun`, `reviewRun`, `setAssignmentPaused`, `assembleContext`), `server/ops/model-gateway.ts` (`renderContext`, `redactSecrets`, `SECRET_PROBE`), `server/ops/academy.ts` (`runAgentTask` now goes through the lifecycle, same signature), `server/ops/providers.ts`, `ops-app/src/team/Runtime.tsx` (`RunsPanel`, `AssignmentSwitches`) | `ws-a-runtime.test.ts`: lifecycle, context, review, cancellation, pause/resume, roles and tenants; `browser-ws-a.test.ts`: keyboard expand + accept, switch pause/resume with Space |
| MB-14.6 Academy: provenance, scoped lessons, controlled evaluations, certification, regression, rollback, revocation | **Knowledge** (`academy_knowledge`): entries come from takeover lessons or run rejections, with source ids, author and content hash. Scope is agency, client or department; approving agency scope is owner-only. Statuses are candidate, approved, rejected and retired; only approved entries enter context. **Controlled evaluations**: a fixed set of 3 synthetic scenarios per capability (basic, prompt injection, planted secret), with a hash of the set. Results are stored as `evaluations.kind='controlled'`, compared with the previous result (`regressed`). A failure suspends the capability on that SOP, and the gate then refuses. **Regression**: runs automatically when an SOP version is approved and after rollback, over the capabilities in use. **Certification**: still needs an accepted SOP evaluation, a verified practical and owner approval; the latest controlled result for the capability must not be a failure. **Rollback**: owner + step-up; it restores an earlier approved version as a new version (`restored_from`), copies its scenarios, approves it (dependent certifications go stale) and runs regression. **Revocation**: automatic when at least 5 reviewed runs since certification (or since the last reinstatement), out of the last 10, show a rejection rate above 40%. The measurements are stored in `capability_revocations`. Reinstatement happens only through the normal owner capability approval, using an evaluation and a practical that are newer than the revocation; otherwise it returns 409 `not_recertified`. An owner revocation is recorded as kind `owner`. **Training performance**: per agent and capability, it shows run counts by stage, rejection and acceptance rates, a weekly rejection trend and evaluation pass rates. All numbers are measured; when there are none it says so and why. | `server/ops/academy-loop.ts`, `server/ops/academy.ts` (`approveSopTx`, the certification reason, `reinstateOnDecision` hook, owner revocation row), `server/ops/agent-runtime-routes.ts`, `ops-app/src/team/AcademyLoop.tsx`, `ops-app/src/team/TeamSection.tsx` | `ws-a-runtime.test.ts`: knowledge, controlled evaluations, automatic revocation + reinstatement, SOP regression + rollback; `browser-ws-a.test.ts`: Academy at 390/1280 (keyboard approval of a takeover lesson) |
| MB-6.4 (runtime side) | The runtime that questionnaire generation needs: a gateway interface, priced runs, a certified gate, scoped untrusted context and review. Questionnaire generation itself belongs to ws-H. | `server/ops/model-gateway.ts`, `server/ops/agent-runtime.ts` | as above |

### Routes (all check role and organization; privileged writes are audited)

- `GET/POST /api/agent-runs`, `GET /api/agent-runs/:id`, `POST /api/agent-runs/:id/cancel`, `POST /api/agent-runs/:id/review`
- `POST /api/agents/:id/projects/:projectId/pause`
- `GET/PUT /api/agent-budgets` (PUT: owner + step-up)
- `GET /api/agent-runtime/gateway`
- `GET /api/academy/loop`, `GET /api/academy/performance`
- `POST /api/academy/sops/:id/controlled-evaluation`, `/regression`, `/rollback` (rollback: owner + step-up)
- `GET /api/academy/knowledge`, `POST /api/academy/knowledge/lessons/:id/review`, `POST /api/academy/knowledge/:id/review`

Staff and clients get 403 on all of these. Another organization's ids return 404.

## Assumptions

- **Prices are unverified.** `MODEL_PRICES` (claude-opus-5-5 $4/$20, claude-sonnet-5-5 $2/$10, claude-haiku-5-5 $0.10/$0.50 per million tokens) come from a cached model table, and every run records `price_verified=false`. A model with no price entry cannot run live: the gateway is not built. The OpenAI-style adapter has no price entries, so it stays unavailable until someone adds a confirmed price.
- The fixture estimate is a fixed 50 minor units per run. This keeps the existing budget tests meaningful. A live estimate is input tokens (approximated) plus the maximum output (4,000 tokens) at the table price.
- The Anthropic adapter uses the official SDK (`messages.create`, effort `medium`) and treats a `refusal` stop reason as a failed run. Server-side model fallbacks are not enabled: a run that silently switched to a different model would be priced against the wrong row.
- `agent_runs.status` stays as the legacy outcome column so analytics, the dashboard and practicals keep working. The new `stage` column holds the lifecycle, and a trigger fills it for older insert paths.
- Regression runs on SOP approval and on rollback, using the fixture gateway. The scenario sets are synthetic and fixed in code.
- The revocation thresholds (window 10, at least 5 reviewed, above 40%) are constants in `academy-loop.ts` and are shown in the UI.

## Shared-file edits

- `server/ops/app.ts`: one import (`registerAgentRuntimeRoutes`) and one register line, as allowed.
- Existing modules I extended: `server/ops/academy.ts` (`runAgentTask` now delegates to the lifecycle with the same signature; SOP approval runs regression; the certification reason; revocation rows) and `server/ops/providers.ts` (optional `modelGateway`, plus `agentRequests`/`agentHold` in the fixture state for tests).
- Team UI files (`ops-app/src/team/*`) are owned by this workstream.

## Verification

- `tests/ops/ws-a-runtime.test.ts`: 12/12. `tests/ops/browser-ws-a.test.ts`: 4/4 (390×844 and 1280×800, axe wcag2a/aa/21aa, no sideways scroll, keyboard).
- With academy, academy-practicals, ai-workspace and migrations: 55 tests. `migrations.test.ts` passes alone (8/8); in a parallel run its down/up test hit the 5 s timeout because it shares the database.
- Full server suite (excluding browser and migrations): 599/601. The 2 failures (outbox-crm, pay-links) and the backup-restore file failure only happen in the parallel run; run alone, they pass 28/28. They are not in files this workstream touched.
- `npx tsc --noEmit -p tsconfig.server.json`, `npx tsc -p tsconfig.ops-app.json --noEmit`: clean. `npm run lint`: 0 errors.

## What is left

### Owner-only

1. **OT-AGENT-PRICING:** confirm the per-model prices against Anthropic's pricing page, then set `verified: true` with the date in `MODEL_PRICES` (`server/ops/model-gateway.ts`).
2. **Enable a live model** (only when ready to spend): set `OPS_PROVIDER_MODE=live` (which itself needs `OPS_ENVIRONMENT=production` and `OPS_LIVE_APPROVAL_REF`; `sandbox` also works in an authorized staging environment), `OPS_FLAG_AGENT_LIVE_MODEL=1`, `OPS_AGENT_MODEL_PROVIDER=anthropic`, `OPS_AGENT_MODEL=claude-opus-5-5` (or another priced model) and `ANTHROPIC_API_KEY` in the deployment's secret store. `GET /api/agent-runtime/gateway` and the AI workforce tab show which requirement is missing. `OPS_FLAG_AGENT_ACTIONS` stays off; drafts are still reviewed by a person.
3. **Set caps** in Team → AI workforce → Budgets (owner, step-up) before the first live run.
4. **Certify agents** through the existing Academy path: approve the SOP, accept an evaluation, verify a practical, then approve the capability.

### Code (not done here, and why)

- Studio takeover pauses `workflow_runs` but does not cancel in-flight `agent_runs`. Wiring it needs a change in the takeover module, which another workstream owns.
- Review in the AI workspace is not linked to run review. Both act on the same artifact version, but an artifact rejected in the workspace does not move the run's stage.
- Verifying a practical does not move the practice run's stage out of `awaiting_review`. The run list labels these runs as practical and has no review buttons for them.
- MB-6.4 questionnaire generation itself is ws-H's; it should call `runAgentTask`/`startAgentRun`.
