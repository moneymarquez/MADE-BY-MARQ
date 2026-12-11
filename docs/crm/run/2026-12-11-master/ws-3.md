# W3: Analytics (§11) and Billing (§12)

Branch `worktree-agent-a17f53c2ed5552aea`, based on lead commit `6b12ddd`. Metric version `2026-12-11.1`.

## Requirement map

| Requirement | Status | Files | Tests | Owner action |
|---|---|---|---|---|
| §11 Made by Marq: calls → conversations → interested → meetings → closed | Done (cohort: businesses first called in the period) | `server/ops/analytics-sections.ts` (`agency`), `ops-app/src/analytics/analytics.tsx` | analytics-billing "agency funnel", analytics-calc funnel | — |
| §11 contact / interest / meeting-to-close / overall rates | Done; empty denominator shows "—" | `server/ops/analytics-calc.ts` | analytics-calc rates | — |
| §11 acquisition channels | Done (first-touch channel else intake source) | analytics-sections.ts | browser-analytics | — |
| §11 conversion by industry, territory, pitch, person, service | Done ("Not recorded" for missing values) | analytics-sections.ts, analytics-calc.ts `funnelBy` | analytics-billing, analytics-calc | — |
| §11 revenue and CAC ("Not available" until spend recorded) | Done; CAC owner-only, manager sees "Owner only" | analytics-sections.ts | analytics-billing (CAC 2,500; manager null) | Record acquisition expenses to see CAC |
| §11 recommendations only when data-derived | Done (min 20 dialed per group; each with evidence) | analytics-calc.ts `recommendations` | analytics-calc | — |
| §11 Client growth score 0–100, weights 30/25/15/15/15, scope, confidence | Done; missing data lowers confidence, not score; readings append-only | migration 0031, analytics-calc.ts `growthScore`, analytics-sections.ts | analytics-calc growth, analytics-billing growth (42, 0.45 → 0.64) | Add metrics/baselines per client (none exist yet; no data invented) |
| §11 AI workforce: verified tasks, first-pass, corrections, reliability, cost/task, per agent, Academy link | Done (links `/app/team`) | analytics-sections.ts `workforce` | analytics-billing workforce | — |
| §11 Profitability: recognized vs collected, expenses, operating profit before tax, margins by client/service, ad funds separate, overhead documented | Done, owner only (audited) | analytics-sections.ts `profitability`, metric-dictionary.md | analytics-billing profitability | OT-FIN-01 below |
| §11 date filters 7/30/90/custom | Done (business time zone) | `server/ops/analytics-period.ts`, `ops-app/src/analytics/charts.tsx` | analytics-calc periods, browser-analytics | — |
| §11 owner/manager server-enforced; finance owner-only | Done; denials audited | analytics-routes.ts, analytics-period.ts `requireRoleAudited` | analytics-billing "staff and client denied", "other org isolated" | — |
| §11 permissions.md, metric-dictionary.md new version | Done | `docs/crm/permissions.md`, `docs/crm/metric-dictionary.md` | — | — |
| §12 Overview: cash collected, MRR, outstanding, upcoming | Done; MRR "Not available" until a service plan is linked to a schedule | `server/ops/billing-finance.ts`, `ops-app/src/billing.tsx` | analytics-billing overview (net = ledger sum) | — |
| §12 Client billing | Done; the existing balances, pay-link rotate/revoke, reconciliation queue and history moved here unchanged | billing.tsx (`BillingLedger`), billing-finance.ts `clientBilling` | billing-tab 12/12, analytics-billing | — |
| §12 Expenses: owner-only CRUD, six categories, minor units, bookkeeping only | Done; edit with version check, void not delete, every write audited | migration 0031, billing-finance.ts, billing-routes.ts | analytics-billing expense CRUD + audit, owner-only, isolation; browser-analytics records 49.99 → 4999 | — |
| §12 Services & pricing: versioned, future-only, delivery estimates, margins | Done; new prices go through catalog versions (D-28 owner approval); proposals/installments keep their own amounts | billing-finance.ts `pricing`, billing.tsx | analytics-billing pricing (v1 60%, v2 66.7%, old proposal unchanged) | Approve proposed price versions in Approvals |
| §12 Financial forecast: projected vs actual, cash-flow scenarios | Done, owner only; starting balance "Not available" (no bank feed) | billing-finance.ts `forecast` | analytics-billing forecast | — |
| No live payment action, refunds, charges; browser amounts never reach Stripe | Done: no such routes or buttons | billing-routes.ts | browser-analytics (no mark paid/refund/charge buttons) | — |
| Do not migrate EcoDeMarq data | Not migrated | — | — | Owner task below |
| Browser test 390×844 and 1280×800 with axe | Done, port 3203 | `tests/ops/browser-analytics.test.ts` | 6/6 | — |

## Owner task notes (not added to ops/owner-tasks/README.md, which W3 does not own)

- **OT-FIN-01, accountant review.** Recognized revenue is a billing-basis management figure (installment due date) and "operating profit before tax" is not tax accounting. Ask a CPA whether service revenue should be recognized on delivery instead; the definition is versioned so it can change.
- **Billing system of record.** D-02 recommends the ops CRM as system of record; D-21 (EcoDeMarq data) stays open. No EcoDeMarq billing history was imported, so totals start from ops ledger data only. Decide whether to import history (as read-only, `source = ecodemarq`) or start fresh.

## Assumptions

- A conversation = reached owner or another person; stages are monotone.
- CAC = acquisition-allocated expenses ÷ clients whose first payment is in the period.
- Ledger agent cost is shown, not added to expenses; the provider invoice is recorded as an AI expense.
- Expenses need no step-up (bookkeeping only, no money moves), but are owner-only and audited.

## Shared-file edits

- `server/ops/app.ts`: two imports, two register calls after `registerAiRoutes`.
- `ops-app/src/ops.tsx`: one import; the Billing and Analytics `case` lines now pass `role`; the old in-file `Analytics` function moved to `ops-app/src/analytics/analytics.tsx`.

## For the lead: tests/ops/browser.test.ts

Its Billing assertions need updating: balances ("Balances by engagement", the Billing UI Co table, rotate/revoke/resolve, `dp_ui_orphan`, "Nothing to reconcile.", the new pay-link field) are now under `/app/billing/clients`; "Payments off" and "Export ledger" stay on `/app/billing`. Analytics headings "Funnel", "Lead sources" and "Operations" became "Sales funnel" etc., with the lifecycle under "Client lifecycle and operations"; the include-practice checkbox is now a switch.
