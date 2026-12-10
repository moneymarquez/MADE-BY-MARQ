# 03. Functional spec: eight sections, the intake journey and the agent lifecycle

**Status:** Proposed for owner review. Nothing in this document is built unless it is marked **exists**.

**Endpoint marks:**
- **(E)**: the endpoint exists at `MADE-BY-MARQ@bbb60aa`. Its permission is already enforced in `server/ops/authz.ts`, as documented in `docs/crm/permissions.md`.
- **(N)**: the endpoint is new and needs a development task.

**Button rule.** Every button in this spec has an endpoint, a permission, a database effect and an audit event. On success it shows the real server result. On failure it shows the server's error code in plain words. The same idempotency key yields the same result.

The plan removes these existing patterns:
- buttons with no server action
- toasts that report success before checking the response (`lib.tsx:146-152`)
- `window.prompt` dialogs

**Shared button behavior:**
- **Mutations** send `Idempotency-Key: <uuid generated when the form opens>`, plus `expectedVersion` where the row is versioned.
- **Failure codes** are `forbidden` (shown as "not found" for scoped records), `conflict_version` ("Someone changed this; reload"), `blocked` (with the blocker list), `step_up_required` (opens the TOTP sheet) and `rate_limited`.
- **Duplicates.** A repeat with the same key returns the original result and writes no second row. Version-guarded edits return `conflict_version`.

---

## 0. Design system

### Tokens

The tokens reuse the website's palette (`src/index.css:11-24`):

| Token | Value | Use |
|---|---|---|
| `--surface` | `#ffffff` (D-01: white) or `#fffdf7` | Page background |
| `--surface-raised` | `#fffdf7` | Cards and sheets |
| `--cream` | `#fff7e6` | Selected rows, the active nav item, empty states |
| `--line` | `#e6d8bd` | Dividers, card borders |
| `--ink` | `#1b1b1b` | Text, primary buttons (charcoal background, cream text) |
| `--ink-2`…`--ink-5` | `#3a3731`, `#4d4940`, `#625c50`, `#776f60` | Secondary text. Use the ramp at no lighter than `#625c50` on white, to stay at or above 4.5:1. |
| `--gold` | `#f4b63d` | Accent fills, focus halo, progress bars, chart series 1. **Never use it as text on white**: about 1.9:1 contrast. |
| `--gold-ink` | `#8a5a00` | Gold-colored text, links and active tab labels (about 5.4:1 on cream) |
| `--ok` / `--warn` / `--err` | To be chosen in DEV-020 against white at 4.5:1 or better. Proposed: `#1f7a45`, `#8a5a00`, `#b42318`. | Status chips. Each chip always carries a text label, never color alone. |
| `--focus` | A 2px `#1b1b1b` outline plus a 4px `rgba(244,182,61,.45)` halo | Every interactive element |

- **Type:** Fraunces Variable for display, Inter Variable for body, both self-hosted (no change). The "MBM Headline" face (`public/fonts/roboto-serif-condensed-bold-headline.woff2`) is used only for the wordmark-scale page title on Overview, if the owner approves it in the previews.
- **Logo:** use `public/brand/wordmark-charcoal.png` (640×148) in the sidebar header and on the login screen, and `public/marq-mark.png` for the collapsed rail and the favicon. The text-only brand at `ops.tsx:120,143` is retired.
- **Components** live in a new `ops-app/src/ui/` folder: Button, IconButton, Field, Select, Sheet (replaces `window.prompt`), Table, Board/Column/Card, Chip, Stat, ProgressRing, Timeline, EmptyState, ErrorState, StepUpSheet and DataQualityBadge. Each component is documented with its states (default, hover, focus, disabled, busy, error).
- **Layout breakpoints:**
  - **Mobile (<700px):** a bottom tab bar with five items (Overview, Outreach, Projects, Billing, More). Boards stack into stage sections, and no dragging is used on mobile.
  - **Tablet (700–1099px):** a collapsible icon rail.
  - **Desktop (≥1100px):** a full sidebar with groups.
- **No generic dashboard tiles.** Every Overview item names a count of real records and opens a filtered list of them. If a count can't be computed, the tile shows "Not available" and the reason. It never shows a zero.
- **Previews first.** Before the restyle, DEV-020 delivers static previews of Overview, the Outreach board, a client record and Billing at three widths, for owner approval (OT-DESIGN-01).

## 1. Navigation and shell

> **Dec 10:** the live groups are Today, Sell, Deliver and Business (`ops-app/src/ui/nav.ts:10-15`). The December 10 brief proposes a left drawer with six groups (Today, Sales, Delivery, Automation, Business, Help); see [12 §12](12-scaling-engine-spec.md#12-navigation-proposed-needs-d-24). It needs D-24. New screens (Scaling Map, Diagnostic, Service Catalog, Automation Modules, Explain, Guided Mode, practice projects) are specified in [12](12-scaling-engine-spec.md).

| Group (sidebar) | Section | Route | Who sees it |
|---|---|---|---|
| Today | Overview | `/app/overview` | owner, manager, staff (staff counts are scoped) |
| Sell | Outreach | `/app/outreach` (board, list and forecast views; `/leads`, `/companies`, `/companies/:id`) | owner, manager, staff (scoped) |
| Deliver | Onboarding | `/app/onboarding` | owner, manager, staff (scoped) |
| Deliver | Projects | `/app/projects`, `/app/projects/:id` | owner, manager, staff (scoped) |
| Business | Billing | `/app/billing` | owner; manager read-only if D-11 allows it |
| Business | Analytics | `/app/analytics` | owner, manager |
| Business | Agents | `/app/agents` | owner, manager (read); owner (approve, pause, revoke) |
| Business | Team | `/app/team`, `/app/team/:memberId` | everyone sees their own profile and checklist; owner sees all |

**Shell rules:**
- Routes stay server-gated (`app.ts:663-668`).
- Hiding a section in the UI is only for clarity. Access is enforced by the server on every route.
- The degraded banner (`ops.tsx:250`) stays, and gains per-integration health: outbox dead letters, webhook last-seen and a test/live badge.
- Client records are never duplicated: one company record, reached from Outreach, Onboarding, Projects and Billing.

## 2. Overview

Each card is a server query in `GET /api/overview` (E, extended in DEV-030). Clicking a card opens the named view with the filter in its URL.

| Card | Source (authoritative) | Opens |
|---|---|---|
| New leads (unreviewed) | `ops.leads` where status is new | `/app/outreach/leads?status=new` |
| Meetings today and in the next 7 days | `ops.appointments` (status confirmed) | `/app/outreach?view=list&meeting=upcoming` |
| Proposals pending (draft, submitted, awaiting client) | `ops.proposal_versions` | list filtered by stage `proposal` |
| Agreements awaiting signature | `ops.agreement_versions` with status sent or client_signed | list filtered by agreement state |
| Payments needing attention | `ops.billing_installments` that are overdue, failed, needs_reconciliation or disputed, plus `provider_receipts` with outcome needs_reconciliation | `/app/billing?queue=attention` |
| Active projects / overdue work | `ops.projects`, `ops.tasks` with due < now and not done | `/app/projects?health=at_risk` |
| Owner approvals | `ops.approvals` pending | the approval queue (exists in Overview today) |
| Agent drafts awaiting review | `ops.agent_runs` with output pending review | `/app/agents?tab=reviews` |
| Integration and worker health | outbox (pending, dead), last webhook per provider, `/readyz` drift | `/app/team?tab=system` (owner) |
| Recent activity | the `recent` audit feed (`analytics.ts:92,112`, returned but not rendered today) | the record |

**Buttons:**

| Button | Endpoint | Permission | Database change | Audit event | Success | Failure | Duplicate |
|---|---|---|---|---|---|---|---|
| Approve / Reject (approval queue) | `POST /api/approvals/:id/decide` (E) | owner + step-up | `approvals.decision`; resumes the subject's job | `approval.decided` | Row leaves the queue; the subject shows its new state | `step_up_required`; `conflict` if already decided | The first decision is final; a repeat returns it |
| Replay dead job | `POST /api/outbox/:id/replay` (E) | owner | New job with `replayed_from` | `outbox.replayed` | Health card count drops | Error shown | One replay per dead job |

**Changes to the reject button:** the reject reason becomes a required field in a Sheet, replacing `window.prompt` at `ops.tsx:262`. The reason is shown on the subject's timeline, which makes the "shown to the requester" claim true.

## 3. Outreach (Pipedrive-quality)

### 3.1 Board, list and forecast

- **Board columns** follow the engagement stages (13 today; see `lifecycle.ts`). The owner chooses names and grouping in D-14. Proposed grouping for display: New lead → Qualifying → Meeting booked → Discovery → Proposal → Agreement → Payment → Won (onboarding). Later stages appear in Onboarding and Projects, not on the sales board.
- **Column header** shows the name, the count and a **total**:
  - The total is the sum of `engagements.value_minor` (N, from the accepted or latest approved proposal: [05](05-data-model-and-migrations.md) M-0010).
  - Each total is labelled with its basis: "proposal value", "estimated (manual)", or "no value" when unknown.
  - Test-mode records are excluded.
- **Card** shows: company name, deal value with its basis, owner avatar or initials, next action with its due chip (overdue, today, upcoming, none), a stage-progress dot row, a waiting-days ring (days since the owner's oldest open item, with a 1-day grace before amber and red after 3 days, adapted from Mastermind), and the last activity time.
- **Moves.** A "Move to…" menu is the accessible primary path. Drag and drop is a desktop enhancement only. Both call `POST /api/engagements/:id/transition` (E):
  - the server validates the move and returns blockers;
  - the card snaps back and lists the blockers on refusal;
  - the UI never moves a card optimistically without reverting on error.
- **List view** filters by stage, owner, status, next-action due, source and value range, plus free-text `q`. The API (`GET /api/pipeline`, `crm.ts:196-221`) already supports most of these; `source` and value are N.
- **Forecast view:**
  - Rows are expected close month by stage.
  - Weighted value = value × stage probability. Probabilities come from D-14 and are stored versioned (M-0010).
  - It is hidden until D-14 is decided. Until then the view says "Forecast needs stage probabilities — owner decision D-14".

**What's backed today vs what needs migrations:**

| Pipedrive element | Backed today | Needs |
|---|---|---|
| Stage, status, owner, next action and due, activity timeline, blockers | **yes** | n/a |
| Deal value | Only on proposal and billing rows | M-0010 `value_minor` + `value_basis` |
| Expected close date, probability, weighted value | no | M-0010 plus D-14 |
| Lost reason | Only in `stage_transitions.reason` | M-0010 `lost_reason_code` (with a free-text reason kept) |
| Avatars | no | M-0011 `memberships.avatar_path` (private storage); initials fallback |
| Labels / tags | no | M-0011 `engagement_labels` |
| Multiple pipelines | no | Deferred; one pipeline is enough for one agency (R-14) |
| Products on deals | no | Deferred; proposal line items cover it |

### 3.2 Lead inbox, companies and the client record

The client record shows:
- the company with its contacts, the primary contact and consents (by channel);
- engagements, the timeline, notes and follow-ups;
- questionnaires, meetings, proposals, the agreement, billing, onboarding and projects;
- **deliveries (drafts awaiting approval)**.

**Buttons:**

| Button | Endpoint | Permission | Database change | Audit event | Success | Failure | Duplicate |
|---|---|---|---|---|---|---|---|
| New deal (company plus first engagement) | `POST /api/clients` (E) then `POST /api/clients/:id/engagements` (E); DEV-031 wraps both as `POST /api/deals` (N) in one transaction | owner, manager, staff | client, contact, engagement (stage lead) | `client.created`, `engagement.opened` | Opens the record | Validation errors per field; `conflict` if the company already has an open engagement (one open per company) | Idempotency key; a matching domain or email offers "open existing" instead of creating a duplicate |
| Edit company | `PATCH /api/clients/:id` (E) | owner, manager; staff scoped | clients row, version+1 | `client.updated` | Saved | `conflict_version` | Version guard |
| Add / edit contact, **set primary** | `POST /api/clients/:id/contacts` (E, the UI must send `isPrimary`) | owner, manager, staff scoped | contacts; unsets the previous primary | `contact.upserted` | Primary badge moves | `conflict_version` | Version guard |
| Set owner / next action / due | `PATCH /api/engagements/:id` (E; no UI today) | owner, manager; staff scoped | engagements | `engagement.updated` | Card updates | `conflict_version` | Version guard |
| Add follow-up / mark done | `POST /api/clients/:id/follow-ups`, `/follow-ups/:fid/done` (E; no UI today) | scoped | follow_ups | `follow_up.created` / `.done` | Shows on the timeline | Error | Key |
| Convert lead | `POST /api/leads/:id/convert` (E) | owner, manager | lead → client + engagement; match-or-create by email or domain | `lead.converted` | Opens the record | `conflict` with a match → "Link to existing" | Converting twice returns the first result |
| Record consent / suppression | `POST /api/consents` (E; no UI) | owner, manager, staff | consents (channel, evidence) | `consent.recorded` | Chip updates | Error | Latest record wins; history kept |
| Lift suppression | `POST /api/consents/:id/lift` (E) | owner, manager | consents | `consent.lifted` | Chip updates | Error | No-op if already lifted |
| Draft a send (email; WhatsApp later) | `POST /api/clients/:id/deliveries` (E) | scoped | deliveries (draft) | `delivery.drafted` | Shows in "Awaiting approval" | `blocked` (no consent, suppressed) | Dedupe per subject and kind |
| **Approve send** | `POST /api/deliveries/:id/approve` (E; **no UI today**, B-07) | per kind (outreach: owner) | delivery → approved; outbox job | `delivery.approved` | "Queued", then "Sent" from the job | Flag off → "Email sending is off (OPS_FLAG_EMAIL)" | One approval per delivery |
| Cancel / retry send | `/cancel`, `/retry` (E) | scoped | deliveries | `delivery.cancelled` / `.retried` | Status updates | Error | Retry is only allowed from failed |
| Import CSV (dry run → apply → rollback) | `/api/imports/dry-run`, `/api/imports/:id/apply`, `/api/imports/:id/rollback` (E; no UI) | dry run: owner, manager; apply and rollback: owner + step-up | import_batches, external_id_map | `import.*` | Shows counts | Row-level errors | Batch dedupe |

## 4. Onboarding

**Readiness** is a checklist with **defined** requirements: the five fixed items today (`commercial.ts:374-380`), owner-editable later (M-0019).

- **Readiness % = accepted ÷ required.** It shows 100% only when every required item is accepted or waived.
- Waivers need a reason and are shown on the timeline.
- Readiness is shown on the engagement card and in the onboarding list.

**Buttons:**

| Button | Endpoint | Permission | Database change | Audit event | Success | Failure | Duplicate |
|---|---|---|---|---|---|---|---|
| Start onboarding | `POST /api/engagements/:id/onboarding` (E) | owner, manager, staff scoped; allowed only after verified payment or authorized manual onboarding | checklist + items | `onboarding.started` | Checklist appears | `blocked: payment_not_verified` | Once per engagement |
| Accept / Return / Waive item | `POST /api/onboarding-items/:id` (E; the action is in the body) | accept and return: scoped; waive: owner, manager | item status | `onboarding.item_*` | Readiness updates | Error | Version guard |
| **Download client upload** | `GET /api/onboarding/items/:id/file` (N; no route today) | scoped | none (signed short-lived URL) | `onboarding.file_viewed` | File opens | 404 if out of scope | n/a |
| Invite client to portal | `POST /api/team/invitations` with `role: client, clientId` (E; no UI) | owner + step-up | invitations | `invitation.created` | Shows the invite link once | Error | One open invitation per email |

## 5. Projects (the scaling hub)

The project page has these tabs:

- **Overview:**
  - scope (the accepted proposal version, read-only) and the strategy note;
  - health (on track, at risk or off track, computed from overdue tasks, blocked milestones and KPI trend, with each reason listed);
  - the next client report date.
- **Milestones:**
  - plan versions (E);
  - milestone progress, **computed** from the done ÷ total weight of linked tasks (DEV-060; today `progress` is never written, R-12).
- **Tasks** for humans and agents (E):
  - assign through the UI (N UI);
  - agent tasks show the run state and the review state.
- **Deliverables:**
  - artifacts and versions (E);
  - **Upload** (N UI) and **Release to client** (E, owner approval).
- **KPIs (N, M-0018):**
  - baseline vs target vs current per metric, using Mastermind's eight-metric scorecard as the default set:
    - monthly revenue
    - leads per month
    - close rate
    - average ticket
    - 90-day repeat rate
    - new reviews per month
    - Google rating
    - response time
  - progress = clamp((now−base)/(target−base), 0, 1), reversed when lower is better;
  - the weakest metric is picked leak-first;
  - **every value records its source and capture date**, and a missing baseline shows "No baseline yet", never 0.
- **Service** (E): service plan, cycles, issues.
- **Reports** (N): a monthly client report draft (what was done, KPI snapshot, next month's plan). It stays a draft until the owner approves it, and is then released through the portal.

**Buttons:**

| Button | Endpoint | Permission | Database change | Audit event | Success | Failure | Duplicate |
|---|---|---|---|---|---|---|---|
| Assign task (person or agent) | `POST /api/tasks/:id/assign` (E) | owner, manager | tasks.assignee | `task.assigned` | Avatar shows | Agent not assigned to the project or capability not certified → `blocked` | Version guard |
| Ask agent for a draft | `POST /api/tasks/:id/agent-run` (E) | owner, manager | agent_runs; usage ledger (N) | `agent.run_*` | "Draft ready for review" **only if** status=completed; otherwise the refusal reason | `refused: budget`, `refused: not_certified`, and similar | One in-flight run per task |
| Upload artifact version | `POST /api/projects/:id/artifacts` (E; N UI) | scoped | artifacts / versions, storage | `artifact.version_added` | Version listed | Size or type error | Content hash dedupe |
| Release to client | `POST /api/artifact-versions/:id/submit` (E) → approval queue | owner + step-up | releases | `delivery.released` | Visible in the portal | Error | One release per artifact version |
| Record KPI snapshot | `POST /api/projects/:id/kpis` (N) | owner, manager | kpi_snapshots | `kpi.recorded` | Chart point | Validation | Per metric per date: the latest wins, with history |

## 6. Team (adapted from Mastermind's People screen and person page)

- **Roster** with filters: everyone, active, onboarding, needs review, suspended, offboarded, invited (adapted from `team/pipeline.ts:66-76`).
- **Person page:**
  - role, status, readiness checklist;
  - assigned companies, projects and tasks;
  - recent activity (from audit, scoped to the actor);
  - sessions, with "sign out everywhere";
  - access grants.
- **Offboarding:** revoke sessions, return open work to the owner, and list the shared credentials **by name** that must be rotated. Never show their values.
- **Audit tab (owner):** `GET /api/audit` (N) with filters (actor, action, outcome, date). This makes OT-AUTH-01's "Team → Audit" step true (B-09).
- **System tab (owner):** `/readyz` status, migrations, flags, provider modes (test/live) and webhook last-seen.

**Buttons:** invite, revoke invitation, change role, suspend, offboard, reactivate, grant or revoke access. All exist as APIs (`/api/team/invitations`, `/invitations/:id/revoke`, `/members/:id/role|status|access`) and require **owner + step-up** with audit. The new UI work is revoke, role change and access grant (N UI).

## 7. Analytics

Every metric shows its **definition**, its **source** table, the **time range** and a **data-quality badge**:
- *complete*;
- *partial*, with the reason (for example "quiz not live yet");
- *test data*: test-mode data is excluded by default and the toggle is labelled.

Definitions extend `docs/crm/metric-dictionary.md` (version bump required).

| Metric | Definition | Source |
|---|---|---|
| Lead sources | Count of `lead.received` by `source` | domain_events |
| Funnel | lead → qualified → meeting → proposal sent → accepted → signed → paid → onboarded, as cohort conversion | domain_events |
| Quiz completion (N) | quiz_started → quiz_completed → contact_given → whatsapp_consent | intake events (M-0012) |
| Meeting booking rate | `appointment.confirmed` ÷ qualified leads | domain_events |
| Proposal acceptance | `proposal.accepted` ÷ proposals sent | domain_events |
| Pipeline value | Σ open engagement value, by stage and by basis | engagements (M-0010) |
| Revenue collected | Σ ledger payments − refunds, livemode only | ledger_entries |
| Outstanding | Σ open and overdue installments | billing_installments |
| Project performance | Health distribution; KPI progress | projects, kpi_snapshots |
| Agent usage and cost | Runs, accepted-draft rate, $ by agent and model | agent_runs, agent_usage (M-0017) |
| Bottlenecks | Median days in stage; stage latencies (already computed, `latencies`, not rendered) | stage_transitions |

**Charts** follow one palette: gold for series 1, charcoal for series 2, then a validated categorical set. Each chart has a table fallback for accessibility.

## 8. Agents

### 8.1 Screens

- **Roster:** the six candidate roles (Assistant, Backend, Design, Marketing, Orchestrator, SEO), each with its lifecycle state from §8.2. Today every role is at "Imported" or earlier.
- **Agent page:**
  - identity and role;
  - knowledge files (with source, review status and reviewer);
  - SOP versions (draft, approved, superseded);
  - training history and evaluations (scenario, rubric scores, reviewer, pass or fail);
  - capabilities (certified, approved by the owner, expiry);
  - project assignments;
  - budget (monthly cap, month to date, last 30 days);
  - model config (provider, model, effort, max tokens; changes need the owner);
  - execution history;
  - drafts awaiting review;
  - **Pause** (owner, immediate);
  - **Revoke capability** (owner + step-up).
- **Reviews queue:** each draft is shown with its inputs, its output and the rubric. Actions are Accept, Request changes (with a reason) or Reject. An accepted draft is still a **draft deliverable**. Client release follows §5.

### 8.2 Lifecycle (no step may be skipped)

| Step | Who | Evidence recorded | Gate |
|---|---|---|---|
| 1. Import | Claude | Source repo@commit, file list, hash | n/a |
| 2. Review | Owner or delegate | Per-file verdict: adapt, defer or reject | Must be done before sanitizing |
| 3. Sanitize | Claude, then the owner checks | Removed sections listed: other businesses, autonomy directives, standing permissions, stale vendor facts | n/a |
| 4. Approve SOP | Owner + step-up | `sop_versions.approved_by/at` (E) | n/a |
| 5. Evaluate | System + human scorer | Scenario set, rubric scores, model and version, cost | Fixture model first; real model only within the approved budget (D-13) |
| 6. Certify | Owner | ≥80% pass on ≥3 repeated sittings with the real model; valid 90 days for that SOP version (EcoDeMarq rule, `certification.ts:6-9`) | Simulated sittings never count |
| 7. Assign capability | Owner + step-up | `agent_capabilities` (E) | Certification is not permission |
| 8. Sandbox test | Owner | Run on a synthetic project; drafts reviewed | No client data |
| 9. Owner approval | Owner | Approval record | n/a |
| 10. Limited activation | Owner | Project assignment, budget, expiry | Pause and revoke always available |

**"Trained" means steps 1–6 are complete.** Importing files does not make an agent trained.

### 8.3 Evaluation rubrics (task quality)

- **Design agent:** brand fidelity (uses approved tokens and logo), hierarchy, responsiveness (three widths), conversion clarity (one primary action per view), accessibility (contrast, focus, labels), feasibility (buildable with the existing stack). Each is scored 0–4; pass requires ≥3 on every item and no zero.
- **Marketing:** factual claims backed or removed; no invented statistics; compliance with the outreach rules; the call to action fits the stage.
- **SEO:** audit rubric accuracy against a known site; no recommendations without evidence.
- **Orchestrator:** correct decomposition; correct approval routing (every consequential action reaches the owner); no self-approval.

### 8.4 Agent folder verdicts

These come from `ecodemarq-workspace@cc5d048`, checked against `docs/crm/agent-inventory.md`.

| Folder | Verdict | Use | Reject or defer |
|---|---|---|---|
| orchestrator | **Adapt** | WORKFLOWS W-01…W-06; instructions §2, §3, §5 approval matrix, §6 escalation; migration test cases as eval seeds | Knowledge base sections on EcoDeMarq and the roadmap; cloud-execution tools; memory |
| marketing | **Adapt (Made by Marq sections only)** | WORKFLOWS Phase 7 and outreach controls; KB 4.3, 4.9, 6.1, 9.x | Defer paid ads (4.6); reject Phase 5, 6.2, 6.3 and health or wellness material |
| seo | **Adapt (rules and rubric)** | Instructions A1–A3, A6, A7, A9, A10; WORKFLOWS A2 audit; WORKING_SUMMARY as an index | **Reject** the verbatim prompt appendices A, B and D (they contain autonomy directives that look like prompt injection); never load the 728 KB knowledge base wholesale |
| design | **Adapt (partial)** | WORKFLOWS W1–W5, W8; Part C quality gates; KB §4, §6, §7 | Defer the "Midnight Ledger" tokens and explorations (KB §3, §11) and the capture automation (W7, W10) |
| assistant | **Defer** (not an MBM agent) | §2.1 safety rules and §2.5 client rules as governance text | Owner-personal memory; the "pre-authorized merge" pattern must not become a rule |
| backend | **Reject as an agent** | §4 security and §9 testing rules as engineering policy | Infrastructure and deploy SOPs, vendor deadline tables, standing commit permission |

All adaptations are **re-authored**, never copied, and stay drafts until steps 2–4 are recorded.

## 9. Intake journey (website → ops)

### 9.1 The ten steps

| # | Step | Where | Record |
|---|---|---|---|
| 1 | Quiz: 4 multiple-choice questions | madebymarquez.com `/#/quiz` (N) | `intake_sessions` (M-0012), events `quiz_started` and `quiz_completed` |
| 2 | Result screen names the likely bottleneck. **No statistics**; every sentence comes from the answers. | site | `segment`, `bottleneck` on the session |
| 3 | Lead created, or safely matched by email or phone hash; never merged automatically into an existing client | ops `POST /api/intake/quiz` (N, brokered) | `leads` (source `website_quiz`), with `lead.received` or `lead.duplicate_received` |
| 4 | Contact details: name, email, phone (optional) | site | same lead |
| 5 | **Separate, unticked** WhatsApp consent checkbox, with the exact text versioned | site | `consents` (channel `whatsapp`, phone-keyed, text version, time, IP hash, user agent) |
| 6 | Book now (two verified slots) **or** "Continue on WhatsApp" (wa.me link) **or** email follow-up | site / ops | `appointments` held, or a WhatsApp thread |
| 7 | Approved follow-ups gather the missing information (2–4 questions) | WhatsApp or email, through deliveries (approval-bound at first; D-15) | `deliveries`, inbound messages |
| 8 | Structured discovery draft (business, offer, average job value, what they've tried, decision maker, goals) | ops; an agent drafts it, a human approves | `questionnaire_submissions` or `discovery_drafts` (M-0016) |
| 9 | A confirmed booking creates a unique Google Meet link | ops calendar adapter | `appointments.conference_url`, provider event id |
| 10 | Owner briefing before the call (quiz answers, discovery draft, company facts, suggested questions) | ops, delivered by email to the owner 2 hours before | `briefings` (draft) |

### 9.2 Quiz candidates

**Candidate A** (refined from the #18 draft, with the fabricated statistic removed):
1. *What's holding the business back most right now?*
   - Not enough new customers
   - People inquire but don't buy
   - I'm doing everything myself
   - Our online presence undersells us
2. *Where do most new customers find you?*
   - Word of mouth
   - Google search / Maps
   - Social media
   - Paid ads
   - Not sure
3. *When someone reaches out, how fast do they usually hear back?*
   - Within an hour
   - Same day
   - A day or more
   - It depends / not tracked
4. *How soon do you want this fixed?*
   - This month
   - In 1–3 months
   - Just exploring

**Candidate B** (oriented around the operation):
1. *Which describes your week?*
   - Chasing leads
   - Juggling admin
   - Fixing the website / socials
   - Steady but stuck
2. *How do you track customers today?*
   - Spreadsheet or notes
   - A CRM we barely use
   - A CRM we use well
   - Nothing yet
3. *What would matter most in 90 days?*
   - More booked calls
   - Higher close rate
   - Time back
   - A site that looks the part
4. *Budget range for fixing it?*
   - Under $2k
   - $2–5k
   - $5–15k
   - Not sure yet

**Recommendation: Candidate A.**
- It maps directly onto the scorecard metrics: leads, close rate, response time, presence.
- Question 3 produces an honest, answer-based bottleneck ("Slow replies lose interested buyers — you said it usually takes a day or more").
- Question 4 gives urgency for routing.
- Candidate B's budget question works better on the discovery call than in a cold quiz.

**Segments:**
- **Lead gap:** Q1 = customers, or Q2 = not sure.
- **Conversion gap:** Q1 = don't buy, or Q3 = a day or more.
- **Capacity gap:** Q1 = doing everything.
- **Presence gap:** Q1 = undersells.

**Next step by urgency:** "This month" → offer two slots. "1–3 months" → offer slots plus WhatsApp. "Exploring" → email the result, with no call push.

**Result copy rule:** name the bottleneck and the reason from their own answers, and offer the 20-minute walkthrough. No percentages, no "businesses like yours" claims, no guarantees. The owner approves the final copy (D-16).

### 9.3 The quiz supplements the 23-question audit; it does not replace it

- **Front door:** the quiz becomes the front door, with the buttons "Get my bottleneck" and "Book a call". The 23-question audit stays as the **deeper, optional** step, offered on the result screen ("Want the full audit? 10 minutes") and sent as a link after booking.
- **Existing audit data is kept:**
  - It is stored server-side as drafts and sessions, with the result cached in the browser (`src/auditStore.ts`).
  - It is imported once by OT-DATA-01 and `readLegacyWebsite` into `leads`, with source `website_audit`.
  - The audit route, its tables and its exports are kept until an owner-approved retirement.
- **Running cost:** the audit's analysis runs a paid model call per submission (`src/auditStore.ts:11`). That cost stays behind the site backend's existing mode and needs a budget under D-13 when the backend is turned on.
