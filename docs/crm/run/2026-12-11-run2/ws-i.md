# WS-I: Outreach, speed to lead, recruitment, referrals, compensation

**Branch:** `worktree-agent-a9f347ff7ce410cf9` (from `claude/new-session-y02hvu` at `6fe732b`). **Migration:** 0044. **Browser port:** 3219.

## Requirement map

| Row | What was built | Where |
|---|---|---|
| MB-4.10 city zoom / radius search | Place list for a state (seed towns, plus Census places with coordinates when the owner imports them); add cities to a search; "Radius search" switch with a centre city, typed lat/lng or a point picked on the map, 0.5 to 100 miles; city dots, radius circle and zoom on the Find leads map; the search form shows the radius. The campaign stores `radius`; discovery skips businesses outside it (`outside_radius` counter). Dialing permissions: when a radius is given and no counties are chosen, the counties are derived from place centroids inside the circle and the normal `dialNewSearch` territory check runs on them (never wider than the circle); with seed places only, the check is state-wide. | `server/ops/places.ts`, `lie-discovery.ts`, `lie-routes.ts`, `scripts/lie/census_places.mjs`, `ops-app/src/outreach/{radius,map,find}.tsx`, `ops-app/src/lie.tsx` |
| MB-5.5 confirmed no website | Append-only `lie_website_checks` with kind, result, source, URL, date and recorder: rep confirmation (from the call), listed-site dead check, and website research (provider observation via the LIE research provider: fixture by default, live only with `OPS_FLAG_LIE_WEB_RESEARCH`; off → 409 and nothing recorded). The verdict (newest decisive evidence wins) is shown with its source and date on the business card. A listing with no website is shown as "No website found", never as confirmed. | `server/ops/lie-website.ts`, `ops-app/src/outreach/website-evidence.tsx`, `intel.tsx` |
| MB-8.9 speed to lead | "Record contact attempt" button on the lead inbox (owner/manager, uses the existing append-only contact-attempts API). Five stages per lead: inquiry received → in CRM → notification sent → first authorized response → booking, with times. Notifications: a DB trigger inserts in-app `lead_notifications` for active owners/managers on each new real lead (demo, duplicate and imported leads excluded). Analytics speed panel adds missed inquiries (no response within target), after-hours arrivals, booking rate, quality (qualified/disqualified/unknown) and median time per stage; LIE prospects stay out of the headline. | `server/ops/lead-speed.ts`, `analytics-calc.ts`, `analytics-sections.ts`, `ops-app/src/lead-speed.tsx`, `ops-app/src/analytics/analytics.tsx` |
| MB-4.6 recruitment | Candidates (name, optional email, role, source only), stages applied → screening → interview → offer → hired / declined (decline needs a reason), stage events (append-only), interviews recorded (calendar invitation always `not_sent`; nothing is sent), archive removes email and notes. Funnel and median time in stage on the Recruitment channel. Owner/manager only, org-scoped, audited. | `server/ops/recruitment.ts`, `ops-app/src/outreach/people-money.tsx` |
| MB-4.6 partners / referral commissions | Partners and referrers; attributions of a lead or client to a partner or (owner, step-up) a team member, one live credit each, voidable with a reason; versioned commission rules (percentage of each payment, or flat on the first payment) set by the owner with step-up; earned commission computed from ledger payments (refunds claw back percentage commission), never stored; payout records (owner, step-up, dates not in the future, nothing executed); partner statements. Managers see partners and credits but not amounts. | `server/ops/people-money.ts`, `commission-calc.ts` |
| MB-4.6 CAC | CAC = (acquisition spend + commissions earned in the period) ÷ new clients, only when spend or commission inputs exist; otherwise "not measured" with the reason. Commission total shown to the owner. | `server/ops/analytics-sections.ts` |
| MB-13.15 compensation | Versioned compensation plans per team member (base kind and amount, commission percent, effective date, note), owner only with step-up, audited; the person can read their own. Statement: credited clients, commission earned (90 days and all time), payouts recorded, owed. Team → People profile and Team → My compensation now show it. | `server/ops/people-money.ts`, `ops-app/src/team/Compensation.tsx`, `People.tsx`, `TeamSection.tsx` |

Append-only triggers guard website checks, commission rules, compensation plans and recruitment stage events. The down migration removes everything 0044 adds, including the `lie_campaigns.radius` column.

## Shared-file edits

- `server/ops/app.ts`: one import and one `registerOutreachPeopleRoutes(route, db);` line.
- `ops-app/src/ops.tsx`: one import and one "Speed to lead" column in the lead inbox table.
- `tests/ops/lie-outreach.test.ts` (another workstream's test): the referrals channel no longer reports commissions as "not tracked"; the assertion now expects the partner count.
- Also edited inside Outreach/Team/Analytics (owned areas): `lie-outreach.ts` channel metrics, `channels.tsx`, `outreach.css`, `intel.tsx`, `find.tsx`, `map.tsx`, `lie.tsx`, team files.

## Assumptions

- Commission rule in effect on the payment day applies. Flat commission is earned once on the first payment and is not clawed back on refund; percentage commission is clawed back on refunds.
- Team commission needs an explicit credit (attribution) of the lead or client to the person; nothing is inferred from who called.
- Radius → county derivation uses place centroids from the Census file; a town whose centroid is outside the circle does not widen the territory.
- Payments counted follow the report mode (test or live) like the rest of Analytics.
- "Missed" means no recorded authorized response within the scheduling target; after hours uses the organization's working hours and time zone.

## Owner steps

1. Optional, for city coordinates and radius centres: download the Census Gazetteer places file (and the places-by-county file) and run `node scripts/lie/census_places.mjs --gazetteer <file> --by-county <file> --vintage 2023 --out ops/places/us-places.ndjson` (or set `OPS_PLACES_FILE`). The app never downloads it.
2. Website checks and research run on the fixture provider until `OPS_FLAG_LIE_WEB_RESEARCH` is switched on.
3. Record compensation plans and commission rules (owner, fresh sign-in).

## Tests

- `tests/ops/ws-i.test.ts`: 11 tests (pure: speed stages and missed/after-hours, commission lines and clawback, website verdict, distances, Census parsing; integration: places, radius search permissions, website evidence and research-off refusal, speed stages and notifications, recruitment funnel and roles, partners/rules/payouts/CAC with step-up and tenant negatives, compensation plans and statements with role and step-up negatives).
- `tests/ops/browser-ws-i.test.ts`: 12 tests at 390×844 and 1280×800 (radius search with keyboard switch, website evidence, contact attempt and stages, recruitment, referrals, compensation owner and staff), axe wcag2a/aa/21aa, no sideways scroll.
- Regression: lie-outreach, lie, g3, analytics, migrations and the browser outreach, lie and g3 suites pass.

## What is left

- Interview calendar invitations are recorded as not sent; sending needs the calendar provider (`OPS_FLAG_CALENDAR`) and is out of scope.
- Payouts are records only; executing payouts is not built.
- Notifications are in-app only (no push, email or text).
- The national places file is not committed; without it radius centres must be typed or picked on the map.
