# Issue #76: lead acquisition, approvals and queue builder (includes #75)

Branch `claude/new-session-y02hvu`. Draft PR only. Nothing here was deployed, merged, or sent to any prospect.

## Traceability

| #76 section | What was asked | Status | Where | Tests |
|---|---|---|---|---|
| §1 Lifecycle | Find Leads → Pending Approval → Approved → County & Industry → Build Queue → Dial → Outcome → Feedback | Done | `server/ops/lie-approvals.ts`, `lie-calls.ts` (`eligible` requires `approved`), Calls page | `lie-quickwins` approvals test; `browser-lead-approvals` |
| §1 States kept apart | Approval ≠ calling status ≠ queue ≠ outcome ≠ suppression | Done | migration 0048 (`approval_status` + reason/note/by/at on `lie_opportunities`); a lead with an outcome cannot be re-decided (409 `has_outcome`) | `lie-quickwins` |
| §2 All 50 states | 50 states + DC, AZ on `America/Phoenix` | Done | `server/ops/us-states.ts`, `canonCity`, `timezoneFor`, package `places_seed` (AZ Maricopa 30 towns, Pinal 10) | `lie-quickwins` model test |
| §2 `gmaps` source | New source kind | Done | migration 0048, `sourceKindOf`, `lie-maps-worker.ts` | `lie-quickwins` CSV + pull tests |
| §2 / #75 Pulls | OpenStreetMap (Overpass) and Google Maps scraper pulls behind flags | Done, off by default | `lie-osm.ts`, `lie-maps-worker.ts`, `lie-pulls.ts`, job `lie.extract_pull`, Sources panel | `lie-quickwins` (mirror fallback, roles, cooldown, org isolation, polling) |
| §3 Quick Wins | New mode; no-website hold relaxed only through evidence states | Done | `qualifyQuickWin`, `QUICK_WIN_RECIPES`, `websiteEvidence` | `lie-quickwins` Quick Wins test; `lie.test` hold reason |
| §3 Evidence states | confirmed / observed / unknown / unavailable / not_applicable | Done | `lie_evidence.state`, `recordCheck` | `lie-quickwins` |
| §3 Browser audit | Behind `OPS_BROWSER_AUDIT_URL` + `OPS_FLAG_LIE_BROWSER_AUDIT`; no Chromium in ops | Client done; worker not provided | `browserAuditClient`, `withBrowserAudit`, `browser_seconds` ceiling (default 0) | `lie-quickwins` browser-audit test (gating, worker request, value clamping, private URLs refused) |
| §4 Find Leads layout | Methods (Free Scrape, High Demand, Quick Wins, Growth Signals) + config panel, no auto-scroll; Live results; Sources + Advanced; Territory; history | Done | `ops-app/src/outreach/find.tsx`, `find-config.tsx` | `browser-lead-approvals` (1440/820/390, order, no scroll, axe) |
| §4 Questions | Where (3–5 counties, thin evidence = exploratory), Who (≤10 industries), How many (10/20/50/100/300/Custom, split) | Done | `GET /api/lie/recommend`, `FindConfig` | `lie-quickwins` recommend test |
| §5 Calls page | Session controls (no fixed "Start Dialing 20"), Approved leads folders × groups, bounded Approvals grid (~4 per row), Review Mode (swipe, buttons, keys, reasons), Booked meetings | Done | `ops-app/src/outreach/approvals.tsx`, `pages.tsx` | `browser-lead-approvals` |
| §6 Pitch prep | County-aware, truthful, deterministic fallback | Done (template-only) | `server/ops/lie-pitch-prep.ts`; pitch versions with local-client claims are refused | `lie-quickwins` §6 tests |
| §6 Analytics | Connect method, industry, county, approvals… to existing analytics | Partial | Rejection feedback by county × industry (`/api/lie/approvals/feedback`) feeds recommendations. Approval decisions are audited. No new analytics dashboards were added | `lie-quickwins` |
| §7 Deferred | Showcase redesign, mockups, SMS, autonomous calling | Not started (deferred, as the issue asks) | n/a | n/a |
| §8 Acceptance | Migrations on 0047 with rollback; `npm test`; screenshots; pilot; PR body | See below | | |

## Migration, deploy, rollback

- `ops/db/migrations/0048_lead_approvals_quick_wins.sql` (on top of 0047) and `.down.sql`.
- Existing opportunities are backfilled `approved`; the column default then becomes `pending_approval`.
- Deploy as in `docs/crm/run/2026-12-11-master/DEPLOY.md`: backup → staging image → `node dist-server/ops.js migrate:status` → `migrate` → `/readyz` 200 → smoke (Find leads, Call queue → Approvals) → production with the same tag.
- No new required variable. Every new provider is off unless its flag and URL are set.
- Rollback: redeploy the previous image, then run the down migration only if needed. It refuses while Quick Wins campaigns, `gmaps` runs or check/Lighthouse/screenshot evidence exist.

## New settings (all optional, all off by default)

`OPS_FLAG_LIE_OSM_PULL`, `OPS_OVERPASS_URLS`, `OPS_FLAG_LIE_MAPS_PULL`, `OPS_MAPS_SCRAPER_URL`, `OPS_MAPS_SCRAPER_TOKEN`, `OPS_LIE_PULL_COOLDOWN_MINUTES`, `OPS_FLAG_LIE_BROWSER_AUDIT`, `OPS_BROWSER_AUDIT_URL`, `OPS_BROWSER_AUDIT_TOKEN`. Owner tasks OT-LIE-07 to OT-LIE-10.

## Limitations (honest)

- **No live pilot was run.** The build environment cannot reach Overpass, Google Maps, the scraper worker or business websites, and no deploy was authorized. Every pull and check is tested with fixtures only.
- The OpenStreetMap fixture is hand-made in Overpass's response shape, not a recorded live response.
- The Google Maps worker client follows the open-source worker's REST API (`/api/v1/jobs`); it has not been run against a real worker.
- Pitch prep is deterministic templates only. No AI personalization is wired in, so there is nothing to cache yet; `evidenceKey` is the cache key for when it is.
- County provenance is "as listed" or "worked out from the town"; it is not independently verified.
- The browser-audit worker itself is not part of this PR.
- Analytics: rejection feedback is new; no new charts were added to the Analytics screens.

## Screenshots

Desktop (1440), iPad (820) and phone (390), taken by `tests/ops/browser-lead-approvals.test.ts` with fixture data: `screens/lead-acq-*.jpg`.
