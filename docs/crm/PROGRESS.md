# Operations CRM: progress log

Newest first. Each entry records what changed, what was verified and how, what is still open, and the next steps. Owner-only actions live in [`ops/owner-tasks/README.md`](../../ops/owner-tasks/README.md), never here. No password, secret or setup link is ever recorded in this file.

Evidence labels: **confirmed** (a test or command in this repository showed it), **inferred** (follows from code that was read, not executed end to end), **unverified** (needs a live service or the owner).

## 2026-12-11: Approved home dashboard (`/app/home`) and global AI workspace (DEV-115)

**Authorized by:** the owner's "Made by Marq — Final Approved CRM Design" (chat, Dec 11). Draft PR only. Not merged or deployed, and the rest of the CRM is not restyled until the owner approves the working preview (OT-DESIGN-03).

### What changed

- **Dashboard API.**
  - `GET /api/dashboard` (`server/ops/dashboard.ts`) returns everything from recorded data: active clients; new leads with today's count; calls due (daily goal minus today's recorded call attempts); revenue month to date (ledger payments minus refunds, USD).
  - The revenue `changePct` appears only when last month's same span had revenue. Test-mode payments are labelled.
  - It also returns: approvals, onboarding and overdue tasks needing attention; agents and their statuses; recent events; today's appointments; active projects with task-based percentages (none when a project has no tasks).
  - Staff are scoped and see no leads or revenue.
  - `PUT /api/dashboard/settings` sets each person's daily cold-call goal (1–200, default 20).
- **AI workspace** (migration `0025_ai_workspace`, `server/ops/ai-workspace.ts`, `ai-routes.ts`, routes `/api/ai/*`):
  - Persistent direct, orchestrator, group and project conversations.
  - Delegation of Task Desk tasks through the existing `runAgentTask`, with every gate unchanged.
  - A one-time human review of agent output.
  - Provider and model come only from the agent's record.
  - Agents do not chat-reply, since no model is connected: each message gets a system note saying why. The orchestrator shows as unavailable with its reason.
  - An agent-to-agent helper exists server-side (`postAgentMessage`); no route or screen uses it yet.
- **UI** at `/app/home`:
  - New shell: sticky header with menu, centred logo, AI and profile.
  - All navigation lives in the menu: no bottom bar, no floating button.
  - The dashboard follows the reference measurements, with tokens in `ops-app/src/ui/home.css`.
  - Profile menu with Settings (daily goal) and the AI workspace sheet.
  - A workforce row opens that agent's conversation.
  - Every section has a loading, empty and error state.
- **Preview:** `ops-app/preview/` and `vite.preview.config.ts`. The real components run on synthetic data, published as a private artifact for the owner's phone. It is not part of `build:ops`.
- **Design-system doc:** `docs/crm/design-system/home-dashboard.md`, with screenshots and comparisons in `home-screens/`.

### Verified (confirmed)

- **Dashboard tests:** `tests/ops/dashboard.test.ts` (5) covers an empty organization, recorded data, goal validation and per-person scope, staff limits, and agents.
- **AI workspace tests:** `tests/ops/ai-workspace.test.ts` (8) covers strict bodies (no author or provider), staff scope, direct-conversation reuse, delegation through the runner's gates, single review and the audit log without message text.
- **Browser tests:** `tests/ops/browser-home.test.ts` (2) runs on real API data.
  - Honest zeros and empty rows; the header stays at the top while scrolling.
  - The menu, settings (goal 25 shows as Calls due 25) and the AI workspace work.
  - axe finds nothing on each.
  - No sideways scroll at 390 or 1440; four metrics across at 1440; staff see "—" for leads and revenue.
- **Visual comparison:** screens at 375, 390 and 430 (initial and scrolled), 820 and 1440, checked against the reference with side-by-side and overlay images. The remaining differences are listed in the design-system doc.
- **Checks:** three typechecks, lint (exit 0), `build` and `build:ops` pass. The full suite passes 667/667. A CI failure traced to a real bug (a slow load of the saved goal could overwrite a typed one) is fixed and covered by a test that delays that load.
- **Migration 0025:** up, down, up on a throwaway database.

### Still open

- **OT-DESIGN-03:** the owner approves the preview on the phone and confirms menu-only navigation on desktop (replacing D-25's pinned sidebar) and equal-width panels.
- **Not yet confirmed:** SF Pro rendering on a real iPhone. The captures use Inter, about 5% wider.
- **Not built:** agents chat-replying and the orchestrator (both need OT-AGENT-01 and `OPS_FLAG_AGENT_ACTIONS`).

### Next

After approval, roll the tokens and shell out to the rest of the CRM (DEV-111 → DEV-114), one screen at a time.

## 2026-12-11: LIE — Lead Intelligence Engine (Find Leads, Start Dialing, booking, presales, scoreboard)

**Authorized by:** the owner's LIE master brief (chat, Dec 11). Draft PR only; not merged or deployed.

### What changed

- **Migration `0024_lead_intelligence`** (23 tables in `ops`, `lie_*`). Leads gain the source `prospecting`. The down migration removes both.
- **Operating folder `ops/agents/lie/`:**
  - `lie-package.v1.json` holds preferences, territory policy, providers, ceilings, 19 trades, 15 recipes, the rubric, roadmap, pitches, offers, post-call fields, questions, palettes and the county seed.
  - The twelve convention files explain it.
- **Server** (`server/ops/lie-*.ts`, routes `/api/lie/*`, guest `/api/lq/:token`):
  - Resumable discovery runs (outbox job `lie.run_step`) with per-run ceilings.
  - Call sessions, atomic idempotent outcomes, follow-ups with history, versioned pitches.
  - Interest intake and booking with three explicit actions (free/busy re-check, Meet/invite when the calendar flag is on, ICS draft when it is off).
  - Questionnaire builder (edit, approve the hash, send a link plus an email draft).
  - Guest form (palette contrast, domain check, autosave); presales profile and artifacts with lineage; handoff to one engagement after acceptance; scoreboard with named denominators; client origin.
- **Web research provider:** behind the new flag `OPS_FLAG_LIE_WEB_RESEARCH`, which is off by default. It sends GET requests only, honours robots.txt, fetches only public hosts, never more than one request at a time per domain, and never submits a form.
- **UI** (Outreach sub-tabs; global nav unchanged):
  - Find Leads, Call Queue (with Pitches and Booked meetings), Follow-ups, Scoreboard.
  - The full-screen call dialog has a sticky header and a pinned strip. On desktop it shows two columns of independently scrolling panels; on phones, one panel at a time. The outcome bar sits at the bottom right.
  - Interested drawer, booking, questionnaire builder, meeting prep.
  - Prospect questionnaire at `/portal.html#/lq/<token>`.
  - Origin card on the client record.
- **Security headers:** `frame-src https:` added so that an allowed business page can be shown inside a sandbox. The sandbox is `allow-scripts` only: no same-origin, no forms. The ops app itself still can't be framed (`frame-ancestors 'none'`).

### Verified (confirmed)

- `tests/ops/lie-model.test.ts` (23) and `tests/ops/lie.test.ts` (17) cover:
  - The run is interrupted, resumed and ends with a shortfall. It handles a held brand, a closed business, an empty website field, a no-issue site, an outage (retry, no finding), a duplicate branch, an out-of-scope record and a sparse lead.
  - Page ceiling; single-issue exception.
  - A 20-lead session with drafts; pitch versions.
  - Outcomes, including a callback across time zones, and do-not-contact honoured by a new run.
  - Follow-ups; access isolation.
  - Booking: one reservation, calendar on, ICS when off.
  - Questionnaire and guest form; artifact lineage and staleness.
  - Handoff exactly once; origin; staff-scoped presales board; scoreboard against saved events; finding correction history; only the owner lifts a suppression.
- `tests/ops/browser-lie.test.ts` (Chromium, axe) covers Find Leads at three viewports, the call dialog on desktop and phone (panels reset between leads), the drawer and booking, Follow-ups, Scoreboard and the prospect questionnaire.
- **Real bounded discovery** (Overture Places release 2026-11-18.0, Salt Lake County bounding box):
  - The extract script scanned 77,173 places and kept 12,857.
  - A run for 8 home-service trades in Salt Lake County passed over all 12,857 in about 4 s (26 steps of 500). Pages fetched: 0; cash: $0. Research was off.
  - Stage counts: 11,718 out of scope; 631 with a website waiting for verification; 148 held (no website listed, which is not evidence of no website); 201 held (identity uncertain); 19 franchise; 8 no phone; 115 duplicates (108 extra branches); 17 closed.
  - With research off, 0 qualified, and the run ended with an honest shortfall instead of padding.
- That real run found two bugs, now fixed and tested:
  - Chosen counties did not limit the territory.
  - Messy town spellings ("SALT LAKE CITY", "Slc", "Salt-Lake-City") did not match their town.
- **Migration round trip:** 0024 up, down (no `lie_*` tables left) and up again, with no drift.

### Outstanding (unverified or owner)

- **Live website checks are unverified:** business sites are not reachable from the build environment. See OT-LIE-02 for the bounded pilot.
- **Census gazetteer import** is not built (OT-LIE-03). The domain-availability provider is not chosen (OT-LIE-04), so the check answers *unknown*.
- **Owner review of the package** (prices, the $500 internal floor, pitches, questions): OT-LIE-05. **Staging extract:** OT-LIE-01.
- Callers' own local time is shown as America/Denver. The scoreboard caller filter takes a member id.
## 2026-12-11: DEV-054 WhatsApp qualification script (#22)

**Branch:** `claude/new-session-y02hvu` (draft PR; not merged, not deployed). Owner RUN on #22: Cristopher approved starting on Dec 10, 5:04 PM MT. Every sending flag stays off; no env value changed.

### Done
- **Migration 0023 (`0023_lead_qualification`, M-0015):**
  - `lead_qualifications` holds one state machine per lead: `invited → qualifying (q1..q3) → offering → booked → handed_off`, plus `stalled` and `opted_out`. It has a version guard, `needs_owner` and the answers.
  - `qualification_transitions` records the history, which is shown on the company timeline.
  - `qualification_settings` holds the automatic start, the invitation and nudge template names, and the D-15 mode.
- **`server/ops/qualification.ts`:**
  - The fixed script: an invitation, three choice questions, a two-time offer and a close.
  - A pure `decide()` maps each reply to a transition.
  - The side effects are behind one `commit()` that runs under the row lock.
  - Replies reach it through an outbox job (`qualification.inbound`), queued by the WhatsApp webhook in the same transaction that stores the message.
  - STOP (or Meta's stop, or an owner-recorded opt-out) moves the script to `opted_out` in the suppression's own transaction and cancels its timers (`qualification-hooks.ts`).
- **D-15:**
  - Approve mode (the default) drafts every scripted message for the owner's one-click approval.
  - Auto mode queues only the fixed script's messages. The server refuses auto mode on staging and before 20 real leads have been handed off in approve mode.
  - An answer the script cannot read, a question or a reschedule request is never answered automatically. It sets `needs_owner` and emails the owners; the owner replies with a normal approval-bound draft.
- **Gates:** every message goes through DEV-053's gate (consent, `OPS_FLAG_WHATSAPP`, the 24-hour window or an approved utility template, quiet hours) when drafted and again before sending. With the flag off, nothing sends in either mode.
- **Offer and booking:**
  - After the third answer, the lead becomes a company with an open engagement (`convertLeadTx`, shared with the manual convert), plus a draft project summary. The summary comes from the answers, the quiz result and the optional Analyzer, and is saved as a note.
  - Two times are offered through DEV-052 (`offerSlots`, checked against the live calendar).
  - A pick is booked through `bookHoldForOrg`, with the same re-check. It is idempotent: a second "1" books nothing.
  - A taken or expired time is re-offered with fresh times, at most three offers.
  - The close message and handoff wait until the calendar confirms the event (`qualification.after_booking` retries), so the close can carry the Meet link.
- **Nudges:**
  - One nudge per waiting step, 24 hours after the last message. It uses the nudge template once the window has closed.
  - With no reply 48 hours later, the step is `stalled`. Any reply wakes it up at that step.
- **Owner and manager actions** (`/api/leads/:id/qualification/*`): start, record an answer, offer new times (cancelling a booked call first), resume, stop, and clear a flag. A settings card and a script panel in the lead's WhatsApp view (`ops-app/src/qualification.tsx`).
- **Docs:**
  - The task tracker is refreshed to main `fd39090`.
  - The test plan no longer pins a migration count. The intake journey's step 4 is updated, and step 6 (the briefing) is marked as DEV-055, not built.
  - The #16 note below is resolved.
  - New owner task OT-QUAL-01. OT-FUNNEL-DECIDE is done (#18 is closed).
  - The permissions matrix is updated.

### Evidence
- **confirmed:** `tests/ops/qualification.test.ts` (20 tests). It covers every transition, including no reply (nudge, then stall), an unexpected reply, a reschedule request, other times, a taken time, a double pick, STOP at two steps, the flag off and auto mode. The fixture journey goes quiz → template → 3 answers → engagement draft → two slots → pick → Meet event → close → handoff, and every message is on the timeline.
- **confirmed:** `tsc -b`, `tsc -p tsconfig.server.json`, `lint` (warnings only), `build` and `build:ops` pass. The full suite with the browser file passes: 47 files, 610 tests. On a fresh database, migrations 0001–0010 and 0012–0023 go up, roll back to 0022, all go down, and go up again.
- **unverified:** the staging run with a synthetic number (OT-QUAL-01, then OT-FUNNEL-E2E).

### Next
- Owner: OT-QUAL-01 (approve the wording and templates; keep approve-each mode), then the staging flags and the #23 journey.
- DEV-055 (briefing email 2 hours before the call) is proposed as a separate issue in the PR description.

## 2026-12-10: D-42 owner-only pay links from the client record

**Branch:** `claude/d42-owner-pay-links`, from main after the #37–#56 merge. Owner decision D-42 = YES (A).

### Done
- `issuePayLink` and `revokePayLink` (`server/ops/pay.ts`) require the owner, as the Billing tab already did. A manager gets 403 on `POST /api/installments/:id/pay-link` and `…/pay-link/revoke`.
- The client record shows the Pay link button only to the owner (`ops-app/src/panels.tsx`).
- Tests that issued pay links as a manager now do it as the owner; `pay-links.test.ts` checks the manager's 403 on both routes.

### Evidence
- **confirmed:** `tsc -b`, `tsc -p tsconfig.server.json`, `lint`, `build`, `build:ops`, and the full suite with the browser file: 46 files, 590 tests passing.

### Next
- Nothing to switch on: payments stay off (`OPS_FLAG_PAYMENTS`).

## 2026-12-10: all twenty draft PRs (#37–#56) merged to main, test-only

**Owner approval:** Cristopher approved merging #37–#56, including payments, sending and database changes, with the review addendum (D-40 no, stack order, #49/#53/#55 fixes). Everything stays test-only: no flag turned on, no env value or secret added or changed, nothing deployed.

### Done
- **Merge order:** #38, #39, #37; then #40, #42, #48, #51, #56, #53, #55; then the stack in migration order #41, #43, #44, #45, #46, #47, #50, #49, #52, #54. Each PR got main merged in right before it landed (no history rewritten), its conflicts resolved by hand in that merge commit, CI green, then a merge commit on main.
- **Migrations:** `0023_reconciliation` (#51) became `0022_reconciliation`, so the chain on a fresh database is 0001–0010, 0012–0022 (0011 stays unused). With #49 after #50, 0021 lands after 0020. 0021's approvals kind list holds every kind (the earlier ones plus `workflow_run`, `academy_practical`, `ad_change`, `publish`, `dns_change`), and its down file restores 0019's list. Rollback tests that listed exact migration ids now check that the migration they own is among those rolled back (`toContain`), because later-numbered migrations can sit above them.
- **Decisions:** D-38, D-39, D-41 option A; **D-40 NO for now** (fixture models only, revisit later); D-42 YES, built as its own change after this merge. #47: self-verification setting (`organizations.academy_self_verify`, on by default; `POST /api/academy/settings/self-verify`, owner + fresh sign-in, audited). #52: 7 days overdue = off track (`>=`, boundary tests). #53: removal suspends and ends every session. See [10-owner-decisions.md](plan/10-owner-decisions.md).
- **Review fixes:**
  - C (#49): both `authorizeExecution` calls in `connectors/authorizations.ts` pass the installation's client, so ad changes, publishes and DNS changes for a practice client are denied, for the owner too (new test).
  - E (#53): the remove-access dialog and `permissions.md` say accounts outside the app (Google Workspace, GitHub, Dokploy, Stripe, DocuSeal, WhatsApp) are not touched. From #46 on, removal also revokes the person's open execution grants and cancels the open workflow runs assigned to them (new test; counted in the summary and the audit).
  - F (#55): the runbook and OT-BACKUP-01 say `OPS_GOOGLE_TOKEN_KEY` must be backed up separately, and that "off-host" depends on the S3 upload, which isn't verified yet.
  - #39 CI flake: the Team audit browser test now creates its own denied event.
- **Kept:** #39's readiness policy and owner waivers unchanged (one shared rule for screen and server); white page with cream only on raised surfaces; Fraunces for titles.

### Evidence
- **confirmed:** every step was checked before it was pushed: `tsc -b`, `tsc -p tsconfig.server.json`, `lint` (no errors), `build`, `build:ops`, and the full suite including the browser file. Final tree: see the next entry or the merge report.
- **confirmed:** on a fresh database every migration applies in order, all roll back, and all apply again.
- **unverified:** any live provider (none was used).

### Next
- D-42 (owner-only pay links from the client record) lands as its own small PR.
- Nothing is switched on. Each flag (`OPS_FLAG_*`), live provider mode and any deploy still needs its own owner approval and owner task.

## 2026-12-10: Task Desk runs from generated plan tasks; the D-29 checkpoint (advisory only)

**Branch:** `claude/taskdesk-plan-link`, from `claude/dev-140-plan-generation` (draft PR #52, the top of the stack #41 → #43 → #44 → #46 → #47 → #50 → #52; not merged or deployed). Synthetic data only. No provider was called and nothing was sent, signed or charged. **No migration.**

### Done
- **Catalog code on tasks.** A task created from an approved generated plan maps back to its catalog item through the plan provenance (`provenance.generated.items[<milestone key>].catalogCode`, newest approved or superseded version holding the key; `TASK_CATALOG_CODE_SQL` in `server/ops/plan-generation.ts`). `GET /api/tasks` now returns `catalogCode` (null for any other task); progress already did.
- **"Do this with Task Desk"** on such a task in the project's Tasks table (owner and manager, open tasks). It opens the Task Desk run dialog (`TaskDeskRunDialog` in `ops-app/src/taskdesk.tsx`) with the workflow, company, project and task chosen and locked, and all three modes as radio options, each enabled or explained by the same rules as on the Task Desk (`modes` from `GET /api/task-desk/:code`). The server gates are unchanged.
- **Link, don't duplicate.** The run is created with `taskId`; the existing link path reuses the task (no second task; one open run per task, as before). A linked task still waiting for a prerequisite stays `todo` instead of jumping to `in_progress` (DEV-141).
- **Refusals** (`checkLinkedTask` in `server/ops/taskdesk.ts`, before the execution gate and again under the task lock): another project's task → 409 `task_project_mismatch` (404 when that project is outside the caller's scope); a catalog item different from the task's plan provenance → 409 `catalog_mismatch`. Tasks outside a generated plan can still be linked as before.
- **D-29 checkpoint** (`GET /api/diagnostics/checkpoint`, owner and manager; `diagnosticsCheckpoint` in `server/ops/diagnostics.ts`). Read-only: the count of currently approved diagnostics (one per engagement), excluding practice (`is_demo`) companies and engagements; `threshold` 5; `reached`; evidence per diagnostic (company, approval date, findings, whether a proposal or project followed). **Diagnostics stay advisory; nothing changes the policy.**
- **Overview notice** (owner only) once `reached`: "Five diagnostics done: review the evidence and decide whether diagnostics should be required (D-29)", with a link to the evidence table. A notice only: no switch or button.

### Evidence
- **confirmed:**
  - `tests/ops/taskdesk-plan-link.test.ts` (8 tests): `catalogCode` on task reads and progress; a generated task links to exactly one run (replay returns it, a second run is refused) and the task count is unchanged; a mismatched item → 409 with nothing written; another project's task → 409 (manager) / 404-or-409; staff get 403 starting runs and scoped task reads; the checkpoint excludes practice and unapproved diagnostics; `reached` flips at 5; passing 5 changes no organization row, config or policy-related audit, reading the checkpoint changes no row in any `ops` table (sign-in sessions excepted), and a proposal without a diagnostic is still accepted; staff and client get 403.
  - Browser: "project page: Do this with Task Desk … Overview shows the D-29 notice (desktop)": the dialog is pre-filled (company, project, task, three modes), axe-clean, the run links the task and the task count is unchanged; the notice shows with its evidence and no controls.
  - Full suite: 36 files, 473 tests passing (the browser file re-run alone after port 3197 was busy). `tsc -b`, `tsc -p tsconfig.server.json`, `lint` (no errors), `build` and `build:ops` pass.
- **unverified:** any live provider (none was used).

### Deviations and notes
- The checkpoint counts diagnostics whose status is `approved` now; a superseded earlier version of the same engagement is not counted twice.
- The evidence list is capped at 20 rows.

### Next
- The owner reviews the D-29 evidence when the notice appears and decides; any change to the policy is a separate, owner-approved change.

## 2026-12-10: DEV-140 plans generated from approved services, DEV-141 dependencies, gates and progress

**Branch:** `claude/dev-140-plan-generation`, from `claude/dev-132-proposal-builder` (draft PR #50, the top of the stack; not merged or deployed). Fixtures and synthetic data only. No provider was called and nothing was sent, signed or charged.

### Done
- **No migration** (the briefs say "DB: none"). A generated plan is an ordinary plan version. Each generated task is one `plan_milestones` row (key, title, due date, `depends_on`), so the existing plan approval (`applyPlanApproval`) creates exactly one task per key. The service grouping, and each task's role, capabilities, catalog code, catalog version, source FG id and gate text, are stored in the version's `provenance.generated`. The content hash covers them.
- **Generation** (`server/ops/plan-generation.ts`, `POST /api/projects/:id/plan/generate`):
  - Reads the engagement's accepted proposal **option** (409 `no_accepted_option` without one) and the catalog versions its lines snapshot.
  - Adds the approved diagnostic's 30/60/90-day roadmap. Each item is due on generation day plus its window. It depends on the roadmap items it names, and on the last steps of the service its recommendation names.
  - The template is the catalog version's `workflow`:
    - string steps run in order;
    - object steps `{ key, title, dependsOn?, role?, capabilities? }` name their own dependencies (`CODE/key` reaches another item);
    - an empty workflow falls back to the Task Desk manual instructions, then to one "Deliver <name>" task.
  - Cross-item dependencies come from the catalog `dependencies` and the Task Desk `prerequisites` (codes or FG ids): the item's first steps wait for the prerequisite item's last steps.
  - A cycle → 422 `dependency_cycle` with the path in the message and in `details.cycle`. Nothing is stored.
  - Regenerating unchanged sources returns the same version (`replayed`).
  - Scope is checked first (404), then the role: owner and manager only (403).
  - Audited as `plan.generate`.
- **Approval:** unchanged owner queue. Tasks from a generated plan get a description with the role, capabilities, catalog code, FG id and any approval requirement, so a Task Desk run can link to them.
- **Progress and health** (`GET /api/projects/:id/progress`, server-computed):
  - Per task: prerequisites, the unmet ones (`waitingFor`), `blocked`, `overdue`, role, capabilities, catalog code and source id.
  - Milestones (the generated service groups, else the legacy milestones): done ÷ non-cancelled tasks. The project figure uses the same rule over every project task.
  - Health is computed from the server clock (`ctx.now`):
    - **off track**: a task 7 or more days overdue (owner decision), or blocked and overdue;
    - **at risk**: any overdue or blocked task;
    - **on track**: otherwise.
    Each reason cites the task.
  - Timeline: owner approvals for the project's plans, releases and workflow runs (gates), dated milestones, and tasks with approval requirements.
- **Prerequisites:** starting a task with an unmet prerequisite was already refused (409). The refusal now names the prerequisites (`details.waitingFor`).
- **UI:** a new "Progress and dependencies" card on the project page (`ops-app/src/progress.tsx`). It holds:
  - the "Generate draft plan" button (owner and manager);
  - health, its reasons and the project progress;
  - a milestone table;
  - the dependency list, with "Blocked: waiting for …";
  - the timeline.

### Evidence
- **confirmed:**
  - `tests/ops/plan-generation.test.ts` (12 tests). Pure expansion, cycle and health-rule tests, plus database tests:
    - the plan equals the template expansion, and regenerating replays;
    - approval creates tasks once, under concurrent and repeated decisions and a re-approved revision with the same keys;
    - roles, capabilities, the code and the FG id are carried;
    - starting a blocked task is refused, naming the prerequisite;
    - progress equals the computation;
    - a cycle is rejected with its path;
    - generating with no accepted option is refused;
    - scoped staff and clients get 403, unscoped staff and another organization's manager get 404;
    - health reasons are checked with the fake clock.
  - Browser: "project page: Generate draft plan, then the dependency list and the blocked reason (desktop)", axe-clean.
  - Full suite: 35 files, 464 tests, all passing, browser included. `tsc -b`, `tsc -p tsconfig.server.json`, `lint` (no errors), `build` and `build:ops` all pass.
- **unverified:** any live provider (none was used).

### Deviations and notes
- The catalog has no `project_template`, `responsible_role` or `agent_capabilities` columns. The template is the `workflow` field, as described above.
  - A step's role defaults to the first agent role for `ai_agent` items, else `staff` for delegable items, else `owner`.
  - Capabilities default to the item's `agent_roles`.
  - Roadmap tasks get the `manager` role.
- Health thresholds (7 days) are a constant (`HEALTH_RULES`), not an owner setting yet.
- Moving a task straight to `done` past its prerequisites is still allowed for managers (unchanged); only starting is refused.

### Next
- DEV-142: project detail v2, templates and practice projects.
- Let a Task Desk run started from a generated task pre-select that task.

## 2026-12-10: DEV-132 catalog-driven proposal builder (proposal options)

**Branch:** `claude/dev-132-proposal-builder`, from `claude/academy-practicals` (the top of the stack #41 → #43 → #44 → #46 → #47; not merged or deployed). Fixtures and synthetic data only. No provider was called and nothing was sent, signed or charged. Payment flags are unchanged. **No price was invented**: every line price comes from an owner-approved catalog version. Plain-language guide: [proposal-options.md](proposal-options.md).

### Done
- **Migration 0020** (`0020_proposal_options.sql` + `.down.sql`, additive): `proposal_versions` gains:
  - `options` (jsonb, 1 to 3 server-priced options, or null);
  - `accepted_option` (a check requires it to be in `options` and the status to be `accepted`);
  - `price_confirmations` (the owner's per-line confirmations).
  The approvals kind list is unchanged (proposals keep the `proposal` kind). The down file drops the three columns and their checks.
- **Builder** (`server/ops/proposals.ts`):
  - A line names a catalog version (or a diagnostic recommendation that names a catalog service), a quantity and an optional price point (`min`/`max` of the approved range). Nothing else.
  - Lines are refused with 422 when the item:
    - is not `client_service`;
    - is not usable (`isUsable`);
    - is unpriced;
    - is priced by `pct_ad_spend`;
    - is in another currency;
    - is a duplicate in the same option;
    - comes from an excluded or foreign recommendation.
  - Totals and installments are computed per option with `priceProposal`. Each line snapshots the version id, number and content hash, the code, the unit and its catalog prerequisites. The content hash covers all of it.
- **Gates:** submit (and again at approval) is blocked (409) by:
  - an unresolved diagnostic blocker (the engagement's latest non-superseded diagnostic, else the client's approved one);
  - a prerequisite missing from the same option;
  - a zero option total.
- **Approval:** owner plus step-up, as before. Every line's price is re-checked against the catalog. A price the catalog no longer approves → 409 `unapproved_price` (denial audited) unless the owner sends `confirmPriceLines` for each such line. The confirmations are stored with the owner and time, and audited.
- **Acceptance:**
  - Options versions need `option`. A missing or unknown option → 422, and so does an option on a version without options.
  - `accepted_hash = hash({proposal: content_hash, option})`. `total_minor` becomes the picked total.
  - The agreement hash uses the accepted hash, which for legacy versions equals the content hash, so legacy hashes are unchanged.
  - The billing schedule is built only from the picked option, after re-checking its hash.
- **API:**
  - `GET /api/engagements/:id/proposal-builder`
  - `POST /api/engagements/:id/proposal-options/preview`
  - `POST /api/engagements/:id/proposal-options` (zod `.strict()`: a sent price or total is a 400)
  - `option` on `record-acceptance` and portal accept
  - `confirmPriceLines` on approval decide
  - `GET …/commercial` adds live `price_flags` for open options versions
- **UI:**
  - The proposal panel has a builder: add or remove options (up to 3) and catalog or recommended lines, set quantity and price point, "Reprice on the server", and save.
  - Unusable services are listed with an **unapproved** badge and the reason; blockers and gate problems are shown before saving.
  - Each options version can be expanded, with flagged lines. "Record acceptance" is offered per option.
  - The owner's approval queue asks for per-line confirmation when the server reports `unapproved_price`.
  - In the portal, each option shows its lines, total and payments, and the client picks one with a radio group.

### Evidence
- **confirmed:**
  - `tests/ops/proposal-options.test.ts` (10 tests) covers: no-options parity, per-option server totals, forged prices and totals refused with nothing stored, refused items, zero total and missing prerequisite, blocker plus recommendations, staff and managers 403 on approval, other client and other organization isolation, 422 for unknown options, the hash covering the option, agreement and schedule from the picked option, unapproved-price refusal and confirmation, and 0020 rollback and re-apply.
  - Browser: "client portal shows proposal options with server totals; the client picks one to accept (phone and desktop)", axe-clean.
  - Full suite: 34 files, 451 tests, all passing, browser included. `tsc -b`, `tsc -p tsconfig.server.json`, `lint` (no errors), `build` and `build:ops` all pass.
- **unverified:** any live provider (none was used).

### Deviations and notes
- The brief names M-0018; it is **0020** here, because 0018 and 0019 are taken and 0021 is reserved for another agent.
- "Unapproved catalog price" in practice means a price that **stopped** being approved after the proposal was built (a newer version was approved, or the item was retired or changed). Lines can only be built from approved, priced, usable versions, so an unapproved price can never enter a new proposal.
- A range price is chosen by price point (`min`/`max`), never by an amount from the browser.
- The submit gates apply to options versions only. Free-form versions behave exactly as before.
- One payment plan per version, applied to each option.

### Next
- DEV-140: generate the draft plan from the accepted option's services.
- Per-option payment plans and setup/recurring/third-party fee fields (spec 12 §7) if the owner wants them.

## 2026-12-10: Task Desk (the Automation Field Guide on the Service Catalog)

**Branch:** `claude/task-desk`, from `claude/catalog-foundations` (draft PR #44, stacked on #43 and #41; not merged or deployed). Fixtures and synthetic data only. No provider was called and nothing was spent or sent. **No price, cost or time was invented**: all 137 workflows import with them blank. Plain-language guide: [task-desk.md](task-desk.md).

### Done
- **Migration 0018** (`0018_task_desk.sql` + `.down.sql`, additive):
  - `catalog_items` gains `audience` (`client_service` default, or `internal_build`), `department`, `group_name` and `source_id` (unique per organization when set; FG-###).
  - `catalog_item_versions` gains the "how to perform it" fields. They are optional and empty by default, and they stay out of the content hash while empty, so versions approved before 0018 keep their hash. The fields: applicability, required information, prerequisites, manual instructions, AI instructions, providers (name, website/docs URL, API availability, auth, limitations, `verified` false), approval/completion-evidence/training requirements, known gaps, implementation status, verification status, source classification and the agent action class.
  - `workflow_runs`: org, item and exact version, audience, client (null only for internal builds), project, **task** (FK to `ops.tasks`), mode, assignee, status (`requested/awaiting_approval/in_progress/needs_review/done/cancelled/blocked`), `authorization_result` (the gate's decision), approval, evidence, idempotency key (unique per org), created by and timestamps. A task carries at most one open run.
  - `tasks.origin` gains `workflow`. The approvals kind check is #44's list plus `workflow_run`. The down file drops the runs and their approvals, turns `workflow` tasks into `manual` ones (the tasks and their evidence stay), and restores #44's lists.
- **Import:**
  - `ops/catalog/field-guide-v1.json` (137 rows) is generated by `scripts/field-guide-to-catalog.mjs` (`--check` verifies it) from `docs/crm/field-guide/*.json`, copied from `claude/new-session-y02hvu`.
  - `POST /api/task-desk/import-field-guide` (owner only) wraps the existing catalog import: dry run, then apply (step-up, drafts only, source `owner_catalog`, source ref `field-guide v1 FG-###`).
  - The catalog importer now takes `audience`, `department`, `groupName` and `sourceId`. For rows with a `sourceId`, a changed source retires the item's *imported* open draft and adds a new draft version; an unchanged source does nothing. A staff-edited draft is never replaced.
- **`usableInProposal`** also requires `audience = 'client_service'`.
- **Runs** (`server/ops/taskdesk.ts`). Every mode creates, or links (`taskId`), exactly one `ops.tasks` row in the chosen project, with evidence required:
  - `owner_manual`: owner only; a draft version is allowed.
  - `human_delegate`: owner or manager; needs an approved version; `authorizeExecution` checks the person.
  - `ai_agent`: needs an approved version and the agent on the project; then `authorizeExecution` with the version's action class (default `draft`):
    - `denied` → 409 with the reasons, and nothing is created;
    - `needs_approval` → `awaiting_approval` plus a hash-bound `workflow_run` approval;
    - `allowed` → `in_progress`, the task is assigned to the agent, and usage is recorded against the grant.
  - The agent's work still goes only through `agentGate`/`runAgentTask`.
  - `approvals.decide` handles `workflow_run`. It re-checks the hash, the version and the gate. Approve → the run and the task go to in progress; reject → both are cancelled. This answers #44's open question 2.
  - Evidence goes onto the run and the task. Completion needs a note or file reference and moves the task through `moveTaskIn` (extracted from `moveTask`): done for an owner or manager, in review for the assignee. Cancel cancels the task too. Replaying an idempotency key returns the same run.
- **API** (zod `.strict()`; clients refused; staff scoped by the project's company): `GET /api/task-desk`, `GET /api/task-desk/:code`, `POST /api/task-desk/:code/runs`, `GET /api/workflow-runs/:id`, `POST /api/workflow-runs/:id/{evidence,complete,cancel}`, `GET /api/projects/:id/workflow-runs`.
- **UI** (`ops-app/src/taskdesk.tsx`, `taskdesk.css`; "Task Desk" under **Deliver** in the nav):
  - Departments as collapsible groups, a search box, and filter chips (including "Made by Marq build").
  - A workflow sheet with every field, the eight-answer "How to do this" guide ("Draft, not reviewed" until approved), providers as plain `rel=noopener` links, and outlined draft/unverified chips.
  - Do it myself / Delegate / Assign to agent, with the gate's answer shown in plain words.
  - The owner's Import panel (dry run → apply).
  - "Workflow runs" on the project page and "Run a workflow" on the client record.

### Evidence
- **confirmed:** `tests/ops/taskdesk.test.ts` (17 tests). It covers:
  - The dry run of 137 makes no catalog writes. Apply creates 137 drafts, FG-001…FG-137 once each, with prices, costs and times null and nothing approved. The apply replays; a re-import is all unchanged; a changed row makes version 2 (v1 retired).
  - Internal builds are not usable in a proposal even when approved.
  - Runs in each mode:
    - owner manual on a draft;
    - delegate refused on a draft, then the assignee → review and the manager → done;
    - agent denied with no grant (no rows created), `every_action` → approval (manager refused, stale hash refused, approve → in progress, reject → cancelled, revoked grant → invalidated), and `post_review` within budget allowed, over budget denied.
  - One task per run; evidence required; linked tasks; idempotent replay; staff out of scope get 404; clients get 403; audit rows; migration down → up.
- **confirmed:** the browser test's new Task Desk path, with a new manager account at 390×844 and 1366×900: search, the filter chip, opening FG-003, "Do it myself" on a fixture project, axe clean at each step. The nav expectations now include Task Desk.
- **confirmed:** `tsc -b`, server `tsc`, lint, `build`, `build:ops`; the full suite passes (31 files, 406 tests, browser excluded); the browser test passes alone (21 tests).
- **confirmed:** `catalog.test.ts` rollback assertions now use `toContain` (the established pattern), because 0018 rolls back with 0017.

### Not verified
- No provider, API or vendor in the field guide was checked; every provider is `verified: false`.
- No workflow is approved. The owner approves each one before it can be delegated or given to an agent.
- The UI was checked by the one browser path only.

### Decisions to note
- A task needs a project and a company (`ops.tasks`), so an internal-build run needs an **internal project** (for example the owner's own company); the run itself carries no client. There is no "internal project" flag yet.
- A manager's "Do it myself" is a `human_delegate` run assigned to themselves, because `owner_manual` is owner only.
- The column is `authorization_result` (`authorization` is reserved in SQL); the API returns it as `authorization`.
- API availability adds `internal` for "Internal MBM workflow to build or verify". "API-assisted with owner approval" is `partial` with `requiresOwnerApproval: true`.

### Next
- Scaling Map integration (`server/ops/scalingmap.ts` is in PR #42 on main, not on this base): read run and implementation status from these rows.
- An "internal project" marker; a form-based version editor for prices, costs and times; agent-drafted guides (D-32); D-38 and D-39 before any grant for the affected workflows.

## 2026-12-10: Academy practicals (certification by demonstrated execution)

**Branch:** `claude/academy-practicals`, cut from `claude/catalog-foundations` (draft PR #44; not merged or deployed). Fixtures and synthetic data only (owner decisions D-30 option A, D-31, D-39; spec 12 §8–§9).

### Done
- **Migration 0019** (`0019_academy_practicals.sql` + `.down.sql`; 0018 is left to the sibling task desk branch and is not needed):
  - `academy_practicals`: versioned exam per capability or catalog item code (scenario, evidence checklist, pass criteria, `max_attempts` 3 per `window_days` 90, `certification_months` 12), draft until the owner approves its content hash (new approval kind `academy_practical`).
  - `academy_practical_attempts`: agent, practical, SOP version, practice client/project/task (a trigger refuses non-`is_demo` clients), run, evidence, automatic checks, per-criterion human verdicts, verifier, score, result, timestamps.
  - `agent_capabilities` gains `practical_attempt_id`, `certified_at`, `expires_at`; `agent_identities` gains a `profile` jsonb.
- **Certification rule** (`certification()` in `academy.ts`, used by `agentGate` and `authorizeExecution`): active + current approved SOP + accepted passing evaluation + passed human-verified practical in a practice client + owner approval + not expired. Fails closed. Owner approval (`applyCapabilityDecision`) refuses without a verified practical and records the expiry. A new SOP, a failed evaluation or a failed practical suspends.
- **Practice environment** (`server/ops/practice.ts`): every outbox job for a practice client is dead-lettered and audited before any provider call (`jobs.ts`); the pay page is `unavailable` for one (`pay.ts`); `authorizeExecution` denies external classes when the request names a practice client; `agentGate` refuses practice runs unless providers are fixtures; practice runs never charge the budget or ledger; analytics (`agentQuality`) and the overview's blocked list exclude practice data. `ensurePracticeProject` creates the synthetic practice client, engagement and project once.
- **API** (owner/manager, zod `.strict()`): `GET/POST /api/academy/practicals`, `POST /api/academy/practicals/:id/approve`, `POST /api/academy/practicals/:id/attempts`, `GET /api/academy/attempts/:id`, `POST …/:id/run`, `POST …/:id/evidence`, `POST …/:id/verify`, `GET /api/academy/agents/:id/readiness`, `PATCH /api/academy/agents/:id/profile`; `practicalAttemptId` on capability requests; `clientId` on `/api/execution/authorize`.
- **UI** (Team → Agents): Readiness checklist per agent, a Practicals list with Start attempt, and an attempt view with the evidence checklist and the verifier form.
- **Docs:** `docs/crm/academy-certification.md`; rows in `permissions.md`; `execution-model.md` gate step 5.

### Evidence
- **confirmed:** `tests/ops/academy-practicals.test.ts` (13 tests): evaluation alone cannot certify; non-demo attempts refused (code and trigger); provider send, signature, checkout, pay page and external `authorizeExecution` blocked for a practice client; analytics exclusion; every criterion must be verified, self-verification refused when another verifier exists; attempt limit per window; expiry, failed re-check and a new SOP each make `authorizeExecution` deny; catalog-item practical required; hash-bound practical approval; staff/client refusals; audit rows; migration down then up.
- **confirmed:** `academy.test.ts` and `execution.test.ts` now certify through a verified practical (`tests/ops/practical-fixture.ts`); the rule was not weakened. `catalog.test.ts` rollback assertions use `toContain`.
- **confirmed:** `tsc -b`, server `tsc`, lint, `build`, `build:ops`; full suite (browser excluded) and the browser test alone pass.

### Open
- Practice runs need the fixture agent model (D-30: practice never calls a live model); certifying against a real model needs an owner decision.
- The coordinator merges the approvals kind list with 0018's `workflow_run`.

## 2026-12-10: N-02 connector approvals and the durable authorization store (FG-109)

**Branch:** `claude/connector-approvals`, cut from `claude/client-connectors` (draft PR #45, on #44). Migration **`0021_connector_approvals`** (+ `.down.sql`). 0018 and 0019 are on sibling branches and 0020 is reserved, so the runner skips those gaps. Fixtures and synthetic data only: there were no live providers, accounts, credentials, spend or campaigns. Not merged or deployed.

### Done
- **Durable, single-use authorization store** (`ops.connector_action_authorizations`, `server/ops/connectors/authorizations.ts`). It replaces the in-process token map.
  - Each row holds: organization, client, installation, connector, method, action class, who acts, provider account, audience or target, `budget_minor`, content, a sha-256 `payload_hash`, approval id and expiry, grant, gate decision, `token_hash` (sha-256; the raw token is never stored), `expires_at`, `consumed_at` and `completed_at`.
  - A token is consumed with an atomic `update … where consumed_at is null and expires_at > now() returning`. It is safe across processes. It is released after a failed call so that a retry can reuse it, as before.
- **N-02 approval kinds** `ad_change`, `publish` and `dns_change`, decided in `approvals.ts`.
  - `authorizeConnectorAction` now takes the guarded `method` and its `input`, and computes the payload with the same guard rule the adapter enforces: account, audience or target, budget ceiling, and content (DNS diff read back through the new `site.getDnsProposal`).
  - External classes (and `every_action` / `above_threshold` grants) open an owner approval bound to the payload hash, who acts, and the approval expiry (default 24 hours, at most 7 days).
  - `issueConnectorAuthorization` (server-side only) issues one token after approval. It re-checks the gate, the approval and the hash. The token lasts at most 15 minutes and never outlives the approval.
  - The guard refuses any call whose payload hash differs.
  - Successful spend is written to `execution_usage` against the grant.
- **Per-client credentials** (`ops.installation_credentials`, `connectors/credentials.ts`): token blobs are sealed with `sealSecret` under `OPS_GOOGLE_TOKEN_KEY` and row-bound AAD. Rows hold scopes, expiry and `revoked_at`, and revoking erases the value. The store and open helpers have no endpoint and are unused live.
- **API** (owner/manager, strict zod; clients and staff never):
  - `POST` and `GET /api/module-installations/:id/connector-actions`;
  - `GET /api/connector-authorizations/:id`;
  - `GET /api/module-installations/:id/credentials`;
  - `POST /api/module-installations/:id/credentials/revoke`.

  No route performs an action or returns a token.
- **Migration 0021:** the approvals kind check is the union of 0017's list, `workflow_run` (0018), `academy_practical` (0019) and the three new kinds. The down migration restores the 0019 list.
- **Docs:** `connector-framework.md`, `execution-model.md`, and `permissions.md` rows.

### Evidence
- **confirmed:** `tests/ops/connector-approvals.test.ts` (9 tests) covers:
  - the full request → approve → issue → consume flow;
  - single use across two app instances sharing one database, where 10 concurrent consumes give exactly 1 success;
  - a changed budget (lower or higher), audience, account, settings, post text or DNS diff is refused;
  - a tampered row is invalidated;
  - a rejected action gets no token;
  - an expired approval (before the decision and before issue) and an expired token are refused;
  - step-up is required;
  - manager, staff and client cannot approve;
  - grant policy: over budget is denied, `above_threshold` needs approval, usage is recorded, a suspended subject is denied at issue;
  - per-client and per-organization isolation;
  - credentials are sealed and row-bound, never appear in responses, audit rows or logs, and revoke works;
  - rollback and re-apply;
  - the kind list contains every kind.
- **confirmed:** `tests/ops/connectors.test.ts` was moved onto the approval flow, and forged, altered, other-installation, expired and reused tokens are still refused. `catalog.test.ts` rollback assertions now use `toContain`. Full suite: 33 files, 427 tests passed. `tsc -b`, `tsc -p tsconfig.server.json`, lint (no new warnings), `build` and `build:ops` all pass.

### Open
- An OAuth connect flow that writes `installation_credentials`, and live adapters that read it.
- A Task Desk executor that requests, waits for approval, issues and uses tokens.
- A UI for connector approvals beyond the generic queue.

## 2026-12-10: Client-delivery connector framework (interfaces + fixtures)

**Branch:** `claude/client-connectors`, cut from `claude/catalog-foundations` (draft PR #44). There is **no migration**. Fixtures only: there were no live calls, accounts, credentials or spend, and **every vendor capability is unverified**.

### Done
- **`server/ops/connectors/`** has nine capability families, each with a vendor-neutral interface, a deterministic in-memory fixture keyed by (organization, client, installation), and a live placeholder that throws `ConnectorError('not_configured')`:
  - `search`: properties, sitemaps, coverage, indexing where permitted.
  - `analytics`: properties, basic report.
  - `listings`: locations, hours and description drafts, reviews, reply drafts.
  - `ads`: accounts, campaigns, create **paused** only, spend, pause.
  - `social`: channels, draft or scheduled post, delete draft.
  - `site`: zone records, DNS change proposed as a diff, apply, Pages projects.
  - `commerce`: read-only.
  - `accounting`: read-only.
  - `voice`: agent config draft, number reference, signed call webhooks, transfer, transcripts (interface and fixture only, D-37).
- **Failure simulation:** `rate_limited` and `provider_outage` are retryable; `auth_expired` and `permission_denied` are permanent. `ConnectorError` subclasses `ProviderError`, and `withConnectorRetry` retries only retryable errors.
- **Guards** (`guardAdapter`):
  - ads create and pause need a `spend` token and `budgetMinor` within it;
  - a scheduled post needs `external_send`;
  - DNS apply needs `deploy` or `code_change`, and the fixture never applies it.
  - Tokens come only from `authorizeConnectorAction`, which calls `authorizeExecution`. They are bound to the installation, class and budget, expire after 15 minutes and are single-use. Both decisions are audited.
- **Catalog** (`connectors/catalog.ts`): 10 connectors with field-guide links, proposed credential **names**, `OPS_FLAG_CONNECTOR_<KEY>` flags (off) and `verified: false`. `seedConnectorCatalog` inserts missing rows at `fixture`, never changes existing rows, and never sets `live_ready`. Stripe, DocuSeal, Google Calendar, WhatsApp and Resend are listed as reused adapters, not duplicated.
- **`resolveConnector`** returns the fixture unless the provider mode is non-fixture, the flag is on and every credential name is set. In that case it returns the live placeholder. It never returns or logs a value.
- **API** (owner/manager, strict zod; read-only): `GET /api/connectors/catalog`, and `POST /api/module-installations/:id/connectors/:key/check`, which records `connector:<key>` through `recordTest`. `recordTest` now fails a run when a `connector:` result failed.
- **Docs:** `docs/crm/integrations/connector-framework.md` (one connector for many clients, owner setup per provider, provider table, manual alternatives); new rows in `permissions.md`.

### Evidence
- **confirmed:** `tests/ops/connectors.test.ts` (9 tests) covers:
  - each family's happy path;
  - failure mapping and retry;
  - spend, scheduled-post and DNS refusals (none, forged, wrong class, over budget, other installation, altered, used, expired) and allowed with a gate token;
  - per-client and per-organization isolation;
  - flag off, or missing credentials, gives the fixture; the live placeholder throws `not_configured`;
  - credential values never appear in responses or audits;
  - the seed is idempotent and never sets `live_ready`;
  - clients and staff are refused;
  - no spend, publish or DNS route exists.
- **unverified:** every vendor API, scope, auth model and link target (no vendor page was opened).

### Open
- Live adapters, one reviewed PR per vendor, against a sandbox.
- Sealed per-installation token storage (needs a migration). *Done in 0021, see above.*
- A seed endpoint or UI.
- A Task Desk executor that uses `authorizeConnectorAction`.
- A shared token store before the worker performs gated actions (tokens are in-process today). *Done in 0021, see above.*

## 2026-12-10: DEV-126 adaptive questionnaires

**Branch:** `claude/dev-126-adaptive-questions`, cut from `claude/dev-125-diagnostic` (draft PR #41; not merged or deployed). Fixtures and synthetic data only (spec 12 §2 and §11, brief DEV-126, owner decision D-36).

### Done
- **Migration 0016** (`0016_question_modules.sql` + `.down.sql`, the `question_modules` part of plan M-116):
  - `question_modules`: org, key, version, status `draft/approved/retired`, kind `core/situation/business_model/playbook/custom`, title, `applies_when` jsonb, `questions` jsonb, `retired_keys`, content hash, source (`system/staff/agent`), created/approved by and at; unique (org, key, version); one approved version per key.
  - `adaptive_questionnaires`: one composed, pinned question set per engagement (questions, hash, profile version, module versions, answers, draft/submitted, prefill link) and `adaptive_questionnaire_modules` (provenance with foreign keys to each module version used).
  - Approval kinds: DEV-125's list plus `question_module`; the down file deletes those approvals and restores the 0015 list.
- **Server** (`server/ops/adaptive.ts`, seed in `server/ops/adaptive-seed.ts`):
  - `assemble(profile, modules)` is pure and deterministic and uses approved versions only. It gives the universal core (all 23 dimensions), situation modules (six), business-model modules (service, product/retail, subscription, marketplace, B2B, nonprofit, local/field, online-only) and matching approved playbooks. With no playbook it adds "How your business makes money". There is no industry list: business-model tags come from the profile tags plus keyword reading of the free-text business model, industry and customer types.
  - `evaluate` runs on every save and submit. Hidden answers (`showIf`) are dropped, `requiredIf` is enforced, `exclusive` options must be chosen alone, and values are checked by type.
  - Retired keys are never asked again and can never be reused, in any module. Answers already given under them stay readable in the pinned set.
  - Module drafts are validated: key ownership, retired keys, condition references, kind fixed across versions, and playbook/custom modules need a condition.
  - Submitting creates a hash-bound approval. `decide` (kind `question_module`) re-hashes, invalidates on any mismatch, and retires the previously approved version.
  - Prefill: a submitted questionnaire fills the engagement's draft diagnostic, creating one if none is open. Answers become `assumption` findings, and four core answers are classified deterministically (no website = problem, over capacity = problem, no demand evidence = unknown, unsure licensing = specialist_needed); the rest are filed as `opportunity` "to classify and confirm". Unanswered dimensions become `unknown`. Nothing is submitted or approved.
  - `createDiagnosticIn` and `rehash` are now exported from `diagnostics.ts` so the prefill is one transaction.
- **Seed decision:** the brief says modules are owner-approved before they are sent and makes no exception for the seed. The 15 generic modules are therefore seeded as **draft** v1, per organization, on first use. Until the owner approves the core, starting a questionnaire is refused (`modules_not_approved`) and the preview lists the pending drafts. The tests approve them as a fixture.
- **API** (zod `.strict()`): `GET/POST /api/question-modules`, `GET /api/question-modules/:id`, `POST /api/question-modules/:id/submit`, `POST /api/question-modules/preview` (a profile in the body), `GET /api/clients/:id/adaptive-preview`, `GET/POST /api/engagements/:id/adaptive-questionnaires`, `GET /api/adaptive-questionnaires/:id`, `PUT …/:id/answers`, `POST …/:id/submit`, `POST …/:id/prefill-diagnostic`.
- **UI:**
  - On the client record's Diagnostic card, "Adaptive questionnaire" per engagement. It has a preview (module count, model tags, playbook or not, uncovered dimensions, pending drafts, the questions by section), a staff fill-in form (labelled controls, with fieldsets for multi-choice and yes/no; the form shows and hides questions and marks "(required)" live), Save, Submit and Prefill diagnostic.
  - On Team (owner and manager), "Question modules": versions with status and approval badges, Submit for approval, and a JSON draft editor.
- **Guest link:** unchanged. The existing guest questionnaire (`questionnaire_links`/`submissions`, the stage gate and the analysis job) is untouched, and adaptive sets are not sent by link yet.

### Evidence
- **confirmed:** `tests/ops/adaptive.test.ts` (14 tests). It covers:
  - Complete 23-dimension sets for "mobile sauna rental", a nonprofit food pantry, a B2B SaaS idea with no revenue, and a dental practice (with and without a fixture playbook).
  - Determinism; drafts never used; `requiredIf`, `showIf` and `exclusive`, with tampered hidden answers dropped; retired keys not asked, not reusable and still readable.
  - Module validation; stale and tampered hashes refused or invalidated; managers cannot decide.
  - Provenance rows; prefill creates `unknown` and `assumption` findings, with no approval requested.
  - Out-of-scope staff 404, clients 403; audit rows; migration down then up with live data.
- **confirmed:** the DEV-125 migration test now expects 0016 to roll back with it.
- **confirmed:** a new browser test (its own owner account) for the preview, the live "required if" and the Question modules list (axe clean).
- **confirmed:** `tsc -b`, server `tsc`, lint, `build`, `build:ops`; the full suite passes (28 files, 364 tests, browser excluded); the browser test passes alone (20 tests).

### Not verified
- The keyword reading of business models is a heuristic; staff can set explicit profile tags. It was checked only on the four test profiles.
- The UI was checked by the one browser path only.

### Next
- Guest adaptive links: pin the composed set on a `questionnaire_links` row and render the new question types in `portal.tsx`, with the same server evaluation.
- Agent-drafted custom modules for unknown industries (still owner-approved); playbooks (DEV-135) as packages of modules; a form-based module editor.
## 2026-12-10: Catalog, module registry and execution authorization foundations (DEV-130/160/161 schema parts)

**Branch:** `claude/catalog-foundations`, from `claude/dev-125-diagnostic` (not merged or deployed). API and tests only (no UI; DEV-131 waits for the redesign). Fixtures and synthetic data only; **no service, module, price, cost, hour or vendor capability was invented**. Every new table ships empty.

### Done
- **Migration 0017** (`0017_catalog_registry.sql` + `.down.sql`; 0016 is reserved for `question_modules` on a sibling branch):
  - `service_families`; `catalog_items` (stable code never reused, family, **phase and complexity as separate fields** (D-27), unit, active/retired) and `catalog_item_versions` (description, workflow, tools, inputs, SOP refs, agent roles, time range, dependencies by code, quality standards, acceptance criteria, outcomes, price range, cost estimate, `execution_modes`, status draft/approved/retired, content hash, approved by/at, source and source ref). One open draft and one approved version per item.
  - `automation_modules` (`available` requires a code reference; feature flag name) and `automation_module_versions` (the same shape plus capabilities, required connectors, setup checklist, consent requirements, test scenarios and an unapproved run cost model).
  - `integration_connectors`: one per provider/capability, reused by every client; `credential_ref_names` must match `^[A-Z][A-Z0-9_]*$` (names, never values); status `planned`/`fixture`/`live_ready` (default `planned`).
  - `client_module_installations` with eight states (`planned, configured, tested, approved, live, paused, failed, retired`), `installation_connectors` (bindings by connector id) and append-only `module_transitions`.
  - `execution_grants` (agent or membership; scope codes; action classes; budget cap and period; approval policy; required certification; expiry; owner approval; revocation) and `execution_usage` (per-grant usage ledger).
  - `import_batches.source` gains `catalog_items` and `automation_modules`. Approval kinds gain `question_module` (sibling 0016), `catalog_version`, `module_version` and `execution_grant`. The down file restores DEV-125's list plus `question_module`.
- **Server:**
  - `catalog.ts`: families, items, draft edits, new versions, hash-bound submit/decide, `usableInProposal` (approved and unchanged, including the item's code, family, phase, complexity and unit), `needs_owner_input` per version, and a JSON/CSV import dry run → owner apply that creates unapproved drafts only (malformed rows reported; idempotent; retired codes refused). The versioning machinery is shared with modules.
  - `modules.ts`: module registry, connectors (secret-looking values refused), installations with server-enforced transitions (`configured` needs every checklist and consent step; `tested` needs a passing test; `approved`/`live` need owner step-up; `live` also needs the module flag on, non-fixture providers and a non-fixture test, live-ready connectors, consent, and a non-practice client; pause resumes only to where it paused).
  - `execution.ts`: grants (requested by owner/manager, effective on owner approval) and the fail-closed gate `authorizeExecution` (see [execution-model.md](execution-model.md)). `academy.ts` gains `certification()`, now shared by `agentGate`. `config.ts` gains `namedFlags` (every `OPS_FLAG_*`, default off).
- **API** (zod `.strict()`; clients refused): `/api/catalog/{families,items,items/:id,items/:id/retire,items/:id/versions,versions/:id,versions/:id/submit,versions/:id/usable,import/dry-run,import/:id/apply}`; `/api/modules{,/:id,/:id/retire,/:id/versions,/import/dry-run,/import/:id/apply}`, `/api/module-versions/:id{,/submit}`; `/api/connectors{,/:id}`; `/api/clients/:id/modules`; `/api/module-installations/:id{,/checklist,/test,/transition}`; `/api/execution/{grants,grants/:id/revoke,authorize}`. Approvals go through `/api/approvals/:id/decide`.
- **Docs:** [execution-model.md](execution-model.md); rows in [permissions.md](permissions.md).

### Evidence
- **confirmed:** `tests/ops/catalog.test.ts` (12 tests) and `tests/ops/execution.test.ts` (13 tests), synthetic fixtures only.
- **confirmed:** `tsc -b`, server `tsc`, lint, `build`, `build:ops` and the full suite pass: 29 files, 375 tests (browser excluded); the browser test passes alone (19 tests).
- `tests/ops/diagnostic.test.ts` now expects 0015 to be *among* the migrations rolled back to 0014 (0017 rolls back first).

### Not verified / open
- No executor, dispatch or budget reservation calls the gate yet; `needs_approval` does not create an approval request yet.
- The eighth installation state is `retired` (spec 12 §4.2 lists seven); service phases and module families are free keys until the owner's lists arrive.

### Next
- Owner supplies the Business Scaling Task Catalog and AI Automation Catalog (OT-BRIEF-01), then dry-run → apply → approve; DEV-131 catalog UI after the redesign.

## 2026-12-10: DEV-125 business profile and universal business diagnostic v1

**Branch:** `claude/dev-125-diagnostic` (not merged or deployed). Fixtures and synthetic data only; no agent drafting yet (spec 12 §1, brief DEV-125).

### Done
- **Migration 0015** (`0015_diagnostics.sql` + `.down.sql`; the DEV-125 part of plan M-116, numbered 0015 because it is the next free number):
  - `business_profiles`: versioned per client; `industry_text` is required free text with **no enum**; optional NAICS (`^[0-9]{2,6}$`); `stage_situations` must hold at least one of the six situations; size band and source checks.
  - `diagnostics`: versioned per engagement, bound to a profile version, `draft → in_review → approved → superseded`; one open and one approved version per engagement (partial unique indexes).
  - `diagnostic_findings` (the 23 dimension keys, six kinds, four evidence labels, severity 1–3, not-applicable needs a reason, `resolved_at` only on blockers), `diagnostic_recommendations` (rationale required; a finding required unless `human_added`), `diagnostic_roadmap_items` (30/60/90).
  - Approval kind `diagnostic` added; the down file removes those approvals and restores the old kind list.
- **Server** (`server/ops/diagnostics.ts`):
  - Every profile save is a new version (stale base refused).
  - A diagnostic is drafted from the latest profile. For an idea-stage or pre-revenue profile, missing history becomes `unknown` findings, never failures.
  - Rows change only while `draft`. Submitting creates a hash-bound owner approval over the canonical JSON of the profile version and every child row. `decide` re-hashes, invalidates on any mismatch, supersedes the previous approved version, and never moves the engagement stage. A rejection returns the version to draft.
  - New version copies every row and remaps links.
  - The report is assembled from rows on each read (spec §1.3 sections, plus unknowns, specialists, not-applicable and excluded-with-why).
  - `proposalReadiness` is advisory only (D-29); nothing is blocked.
  - Audit: profile save, diagnostic create, new version, submit, approve, reject.
- **API** (zod `.strict()`, bounded): `GET/PUT /api/clients/:id/profile`; `GET/POST /api/engagements/:id/diagnostics`; `GET /api/engagements/:id/diagnostic-readiness`; `GET /api/diagnostics/:id` (with report); `POST /api/diagnostics/:id/{findings,recommendations,roadmap,submit,new-version}`; `PATCH/DELETE /api/diagnostic-{findings,recommendations,roadmap-items}/:id`. Approval goes through `/api/approvals/:id/decide` (owner + step-up).
- **UI** (`ops-app/src/diagnostic.tsx`): a Diagnostic card on the client record (profile form, per-engagement versions, findings grouped by kind with evidence labels in words, add forms, recommendations with rationale and linked findings, 30/60/90 roadmap, Submit for approval, report). A soft note "No approved diagnostic yet (advisory)" on engagements up to the proposal stage.

### Evidence
- **confirmed:** `tests/ops/diagnostic.test.ts` (12 tests): idea stage with no financial data and seeded unknowns, "mobile sauna rental" accepted, NAICS validation, rationale and finding rules (API and database), edits refused after submit and after approval, stale and tampered hashes refused, rejection, new version supersedes on approval, out-of-scope staff 404, staff and managers cannot approve, client role refused, report sections, audit rows, down then up with live data.
- **confirmed:** the browser test now saves a profile with a free-text industry and sees the advisory note on the client record (axe clean).
- **confirmed:** `tsc -b`, server `tsc`, lint, `build`, `build:ops` and the full suite pass: 27 files, 350 tests (browser excluded); the browser test passes alone (19 tests).

### Not verified
- The UI was checked by the browser test's one path only, not by hand at every viewport.
- Linking recommendations to catalog rows (DEV-130), agent drafting, adaptive questions (DEV-126) and the prefilled proposal builder (§7) are not built.

### Next
- DEV-126 adaptive questionnaires; DEV-130 service catalog (then `item_code` becomes a catalog reference).

## 2026-12-10: N-04 off-host backups, timed restore drill and PITR plan (FG-104, FG-105)

**Branch:** `claude/backups-restore` (from `main`; no app migration, no infrastructure, nothing scheduled).

### Work completed
- `scripts/ops-backup.sh`: an encrypted logical backup of schema `ops` plus the migration ledger.
  - It reads one exported snapshot, so the dumps and the integrity counts describe the same moment.
  - Encryption is age (public key) or openssl (passphrase). It refuses to run without one.
  - It writes a sha-256 manifest with the file, size, hash, migration level, timestamp, per-dump hashes and an integrity fingerprint.
  - Upload targets: a local directory, plus an S3-compatible upload that runs only when its variables are set.
  - Local retention with `prune --dry-run`; the newest backup is always kept.
- `scripts/ops-restore-drill.sh`: restores into an empty scratch database and prints a timed JSON report.
  - It refuses the source as target (exit 2): the same URL, the same database identity as the manifest or the live source, or any target that already has schema `ops`.
  - It verifies the archive and per-dump hashes.
  - It runs the app's `migrate:status`, or the same check in shell.
  - It compares counts of organizations, clients, engagements and approvals, ledger sums, per-table row counts and schema object counts with the manifest. Any mismatch exits 1.
- `scripts/ops-backup-stats.sql`: the shared integrity fingerprint (counts and sums only).
- Runbook [`runbooks/backup-and-restore.md`](runbooks/backup-and-restore.md): what's built, Dokploy scheduling, RPO/RTO, PITR options (WAL-G, pgBackRest, managed), the quarterly drill and the evidence to keep.
- Owner task **OT-BACKUP-01** (blocked by OT-STAGING-01). `ops/README.md` points to the runbook.

### Verified
- **confirmed:** `tests/ops/backup-restore.test.ts` (8 tests, local Postgres 16) covers:
  - a backup, restore and drill round trip with matching counts and ledger sums, checked directly in both databases;
  - the openssl mode and a wrong passphrase;
  - a tampered archive failing `verify_hash` with nothing restored;
  - manifest counts that disagree failing `integrity`;
  - refusal of the source (same URL, a respelled URL, a non-empty target);
  - refusal without encryption;
  - a retention dry run that deletes nothing;
  - no password, passphrase, age key or URL in any output, log or manifest.
- The synthetic restore took about 1 to 2 s locally. That's tiny data, not an RTO.

### Not verified
- Dokploy scheduling, alerting and built-in backups; the S3 and R2 upload; R2 lifecycle rules; every PITR tool claim. There's no instance, bucket or account.
- In CI, the tests need `psql` on the runner (pg_dump and pg_restore come from the existing docker-exec wrappers). The age path is used only where `age` is installed; otherwise the round trip uses openssl.

### Still open
- The owner dashboard counts on `claude/new-session-y02hvu` (not on `main`) need OT-BACKUP-01 added when the two branches meet: Total +1, Remaining +1, Blocked +1.
- Storage-bucket files (FG-104's "sample assets") are not covered by these scripts.

## 2026-12-10: DEV-062 + FG-133 — team person page, onboarding checklist and access removal

**Branch:** `claude/dev-062-team-person` (from `main`). Not merged, not deployed. No migration. Synthetic data only; no invitation or email is sent and every sending flag stays off.

### Work completed
- **Person page** (Team → person, `/app/team/person/<id>`, `GET /api/team/people/:id`): role, status, company grants, open assigned tasks, tasks flagged at access removal, the last 25 audit events by or about the person, and the onboarding checklist. Owner and manager see every internal person; only the owner sees audit details. Staff see only their own page (others answer 404, the denial is audited). Clients are refused. Team member names now link to the page, and staff get a "Your person page" card.
- **Onboarding checklist** from FG-133's steps: access granted (active, and a company grant for staff), authenticator enrolled (an `aal2` sign-in or the MFA-gated invitation claim), role SOPs read (manual tick, with a link to the Academy), first task assigned. Only the manual tick is stored (`memberships.onboarding.sops_read`). Each tick or untick is audited as `team.checklist.tick`.
- **Access removal** (`POST /api/team/people/:id/remove-access`, owner with step-up), in one transaction: suspend the membership; revoke every company grant; end every session; revoke the person's open invitations; reassign open tasks to a chosen active person, or leave them unassigned and flagged. The flag is a `task.unassigned_on_removal` audit row and clears when someone is assigned. The evidence is a `membership.access_removed` audit row with counts. Retrying changes nothing (`changed: false`). Self-removal is refused. Owner rows are locked, so the last active owner can never be removed, even in a race.
- The Team overview lists flagged tasks. Docs: `permissions.md` rows.

### Verified (confirmed)
- `tests/ops/team-person.test.ts` (6 tests) covers:
  - visibility for each role, and per-org isolation;
  - computing the checklist, and auditing the ticks;
  - refusal for a manager, for staff, for a client, for the owner without step-up, and for self-removal;
  - the two-owner race, which leaves one owner;
  - rollback when the removal fails part-way (an injected trigger);
  - grants, sessions and tasks revoked or moved;
  - immediate 401 on old sessions and 403 `suspended` after a fresh sign-in;
  - removal from the assignee picker, idempotent retries, the audit evidence, and flagged tasks.
- One browser test, at phone and desktop sizes, with axe: the person page, the manual tick, and the confirm dialog (disabled until acknowledged; Cancel changes nothing). The test then removes access and checks the flagged-task views.
- `tsc -b`, the server `tsc`, lint, `build`, `build:ops` and the full suite all pass: 28 files, 364 tests, browser included.

### Not done / open
- The existing Team "Offboard" button (terminal `offboarded` status) is unchanged. It is separate from the new reversible removal.
- MFA comes from ops' own sign-in records. The IdP has no admin factor query here.
- No roster filters and no role-change UI on the person page. That part of DEV-062 remains.
- Revoking sessions ends the user's sessions in every organization, because sessions are per user (as before).

## 2026-12-10: DEV-040 Billing tab v1

**Branch:** `claude/dev-040-billing-tab` (from `claude/dev-013-reconciliation`, draft PR #51). Synthetic and fixture data only: no live Stripe call, no payment and no refund was made. Payment flags stay off by default. No migration.

### Done

- **Server** (`server/ops/billing.ts`, routes in `server/ops/app.ts`):
  - `GET /api/billing`: balances by engagement (per currency and mode), where paid, refunded, disputes and net are ledger sums; scheduled and outstanding come from the stored installment amounts.
  - Each installment shows its state, `refunded_minor`, its refunds (`billing_refunds`) and disputes (`billing_disputes`), the latest pay link's status (none, issued, opened, expired or revoked) and the checkout status. The checkout reference itself is not sent to the browser.
  - The payments mode (`live`, `test`, `fixture` or `off`, plus paused) drives the test/live badge.
  - History (owner only): the signed provider events applied to installments.
  - The reconciliation queue is #51's `GET /api/billing/reconciliation`, and resolving an item uses #51's resolve route.
- **Owner-only actions** (fresh step-up; denials audited):
  - `POST /api/billing/installments/:id/pay-link/rotate` and `…/revoke` call the existing `issuePayLink` and `revokePayLink`, which audit `pay_link.issued` and `pay_link.revoked`.
  - `POST /api/billing/export` with `{ view: "ledger" | "installments" }` returns `text/csv` (JSON `{ filename, csv }` when the caller accepts JSON, as the UI does, so a stale step-up goes through its dialog). Amounts are integers of minor units plus a `currency` column. Text cells starting with `=`, `+`, `-`, `@`, tab or CR get a leading apostrophe, then RFC 4180 quoting. Every export is audited (`billing.export`, with view and row count).
  - All bodies are strict and carry no amount. There is no "mark paid" and no refund route.
- **Permissions (D-11):** owner everything; manager read-only balances and payment states (no history, no export, no actions: 403); staff and clients 403.
- **UI** (`ops-app/src/billing.tsx`): a Billing section in the Business group, for owner and manager only (D-35 A), hidden from staff. It has the mode badge, balances, payments with Rotate and Revoke (owner), the queue with Resolve (owner, with a note), history (owner) and the two CSV exports (owner). There is no mark-paid or refund button; the page says refunds are made in the Stripe Dashboard.

### Evidence

- **confirmed:**
  - `tests/ops/billing-tab.test.ts` (12 tests):
    - balances equal the ledger sums;
    - installments show refunds and disputes;
    - the queue lists open items;
    - the owner resolves an item, and it is audited;
    - rotate and revoke are audited;
    - the manager is read-only: actions and export are 403, and the denials are audited;
    - staff and client 403;
    - CSV escaping, as a unit test and through the export;
    - the export is audited;
    - no amount is accepted (400);
    - no mark-paid or refund route (404 on 14 plausible routes and a PATCH);
    - per-organization isolation.
  - `tests/ops/browser.test.ts`:
    - a new owner at desktop and phone, axe-clean;
    - resolve, revoke and rotate through the UI, all audited;
    - no money buttons;
    - the owner nav now has seven sections, and staff nav omits Billing (a direct link is denied).
  - `tsc -b`, the server `tsc`, lint, `build` and `build:ops` pass. The full suite passes: 391 tests, including the browser test.
- **unverified:** real Stripe data in the tab (staging, OT-STRIPE-01).

### Outstanding

- The engagement record's existing pay-link route (`POST /api/installments/:id/pay-link`, and revoke) still allows managers, as before. Under D-11 the owner may want that narrowed to owner-only; not changed here so the existing record flow and tests are unchanged.
- Dispute and Stripe fees are still not modelled (see DEV-013). Installment lists are capped at 500 rows and history at 200, with no paging yet.

## 2026-12-10: DEV-013 reconciliation, disputes and partial refunds (FG-079)

**Branch:** `claude/dev-013-reconciliation` (from `main`). Fixture providers only: no live Stripe call, no payment and no refund was made. Every payment flag stays off by default.

### Done

- **Migration 0022** (renumbered from 0023 at merge so the chain is sequential; 0011 stays unused):
  - `billing_installments.refunded_minor`;
  - `billing_refunds` (one row per `re_…`) and `billing_disputes` (one row per `dp_…`);
  - ledger kinds `dispute_hold` and `dispute_release`, and `ledger_entries` made append-only (update, delete and truncate refused, like `audit_events`);
  - `reconciliation_runs` and `reconciliation_items` (one open item per mismatch).
  - The approvals kind check and the installment status list are unchanged.
- **Disputes** (`server/ops/reconciliation.ts`):
  - `charge.dispute.created` writes a hold (negative) and marks the installment `disputed`.
  - `charge.dispute.closed`: won → the hold is released and the installment returns to `paid`; lost → hold released plus the final `dispute` debit.
  - Closed-before-created writes the same entries, and the late `created` is stale.
  - Inquiries (`warning_*`) move no money.
- **Refunds:**
  - `charge.refunded` (cumulative `amount_refunded`) and `refund.created/updated/failed` set `refunded_minor` under the installment's row lock.
  - A partial refund keeps `paid` and records "partially refunded (x of y)"; a full refund marks `refunded`.
  - The same refund announced by both events counts once. A refund that fails after counting is reversed with a new entry.
- **Async payments:**
  - `checkout.session.completed` with `payment_status=unpaid` keeps the installment open (the pay page shows "processing").
  - `async_payment_succeeded` pays it once.
  - `async_payment_failed` marks it `failed`, so it can be paid again.
- **Reconciliation:**
  - Read-only `listCharges` and `listDisputes` on the Stripe adapter (GET with pagination); the fixture adapter lists `state.charges`/`state.disputes`.
  - A run compares each charge's net (amount − refunds − open or lost disputes) with the ledger per installment, and opens items: unmatched charge, missing ledger payment, amount mismatch, refund mismatch, or payment missing at Stripe.
  - Unmatched money webhooks also open items.
- **Who runs it:**
  - The owner runs it on demand (`POST /api/billing/reconciliation/run`, step-up).
  - The existing worker queues one per day only when the new `OPS_FLAG_RECONCILIATION` is on (default off). No new scheduler was added.
- **Queue and resolution:**
  - Owner and manager view the queue (`GET /api/billing/reconciliation`).
  - Only the owner resolves an item, with a note (step-up, audited). Resolving changes no money.
  - There is no "mark paid" and no refund route.

### Evidence

- **confirmed:**
  - `tests/ops/reconciliation.test.ts` (21 tests):
    - dispute created, won and lost;
    - out of order, for both won and lost;
    - an inquiry;
    - partial, full and failed refunds with no double count;
    - async success and failure;
    - forged signatures refused;
    - duplicate replays write nothing;
    - a fixture month where the ledger sum equals Stripe's (320 000), and the mismatch items;
    - D-11: manager read-only; staff and client 403;
    - resolution audited and done once;
    - per-organization isolation;
    - the job is gated by the flag;
    - the ledger is append-only;
    - 0022 rolls back and re-applies;
    - the Stripe list calls are GET-only.
  - `tsc -b`, the server `tsc`, lint, `build` and `build:ops` pass. The full suite passes: 378 tests. The browser test was rerun alone after the shared port 3197 was busy.
- **unverified:** the real Stripe payloads and list calls (no network or account here), and live dispute and refund timing. These are verified on staging under OT-STRIPE-01.

### Outstanding

- Not modelled: dispute fees and Stripe processing fees (`provider_fee`).
- A payment near a period edge can show as "missing at Stripe" until the next run covers it.
- DEV-040 (the Billing tab) is not built: there is no UI for the queue yet; the API is ready for it.
- OT-STRIPE-01 lists the extra webhook events, the read permissions and the new flag.

## 2026-12-10: Appointment reminders (field guide N-07, FG-065)

**Branch:** `claude/appointment-reminders` (from `main`). **No migration.** Nothing is sent: both new flags are off by default, and only fixtures and synthetic people were used.

### Work completed
- **`server/ops/reminders.ts`.**
  - **Scheduling.** Booking a call queues two outbox jobs (`appointment.reminder`), 24 h and 2 h before the start (`REMINDER_OFFSETS_MINUTES`). Each dedupe key is the appointment id, the start and the offset. An offset that has already passed is not scheduled.
  - **Changes.** These withdraw the pending reminder jobs, and any reminder message not yet sent:
    - a cancel;
    - a reschedule (the old appointment is cancelled);
    - an outcome (attended or no-show);
    - a failed reservation;
    - a cancel or move in Google Calendar.

    A move also schedules fresh reminders for the new time.
  - **Send time.** The job re-checks, in order:
    1. the meeting is still confirmed at the same start;
    2. it is not past due (at most 60 minutes late, and never after the start);
    3. `OPS_FLAG_REMINDERS` and `OPS_FLAG_EMAIL` are on;
    4. the client is not a practice (`is_demo`) client;
    5. the contact has an email and is not suppressed for email.

    The outcome is written on the job (`skipped_flag_off`, `skipped_no_consent`, `skipped_demo`, `skipped_stale`, `skipped_late`, `skipped_no_contact`, `drafted`, `queued`) and audited.
  - **Content.** Reminders use the fixed script (`renderReminder`) only; there is no free-form input.
- **D-15.** By default a reminder is a **draft** that waits for approval. `OPS_FLAG_REMINDERS_AUTO` lets the fixed script queue itself with a system approval bound to its hash. That flag is refused on staging.
- **Last check before sending.** The delivery job re-checks the meeting right before the provider call. A reminder approved late, or one whose meeting moved, is withdrawn instead of sent.
- **Client record.** The Meetings table shows each meeting's reminders and what became of them (read-only).
- **Owner tasks.** The two flags are documented under OT-CAL-01.

### Verified
- **confirmed:** `tests/ops/reminders.test.ts` (13 tests, fake clock) covers:
  - booking;
  - reschedule (the old reminders never fire);
  - a Google move;
  - cancel and no-show;
  - flags off;
  - no consent;
  - `is_demo`;
  - idempotency (run twice, sent once);
  - D-15 drafts;
  - a late reschedule;
  - per-organization isolation;
  - fixed-script-only content.
- **confirmed:** the full suite passes (370 tests), as do `tsc -b`, the server `tsc`, lint, `build` and `build:ops`.

### Still open
- **WhatsApp reminders** are not built. They need a Meta-approved utility template, and a guard so the quiet-hours deferral can't push a reminder past the start.
- **Email only.** Reminders go out by email only. A contact with no email is recorded `skipped_no_contact`.

## 2026-12-10: DEV-120 Scaling Map v1

**Branch:** `claude/dev-120-scaling-map` (from `main@361f10a`). No migration, no flag, no provider call. Not merged or deployed.

### Work completed
- `server/ops/scalingmap.ts`, read-only, from existing tables only:
  - `GET /api/scaling-map` (company map): open engagements per phase and stage (practice data excluded unless `?demo=true`); bottlenecks with the lifecycle engine's own blocker text (`lifecycle.blockers`), oldest first, with age in days; pending approvals by kind (`approvals.pendingApprovals` for owners and managers); integrations that are not live (name, state, the controlling flag name; never a value); planned capabilities listed separately.
  - `GET /api/clients/:id/scaling-map` (client map, `assertClientAccess`): current stage and phase; each engagement's journey across the six phases (done, current, upcoming); blockers; six gates from real records; plan milestones with their `depends_on` and tasks with `task_dependencies`; pending approvals for the company.
  - Every item is marked `data: 'live'` with a `source`, or `data: 'planned'` (diagnostic DEV-125, Service Catalog DEV-130, modules DEV-160/161, agents DEV-150, KPIs DEV-060, Explain DEV-121).
- UI: **Scaling Map** under Today (`ops-app/src/scalingmap.tsx`): six phase cards with a stage breakdown, a **List view** table toggle, bottlenecks, approvals, integrations not live, an outlined "Planned" badge (`.b-planned`); the client map with a phase stepper whose states are written in words, gates met or not met, blockers and milestones with "depends on". A "Scaling Map" link on the client record. Built on the current tokens and components, so DEV-111 can restyle it.

### Verified (confirmed)
- `tests/ops/scalingmap.test.ts` (7 tests): counts per phase, blocker text equal to `/api/engagements/:id/blockers`, staff scoping and 404, client role 403, gates, empty organization, no secret values.
- `tests/ops/browser.test.ts`: a new manager at 390×844 and 1366×900: map, list-view toggle, client map, axe clean. Nav expectations include Scaling Map.
- `tsc -b`, server `tsc`, lint, `build`, `build:ops`; the full non-browser suite and the browser suite pass.

### Deviations from the brief
- Staff may open the company map, scoped to their own companies (the brief said 403; this session's instructions asked for scoped access).
- The client map route is `/api/clients/:id/scaling-map` (the spec names `/api/engagements/:id/scaling-map`); it covers every engagement of the company.
- Not "one query per map", and no 60-second cache: blockers are computed per open engagement by the lifecycle engine (at most 500 listed).

### Next steps
- The owner reviews the DEV-110 visuals; DEV-111 restyles this screen.
- DEV-121 adds Explain on map nodes; DEV-170 extends the map when the catalog, modules and KPIs exist.

## 2026-12-10 (evening): proposals → plans → Task Desk; billing, team, backups

| PR | What | Base | Migration | CI |
|---|---|---|---|---|
| #51 | DEV-013: disputes, partial refunds, async payments, reconciliation (append-only ledger; job off by default) | main | 0022 (was 0023) | green |
| #52 | DEV-140/141: draft plan from the accepted option; dependencies, progress, health with reasons | #50 | none | green |
| #53 | DEV-062 + FG-133: person page, onboarding checklist, owner-only access removal in one transaction | main | none | green |
| #54 | Task Desk run from a generated task (no duplicate task); D-29 five-diagnostic checkpoint (notice only, no switch) | #52 | none | green (after a test-timing fix) |
| #55 | N-04: encrypted ops backups, scratch-DB restore drill, runbook; nothing scheduled | main | none | green |
| #56 | DEV-040 Billing tab v1: balances, installments, reconciliation queue; owner-only CSV and link actions; manager read-only (D-11) | #51 | none | green |

**Fixes made during review:**
- a flaky sealed-secret tamper test (fixed on #50; the same test on main and the other branches can still flake until #50 merges);
- an async browser assertion on #54;
- the #49 token release now fails closed.

**Owner review points:**
- the #52 default roles and health thresholds;
- #53 removal suspends rather than deletes, and ends sessions in every organization;
- the #55 RPO/RTO and destination (OT-BACKUP-01);
- **D-42**: should pay-link issue and revoke on the client record become owner-only?

## 2026-12-10 (day): owner review of #38/#39; readiness policy; next roadmap batch

### Owner review applied (PRs stay drafts; nothing merged)
- **#38:** adds phone tests at 390×844 for the empty Projects page and the open More sheet. The bar sits flush at y=844, and every sheet item is visible above it.
  - 820 and 1440 are pixel-identical to main.
  - B-R10: Onboarding shows in the phone More sheet for owner and staff.
  - The portal `color-scheme` change was reverted.
- **#39:** one authoritative project-readiness policy (`server/ops/readiness.ts`) for the server, the candidate list and the onboarding gate.
  - All four requirements are needed.
  - Payment and countersign can be waived only by explicit per-requirement owner waivers (step-up, reason, audited).
  - Legacy manual-onboarding approvals fail closed.
  - Staff get 403 on create.
  - A 14-state loop proves the screen and the server agree. CI is green.
- **Conflict rule** (owner): #37/#38/#39 clash only in `PROGRESS.md` (keep every entry); #42/#38 clash in `browser.test.ts` (keep both tests).

### New draft PRs
| PR | What | Base | Migration |
|---|---|---|---|
| #48 | Appointment reminders (FG-065): 24 h and 2 h; both flags off; fixed template | main | none |
| #49 | Connector approvals (N-02, FG-109): payload-bound `ad_change`/`publish`/`dns_change`; durable single-use tokens; encrypted per-client credentials | #45 | 0021 |
| #50 | DEV-132 catalog-driven proposal options (server-priced; client picks one) | #47 | 0020 |

**Review fix on #49:** a claimed authorization is now released for retry only when the provider refused before acting. A timeout or unknown error keeps it spent (fail closed), and unit tests cover both paths.

### In progress
- DEV-140/141: plan generation, dependencies, progress and health (on #50).
- DEV-013: disputes, partial refunds and reconciliation (on main, 0022 after renumbering; job off by default).

## 2026-12-10 (overnight): Task Desk, client connectors, Academy practicals

### Draft PRs added (none merged; nothing deployed; no live provider, account or spend)
| PR | What | Base | Migration |
|---|---|---|---|
| #45 | Reusable client connector framework: fixture adapters for 9 capability families; spend, scheduled-post and DNS actions need a single-use authorization token | #44 | none |
| #46 | Task Desk: 137 field-guide workflows importable as drafts; `workflow_runs` tied to one project task; owner, delegate and agent modes all go through `authorizeExecution` | #44 | 0018 |
| #47 | Academy: certification needs a passed, human-verified practice run plus owner approval, and expires; practice clients are blocked from external actions at every layer | #46 | 0019 |

### Verified
- **confirmed:** on the combined #46 + #47 branch, the full suite including browser tests passed: 33 files, 440 tests. `tsc` (both), lint and both builds passed.
- **confirmed:** #45 passed CI (Workers Builds, image, test, ops).
- **Merge fixes on #47:** the 0019 approval-kind list keeps `workflow_run`. Task Desk runs pass the client to the gate, so practice clients are refused external actions. The Task Desk test certifies its agent through a verified practice run rather than loosening the rule.

### Open
- **Owner tasks:** OT-FG-01 (import and approve workflows), OT-ACAD-01 (first exam and certification), OT-CONN-01 (connectors, one at a time).
- **Decisions:** D-40 (whether practice runs may call the approved model) and D-41 (self-verification).
- **Not built:** live connector adapters; per-client OAuth token storage (needs a migration); a shared store for the single-use tokens; the Scaling Map follow-up showing diagnostics and workflow runs (needs #42 and the stack merged).

## 2026-12-10 (night): Scaling Map, adaptive questionnaires, catalog and execution foundations; field guide received

**Owner direction:**
- Decisions D-19 and D-25…D-37 are answered (option A, with clarifications).
- A continuous-execution directive: finish the current work, then build the **Automation Field Guide** (137 workflows) into a native Task Desk.

### Draft PRs added (none merged; nothing deployed)
| PR | What | Base | CI |
|---|---|---|---|
| #42 | DEV-120 Scaling Map v1 (existing data only) | main | green |
| #43 | DEV-126 adaptive questionnaires (migration 0016) | #41 | green |
| #44 | Service Catalog, module registry, connectors, execution grants and the `authorizeExecution` gate (migration 0017) | #43 | running |

### Other work
- **D-37 voice research** is in `docs/crm/research/voice-receptionist.md`. **Every figure is unverified**, because the network blocked the vendor sites.
- **The DEV-110 previews are published** as a private owner page (the link is in OT-DESIGN-02).
- **The field guide v1** is stored verbatim in `madebymarq-workspace/sources/field-guide/`, with a lossless parsed JSON: 137 tasks, IDs FG-001…FG-137, in 9 departments.

### Evidence
- **confirmed:** #44 was merged with #43 locally and the whole chain was tested: 389 tests, 20 browser tests, type checks, lint and both builds.
- **confirmed:** owner-task counts, by script: 33 total; 19 open, 3 decision needed, 8 blocked, 3 done.

### Not verified
Everything runs on fixtures only. No provider facts are verified.

### Next
1. Reconcile the 137 workflows with existing work (in progress).
2. Build the Task Desk on the catalog (no separate system).
3. Academy certification by demonstrated execution.

## 2026-12-10 (later): owner direction applied; Phase 0, DEV-110 and DEV-125 in draft PRs

**Branch:** `claude/new-session-y02hvu` (PR #37, docs only, not merged).

### Owner direction recorded (Dec 10, chat)
- **D-24 decided:** a left hamburger drawer replaces the bottom bar and tablet icon rail. The look is Apple-inspired in white, cream and gold. The visuals are approved from the DEV-110 previews before the redesign is built.
- **Authorized:** DEV-100, DEV-101, the DEV-110 previews, and the DEV-125 work.
- **Priority order given** (12 items). It is reconciled with the dependencies and split into parallel lanes in [07 §C.1](plan/07-task-tracker.md#c1-owner-priority-order-reconciled-with-the-real-dependencies).
- **Catalogs and the redesign brief:** these will be stored as versioned source documents in `madebymarq-workspace`. They are starting points, not limits, and no prices, costs or capabilities will be invented.
- **`madebymarq-workspace` is the coordination and handoff hub** for every session (Progress and Open Tasks). The **only** owner-task register is `ops/owner-tasks/README.md`; the workspace and the plan link to it.

### Work completed
| Item | PR | CI |
|---|---|---|
| DEV-100 phone shell repairs | #38 (draft) | green |
| DEV-101 empty states + New Project from a client | #39 (draft) | green |
| DEV-110 static previews (64 screenshots, axe 0) | #40 (draft) | green |
| DEV-125 business profile and diagnostic v1 (migration 0015) | #41 (draft) | running at the time of writing |

PR #37 corrections:
- a consolidated D-24…D-37 decision table: ID, question, options, recommendation, why, blocks, can change later;
- an owner dashboard plus a full 32-row register index in `ops/owner-tasks/README.md`, including what blocks staging, production and each integration, and short step-by-step sections for the 11 tasks that had none;
- the duplicate owner list removed from `07`;
- C-1, R-28 and ADR-18 marked decided;
- the 0015 migration recorded in `05`.

### Evidence
- **confirmed:** local full suites, type checks, lint and builds on each branch. CI is listed above.
- **confirmed:** the owner-task counts (32 total: 19 open, 3 decision needed, 7 blocked, 3 done or closed) come from a script run over the register index.

### Not verified
Everything runs on fixtures. Nothing is deployed and no integration is active.

### Next
1. DEV-126 (adaptive questionnaires) on its own branch, after DEV-125.
2. Owner: review #37–#41, approve the PR #40 visuals, answer D-25…D-37, and send the catalogs (OT-BRIEF-01).

## 2026-12-10: December 10 master brief reconciled (Business Scaling Engine)

### Done
- **Audit:** a fresh read-only audit of main at `361f10a`, after PRs #32–#36 merged, plus the four reference repositories. It is in `docs/crm/plan/11-reconciliation-2026-12-10.md` with the brief's four labels:
  - **Implemented:** lifecycle, commercial path, delivery, Academy, scheduling, WhatsApp, security.
  - **Partially implemented:** mobile shell, empty states, project creation, Billing screen, Agents screen.
  - **Planned:** diagnostic, catalogs, module registry, Scaling Map, Explain, practice projects, playbooks.
  - **Verified:** none.
- **Spec:** `12-scaling-engine-spec.md`:
  - The diagnostic.
  - Adaptive questionnaires.
  - The service catalog and automation module schemas, with prices unapproved by default.
  - The AI receptionist design.
  - The Scaling Map (phases as display groups over the twelve stages).
  - Explain and Guided Mode, the proposal options, New Project, templates and practice projects.
  - The agent workforce and dispatch.
  - Industry playbooks as optional packages.
  - The universal-industry amendment, step by step.
  - The reuse and conflict matrix.
- **Plan files updated:**
  - ADR-12…18
  - migration proposals M-115…121, with 0011 noted as never used
  - DEV-100…171 briefs, plus four added briefs (DEV-125, 126, 135, 162) and a dependency graph
  - the tracker refreshed (15 Dec 9 tasks merged, none verified)
  - risks R-25…36
  - the 24-step synthetic scenario and its negative tests
  - the unknown-industry acceptance test and the staging acceptance checklist
  - decisions D-24…37, with D-01, D-03, D-09, D-10 and D-15…17 recorded as decided
  - proposed permission rows
  - the DEV-110 preview requirements
- **Owner tasks added:** OT-REVIEW-02, OT-BRIEF-01, OT-DESIGN-02, OT-LEGAL-02, OT-WORKSPACE-02.

### Found
- **Source documents missing:** the December 10 redesign brief, the Business Scaling Task Catalog and the AI Automation Catalog are not in any repository (OT-BRIEF-01). The catalogs stay unseeded rather than invented.
- **Navigation conflict:** the brief's drawer navigation changes the design approved on Dec 10. It is held behind D-24 and previews; DEV-100 fixes the current shell first.
- **Mobile defects (confirmed by reading code):**
  - no `viewport-fit=cover`
  - a sticky, not fixed, bottom bar
  - `100vh`
  - 15px inputs (iOS zoom)
  - the More sheet without a focus trap
  - no New Project action

### Not verified
Everything. No staging or production evidence exists for any part of the CRM.

### Next
The owner reviews OT-REVIEW-02 and answers D-24…37. DEV-100 and DEV-101 are prepared as separate draft PRs for review.

## 2026-12-10: DEV-101 empty states and New Project from a client

**Branch:** `claude/dev-101-new-project` (draft PR, not merged, not deployed). This builds on project creation that already works (`POST /api/engagements/:id/project`); nothing about it is rebuilt.

### Work completed
- The shared empty state now has a title, one sentence explaining why the list is empty, and an optional next-step action. It is used on Projects, Leads, Approvals and Onboarding, and `Table` takes an optional `emptyState`.
- Projects has a **New project** button. It opens a sheet listing client engagements at onboarding or later that have no project yet. For each one, the sheet shows "Accepted proposal" and "Onboarding complete" as met or not yet, in text, not colour alone. A ready engagement gets **Create project for …**; one that isn't ready links to its client record.
- New read-only endpoint `GET /api/project-candidates`, scoped like the client record: staff see only clients they can access, and clients are refused. Creating still goes through `createProject`, which re-checks everything.

### Evidence
- **confirmed:** the lifecycle test covers:
  - the candidate appears with onboarding unmet, and creating then is refused (409);
  - granted staff see it; staff without access do not, and their create gets a 404;
  - a client role gets a 403;
  - once onboarding is complete it is `ready`;
  - once the project exists it leaves the list.
- **confirmed:** a browser test at 390×844 checks the sheet's requirement list, that a not-ready engagement has no create button, the link to the client record, axe clean, and Close.

### Review follow-up
- Staff no longer see **New project**; owner and manager do. The server rules did not change: `createProject` still uses `assertClientAccess` and its own prerequisite checks.
- `GET /api/project-candidates` now returns all four D-04 steps as read-only booleans, and `ready` is true only when all four are met:
  - `proposal_accepted`: a `proposal_versions` row with `status='accepted'`;
  - `payment_verified`: installment `sequence=1` is `paid` in `billing_installments`, joined to `billing_schedules` with matching `livemode`. Only a signed Stripe event sets `paid`. This is the same check countersign uses;
  - `countersigned`: an `agreement_versions` row with `status='countersigned'`;
  - `onboarding_complete`: `onboarding_checklists.completed_at` is set.
- `createProject` is unchanged. It still requires an accepted proposal and completed onboarding. An owner can authorize manual onboarding without the payment gate (`payment_gate`/`manual_onboarding_reason`, checklist basis `manual_authorized`), so the lifecycle does not guarantee payment and countersign before onboarding. Requiring them on the server could refuse those engagements. The UI keeps **Create** disabled until all four are met.
- Each unmet step is a link to where it is done:
  - the client record's Proposals, Payments and Agreements headings (`#proposal-`, `#payment-`, `#agreement-<engagement>`), which open the commercial panel and scroll to the heading;
  - the Onboarding page card (`#onboarding-<engagement>`).
  Met steps show "Met".
- The Projects empty state has the Projects nav icon and a "How projects work" list (the four steps, then "Create the project"). It shows one New project button. The header button appears only when there are rows. Empty and loading states no longer have dashed borders, in either stylesheet.
- **confirmed:** browser tests cover the following.
  - Not-ready (phone): four "Not yet" links with exact hrefs, Create disabled, axe clean, and the payment link opening the client record at Payments.
  - Ready (desktop), seeded by SQL: all "Met". A double-click on Create gives exactly one `ops.projects` row, and the app opens `/app/projects/<id>`.
  - Staff (tablet): no New project button, the steps list and icon are shown, there is no dashed border, and axe is clean.
- **confirmed:** the lifecycle test covers:
  - all four fields at each point;
  - granted staff seeing the same row as the manager;
  - an engagement with nothing recorded showing every step unmet and staying hidden from unscoped staff.

### Server readiness policy (review follow-up 2)
This replaces the earlier note that `createProject` only checked the proposal and onboarding: the server and the UI now apply one policy.
- `server/ops/readiness.ts` exports `projectReadiness(q, orgId, engagementId)` (and a batched `projectReadinessMany`). It returns `{ items: [{ key, met, waiver }], ready, missing }` for the four requirements:
  - `proposal_accepted`: the strict lifecycle rule, `status='accepted'` with `accepted_hash = content_hash = approved_hash` (the `agreement` gate's definition);
  - `payment_verified`: installment `sequence=1` is `paid` with `livemode` matching its schedule;
  - `countersigned`: `agreement_versions.status='countersigned'`;
  - `onboarding_complete`: `onboarding_checklists.completed_at` is set.
  `ready` means every item is met or has a valid waiver. Only `payment_verified` and `countersigned` can be waived.
- `createProject` calls it inside its transaction after locking the engagement; if not ready it returns the 409 `not_ready` with `details.missing`. Creating is owner/manager only (staff get 403; unscoped staff still get 404 from `assertClientAccess`). The duplicate guard still replays the existing id with `replayed: true`.
- `GET /api/project-candidates` calls the same function, so `ready` there is exactly what create accepts. Each candidate also carries `items` (with waiver reason, decider and date) and `missing`; the four booleans stay.
- **Waivers reuse approvals, no migration.** Each waiver is its own approved `ops.approvals` row: kind `manual_onboarding`, `subject_type 'project_requirement:payment_verified'` or `'project_requirement:countersigned'`, `subject_id` the engagement, `subject_hash = contentHash({ engagement_id, requirement })`, a reason of at least 5 characters, decided by the owner with fresh step-up, audited as `project.requirement_waived` with the requirement and reason. A row whose hash does not match its engagement and requirement is ignored.
  - New `POST /api/engagements/:id/requirement-waivers` with strict body `{ requirement, reason }`; owner + step-up only (manager, staff and client get 403); idempotent (re-waiving returns the existing approval with `replayed: true`).
  - `POST /api/engagements/:id/manual-onboarding` now takes strict `{ reason, waive }`, where `waive` names at least one of the two requirements, each once. The waivers are written in the same transaction.
- **Legacy rows fail closed.** The engagement-level approval manual onboarding wrote before this change (`subject_type 'engagement'`) is still written as a history record but is NOT a waiver: an engagement with only that row and no payment or countersign cannot start a project until the owner records explicit waivers.
- The lifecycle `onboarding` gate reads the same items. Payment-gate path: payment and countersign must be met (payment now also requires matching `livemode`, as countersign already did). Manual path: an owner reason, and each unmet payment/countersign item needs its waiver. So onboarding entry and project creation agree.
- UI: New Project shows a waived item as "Waived by owner" with the reason and date; Create is enabled when the server says `ready`. The owner gets a **Waive…** action on an unmet payment or countersign item (step-up through the usual dialog). The manual-onboarding dialog has a checkbox per waivable requirement (at least one required) and explains that each waiver is recorded.
- **confirmed:** `tests/ops/project-readiness.test.ts` (9 tests): standard creation; direct API with missing payment or countersign refused even with completed manual onboarding and a legacy approval; owner waivers allow creation, are audited and show in candidates; a waiver moved to another engagement does not count; manager/staff/client 403, owner without step-up `step_up_required`, empty/short reason and waiving the proposal or onboarding 400; staff 403 on create, unscoped staff 404, client 403; concurrent creates make one row and a replay returns the same id; a 14-state matrix where `candidates.ready` equals create succeeding; manual onboarding naming its waivers, with the onboarding gate and creation agreeing.
- **confirmed:** browser test (desktop): a candidate with an owner-waived payment shows "Waived by owner First payment verified (reason; date)", no Waive action for the manager, axe clean, and Create makes the project.

### Next
- Template and practice project paths (DEV-142, after the owner approves the DEV-110 previews and decision D-30).

## 2026-12-10: DEV-100 phone shell repairs

**Branch:** `claude/dev-100-mobile-shell` (draft PR, not merged, not deployed). Fixes the current phone shell only. The approved left drawer (D-24) replaces the bottom bar later, once the owner approves the DEV-110 previews.

### Work completed
- Viewport: both pages use `viewport-fit=cover`, and the shell, the More sheet and the bottom bar pad for the notch and home indicator (`env(safe-area-inset-*)`). (The portal's `color-scheme` meta change was dropped in review; see below.)
- Form fields are at least 16px on phones and touch screens, so iOS no longer zooms in when a field gets focus.
- Full-height layouts use `100dvh` (falling back to `100vh`), so the mobile browser's toolbars don't cut off content.
- The bottom bar is fixed to the bottom edge. The page reserves room for it, so the last item on a page is never hidden under the bar.
- The More sheet behaves like a modal:
  - the page behind it is `inert` and doesn't scroll;
  - focus moves into the sheet;
  - Escape or More closes it and returns focus to More;
  - it closes if the window widens past phone size;
  - Sign out is inside the sheet.
- Added the missing `.row.between` layout class, which the WhatsApp screens use.

### Evidence
- **confirmed:** a new browser test at 390×844 checks the viewport meta, that every field is at least 16px, that the bar sits on the bottom edge at the top and at the end of the page, the page's bottom padding, the modal sheet (inert page, scroll lock, focus in, Sign out present, axe clean), Escape returning focus, and the sheet closing on widen.
- **confirmed:** the full suite passes (358 tests), as do `tsc -b`, the server type check, lint, `build` and `build:ops`.

### Not verified
- **unverified:** behaviour on real iPhone and Android hardware (notch, home indicator, keyboard). Chromium emulation reports zero safe-area insets.

### Review follow-up
- **confirmed:** at 390×844 the fixed bar's bottom edge is at y=844 (top 783, height 61; headless safe area is 0) on a short, empty Projects page, and stays there with the More sheet open.
- **confirmed:** with the More sheet open every link and button in it is fully on screen above the bar without scrolling (lowest is Sign out, bottom at 764 against the bar's top at 783), the sheet does not overflow, and Sign out is the hit target at its own centre. The sheet's existing bottom padding (80px + safe-area inset) already exceeds the 61px bar, so no CSS change was needed. Checked for an owner and a staff account.
- **confirmed (B-R10, recorded, not changed):** Onboarding shows in the phone More sheet for both roles. Owner: Overview, Outreach, Onboarding, Projects, Analytics, Team. Staff: the same without Analytics.
- **confirmed:** at 820 and 1440 the bottom bar is `display: none`, More is hidden, the Sections nav is visible, and the main padding-bottom is the pre-DEV-100 value (`--s5` tablet, `--s7` desktop) on Overview and Projects.
- **confirmed:** screenshots of Overview and Projects at 820×1180 and 1440×900, built from `origin/main` and from this branch and served by the same server code and test data, differ in 0 pixels (0.00%) in all four pairs.
- The portal's `color-scheme` meta is back to `light dark`. Its stylesheet is a render-blocking `<link>` in the head and sets `color-scheme: dark` on `:root`, so the meta does not cause a visible defect on a phone and is outside DEV-100's scope. Portal tests pass.

### Next
- DEV-101 (empty states + New Project from a client), then the DEV-110 previews for the owner's approval.

## 2026-12-09: Master CRM research, architecture and implementation plan

**Branch:** `claude/crm-master-plan` (documentation only; no application code changed). **Audited at:** `MADE-BY-MARQ@bbb60aa`.

### Work completed
- Wrote the ten plan deliverables in [`docs/crm/plan/`](plan/README.md):
  - the current-state audit;
  - the architecture decisions;
  - the eight-section functional spec, with button-level behavior;
  - the integration research matrix;
  - the data model and migration plan;
  - the phased implementation briefs;
  - the task tracker;
  - the risk register;
  - the test plan;
  - the owner decision list.
- Recorded that PR #8 (Partner Login), PR #11 (issue #9, CI backup timing) and PR #13 (issue #10, hardening) are merged into `main`. Nothing is deployed.

### Found while auditing
All four were found by reading code and were not executed (labelled **confirmed** in the plan):
- **Portal crash:** the client portal throws once a proposal exists (`ops-app/src/portal.tsx:62` vs `server/ops/commercial.ts:64`).
- **No real pay link:** no pay link exists outside fixture mode (`commercial.ts:270-274`).
- **Wrong return URLs:** the Stripe return URLs don't match the Pay page's routes (`providers.ts:323-324`).
- **Stalled installments:** installments 2+ never get a checkout (`commercial.ts:255,317,323`).

**Mismatches between the docs and the code:**
- OT-STRIPE-01 and issue #16 expect "needs reconciliation" after a refund of a paid installment. The code records `refunded` (outcome `applied`).
- OT-AUTH-01 refers to a "Team → Audit" view that doesn't exist.
- OT-EMAIL-01 expects provider-confirmed deliveries. There is no email webhook and no deliveries UI.

### Not verified
- Vendor facts marked unverified or quoted from excerpts in `plan/04-integration-research.md`. The official pages were blocked by the session's network policy.
- Issue #16's claim that staging `/readyz` returned 200.

### Next steps
- The owner reviews the plan and answers the decisions in `plan/10-owner-decisions.md`.
- The owner authorizes Phase 0 (DEV-001…009), DEV-010 and DEV-020 (OT-REVIEW-01).
- Issue #12 (domain docs) is `claude-ready` and is not yet done.

## 2026-12-10: DEV-052 Google Calendar + Meet (issue #20)

### Done

- **Per-user connection** (D-09, #20): Team → Your Google Calendar.
  - Each member grants their own account through OAuth (authorization code + PKCE, offline, `prompt=consent`), so it works for Workspace and personal Gmail alike.
  - The callback is authorized by a single-use, 10-minute state bound to the member. The session cookie is SameSite=Strict and is not sent on Google's redirect.
  - A grant missing either calendar permission is revoked and not stored.
  - Refresh tokens are sealed with AES-256-GCM (`OPS_GOOGLE_TOKEN_KEY`, bound to the row).
  - Disconnect revokes the grant at Google and erases the token.
- **`GoogleCalendarProvider`** (`server/ops/google.ts`):
  - freeBusy, where a calendar error counts as unknown, never free.
  - `events.insert` with a deterministic base32hex id, Meet `createRequest` and `sendUpdates=all`; a 409 reads the event back.
  - The post-insert overlap check ignores our own, transparent, cancelled and declined events.
  - Get, delete, incremental sync (paging; 410 → reset), watch and stop.
  - Errors are classified: 403 retries only for rate limits; `invalid_grant` marks the member "reconnect".
- **Slots and holds** (`server/ops/scheduling.ts`):
  - Working-hours rules in an IANA zone, DST-safe.
  - Notice, buffer, horizon and two well-separated picks.
  - Holds are refused when they overlap, by a database trigger with a per-organizer lock.
  - Booking locks the hold and re-checks the live calendar before creating the appointment, then releases the sibling hold.
- **Booking job:**
  - Inserts the event and runs the overlap check; on an overlap the invite is withdrawn and the row marked failed.
  - Stores `conference_status` and polls for a Meet link that is still pending.
- **Sync:**
  - The push webhook is authenticated by a per-channel token, and bursts are coalesced.
  - Incremental sync applies cancellations, moves and Meet links to our own appointments only.
  - Hourly upkeep expires holds and renews channels; a daily reconcile checks each upcoming event.
- **Migration 0014** (M-0014): `calendar_connections`, `oauth_states`, `slot_holds` (with the no-overlap trigger), `calendar_sync`, appointments `google` provider and `conference_status`.
  - A GiST exclusion constraint was not used: it needs `btree_gist`, which the schema-only backup and restore does not carry (the backup test caught it).
- **UI:** the "Your Google Calendar" card; Meetings → Offered times (offer, book, release) and a Meet column.
- OT-CAL-01 is rewritten as the setup runbook.

## 2026-12-10: DEV-053 WhatsApp through the Meta Cloud API (issue #21)

**Branch:** `claude/dev-053-whatsapp`, from `main` with the DEV-051 branch (#34) merged in, because the send gate reads its phone-keyed consents. The diff shrinks to DEV-053 alone once #34 merges.

### Done

- **Provider** (`server/ops/providers.ts`): a `MessagingProvider` with a fixture and the real Meta Graph API adapter (`metaWhatsApp`):
  - It sends templates (with body parameters) and free-form text to `/{phone-number-id}/messages`. In sandbox, it refuses numbers outside `OPS_WHATSAPP_ALLOWED_RECIPIENTS`.
  - It reads template review status from the WhatsApp Business Account, following only Graph API pagination links.
  - It verifies webhooks with `X-Hub-Signature-256` (HMAC-SHA256 of the raw body with the app secret).
  - Error handling: a timeout is ambiguous and never retried automatically, since Meta takes no idempotency key. Rate limits are retried. Everything else is final, so a message is never sent twice.
  - Outside fixture mode the real adapter is always used, so the public fixture secret can never verify a webhook.
- **Migration 0013** (M-0013):
  - `message_threads`: one per number, linked to the lead and company, holding the 24-hour window and an optional time zone.
  - `inbound_messages`: deduplicated on Meta's message id.
  - `message_templates`: Meta status plus owner approval.
  - `deliveries`: can target a lead with no company (WhatsApp only), and gains `deferred_until`, `read_at` and `provider_error`.
  - `provider_receipts`: adds `whatsapp`.
- **Send gate** (`server/ops/messaging.ts`), checked at approval and again in the outbox job:
  - a current consent, meaning newer than any opt-out;
  - `OPS_FLAG_WHATSAPP` is on;
  - free-form text only inside the 24-hour window, otherwise a utility template approved by Meta and the owner;
  - 8 AM–9 PM recipient time, otherwise the send is deferred to the next allowed minute. With no time zone set, every zone of the number's country code must be inside those hours; unknown country codes are refused.
- **Approvals:** every WhatsApp message is approved by the owner (D-15). The flag off leaves an approved message unsent with a note.
- **Webhook** `GET|POST /api/webhooks/whatsapp/:org`:
  - The verify-token handshake echoes only a plain challenge.
  - Messages are stored on the thread (and so on the lead and company timeline), and each one opens the window.
  - STOP, UNSUBSCRIBE, PARAR, BAJA and similar (English and Spanish, any case, accents ignored, ordinary sentences excluded) and `user_preferences` "stop" write the suppression **first**. They then block every unsent message to that number and cancel its jobs. "resume" is not consent.
  - Status webhooks: delivered and read confirm the delivery; failed records Meta's error code.
  - Every item is deduplicated by a provider receipt in the same transaction as its effect.
  - The webhook is live whenever the app secret is set, even with sending off.
- **UI:**
  - A **WhatsApp** button on leads with a phone (owner and manager). It opens a panel with the conversation, the gate's current answers (consent, window, recipient time, flag), template and reply drafting, approve and cancel, time zone, and "Record opt-out".
  - An owner-only **WhatsApp templates** card: register the wording, check status at Meta, approve the wording. Editing the wording withdraws the approval.
- Owner task OT-WA-01. The unhandled-error log now drops query strings (the handshake carries the verify token there).

### Evidence

- **confirmed:**
  - `tests/ops/whatsapp.test.ts` (24 tests): opt-out keywords; quiet hours, including a 10 PM send deferred to 8 AM and multi-zone countries; and the Meta adapter against a stubbed fetch (request shape, sandbox allow-list, error classes, signature, template paging, config refusals).
  - On fixtures: the handshake, the template registry, the template send with delivered/read, signature refusals, other numbers ignored, a reply stored and deduplicated, a free-form reply inside the window, the timeline after conversion, free-form refused after the window (at drafting and at sending), the quiet-hours deferral, STOP blocking a queued send, `user_preferences`, no consent and owner opt-out, flag off, and a failed status.
  - A browser test of the panel at phone and desktop sizes with axe.
  - The full suite passes: 316 tests.
- **unverified:** the real Meta API (no network or account here), the Graph API version and Meta's payload details beyond the plan's research (DEV-002). End to end on staging is OT-WA-01.

### Outstanding

- OT-WA-01 (Meta setup, env keys, template approval), then OT-LEGAL-01 before sending in production.
- DEV-054 (#22): the qualification script and automatic sends for the fixed script after the first 20 leads (D-15).

## 2026-12-10: DEV-051 quiz intake and WhatsApp consent (issue #19)

### Done

- **Quiz page** `/#/quiz`: the four Candidate A questions (D-16), then a result built only from the visitor's answers (no statistics, no "businesses like yours", no guarantees). One shared definition, `worker/lib/quiz.ts`, drives the page and ops. The home hero button is now "Get my bottleneck"; the full audit stays as the deeper step (the closer button and a link on the result).
- **Contact and consent:** name, email, business and an optional phone, with a **separate, unticked** WhatsApp box. Its exact text is versioned (`wa-consent-v1`), and ticking it without a phone is refused.
- **Site broker** `POST /api/intake` (`worker/lib/intake.ts`, both runtimes): same-origin, JSON only, a per-visitor rate limit, a honeypot and strict validation. It forwards to ops with a bearer secret and `X-Embed-Origin`. Consent evidence is a keyed hash of the client IP plus the user agent, and no personal data goes in logs. It works with `BACKEND_MODE=disabled`: the outbound guard lets through only the ops origin (D-17).
- **Ops** `POST /api/intake/quiz` (`server/ops/intake.ts`):
  - It answers a bare 404 unless intake is configured and both broker headers match.
  - It recomputes the segment and bottleneck server-side.
  - It creates the lead with source `website_quiz`, idempotent per quiz run. A live lead with the same email **or phone** turns the new one into a duplicate. A lead is never merged into a client automatically.
  - Records: an `intake_sessions` row, `quiz.started` and `quiz.completed` events, and a phone-keyed WhatsApp consent (only when ticked) with the text version and evidence.
  - An `intake.notify_owner` outbox job emails active owners when `OPS_FLAG_EMAIL` is on, and is skipped and audited when it is off.
- **Migration 0012** (M-0012):
  - Leads: `leads.source` adds `website_quiz`.
  - Consents: the `whatsapp` channel, `phone_e164`, `text_version` and `evidence`. Email is now optional for phone-keyed rows. At most one active WhatsApp consent per phone (scoped to WhatsApp, so existing email rows are untouched).
  - `intake_sessions`.
  - `deliveries.channel` adds `whatsapp`.
  - The down migration keeps every lead (quiz leads are relabelled `manual`).
- The lead inbox shows "Website quiz", the bottleneck and a "WhatsApp OK" badge.
- Owner task OT-INTAKE-01. `.env.example` and `DEPLOYMENT.md` list the three website variables.

### Evidence

- **confirmed:**
  - `tests/ops/google-calendar.test.ts` (20 tests): config, sealing, consent URL, code exchange, reconnect, freeBusy, insert/409, pending Meet, overlap rules, sync paging and 410, cancel, watch, error classes, DST, slot rules and the two picks.
  - `tests/ops/scheduling.test.ts` (12 tests, fixture calendar): connect, single-use state, declined and partial consent, offers, the DB overlap refusal, busy and outage, booking, filled or expired holds, post-insert withdrawal, Meet polling, push and sync cancel, CRM cancel, disconnect.
  - Full suite: 297 tests. The backup/restore test passes with 0014.
- **unverified:** a live Google account. This session's network blocks Google; the adapter follows the documented REST API and is exercised only against a stubbed fetch.

### Outstanding

- **OT-CAL-01:** the Google Cloud client, the three variables, and confirming Workspace or Gmail.
- **DEV-054** offers these holds to leads over WhatsApp. Holds already carry a `lead_id` column for it.


### Owner decisions applied (Dec 10, on #35)

- **D-09: Google Workspace**, with an Internal consent screen. OT-CAL-01 now says so; the code is unchanged because the per-user consent flow works for both.
- **Meeting length:** `OPS_SCHEDULE_MEETING_MINUTES` now defaults to 60 (range 15–120). Each offer can ask for 15–120 minutes in steps of 15; the Meetings panel has a "Call length" choice (30 minutes, 1 hour, 1.5 hours, 2 hours). Manual meetings are capped at 2 hours too (they allowed up to 4 before).
- **Busy-day flag** (`server/ops/busyday.ts`, behind `OPS_FLAG_CALENDAR`): a day when one host has `OPS_SCHEDULE_BUSY_DAY_CALLS` (default 3) or more reserved or confirmed calls, in the schedule's time zone.
  - It shows as a heads-up on Overview, above Upcoming meetings: all hosts for owners and managers, their own days for staff.
  - It sends one email per host and day to the active owners when `OPS_FLAG_EMAIL` is on, queued when the booking that reaches the threshold is made. With email off, the alert is skipped and audited. Nothing goes to clients.
- **Working hours:** weekdays stay the default.
- **confirmed:** `tests/ops/scheduling.test.ts` adds two tests (1-hour default, 2-hour offers and the limits; the busy day on Overview, a single email, email off, calendar off).
  - `tests/intake.test.ts` (17 tests): the quiz scoring and copy rule, E.164, the all-or-none config, the broker's headers, IP hash, refusals, honeypot, rate limit and logs, and the Node server with the backend disabled.
  - `tests/ops/intake.test.ts` (8 tests): the 404s, lead, session, events, idempotency, consent and evidence, refusals, the phone duplicate, and the owner email with and without the email flag.
  - The migrations test applies and rolls back 0012.
  - The full suite passes: 291 tests.
- **confirmed:** screenshots of the quiz and result at 1280 and 390 px (local preview; not committed).
- **unverified:** end to end on staging (OT-INTAKE-01).

### Outstanding

- OT-INTAKE-01: secrets on both apps, and a review of the consent wording.
- DEV-052 (calendar slots) and DEV-054 (qualification) replace the manual follow-up. DEV-053 adds the WhatsApp send gate, which reads these consents.

## 2026-12-10: DEV-011 DocuSeal send redirects to the pay link (issue #15)

**Branch:** `claude/dev-011-docuseal-redirect` (draft PR; not merged or deployed). This is an owner-approved RUN that implements decision D-03, option C: the client signs and is redirected to our pay link. It was built against the fixture DocuSeal. OT-DOCUSEAL-01 account setup stays owner-only.

### Done

- **Redirect:** each agreement send issues an agreement-bound pay link (migration 0010: `pay_links.agreement_version_id`, a link names exactly one installment or one agreement). The link is passed to DocuSeal as `completed_redirect_url` for the `Client` signer only. It resolves to payment 1 once the signature is confirmed, and says `not_signed` before that. A retry issues a new link and revokes the old one.
- **Webhook hardening:**
  - The secret is accepted from the `x-mbm-webhook-secret` header or as the URL's last segment (`/api/webhooks/docuseal/:org/:secret`, redacted from logs).
  - A forged webhook gets 400 and is audited (`webhook.docuseal`, denied).
  - Before a webhook changes an agreement (signed, declined or expired), the app re-reads the submission from DocuSeal (`GET /submissions/{id}`). An event that DocuSeal doesn't confirm is stored as `rejected` and audited. DocuSeal unreachable → 503, so DocuSeal redelivers.
- **`OPS_DOCUSEAL_PAUSE_SENDS`:** an approved agreement is not sent. The job stops (audited) and can be replayed after resuming.
- **Status:** the client record's commercial panel shows "Contract and first payment": Awaiting signature → Awaiting payment → Paid → Countersigned.

### Evidence

- **confirmed:** `tests/ops/docuseal-redirect.test.ts`:
  - the redirect is present for the client only;
  - before signing, the link shows `not_signed`;
  - forged webhooks (header and path) are refused and audited;
  - an unconfirmed webhook is rejected, and a provider outage gives 503;
  - the full order runs: signed (path secret) → duplicate ignored → countersign refused while unpaid → paid by Stripe event → countersigned;
  - a retry rotates the link, and a pause stops the send.
- **unverified:** DocuSeal's own webhook signing method and the exact `GET /submissions` response fields. docuseal.com is blocked from this session (DEV-002), so the parser accepts `completed_at` or `status` per submitter.

### Outstanding

- Owner: OT-DOCUSEAL-01 (account, API key with submission read access, webhook with the header or path secret, template). Confirm whether the plan offers HMAC webhook signing.

## 2026-12-10: DEV-012 payments pause that keeps webhooks (issue #17)

**Branch:** `claude/dev-012-payments-pause` (draft PR; not merged or deployed). This is an owner-approved RUN. Turning live payments on stays owner-only.

### Done

- **Pause switch:** `OPS_PAYMENTS_PAUSE` (default off) stops new pay links (503 `payments_paused` for staff and the portal) and stops handing out checkouts (the pay page shows `unavailable`, "nothing has been charged"). Stripe webhooks are still verified and applied while paused. It is listed in the run manifest as `payments_paused`.
- **Payments off:** with `OPS_FLAG_PAYMENTS` off, a verified Stripe webhook is now stored as `rejected` (reason `payments_disabled`) and answered 200. It used to answer 503, which made Stripe retry and back up. A forged signature is still answered 400.
- **`/readyz` banner:** adds `banner` (for example "LIVE PAYMENTS: real money", "Test payments (Stripe test mode)", "Payments off", plus "PAUSED" when paused) and `payments` (`enabled`, `paused`, `mode`, `live_approval_ref` set/unset). Names and booleans only, no secrets.
- **Runbook:** OT-STRIPE-03 in `ops/owner-tasks/README.md` covers the live pre-flight checklist (start paused, check the banner, then unpause), how to pause during an incident, and daily reconciliation.

### Evidence

- **confirmed:** `tests/ops/payments-pause.test.ts`:
  - a paid webhook during a pause is applied and opens the next installment;
  - pay links and sessions are refused while paused and work again after resume;
  - with payments off, a webhook is stored as `rejected`, its redelivery is a duplicate, and a forged signature gets 400;
  - the `/readyz` banner and fields are checked.
- **confirmed:** live config is still refused without `OPS_LIVE_APPROVAL_REF` (existing test in `tests/ops/outbox-crm.test.ts`, unchanged).

### Outstanding

- Owner: OT-STRIPE-03 (live account, live restricted key, separate live webhook, production app, approval reference).
- DEV-013 (daily reconciliation job, disputes, partial refunds) is still to do. Until then, receipts rejected while payments were off are reconciled by hand.

## 2026-12-10: DEV-021 design system and shell

**Branch:** `claude/dev-021-design-system` (draft PR; not merged or deployed). Built after the owner approved OT-DESIGN-01: white page, cream for raised surfaces only, Fraunces for the Overview title, and no changes to the DEV-020 previews.

### Done

- **Design system:** added `ops-app/src/ui/`:
  - `tokens.css` holds the 03 §0 tokens;
  - `ops.css` restyles the shared classes (buttons, inputs, chips, notes, states, cards, tables, tabs, stages, dialog) to match the previews;
  - `nav.ts`, `shell.tsx` and `icons.tsx` hold the navigation;
  - `brand.ts` holds the sign-in brand slot.
- **Shell:** desktop (≥1100px) shows the grouped sidebar: Today, Sell, Deliver, Business. The active item is cream with a gold bar. Tablet (700–1099px) shows a 72px icon rail with the mark. Phones (<700px) get a top row with the wordmark, the test-mode pill and Sign out, plus a bottom bar (Overview, Outreach, Projects, More). "More" opens every section in a sheet, and Escape closes it.
  - Billing and Agents join their groups when those screens ship.
  - Each section shows its group as an eyebrow above the Fraunces title.
- **Wordmark:** the ops sidebar, phone top row and sign-in pages use the charcoal wordmark. The sign-in pages are white, with a raised card and a gold top bar.
- **Portal scope:** only the ops entry imports `ui/ops.css`. The client portal keeps `styles.css` unchanged. Its sign-in gets no brand from `ui/brand.ts`, so it keeps the text brand.
- **B-14:** the `styles.css` header no longer says "System fonts". It now names the self-hosted Fraunces and Inter.
- **Browser tests:** updated only where the UI changed. The phone menu button is now "More", and the nav order follows the groups, so Analytics now comes before Team.

### Evidence

- **confirmed:** `tests/ops/browser.test.ts` passes (18 tests), with axe WCAG 2.1 AA checks at phone, tablet and desktop on every section, sign-in, account setup and reset.
- **confirmed:** the full suite passes (265 tests). `npm run lint`, `tsc -b`, the server `tsc`, `npm run build` and `npm run build:ops` all pass. oxlint adds no new warnings.
- **confirmed:** the portal has no visual regression.
  - Its built stylesheet is byte-identical before and after (same hashed file).
  - Screenshots before and after are pixel-identical for 9 views: the portal sign-in, a portal home with a proposal, and the public questionnaire, each at 390, 820 and 1366px.
- **confirmed:** text contrast on white ranges from 5.9:1 (gold-ink) to 17.2:1 (ink). The lowest chip is 4.7:1 (OK).

### Outstanding

- The new layouts are later briefs: Overview v2 (DEV-030), the deal board (DEV-031) and Billing (DEV-040). This change restyles the existing screens but does not add those layouts.

## 2026-12-10: DEV-020 design previews for owner approval

### Done

- Static, clickable previews in `docs/crm/design-previews/` (no data, no network, no deploy; the live app is unchanged): Overview, the Outreach board (with list and forecast views), a client record and Billing.
- Two surface variants for D-01 (white and cream), plus a toggle for the Overview title face (Fraunces or MBM Headline).
- The shell follows 03 §0 and §1: a sidebar on desktop, an icon rail on tablet and a bottom bar on phones. It uses the real wordmark and mark.
- The Outreach board follows the Pipedrive-style description in the brief and 03 §3.1. The Pipedrive screenshots themselves were not available in this session.
- Delivered as screenshots (27 images) plus `index.html`, and published as a private Claude artifact for the owner.

### Evidence

- `capture.mjs` renders 4 screens × 2 surfaces × 3 widths (390, 820, 1440), plus list, forecast and headline extras. axe WCAG 2.1 AA, including colour contrast, finds **no violations in any of the 27 views** (`axe-report.json`).
- Every text token pair is listed with its contrast ratio in the previews README. The lowest is 4.7:1 (OK chip), and gold is never used as text.

### Outstanding

- **Owner approval (OT-DESIGN-01):** choose white or cream (D-01) and the Overview title face, or request changes. DEV-021 starts only after approval.
- Match the board's spacing to the owner's Pipedrive screenshots once they are attached.

## 2026-12-09: DEV-004 Outbound panel and DEV-005 client-record editing

### Done

- **DEV-004 Outbound panel** on the client record: every message drafted for the company with its status in plain words, a preview, and Approve, Cancel and Retry.
  - Outreach is approved by the owner. Others see "Outreach is approved by the owner." The server already enforced this; it is now tested again.
  - With `OPS_FLAG_EMAIL` off, the panel says sending is off, the button reads "Approve (sending is off)", and an approval reports "Approved, not sent". Nothing is shown as sent unless the send job ran.
  - Owners and managers can draft an outreach message from the panel.
  - Overview has an **Outbound messages** card for owners and managers: drafts waiting for approval, and how many are outreach.
- **DEV-005 client-record editing:**
  - Add a company (Companies tab) and edit name, website, status and owner (owner/manager only for reassigning).
  - Contacts: add, edit, archive (with a confirmation), and **Make primary**. Making a contact primary sends `isPrimary` and also sets it on the company's open engagements, which is what the questionnaire blocker checks.
  - Engagement: next action, due date, primary contact, and owner (owner/manager only).
  - Follow-ups: add and mark done.
  - Consent and suppression: the record lists records for its contacts' addresses; record consent or a suppression; owners and managers lift a suppression after a confirmation.
- Server: `GET /api/clients/:id` now returns `consents` for the company's contact addresses; `GET /api/overview` returns `outbound` (`null` for staff). No new write endpoints.
- `Dialog` titles use a unique id, so several dialogs on one page do not share an id.

### Evidence

- `tests/ops/record-editing.test.ts` (3 tests): the primary-contact blocker clears once the engagement points at a contact with email; staff can edit the next action but not reassign; consents are scoped to the company's contacts and a suppression is lifted by a manager, not staff; Overview counts drafts and outreach; a manager's outreach approval is refused; staff get no count.
- `tests/ops/browser.test.ts`:
  - Tablet: the owner adds a company, edits it, sees "Choose a primary contact with an email address.", adds a primary contact with email and the blocker is replaced by "Move to questionnaire"; then edits the next action, adds and completes a follow-up, records and lifts a suppression. No axe violations.
  - Desktop: with email off, the owner drafts and approves an outreach message; it reads "Approved, not sent" and no email is sent. With the fixture email provider switched on, the owner approves again, the send job runs once and the panel shows "Handed to the email provider". No axe violations.
- Full suite passed locally with Postgres 16 and Chromium (counts in the PR). Lint (no new kinds of warning), `tsc -b`, the server typecheck, `npm run build` and `npm run build:ops` pass.

### Outstanding

- Fixture email only. A real send needs OT-EMAIL-01 and owner approval.
- Making a contact primary updates open engagements from the browser, one request each; a stale engagement version shows the usual "changed since you loaded it" message.

## 2026-12-09: DEV-006, DEV-008, DEV-009 (owner tools)

### Done

- **DEV-006 audit log and system status (owner only).**
  - `GET /api/audit`: filters by outcome, action prefix, actor and date range; pages with `before`. It only returns the owner's own organization and shows the actor's name. Staff and managers get 403.
  - `GET /api/system`: environment, version, provider/Stripe/auth/storage modes, feature switches, migrations (applied, pending, changed since applied), background queue and per-provider webhook health. Names and states only, never secret values.
  - Team page: new owner-only **Audit** and **System** sections.
- **DEV-008 rollback approval gate.** `rollback` now needs `--approval-ref <ref>` and `--confirm <target>`. In production, `OPS_ROLLBACK_APPROVAL_REF` must hold the same reference. Each attempt is recorded as a `migration.rollback` audit row (best effort, because a rollback past 0001 removes the audit table).
- **DEV-009 onboarding file download.** `GET /api/onboarding-items/:id/file` lets staff download a client's upload when the company is in their scope. Anyone else gets the same 404 as a missing file, and the denial is audited. Downloads are audited, sent as attachments with `Cache-Control: no-store`. The onboarding table shows a "Download the client’s file" link.

### Evidence

- `tests/ops/owner-tools.test.ts` (6 tests): rollback refusals and production check; audit is owner-only, shows scoped denials with names, filters, pages, rejects bad filters and excludes the other organization; system status shape with no secrets; file download in scope, out of scope (404 + audited denial), no file (404), audited download.
- `tests/ops/browser.test.ts`: the owner sees Audit and System on Team at desktop with no axe violations. The six-sections test caught a horizontal-scroll accessibility issue on phone and tablet (long audit details); fixed by wrapping.
- Full suite: 18 files, 245 tests passed locally with Postgres 16 and Chromium. Lint (no new kinds of warning), `tsc -b`, the server typecheck, `npm run build` and `npm run build:ops` pass.

### Outstanding

- Not checked against live storage: the download uses the same storage adapter as the portal, which is fixture-tested only.

## 2026-12-09: Stable pay link and on-demand embedded checkout (DEV-010, issue #14)

**Branch:** `claude/dev-010-pay-link` (draft PR against `main`; not merged).

### Work completed

- **Migration `0009_pay_links`** (+ down):
  - `ops.pay_links` stores only the SHA-256 of a 32-byte base64url token, with issue and expiry times, revocation and reason, `last_opened_at`, and `livemode`.
  - A partial unique index allows at most one active link per installment.
  - Installments gain `checkout_expires_at` and `checkout_attempt`.
- **Issuing links:**
  - The owner or a manager issues or rotates a link with **Copy pay link** on the client record's Payments table. The URL is shown once.
  - Rotating revokes the previous link. Revoking and issuing are both audited.
  - Staff cannot issue links.
  - A signed-in client can press **Pay securely** in the portal for their own open installment.
- **Broker API** (`server/ops/pay.ts`): `POST /api/pay/summary` and `/api/pay/session` take the body `{token}` only.
  - Callers authenticate with a bearer `OPS_PAY_BROKER_SECRET` and `X-Embed-Origin` equal to `OPS_SITE_ORIGIN`, compared in constant time. Any mismatch gets a bare 404.
  - Requests are rate-limited per caller and per token.
  - Responses follow the docs/PAYMENTS.md v1 contract, so the website's Pay page is unchanged.
- **Checkout:**
  - The embedded session (`ui_mode=embedded_page`, `return_url=<site>/#/pay/return?session_id={CHECKOUT_SESSION_ID}`) is created on demand for any open installment.
  - An open session is reused. One that is expired or about to expire is replaced, with the deterministic key `checkout:<installment>:<attempt>`.
  - A session Stripe reports complete answers `processing`.
  - The `billing.checkout` job is no longer enqueued; its handler is a no-op for old rows. The fixture-only `checkoutUrlFor` path is removed.
  - Only the webhook marks an installment paid.
- **Website broker:** `PAY_UPSTREAM=ecodemarq|ops` (default `ecodemarq`, unchanged), plus `OPS_BILLING_URL` and `OPS_BROKER_SECRET`. The outbound allow-list follows the configured upstream. EcoDeMarq is kept.

### Verified (confirmed)

- **`tests/ops/pay-links.test.ts` (10 tests, fixture providers):**
  - broker auth failures (wrong secret, wrong origin, no headers, cookie session, no secret configured) all get a bare 404;
  - `not_signed`;
  - minting is owner/manager only and stores only the hash;
  - the summary matches the contract, and browser amounts are ignored by both calls;
  - a session is reused, re-created after expiry (attempts 2 and 3), and answers `processing` when complete;
  - rotate, revoke and expiry;
  - a mode mismatch or payments off gives `unavailable`, and no checkout is created;
  - the return page marks nothing paid;
  - installments 2 and 3 become payable after earlier ones are paid by webhook;
  - portal isolation.
- **`tests/ops/lifecycle.test.ts`** now creates the session through a pay link and the broker.
- **`tests/ops/adapters.test.ts`:** the Stripe embedded-session request shape, retrieve and expire.
- **`tests/pay.test.ts`:** `PAY_UPSTREAM` config, and the ops upstream's URLs and headers.
- **Full suite:** 250 tests passed, including the browser tests. lint, both `tsc` runs, `build` and `build:ops` are clean.

### Open

- **Unverified:** whether `ui_mode=embedded_page` and its parameters match Stripe's current API. That needs Stripe test mode (OT-STRIPE-01).
- Staging needs the new variables on both sides (see OT-STRIPE-01 and docs/PAYMENTS.md).

## 2026-12-09: DEV-007 docs corrections, including the ops domain (issue #12)

**Branch:** `claude/dev-007-docs` (docs and config examples only; draft PR; not merged).

### Work completed
- **The ops domain is now `ops.madebymarquez.com`** (owner decision, issue #12).
  - **OT-LOGIN-01:** the decision is recorded and the status is open. The examples use `https://ops.madebymarquez.com/login`.
  - **OT-AUTH-01:** the Site URL and reset redirect use the real host, for both production and staging.
  - The staging host stays `ops-staging.madebymarquez.com`. It now appears in `ops/README.md`, OT-AUTH-01, OT-LOGIN-01 and OT-STAGING-01.
  - The `src/config.ts` comment and a new commented `VITE_PARTNER_LOGIN_URL` example in `.env.example` use the same host.
  - The public website's domain and contact address were not changed.
- **OT-STRIPE-01:** a refund of a paid installment now expects `refunded` (outcome `applied`). The old expectation was "needs reconciliation", which is what the code does only for a refund on an installment that was never paid (`server/ops/commercial.ts:330-334`).
- **OT-AUTH-01 and OT-AGENT-01:** the Team → Audit view doesn't exist yet. The docs now say the denials are in the audit log and that the view comes with DEV-006.
- **OT-EMAIL-01:**
  - The send approval step depends on the DEV-004 deliveries panel.
  - Deliveries stop at `sent`, because there is no email-provider webhook yet.

### Still open
- ~~Issue #16's acceptance criterion repeats the old refund expectation.~~ Resolved Dec 10: #16's body now expects `refunded` with a negative ledger entry and the receipt `applied`.

## 2026-12-09: DEV-001 portal crash and DEV-003 honest UI results

**Branch:** `claude/dev-001-003-portal-and-copy` (draft PR; not merged, not deployed). Authorized by the owner ("go ahead with phase 0 and DEV-010"). Plan: `docs/crm/plan/06-implementation-briefs.md` on PR #24.

### Work completed
- **DEV-001, client portal crash.**
  - The portal read `line_items` as an array, but the server stores the object `{ items, plan }`, so the portal Home threw as soon as a client had a proposal.
  - `server/ops/portal.ts` now returns flat `lineItems` and `paymentPlan` arrays and never the stored object. `ops-app/src/portal.tsx` renders both.
  - The new browser test fails on the old code (timeout waiting for the line items) and passes on the new code.
- **DEV-003, honest results:**
  - `useAction` messages can now come from the server's answer.
  - An agent run reports `proposed`, `refused` or `failed` with its reason, instead of always saying "draft waiting for review".
  - A meeting request says whether it was only saved in the CRM (calendar off) or is waiting for the calendar.
  - "Approve the send in the client record" now says the link is not sent until someone approves it.
  - An approval decision that was invalidated is shown as not applied.
- **Every `window.prompt` and `window.confirm` was replaced** with an accessible in-app dialog (`useAsk` in `ops-app/src/lib.tsx`), with required reason fields.
  - Reschedule now asks for the length, prefilled from the meeting, instead of hardcoding 30 minutes.
  - The questionnaire link is shown once in a dialog.
- **Copy and dead code:**
  - The reject-reason label now says "recorded with the decision". The old "shown to the requester" wasn't true.
  - The dead `awaiting_approval` branch was removed.

### Verified (confirmed)
- `npm run lint` added one warning, of the same kind the file already has for its other exported helpers. `npx tsc -b`, `npx tsc --noEmit -p tsconfig.server.json`, `npm run build` and `npm run build:ops` pass.
- 241 tests passed locally (17 files), including the browser tests:
  - new: the portal with a sent proposal at phone and desktop sizes, with axe and no page errors;
  - new: acceptance from the portal;
  - new: unit tests for the result messages;
  - a lifecycle assertion on the portal projection shape.

### Still open
- Showing the reject reason on the subject's timeline is not done yet; the reason is recorded on the approval.

## 2026-12-09: Partner Login hardening (issue #10, review of #8)

**Branch:** `claude/partner-login-hardening` (PR #13). *Status updated 2026-12-09: merged into `main` (`bbb60aa`); not deployed.*

### Work completed

- **Password reset fails closed** (`POST /api/auth/reset`). A reset now always needs a verified authenticator and a valid code from it.
  - It is refused if the factor lookup errors (503 `mfa_unverifiable`) or lists no verified factor (403 `mfa_required`). The second case covers an account ops knows has MFA (it has a membership or an aal2 session) and an account that never enrolled.
  - The new password is set only with the aal2 token that verifying the code returns, and only after checking it belongs to the same user as the recovery link.
  - Each refusal is audited with its reason.
- **Setup link is single-use and bound to the invited email** (`POST /api/auth/signup`).
  - Migration `0008_invitation_signup_lock` adds `invitations.signup_started_at`.
  - Sign-up must give the invited email. One `UPDATE … WHERE open AND unlocked AND email matches` checks the invitation and locks it, so concurrent or later sign-ups on the same link are refused.
  - The lock is released only if the identity provider did not create the account.
  - Unknown, expired, revoked, claimed, already-used and wrong-email links all get the same 403 `invite_unavailable` answer.
  - The setup page now asks for the email.
- **Docs:** OT-AUTH-01 setup step (type the email; one account per link) and new staging checks 1b and 1c.

### Verified (confirmed)

`tests/ops/partner-login.test.ts`:
- **Setup link:** a wrong email is refused without using up the link. Of two simultaneous sign-ups, exactly one succeeds. A later sign-up and the setup page are refused after the lock, before any claim. Expired, revoked and claimed links get identical answers. The lock is released when the IdP is unavailable.
- **Reset:** the factor lookup erroring is refused even with a valid code. Empty factors on an MFA account are refused, with or without a code. An account with no MFA is refused. Missing or wrong codes are refused, and the old password still works after every refusal. The happy path with a valid code succeeds.

`tests/ops/browser.test.ts`: the owner setup flow now types the email. Full suite: 17 files, 238 tests passed locally. Lint, typecheck and build pass.

### Outstanding

- **Unverified live:** whether Supabase lists factors for a recovery token. If it doesn't, resets are refused (fail closed) until the flow is adapted. OT-AUTH-01 check 1b records which case applies.

## 2026-12-09: Partner Login, owner authentication and `/app` CRM access

**Branch:** `claude/partner-login` (PR #8). *Status updated 2026-12-09: merged into `main`; not deployed.*

### Work completed

- **Website footer (`src/components/Chrome.tsx`):** a discreet **Partner Login** link on every page, in both footer variants. On the home page at full width it sits on its own line under Work, Services and About, so the approved layout row is unchanged. Below 900 px it joins the link row behind a divider. Its target is `VITE_PARTNER_LOGIN_URL`, set at build time and checked to be `https://`. If it is unset, the link opens `#/partner-login`, a `noindex` page that says partner sign-in isn't connected yet. Nothing else in the site changed.
- **Ops routes:**
  - The ops app moved from hash routes to real paths: `/login`, `/reset-password`, and `/app/overview|outreach|onboarding|projects|team|analytics`.
  - The server gates `/app/*` before any of the shell is sent: no session → `302 /login?next=…`; a client contact → `302 /portal.html`. A signed-in partner opening `/login` is sent to `/app/overview`.
  - Old `#/crm/…` style links redirect to the new paths.
  - "CRM & outreach" is now **Outreach** (pipeline, lead inbox, companies). It is the same module, not a copy.
- **Owner account and usernames:**
  - Migration `0007_login_usernames` adds an optional `username` to invitations and memberships, unique among live holders.
  - `bootstrap-owner … --username fluffyzebra` prints a one-time setup link at `/login#/claim/<token>`. The owner chooses the password on that page; it goes only to the IdP (Supabase Auth, which stores a hash).
  - The flow continues with authenticator enrolment and the owner-membership claim.
  - Sign-in accepts the username or the email. The username is mapped to the email on the server and grants nothing on its own.
- **No public self-registration:** `/api/auth/signup` now needs an open invitation token, and the email comes from the invitation, never from the browser. Before this change the endpoint accepted any email.
- **Rate limiting:** password attempts are limited per IP and identifier, per identifier across IPs, and per IP across identifiers.
- **Sign-in errors:** an unknown username gets exactly the same answer as a wrong password. Both outcomes are audited without the password.
- **Password recovery:**
  - `POST /api/auth/recover` always gives the same generic answer.
  - Supabase emails a link to `/reset-password`, which removes the token from the address bar.
  - `POST /api/auth/reset` requires a current authenticator code when the account has one, sets the new password through the IdP and revokes every ops session for that user.
- **Design:** the ops app and portal now use one dark black-and-gold theme, with the site's gold (#f4b63d), Fraunces headings and Inter body text, all self-hosted.
  - Sidebar on desktop, a top strip on tablet and a Menu button on phone.
  - The active section is marked (`aria-current`).
  - The loading, empty and error states already in the app are kept.
- **Docs:** OT-AUTH-01 rewritten as the private owner setup procedure; new OT-LOGIN-01 (link target and domain); `ops/README.md` routes; `docs/crm/permissions.md`.

### Verified (confirmed)

- `tests/ops/partner-login.test.ts` (API, 12 tests):
  - Bootstrap validates the username and refuses a taken one; sign-up refuses requests without an invitation.
  - The setup page receives only the username and a masked email.
  - The owner sets a password, enrolls TOTP and claims the owner role. The link then stops working.
  - Sign-in works by username in any case and by email; a wrong password and an unknown username get identical answers.
  - No session is issued without the authenticator code.
  - Staff and managers are refused owner-only actions.
  - `/app/*` returns 302 without a session; protected APIs return 401; a client is sent to the portal.
  - A session survives a reload, ends on logout and expires when idle.
  - The 11th rapid attempt gets 429.
  - Recovery gives the same generic answer whether or not the account exists, requires the authenticator code and revokes sessions.
  - Audit rows contain no password.
- `tests/ops/browser.test.ts` (Chromium, axe WCAG 2.1 AA):
  - On a phone, the owner opens the setup link, sets a private password, enrolls, lands on `/app/overview` and reaches all six sections through the menu, with the active section marked.
  - A reload keeps the session; signing out sends `/app/team` to `/login?next=…`.
  - A wrong password is refused, and signing in by username returns to `/app/team`.
  - Forgot password → reset page → new password works.
  - Website footer at phone, tablet and desktop: Partner Login is visible on the home and inner footers, every existing footer link is still there, and clicking it opens the ops `/login` page. The unconfigured build opens the honest fallback page.
  - All earlier browser tests pass with the new paths and names.
- Full suite: 17 files, 236 tests passed locally with Postgres 16 and Chromium. `npm run lint`, `tsc -b`, the server typecheck, `npm run build`, `npm run build:server` and `npm run build:ops` all pass.

### Outstanding (owner or live service needed)

- **Unverified against live Supabase:** the recovery email and redirect (implicit-flow fragment `#access_token=…&type=recovery`), the shape of `GET/PUT /auth/v1/user`, and the QR code rendering. These are covered with the fixture IdP only. Verify on staging (OT-AUTH-01 step 1a).
- **Decision needed (OT-LOGIN-01):** the ops domain (the site uses `madebymarq.com`; the ops examples use `ops.madebymarquez.com`). Until `VITE_PARTNER_LOGIN_URL` is set, the footer link opens the "not connected yet" page.
- **Supabase project settings:** sign-ups must stay enabled in Supabase for invited accounts to be created. A Supabase account with no claimed invitation has no ops access. Removing even that would need a server-side admin key, which this design avoids.
- **Not migrated or connected:** EcoDeMarq data is untouched. No shared database, credentials or calls.

### Next steps

1. The owner reviews the PR and approves or requests changes.
2. Complete OT-STAGING-01 (database and migrations, including `0007`), OT-AUTH-01 (Supabase, then `bootstrap-owner … --username fluffyzebra`, then private password setup) and OT-LOGIN-01 (domain and build variable).
3. Run the staging verification in OT-AUTH-01 and OT-LOGIN-01 and record evidence there.
