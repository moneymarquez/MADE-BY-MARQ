# G3 evidence: proposal cost and margin (MB-6.11), delivery targets and speed to lead (MB-8.9)

Based on `claude/new-session-y02hvu` at bf6f0fb. Migration **0035_g3_costs_targets_speed** (+ down). Metric dictionary version `2026-12-11.2`.

Tests: `tests/ops/g3.test.ts` (9: 4 pure, 5 integration), `tests/ops/browser-g3.test.ts` (8, port 3210, 390x844 and 1280x800, axe wcag2a/aa/21aa, no sideways scroll, `bypassCSP`). Also run and passing: proposal-options, studio, analytics-billing, analytics-calc, migrations, browser-studio, browser-analytics (9 files, 81 tests). Both tsc configs clean; `npm run lint` 0 errors. Screenshots: `test-results/g3/*.png` (regenerated, not committed).

## Requirement map

| Requirement | Status | Files | Tests | Owner action |
|---|---|---|---|---|
| MB-6.11 Per-option internal estimated delivery cost (minor units) with margin (price − cost, %) | Done | `server/ops/proposal-costs.ts`, `ops-app/src/proposal-costs.tsx`, `ops-app/src/panels.tsx` (OptionsView) | g3 "owner sees cost and margin…"; browser-g3 "owner-only cost and margin" | Set real costs per option; catalog estimates are only a default |
| Default from the catalog version's `cost_estimate_minor` | Done: quantity × estimate of the exact catalog version each line was priced from; labelled "catalog estimate, not confirmed"; never stored until the owner saves; a line without an estimate → "Not set" naming the item | proposal-costs.ts | g3 (option-3 missing G3-N) | Add `costEstimateMinor` to catalog versions that lack one |
| Owner only; managers/staff never receive it (server-side) | Done: `/costs` 403 for manager/staff/client (denials audited), 404 other org; no other response reads the table | proposal-costs.ts, g3-routes.ts | g3 "managers, staff, clients… never receive a cost" (no `cost`/`margin` key in commercial, builder, portal JSON) | — |
| Never reaches the client (proposal/acceptance views, portal, pay links, agreement) | Done: costs live in `ops.proposal_option_costs`, never in `proposal_versions` (portal, pay and agreement read only that) | migration 0035 | g3 portal JSON check | — |
| Versioned with the proposal version, not in the content hash | Done: keyed by `(proposal_version_id, option_key)` with its own `version`; content hash is `proposals.ts versionHash` over kind/currency/scope/plan/expiry/options only — unchanged | proposal-costs.ts | g3 "the content hash ignores costs" (content, approved and accepted hashes equal before/after edits; portal acceptance with the original hash succeeds after a cost edit) | — |
| Audited when changed | Done: `proposal.cost_set` with option, proposal version, from/to minor; stale edits 409 | proposal-costs.ts | g3 audit rows | — |
| Owner approval flow unchanged; no browser amounts for payments | Unchanged (no approval/payment code touched; the cost route is strict and takes no price) | — | proposal-options suite passes | — |
| MB-8.9a Delivery targets per project and per approved-plan milestone, on Roadmap header | Done | `server/ops/delivery-targets.ts`, `server/ops/studio.ts` (`projectMap` header.delivery), `ops-app/src/studio/targets.tsx`, `ops-app/src/studio/map.tsx` | g3 delivery test; browser-g3 targets (owner sets one at 1280) | — |
| On track / at risk / late from real task completion | Done (rules below) with a controlled clock (`h.clock.advance`) | delivery-targets.ts `targetStatus` | g3 pure + integration (at risk on blocked prerequisite, late after 5 days, done late) | Review AT_RISK_DAYS=2 and PACE_GAP=0.25 |
| Owner/manager set/adjust (audited); staff read only | Done: `delivery_target.set/clear`, staff 403 (denial audited), other org 404, unknown milestone 422, stale 409, new past target 422 | delivery-targets.ts | g3; browser-g3 staff (no Set buttons) | — |
| No invented dates | Done: target = set target, else the approved plan milestone's own due date ("Plan date"), else "No target set" | delivery-targets.ts | g3 | — |
| Accelerated targets guidance (Day 1 site … monitoring day 2), "targets not promises" | Done as a static guide and caution text; not auto-applied | delivery-targets.ts `ACCELERATED_GUIDE` | browser-g3 | — |
| MB-8.9b Speed to lead: creation → first recorded contact attempt, median and p90, per channel, in Made by Marq | Done | `server/ops/analytics-sections.ts` (`leadTimings`), `server/ops/analytics-calc.ts` (`percentile`, `speedToLead`), `ops-app/src/analytics/analytics.tsx` (SpeedToLead panel) | g3 pure (median 300, p90 2940, empty → null) + integration; browser-g3 | — |
| "—" when the denominator is empty | Done (null → "—") | analytics-calc.ts, analytics.tsx | g3 (other org empty) | — |
| Definition in metric dictionary, version bumped | Done: `2026-12-11.2` | `docs/crm/metric-dictionary.md`, `ANALYTICS_VERSION` | g3, analytics-billing | — |
| Recording contact attempts for website/intake leads | Partial: API `POST/GET /api/leads/:id/contact-attempts` (owner/manager, append-only, audited); no button on the lead screen (that is in `ops.tsx`/outreach UI, outside G3) | `server/ops/lead-contact.ts` | g3 | Add a "Record contact attempt" button to the lead screen (follow-up workstream) |
| Speed-to-lead stages notification → authorized response → booking, missed inquiries, quality | Not built: no records exist for notification or response authorization times | — | — | — |
| Legacy (free-form line) proposals' cost | Server supports option key `all`; UI shows costs for options versions only | proposal-costs.ts | — | — |

## Rules and assumptions (owner asleep)

- **Cost** is an internal estimate, owner only, no step-up (bookkeeping like expenses; no money moves). Editable at any status, including after acceptance (it never touches the accepted record).
- Catalog `cost_estimate_minor` is still authored through catalog versions (managers may propose them; D-28 owner approval). Only the per-proposal cost and margin are owner-only.
- **Target status**: scope = a milestone's task and every task it transitively waits for (project: all tasks), cancelled excluded. Done on/before target → "Done on target", after → "Done late"; open and today > target → "Late"; a blocked task, ≤ 2 days left with work not in review, or time used more than 25 points ahead of tasks done-or-in-review → "At risk"; else "On track"; no tasks → "Not measurable". The day a task was done is its `updated_at` local day (tasks have no `completed_at`). Days are in `OPS_SCHEDULE_TIMEZONE`. Pace starts at activation, else project creation.
- Milestone targets use the **approved** plan only. A new target cannot be in the past (an existing one may be moved anywhere).
- **Speed to lead channel** = the lead's acquisition channel (first touch, else source), not the attempt's channel. LIE prospects are their own channel `lie_prospecting`. Attempts before the lead's creation do not count.

## Shared-file edits

- `server/ops/app.ts`: one import and `registerG3Routes(route, db);` after `registerPortalRoutes`.
- `server/ops/studio.ts`: one import, `header.delivery` in `projectMap`.
- `ops-app/src/panels.tsx`: one import; `OptionsView` takes `owner` and renders `<OptionCosts>` for the owner.
- `ops-app/src/studio/map.tsx`: one import, one line rendering `<DeliveryTargets>` on the Roadmap view.
- `tests/ops/analytics-billing.test.ts`: the one non-additive change — the expected `metricsVersion` is now `2026-12-11.2` (forced by the requested version bump).
- `docs/crm/permissions.md`: rows for proposal costs, lead contact attempts, delivery targets. `ops.tsx` untouched.

## Notes

- `browser-studio.test.ts` passed alone and in the first combined run; one run with all browser files in parallel had a timing failure in "onboarding list and profile (1280)" that did not reproduce.
- Import-batch rollback deletes leads; a lead with recorded contact attempts would now block that rollback (foreign key) rather than lose the attempts.
