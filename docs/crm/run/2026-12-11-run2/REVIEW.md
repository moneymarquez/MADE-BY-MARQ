# Run 2 — independent review (Dec 11, 2026)

A separate reviewer read the whole run-2 diff (`346c090..HEAD`, read-only)
for tenant isolation, authorization, money and live-call gates, SSRF and
audit coverage. It ran `tests/ops/migrations.test.ts` (8/8, including the
full down/up of 0036–0044). Everything else came from reading the code.

**Verdict:** no blockers. Tenant isolation held in every new route it read.
All new foreign keys are composite with `organization_id`. Ids sent in
request bodies are re-validated inside the organization. A client principal
is refused. `marketing_launch` approvals go through `decideLaunch`, which
requires the owner's step-up and the matching hash.

## Findings and what was done

| # | Severity | Finding | Disposition |
|---|---|---|---|
| 1 | should-fix (high) | Controlled and regression evaluations could call a live model with no agent-actions check, no cap and no ledger entry (`academy-loop.ts`) | **Fixed.** A live gateway now needs `OPS_FLAG_AGENT_ACTIONS`. Manual runs are owner-only. The worst case of the whole scenario set must be priced and at most 500 cents (`LIVE_EVALUATION_MAX_MINOR`) before anything is sent. The cost is written to the ledger as `agent_cost` (subject `evaluation`). Regressions triggered by an SOP approval or rollback are recorded as "not run" with the reason instead of failing the approval. Test: `ws-a-runtime.test.ts` "a live-model evaluation is bounded". |
| 2 | should-fix | Backend health check: SSRF through DNS (`health.ts`) | **Fixed.** The request uses `https.request` with a lookup that refuses any private or loopback address at connect time, which also pins the checked address. Port 443 only. Test in `ws-e.test.ts`. |
| 3 | should-fix | War Room spend cap was checked without a lock and ignored in-flight runs (`war-room.ts`) | **Fixed.** The cap is passed into `startAgentRun` (`extraProjectCap`). There it is checked under the project, task and agent row locks against spent + reserved + this run's estimate. |
| 4 | should-fix | A launch authorization ignored the campaign's dates (`marketing/calc.ts`) | **Fixed.** With both dates set, the commitment of a daily budget is daily × days (30 days without both, where the cap is the stop). An earlier start, a later end or a removed end date drops the authorization. Tests in `ws-f-marketing.test.ts`. |
| 5 | should-fix | A 5xx, network or TLS failure was recorded as "no website" (`lie-website.ts`) | **Fixed.** Only 404/410 is `no_website`; any other failure is `inconclusive`. |
| 6 | should-fix | Writes with no audit entry: voice item edits, and launch-request invalidation | **Fixed.** `voice.item_update` and `approval.invalidate` audit entries were added. |
| 7 | nit | Lowering a budget cap compared against spent only | **Fixed.** It now compares against spent + reserved by open runs. |
| 8 | nit | Model gateway cost on refusal, missing OpenAI usage, and a chars/4 estimate | **Fixed (workstream M, `ws-m.md`).** A refusal or unpriced returned model books the spent cost to the run, the agent and the ledger. Missing usage books the worst case. The estimate is now UTF-8 bytes ÷ 3 plus framing and the full output allowance. Still open: a live Academy evaluation that fails partway does not book the calls already made (bounded by the 500-cent ceiling). |
| 9 | nit | Generation agent attempts could use another client's task | **Fixed.** `tryAgent` checks that the task belongs to the engagement's client. The time-based idempotency key stays (each press is an explicit new generation). |
| 10 | nit | Commission claw-back used the rule in effect on the refund date; disputes and chargebacks were not clawed back | **Fixed (workstream M).** A refund or lost dispute reverses exactly what the refunded payments earned, pro rata, under the rule they earned at. A won dispute changes nothing. Flat bounties are reversed too. |
| 11 | nit | "One live attribution per client" was not enforced across lead → client | **Fixed (workstream M).** `attribute()` takes a lock, and at earning time one payee per client is chosen (earliest attribution). |
| 12 | nit | Rolling back 0036 left controlled/regression evaluations that older code would read as SOP evaluations | **Fixed.** The down migration detaches them from capabilities (an active one is suspended) and deletes them before dropping the column. |
| 13 | nit | The live model gateway was not refused in the test environment | **Fixed** in `providers.ts`, matching the other live adapters. |
| 14 | nit | Fixture model cost was recorded as real spend outside fixture mode (voice structuring, automation test runs) | **Fixed.** Outside fixture mode, fixture output costs 0. Automation test runs always record 0 for the fixture model. |

## Verification after the fixes

- Both typechecks are clean and lint shows no errors (existing warnings only).
- Affected suites rerun and passing: `ws-a-runtime`, `ws-b`, `ws-c-voice`, `ws-e`, `ws-f-marketing`, `ws-h`, `ws-i`, `academy`, `migrations`, `browser-ws-f`, `browser-ws-h`.
- The full suite before these fixes passed 873/875. One failure was the new health test, added while that run was in progress. The other was a 30 s browser timeout in `browser-ws-h` that passed on rerun. The full suite was rerun after the fixes; see HANDOFF.md for the result.
