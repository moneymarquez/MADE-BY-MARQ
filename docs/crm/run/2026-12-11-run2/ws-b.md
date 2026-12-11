# WS-B — War Room collaboration, team conversations, Client Growth Manager

Branch `worktree-agent-a299460cd2d67b38c` · migration `0037_war_room_growth` · browser port 3212.

## Requirement map

| Row | What was built | Files | Tests |
|---|---|---|---|
| MB-8.6 War Room (was Partial) | Per-client War Room on the project's `warroom:<projectId>` thread. Event notes are written by a database trigger on `tasks` (status change, handoff, dependency unblocked, review requested) and by code for run proposed/refused, accepted/rejected review, assignment, mention, mode change, pause/resume — no model calls. Human messages with `@mentions` of department agents, Orchestrator, this client's Growth Manager and people with access to the client. `@agent` + request creates a real task (department, acceptance criteria parsed from the message, `origin_ref war_room:<messageId>`, evidence required) and a tracked assignment. Agents run only through `academy.runAgentTask` (certification, assignment, budget, `OPS_FLAG_AGENT_ACTIONS`); a refusal is shown as a note, never a fabricated reply. Modes: Efficient (runs only when owner/manager presses Run), Deep (owner picks specialists + monthly cap, step-up to change the cap; specialists run on send through the gate), Manual (sender picks agents). Pause/resume (owner/manager, audited). Attachments by reference (artifact or task). Deterministic summary (counts, open assignments, decisions over a window). Usage and remaining cap from `agent_runs`. | `ops/db/migrations/0037_war_room_growth.sql` (+ `.down.sql`), `server/ops/war-room.ts`, `server/ops/collab-routes.ts`, `ops-app/src/studio/war-room.tsx`, `ops-app/src/studio/collab.css`, `ops-app/src/studio/map.tsx` (War Room part), `ops-app/src/ui/ai-workspace.tsx` | `tests/ops/ws-b.test.ts` tests 1–8; `tests/ops/browser-ws-b.test.ts` War Room ×2 viewports + staff view |
| MB-14.1 human team conversations (was Partial) | Direct (reused per pair) and group threads, org-scoped, visible only to members, persistent history, unread counts by `last_read_seq`, add members to groups, in-app notifications (mention / assignment) with read and read-all. Reachable from the global AI workspace sheet (Team + Notifications sections). Client portal users are refused. | `server/ops/team-chat.ts`, `server/ops/collab-routes.ts`, `ops-app/src/ui/team-chat.tsx`, `ops-app/src/ui/ai-workspace.tsx` | `ws-b.test.ts` "team conversations…", "@person notifies…"; browser "AI workspace sheet…" ×2 |
| MB-8.7 / MB-8.8 Client Growth Manager (Done earlier; extended) | Growth memory as records with category, source (activation/person/check/event), who recorded it, and supersede history; seeded at activation and backfilled from `memory_refs`. Monitor & Improve: last review and current focus, qualified leads and cost per lead from acquisition metric readings and client-allocated advertising expenses (or "Not available" with the reason), system health per area (website, marketing, SEO, automation, CRM) from module installations, failed deliveries, dead outbox jobs and open service issues, opportunities with approval (routine: owner/manager; spend/strategy/sensitive: owner with step-up; approval creates a task), recent coordination. Scheduled checks real-time (10-minute sweep), hourly, daily, weekly, monthly as deterministic `growth.check` outbox jobs queued once per period by the worker, only for projects in contracted scope. | `server/ops/growth.ts`, `ops-app/src/studio/growth.tsx`, `ops-app/src/studio/studio.tsx` (import only) | `ws-b.test.ts` Growth tests (3); browser "Monitor & Improve…" ×2 |

Every server test covers role and tenant negatives, audit rows and idempotency where it applies. Browser tests run at 390×844 and 1280×800 with axe (wcag2a/aa/21aa), check for sideways scroll and use the keyboard.

## Assumptions

- Team threads are visible to members only, owner included (the owner cannot read other people's direct messages).
- "Real-time" checks are a 10-minute sweep on the worker. There is no streaming source.
- Qualified leads = acquisition metrics whose label contains "lead". CPL = client-allocated advertising expenses for the month divided by leads. If either is missing, the screen says "Not available" with the reason.
- A project is in contracted scope if it is active or paused, or the client has an active service plan. Growth scopes marked not applicable are skipped.
- Mentionable agents: all non-revoked agents except other clients' Growth Managers. Mentionable people: owner/manager and staff with access to the client.

## Shared-file edits (one line each, plus an import)

- `server/ops/app.ts`: import + `registerCollabRoutes(route, db);`
- `server/ops/jobs.ts`: import + `growth.check` handler.
- `server/ops/worker.ts`: import + `await enqueueGrowthChecks(db);` in the periodic tick.
- `server/ops/onboarding-flow.ts`: import + `seedGrowthMemory` call in `createGrowthManager`.
- `server/ops/studio.ts`: `growthView` now returns `growthDashboard(ctx, projectId)`.
- `server/ops/ai-workspace.ts`: `review()` reads `task_id` and calls `onReview` so accepted/rejected drafts appear in the War Room.

## What is left and why

- **Agents producing drafts (owner action).** Runs are refused until an agent is certified in Academy and the owner turns on `OPS_FLAG_AGENT_ACTIONS`. Steps: Academy → certify the agent → set `OPS_FLAG_AGENT_ACTIONS=1` on the server → press Run on an assignment.
- **Live marketing data (owner action).** Leads, CPL and SEO health come from recorded readings and expenses only. Analytics, ad platforms and Search Console are not connected yet. Until the owner connects them, the screen shows "Not available".
- **File uploads (code, later).** Attachments are by reference to existing artifacts or tasks. There is no upload store in this workstream.
- **Push or email notifications (code + owner).** Notifications are in-app only, and sending flags stay off.
