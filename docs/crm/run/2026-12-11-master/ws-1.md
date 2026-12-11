# W1: Outreach & lead acquisition (§4) and Calling workspace (§5)

Branch `worktree-agent-aa0882ff1e7f4b27b`. Everything is fixture-only. Nothing sends, spends or calls a live provider, and every new flag defaults to off.

Test files: `tests/ops/lie-outreach.test.ts` (server, includes negative authorization), `tests/ops/browser-outreach.test.ts` (port 3201, 390x844 and 1280x800, axe) and `tests/ops/browser-lie.test.ts` (updated for the workspace, port 3198, axe).

## §4 Outreach & lead acquisition

| Requirement | Status | Files | Tests | Owner action |
|---|---|---|---|---|
| Outreach home: title, subtitle, daily goal progress, Continue calling | implemented | `ops-app/src/outreach/index.tsx`, `ui.tsx`, `server/ops/lie-outreach.ts` (`home`, `goalProgress`) | lie-outreach "home"; browser-outreach home | — |
| Lead workspace group (Find leads, Call queue, Follow-ups, Analytics, Pitches) with real counts | implemented | `index.tsx`, `pages.tsx` | lie-outreach "home"; browser-outreach | — |
| Lead generation channels (6) with icons, subtitles, real count badges (omitted with no data), full dashboards at `/app/outreach/channel/<key>` | implemented | `channels.tsx`, `lie-outreach.ts` (`channel`) | lie-outreach "channels + authz"; browser-outreach paid ads | — |
| Paid advertising / Organic: performance first, 7/30/90 filters, spend/leads/CPL/revenue shown as "Not available — connect …" plus steps | implemented (not connected, honestly) | `channels.tsx`, `lie-outreach.ts` | as above | Approve and connect Meta/Google Ads and an organic analytics connector |
| Business prospecting / Website inquiries / Referrals / Recruitment dashboards from real data | implemented (owner/manager; staff see a plain note) | `lie-outreach.ts` | lie-outreach channels (staff 403, other org) | — |
| CAC, partner commissions, interview pipeline for recruitment | partial (no data source in the schema; labelled not available) | `lie-outreach.ts` | — | Decide the data sources |
| Find leads: three methods (Free scrape / High demand / Growth signals) feeding existing discovery runs | implemented (fixture extracts only) | `find.tsx`, `lie.tsx` (`NewSearch` preset) | browser-lie, browser-outreach | — |
| Interactive US map (us-atlas + topojson-client + d3-geo geoAlbersUsa SVG, lazy chunk), state→county zoom, multi-select, county search, keyboard equivalents | implemented | `map.tsx`, `find.tsx`, `us-atlas.d.ts`, package.json deps | browser-outreach (49+ states, 29 UT counties, select Utah County) | — |
| Coverage colours (green untouched, orange working, red worked; a state is never red as a whole) | implemented | `lie-outreach.ts` (`coverage`), `map.tsx` | lie-outreach coverage; browser-outreach (`path.st.worked` = 0) | — |
| City-level zoom / radius search | partial (city filter in search and pool only) | — | — | Approve a Census places import beyond the seed list |
| Demand overlay (NOAA) behind a flag; fixture in tests; off in prod | implemented (off by default: `OPS_LIE_DEMAND` unset) | `server/ops/lie-demand.ts`, migration 0028, `find.tsx` | lie-outreach demand (fixture, off=409, staff refused); browser-outreach shows the off state | Owner task: approve api.weather.gov and set `OPS_LIE_DEMAND=noaa` |
| Lead Pool: same expandable intelligence card everywhere, filters, batch select | implemented | `pool.tsx`, `intel.tsx` (`IntelCard`), `lie-outreach.ts` (`pool`) | lie-outreach pool; browser-outreach pool | — |
| Custom neighborhoods (create, assign, move, remove, archive, Continue calling) | implemented | `pool.tsx`, `lie-outreach.ts`, migration 0027 | lie-outreach (outsider 404, foreign business 400, audits) | — |
| Queue leasing: two reps never call the same lead | implemented (2h lease, renewed on activity, released on close or expiry) | `server/ops/lie-calls.ts`, migration 0027 | lie-outreach leases (concurrent starts disjoint, expiry), staff2 409 `leased` | — |
| Pitch folders / conversion tracking per pitch | partial (folders by stage; no per-pitch conversion stats) | `pages.tsx` | — | — |

## §5 Calling workspace

| Requirement | Status | Files | Tests | Owner action |
|---|---|---|---|---|
| Breadcrumb "Call queue / <county>", prospect x of N, daily goal | implemented | `workspace.tsx`, `ui.tsx` | browser-lie, browser-outreach | — |
| Business facts, Copy phone, black "Call business" `tel:` button | implemented | `workspace.tsx` | browser-outreach (tel: href) | — |
| Tabs Showcase / Roadmap / Pitch that keep their state | implemented | `workspace.tsx` | browser-lie, browser-outreach | — |
| Showcase order: Reviews & reputation, Website (no website found vs confirmed none), Pain points, How we can help, Social media (verified, listing, or labelled search fallback), Previous interactions (the only collapsed section), Call outcome always at the bottom; no nested collapses | implemented | `intel.tsx`, `workspace.tsx`, `lie-calls.ts` (listing_socials, score) | browser-lie | Connect the screenshot and review providers (owner task) to fill reputation and screenshots |
| "Confirmed no website" signal | partial (only from a recorded rep confirmation or a dead site; no external verification) | `intel.tsx` | — | — |
| Outcomes: No answer, Not interested, Callback (Not available / Spoke to receptionist / Bad timing, date and time in the prospect's time zone), Interested (notes + follow-up), Do not contact (global suppression) | implemented | `workspace.tsx`, `lie-calls.ts`, migration 0027 | lie-outreach outcomes (Denver tz conversion); browser-outreach callback | — |
| Meeting booked: names, phone with "Use number I called", email, service (Revamp / Basic scale / Complete full scale / New build), real availability, no double booking, creates the onboarding prospect through `lie-booking.ts` | implemented (the invitation stays a draft for owner approval while calendar/email flags are off) | `workspace.tsx`, `lie-outreach.ts` (`meetingBooked`) | lie-outreach (replay, slot gone, slot_taken 409, leased 409, invalid service 400) | — |
| Desktop ≥700px multi-column via container query; phone natural scroll | implemented | `outreach.css` | browser-lie (3 columns at 1440, 1 at 390), browser-outreach (>1 at 1280, 1 at 390) | — |
| Remove only the small dark "Proposed website concept" promo card; keep the showcase system | implemented | `intel.tsx` | browser-outreach asserts it is absent | — |

## Notes and assumptions

- Migrations: 0027 (outcomes, neighborhoods, leases) and 0028 (demand events), each with a `.down.sql`.
- Shared files: in `ops-app/src/ops.tsx`, one import and the `outreach` case line. `package.json`/lock gained us-atlas, topojson-client and d3-geo (plus their types). `server/ops/app.ts` is unchanged because the routes go through `registerLieRoutes`.
- The old `CallDialog` in `lie-call.tsx` is no longer used. I left it in place to keep the diff small.
- Leases last 2 hours. An owner or manager can override a lease; staff cannot.
- Links styled as buttons inside the new shell needed a colour fix (`lie.css`) to pass axe contrast.
