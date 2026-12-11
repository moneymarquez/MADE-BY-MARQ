# Independent code review — master run (Dec 11, 2026)

A separate review agent read `origin/main...HEAD` for the server and
migrations (every changed file in `server/ops/`, `server/static.ts`,
migrations 0027–0033 with their down files, and `ops-app/public/sw.js`).
It was given the code and the product's hard rules, not the authors'
conclusions. Each finding below says what happened to it.

## Blocking

| # | Finding | Outcome |
|---|---|---|
| B1 | Dialing permissions (`assertDialing`) were defined and unit-tested but called by no route, so switching a capability off had no effect on the server. An approved-but-untrained rep (stage `training`) also kept full calling access. | IN PROGRESS (updated when the wiring lands) |

## Should fix

| # | Finding | Outcome |
|---|---|---|
| 1 | `team-onboarding.decide` read the onboarding row before locking, so two concurrent decisions could both pass the version check | Fixed: lock the membership row, then re-read the onboarding row `for update` before comparing versions |
| 2 | Activation creates the project in its own transaction before the activation transaction | No change. `createProject` re-checks readiness under the engagement lock, so a project exists only when the requirements were met. A retried activation reuses it. This matches the existing project-creation path. |
| 3 | Removing a person left their queue leases, so their leads stayed blocked for up to 2 hours | Fixed in `people.removeAccess`; test `review-fixes.test.ts` |
| 4 | Portal ticket message and attachment lookups were not org-scoped, so another org's ticket answered differently from a missing one and was locked | Fixed: both queries filter by the caller's organization; test `review-fixes.test.ts` (fails without the fix) |
| 5a | Takeover edit/return read the takeover without a lock | Fixed: `loadTakeover(…, lock = true)` inside the transactions |
| 5b | `GET /api/billing/pricing` sent cost estimates and margins to managers although `permissions.md` says "no costs" | Fixed: costs are removed server-side for non-owners; margin reads "Owner only."; assertion added to `analytics-billing.test.ts` |

## Confirmed sound (reviewer's checks)

- Every new query filters by `organization_id` or goes through an org-checked parent.
- `clientScope` parameters are numbered correctly.
- The client portal takes the client from the membership. Owner "view as" is read-only and audited.
- No input reaches dynamic SQL.
- Activation is owner-only. Only payment and countersign can be waived, with step-up. Readiness is re-checked under the lock.
- Expenses are owner-only, versioned, voided rather than deleted, and audited.
- Down migrations reverse their up migrations.
- The service worker never caches `/api/`, `/webhooks/` or navigations.
- The Integrations page shows variable names and set/unset only, never values.

## Not reviewed by the agent

The front end got no line-by-line review. It is covered by the browser
tests: axe, the role-based menu, staff denial, and the seven-width screens
test.
