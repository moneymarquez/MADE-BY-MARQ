# Independent code review — master run (Dec 11, 2026)

A separate review agent read `origin/main...HEAD` for the server and
migrations (every changed file in `server/ops/`, `server/static.ts`,
migrations 0027–0033 with their down files, and `ops-app/public/sw.js`).
It was given the code and the product's hard rules, not the authors'
conclusions. Each finding below says what happened to it.

## Blocking

| # | Finding | Outcome |
|---|---|---|
| B1 | Dialing permissions (`assertDialing`) were defined and unit-tested but called by no route, so switching a capability off had no effect on the server. An approved-but-untrained rep (stage `training`) also kept full calling access. | Fixed: `server/ops/lie-dialing.ts` calls `assertDialing` from the LIE and outreach route handlers (8 capabilities, territory/industry/campaign/client scope, neighborhood ownership). `tests/ops/lie-dialing.test.ts` (10 tests) covers a 403 and an audit row per capability, the basic preset, an out-of-territory lead, cross-org 404, and an approved-but-untrained rep (`dialing_inactive`). Existing LIE tests now give staff an explicit policy through the owner API; no assertion was removed. Not wired: `offer_discounts` (no LIE route takes a discount), and the read-only neighborhood list, session view, coverage, demand and catalog routes (see ws-4.md). The UI still shows Find Leads to staff without the capability; the server refuses them. |

## Should fix

| # | Finding | Outcome |
|---|---|---|
| 1 | `team-onboarding.decide` read the onboarding row before locking, so two concurrent decisions could both pass the version check | Fixed: lock the membership row, then re-read the onboarding row `for update` before comparing versions |
| 2 | Activation creates the project in its own transaction before the activation transaction | No change. `createProject` re-checks readiness under the engagement lock, so a project exists only when the requirements were met. A retried activation reuses it. This matches the existing project-creation path. |
| 3 | Removing a person left their queue leases, so their leads stayed blocked for up to 2 hours | Fixed in `people.removeAccess`; test `review-fixes.test.ts` |
| 4 | Portal ticket message and attachment lookups were not org-scoped, so another org's ticket answered differently from a missing one and was locked | Fixed: both queries filter by the caller's organization; test `review-fixes.test.ts` (fails without the fix) |
| 5a | Takeover edit/return read the takeover without a lock | Fixed: `loadTakeover(…, lock = true)` inside the transactions |
| 5b | `GET /api/billing/pricing` sent cost estimates and margins to managers although `permissions.md` says "no costs" | Fixed: costs are removed server-side for non-owners; margin reads "Owner only."; assertion added to `analytics-billing.test.ts` |

## Found by CI after the review

| # | Finding | Outcome |
|---|---|---|
| C1 | Migrations 0024 and 0025 (already on `main`) and 0027, 0028, 0032, 0033 use unqualified table names and rely on an earlier file's `set search_path` running on the same pooled connection. A migrator on a fresh connection fails, for example a production `migrate` that resumes after 0023. CI hit it in the concurrent-migrators test. | Fixed in the runner (`server/ops/db.ts`: `set local search_path to ops, public` before each file), so no applied file changes checksum. New test `migrations.test.ts` "fresh connection … resume after 0023" fails without the fix. |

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
