# 07. Master task tracker

**Snapshot:** 2026-12-11, from `MADE-BY-MARQ@fd39090` (main after #37–#57 were merged on Dec 10). It replaces the Dec 10 snapshot taken at `361f10a`, which still listed #37–#56 as draft PRs.

This page is a **navigational snapshot**. The canonical records are:
- the `OT-*` entries in `ops/owner-tasks/README.md` (owner tasks; ADR-10);
- GitHub issues and PRs (development tasks).

New owner tasks get permanent `MBM-TASK-####` IDs **when their issue is created** (D-19, still open). Search for an existing issue first and never reuse an ID. No issue was created for this plan without the owner's approval.

## Status meanings

| Status | Meaning |
|---|---|
| `decision needed` | Waiting on an owner decision in [10](10-owner-decisions.md) |
| `open` | Can be done now |
| `blocked` | Waiting on another task |
| `in progress` | Being worked on |
| `merged (unverified)` | Code is on main with fixture tests; no owner-run evidence yet |
| `verified` | Evidence is recorded |

**Nothing is `verified` because code exists.** Nothing on this page is verified yet.

## Running counts

| | Total | Open | Decision needed | Blocked | In draft PR | Merged (unverified) | Verified |
|---|---|---|---|---|---|---|---|
| Owner tasks | see the [owner dashboard](../../ops/owner-tasks/README.md#owner-dashboard-as-of-2026-12-10) | | | | n/a | n/a | 0 |
| Development tasks (Dec 9 set) | 37 | n/a | n/a | n/a | 1 in progress (DEV-054) | 18 (plus D-42, #57) | 0 |
| Development tasks (Dec 10 set, DEV-1xx) | 21 | n/a | n/a | n/a | 0 | 9 briefs (DEV-100, 101, 110, 120, 125, 126, 132, 140, 141), plus the DEV-130/160/161 schema and API parts, Task Desk, client connectors, connector approvals and Academy practicals | 0 |

Open PRs at this snapshot: none, apart from the DEV-054 draft PR for #22.

## A. Owner tasks

**The owner-task list lives in exactly one place:** [`ops/owner-tasks/README.md`](../../ops/owner-tasks/README.md#owner-dashboard-as-of-2026-12-10). It holds the dashboard, the full register index, what blocks staging, production and each integration, and the exact steps for each task. This page no longer keeps its own copy, so the two can't drift.

## B. Development tasks: December 9 set

| ID | Title | Status | Link |
|---|---|---|---|
| DEV-001, DEV-003 | Portal crash; honest UI copy | merged (unverified) | #25 |
| DEV-004, DEV-005 | Deliveries UI; client-record editing | merged (unverified) | #29 |
| DEV-006, DEV-008, DEV-009 | Audit and System tabs; rollback gate; upload download | merged (unverified) | #28 |
| DEV-007 | Docs corrections (#12) | merged | #26 |
| DEV-010 | Pay link and real checkout (#14) | merged (unverified) | #27 |
| DEV-011 | DocuSeal redirect to the pay link (#15) | merged (unverified) | #33 |
| DEV-012 | Payments pause keeps webhooks (#17) | merged (unverified) | #32 |
| DEV-020 | Design previews | done; approved | #30 |
| DEV-021 | Design system and shell | merged | #31 |
| DEV-051 | Quiz intake and WhatsApp consent (#19) | merged (unverified) | #34 |
| DEV-052 | Google Calendar + Meet (#20) | merged (unverified) | #35 |
| DEV-053 | WhatsApp adapter (#21) | merged (unverified) | #36 |
| DEV-054 | Qualification state machine (#22) | **in progress**: owner RUN Dec 10, 5:04 PM MT; draft PR (not merged) | #22 |
| DEV-002 | Verify vendor facts | blocked | OT-NET-01 |
| DEV-013 | Reconciliation, disputes, partial refunds | merged (unverified); migration 0022 | #51 |
| DEV-030…033 | Overview v2, deal board, forecast, list/import UI | proposed; **overlaps DEV-113/114** (fold in when built) | none |
| DEV-040 | Billing tab v1 | merged (unverified) | #56 |
| D-42 | Only the owner issues and revokes pay links from the client record | merged (unverified) | #57 |
| DEV-041 | Site pay broker → ops | proposed | none |
| DEV-050 | Editable onboarding requirements | proposed | none |
| DEV-055 | Discovery draft and owner briefing | proposed; **overlaps DEV-125**; DEV-054's PR proposes a separate issue | none |
| DEV-060, DEV-061 | KPIs and health; client monthly report | proposed; DEV-170 needs DEV-060 | none |
| DEV-062 | Team person page | merged (unverified) | #53 |
| DEV-070 | LLM adapter and usage ledger | proposed; D-13 | none |
| DEV-071 | Agents tab | **superseded by DEV-150** | none |
| DEV-072, DEV-073 | Agent review packets; eval scenarios | proposed | none |
| DEV-080 | Analytics v2 | proposed | none |
| DEV-090 | Acceptance suite | **superseded by DEV-171** | none |
| DEV-091 | Postgres RLS | proposed (before a second organization) | none |

## C. Development tasks: December 10 set (DEV-1xx)

**Authorized on Dec 10:** DEV-100, DEV-101, DEV-110 and DEV-125. Everything else is `proposed`; the briefs are in [06](06-implementation-briefs.md#december-10-additions-dev-1xx-business-scaling-engine). Decisions are in the [consolidated table](10-owner-decisions.md#december-10-brief-consolidated-decision-table-d-24d-37).

### C.1 Owner priority order, reconciled with the real dependencies

| # | Owner priority | Briefs | Status | Real dependencies | Lane |
|---|---|---|---|---|---|
| 1 | Mobile shell fixes | DEV-100 | merged (unverified) #38 | none | UI |
| 2 | Empty states + New Project from client | DEV-101 | merged (unverified) #39 | none (merge after #38; only PROGRESS conflicts) | UI |
| 3 | Design previews → redesign | DEV-110, DEV-115, then DEV-111 → DEV-112 → DEV-113/114 | DEV-110 merged #40. The owner's Dec 11 final design supersedes the DEV-110 visuals; DEV-115 builds it at `/app/home`. Rolling it out to the rest of the CRM waits for OT-DESIGN-03. | DEV-112 needs D-24 (decided) and D-25 | UI |
| 4 | Universal diagnostic + adaptive discovery | DEV-125, then DEV-126 | merged (unverified): DEV-125 #41, DEV-126 #43 | DEV-126 needs DEV-125's tables; D-36 (built as the recommendation) | Data |
| 5 | Service Catalog | DEV-130 schema, DEV-131 UI | Schema and API merged (#44). Task Desk merged (#46): 137 field-guide workflows importable as drafts, plus one run model for all three modes. Seed waits for OT-BRIEF-01. | The **schema** can start now; the **seed** needs OT-BRIEF-01; prices need D-28. DEV-131 also needs DEV-111. | Data |
| 6 | AI Automation Module Registry | DEV-160, DEV-161 | Schema, API, connectors and installations merged (#44); reusable client connectors (#45) and connector approvals (#49) merged | Schema can start now; seed needs OT-BRIEF-01 | Data |
| 7 | Catalog-driven proposals | DEV-132 | merged (unverified) #50 | DEV-130 (with approved rows) | Data |
| 8 | Scaling Map | DEV-120 (v1), DEV-170 (v2) | v1 merged (unverified) #42 | **v1 uses only existing data**, so it could be pulled earlier; it looks best after DEV-111. v2 needs 125, 132, 151, 161 and DEV-060. | UI |
| 9 | Plan generation | DEV-140, 141, 142 | DEV-140/141 merged #52; Task Desk link and D-29 checkpoint merged #54; DEV-142 proposed | DEV-132; DEV-142 also needs DEV-101 and D-30 | Data |
| 10 | Agent execution infrastructure | DEV-150, 151, DEV-070 | Execution grants and the `authorizeExecution` gate merged (#44); Task Desk runs use it (#46); the rest is proposed | DEV-150 needs DEV-111; live runs need D-13 and OT-AGENT-01 | Agents |
| 11 | Academy + Guided Mode | DEV-121, 122 (plus the Academy inside DEV-150) | Certification by verified practice runs merged (#47); Guided Mode proposed | DEV-111; D-31, D-32 | UI |
| 12 | Integration verification + acceptance | DEV-171 + the staging owner tasks | proposed | Everything above; OT-STAGING-01 onward | All |

**Where the dependencies differ from your order:**
- **5 and 6 can start before 3 finishes.** Their schemas and APIs don't depend on the redesign; only their screens do (DEV-131 needs DEV-111).
- **5's and 6's content** waits for your catalogs (OT-BRIEF-01). Until then the tables exist and stay empty; nothing is invented.
- **8 (Scaling Map v1)** has no hard dependency and could move up if you want it sooner.

**Parallel lanes:**
- **UI lane** (one at a time, because these share the shell files): 100 → 101 → 110 → *your approval* → 111 → 112 → 113/114 → 120 → 121/122.
- **Data lane** (new files, safe to run alongside the UI lane): 125 → 126 → 130 → 160 → 132 → 140/141.
- **Agents lane:** 150/151 after 111.
- **End:** 171.

**Owner direction, Dec 10 (second message):**
- D-19 and D-25…D-37 are decided (option A).
- Start the catalog and module-registry **database foundations** now, and move Scaling Map v1 forward.
- Every service and automation must be executable three ways: by the owner manually, delegated to a human, or by a certified AI agent under a grant. Autonomy grows through certification, scoped permissions, budgets, approval policies and audit logs.
- Integrations are reusable connectors shared across clients.
- **D-29 checkpoint:** after **five real approved diagnostics**, present the evidence and ask the owner whether to make the diagnostic mandatory. It is never switched automatically.

**Field guide (owner directive, Dec 10 night):** reconciled in [13](13-field-guide-reconciliation.md). The whole stack was merged on Dec 10 (owner approval; review addendum applied), in this order:
- #41 (diagnostic, migration 0015)
- → #43 (adaptive questionnaires, 0016)
- → #44 (catalog, registry and execution, 0017)
- → #46 (Task Desk, 0018)
- → #47 (Academy practicals, 0019).

#45 (client connectors, no migration) sits on #44, with #49 (connector approvals, 0021) on it.

#50 (DEV-132, 0020) sits on #47, then #52 (DEV-140/141) and #54 (Task Desk from plan tasks, D-29 checkpoint).

Also merged: #37 (Dec 10 brief reconciliation), #38–#40, #42 (Scaling Map v1), #48 (appointment reminders), #51 (DEV-013 reconciliation; its migration was renamed from 0023 to 0022), #53 (DEV-062 team person page and access removal), #55 (backups and restore drill), #56 (DEV-040 Billing tab) and #57 (D-42).

New owner tasks: OT-FG-01, OT-ACAD-01 and OT-CONN-01. Decisions: D-38, D-39 and D-41 = A; D-40 = no for now (fixture models only; revisit later); D-42 = yes.

**In progress:** DEV-054 (#22), the WhatsApp qualification script, as a draft PR that is not merged. Migration chain on main: 0001–0010 and 0012–0022 (0011 unused); DEV-054 adds 0023.

### C.2 All DEV-1xx briefs

| ID | Title | Priority | Depends on | Owner decision | Status |
|---|---|---|---|---|---|
| DEV-100 | Mobile shell hotfix | P0 | none | none | merged (unverified) #38 |
| DEV-101 | Projects empty state + New Project from client | P0 | none | none | merged (unverified) #39 |
| DEV-110 | Design previews (drawer, sheets, Scaling Map, Explain, catalog) | P1 | none | D-25, D-31, D-34 (D-24 decided) | merged #40 (previews only) |
| DEV-115 | Approved home dashboard at `/app/home` (Dec 11 final design) + global AI workspace | P0 | none | OT-DESIGN-03 (approve the working preview) | draft PR (this branch) |
| DEV-111 | Tokens and UI kit | P1 | DEV-100, DEV-110 + visual approval | none | partly done in DEV-115 (`home.css` tokens); rest waits for OT-DESIGN-03 |
| DEV-112 | Hamburger drawer shell | P1 | DEV-111 | D-24 **decided**, D-25 (see DEV-115: the Dec 11 design puts all navigation in the menu on every width) | proposed; the `/app/home` shell is the model |
| DEV-113 | Overview, Onboarding, Projects restyle | P2 | DEV-111 | none | proposed |
| DEV-114 | Outreach, Team, Analytics, auth, portal restyle | P2 | DEV-111 | none | proposed |
| DEV-120 | Scaling Map v1 | P1 | DEV-111 (soft) | none | merged (unverified) #42 |
| DEV-121 | Explain system | P2 | DEV-111 | D-32 | proposed |
| DEV-122 | Guided Mode and guide library | P2 | DEV-121 | D-32 | proposed |
| DEV-125 | Business profile and diagnostic v1 | P1 | none | D-29 (built as advisory) | merged (unverified) #41 |
| DEV-126 | Adaptive questionnaires | P1 | DEV-125 | D-36 | merged (unverified) #43 |
| DEV-130 | Service catalog schema and seed | P1 | **OT-BRIEF-01** (seed only) | D-27, D-28 | schema and API merged (#44); seed waits for OT-BRIEF-01 |
| DEV-131 | Service catalog UI | P2 | DEV-130, DEV-111 | D-28 | proposed |
| DEV-132 | Catalog-driven proposal builder | P1 | DEV-130 | D-28 | merged (unverified) #50 |
| DEV-135 | Industry playbook packages | P2 | DEV-125, DEV-126, DEV-130 | D-36 | proposed |
| DEV-140 | Generate plans from approved services | P2 | DEV-132 | none | merged (unverified) #52 |
| DEV-141 | Task dependencies, gates, progress | P2 | DEV-140 (soft) | none | merged (unverified) #52 |
| DEV-142 | Project detail v2, templates, practice projects | P2 | DEV-101, DEV-140 | D-30 | proposed |
| DEV-150 | Agent registry and screen | P2 | DEV-111 | D-23, D-26, D-31 | proposed |
| DEV-151 | Run logs, event logs, review queue | P2 | DEV-150 (DEV-070 for live) | D-13 | proposed |
| DEV-160 | Automation module registry | P2 | **OT-BRIEF-01** (seed only) | D-28 | schema and API merged (#44); seed waits for OT-BRIEF-01 |
| DEV-161 | Client module installations | P3 | DEV-160 | none | installations merged (#44); connectors #45, approvals #49 |
| DEV-162 | AI receptionist research and fixture interface | P3 | DEV-160 | D-37 | proposed |
| DEV-170 | Scaling Map v2 | P3 | DEV-120, DEV-125, DEV-132, DEV-151, DEV-161, DEV-060 | none | proposed |
| DEV-171 | Full acceptance suite and evidence pack | P1 at the end | all | D-20 | proposed |
