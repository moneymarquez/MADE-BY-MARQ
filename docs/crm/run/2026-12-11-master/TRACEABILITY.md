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
| MB-2.2 | 16px card padding, 8px title/support, 24px section gaps; readable wrapping | MB §2, V spacing | all | Partial | Applied to the new shell and new screens; older screens inside the shell keep their DEV-021 cards (see W1–W4 notes) | — |
| MB-2.3 | No simulated device frames, status bars, floating orb | MB §2 | W0 | Done | None in the app or preview | — |
| MB-2.4 | Switches (green/gray) for permissions/settings; no strikethrough | MB §2, V switches | W4 | see ws-4 | | |
| MB-2.5 | Accessible names, focus, contrast, keyboard, reduced motion, honest states | MB §2 | all | Done (shell) | axe at 390/820/1440 in `tests/ops/browser.test.ts`; skip link; focus return on drawer close; focusable wide tables (`lib.tsx` Table) | — |
| MB-2.6 | Two layouts only: phone and desktop command center (iPad = desktop) | MB §2 | W0 | Done | `useLayout` in `ui/home.tsx` (≥700px = desktop); test "iPad and desktop: command-center sidebar…" | — |
| MB-2.7 | Installable PWA: manifest, icons, standalone, secure SW + update handling, no private data cached | MB §2 | W0 | Done | `ops-app/public/manifest.webmanifest`, `sw.js` (caches only `/assets/` and icons; never `/api/` or page HTML), `offline.html`, `ui/pwa.tsx` update bar; `server/static.ts` no-cache for sw/manifest; browser test checks manifest, icons, headers | OT-PWA-01: install on the iPad home screen and confirm desktop layout |
| MB-2.8 | Automatic/Mobile/Desktop preference, persisted per device | MB §2 | W0 | Done | Settings → "Layout on this device" (`localStorage`); test switches to Mobile, reloads, switches back | — |
| MB-2.9 | Desktop collapsible persistent sidebar; multi-column panes | MB §2 | W0 | Done (shell) | `#mbm-side`, collapse remembered; dashboard 2-column at ≥960px container | — |
| MB-2.10 | Narrow split-screen adapts without tiny text or horizontal overflow | MB §2 | W0 | Done | Sidebar overlays below 900px; content uses container queries; test asserts no horizontal overflow at 820 | — |
| MB-2.11 | Same backend/records/identity across devices; state kept across navigation | MB §2 | W0 | Done | One SPA and API; layout change re-renders without reload | — |
| MB-2.12 | Test phone 375/390/430, iPad portrait/landscape/split, desktop 1280/1440/wide | MB §2 | W0 | Partial | Automated: 390, 820, 1280, 1366, 1440. Screenshots at 375/430/1180/1920 in the handoff set | — |
| MB-2.13 | Global nav: Overview, Outreach, Clients (Onboarding, Studio, Billing), Analytics, Team | MB §2 | W0 | Done | `ui/nav.ts`; test asserts exact order per role | — |
| MB-2.14 | Hamburger left, centered script logo, black bot icon before profile; no bottom bar | MB §2 | W0 | Done | `HomeShell`; test asserts no bottom bar and nothing pinned at the bottom | — |
| MB-2.15 | Bot opens AI workspace; profile → settings/integrations; Calendar from Overview | MB §2 | W0/W4 | Partial | Bot and profile done; Integrations page in W4; Calendar is the Overview "Today's schedule" | — |
| MB-2.16 | Scaling Map/Task Desk/Projects nested in Studio; Academy in Team and AI analytics | MB §2 | W0/W2/W4 | Partial | Nav nesting done; Studio landing W2; Academy placement W4/W3 | — |
| MB-2.17 | Client portal separate four-tab navigation | MB §2, §10 | W4 | see ws-4 | | |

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

## §6 Onboarding and activation

| ID | Requirement | Source | WS | Status | Implementation / evidence | Owner action |
|---|---|---|---|---|---|---|
| MB-6.1 | Manual create profile (cold call / scratch) via existing intake + conversion; never creates a project | MB §6 | W2 | Done | `server/ops/onboarding-flow.ts` createProfile; `ops-app/src/onboarding/onboarding.tsx`; `tests/ops/studio.test.ts`, `tests/ops/browser-studio.test.ts` | — |
| MB-6.2 | Exactly seven visible stages derived from records (check / gold Next / gray) | MB §6 | W2 | Done | `STAGES`, `stagesOf`; `tests/ops/studio.test.ts`; `tests/ops/browser-studio.test.ts` stage labels | — |
| MB-6.3 | Profile shows lead intelligence, meeting, notes; discovery notes typed by owner | MB §6 | W2 | Done | `profile`, `addDiscovery`, migration 0029 `onboarding_discovery`; `tests/ops/studio.test.ts` | — |
| MB-6.4 | Agents generate a tailored questionnaire from evidence | MB §6 | W2 | Blocked | No certified agent runtime; no model is called | OT-AGENTS: certify agents, then OPS_FLAG_AGENT_ACTIONS |
| MB-6.5 | Owner reviews questionnaire before private link; nothing sent automatically | MB §6 | W2 | Done | `reviewQuestionnaire`, `questionnaireLink` (link message is a delivery draft); `tests/ops/studio.test.ts` | — |
| MB-6.6 | Manual phone answer entry into the same questionnaire | MB §6 | W2 | Partial | Links to the existing adaptive questionnaire on the company record; no inline entry on the profile | — |
| MB-6.7 | Client questionnaire: one question at a time, palettes, uploads | MB §6 | W2 | Not started | Client questionnaire page unchanged in this run | — |
| MB-6.8 | Proposal readiness 0–100 from verified criteria | MB §6 | W2 | Done | `proposalReadiness` (weights in ws-2.md); `tests/ops/studio.test.ts` | Review the weights |
| MB-6.9 | Versioned business plan with the brief's sections | MB §6 | W2 | Done | `savePlan`, `business_plan_versions` (14 sections, stale save 409, staff cannot mark ready); `tests/ops/studio.test.ts` | — |
| MB-6.10 | Mockups (website / social / marketing concepts) | MB §6 | W2 | Partial | Text section only; no generated mockups | — |
| MB-6.11 | Editable proposal tiers with cost/margin and owner approval | MB §6 | W2 | Partial | Reuses the existing 3-option proposal builder; cost and margin fields not added | — |
| MB-6.12 | DocuSeal / Stripe / sending behind flags and approvals | MB §6 | W2 | Done | Unchanged existing flows and tests; flags stay off | OT-PAY / OT-DOCUSEAL configuration |
| MB-6.13 | Server-side activation gate; explicit owner start; audited override; never on lead conversion | MB §6 | W2 | Done | `activate` reusing `readiness.ts`; `tests/ops/studio.test.ts`: four missing-requirement negatives, manager 403, staff/other-org 404, no confirm 400, override refused for proposal, step-up 401, short reason 400, audit rows | — |

## §7 Studio

| ID | Requirement | Source | WS | Status | Implementation / evidence | Owner action |
|---|---|---|---|---|---|---|
| MB-7.1 | Studio overview: progress, milestone, departments working, attention, per-department state without clicking | MB §7 | W2 | Done | `server/ops/studio.ts` studioOverview; `ops-app/src/studio/studio.tsx`; `tests/ops/studio.test.ts`, `tests/ops/browser-studio.test.ts` | — |
| MB-7.2 | Client project page with title/support spacing fix (V spacing-correction) | MB §7 | W2 | Done | `projectPage`; `.ws-row-title/.ws-row-support`; `tests/ops/browser-studio.test.ts` spacing assertions | — |
| MB-7.3 | Project workspace: 11 rows, each opens a real screen | MB §7 | W2 | Done | studio.tsx `WORKSPACE`; `tests/ops/browser-studio.test.ts` opens list and three rows | — |
| MB-7.4 | Global department dashboards `/app/studio/<dept>`, purpose-built, no metric boxes | MB §7 | W2 | Done | `departmentDashboard`; `tests/ops/studio.test.ts`; `tests/ops/browser-studio.test.ts` (no metric boxes, filter) | — |
| MB-7.5 | Department tools (visual editor, campaigns, audits, environments, workflow canvas, receptionist) | MB §7 | W2 | Blocked | Shown honestly as "Not built" per department | Provider verification, then build |
| MB-7.6 | Task department (column or derivation, never guessed) | MB §7 | W2 | Done | 0029 `tasks.department`, `ops.task_department`; `tests/ops/studio.test.ts` | — |
| MB-7.7 | Owner takeover: inspect, pause, edit, explain, lesson to Academy review, return without overwrite | MB §7 | W2 | Done | `takeOver/editTakenOver/returnJob/saveLesson`; `tests/ops/studio.test.ts`, `tests/ops/browser-studio.test.ts`; lessons stay `in_review` | Academy review screen for lessons (see MB-14) |
| MB-7.8 | Explain / Guided mode per task | MB §7 | W2 | Partial | Task guidance in Live execution and the Task Desk how-to panel; no separate guided mode | — |

## §8 Scaling Map, War Room, Growth Manager

| ID | Requirement | Source | WS | Status | Implementation / evidence | Owner action |
|---|---|---|---|---|---|---|
| MB-8.1 | Scaling Map four views: Roadmap, Live execution, Dependencies, War Room | MB §8 | W2 | Done | `projectMap`; `ops-app/src/studio/map.tsx`; `tests/ops/studio.test.ts`; `tests/ops/browser-studio.test.ts` all four views | — |
| MB-8.2 | Header shows verified (evidence-aware) progress | MB §8 | W2 | Done | `progressOf`; `tests/ops/studio.test.ts` | — |
| MB-8.3 | Dependency graph, blocker responsible/affected, independent work | MB §8 | W2 | Done | `projectMap` layered columns; `tests/ops/studio.test.ts`, `tests/ops/browser-studio.test.ts` | — |
| MB-8.4 | Live execution: status, activity, priority by unlocks, takeover, guidance, saved notes | MB §8 | W2 | Done | `studio_task_notes`; `tests/ops/studio.test.ts` | — |
| MB-8.5 | Budget and cost per task, caps | MB §8 | W2 | Blocked | No per-task cost data is recorded anywhere | Decide cost source |
| MB-8.6 | War Room per client: event-driven notes, no simulated conversation | MB §8 | W2 | Partial | Thread + system notes on activation/takeover/return are done and tested; agent collaboration and @mentions need the agent runtime | OT-AGENTS |
| MB-8.7 | Growth Manager created at activation; persistent scoped identity; no running model | MB §8 | W2 | Done | `createGrowthManager`, `growth_managers`; `tests/ops/studio.test.ts` | — |
| MB-8.8 | Monitor & Improve shows only real data or "Not available" | MB §8 | W2 | Done | `growthView`; `tests/ops/studio.test.ts`, `tests/ops/browser-studio.test.ts` | Connect analytics / ad / Search Console sources later |
| MB-8.9 | Accelerated delivery targets and speed-to-lead | MB §8 | W2 | Not started | Not built in this run | — |

## §9 Task Desk and catalogs

| ID | Requirement | Source | WS | Status | Implementation / evidence | Owner action |
|---|---|---|---|---|---|---|
| MB-9.1 | Needs me / Workforce / Client actions prioritized inbox with counts and expandable tasks | MB §9 | W0 | Done | `server/ops/task-inbox.ts`, `ops-app/src/taskinbox.tsx`; `tests/ops/task-inbox.test.ts` (grouping, ordering, staff scope, client items, 401) | — |
| MB-9.2 | Priority from revenue/launch/acquisition/operations/dependency unlock | MB §9 | W0 | Done | `score()` with reasons shown on each row; unit test | — |
| MB-9.3 | Each task: objective/why, client/dept/assignee/status, steps, links, dependencies, evidence, guidance/takeover | MB §9 | W0/W2 | Partial | Objective, why, client/project/assignee/status, waiting-on/unlocks, steps, workflow link done. Department and takeover come from W2 (see ws-2); API limits/costs per workflow live on the workflow page | — |
| MB-9.4 | "How to do this" scrollable panel ≤ ~240px/32vh | MB §9 | W0 | Done | `.tin-howto { max-height: min(240px, 32vh) }`; browser test measures it at phone and desktop | — |
| MB-9.5 | Owner completes secure authorization, then verify and resume dependencies | MB §9 | W0 | Partial | Approvals route through the existing owner step-up; resume follows from task dependencies. Provider authorizations are owner tasks (OT-*) | per integration |
| MB-9.6 | One canonical list synced with Progress/Open Tasks, Scaling Map, Growth Manager | MB §9 | W0 | Done (in-app) | Inbox reads the same `ops.tasks`/approvals the project page and Scaling Map read; no second list | — |
| MB-9.7 | Import all 137 field-guide IDs with nine department groupings, links, bot/manual workflow, evidence | MB §9, FG | — | Done (earlier) | `POST /api/task-desk/import-field-guide`; browser test "Showing 137 of 137 workflows" | — |
| MB-9.8 | Reconcile missing tasks from the two original catalogs | MB §9 | — | Blocked | Originals not provided | OT-BRIEF-01 |
| MB-9.9 | Service catalog, automation registry, proposal/task planner, Academy SOP, Explain/Guided Mode | MB §9, RB §8–10 | — | Partial (earlier) | Catalog registry (0017), modules, plan generation, Academy exist; a full Explain/Guided Mode content system (RB §8) is not built | OT-BRIEF-01 for content |
| MB-9.10 | Every workflow: official API docs/auth/scopes/limits/pricing/terms/owner-only steps/manual fallback; classifications conditional until verified | MB §9 | — | Partial (earlier) | Field-guide rows keep source links and "Status unknown"/"Description only" labels; provider facts unverified (network blocked here) | OT-NET-01 |
| MB-9.11 | No live autonomy before certification, permissions, budget and approval | MB §9 | — | Done (earlier) | `agentGate` in `server/ops/academy.ts`; `OPS_FLAG_AGENT_ACTIONS` off | OT-AGENT-01 |

## §14 Academy and global AI workspace

| ID | Requirement | Source | WS | Status | Implementation / evidence | Owner action |
|---|---|---|---|---|---|---|
| MB-14.1 | Global bot opens agent conversations, Orchestrator, group, War Rooms, team conversations; persistent scoped history | MB §14 | W0 | Partial | DEV-115 AI workspace (`server/ops/ai-workspace.ts`, 0025): direct, orchestrator, group threads with history; War Room threads per client see ws-2 | — |
| MB-14.2 | Desktop conversation alongside activity/context; mobile full-screen | MB §14 | W0 | Done | Two-pane AI workspace ≥1000px (`ai-workspace.tsx`), full-screen sheet on phones; test in `browser-home.test.ts` | — |
| MB-14.3 | Actual task creation and delegation with review | MB §14 | W0 | Done (DEV-115) | `POST /api/ai/threads/:id/delegate`, review accept/reject; tests in `tests/ops/ai-workspace.test.ts` | — |
| MB-14.4 | Voice delegation (speak → Orchestrator structures → review → delegate) | MB §14 | — | Not started | Needs a speech provider decision and budget; no live model is assumed | OT-AGENT-01 (model, budget), new OT-VOICE-01 |
| MB-14.5 | Approval, pause, cancellation, evidence, permission boundaries, prompt-injection defense, no secrets in context | MB §14 | — | Partial (earlier) | Agent gate, budgets, fixture model; untrusted research is stored as data and never executed | — |
| MB-14.6 | Academy: provenance, scoped lessons, controlled evaluations, certification, regression, version/rollback, revocation | MB §14 | — | Partial (earlier) | `academy.ts`, `practicals.ts` (0005, 0019); lessons from takeovers see ws-2 | — |
