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
