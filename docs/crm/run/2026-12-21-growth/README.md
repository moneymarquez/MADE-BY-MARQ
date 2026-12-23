# Autonomous Growth Engine and CEO Operating System (Dec 21)

The owner's consolidated v3 master brief, built inside the existing ops app as one draft PR.
Nothing is merged, deployed, migrated, sent, published or paid for.

## M0 audit

**Baseline.**
- Branched from `main` at `e5de410` (#98 merged; it includes #99, #100 and #101 with migration 0051).
- Baseline suite on main, without browser tests: 984 passed, 3 failed. All three failures are in `tests/ops/lie.test.ts`: the Mil pitch is missing from package v2.
- Owner PR #103 fixes that. Its one commit is carried here as `766b929`, so the suite is green on this branch.

**Open PRs that overlap.**

| PR | Overlap | Resolution |
| --- | --- | --- |
| #102 | Auto-approve; takes migration 0052. | This PR uses 0053. |
| #103 | The Mil pitch in package v2. | Its commit is carried here. If #103 merges first, git drops the duplicate. |

**What was reused, not rebuilt.**

| Brief need | Existing piece reused |
| --- | --- |
| One owner approval queue | `ops.approvals` and `decide()`: owner only, fresh step-up, exact subject hash. A new kind, `growth_batch`, is added in place. |
| Durable jobs | `outbox_jobs`, with `enqueue`/`runOnce` in `server/ops/jobs.ts`. Handlers: `ge.job`, `ge.dispatch`, `ge.orchestrate`. |
| Scheduler | The existing worker's periodic jobs (`server/ops/worker.ts`). It does nothing until the owner turns scheduled runs on. |
| Email | `providers.email.send` with an idempotency key. The fixture removes duplicates. |
| Sending switches | `OPS_FLAG_OUTREACH` and `OPS_FLAG_EMAIL`, unchanged. |
| Agent trust | Academy `agent_capabilities`: no certified agent, no Auto. |
| Leads, findings, interest, suppressions, follow-ups, pitches | The LIE tables, read as they are. Opt-outs write to `lie_suppressions`. |
| Meeting times | `busyFor`, `candidateSlots` and `pickTwo` from scheduling. |
| Audit and events | `audit()`, `emitEvent()`, `requireRole`, `requireOwnerStepUp`. |
| Home | The approved Overview (`DashboardLive`). The CEO block goes under the metrics; the approved sections keep their order. |
| Lead generation | The six rows and their order on the Outreach home, unchanged. Each channel page gains views. |

## File map

**Server: `server/ops/growth-engine/`**

| File | Purpose |
| --- | --- |
| `model.ts` | Pure rules: capabilities, modes, effective mode, promotion blockers, trust record, reply classes, decision order, hashing, claim checks. |
| `control.ts` | Settings, channels and capabilities; pause and resume; policy changes; history. Invalidates waiting approvals when anything changes. |
| `reviewers.ts` | Rules-based quality review, strict reviewer-output parsing, and the optional xAI second-reviewer adapter (off by default). |
| `budget.ts` | Reserve, settle and release against daily and monthly ceilings. A zero ceiling allows no spend. |
| `pipeline.ts` | Jobs, then drafts, then validation, review and a correction loop of at most 2 revisions. Then an internal approval, or exact owner batches. Also: edit, take out, re-batch, and dispatch with every check run again. |
| `channels.ts` | The six specialists (prospecting, inquiries, organic, referrals, paid, recruitment) and reply handling. |
| `inbox.ts` | Needs you, decision detail, snooze, the Overview payload, the digest and the funnel. |
| `chief.ts` | Ask Chief of Staff: typed intents. It never approves. |
| `orchestrator.ts` | Scheduled runs, only for organizations that opted in. |
| `routes.ts` | `/api/growth/*`, for owners and managers. |

**Wiring.**
- `server/ops/app.ts`, `server/ops/approvals.ts`, `server/ops/jobs.ts`, `server/ops/worker.ts`
- `server/ops/providers.ts`, `server/ops/dashboard.ts`, `server/ops/task-inbox.ts`

**UI: `ops-app/src/growth/`**
- `ceo.tsx` — the CEO block on Overview.
- `decision.tsx` — decision cards and the decisions list.
- `autonomy.tsx` — the Autonomy page.
- `channel.tsx` — channel views and the Lead generation status line.
- `growth.css` — styles, using existing tokens only.
- Routes were added in `ops.tsx`, `outreach/index.tsx` and `outreach/channels.tsx`. A slot was added to `ui/dashboard.tsx` and `ui/home.tsx`.

**Data.** `ops/db/migrations/0053_growth_engine.sql`, with `.down.sql`.

**Tests.**
- `tests/ops/growth-engine.test.ts` (29 tests)
- `tests/ops/browser-growth.test.ts` (3 browser tests, with axe)

## Capability matrix

Key:
- **Implemented / tested:** in code, and covered by the tests named.
- **Config required:** works, but needs an owner step before it can do anything outside the app.
- **Disabled:** off by default.
- **Not implemented:** not in this PR.

| Capability | State | Evidence or the step it needs |
| --- | --- | --- |
| Control plane: Off/Prepare/Auto, desired vs effective mode with the reason | Implemented, tested | Rules tests; "every capability starts in Prepare" |
| Promotion: 20 unchanged approvals is a candidate rule only; two rejections in 7 days demote; a critical fault stops | Implemented, tested | Rules tests; the "two routine rejections…" test |
| Policy checked at enqueue and again before dispatch; approvals bound to the hash, the policy version and the artifact version | Implemented, tested | "a policy change invalidates…"; "a draft edited…"; dispatch rechecks |
| Owner-only gates (first contact, publishing, ads, hiring, referral asks): Auto refused | Implemented, tested | "Auto is refused for owner-only kinds" |
| Independent review, author ≠ reviewer, at most 2 revisions, then escalation | Implemented, tested | "unsupported claims are corrected within two revisions…" |
| Suppression, opt-out across every channel, replay safety | Implemented, tested | "a reply opt-out stops waiting work…"; "sends exactly the approved text once…" |
| Tenant isolation | Implemented, tested | "cross-tenant: another organization sees none of it" |
| Global and channel pause; only the owner resumes | Implemented, tested | "global pause holds approved work…" |
| CEO home: Today, Needs you, Handled, Ask Chief of Staff, Departments | Implemented, tested | API tests; browser test at 390 and 1440 |
| Decision cards: approve through the existing queue with step-up, reject, edit, take out, snooze | Implemented, tested | Browser test (approve with step-up); API tests (edit, reject) |
| Prospecting: call cards (internal) and email drafts (owner) | Implemented, tested | Prospecting tests. Emails are drafted only for people who gave an address. |
| First-contact email sending | Config required | OT-GROWTH-03, -04 and -10. Blocked while `OPS_FLAG_OUTREACH`/`OPS_FLAG_EMAIL` are off; the reason is shown. |
| Website inquiries: reply with two checked times | Implemented, tested | Inquiries test. Sending needs OT-GROWTH-04. |
| Organic: an honest aggregate (with its sample) or nothing; post drafts | Implemented, tested | Organic test. Publishing is not connected (OT-GROWTH-09); approved posts are handed to you. |
| Referrals: milestone clients only; every ask approved | Implemented, tested | Referrals test. Sending needs OT-GROWTH-04. |
| Paid: paused campaign draft with a simulated stop-loss | Implemented, tested | Paid test and stop-loss rules. **No ad account connection: launching ads is not implemented.** |
| Recruitment: capacity check, role draft, rubric | Implemented, tested | Recruitment test. **Job-board posting is not implemented**; approved posts are handed to you. |
| Spend ceilings, reserve and settle | Implemented, tested | Second-reviewer test. Defaults to $0, so nothing is spent. |
| Second reviewer (xAI) | Disabled; config required | Fixture-tested only (OT-GROWTH-07). No live call has been made. |
| Scheduled runs | Disabled; config required | OT-GROWTH-06. "nothing runs on a schedule until switched on" |
| Provider webhooks for replies (inbound email) | Not implemented | Replies are entered on the record. Webhooks would call the same `recordReply`, which is already replay-safe. |
| Model-written drafts | Not implemented, by design | Specialists are rules-based, so there is no model cost. The model gateway can be added behind the same review and budget. |

## Tests

<!-- results filled at the end of the run -->
See the PR description for the final numbers. Commands:
- `npx vitest run` (with `TEST_DATABASE_URL`)
- `npm run typecheck`
- `npm run lint`

## Migration and rollback

- **Up:** `0053_growth_engine.sql` adds 13 `ge_*` tables and adds `growth_batch` to `approvals_kind_check` in place.
- **Down:** `0053_growth_engine.down.sql` refuses while growth approvals are pending. It then deletes decided `growth_batch` approvals, restores the constraint and drops the tables.
- The suite's migration test rolls every migration down and back up.
- Not applied anywhere. See OT-GROWTH-01.

## Rollout (each stage needs the owner's go-ahead)

1. **Staging, manual.**
   - Apply 0053 after a backup.
   - Set the sender details.
   - Start prospecting and inquiries runs by hand.
   - Check: the drafts are correct and the evidence is real. Nothing is sent: the flags stay off.
2. **Staging, sandbox email.**
   - Turn the flags on with the sandbox recipient allow-list.
   - Approve one batch.
   - Check: exactly the approved text arrives, once, and an opt-out reply stops everything for that business.
3. **Production, Prepare only.**
   - Apply 0053 after a backup. Flags off.
   - Manual runs for one week.
   - Check: no rejected batches, and Needs you stays short.
4. **Production, scheduled runs.**
   - Turn scheduled runs on.
   - Sending stays approval-only.
5. **Optional.**
   - Second reviewer in Shadow, with spend ceilings.
   - Later, Auto for internal capabilities that have earned it (OT-GROWTH-08). Never for owner-only kinds.

## Screens

Before (main) and after, at 390 and 1440 px: `screens/`. The "after" shots come from `tests/ops/browser-growth.test.ts`, on real API data with test-mode providers.
