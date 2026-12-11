# G2: Portal authoring (MB-10.8), dialing-aware staff screens (MB-13.14 UI), per-pitch conversion (MB-4.15)

Branch `worktree-agent-aac55f6c29bdd99fc`, based on `claude/new-session-y02hvu` at bf6f0fb. Nothing sends, spends or calls a live provider. No flags changed. No migration was needed (no `0036`), because call attempts already store `pitch_version_id`.

## Requirement map

| Requirement | Status | Files | Tests | Owner action |
|---|---|---|---|---|
| MB-10.8 Portal authoring on the client record: ask for approval of an existing deliverable version, publish the weekly update, add change-log entries (visible or team-only switch), add guides, videos and links, record verified numbers, read and answer client requests | Done | `ops-app/src/portal-authoring.tsx` (new), `ops-app/src/portal-authoring.css` (new), `ops-app/src/ops.tsx` (mount), `server/ops/portal-v2.ts` (`teamPortal` also returns what was already published) | `g2.test.ts` "portal authoring read"; `browser-g2.test.ts` (owner publishes a weekly update and a change at 390 and 1280, then sees both in the read-only View as client; revenue goes through the step-up dialog on desktop) | None |
| MB-10.8 Revenue needs owner step-up | Done. The server already required it (`requireOwnerStepUp`). The card uses the shell's existing `onStepUp` dialog, which opens when the server asks and then retries. Managers do not get the Revenue option. | `portal-authoring.tsx` | `g2.test.ts` (manager refused, owner ok); `browser-g2.test.ts` desktop (dialog, then the row is saved as 125050 cents) | None |
| MB-10.8 Honest empty states | Done. These states are shown when there is nothing yet: "No deliverable to send for approval" (with the Studio step), "No weekly update published yet", "No changes recorded yet", "No guides or resources shared yet", "No verified numbers recorded…", "No requests from this client yet". | `portal-authoring.tsx` | `browser-g2.test.ts` | None |
| MB-10.8 Who sees what | Done. Owner and manager publish. Staff with access to the client see the requests and can reply, which the server already allowed. They do not see the forms or the verified numbers: `teamPortal` returns `metrics: null` for staff. | `portal-v2.ts`, `portal-authoring.tsx` | `g2.test.ts` (staff without access 404, with access `canPublish:false, metrics:null`, other organization 404) | None |
| MB-13.14 UI: read the member's own effective policy | Done. I reused the existing `GET /api/me/dialing` (`team-routes.ts`) and added no new endpoint. | `ops-app/src/outreach/perm.tsx` (new: `DialingProvider`, `useDialing`, `Locked`) | `g2.test.ts` "self policy" (basic preset, saved policy, owner, manager, another person 404, client refused, change visible on next read) | None |
| MB-13.14 UI: hide or explain what staff lack | Done for staff. Owner and manager screens are unchanged. **Find leads**: without Create lead searches, the search methods, search form, run monitor, recent searches and manual prospect are replaced by "Starting lead searches is not part of your dialing permissions. Ask the owner to switch on Create lead searches.". The map and coverage stay, and "Use for a High demand search" and "Refresh demand" are hidden. **Lead Pool**: an explanation appears when Business intelligence or the shared-pool or neighborhoods scope is missing. Add, Move and Remove plus New neighborhood and Archive need Assign leads with neighborhoods. Continue calling and Call selected need Log follow-ups (and neighborhoods). **Call queue / Follow-ups** need Log follow-ups. The presales board needs Client showcase. **Analytics** needs Business intelligence. **Pitches** need Approved pitches. **Calling workspace**: Meeting booked is hidden without Book appointments. Plain notes cover Log follow-ups and Send approved proposals (questionnaires), and the pitch list is not requested without Approved pitches. **Outreach home**: the Find leads row says to ask the owner. | `outreach/index.tsx`, `find.tsx`, `pool.tsx`, `pages.tsx`, `workspace.tsx`, `outreach.css` | `browser-g2.test.ts` (staff with the basic preset at 390 and 1280: explanation shown, no "New search"/"Recent searches"/method buttons, map still shown, Lead Pool explains the shared-pool scope, no New neighborhood form); `browser-outreach`, `browser-lie` unchanged and passing | None |
| MB-13.14 Server enforcement unchanged | Done. `lie-dialing.ts` and every existing `assertDialing` call are untouched. The new stats route calls `dial(ctx, 'approved_pitches')`. | `lie-routes.ts` | `lie-dialing.test.ts` 10/10 | None |
| MB-4.15 Per-pitch conversion on the Pitches page | Done. For each pitch version the page shows: used on calls (attempts logged with that version open) → conversations (owner reached) → interested (distinct businesses marked interested or booked) → meetings (distinct businesses booked). Rates show only once a version has 10 calls; below that it says "Not enough data (n of 10 calls)". It also shows how many calls were logged without a pitch. | `server/ops/lie-outreach.ts` (`pitchStats`, `PITCH_STATS_MIN_CALLS`), `lie-routes.ts` (`GET /api/lie/pitches/stats`), `outreach/pages.tsx` (`PitchStats`) | `g2.test.ts` (exact counts and rates, threshold, other-organization isolation both ways, no caller ids in the payload, staff without Approved pitches 403 + audit, staff see base pitches and their own variants only, managers see all); `browser-g2.test.ts` (12 / rates / "Not enough data (0 of 10 calls)") | None |
| MB-4.15 Minimal recording | Done. Normal outcomes already recorded `pitchVersionId` (the pitch open in the workspace). "Meeting booked" did not, so it now accepts and stores `pitchVersionId` (validated as belonging to the organization by `recordOutcome`). | `lie-outreach.ts` (`MeetingInput.pitchVersionId`), `lie-routes.ts` (one optional field on the existing meeting-booked body), `outreach/workspace.tsx` (sends it) | `g2.test.ts` "meeting booked records the pitch version" (bad id 400; attempt row carries the version; stats count it) | None |

## Assumptions

- "Conversation" means the owner or decision maker was reached (`reached='owner'`). This is the definition the Outreach funnel and the business-prospecting channel already use. Interested and meetings count distinct businesses, and calls count attempts.
- The threshold for rates is 10 calls per version (`PITCH_STATS_MIN_CALLS`). Counts are always shown, because they are real.
- Staff see organization totals (every caller's calls), but only for the pitches they may use: base scripts and their own variants, the same rule as `GET /api/lie/pitches`. There is no per-caller breakdown in the payload.
- The pitch counted for an attempt is the one selected in the calling workspace when the outcome is logged. The workspace preselects the first script when the rep picked none. That was already how outcomes were recorded, so I kept it.
- Dialing-aware hiding applies to staff only ("Owner/manager unchanged"). A manager without Send approved proposals is still refused by the server on questionnaire send, as before.
- If `/api/me/dialing` cannot be read, the screens show as before and the server still refuses.
- The portal card renders for every internal member who can open the client record. Staff see only the requests and a reply box (the server already lets assigned staff reply), not the publish forms or the numbers.
- Resource links must be https, the same rule the server enforces. Revenue is typed in dollars and stored in cents.

## Shared-file edits

- `ops-app/src/ops.tsx`: two lines. One import (`import { PortalAuthoring } from './portal-authoring';`) and one mount line in `ClientDetail` (`<PortalAuthoring clientId={id} />` after `<LieOrigin …/>`). The brief asked for one line. The import is unavoidable.
- `server/ops/lie-routes.ts`: added `GET /api/lie/pitches/stats` (with `dial(ctx, 'approved_pitches')`). **Deviation:** I also added the optional `pitchVersionId: uuid.nullish()` field to the existing `POST /api/lie/opportunities/:id/meeting-booked` body schema. It is needed because that body is `.strict()`, so the workspace could not otherwise record which pitch produced a meeting. Its `dialLead(…'book_appointments')` call is unchanged.
- `server/ops/lie-outreach.ts`: `pitchStats` plus the optional `pitchVersionId` passed through `meetingBooked` → `recordOutcome`.
- `server/ops/portal-v2.ts`: `teamPortal` also returns `updates`, `changelog` (with `visible_to_client`), `resources`, `metrics` (null for staff) and `canRecordRevenue`. These are additive and read-only.
- `ops-app/src/outreach/*`: `index.tsx`, `find.tsx`, `pool.tsx`, `pages.tsx`, `workspace.tsx`, `outreach.css`, and the new `perm.tsx`.
- Not touched: `lie-dialing.ts`, `dialing.ts`, `team-routes.ts`, questionnaires, onboarding, studio, billing, analytics, migrations.

## Tests run

- `tests/ops/g2.test.ts` 5/5.
- `lie-dialing` 10, `lie-model` 23, `lie-outreach` 7, `lie` 17, `portal-v2` 8, `team-dialing` 15: all pass.
- `lifecycle`, `proposal-options`, `connector-approvals`, `connectors`, `pay-links`: 65 pass.
- Browser, after `npm run build:ops`: `browser-g2` (port 3209) 4/4, `browser-outreach`, `browser-lie`, `browser-team`: 15/15 in total.
- Both tsc configs pass. `npm run lint` passes (warnings only, the same `only-export-components` kind as elsewhere).

## Left for the lead

- TRACEABILITY.md rows MB-4.15, MB-10.8 and MB-13.14 (UI part) can move to Done and cite this file.
- The questionnaire builder lives in `lie-call.tsx`, which is out of scope here. Its buttons are not hidden, but the workspace shows the Send approved proposals explanation and the server refuses.
