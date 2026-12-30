# Release evidence
Run npm run typecheck, npm run lint, npm run test:ops, npm run build:ops and npm test in an isolated test environment with existing tooling. Include tests/ops/browser-sweep.test.ts. Compare baseline failures on the same clock and database. Never run migration commands against production. Attach command, commit, result and artifact for each case. Blocked is not passed.

Case | Expected proof
---|---
Flag and identity | Off leaves existing experience intact. Owner allowed. Rep, manager, client, anonymous and cross-workspace access to owner sprint denied at API and UI. Normal authorized CRM routes still work.
Persistence | Concurrent starts yield one sprint. Two devices agree. Retry, stale edit, refresh, sign-out and resume do not double-count.
Clock | Fixed Denver dates spanning both DST changes, Friday review, weekend commitments, missed day, day 90 and 91. Day 91 retains outstanding obligations.
Supply | With 8 Q contacted and 12 eligible ready, gap 10. With 3 G contacted and 9 eligible ready, gap zero. Empty provider, partial failures, duplicates, leased leads, pending approval and suppressed entries never inflate ready totals. Concurrent refill cannot duplicate work.
Safety | Opt-out between draft and action stops contact. Rejected evidence prevents outreach. No send on view or offline retry. No paid pull or model call above cap. No real external side effects.
Priority | Callback due now beats prospecting. Delivery-only preserves promises. Fifteen routine reminders cannot hide an agreed callback. Deferral requires a date. No quota debt. Empty day gives a stop state.
Offers | Historical $500/$750/$1,000 drafts and signed quotes unchanged. No automatic $99 enrollment. G includes explicit monthly terms. Mil pitch unchanged. Approval and expiry enforced.
Lifecycle | Exercise both lanes with synthetic lead, review, manual contact, reply, meeting, proposal, test signature, test payment, duplicate/reordered webhook, project, blocked access, fulfillment, client evidence, review and renewal. Failed payment creates no paid job. One qualifying purchase creates one checklist.
Reporting | Two $300 receipts and one $50 refund give $550 net receipts before fees. Unpaid proposal adds zero. Optional $99 counts in monthly recurring only when active, never treated as collected before receipt. Trial, cancellation, partial refund, payout lag and pre-sprint leads tested. Distinguish revenue from cash available and personal income.
Coaching | Show denominators, source drill-down, timestamp, missing-data warning and one recommendation. Unique responding businesses divided by contacted cohort. Held meetings and paid wins use that same cohort. Never compare incomplete windows silently. No automatic changes.
UX | iPhone 390, iPad portrait and landscape, desktop 1440, light/dark/auto, keyboard, zoom, reduced motion, axe, focus return, no overflow. Compare against untouched master and document intended differences.
Recovery | Rehearse isolated restore, compare row counts, IDs, relationships, permissions, historical totals, notes, suppression and event IDs. Disable flag and jobs without deleting data. Reconcile in-flight work before restart.

Staging gate: verify environment identity, backup restore, sandbox routing, off switches, owner test account and approval before deployment. Demonstrate first sellable workflow with no paid integrations. For live rollout report separate readiness for each provider, credential owner, cost ceiling, sender identity, permissions, health check, rollback and any blocked features. Never declare the system live from a PR or test suite.
