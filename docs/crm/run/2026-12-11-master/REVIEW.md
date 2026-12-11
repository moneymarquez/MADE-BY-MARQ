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

## Wave 2 review (G1, G2, G3 and integration fixes)

This was a separate independent review of `bf6f0fb..f79f02d`. It was read-only and checked each finding against the code paths.

**Blocking:** none.

### Findings and what happened

| # | Finding | Severity | Status |
|---|---|---|---|
| W2-1 | Speed to lead counted cancelled or failed messages as contact (`queued_at` stays set after cancel) | should-fix | **Fixed.** Only `queued`, `sent` and `provider_confirmed` deliveries count (`analytics-sections.ts`). |
| W2-2 | Bulk-discovered LIE prospects were mixed into the headline speed-to-lead figures | should-fix | **Fixed.** They are kept in the per-channel table but left out of `overall` (`analytics-calc.ts`). The panel text says so. Test in `g3.test.ts`. |
| W2-3 | A stored upload stays in storage if the DB insert fails; removed files still count toward the 30-file cap | nit | **Open.** The file stays private, so nothing leaks. A clean-up job is future work. |
| W2-4 | Autosaves from one browser are not ordered; a slow older save can overwrite a newer one | nit | **Open.** Low risk with one person typing. |
| W2-5a | Import rollback could race a new contact attempt (500 instead of 409) | nit | **Fixed.** The batch's leads are locked `for update` before the checks. |
| W2-5b | Target date message said "cannot be in the past" but allows yesterday | nit | **Fixed.** The message now explains the one-day time-zone allowance. |
| W2-5c | Target and cost audit rows carry no `scope.client_id` | nit | **Open.** The rows are audited; they are just harder to filter by client. |
| W2-6 | Page loads write a row version (`on conflict do update`) to make sure the onboarding template exists | nit | **Open.** It is correct but wasteful. |
| W2-P | **Pre-existing:** import rollback was not scoped to the organization. An owner who knew another organization's batch id could change that organization's attributions, duplicates, id map and batch status. | serious (pre-existing) | **Fixed.** The batch is loaded with `organization_id` (404 otherwise) and every statement is scoped to it. A regression test in `outbox-crm.test.ts` fails on the old code and passes now. |

### Confirmed sound by the reviewer

- **Guest tokens:** each link only reaches its own submission and files. Answers can only name files from the same submission and question.
- **Uploads:** checked by the file's own bytes, with a size cap, a count limit taken under a row lock, keys built by the server, and private storage only.
- **Team entry:** checks role, organization and client access, locks the submission and audits each action without recording answer values.
- **Proposal costs:** visible only to the owner, never read by any other code, and kept out of the content hash.
- **Delivery targets and contact attempts:** scoped and audited; contact attempts are append-only.
- **Migrations 0034 and 0035:** each down file reverses its up file, and the composite foreign keys keep each row's children in the same organization.
