# 06. Sequenced implementation briefs

**Status:** Proposed. **None of these briefs is authorized.** Each one becomes buildable only when the owner creates or labels a `claude-ready` issue (or an approved RUN issue) for it.

## Rules for every brief

- Work on a new branch.
- Run all local checks: `npm run lint`, `npx tsc -b`, `npx tsc --noEmit -p tsconfig.server.json`, `npm test`, `npm run build`, `npm run build:ops`.
- Tests use fixtures only.
- Open a draft PR. No merge and no deploy.
- Never use a live key or send a real message.
- Record evidence in `docs/crm/PROGRESS.md`.
- "Done" means the acceptance criteria are shown by tests. "Verified" additionally needs the owner-run evidence named in the brief.

## Phase order

Reliability work does not wait for visual polish. Phase 0 and Phase 2 go before the restyle.

| Phase | Briefs | Can start |
|---|---|---|
| 0. Access, staging, P0 fixes | DEV-001…009 | Now (on authorization) |
| 1. Design foundation | DEV-020 (previews), DEV-021 (system + shell, after OT-DESIGN-01) | DEV-020 now |
| 2. Billing foundation | DEV-010, DEV-011, DEV-012, DEV-013, DEV-040, DEV-041 | DEV-010 now; the others follow their dependencies |
| 3. Outreach | DEV-030, DEV-031, DEV-032, DEV-033 | After DEV-021, or earlier with the current theme if the owner prefers |
| 4. Lead conversion | DEV-051…055 (issues #19–#22) | After D-09, D-10, D-15, D-16 and the site-backend decision |
| 5. Agents | DEV-070…073 | DEV-072 (review documents) now; DEV-070 after D-13 |
| 6. Ops polish | DEV-050, DEV-060, DEV-061, DEV-062, DEV-080 | After Phase 3 |
| 7. End-to-end acceptance | DEV-090, plus the owner-run staging journeys | After Phases 2 and 4 |

---

## Phase 0: access, staging and P0 fixes

### DEV-001: Fix the portal crash on proposals (B-01), P0

- **Scope:** `ops-app/src/portal.tsx` reads `line_items.items` and the `plan`. The server's portal projection (`server/ops/portal.ts`) returns a normalized `{ items, plan }` with a typed contract.
- **Acceptance:** a client with a sent proposal sees its line items and plan in the portal; the browser test at three viewports passes axe.
- **Tests:** a new browser test "client portal with proposal"; a unit test of the projection shape.
- **Dependencies:** none. **Owner steps:** none.

### DEV-002: Verify vendor facts (research only)

- **Scope:** re-check every [official excerpt], [third party] and [unverified] row in [04](04-integration-research.md) against the vendor pages, then update 04 with dates.
- **Acceptance:** each row is relabelled with a source URL and an access date.
- **Dependencies:** the network allowlist, or the owner pasting the pages (OT-NET-01).

### DEV-003: Honest UI copy and results (B-06)

- **Scope:**
  - `useAction` shows the server outcome. A refused agent run shows its refusal reason.
  - Remove the "Approve the send in the client record" and "The calendar adapter confirms it" copy until those features exist.
  - Reschedule takes a duration.
  - Remove the dead `awaiting_approval` branch.
  - Replace `window.prompt` with a Sheet, and show the reject reason on the subject's timeline.
- **Acceptance:** for each message, a test shows that the copy matches the API result.

### DEV-004: Deliveries UI (B-07)

- **Scope:** the client record gets an "Outbound" panel: drafts, approve, cancel and retry, with status. Overview counts drafts awaiting approval.
- **Acceptance:**
  - Outreach approval requires the owner.
  - With `OPS_FLAG_EMAIL` off, the panel says so and does not report "sent".
  - A browser test approves a fixture send.

### DEV-005: Client-record editing

- **Scope:** UIs for:
  - creating and editing a company;
  - setting the primary contact (send `isPrimary`);
  - the engagement's owner, next action and due date;
  - adding follow-ups and marking them done;
  - archiving contacts;
  - recording consent and lifting a suppression.
- **Acceptance:** the "primary contact with email" blocker can be cleared from the UI, shown by a browser test.

### DEV-006: Team → Audit and System tabs (B-09)

- **Scope:** `GET /api/audit` (owner, filters, paging, redacted as stored) and a System tab (readiness, migrations, flags, provider modes, last webhook per provider).
- **Acceptance:** denied requests are visible in the Audit tab. OT-AUTH-01's step 9 becomes true.

### DEV-007: Correct the docs

- **Scope:**
  - Issue #12: `ops.madebymarquez.com` in OT-LOGIN-01, OT-AUTH-01 and related docs.
  - OT-STRIPE-01 and issue #16 refund expectation: a paid installment shows as `refunded` (applied).
  - OT-EMAIL-01: the "provider-confirmed" status depends on an email webhook (not built) and on the deliveries UI.
  - PROGRESS.md: mark PRs #8, #11 and #13 merged.
- **Acceptance:** documentation only; no stale statement remains (reviewed with grep).
- **Authorization:** issue #12 is already `claude-ready`. The rest needs approval.

### DEV-008: Gate the rollback CLI (B-11)

- **Scope:** `rollback` requires `--approval-ref` and `--confirm <migration-id>`, writes an audit row, and refuses in production without `OPS_ROLLBACK_APPROVAL_REF`.
- **Acceptance:** a test refuses rollback without the approval reference.

### DEV-009: Staff download of onboarding uploads

- **Scope:** `GET /api/onboarding-items/:id/file` returns a short-lived signed URL. It is scoped and audited.
- **Acceptance:** an out-of-scope staff member gets 404; the download is audited.

---

## Phase 1: design foundation

### DEV-020: Design previews for owner approval

- **Scope:** static, clickable previews (no data, no deploy) of Overview, the Outreach board, the client record and Billing, at 390, 820 and 1440 px, in the light white-and-gold system ([03 §0](03-functional-spec.md#0-design-system)) with the real wordmark. Two variants are shown: white surface and cream surface (D-01).
- **Acceptance:**
  - every text and background pair is at least 4.5:1;
  - previews are delivered as screenshots plus an HTML file;
  - **the owner approves** (OT-DESIGN-01).

### DEV-021: Design system and shell

- **Scope:**
  - `ops-app/src/ui/` components and tokens;
  - sidebar groups, tablet rail and mobile bottom bar;
  - the wordmark;
  - the login screen restyle;
  - fix the comment (B-14).
- **Acceptance:** the existing browser tests pass at three viewports with axe; there are no visual regressions in the portal.
- **Dependencies:** OT-DESIGN-01.

---

## Phase 2: billing foundation

### DEV-010: Stable pay link and real checkout (issue #14; B-02, B-03, B-04)

- **Scope:**
  - M-0009 `pay_links`.
  - Staff action "Copy pay link" for an installment (owner, manager): mints or rotates the link, shows it once, audited.
  - `POST /api/pay/summary` and `/api/pay/session`: broker secret plus origin check, constant-time compare, bare 404 on any mismatch, rate limit.
  - The session reuses the open Checkout Session for that installment, or mints one on demand. This works for **any** installment, so installments 2+ no longer stall.
  - `ui_mode: embedded_page`; `return_url = <site>/#/pay/return?session_id={CHECKOUT_SESSION_ID}`.
  - The return page only displays "We're confirming your payment" and polls the summary.
- **Acceptance:**
  - Amounts are never accepted from the browser.
  - A revoked or expired link → `unavailable`.
  - Installment 2 can be paid after installment 1.
  - An expired session is re-minted.
  - Test-mode and live-mode mismatch → `unavailable`.
  - The return page never marks anything paid.
- **Tests:** fixture Stripe adapter; a browser test of the full fixture pay path.
- **Owner steps:** OT-STRIPE-01 (sandbox keys, webhook secret).
- **Dependencies:** none.

### DEV-041: Point the site pay broker at ops (ADR-02)

- **Scope:** `PAY_UPSTREAM=ecodemarq|ops`, `OPS_BILLING_URL` and `OPS_BROKER_SECRET`, and the outbound allow-list widened to the ops origin. Then a separate PR removes the EcoDeMarq upstream after D-21.
- **Acceptance:** the broker unit tests cover both upstreams; the default is unchanged.

### DEV-011: DocuSeal redirect to the pay link, plus webhook hardening (issue #15; B-10)

- **Scope:**
  - `completed_redirect_url=<site>/#/pay/<token>` for the client submitter.
  - `OPS_DOCUSEAL_PAUSE_SENDS`.
  - Webhook verification: HMAC `X-Docuseal-Signature` if the plan supports it (DEV-002), otherwise a per-org secret path segment plus re-reading the submission from the API.
  - A `not_signed` check on the pay summary.
- **Acceptance:** paying before signing → "Please sign first"; a forged webhook is rejected and audited.
- **Owner steps:** OT-DOCUSEAL-01.
- **Dependencies:** DEV-010.

### DEV-012: Payments pause that keeps webhooks (issue #17; B-05)

- **Scope:**
  - `OPS_PAYMENTS_PAUSE` blocks minting and new sessions only.
  - With payments unconfigured, the webhook stores the receipt as `rejected` and returns 200, never 503.
  - A `/readyz` live/test banner.
  - A live-readiness runbook.
- **Acceptance:** a test shows that a paid webhook during a pause is applied.
- **Dependencies:** DEV-010.

### DEV-013: Reconciliation, disputes and partial refunds (B-12)

- **Scope:**
  - M-0020.
  - `charge.dispute.created/closed` write ledger holds and reversals.
  - Partial refunds set `refunded_minor`.
  - A daily reconciliation job compares Stripe objects with the ledger (read-only API) and opens `reconciliation_items`.
  - Handle the `checkout.session.async_payment_*` events.
- **Acceptance:** a fixture test for each event; the ledger sum equals Stripe's for a fixture month.

### DEV-040: Billing tab v1

- **Scope:**
  - Balances by engagement.
  - Schedules and installments with their state.
  - Pay-link status (issued, opened, expired, revoked).
  - Checkout status, history, refunds and disputes.
  - The reconciliation queue.
  - CSV export.
  - A test/live badge.
  - Owner-only actions (D-11): rotate or revoke a link, resolve a reconciliation item with a note.
- **Never included:** no "mark paid" button and no refund button. Refunds are issued in the Stripe Dashboard, then arrive by webhook.
- **Acceptance:** each action is audited; manager access follows D-11.

---

## Phase 3: Outreach

### DEV-030: Overview v2

- **Scope:** the cards and filters in [03 §2](03-functional-spec.md#2-overview); render the `recent` feed; integration health.
- **Acceptance:** every card's count equals its filtered list in a test; there are no placeholder numbers.

### DEV-031: Deal board

- **Scope:**
  - M-0010 and M-0011.
  - Board columns with totals and their basis.
  - Cards as specified in [03 §3.1](03-functional-spec.md#31-board-list-and-forecast).
  - "Move to…" plus drag on desktop; server-validated moves that revert on refusal.
  - The New deal sheet (`POST /api/deals`).
  - Avatars with an initials fallback.
- **Acceptance:** keyboard-only moves work; a refused move shows the blockers; mobile has no drag.

### DEV-032: Forecast view

- **Scope:** expected close by month, weighted by approved stage probabilities.
- **Dependencies:** D-14.

### DEV-033: List, lead inbox and import UI

- **Scope:** filters (q, owner, status, due, source, value); lead triage (convert, disqualify with a reason, link to an existing record); CSV import dry run → apply → rollback.

---

## Phase 4: lead conversion (issues #18–#23)

| Brief | Issue | Scope | Dependencies |
|---|---|---|---|
| DEV-051 | #19 | Quiz page (Candidate A, owner-approved copy), result screen, contact + **separate unticked** WhatsApp consent, `/api/intake` site broker → ops `POST /api/intake/quiz`, match-or-create lead, owner notification draft. M-0012. | D-16, D-17 (site backend), D-10 (the consent text names the channel) |
| DEV-052 | #20 | `GoogleCalendarProvider` (freeSlots, reserve, cancel), holds (M-0014), watch + sync + nightly reconcile, Meet link polling, offer rules | D-09, OT-CAL-01 |
| DEV-053 | #21 | `MetaWhatsAppProvider`, inbound webhook (HMAC), threads and window (M-0013), template registry, send gate, STOP and `user_preferences` → suppression, `OPS_FLAG_WHATSAPP` | D-10, OT-WA-01, OT-LEGAL-01 |
| DEV-054 | #22 | Qualification state machine (M-0015), approve-each or auto mode (D-15), two-slot offer from DEV-052, handoff | DEV-051…053 |
| DEV-055 | none | Discovery draft (agent drafts, human approves), owner briefing email 2 hours before the call (M-0016) | DEV-052, DEV-070 (optional; works without an agent as a template) |

**Acceptance for the funnel:**
- There is no path that sends without consent.
- An opt-out at any point stops all sends.
- Two offered slots are always freshly verified.
- Booking is idempotent under double clicks.
- The fixture E2E covers quiz → booked → briefing.

---

## Phase 5: agents

| Brief | Scope | Acceptance | Dependencies |
|---|---|---|---|
| DEV-072 | Review packets for the six folders: per-file verdicts ([03 §8.4](03-functional-spec.md#84-agent-folder-verdicts)), sanitized re-authored SOP drafts for orchestrator, marketing, SEO and design | Owner review recorded per folder (OT-AGENT-02); nothing loaded as live | none (documents only) |
| DEV-073 | Evaluation scenarios and rubrics per role (Design rubric in [03 §8.3](03-functional-spec.md#83-evaluation-rubrics-task-quality)); fixture runs | Rubric scoring is reproducible; simulated sittings are marked as not counting | DEV-072 |
| DEV-070 | `LLMProvider` + Anthropic adapter (official SDK), M-0017 usage ledger, pre-flight budget check, spend-limit error handling, price table versioning | No call happens without budget headroom; a cap error stops the run and alerts; zero outbound calls in tests | D-13, OT-AGENT-01 (key in a dedicated workspace) |
| DEV-071 | Agents tab ([03 §8.1](03-functional-spec.md#81-screens)) with lifecycle state, reviews queue, pause and revoke | The lifecycle cannot skip steps; pause takes effect on the next run | DEV-070 (the tab works in fixture mode without it) |

---

## Phase 6: ops polish

| Brief | Scope | Dependencies |
|---|---|---|
| DEV-050 | Owner-editable onboarding requirements (M-0019), readiness % on cards | none |
| DEV-060 | Project hub: milestone progress computed from tasks, health with reasons, KPI baseline/target/snapshots (M-0018) using the eight default metrics | none |
| DEV-061 | Monthly client report draft → owner approval → portal release | DEV-060 |
| DEV-062 | Team person page, roster filters, offboarding checklist (credential names only), access grant and role change UI | DEV-006 |
| DEV-080 | Analytics v2: definitions, sources, ranges, data-quality badges, charts with table fallback, livemode split (B-13), quiz funnel, agent cost; metric dictionary version bump | DEV-051, DEV-070 for those rows |

## Phase 7: end-to-end acceptance

### DEV-090: Acceptance suite and evidence pack

- **Scope:** a fixture E2E for the whole lifecycle, website → reporting; a staging runbook for the owner-run journeys in [09](09-test-plan.md); an evidence template.
- **Acceptance:** the fixture suite is green; the owner signs off on the staging journeys (#16, #23).

### Later: DEV-091 Postgres RLS (M-0021)

Before a second organization or any direct client database access.

---

# December 10 additions: DEV-1xx (Business Scaling Engine)

**Status:** proposed. **None of these briefs is authorized.** The sequence follows the December 10 redesign brief, as quoted in the v1.0 master brief. Four briefs are marked **(added)**. The brief's sequence had no home for the diagnostic, adaptive questions, playbooks or receptionist research that §4, §6.3 and the universal amendment require.

Specs live in [12](12-scaling-engine-spec.md), and decisions in [10](10-owner-decisions.md) (D-24…D-37).

**Fields used in every brief:**
- **Scope**
- **Deps** (dependencies)
- **Files**
- **DB**
- **UI**
- **Perms** (permissions)
- **Flags**
- **Accept** (acceptance tests)
- **Fail** (failure tests)
- **Decide** (owner decisions)
- **Evidence**
- **Rollback**
- **Done** (definition of done)

**Defaults that apply to every DEV-1xx brief unless it says otherwise:**
- **Rollback** is a revert of the PR, plus the migration's `.down.sql` where there is one.
- **Done** means all of these:
  - The acceptance and failure tests pass in CI.
  - Axe shows 0 violations at 390, 820 and 1366 wide.
  - A PROGRESS.md entry is added, and the owner-task register is updated.
  - The PR is a draft until the owner reviews it.
- **Flags:** no new sending path. Any new outbound path gets its own `OPS_FLAG_*`, default off.

## Phase 0: immediate usability repairs

### DEV-100: Mobile shell hotfix
- **Scope:** fix the defects listed in [11 §1.2](11-reconciliation-2026-12-10.md#12-partially-implemented) without changing the approved navigation model:
  - `viewport-fit=cover`
  - safe-area insets on all sides
  - a **fixed** bottom bar with page padding below it
  - `100dvh` with a `100vh` fallback
  - 16px inputs (no iOS zoom)
  - the More sheet as a real modal: backdrop, focus trap, `inert` background, scroll lock, Sign out reachable
  - a phone header that drops the duplicate title
  - a `.between` utility
- **Deps:** none.
- **Files:** `ops-app/index.html`, `ops-app/portal.html`, `ops-app/src/ui/ops.css`, `ui/tokens.css`, `ui/shell.tsx`, `ops.tsx`, `styles.css`, `tests/ops/browser.test.ts`.
- **DB:** none.
- **UI:** the same nav items and groups.
- **Perms:** unchanged.
- **Flags:** none.
- **Accept:**
  - Phone 390×844: the bottom bar is at the viewport bottom at scroll 0 and at the end of the page.
  - The last content is never hidden under the bar.
  - Every input's computed font size is at least 16px.
  - The More sheet traps Tab and returns focus on close; the page behind it is `inert`.
  - The viewport meta includes `viewport-fit=cover`.
- **Fail:** Escape closes the sheet; a resize to desktop closes the sheet; staff still cannot see Analytics.
- **Decide:** none (bug fixes to the approved design).
- **Evidence:** screenshots at three widths in the PR.
- **Rollback:** revert.
- **Done:** as default.

### DEV-101: Projects empty state and New Project from client
- **Scope:**
  - Replace dashed one-line empty states with a shared `EmptyState`: a title, one sentence on why it is empty, and the next step as a button or link.
  - A **New Project** button on Projects opens a sheet:
    - It lists engagements in the user's scope at `onboarding` or later that have no project.
    - It shows each one's prerequisites (accepted proposal, onboarding complete) as met or unmet, from the server.
    - **Create** calls the existing `POST /api/engagements/:id/project`.
  - Templates and practice come later (DEV-142).
- **Deps:** none (soft: DEV-100).
- **Files:** `ops-app/src/lib.tsx`, `ops.tsx`, `panels.tsx`, `server/ops/delivery.ts` (a read-only `projectCandidates` query), `server/ops/app.ts` (`GET /api/project-candidates`), tests.
- **DB:** none.
- **UI:** the button sits in the Projects header; the empty state explains "Projects start after a client accepts a proposal and finishes onboarding".
- **Perms:**
  - The candidates list is scoped like the client record.
  - Create keeps its existing rules: `assertClientAccess` plus the delivery prerequisites.
- **Flags:** none.
- **Accept:**
  - An eligible engagement creates a project.
  - An ineligible one shows its unmet prerequisites, and Create is disabled.
  - A repeat call replays (E).
  - Staff see only their scoped clients.
- **Fail:**
  - A forged POST for an unmet engagement returns the existing 409.
  - Out-of-scope returns 404.
- **Decide:** none.
- **Evidence:** a browser test.
- **Rollback:** revert.
- **Done:** as default.

## Phase 1: design and navigation

### DEV-110: New design previews and owner approval
- **Scope:**
  - Static previews in `docs/crm/design-previews/` (same method as DEV-020) for: the drawer at three widths (C-1); the optional pinned desktop sidebar; sheets; empty states; the Scaling Map (company and client); the Explain sheet; the New Project sheet; the Service Catalog list and detail.
  - Planned-vs-live styling.
- **Deps:** none.
- **Files:** `docs/crm/design-previews/*`.
- **DB:** none.
- **UI:** previews only.
- **Perms:** n/a.
- **Flags:** n/a.
- **Accept:** 0 axe violations in the capture script; every preview labelled "Preview: not live".
- **Fail:** n/a.
- **Decide:** D-24, D-25, D-31, D-34.
- **Evidence:** the owner's written choice recorded in OT-DESIGN-02.
- **Rollback:** n/a.
- **Done:** OT-DESIGN-02 closed.

### DEV-111: Tokens and reusable UI kit
- **Scope:** add these components:
  - `LargeTitle`
  - `InsetList` and `InsetRow`
  - `Sheet` (bottom on phone, side on wider screens)
  - `ConfirmSheet`, replacing `AskDialog` visually while keeping its API
  - `SearchField`, `FilterChips`
  - `Chip` (status, planned)
  - `Progress` (bar and ring with a text value)
  - `EmptyState` (from DEV-101)
  - `Skeleton`
  - `Toast` (polite live region; errors stay inline)
  - `GuideCard`
  - `prefers-reduced-motion` support on all animation
- **Deps:** DEV-110 (for look), DEV-100.
- **Files:** `ops-app/src/ui/*`, `lib.tsx`.
- **DB:** none.
- **UI:** a kitchen-sink page in fixture or dev mode only.
- **Perms:** n/a.
- **Flags:** none.
- **Accept:**
  - Each component has keyboard and axe coverage in a browser test.
  - Toasts never carry the only copy of an error.
  - Reduced motion removes transitions.
- **Fail:** focus returns to the opener when a Sheet closes.
- **Decide:** none.
- **Evidence:** screenshots.
- **Rollback:** revert.
- **Done:** as default.

### DEV-112: Hamburger drawer shell
- **Scope:**
  - Replace the bottom bar and icon rail with a left drawer at all widths, with an optional pinned desktop sidebar per D-25.
  - Use the new groups ([12 §12](12-scaling-engine-spec.md#12-navigation-proposed-needs-d-24)) and keep the routes.
  - An item appears only when its screen exists.
- **Deps:** DEV-111; D-24 (**hard**).
- **Files:** `ui/shell.tsx`, `ui/nav.ts`, `ops.css`, `ops.tsx`, the browser test.
- **DB:** none.
- **UI:** a hamburger button in a compact header that shows the current section title.
- **Perms:** role visibility unchanged; server gates unchanged.
- **Flags:** none.
- **Accept:**
  - The drawer opens and closes with the button and with Escape.
  - Focus is trapped; the first item is focused; the background is `inert`.
  - The nav order matches the groups.
  - Staff do not see Analytics, Billing or Automation items.
- **Fail:** a deep link to a hidden section still shows "denied" (E).
- **Decide:** D-24, D-25.
- **Evidence:** screenshots at three widths.
- **Rollback:** revert. The bottom-bar code is kept until the owner signs off.
- **Done:** as default.

### DEV-113: Overview, Onboarding and Projects restyle
- **Scope:** apply the DEV-111 components:
  - Overview tiles with real counts and empty states.
  - Onboarding readiness as a progress ring with a text percentage.
  - Project detail sections as inset groups; milestone progress shown as "x of y tasks done", computed on the server from tasks (closes R-12 for display).
- **Deps:** DEV-111.
- **Files:** `ops.tsx`, `panels.tsx`, `server/ops/delivery.ts` (progress query).
- **DB:** none.
- **UI:** as the previews.
- **Perms:** unchanged.
- **Flags:** none.
- **Accept:**
  - Counts equal SQL counts in the test.
  - Progress equals done ÷ total linked tasks.
  - A milestone with no tasks shows "No tasks yet", not 0%.
- **Fail:** n/a.
- **Decide:** none.
- **Evidence:** screenshots.
- **Rollback:** revert.
- **Done:** as default.

### DEV-114: Outreach, Team, Analytics and authentication restyle; portal light theme
- **Scope:**
  - Restyle these screens.
  - Move the portal and the public questionnaire to the light tokens and the wordmark (C-10).
  - Use the DEV-111 Search and Filter components on Outreach and Audit.
- **Deps:** DEV-111.
- **Files:** `ops.tsx`, `record.tsx`, `portal.tsx`, `styles.css`, login pages.
- **DB:** none.
- **UI:** as the previews.
- **Perms:** unchanged; portal isolation tests kept.
- **Flags:** none.
- **Accept:** axe 0; the portal contrast table is regenerated; the existing portal tests pass.
- **Fail:** n/a.
- **Decide:** none.
- **Evidence:** screenshots.
- **Rollback:** revert.
- **Done:** as default.

## Phase 2: Scaling Map and education

### DEV-120: Scaling Map v1
- **Scope:**
  - The company map and the client map ([12 §5](12-scaling-engine-spec.md#5-scaling-map)), built from existing tables only: engagements, blockers, approvals, tasks, releases and the manifest.
  - Phases are display groups.
  - Each map has a list-view equivalent.
- **Deps:** DEV-111 (soft), DEV-110 (look).
- **Files:**
  - New `server/ops/scalingmap.ts`.
  - Routes `GET /api/scaling-map` and `GET /api/engagements/:id/scaling-map`.
  - New `ops-app/src/scalingmap.tsx`.
  - Tests.
- **DB:** none.
- **UI:** the company map under Today; the client map as a tab on the client record.
- **Perms:**
  - Company map: owner and manager.
  - Client map: scoped like the client record (staff see only their clients).
- **Flags:** none.
- **Accept:**
  - Counts per stage equal open engagements by stage, with `is_demo` excluded.
  - Each bottleneck lists the engagement's real blocker text.
  - Every node has a `source`.
  - Planned items are styled as planned and labelled.
- **Fail:**
  - Staff calling the company map get 403.
  - Out-of-scope client gives 404.
  - An empty organization shows the empty state, not zeros presented as data.
- **Decide:** D-24 (where it sits in the nav).
- **Evidence:** a browser test plus screenshots.
- **Rollback:** revert.
- **Done:** as default.

### DEV-121: Explain system
- **Scope:**
  - `guides` table and API (read for all internal roles; write and approve for the owner).
  - An `Explain` control on screen titles, map nodes, approvals and modules.
  - The "happening now" answer comes from the live record.
  - Seed **draft** guides for the existing screens.
- **Deps:** DEV-111.
- **Files:** `server/ops/guides.ts`, `app.ts`, `ops-app/src/explain.tsx`, a migration.
- **DB:** `guides` (M-0015 in [05](05-data-model-and-migrations.md)).
- **UI:** a side sheet with the eight answers; drafts are labelled.
- **Perms:**
  - Read: owner, manager, staff.
  - Edit and approve: owner.
- **Flags:** none.
- **Accept:**
  - The approved version shows; a draft shows the "Draft guide, not reviewed" badge.
  - The live answer cites its `source`.
  - Version history is kept.
- **Fail:** staff editing a guide returns 403.
- **Decide:** D-32 (depth and approval).
- **Evidence:** a test.
- **Rollback:** revert plus down.
- **Done:** as default.

### DEV-122: Guided Mode and guide library
- **Scope:**
  - A per-user Guided Mode toggle, plus step overlays for the ten workflows in the brief §11.
  - A Help → Guides library listing every guide with its status.
  - Overlays point at real controls and never act.
- **Deps:** DEV-121.
- **Files:** `ops-app/src/guided.tsx`, `memberships.preferences`.
- **DB:** `memberships.preferences jsonb` (in M-0015).
- **UI:** step cards; dismissible; keyboard reachable.
- **Perms:** each user changes only their own toggle.
- **Flags:** none.
- **Accept:**
  - With the toggle on, the Add-a-lead overlay steps through the real form.
  - The payment guide is available only on a practice project or in fixture mode.
- **Fail:** with Guided Mode on, an action still needs the normal approvals.
- **Decide:** D-32.
- **Evidence:** a browser test.
- **Rollback:** revert.
- **Done:** as default.

### DEV-125 (added): Business profile and diagnostic v1
- **Scope:**
  - `business_profiles`, `diagnostics`, `diagnostic_findings`, `diagnostic_recommendations` and `diagnostic_roadmap_items` ([12 §1](12-scaling-engine-spec.md#1-universal-business-diagnostic)), with a staff-authored diagnostic editor and the report view.
  - Owner approval (new approval kind `diagnostic`, hash-bound).
  - A soft readiness note on the proposal step.
  - **No agent drafting yet.**
- **Deps:** none (soft: DEV-130 for linking recommendations to services; until then recommendations are free text).
- **Files:** `server/ops/diagnostics.ts`, `approvals.ts` (new kind), `app.ts`, `ops-app/src/diagnostic.tsx`, a migration, tests.
- **DB:** M-0016.
- **UI:** a Diagnostic tab on the client record.
- **Perms:**
  - Draft: owner, manager, scoped staff.
  - Approve: owner plus step-up.
- **Flags:** none.
- **Accept:**
  - An idea-stage profile with no financial history can be completed; missing metrics are `unknown` findings.
  - Every recommendation needs a rationale and at least one finding (or is marked human-added with a rationale).
  - Approval binds the content hash; editing after approval creates a new version.
- **Fail:**
  - Approving a stale hash is refused.
  - Staff outside scope get 404.
  - Industry text containing an unknown industry is accepted, because there is no enum.
- **Decide:** D-29.
- **Evidence:** tests.
- **Rollback:** revert plus down.
- **Done:** as default.

### DEV-126 (added): Adaptive questionnaires
- **Scope:**
  - Extend question JSON with `key`, `section`, `dimension`, `showIf`, `requiredIf`, `exclusive` and `appliesTo`.
  - A composer that builds a version from the universal core plus situation modules plus optional playbook modules.
  - Server-side evaluation on submit; retired keys are never reused (a test enforces it).
  - Draft extra-question modules for unknown industries, owner-approved before sending.
- **Deps:** DEV-125 (dimensions).
- **Files:** `server/ops/questionnaires.ts`, `ops-app/src/portal.tsx` (guest form), tests.
- **DB:** `question_modules` (in M-0016).
- **UI:** owner module editor; guest form shows and hides questions.
- **Perms:**
  - Owner approves modules.
  - Guests are limited to their pinned version (E).
- **Flags:** none.
- **Accept:**
  - Hidden questions are dropped on submit.
  - `requiredIf` is enforced on the server.
  - A version is pinned per link (E).
  - A business with no playbook still gets the core and situation modules.
- **Fail:** a client tampering with `showIf` cannot make a hidden answer count; reusing a retired key fails validation.
- **Decide:** D-36.
- **Evidence:** tests.
- **Rollback:** revert plus down.
- **Done:** as default.

## Phase 3: service catalog and proposals

### DEV-130: Service catalog schema and seed data
- **Scope:**
  - `service_catalog_items` ([12 §3](12-scaling-engine-spec.md#3-universal-service-catalog)) with versions and an owner approval per version.
  - An importer that reads the **owner-supplied** Business Scaling Task Catalog (OT-BRIEF-01) into **draft** rows, keeping `phase` and `complexity` separate.
  - **No prices invented:** where the source has no number, the field is null and `price_status=unapproved`.
- **Deps:** OT-BRIEF-01 (**hard** for seeding; the schema can ship without it), D-27, D-28.
- **Files:** `server/ops/catalog.ts`, `scripts/import-catalog.ts`, a migration, tests.
- **DB:** M-0017.
- **UI:** none (DEV-131).
- **Perms:**
  - Read: internal roles.
  - Edit drafts: owner and manager.
  - Approve: owner plus step-up.
- **Flags:** none.
- **Accept:**
  - The import is idempotent (re-running adds no duplicates).
  - Every row cites its source section.
  - The approval records who approved it and when.
  - Codes are unique; a retired code cannot be reused.
- **Fail:**
  - A malformed source row is reported, not skipped silently.
  - A price change after approval creates a new version.
- **Decide:** D-27, D-28.
- **Evidence:** import report counts equal the source counts.
- **Rollback:** revert plus down.
- **Done:** as default.

### DEV-131: Service catalog interface
- **Scope:**
  - Delivery → Service Catalog: list with search and filters (family, phase, complexity, situation, approval status).
  - Detail view with all fields and version history.
  - Edit a draft; submit for approval.
- **Deps:** DEV-130, DEV-111.
- **Files:** `ops-app/src/catalog.tsx`, `app.ts`.
- **DB:** none.
- **UI:** `unapproved` prices are shown as "Estimate, not approved".
- **Perms:** as DEV-130.
- **Flags:** none.
- **Accept:** filters combine; history shows every version.
- **Fail:** staff editing returns 403.
- **Decide:** D-28.
- **Evidence:** a browser test.
- **Rollback:** revert.
- **Done:** as default.

### DEV-132: Catalog-driven proposal builder
- **Scope:**
  - Proposal options (up to three) built from catalog lines and diagnostic recommendations ([12 §7](12-scaling-engine-spec.md#7-proposal-builder-with-tiers)).
  - Server totals per option; the client picks one option on acceptance.
  - The billing schedule is built from the picked option.
- **Deps:** DEV-130, DEV-125 (soft).
- **Files:** `server/ops/commercial.ts` (`priceProposal` per option), `app.ts`, `panels.tsx`, `portal.tsx`, tests.
- **DB:** M-0018 (`proposal_versions.options`, `accepted_option`).
- **UI:**
  - A builder with add, remove and reprice.
  - Unapproved prices are flagged.
  - Totals come only from the server.
- **Perms:** unchanged (E).
- **Flags:** none.
- **Accept:**
  - A version with no options behaves exactly as before (all existing proposal tests pass).
  - The accepted hash covers the picked option.
  - Submit is blocked by an unresolved blocker finding, a missing prerequisite or a zero total.
- **Fail:**
  - A browser-supplied total is refused (E).
  - Picking an option not in the version returns 422.
  - An unapproved catalog price without owner confirmation is refused at approval.
- **Decide:** D-28.
- **Evidence:** tests plus a portal browser test.
- **Rollback:** revert plus down.
- **Done:** as default.

### DEV-135 (added): Industry playbook packages
- **Scope:**
  - `playbooks` ([12 §11](12-scaling-engine-spec.md#11-industry-playbooks-optional-packages)), matching suggestions, and attaching a playbook to a business profile.
  - Six **draft** starter playbooks with no claims of regulatory fact; regulatory items are marked `specialist_needed`.
  - The learning-loop proposal flow.
- **Deps:** DEV-125, DEV-126, DEV-130.
- **Files:** `server/ops/playbooks.ts`, a migration, tests.
- **DB:** M-0019.
- **UI:** a suggestion chip on the profile; owner approval.
- **Perms:**
  - Owner approves.
  - Staff propose.
- **Flags:** none.
- **Accept:** see the unknown-industry acceptance test in [09 §6](09-test-plan.md#6-scaling-engine-acceptance-dec-10-brief).
- **Fail:** no code path requires a playbook.
- **Decide:** D-36.
- **Evidence:** tests.
- **Rollback:** revert plus down.
- **Done:** as default.

## Phase 4: project planning

### DEV-140: Generate plans from approved services
- **Scope:**
  - A draft plan version from the accepted option's services (`project_template`) and the approved diagnostic's roadmap.
  - Dependencies from prerequisites and the template `dependsOn`; cycle detection.
  - Goes through the existing plan approval (E).
- **Deps:** DEV-132.
- **Files:** `server/ops/delivery.ts`, tests.
- **DB:** none, beyond the catalog.
- **UI:** a "Generate draft plan" button on the project.
- **Perms:** owner and manager.
- **Flags:** none.
- **Accept:**
  - The generated plan equals the template expansion.
  - Approval creates tasks exactly once (E).
  - Each task carries its role and capabilities.
- **Fail:** a cycle is rejected with its path; generating with no accepted option is refused.
- **Decide:** none.
- **Evidence:** tests.
- **Rollback:** revert.
- **Done:** as default.

### DEV-141: Task dependencies, gates and progress
- **Scope:**
  - Dependency edges in the UI.
  - Blocked tasks show which prerequisite they wait for.
  - Gates (approvals) shown on the timeline.
  - Milestone and project progress computed on the server.
  - Health with reasons (on track, at risk, off track).
- **Deps:** DEV-140 (soft).
- **Files:** `delivery.ts`, `ops.tsx`.
- **DB:** none (dependencies exist, E).
- **UI:** a dependency list per task.
- **Perms:** unchanged.
- **Flags:** none.
- **Accept:** health reasons cite the overdue or blocked items; progress equals the computation.
- **Fail:** starting a task with an unmet prerequisite is refused (E).
- **Decide:** none.
- **Evidence:** tests.
- **Rollback:** revert.
- **Done:** as default.

### DEV-142: Project detail v2, templates and practice projects
- **Scope:**
  - Tabbed project detail ([03 §5](03-functional-spec.md#5-projects-the-scaling-hub)).
  - New Project → From a template (preview; apply only through the gates).
  - New Project → Practice: the practice client, with `is_demo` enforcement in the outbox, providers and `agentGate`.
- **Deps:** DEV-101, DEV-140.
- **Files:** `delivery.ts`, `jobs.ts` (`wrapProvider` demo refusal), `academy.ts` (`agentGate` demo refusal), `ops.tsx`, tests.
- **DB:** none beyond `clients.is_demo` (E).
- **UI:** the practice banner is on every page of a practice project.
- **Perms:** owner and manager create practice projects.
- **Flags:** none.
- **Accept:**
  - A practice project is created without commercial steps, with the reason "practice" recorded.
  - It is excluded from analytics and the company map.
- **Fail:**
  - A delivery, payment, signature or agent model call for a practice client is refused **at the provider layer**, even with every flag on (test sets them all on).
  - Applying a template to an unpaid engagement is refused.
- **Decide:** D-30.
- **Evidence:** tests.
- **Rollback:** revert.
- **Done:** as default.

## Phase 5: agents

### DEV-150: Agent registry and screen
- **Scope:**
  - Automation → Agents roster: every role with its kind, lifecycle step, status, budget, assignments and last run.
  - Agent page per [03 §8.1](03-functional-spec.md#81-screens).
  - The role fields from [12 §9.1](12-scaling-engine-spec.md#91-academy-additions-per-role).
  - Backend shown as "Builder".
  - Academy certification stays inside the agent page.
- **Deps:** DEV-111; D-23, D-26, D-31.
- **Files:** `academy.ts`, `ops.tsx`, a new `agents.tsx`, a migration (role fields).
- **DB:** M-0020.
- **UI:** planned roles styled as planned.
- **Perms:**
  - Read: owner and manager.
  - Pause: owner and manager.
  - Revoke and assign: owner plus step-up (E).
- **Flags:** `OPS_FLAG_AGENT_ACTIONS` unchanged (default off).
- **Accept:** a role cannot show "Trained" before lifecycle step 6; pause takes effect on the next run.
- **Fail:** staff get 403.
- **Decide:** D-23, D-26, D-31.
- **Evidence:** tests.
- **Rollback:** revert plus down.
- **Done:** as default.

### DEV-151: Run logs, event logs and review queue
- **Scope:**
  - `dispatch_requests` with a unique idempotency key.
  - The Orchestrator dispatch loop ([12 §9.2](12-scaling-engine-spec.md#92-orchestrator-dispatch-dev-151)).
  - A review queue screen (accept, request changes, reject).
  - An append-only run log view.
- **Deps:** DEV-150; DEV-070 (for real model runs; fixture runs work without it).
- **Files:** a new `server/ops/dispatch.ts`, `academy.ts`, `ops-app/src/agents.tsx`, a migration.
- **DB:** M-0020.
- **UI:** the queue on Overview for owners.
- **Perms:** owner and manager review.
- **Flags:** `OPS_FLAG_AGENT_ACTIONS`.
- **Accept:**
  - The same task dispatched twice yields one run.
  - A revision links the new run to the old one.
  - A task is marked done only after human acceptance plus evidence.
- **Fail:**
  - A proposed external action becomes an approval request and is not executed.
  - Budget exhausted gives `refused: budget`.
  - An uncertified agent gives `refused: not_certified`.
- **Decide:** D-13.
- **Evidence:** tests.
- **Rollback:** revert plus down.
- **Done:** as default.

## Phase 6: automation modules

### DEV-160: Automation module registry
- **Scope:**
  - `automation_modules` ([12 §4](12-scaling-engine-spec.md#4-ai-automation-module-registry)) and an importer for the owner-supplied AI Automation Catalog (OT-BRIEF-01).
  - The twelve priority modules as rows, with an honest `implementation_status`.
  - Automation → Modules screen.
- **Deps:** OT-BRIEF-01 (seeding), DEV-111.
- **Files:** `server/ops/modules.ts`, a migration, a UI.
- **DB:** M-0021.
- **UI:** planned modules styled as planned.
- **Perms:** as the catalog.
- **Flags:** none.
- **Accept:** only modules whose code exists on main can be `available`; a test lists them.
- **Fail:** marking a module `available` with no code reference is refused.
- **Decide:** D-28.
- **Evidence:** tests.
- **Rollback:** revert plus down.
- **Done:** as default.

### DEV-161: Client module installations and setup checklists
- **Scope:**
  - `client_module_installations` with the eight states and the server-enforced transitions in [12 §4.3](12-scaling-engine-spec.md#43-transitions-server-enforced).
  - Checklist evidence; pause.
- **Deps:** DEV-160.
- **Files:** `modules.ts`, a UI, tests.
- **DB:** M-0021.
- **UI:** a per-client Modules tab.
- **Perms:** owner approves; owner plus step-up goes live.
- **Flags:** each module's own flag (default off).
- **Accept:**
  - Fixture tests never count toward `live`.
  - `live` requires the flag, a non-fixture provider and consent.
  - Pause blocks the next action.
- **Fail:** skipping a state is refused; a practice client can never go `live`.
- **Decide:** none.
- **Evidence:** tests.
- **Rollback:** revert plus down.
- **Done:** as default.

### DEV-162 (added): AI receptionist research and interface (no provider build)
- **Scope:**
  - A provider comparison (voice, telephony, recording consent, per-minute cost, latency, languages, human transfer). Every price is labelled unverified until checked.
  - The `VoiceAgentProvider` interface and a **fixture** implementation, with the call-flow tests from [12 §4.5](12-scaling-engine-spec.md#45-ai-receptionist-provider-independent-design-research-before-any-build).
  - No real provider.
- **Deps:** DEV-160; OT-NET-01 for current prices (otherwise unverified).
- **Files:** `docs/crm/plan/04-integration-research.md`, `server/ops/voice.ts` (fixture), tests.
- **DB:** none (call records come later, with D-37).
- **UI:** none.
- **Perms:** n/a.
- **Flags:** `OPS_FLAG_VOICE` (default off).
- **Accept:**
  - The fixture handles after-hours, booking through the DEV-052 rules, transfer, the voicemail fallback and the minute cap at 80% and 100%.
- **Fail:** a provider error goes to voicemail; with no consent, recording is off.
- **Decide:** D-37, OT-LEGAL-02.
- **Evidence:** tests plus the matrix.
- **Rollback:** revert.
- **Done:** as default.

## Phase 7: integration and acceptance

### DEV-170: Scaling Map v2
- **Scope:** add the diagnostic, services, modules, agents, KPIs (DEV-060) and the outcome comparison to both maps.
- **Deps:** DEV-120, DEV-125, DEV-132, DEV-151, DEV-161, DEV-060.
- **Files:** `scalingmap.ts`, `scalingmap.tsx`.
- **DB:** none.
- **UI:** as the previews.
- **Perms:** as DEV-120.
- **Flags:** none.
- **Accept:** every node is traceable to a row; "No KPIs recorded" where there are none.
- **Fail:** n/a.
- **Decide:** none.
- **Evidence:** screenshots.
- **Rollback:** revert.
- **Done:** as default.

### DEV-171: Full acceptance suite and evidence pack
- **Scope:**
  - The 24-step synthetic scenario and the negative tests ([09 §5](09-test-plan.md#5-dec-10-end-to-end-synthetic-scenario)).
  - The unknown-industry test ([09 §6](09-test-plan.md#6-scaling-engine-acceptance-dec-10-brief)).
  - A staging acceptance checklist.
  - Supersedes DEV-090's scope and keeps its ID as an alias.
- **Deps:** everything above.
- **Files:** `tests/ops/acceptance.test.ts`, `docs/crm/evidence/TEMPLATE.md`.
- **DB:** none.
- **UI:** none.
- **Perms:** n/a.
- **Flags:** all on in fixture mode only.
- **Accept:** green in CI with zero outbound calls (the harness asserts that).
- **Fail:** each negative case asserts the refusal code.
- **Decide:** D-20.
- **Evidence:** CI run link plus the owner's staging sign-off.
- **Rollback:** n/a.
- **Done:** owner sign-off.

## Dependency graph (DEV-1xx)

```
DEV-100 ─┬─ DEV-101 ─────────────────────────────┐
         └─ DEV-111 ─┬─ DEV-112 (D-24) ──────────┤
DEV-110 ─────────────┤                           │
                     ├─ DEV-113, DEV-114         │
                     ├─ DEV-120 ───────────────┐ │
                     ├─ DEV-121 ─ DEV-122      │ │
DEV-125 ─ DEV-126 ───┼─ DEV-135                │ │
OT-BRIEF-01 ─ DEV-130 ─ DEV-131                │ │
            └ DEV-132 ─ DEV-140 ─ DEV-141      │ │
                                └ DEV-142 ─────┤ │
DEV-111 ─ DEV-150 ─ DEV-151 (DEV-070 for live) │ │
OT-BRIEF-01 ─ DEV-160 ─ DEV-161, DEV-162       │ │
                         DEV-170 ◄─────────────┘ │
                         DEV-171 ◄───────────────┘
```

**Can run in parallel without merge conflicts:**
- DEV-125 (server-only, new files) alongside DEV-111 (UI kit).
- DEV-130 (schema) alongside DEV-120 (map; new files).

**Must be serialized:**
- DEV-112 and DEV-113/114: they share `ops.tsx` and `ops.css`.
- DEV-132 and DEV-140: they share `commercial.ts` and `delivery.ts`.
