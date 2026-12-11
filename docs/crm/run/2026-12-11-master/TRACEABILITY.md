# Traceability matrix — master implementation run (Dec 11, 2026)

Every requirement of `MASTER-BRIEF.md` (MB) and the incorporated sources
(Dec 10 redesign brief = RB, Dec 9 CRM brief = CB, field guide = FG, visuals =
V) has one row. Status words:

- **Done**: implemented and covered by an automated test in this branch.
- **Partial**: some of it is implemented and tested; the row says what is missing.
- **Blocked**: cannot be finished without the owner or an outside account; the
  row names the owner task (OT-…) in `ops/owner-tasks/README.md`.
- **Not started**: no work in this run; the row says why.

"Done" never means deployed, live or verified on the owner's device. Nothing
in this run was deployed, merged, sent, charged or switched on.

**Run 2 (Dec 11, after PR #66 merged)** updates rows in place. Run 2 work is
on `claude/new-session-y02hvu`; its workstream reports are in
`docs/crm/run/2026-12-11-run2/` (ws-a … ws-i) and its owner-only actions are
listed in `docs/crm/run/2026-12-11-run2/HANDOFF.md`.

Workstream files: W0 lead (this folder), W1 `ws-1.md`, W2 `ws-2.md`, W3
`ws-3.md`, W4 `ws-4.md` hold the per-row file and test detail.

## §0–1 Execution contract, repositories and SOP

| ID | Requirement | Source | WS | Status | Implementation / evidence | Owner action |
|---|---|---|---|---|---|---|
| MB-0.1 | Audit branches, PRs, migrations, tests, RUN issues before editing | MB §0 | W0 | Done | Audit notes in `README.md` (this folder); open PRs: only #66 (this branch); migrations 0001–0025 present, next free 0026 | — |
| MB-0.2 | One coordinated draft PR; no overwriting concurrent work | MB §0 | W0 | Done | All work lands on `claude/new-session-y02hvu` (PR #66, draft); workstreams in separate worktrees, merged by W0 | — |
| MB-0.3 | No deploy, merge, spend, contact, live integrations, money movement | MB §0 | all | Done | Flags unchanged (all off by default); no deploy or merge performed; tests use fixtures | — |
| MB-0.4 | No fake data in real environments; fixtures only in tests/preview | MB §0 | all | Done | Screens read real rows or show "Not available"; preview data lives only in `ops-app/preview` (labelled synthetic) | — |
| MB-0.5 | Original `scaling-task-catalog.txt` and `ai-automation-catalog.txt` retrieved | MB §0 | W0 | Blocked | Not in the package nor any repo (searched all five) | OT-BRIEF-01 |
| MB-0.6 | 137-task field guide stored verbatim and reconciled | MB §0, FG | — | Done (earlier) | `docs/crm/field-guide/`, `docs/crm/plan/13-field-guide-reconciliation.md` | — |
| MB-0.7 | Traceability matrix, no silent omissions | MB §0 | W0 | Done | This file | — |
| MB-1.1 | Agents read START_HERE/AGENTS/CLAUDE/Progress/Open Tasks; update after milestones | MB §1 | all | Done | Workstream briefs require it; PROGRESS entry and workspace records updated by W0 | — |
| MB-1.2 | Canonical owner task register synced to issues | MB §1 | W0 | Partial | `ops/owner-tasks/README.md` updated; GitHub issue sync is limited to the repos this session can reach | — |
| MB-1.3 | Reuse verified code from EcoDeMarq/Mastermind, never other clients' records or secrets | MB §1 | W2/W4 | Partial | See ws-2/ws-4 for what was adapted | — |

## §2 Visual system and two layouts

| ID | Requirement | Source | WS | Status | Implementation / evidence | Owner action |
|---|---|---|---|---|---|---|
| MB-2.1 | Real MBM script wordmark, white, charcoal sans-serif headings, gold accent | MB §2, V brand | W0 | Done | `ui/home.tsx` header uses `assets/wordmark-charcoal.png`; `.mbm-page` headings sans-serif (`home-layout.css`) | — |
| MB-2.2 | 16px card padding, 8px title/support, 24px section gaps; readable wrapping | MB §2, V spacing | all | Done | New shell and screens follow it; run 2 applies the same spacing to every older screen inside the shell (`.mbm-page .card` 16px padding, 8px title→support, 24px section gaps, word wrapping in `ui/home-layout.css`). Checked by `browser.test.ts` (every section, three viewports, axe) and the run-2 screenshots | — |
| MB-2.3 | No simulated device frames, status bars, floating orb | MB §2 | W0 | Done | None in the app or preview | — |
| MB-2.4 | Switches (green/gray) for permissions/settings; no strikethrough | MB §2, V switches | W4, W3 | Done | Every on/off setting is a green/gray `role=switch`: dialing permissions (`team/ui.tsx`), and in run 2 the shared `ui/switch.tsx` for qualification auto-start, Academy self-verify and evidence-required, Scaling Map practice data, and the call-booking Meet/invitation options. Checklists, multi-select pickers and confirmations stay checkboxes (they are not settings). No strikethrough anywhere (calendar cancelled rows are muted). Tests: `browser-team.test.ts`, `browser-lead2.test.ts` (keyboard toggle + save), `browser-analytics.test.ts` | — |
| MB-2.5 | Accessible names, focus, contrast, keyboard, reduced motion, honest states | MB §2 | all | Done (shell) | axe at 390/820/1440 in `tests/ops/browser.test.ts`; skip link; focus return on drawer close; focusable wide tables (`lib.tsx` Table) | — |
| MB-2.6 | Two layouts only: phone and desktop command center (iPad = desktop) | MB §2 | W0 | Done | `useLayout` in `ui/home.tsx` (≥700px = desktop); test "iPad and desktop: command-center sidebar…" | — |
| MB-2.7 | Installable PWA: manifest, icons, standalone, secure SW + update handling, no private data cached | MB §2 | W0 | Done | `ops-app/public/manifest.webmanifest`, `sw.js` (caches only `/assets/` and icons; never `/api/` or page HTML), `offline.html`, `ui/pwa.tsx` update bar; `server/static.ts` no-cache for sw/manifest; browser test checks manifest, icons, headers | OT-PWA-01: install on the iPad home screen and confirm desktop layout |
| MB-2.8 | Automatic/Mobile/Desktop preference, persisted per device | MB §2 | W0 | Done | Settings → "Layout on this device" (`localStorage`); test switches to Mobile, reloads, switches back | — |
| MB-2.9 | Desktop collapsible persistent sidebar; multi-column panes | MB §2 | W0 | Done (shell) | `#mbm-side`, collapse remembered; dashboard 2-column at ≥960px container | — |
| MB-2.10 | Narrow split-screen adapts without tiny text or horizontal overflow | MB §2 | W0 | Done | Sidebar overlays below 900px; content uses container queries; test asserts no horizontal overflow at 820 | — |
| MB-2.11 | Same backend/records/identity across devices; state kept across navigation | MB §2 | W0 | Done | One SPA and API; layout change re-renders without reload | — |
| MB-2.12 | Test phone 375/390/430, iPad portrait/landscape/split, desktop 1280/1440/wide | MB §2 | W0 | Done | `tests/ops/browser-screens.test.ts` at 375, 390, 430, 820, 1180, 1440 and 1920 (11 screens each: no sideways scroll, correct layout, axe); iPad split view is covered by the 820/1180 widths and container queries | OT-PWA-01 (real iPad) |
| MB-2.13 | Global nav: Overview, Outreach, Clients (Onboarding, Studio, Billing), Analytics, Team | MB §2 | W0 | Done | `ui/nav.ts`; test asserts exact order per role | — |
| MB-2.14 | Hamburger left, centered script logo, black bot icon before profile; no bottom bar | MB §2 | W0 | Done | `HomeShell`; test asserts no bottom bar and nothing pinned at the bottom | — |
| MB-2.15 | Bot opens AI workspace; profile → settings/integrations; Calendar from Overview | MB §2 | W0/W4 | Done | Bot opens the AI workspace; profile menu → Settings and layout, Integrations, Profile and team, Calendar, Approvals. Run 2: team calendar `/app/overview/calendar` (`ops-app/src/ui/calendar.tsx`, `GET /api/calendar` in `server/ops/dashboard.ts`), linked from Overview's empty Today's schedule and the profile menu; managers see everyone's, staff their own. Tests: `calendar.test.ts`, `browser-lead2.test.ts`, `browser.test.ts` | — |
| MB-2.16 | Scaling Map/Task Desk/Projects nested in Studio; Academy in Team and AI analytics | MB §2 | W0/W2/W4 | Done | Studio holds Projects, Scaling Map and Task Desk in the nav (`ui/nav.ts`; `browser.test.ts` asserts the order for owner and staff) and on the Studio project workspace; the Academy is a Team tab (`team/TeamSection.tsx`) and AI analytics links straight to it (run 2: `/app/team/academy`, `analytics-billing.test.ts`) | — |
| MB-2.17 | Client portal separate four-tab navigation | MB §2, §10 | W4 | Done | `ops-app/src/portal-home.tsx` Home/Progress/Numbers/Help with phone bottom nav; `browser-team.test.ts` (390 and 1280, axe) | — |

## §3 Overview

| ID | Requirement | Source | WS | Status | Implementation / evidence | Owner action |
|---|---|---|---|---|---|---|
| MB-3.1 | Two scroll positions of one app; original proportions | MB §3, V overview | W0 | Done (DEV-115) | `ui/dashboard.tsx`, measured against the reference (`docs/crm/design-system/home-dashboard.md`) | OT-DESIGN-03 approve |
| MB-3.2 | Greeting with first name, two lines, gold swoosh, subtitle | MB §3 | W0 | Done | `tests/ops/browser-home.test.ts` | — |
| MB-3.3 | 2×2 metrics: Active clients, New leads (+today), Calls due/daily goal (configurable), Revenue MTD/change | MB §3 | W0 | Done | `server/ops/dashboard.ts`; goal setting tested | — |
| MB-3.4 | Needs your attention full width, actionable rows | MB §3 | W0 | Done | approvals, onboarding, overdue tasks rows link to records | — |
| MB-3.5 | Workforce and Recent activity side by side equal widths on phone | MB §3 | W0 | Done | `.mbm-pair` | — |
| MB-3.6 | Today's schedule (real appointments) then Active projects with gold bars | MB §3 | W0 | Done | dashboard API | — |
| MB-3.7 | Mockup figures are not seed data; metrics link to records | MB §3 | W0 | Done | No seed; every metric is a link | — |
| MB-3.8 | Loads even before pending migrations; reference shown on error | MB §3 (honest errors) | W0 | Done | PR #66 commit 6669478 + test | OT-DEPLOY: run migrations |

## §4 Outreach and lead acquisition

| ID | Requirement | Source | WS | Status | Implementation / evidence | Owner action |
|---|---|---|---|---|---|---|
| MB-4.1 | Outreach home: title, subtitle, daily goal progress, Continue calling | MB §4 | W1 | Done | `ops-app/src/outreach/index.tsx`, `ui.tsx`, `server/ops/lie-outreach.ts` (`home`, `goalProgress`); tests: lie-outreach "home"; browser-outreach home | — |
| MB-4.2 | Lead workspace group (Find leads, Call queue, Follow-ups, Analytics, Pitches) with real counts | MB §4 | W1 | Done | `index.tsx`, `pages.tsx`; tests: lie-outreach "home"; browser-outreach | — |
| MB-4.3 | Lead generation channels (6) with icons, subtitles, real count badges (omitted with no data), full dashboards at `/app/outreach/channel/<key>` | MB §4 | W1 | Done | `channels.tsx`, `lie-outreach.ts` (`channel`); tests: lie-outreach "channels + authz"; browser-outreach paid ads | — |
| MB-4.4 | Paid advertising / Organic: performance first, 7/30/90 filters, spend/leads/CPL/revenue shown as "Not available — connect …" plus steps | MB §4 | W1 | Done | Run 2: paid and organic performance for 7/30/90 days per client in the Marketing Studio (spend owner-only, inquiries, cost per inquiry, client revenue, weekly trend, rule-based recommendations) from recorded data; every platform metric reads "Not available — connect ad account (OT-ADS-01)" with the steps. Run 1 channel dashboards unchanged. `studio-tools/marketing/performance.ts`; `ws-f-marketing.test.ts`, `browser-ws-f.test.ts` (ws-f.md) | OT-ADS-01: connect Meta/Google Ads and an organic source for live figures |
| MB-4.5 | Business prospecting / Website inquiries / Referrals / Recruitment dashboards from real data | MB §4 | W1 | Done | `lie-outreach.ts`; tests: lie-outreach channels (staff 403, other org) (implemented (owner/manager; staff see a plain note)) | — |
| MB-4.6 | CAC, partner commissions, interview pipeline for recruitment | MB §4 | W1 | Done | Run 2: recruitment funnel (candidates, stages, interviews recorded, median time per stage; owner/manager only, archiving removes email and notes), partners and referral commissions (versioned rules with step-up, earned commission computed from ledger payments with refund clawback, payouts recorded only), partner statements, CAC = (acquisition spend + commission) ÷ new clients when inputs exist. Migration 0044; `recruitment.ts`, `people-money.ts`, `commission-calc.ts`; `ws-i.test.ts`, `browser-ws-i.test.ts` (ws-i.md) | — (payouts are recorded, never executed) |
| MB-4.7 | Find leads: three methods (Free scrape / High demand / Growth signals) feeding existing discovery runs | MB §4 | W1 | Done | `find.tsx`, `lie.tsx` (`NewSearch` preset); tests: browser-lie, browser-outreach (implemented (fixture extracts only)) | — |
| MB-4.8 | Interactive US map (us-atlas + topojson-client + d3-geo geoAlbersUsa SVG, lazy chunk), state→county zoom, multi-select, county search, keyboard equivalents | MB §4 | W1 | Done | `map.tsx`, `find.tsx`, `us-atlas.d.ts`, package.json deps; tests: browser-outreach (49+ states, 29 UT counties, select Utah County) | — |
| MB-4.9 | Coverage colours (green untouched, orange working, red worked; a state is never red as a whole) | MB §4 | W1 | Done | `lie-outreach.ts` (`coverage`), `map.tsx`; tests: lie-outreach coverage; browser-outreach (`path.st.worked` = 0) | — |
| MB-4.10 | City-level zoom / radius search | MB §4 | W1 | Done | Run 2: cities added to a search; radius search (city, typed lat/lng or map point, 0.5–100 mi) with circle on the map; discovery skips businesses outside the circle; dialing scope checked against the counties inside it. `places.ts`, `outreach/radius.tsx`, `scripts/lie/census_places.mjs`; `ws-i.test.ts`, `browser-ws-i.test.ts` | OT-LIE-03: run the Census places import for coordinates beyond the seed list |
| MB-4.11 | Demand overlay (NOAA) behind a flag; fixture in tests; off in prod | MB §4 | W1 | Done | `server/ops/lie-demand.ts`, migration 0028, `find.tsx`; tests: lie-outreach demand (fixture, off=409, staff refused); browser-outreach shows the off state (implemented (off by default: `OPS_LIE_DEMAND` unset)) | Owner task: approve api.weather.gov and set `OPS_LIE_DEMAND=noaa` |
| MB-4.12 | Lead Pool: same expandable intelligence card everywhere, filters, batch select | MB §4 | W1 | Done | `pool.tsx`, `intel.tsx` (`IntelCard`), `lie-outreach.ts` (`pool`); tests: lie-outreach pool; browser-outreach pool | — |
| MB-4.13 | Custom neighborhoods (create, assign, move, remove, archive, Continue calling) | MB §4 | W1 | Done | `pool.tsx`, `lie-outreach.ts`, migration 0027; tests: lie-outreach (outsider 404, foreign business 400, audits) | — |
| MB-4.14 | Queue leasing: two reps never call the same lead | MB §4 | W1 | Done | `server/ops/lie-calls.ts`, migration 0027; tests: lie-outreach leases (concurrent starts disjoint, expiry), staff2 409 `leased` (implemented (2h lease, renewed on activity, released on close or expiry)) | — |
| MB-4.15 | Pitch folders / conversion tracking per pitch | MB §4 | W1 + G2 | Done | `GET /api/lie/pitches/stats` (calls → conversations → interested → meetings per pitch version; rates from 10 calls, else "Not enough data"); Pitches page "Pitch results"; `tests/ops/g2.test.ts`, `browser-g2.test.ts` | — |

## §5 Calling workspace

| ID | Requirement | Source | WS | Status | Implementation / evidence | Owner action |
|---|---|---|---|---|---|---|
| MB-5.1 | Breadcrumb "Call queue / <county>", prospect x of N, daily goal | MB §5 | W1 | Done | `workspace.tsx`, `ui.tsx`; tests: browser-lie, browser-outreach | — |
| MB-5.2 | Business facts, Copy phone, black "Call business" `tel:` button | MB §5 | W1 | Done | `workspace.tsx`; tests: browser-outreach (tel: href) | — |
| MB-5.3 | Tabs Showcase / Roadmap / Pitch that keep their state | MB §5 | W1 | Done | `workspace.tsx`; tests: browser-lie, browser-outreach | — |
| MB-5.4 | Showcase order: Reviews & reputation, Website (no website found vs confirmed none), Pain points, How we can help, Social media (verified, listing, or labelled search fallback), Previous interactions (the only collapsed section), Call outcome always at the bottom; no nested collapses | MB §5 | W1 | Done | `intel.tsx`, `workspace.tsx`, `lie-calls.ts` (listing_socials, score); tests: browser-lie | Connect the screenshot and review providers (owner task) to fill reputation and screenshots |
| MB-5.5 | "Confirmed no website" signal | MB §5 | W1 | Done | Run 2: dated evidence with its source on each business: rep confirmation, listed-site check, website research (fixture unless `OPS_FLAG_LIE_WEB_RESEARCH`); a listing without a site reads "No website found", never "confirmed" without evidence. `lie-website.ts`, `outreach/website-evidence.tsx`; `ws-i.test.ts` | OT-LIE-02 for live research |
| MB-5.6 | Outcomes: No answer, Not interested, Callback (Not available / Spoke to receptionist / Bad timing, date and time in the prospect's time zone), Interested (notes + follow-up), Do not contact (global suppression) | MB §5 | W1 | Done | `workspace.tsx`, `lie-calls.ts`, migration 0027; tests: lie-outreach outcomes (Denver tz conversion); browser-outreach callback | — |
| MB-5.7 | Meeting booked: names, phone with "Use number I called", email, service (Revamp / Basic scale / Complete full scale / New build), real availability, no double booking, creates the onboarding prospect through `lie-booking.ts` | MB §5 | W1 | Done | `workspace.tsx`, `lie-outreach.ts` (`meetingBooked`); tests: lie-outreach (replay, slot gone, slot_taken 409, leased 409, invalid service 400) (implemented (the invitation stays a draft for owner approval while calendar/email flags are off)) | — |
| MB-5.8 | Desktop ≥700px multi-column via container query; phone natural scroll | MB §5 | W1 | Done | `outreach.css`; tests: browser-lie (3 columns at 1440, 1 at 390), browser-outreach (>1 at 1280, 1 at 390) | — |
| MB-5.9 | Remove only the small dark "Proposed website concept" promo card; keep the showcase system | MB §5 | W1 | Done | `intel.tsx`; tests: browser-outreach asserts it is absent | — |

## §6 Onboarding and activation

| ID | Requirement | Source | WS | Status | Implementation / evidence | Owner action |
|---|---|---|---|---|---|---|
| MB-6.1 | Manual create profile (cold call / scratch) via existing intake + conversion; never creates a project | MB §6 | W2 | Done | `server/ops/onboarding-flow.ts` createProfile; `ops-app/src/onboarding/onboarding.tsx`; `tests/ops/studio.test.ts`, `tests/ops/browser-studio.test.ts` | — |
| MB-6.2 | Exactly seven visible stages derived from records (check / gold Next / gray) | MB §6 | W2 | Done | `STAGES`, `stagesOf`; `tests/ops/studio.test.ts`; `tests/ops/browser-studio.test.ts` stage labels | — |
| MB-6.3 | Profile shows lead intelligence, meeting, notes; discovery notes typed by owner | MB §6 | W2 | Done | `profile`, `addDiscovery`, migration 0029 `onboarding_discovery`; `tests/ops/studio.test.ts` | — |
| MB-6.4 | Agents generate a tailored questionnaire from evidence | MB §6 | W2 | Done | Run 2: rule-based generator over the profile's evidence (discovery and call notes, business profile, research, website checks, proposal services, earlier answers) picks and orders modules, adds tailored questions with their source, and saves a draft an owner/manager publishes; the agent path goes only through `runAgentTask` and is refused and recorded when the agent is not certified. `questionnaire-generation.ts`; `ws-h.test.ts`, `browser-ws-h.test.ts` | OT-AGENT-01 + OT-ACAD-01 for model drafting (optional) |
| MB-6.5 | Owner reviews questionnaire before private link; nothing sent automatically | MB §6 | W2 | Done | `reviewQuestionnaire`, `questionnaireLink` (link message is a delivery draft); `tests/ops/studio.test.ts` | — |
| MB-6.6 | Manual phone answer entry into the same questionnaire | MB §6 | W2 + G1 | Done | "Fill in during a call" on the onboarding profile (`ops-app/src/onboarding/phone-entry.tsx`, `server/ops/questionnaire-entry.ts`): same published versions, one question at a time, resumable, uploads; client access enforced; audited as the team member; writes the same submission row and stage. `questionnaire-flow.test.ts`, `browser-questionnaire.test.ts` | — |
| MB-6.7 | Client questionnaire: one question at a time, palettes, uploads | MB §6 | G1 | Done | `/questionnaire.html#/q/<token>` (`ops-app/src/questionnaire-flow.tsx`): progress, Back/Next, review step, server autosave with resume position, palette (named swatches + own hex, up to 8), uploads (PNG/JPEG/WebP/PDF checked by content, 5 MB, private storage). Older `portal.html#/q/` links redirect to it. Migration 0034. `questionnaire-flow.test.ts` (6), `browser-questionnaire.test.ts` (4), `browser.test.ts` | — |
| MB-6.8 | Proposal readiness 0–100 from verified criteria | MB §6 | W2 | Done | `proposalReadiness` (weights in ws-2.md); `tests/ops/studio.test.ts` | Review the weights |
| MB-6.9 | Versioned business plan with the brief's sections | MB §6 | W2 | Done | `savePlan`, `business_plan_versions` (14 sections, stale save 409, staff cannot mark ready); `tests/ops/studio.test.ts` | — |
| MB-6.10 | Mockups (website / social / marketing concepts) | MB §6 | W2 | Done | Run 2: Design Studio mockups (website, logo/brand kit, social grid, ads; 12 templates) built only from the client's own submitted answers, colors, uploads and plan services, marked draft, editable as layered sources, versioned, compared and approved internally. Migration 0039; `studio-tools/design/*`; `ws-d-design.test.ts`, `browser-ws-d.test.ts` | — |
| MB-6.11 | Editable proposal tiers with cost/margin and owner approval | MB §6 | W2 + G3 | Done | Existing 3-option builder and owner approval, plus owner-only cost and margin per option (`server/ops/proposal-costs.ts`, `ops-app/src/proposal-costs.tsx`, migration 0035). Costs are kept out of the proposal content hash, so portal, pay links and agreements never carry them. `g3.test.ts`, `browser-g3.test.ts`. Free-form proposals: API only, no panel | — |
| MB-6.12 | DocuSeal / Stripe / sending behind flags and approvals | MB §6 | W2 | Done | Unchanged existing flows and tests; flags stay off | OT-PAY / OT-DOCUSEAL configuration |
| MB-6.13 | Server-side activation gate; explicit owner start; audited override; never on lead conversion | MB §6 | W2 | Done | `activate` reusing `readiness.ts`; `tests/ops/studio.test.ts`: four missing-requirement negatives, manager 403, staff/other-org 404, no confirm 400, override refused for proposal, step-up 401, short reason 400, audit rows | — |

## §7 Studio

| ID | Requirement | Source | WS | Status | Implementation / evidence | Owner action |
|---|---|---|---|---|---|---|
| MB-7.1 | Studio overview: progress, milestone, departments working, attention, per-department state without clicking | MB §7 | W2 | Done | `server/ops/studio.ts` studioOverview; `ops-app/src/studio/studio.tsx`; `tests/ops/studio.test.ts`, `tests/ops/browser-studio.test.ts` | — |
| MB-7.2 | Client project page with title/support spacing fix (V spacing-correction) | MB §7 | W2 | Done | `projectPage`; `.ws-row-title/.ws-row-support`; `tests/ops/browser-studio.test.ts` spacing assertions | — |
| MB-7.3 | Project workspace: 11 rows, each opens a real screen | MB §7 | W2 | Done | studio.tsx `WORKSPACE`; `tests/ops/browser-studio.test.ts` opens list and three rows | — |
| MB-7.4 | Global department dashboards `/app/studio/<dept>`, purpose-built, no metric boxes | MB §7 | W2 | Done | `departmentDashboard`; `tests/ops/studio.test.ts`; `tests/ops/browser-studio.test.ts` (no metric boxes, filter) | — |
| MB-7.5 | Department tools (visual editor, campaigns, audits, environments, workflow canvas, receptionist) | MB §7 | W2 | Done | Run 2: every department tool is built: Design visual editor (ws-d), Marketing campaign workspace (ws-f), SEO audits and monitoring (ws-g), Backend environments, checklists, integrations (ws-e), Automation workflow canvas with simulator and receptionist configuration (ws-e). Nothing launches, publishes or runs live. Known gaps: workflows never execute live (no platform chosen), Backend "client development activity" view, Design canvas drag handles (number controls instead). Migrations 0039–0042 | OT-CONN-01, OT-ADS-01, OT-LEGAL-02, D-37 voice vendor, PageSpeed key (ws-g.md) |
| MB-7.6 | Task department (column or derivation, never guessed) | MB §7 | W2 | Done | 0029 `tasks.department`, `ops.task_department`; `tests/ops/studio.test.ts` | — |
| MB-7.7 | Owner takeover: inspect, pause, edit, explain, lesson to Academy review, return without overwrite | MB §7 | W2 | Done | `takeOver/editTakenOver/returnJob/saveLesson`; `tests/ops/studio.test.ts`, `tests/ops/browser-studio.test.ts`; lessons stay `in_review` | Academy review screen for lessons (see MB-14) |
| MB-7.8 | Explain / Guided mode per task | MB §7 | W2 | Done | Run 2: Explain / Guided / Details panel on Task Desk inbox rows and Studio task rows: objective, why, done criteria, evidence; step checklist with per-person progress and evidence; bot alternative only when an assigned agent is certified. `task-guide.ts`, `taskguide.tsx`; `ws-h.test.ts`, `browser-ws-h.test.ts` | — |

## §8 Scaling Map, War Room, Growth Manager

| ID | Requirement | Source | WS | Status | Implementation / evidence | Owner action |
|---|---|---|---|---|---|---|
| MB-8.1 | Scaling Map four views: Roadmap, Live execution, Dependencies, War Room | MB §8 | W2 | Done | `projectMap`; `ops-app/src/studio/map.tsx`; `tests/ops/studio.test.ts`; `tests/ops/browser-studio.test.ts` all four views | — |
| MB-8.2 | Header shows verified (evidence-aware) progress | MB §8 | W2 | Done | `progressOf`; `tests/ops/studio.test.ts` | — |
| MB-8.3 | Dependency graph, blocker responsible/affected, independent work | MB §8 | W2 | Done | `projectMap` layered columns; `tests/ops/studio.test.ts`, `tests/ops/browser-studio.test.ts` | — |
| MB-8.4 | Live execution: status, activity, priority by unlocks, takeover, guidance, saved notes | MB §8 | W2 | Done | `studio_task_notes`; `tests/ops/studio.test.ts` | — |
| MB-8.5 | Budget and cost per task, caps | MB §8 | W2 | Done | Run 2: cost recorded per agent run; caps per task, project and agent (owner, step-up, audited, version-checked); a run is refused before it starts when its estimate would pass a cap and cancelled when actual cost does; practice projects never spend. Migration 0036; `agent-runtime.ts`; `ws-a-runtime.test.ts`, `browser-ws-a.test.ts` | Set real caps before the first live run (OT-AGENT-01) |
| MB-8.6 | War Room per client: event-driven notes, no simulated conversation | MB §8 | W2 | Done | Run 2: War Room per client: event notes from a database trigger and from run decisions (no model), @mentions of agents (creates a real task with criteria and assignment; runs only through the gate) and people (in-app notification), Efficient/Deep/Manual modes with a monthly cap, pause/resume, attachments by reference. Migration 0037; `war-room.ts`; `ws-b.test.ts`, `browser-ws-b.test.ts` | Agent drafts need OT-AGENT-01 + OT-ACAD-01 |
| MB-8.7 | Growth Manager created at activation; persistent scoped identity; no running model | MB §8 | W2 | Done | `createGrowthManager`, `growth_managers`; `tests/ops/studio.test.ts` | — |
| MB-8.8 | Monitor & Improve shows only real data or "Not available" | MB §8 | W2 | Done | `growthView`; `tests/ops/studio.test.ts`, `tests/ops/browser-studio.test.ts` | Connect analytics / ad / Search Console sources later |
| MB-8.9 | Accelerated delivery targets and speed-to-lead | MB §8 | G3 | Done | Delivery targets and speed to lead (run 1, G3). Run 2: "Record contact attempt" button in the lead inbox; five timed stages per lead (received, in CRM, notified, first authorized response, booking); in-app notification of new leads to owners and managers; missed inquiries, after-hours, booking rate, lead quality and median per stage in Analytics. `lead-speed.ts`; `ws-i.test.ts`, `browser-ws-i.test.ts`, `g3.test.ts` | — |

## §9 Task Desk and catalogs

| ID | Requirement | Source | WS | Status | Implementation / evidence | Owner action |
|---|---|---|---|---|---|---|
| MB-9.1 | Needs me / Workforce / Client actions prioritized inbox with counts and expandable tasks | MB §9 | W0 | Done | `server/ops/task-inbox.ts`, `ops-app/src/taskinbox.tsx`; `tests/ops/task-inbox.test.ts` (grouping, ordering, staff scope, client items, 401) | — |
| MB-9.2 | Priority from revenue/launch/acquisition/operations/dependency unlock | MB §9 | W0 | Done | `score()` with reasons shown on each row; unit test | — |
| MB-9.3 | Each task: objective/why, client/dept/assignee/status, steps, links, dependencies, evidence, guidance/takeover | MB §9 | W0/W2 | Done | Run 1 task fields plus run 2 Details tab from records ("Not recorded" when absent): department, takeover, API availability and limits, the three modes, time, credits and external cost, verification evidence, dependencies, owner authorizations. `task-guide.ts`; `ws-h.test.ts` | — |
| MB-9.4 | "How to do this" scrollable panel ≤ ~240px/32vh | MB §9 | W0 | Done | `.tin-howto { max-height: min(240px, 32vh) }`; browser test measures it at phone and desktop | — |
| MB-9.5 | Owner completes secure authorization, then verify and resume dependencies | MB §9 | W0 | Done | Run 2: tasks can wait on an owner authorization for a connector; Verify checks the stored credential (present, active, unexpired, scopes) and runs the connector check, records every attempt, adds evidence without the secret, and resumes the task only when no run, takeover or prerequisite blocks it. Lead: "Waiting on an authorization" control on the Details tab (see HANDOFF). `task-authorizations.ts`; `ws-h.test.ts` | Per integration: the owner connects the account (OT-CONN-01). An OAuth callback that stores tokens is not built; credentials come from the environment's secret settings |
| MB-9.6 | One canonical list synced with Progress/Open Tasks, Scaling Map, Growth Manager | MB §9 | W0 | Done (in-app) | Inbox reads the same `ops.tasks`/approvals the project page and Scaling Map read; no second list | — |
| MB-9.7 | Import all 137 field-guide IDs with nine department groupings, links, bot/manual workflow, evidence | MB §9, FG | — | Done (earlier) | `POST /api/task-desk/import-field-guide`; browser test "Showing 137 of 137 workflows" | — |
| MB-9.8 | Reconcile missing tasks from the two original catalogs | MB §9 | — | Blocked | Originals not provided | OT-BRIEF-01 |
| MB-9.9 | Service catalog, automation registry, proposal/task planner, Academy SOP, Explain/Guided Mode | MB §9, RB §8–10 | — | Partial | Catalog registry, modules, plan generation and Academy exist; run 2 adds Explain/Guided Mode per task and registry facts. Rich guided content (videos, screenshots per step, RB §8) is not built | OT-BRIEF-01 for content |
| MB-9.10 | Every workflow: official API docs/auth/scopes/limits/pricing/terms/owner-only steps/manual fallback; classifications conditional until verified | MB §9 | — | Done | Run 2: 12 registry facts per workflow or integration (8 core) with an https source and verified date; editing clears verification; secret-looking values refused; status "Conditional until verified" until every core fact is verified; catalog values shown as unverified suggestions. Migration 0043; `registry-facts.ts`, `registry.tsx`; `ws-h.test.ts` | OT-NET-01: facts stay unverified until someone checks the official sources |
| MB-9.11 | No live autonomy before certification, permissions, budget and approval | MB §9 | — | Done (earlier) | `agentGate` in `server/ops/academy.ts`; `OPS_FLAG_AGENT_ACTIONS` off | OT-AGENT-01 |

## §10 Client portal

| ID | Requirement | Source | WS | Status | Implementation / evidence | Owner action |
|---|---|---|---|---|---|---|
| MB-10.1 | Portal four tabs Home/Progress/Numbers/Help, bottom nav (phone), MBM wordmark, greeting | MB §10 | W4 | Done | `ops-app/src/portal-home.tsx`, `portal-home.css`, `ops-app/src/portal.tsx`; tests: `browser-team.test.ts` portal (both sizes, axe); existing portal tests in `browser.test.ts` pass | None |
| MB-10.2 | Priority approvals: preview, approve / request changes (want/avoid/prefer/element), version-specific, audited | MB §10 | W4 | Done | `ops/db/migrations/0033_client_portal.sql`, `server/ops/portal-v2.ts`, `portal-routes.ts`; tests: `portal-v2.test.ts` (stale version 409, other client 404), browser | Team publishes reviews via `POST /api/clients/:id/portal/reviews` (no UI yet, see below) |
| MB-10.3 | Progress bar + milestones (approved plan), weekly update, change log, resources, deliverables | MB §10 | W4 | Done | same; tests: `portal-v2.test.ts` (no internal budget/strategy/task titles leak) | — |
| MB-10.4 | Numbers with period filter; real data or "Not available" | MB §10 | W4 | Done | same; tests: `portal-v2.test.ts` numbers, browser (Done (`portal_metrics`, revenue needs owner step-up)) | Record verified numbers via `PUT /api/clients/:id/portal/metrics` |
| MB-10.5 | Help: Growth Manager labelled AI, human escalation, tickets/messages with attachments | MB §10 | W4 | Done | same; tests: `portal-v2.test.ts` tickets/attachments (Done (AI not switched on; every message goes to a person)) | — |
| MB-10.6 | Owner read-only View as client | MB §10 | W4 | Done | `portal.tsx`, `portal-v2.ts`; tests: `portal-v2.test.ts`, browser (Done: `portal.html#/view/<clientId>`, audited `portal.view_as`; non-owner sent back) | Lead: add a "View as client" link on the client record |
| MB-10.7 | Strict client isolation, negatives | MB §10 | W4 | Done | `portal-v2.ts` (`portalViewer`, `assertClientAccess`, 404 no oracle); tests: `portal-v2.test.ts` | — |
| MB-10.8 | Portal authoring screens on the client record (reviews, change log, weekly update, resources, metrics) | MB §10 | W4 + G2 | Done | `ops-app/src/portal-authoring.tsx` on the client record (owner/manager; staff reply to requests only; revenue owner-only via step-up); `browser-g2.test.ts` (author → seen in View as client), `g2.test.ts` | — |

## §11 Analytics

| ID | Requirement | Source | WS | Status | Implementation / evidence | Owner action |
|---|---|---|---|---|---|---|
| MB-11.1 | Made by Marq: calls → conversations → interested → meetings → closed | MB §11 | W3 | Done | `server/ops/analytics-sections.ts` (`agency`), `ops-app/src/analytics/analytics.tsx`; tests: analytics-billing "agency funnel", analytics-calc funnel (Done (cohort: businesses first called in the period)) | — |
| MB-11.2 | contact / interest / meeting-to-close / overall rates | MB §11 | W3 | Done | `server/ops/analytics-calc.ts`; tests: analytics-calc rates (Done; empty denominator shows "—") | — |
| MB-11.3 | acquisition channels | MB §11 | W3 | Done | analytics-sections.ts; tests: browser-analytics (Done (first-touch channel else intake source)) | — |
| MB-11.4 | conversion by industry, territory, pitch, person, service | MB §11 | W3 | Done | analytics-sections.ts, analytics-calc.ts `funnelBy`; tests: analytics-billing, analytics-calc (Done ("Not recorded" for missing values)) | — |
| MB-11.5 | revenue and CAC ("Not available" until spend recorded) | MB §11 | W3 | Done | analytics-sections.ts; tests: analytics-billing (CAC 2,500; manager null) (Done; CAC owner-only, manager sees "Owner only") | Record acquisition expenses to see CAC |
| MB-11.6 | recommendations only when data-derived | MB §11 | W3 | Done | analytics-calc.ts `recommendations`; tests: analytics-calc (Done (min 20 dialed per group; each with evidence)) | — |
| MB-11.7 | Client growth score 0–100, weights 30/25/15/15/15, scope, confidence | MB §11 | W3 | Done | migration 0031, analytics-calc.ts `growthScore`, analytics-sections.ts; tests: analytics-calc growth, analytics-billing growth (42, 0.45 → 0.64) (Done; missing data lowers confidence, not score; readings append-only) | Add metrics/baselines per client (none exist yet; no data invented) |
| MB-11.8 | AI workforce: verified tasks, first-pass, corrections, reliability, cost/task, per agent, Academy link | MB §11 | W3 | Done | analytics-sections.ts `workforce`; tests: analytics-billing workforce (Done (links `/app/team`)) | — |
| MB-11.9 | Profitability: recognized vs collected, expenses, operating profit before tax, margins by client/service, ad funds separate, overhead documented | MB §11 | W3 | Done | analytics-sections.ts `profitability`, metric-dictionary.md; tests: analytics-billing profitability (Done, owner only (audited)) | OT-FIN-01 below |
| MB-11.10 | date filters 7/30/90/custom | MB §11 | W3 | Done | `server/ops/analytics-period.ts`, `ops-app/src/analytics/charts.tsx`; tests: analytics-calc periods, browser-analytics (Done (business time zone)) | — |
| MB-11.11 | owner/manager server-enforced; finance owner-only | MB §11 | W3 | Done | analytics-routes.ts, analytics-period.ts `requireRoleAudited`; tests: analytics-billing "staff and client denied", "other org isolated" (Done; denials audited) | — |
| MB-11.12 | permissions.md, metric-dictionary.md new version | MB §11 | W3 | Done | `docs/crm/permissions.md`, `docs/crm/metric-dictionary.md`; tests: — | — |

## §12 Billing

| ID | Requirement | Source | WS | Status | Implementation / evidence | Owner action |
|---|---|---|---|---|---|---|
| MB-12.1 | Overview: cash collected, MRR, outstanding, upcoming | MB §12 | W3 | Done | `server/ops/billing-finance.ts`, `ops-app/src/billing.tsx`; tests: analytics-billing overview (net = ledger sum) (Done; MRR "Not available" until a service plan is linked to a schedule) | — |
| MB-12.2 | Client billing | MB §12 | W3 | Done | billing.tsx (`BillingLedger`), billing-finance.ts `clientBilling`; tests: billing-tab 12/12, analytics-billing (Done; the existing balances, pay-link rotate/revoke, reconciliation queue and history moved here unchanged) | — |
| MB-12.3 | Expenses: owner-only CRUD, six categories, minor units, bookkeeping only | MB §12 | W3 | Done | migration 0031, billing-finance.ts, billing-routes.ts; tests: analytics-billing expense CRUD + audit, owner-only, isolation; browser-analytics records 49.99 → 4999 (Done; edit with version check, void not delete, every write audited) | — |
| MB-12.4 | Services & pricing: versioned, future-only, delivery estimates, margins | MB §12 | W3 | Done | billing-finance.ts `pricing`, billing.tsx; tests: analytics-billing pricing (v1 60%, v2 66.7%, old proposal unchanged) (Done; new prices go through catalog versions (D-28 owner approval); proposals/installments keep their own amounts) | Approve proposed price versions in Approvals |
| MB-12.5 | Financial forecast: projected vs actual, cash-flow scenarios | MB §12 | W3 | Done | billing-finance.ts `forecast`; tests: analytics-billing forecast (Done, owner only; starting balance "Not available" (no bank feed)) | — |
| MB-12.6 | No live payment action, refund or charge; browser amounts never reach Stripe | MB §12 | W3 | Done | No such routes or buttons in `billing-routes.ts`; `tests/ops/browser-analytics.test.ts` and `browser.test.ts` assert no mark-paid/refund buttons | — |
| MB-12.7 | EcoDeMarq billing history | MB §12 | W3 | Blocked | Not migrated (D-21 open) | OT-FIN-02: decide import (read-only) or start fresh |

## §13 Team, human onboarding and dialing permissions

| ID | Requirement | Source | WS | Status | Implementation / evidence | Owner action |
|---|---|---|---|---|---|---|
| MB-13.1 | Dialing permissions per member, edited with switches (green on, gray off, no strikethrough) | MB §13 | W4 | Done | `ops/db/migrations/0032_team_dialing.sql`, `server/ops/dialing.ts`, `ops-app/src/team/Permissions.tsx`, `ops-app/src/team/ui.tsx` (`Switch`, role=switch, aria-checked); tests: `team-dialing.test.ts`, `browser-team.test.ts` (keyboard Space/Enter, read-only for staff, no strikethrough) | None |
| MB-13.2 | Scopes (assigned leads, neighborhoods, shared pool), daily goal, 9 capabilities, discount limit, territory/industry/campaign/client scoping, no billing/admin by default | MB §13 | W4 | Done | `server/ops/dialing.ts`; tests: `team-dialing.test.ts`: defaults, 403 per capability, discount over limit/unspecified, out-of-scope, inactive, audit `dialing.denied` (Done (server enforcement via `assertDialing`)) | Wire LIE routes (below) |
| MB-13.3 | Sensitive change: confirm, owner step-up, versioned, audited | MB §13 | W4 | Done | `dialing.ts` `setPolicy`, `Permissions.tsx` confirm dialog; tests: stale version 409, step_up_required, staff/manager 403/404 | None |
| MB-13.4 | Team tabs: People, AI workforce, Academy, Onboarding (+ Integrations) | MB §13 | W4 | Done | `ops-app/src/team/TeamSection.tsx`, `People.tsx`, `Onboarding.tsx`, `legacy.tsx` (old panels moved unchanged); tests: `browser-team.test.ts` (axe, 390 and 1280) | None |
| MB-13.5 | People: invite, counts, status, expandable profile/availability/work/permissions/performance/training/agreements/compensation/activity; sales bars from real calls | MB §13 | W4 | Done | `People.tsx`, `server/ops/team-routes.ts` (`/api/team/directory`, `/api/team/sales`); tests: `team-dialing.test.ts` sales/directory (Done; compensation shows "Not available" (no table)) | Decide where compensation is stored (future) |
| MB-13.6 | Existing features reachable: invitations, roles, client access, audit log, system status, Google Calendar connect, Academy, question modules | MB §13 | W4 | Done | `TeamSection.tsx` (TeamAdmin on People; AuditLog + SystemStatus on Integrations, owner; Academy + QuestionModules on Academy; MyCalendar on People); tests: — | None |
| MB-13.7 | Integrations page `/app/team/integrations`: read-only providers + OPS_FLAG_* + steps | MB §13 | W4 | Done | `server/ops/team-integrations.ts`, `TeamSection.tsx`; tests: `team-dialing.test.ts` (no secret values), browser (no switch on page) (Done (names and set/unset only; never flips flags)) | None |
| MB-13.8 | Human onboarding: private expiring invite (link only, no email) → account → paperwork (no live DocuSeal send) → resumable profile (tz, availability) → adaptive assessment → owner approve/corrections/decline → role training → activate scoped access | MB §13 | W4 | Done | `server/ops/team-onboarding.ts`, `server/ops/team.ts` (track/paperwork on invitations, claim starts pipeline), `Onboarding.tsx`; tests: `team-dialing.test.ts` pipeline, decline revokes sessions, paperwork gate, doc refs (no links) | Send paperwork from DocuSeal yourself; record the reference in Team → Onboarding |
| MB-13.9 | Welcome walkthrough; fix "welcome completion on failed load" | MB §13 | W4 | Done | `Onboarding.tsx` `Welcome`, `team-onboarding.ts` `recordWelcome`; tests: `team-dialing.test.ts` welcome (Done: a step counts only after the server saved it; failed save shows error and keeps the step) | Lead: mount `Welcome` where the app shows first-run |
| MB-13.10 | Offboarding: revoke sessions/access, reclaim leads, reassign follow-ups, disconnect calendar, audit, transactional, external actions listed | MB §13 | W4 | Done | `server/ops/people.ts` (`removeAccess`, `externalActions`, `setExternalAction`); tests: `team-dialing.test.ts` offboarding | Do each listed external action (Google Workspace, GitHub, Dokploy, Stripe, DocuSeal, WhatsApp, shared credentials) and tick it |
| MB-13.11 | `SalesHome` + rep-scoped GET | MB §13 | W4 | Done | `ops-app/src/team/SalesHome.tsx`, `/api/team/sales-home`; tests: `team-dialing.test.ts` sales home | Lead/W0: mount `SalesHome` for sales staff |
| MB-13.12 | Staff Overview is a role-specific workspace, not the owner dashboard | MB §13 | W4 | Done | `ops-app/src/staffhome.tsx` (sales home for sales/no track, own Task Desk work otherwise, welcome walkthrough until saved); `browser-home.test.ts` staff test | — |
| MB-13.13 | New hire in review completes onboarding inside the review gate | MB §13 | W4 | Done | `ops.tsx` Gate + `MyOnboarding`; `browser-team.test.ts` review gate test; server `team-dialing.test.ts` | — |
| MB-13.14 | Dialing capabilities enforced on every LIE request | MB §13 | W4 + lead + G2 | Done | Server: `server/ops/lie-dialing.ts` (8 capabilities with scope) + `tests/ops/lie-dialing.test.ts`. Run 2: a quoted price below the offer's opening price is a discount and needs `offer_discounts` within the rep's limit (`lie-routes.ts` `discountPercent`); the questionnaire builder is locked without `send_proposals` (`lie-call.tsx`). UI: `ops-app/src/outreach/perm.tsx`, `browser-g2.test.ts` | — |
| MB-13.15 | Compensation | MB §13 | W4 | Done | Run 2: versioned compensation plans per person (owner only, step-up, audited, effective dates); personal statement readable by the person; shown in Team → People and Team → My compensation. `people-money.ts`, `team/Compensation.tsx`; `ws-i.test.ts` | OT-TEAM-01: enter each rep's actual plan |

## §14 Academy and global AI workspace

| ID | Requirement | Source | WS | Status | Implementation / evidence | Owner action |
|---|---|---|---|---|---|---|
| MB-14.1 | Global bot opens agent conversations, Orchestrator, group, War Rooms, team conversations; persistent scoped history | MB §14 | W0 | Done | AI workspace threads (run 1). Run 2: human direct and group team conversations (members only, history, unread counts), in-app notifications, War Rooms in the AI sheet. `team-chat.ts`, `ui/team-chat.tsx`; `ws-b.test.ts`, `browser-ws-b.test.ts` | — |
| MB-14.2 | Desktop conversation alongside activity/context; mobile full-screen | MB §14 | W0 | Done | Two-pane AI workspace ≥1000px (`ai-workspace.tsx`), full-screen sheet on phones; test in `browser-home.test.ts` | — |
| MB-14.3 | Actual task creation and delegation with review | MB §14 | W0 | Done (DEV-115) | `POST /api/ai/threads/:id/delegate`, review accept/reject; tests in `tests/ops/ai-workspace.test.ts` | — |
| MB-14.4 | Voice delegation (speak → Orchestrator structures → review → delegate) | MB §14 | — | Done | Run 2: transcription interface with a deterministic test provider (live Deepgram/OpenAI adapters built but unverified, off unless flag, provider and key are set); owner-controlled recording policy, per-member grant and consent; private audio with byte sniffing, size cap, audited playback and scheduled retention purge (worker tick, storage delete); rule-based structurer, optional certified Orchestrator; review and all-or-nothing delegation into real tasks. Microphone allowed for the app's own pages. Migration 0038; `voice-*.ts`, `transcription.ts`, `ui/voice-delegation.tsx`; `ws-c-voice.test.ts`, `browser-ws-c.test.ts`, `storage.test.ts` | OT-VOICE-01: choose a speech vendor and budget; counsel reviews consent text |
| MB-14.5 | Approval, pause, cancellation, evidence, permission boundaries, prompt-injection defense, no secrets in context | MB §14 | — | Done | Run 2: run lifecycle (queued → running → awaiting review → accepted/rejected, or cancelled/failed/refused) with step log; cancellation by owner/manager and on takeover; pause per project; review applies evidence; context limited to the project's documents and approved knowledge, all wrapped as untrusted and redacted; proposed actions parsed, never executed. `agent-runtime.ts`, `model-gateway.ts`; `ws-a-runtime.test.ts`, `studio.test.ts` | OT-AGENT-01 to choose and price a live model |
| MB-14.6 | Academy: provenance, scoped lessons, controlled evaluations, certification, regression, version/rollback, revocation | MB §14 | — | Done | Run 2: knowledge library with provenance (takeover lessons, rejections; agency scope owner-approved), controlled evaluations that suspend a failing capability, regression on SOP approval and rollback, SOP rollback with step-up, automatic revocation on a high rejection rate, reinstatement only through owner approval with newer evidence. `academy-loop.ts`, `team/AcademyLoop.tsx`; `ws-a-runtime.test.ts`, `browser-ws-a.test.ts` | — |

## §15 Verification

| ID | Requirement | Source | WS | Status | Implementation / evidence | Owner action |
|---|---|---|---|---|---|---|
| MB-15.1 | Unit and integration tests | MB §15 | lead | Done | 67 files / 781 tests locally (`npx vitest run` with TEST_DATABASE_URL); new: task-inbox, studio, lie-outreach, lie-dialing, analytics-calc, analytics-billing, team-dialing, portal-v2, review-fixes | — |
| MB-15.2 | End-to-end browser tests with axe (wcag2a/aa/21aa) | MB §15 | lead | Done | browser, browser-home, browser-outreach, browser-lie, browser-studio, browser-analytics, browser-team, browser-screens; one Scaling Map browser test timed out once under full-suite load and passes alone (watched in CI) | — |
| MB-15.3 | Typecheck, lint, build | MB §15 | lead | Done | `tsc -p tsconfig.server.json`, `tsc -p tsconfig.ops-app.json`, `tsc -b`, `npm run lint` (0 errors), `npm run build:ops` | — |
| MB-15.4 | Migrations on a fresh and an upgraded database | MB §15 | lead | Done | `migrations.test.ts`: concurrent apply, full rollback and re-apply, and a new upgrade test from 0025 (production today) with existing data | OT-DEPLOY-01 |
| MB-15.5 | Authorization and tenant isolation | MB §15 | lead | Done | Negative tests per module (staff/manager/client/other-org); independent review found no isolation hole after fixes (REVIEW.md) | — |
| MB-15.6 | Payments and contracts unchanged and gated | MB §15 | lead | Done | Existing pay-link, reconciliation, billing-tab and DocuSeal fixture tests pass; no live action routes added; flags stay off | — |
| MB-15.7 | Responsive layouts and PWA | MB §15 | lead | Done | `browser-screens.test.ts` at 375/390/430/820/1180/1440/1920 (no sideways scroll, correct layout, axe); manifest, icons, sw headers and offline page in `browser.test.ts` | OT-PWA-01 (real device install) |
| MB-15.8 | Backup and restore | MB §15 | lead | Partial | Backup and restore drill tests run in run 2 against local Postgres 16 with migrations 0001–0044 (`backup-restore.test.ts`, `backup.test.ts`). Not run against the production host or a real bucket | OT-BACKUP-01 |
| MB-15.9 | Visual comparison with the references | MB §15 | lead | Partial | Real screenshots regenerated after run 2 at 390/820/1440 for every main screen, Calendar included (`../2026-12-11-run2/screens/`, from `browser-screens.test.ts`); run 1's set stays in `screens/`. Compared by eye; owner approval pending | OT-DESIGN-04 |
| MB-15.10 | Independent code review | MB §15 | lead | Done | REVIEW.md: 1 blocking + 6 should-fix; all fixed or answered, with regression tests | — |
| MB-15.11 | CI green on the PR head | MB §15 | lead | Done | All CI checks green on `dc99243` (ops, test, image, Cloudflare preview); full local suite 818/818 on the same code. Later commits change only docs | — |

