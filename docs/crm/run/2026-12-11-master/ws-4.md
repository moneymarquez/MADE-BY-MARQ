# W4: Team, human onboarding, dialing permissions, client portal (§13, §10)

Branch `worktree-agent-a3af98f43c1ea8e61`. No sends, no spend, no live providers, flags unchanged, synthetic data only.

## Requirement map

| Requirement | Status | Files | Tests | Owner action |
|---|---|---|---|---|
| §13 Dialing permissions per member, edited with switches (green on, gray off, no strikethrough) | Done | `ops/db/migrations/0032_team_dialing.sql`, `server/ops/dialing.ts`, `ops-app/src/team/Permissions.tsx`, `ops-app/src/team/ui.tsx` (`Switch`, role=switch, aria-checked) | `team-dialing.test.ts`, `browser-team.test.ts` (keyboard Space/Enter, read-only for staff, no strikethrough) | None |
| Scopes (assigned leads, neighborhoods, shared pool), daily goal, 9 capabilities, discount limit, territory/industry/campaign/client scoping, no billing/admin by default | Done (server enforcement via `assertDialing`) | `server/ops/dialing.ts` | `team-dialing.test.ts`: defaults, 403 per capability, discount over limit/unspecified, out-of-scope, inactive, audit `dialing.denied` | Wire LIE routes (below) |
| Sensitive change: confirm, owner step-up, versioned, audited | Done | `dialing.ts` `setPolicy`, `Permissions.tsx` confirm dialog | stale version 409, step_up_required, staff/manager 403/404 | None |
| Team tabs: People, AI workforce, Academy, Onboarding (+ Integrations) | Done | `ops-app/src/team/TeamSection.tsx`, `People.tsx`, `Onboarding.tsx`, `legacy.tsx` (old panels moved unchanged) | `browser-team.test.ts` (axe, 390 and 1280) | None |
| People: invite, counts, status, expandable profile/availability/work/permissions/performance/training/agreements/compensation/activity; sales bars from real calls | Done; compensation shows "Not available" (no table) | `People.tsx`, `server/ops/team-routes.ts` (`/api/team/directory`, `/api/team/sales`) | `team-dialing.test.ts` sales/directory | Decide where compensation is stored (future) |
| Existing features reachable: invitations, roles, client access, audit log, system status, Google Calendar connect, Academy, question modules | Done | `TeamSection.tsx` (TeamAdmin on People; AuditLog + SystemStatus on Integrations, owner; Academy + QuestionModules on Academy; MyCalendar on People) | — | None |
| Integrations page `/app/team/integrations`: read-only providers + OPS_FLAG_* + steps | Done (names and set/unset only; never flips flags) | `server/ops/team-integrations.ts`, `TeamSection.tsx` | `team-dialing.test.ts` (no secret values), browser (no switch on page) | None |
| Human onboarding: private expiring invite (link only, no email) → account → paperwork (no live DocuSeal send) → resumable profile (tz, availability) → adaptive assessment → owner approve/corrections/decline → role training → activate scoped access | Done | `server/ops/team-onboarding.ts`, `server/ops/team.ts` (track/paperwork on invitations, claim starts pipeline), `Onboarding.tsx` | `team-dialing.test.ts` pipeline, decline revokes sessions, paperwork gate, doc refs (no links) | Send paperwork from DocuSeal yourself; record the reference in Team → Onboarding |
| Welcome walkthrough; fix "welcome completion on failed load" | Done: a step counts only after the server saved it; failed save shows error and keeps the step | `Onboarding.tsx` `Welcome`, `team-onboarding.ts` `recordWelcome` | `team-dialing.test.ts` welcome | Lead: mount `Welcome` where the app shows first-run |
| Offboarding: revoke sessions/access, reclaim leads, reassign follow-ups, disconnect calendar, audit, transactional, external actions listed | Done | `server/ops/people.ts` (`removeAccess`, `externalActions`, `setExternalAction`) | `team-dialing.test.ts` offboarding | Do each listed external action (Google Workspace, GitHub, Dokploy, Stripe, DocuSeal, WhatsApp, shared credentials) and tick it |
| `SalesHome` + rep-scoped GET | Done | `ops-app/src/team/SalesHome.tsx`, `/api/team/sales-home` | `team-dialing.test.ts` sales home | Lead/W0: mount `SalesHome` for sales staff |
| §10 Portal four tabs Home/Progress/Numbers/Help, bottom nav (phone), MBM wordmark, greeting | Done | `ops-app/src/portal-home.tsx`, `portal-home.css`, `ops-app/src/portal.tsx` | `browser-team.test.ts` portal (both sizes, axe); existing portal tests in `browser.test.ts` pass | None |
| Priority approvals: preview, approve / request changes (want/avoid/prefer/element), version-specific, audited | Done | `ops/db/migrations/0033_client_portal.sql`, `server/ops/portal-v2.ts`, `portal-routes.ts` | `portal-v2.test.ts` (stale version 409, other client 404), browser | Team publishes reviews via `POST /api/clients/:id/portal/reviews` (no UI yet, see below) |
| Progress bar + milestones (approved plan), weekly update, change log, resources, deliverables | Done | same | `portal-v2.test.ts` (no internal budget/strategy/task titles leak) | — |
| Numbers with period filter; real data or "Not available" | Done (`portal_metrics`, revenue needs owner step-up) | same | `portal-v2.test.ts` numbers, browser | Record verified numbers via `PUT /api/clients/:id/portal/metrics` |
| Help: Growth Manager labelled AI, human escalation, tickets/messages with attachments | Done (AI not switched on; every message goes to a person) | same | `portal-v2.test.ts` tickets/attachments | — |
| Owner read-only View as client | Done: `portal.html#/view/<clientId>`, audited `portal.view_as`; non-owner sent back | `portal.tsx`, `portal-v2.ts` | `portal-v2.test.ts`, browser | Lead: add a "View as client" link on the client record |
| Strict client isolation, negatives | Done | `portal-v2.ts` (`portalViewer`, `assertClientAccess`, 404 no oracle) | `portal-v2.test.ts` | — |

## Shared-file edits

- `server/ops/app.ts`: two imports + two calls (`registerTeamRoutes(route, db); registerPortalRoutes(route, db);`) after `registerAiRoutes`.
- `ops-app/src/ops.tsx`: `case 'team'` line now `<TeamSection rest={rest} me={me} refresh={refresh} />`; the old Team block (Team, MyCalendar, AuditLog, SystemStatus, MyChecklist, TeamAdmin, Academy, Profile) moved unchanged to `ops-app/src/team/legacy.tsx`; now-unused imports removed (`patch`, `AgentsPanel`, `QuestionModules`; `PersonPage` import replaced by `TeamSection`).
- `server/ops/team.ts`, `server/ops/people.ts` (W4-owned) extended.

## Mounting left to the lead / W0

- `MyOnboarding` (from `ops-app/src/team`) inside the shell's "Waiting for owner review" gate, so a `review_requested` person can do paperwork status, profile and assessment.
- `SalesHome` on Home for staff on the sales track.
- `Welcome` for first run of an activated person.
- Portal authoring UI on the client record (reviews, change log, weekly update, resources, metrics): APIs exist under `/api/clients/:id/portal*`; no screen yet.

## LIE route → capability wiring (not done: `server/ops/lie-*.ts` not edited)

Call `await assertDialing(ctx, '<capability>', opts)` at the top of each handler (after the existing role check). For lead-specific routes pass `{ scope, territory, industry, campaignId, clientId }` from the opportunity/business row.

| Route | Capability / options |
|---|---|
| GET `/api/lie/businesses/:id`, GET `/api/lie/opportunities/:id`, GET `/api/lie/territory`, GET `/api/lie/scoreboard` | `business_intelligence` |
| GET `/api/lie/opportunities/:id/presales`, GET `.../profile`, POST `.../profile`, POST `.../artifacts`, GET `/api/lie/presales` | `client_showcase` |
| GET `/api/lie/pitches` | `approved_pitches` (POST pitches / versions stay owner/manager) |
| GET `.../slots`, GET `.../booking`, POST `.../book`, POST `.../reschedule`, POST `.../save-prospect`, POST `.../meeting-outcome`, POST `.../handoff` | `book_appointments` |
| POST `/api/lie/sessions`, POST `.../sessions/:id/position`, POST `.../sessions/:id/close`, PUT `.../sessions/:id/drafts/:opp`, POST `.../opportunities/:id/outcomes`, PUT `.../interest`, GET `/api/lie/follow-ups`, POST `.../follow-ups/:id/reschedule`, GET `/api/lie/queue` | `log_follow_ups` + `{ scope: 'assigned_leads' }` (or `'shared_pool'` when the queue/session draws from the shared pool, `'neighborhoods'` for territory pulls) |
| POST `/api/lie/searches`, POST `.../searches/:id/runs`, POST `.../runs/:id/:action`, POST `/api/lie/prospects`, GET `/api/lie/searches`, GET `/api/lie/runs*` | `create_lead_searches` |
| (future) assign/move a lead to another rep or neighborhood | `assign_leads` |
| POST `/api/lie/opportunities/:id/questionnaires`, POST `/api/lie/questionnaires/:id/send`, proposal send | `send_proposals` |
| Any discount on a proposal or pitch | `offer_discounts` with `{ discountPercent }` |

Impact when wired: staff without a saved policy get the basic preset, so they lose `create_lead_searches`; `lie.test.ts` staff search creation must then give the staff member a policy (owner `PUT /api/team/dialing/:id`). Onboarding members whose stage is not `active` are refused (`dialing_inactive`).

## Tests run

- `browser-team.test.ts` 6/6 (port 3204; 390x844, 1280x800; axe).
- `team-dialing`, `portal-v2`, `team-person`, `auth-team`, `migrations`, `lifecycle`, `partner-login`, `pay-links`, `proposal-options`, `plan-generation`, `taskdesk-plan-link`, `dashboard`, `lie`: 13 files, 138 tests pass.
- Server tsc, ops-app tsc, lint (warnings only), `npm run build:ops` pass.
- `browser.test.ts` (run on a temporary copy on port 3294, because 3197 was in use): its 3 client-portal tests pass; 20 tests fail, most already failing from the lead rewrite. Team-related assertions now on other tabs: "owner sees the Audit and System sections on Team" (Audit/System are now at `/app/team/integrations`), "adaptive questionnaire … Question modules list" (now `/app/team/academy`), headings 'Agents' (`/app/team/ai`), 'Tasks flagged after access removal' and link 'person-leaver' (still on `/app/team` People tab via TeamAdmin).

## Assumptions

- Paperwork uses `team_documents` with an owner-verified DocuSeal reference (number or name, never a link); the existing approvals table was not extended.
- Compensation is not stored anywhere, so it shows "Not available".
- Growth Manager AI is off; it is labelled AI and every message reaches a person.

## LIE wiring done

Every route in the table above, plus the outreach routes the review added, now calls `assertDialing` (through `server/ops/lie-dialing.ts`) in `server/ops/lie-routes.ts` before the module runs. `assertDialing` does the role check (`internal()`), lets the owner through and gives managers every capability except the two commercial ones; `dialing.ts` is unchanged.

- Lead routes look the lead up first and 404 for another organization or another staff caller's lead (same rule as the modules), then check with `{ territory, industry, campaignId, clientId }` from the business, opportunity and campaign (`clientId` = the campaign's `for_client_id`).
- `log_follow_ups` routes and the showcase pass `scope: 'assigned_leads'`. Lead Pool `GET /api/lie/pool` is `business_intelligence` with `shared_pool` (or `neighborhoods` when filtered by neighborhood). Neighborhood queue is `log_follow_ups` with `neighborhoods`.
- Added: `POST /api/lie/neighborhoods` and `POST /api/lie/neighborhoods/:id/members` (assign, move, remove) → `assign_leads` with `neighborhoods` scope; staff may only change neighborhoods they created (others 404), and every business must be inside their territory and industry. `POST /api/lie/opportunities/:id/meeting-booked` → `book_appointments`.
- New search: checked for the client, each county (or the whole state when no county) and each industry asked for.
- Not wired: `offer_discounts` (no LIE route takes a discount), proposal send (no LIE route), `PATCH /api/lie/neighborhoods/:id`, `GET /api/lie/neighborhoods`, `GET /api/lie/sessions/:id`, outreach home/coverage/demand, findings, suppressions, preferences, catalog (none are in the table).
- Tests: `tests/ops/lie-dialing.test.ts` (refusal + audit per capability, success with it, owner/manager, basic preset, outside territory, other organization and other caller 404, neighborhoods, Lead Pool, calling, untrained rep refused). `lie.test.ts`, `lie-outreach.test.ts`, `browser-lie.test.ts`, `browser-outreach.test.ts` give their staff callers an explicit policy through `PUT /api/team/dialing/:id` (owner step-up). No assertion was removed.

Assumptions:
- Territory strings follow the Permissions hint (`UT/Salt Lake County`). LIE stores bare county names (`Salt Lake`), so " County" is added unless the name already ends in County, Parish, Borough, Census Area or Municipality.
- Industry limits match LIE industry keys exactly (`plumbing`, not `Home services`).
- The call queue and sessions count as assigned leads, not the shared pool. Otherwise the basic preset could not call at all.
- The ops-app still shows Find Leads, Lead Pool and neighborhoods to staff who do not have the capability. The server refuses them (403 with a plain message). Hiding those screens is ops-app work.
