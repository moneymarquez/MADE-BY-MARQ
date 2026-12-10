# 01. Current-state audit

> **Superseded for current state (Dec 10):** this audit describes `bbb60aa`. For main at `361f10a`, with the four labels Implemented / Partially implemented / Planned / Verified, read [11](11-reconciliation-2026-12-10.md). The defects in §3 that are fixed are marked there.

**Date:** 2026-12-09. **Audited revisions:**
- `MADE-BY-MARQ@bbb60aa` (main, the merge of PR #13)
- `mastermind-by-marq@c16464f`
- `ecodemarq@58f32f7` (main)
- `ecodemarq-workspace@cc5d048`
- `madebymarq-workspace@9bca889` (main; PR #1 branch at `e7c86b5`)

This was a read-only audit. Nothing was deployed and no live service was called.

**Evidence labels:**
- **confirmed**: read in code, or proved by a named test.
- **inferred**: follows from code that was read but not run.
- **unverified**: needs a live service, a vendor page I could not fetch, or the owner.

**Citation form:** `repo@commit:path:line`. Citations without a repository name refer to `MADE-BY-MARQ@bbb60aa`.

> **Do not confuse a passing test suite with a working integration.** All 238 tests in `tests/ops/*` and `tests/*` run against Postgres 16 with **fixture providers** or **stubbed HTTP**. No Stripe, DocuSeal, Resend, Supabase Auth, Supabase Storage, calendar or model call has been shown to work against a real service.

---

## 1. Status in five columns

Column meanings:
- **Implemented**: code exists.
- **Fixture-tested**: an automated test exercises it with fixtures.
- **Real-integrated**: a non-fixture adapter has been shown to work against the real service.
- **Deployed**: there is evidence it runs on a server.

The **Missing** column lists the largest gap for each capability.

| Capability | Implemented | Fixture-tested | Real-integrated | Deployed | Missing |
|---|---|---|---|---|---|
| Partner login: password, TOTP (aal2), sessions, step-up, invitation-only signup, recovery | yes, `server/ops/app.ts:227-370`, `server/ops/auth/*` | yes, `tests/ops/partner-login.test.ts`, `auth-team.test.ts` | **no**. The Supabase adapter (`server/ops/auth/idp.ts`) is unverified live, including the recovery factor listing (`docs/crm/PROGRESS.md:35`) | **no evidence** | Invitation revoke/role-change UI; Team → Audit view |
| Team lifecycle (invite, activate, suspend, offboard, readiness) | yes, `server/ops/team.ts` | yes | n/a | no evidence | Person page, access grant, client invites |
| Companies, contacts, notes, follow-ups, timeline | yes, `server/ops/crm.ts` (timeline union at `:255-273`) | yes, `outbox-crm.test.ts` | n/a | no evidence | UI to create or edit companies, add follow-ups, set the primary contact |
| Lead inbox, convert, CSV/legacy import | yes, `crm.ts` | yes | Legacy-site read only | no evidence (OT-DATA-01 open) | Import UI; **no live site → ops lead ingest** |
| Pipeline: 13 stages, blockers, versioned transitions | yes, `server/ops/lifecycle.ts:40-104` | yes, `lifecycle.test.ts` | n/a | no evidence | Value, close date, probability, board view, filters beyond stage |
| Questionnaires (templates, hashed links, autosave, analysis) | yes, `server/ops/questionnaires.ts` | yes | Analyzer is **always fixture** (`server/ops/providers.ts:384-399`) | no evidence | Template/rotate/submissions UI |
| Appointments | yes, `server/ops/appointments.ts` | yes | **none**: there is no real calendar adapter (`providers.ts:187`) | no evidence | Availability engine, Google adapter (issue #20) |
| Email deliveries (approval-bound) | yes, `server/ops/deliveries.ts` | yes; Resend adapter only against a stub (`tests/ops/adapters.test.ts`) | **no** | no evidence | **No deliveries UI**; no email webhook, so `confirmDelivery` (`deliveries.ts:146`) is never called |
| Proposals (server pricing, owner approval, acceptance hash) | yes, `server/ops/commercial.ts:25-66` | yes | n/a | no evidence | The portal crashes when rendering one (see §3, B-01) |
| Agreements via DocuSeal | yes, `commercial.ts:150-230` | stub only | **no** | no evidence | `completed_redirect_url` (issue #15); the webhook uses a shared header, not HMAC (`providers.ts:304`) |
| Billing: Stripe Checkout per installment | yes, `commercial.ts:236-344`, `providers.ts:311-350` | stub only | **no** | no evidence | Real checkout URL never stored (B-02); wrong return URL (B-03); installments 2+ stall (B-04) |
| Countersign / manual onboarding | yes, `commercial.ts:349-409` | yes | n/a | no evidence | n/a |
| Onboarding checklist | yes (five fixed items, `commercial.ts:374-380`) | yes | Storage adapter only against a stub | no evidence | Staff cannot download client uploads (no route) |
| Projects, plans, tasks, dispatch, artifacts, releases, service cycles | yes, `server/ops/delivery.ts` | yes | n/a | no evidence | KPIs; milestone `progress` is never written; no artifact-upload or task-assign UI |
| Academy / agents | yes, `server/ops/academy.ts`, `seed.ts` | yes, `academy.test.ts` | The model is **always fixture** (`providers.ts:222`) | no evidence | Agents tab, usage ledger, real adapter |
| Analytics / overview | yes, `server/ops/analytics.ts` | yes | n/a | no evidence | Charts, value, forecast, cash, quiz funnel; `recent`, `latencies` and `agentQuality` are computed but not shown |
| Outbox, worker, replay | yes, `server/ops/outbox.ts`, `jobs.ts` | yes | n/a | no evidence | n/a |
| Migrations 0001-0008, backup/restore | yes, `server/ops/db.ts` | yes, `migrations.test.ts`, `backup.test.ts` (CI) | n/a | **unverified**: issue #16 claims staging `/readyz` returned 200 with 7 migrations, but OT-STAGING-01 is `open` | Rollback CLI is not approval-gated (`server/ops/main.ts:56-59`) |
| Client portal | yes, `server/ops/portal.ts`, `ops-app/src/portal.tsx` | partial: the only test client has no proposal | n/a | no evidence | B-01 crash; Pay button only in fixture mode |
| Website Partner Login link | yes, `src/components/Chrome.tsx:77,103` | yes, `tests/browser.test.ts` | n/a | unverified | `VITE_PARTNER_LOGIN_URL` unset; the domain decision (issue #12) is not yet in the docs |
| Website pay page (`/#/pay/<token>`) | yes, `src/pages/Pay.tsx`, `worker/lib/pay.ts` | yes (broker unit tests) | **no**. It depends on EcoDeMarq endpoints that exist **only on an unmerged local branch** (`ecodemarq` `claude/prj-004-embedded-checkout`; see §4) | unverified | Ops-owned pay link (issue #14) |
| Website lead capture (23-question audit, booking) | yes, `src/pages/Audit.tsx`, `worker/router.ts` | yes | Needs a site backend; the default `auto` resolves to `disabled` without Supabase variables (`server/config.ts:14-29,89-106`) | unverified whether production runs disabled | Quiz; ingest into ops |

**Owner-task evidence:** every OT-* "Evidence / date" field reads `_none yet_` (`ops/owner-tasks/README.md:85,105,131,161,181,212,251,271,286,319,330`). No owner task is `verified`.

---

## 2. Claims in the second master brief, checked against current code

All 15 claims were checked. Thirteen are correct as stated. Two need a correction or a qualifier:

- **Claim 10 (webhook events): the list is correct, but the docs' refund expectation is wrong.** A `charge.refunded` on a **paid** installment marks it `refunded`, writes a negative ledger entry and records `applied` (`commercial.ts:330-334`). Only a refund on an unpaid installment records `needs_reconciliation`. OT-STRIPE-01 and issue #16 both expect "needs reconciliation", which will fail. **Fix the docs, not the code** (DEV-007).
- **Claim 14 (site backend runs disabled): only partly verifiable.** The mode exists and is the no-credentials default. Whether the deployed site runs disabled is **unverified**.

The other thirteen are confirmed:

1. **The Outreach list has only a stage filter.** This is a UI limit: the API already supports `q`, `owner`, `status` and `nextActionDue` (`crm.ts:196-221`; UI at `ops-app/src/ops.tsx:298-323`).
2. **No deal value, close date, probability or avatar.** Value exists only on `proposal_versions.total_minor` (`0003_commercial.sql:131`) and `billing_schedules.total_minor` (`:193`).
3. **Stage moves go through `/transition` with blockers.** The path is linear, and `closed` needs a reason.
4. **Onboarding and Projects are thin, and there are no KPIs.** Milestone `progress` is never written.
5. **Team has invites, readiness and the Academy.** The Academy is empty until `seed-academy` runs. There is no person page or audit view.
6. **Analytics has no charts, value or forecast.**
7. **The calendar is fixture-only.** With the flag off, bookings are confirmed internally (`appointments.ts:47-53`).
8. **`consents` and `leads.source` lack WhatsApp and quiz values** (`0002_crm.sql:135,193`), and consent is keyed by email.
9. **The ops app is dark `#0b0a08` with a text-only brand** (`ops-app/src/styles.css:8`, `ops.tsx:120,143`).
11. **Pricing uses inline `price_data` with no Products** (`providers.ts:318-320`).
12. **One Checkout Session per installment.** This is incomplete in practice: see B-04.
13. **`OPS_STRIPE_MODE` and immutable livemode** (`server/ops/config.ts:153-169`; trigger at `0003_commercial.sql:224-234`).
15. **The pay page brokers to EcoDeMarq** (`src/pages/Pay.tsx:13-17`, `worker/lib/pay.ts:92,302`). The ops CRM has no connection to it.

**Stale statements found:**
- `docs/crm/PROGRESS.md:39` still says PR #8 is "not merged, not deployed". It is merged; this plan's PROGRESS entry corrects it.
- OT-LOGIN-01 still lists the domain as open (`ops/owner-tasks/README.md:25,91`). The owner decided `ops.madebymarquez.com` (issue #12, `claude-ready`, not yet done).

---

## 3. Defects found (confirmed by reading code; none executed against a live service)

| ID | Severity | Defect | Evidence | Planned fix |
|---|---|---|---|---|
| B-01 | **P0** | **The client portal crashes once a client has a proposal.** `portal.tsx` calls `.map` on `line_items`, but the server stores it as the object `{items, plan}`, so React throws and the portal Home is blank at the money step. | `ops-app/src/portal.tsx:62`; `server/ops/commercial.ts:64`; `server/ops/portal.ts:28` | DEV-001 |
| B-02 | **P0** | **No pay link outside fixture mode.** The Stripe session `url` is dropped, and `checkoutUrlFor` returns `null` unless the provider mode is fixture. A real client sees no Pay button. | `commercial.ts:266-274` | DEV-010 (issue #14) |
| B-03 | **P0** | **The Stripe return URLs point to a route the Pay page doesn't handle.** | `providers.ts:323-324` sends `${siteOrigin}/#/pay?status=returned|cancelled`; `src/pages/Pay.tsx:49` only accepts `/pay/<token>` and `/pay/return` | DEV-010 |
| B-04 | **P0** | **Installments 2+ never get a checkout.** Only installment 1 is enqueued. Later installments open with no job, and an expired session clears `checkout_ref` but the dedupe key blocks re-issue. A multi-payment plan stalls silently after the first payment. | `commercial.ts:255,317,323` (re-issue block inferred) | DEV-010 (mint on demand) |
| B-05 | P1 | **Turning off `OPS_FLAG_PAYMENTS` returns 503 to Stripe webhooks**, so a pause delays recording real payments. | `server/ops/app.ts:612` | DEV-012 (issue #17) |
| B-06 | P1 | **Misleading UI copy.** These messages describe controls or outcomes that don't exist (see the list below). | `panels.tsx:84,131,144,145,343`; `ops.tsx:262` | DEV-003 |
| B-07 | P1 | **No deliveries UI.** Every outreach, calendar and questionnaire send is drafted but can never be approved from the app. | absence in `ops.tsx`/`panels.tsx`; API at `app.ts` deliveries routes | DEV-004 |
| B-08 | P1 | **The primary contact can't be set from the UI** (`isPrimary` is never sent). The "questionnaire needs a primary contact with email" blocker may be unfixable. | grep: no file in `ops-app/src` sends `isPrimary` (confirmed); the API accepts it (`app.ts:417`, `crm.ts:117-131`). Whether the blocker is then unfixable is inferred | DEV-005 |
| B-09 | P1 | **OT-AUTH-01 tells the owner to check "Team → Audit", which doesn't exist.** | `ops/owner-tasks/README.md:85` | DEV-006 |
| B-10 | P2 | **The DocuSeal webhook has no HMAC or replay window.** | `providers.ts:161,304` | DEV-011 (after the plan's signature check is confirmed) |
| B-11 | P2 | **The rollback CLI is not approval-gated.** | `server/ops/main.ts:56-59` | DEV-008 |
| B-12 | P2 | **Disputes write no ledger entry, and refunds are full-installment only.** The ledger can drift from Stripe. | `commercial.ts:330-344` (inferred) | DEV-013 |
| B-13 | P2 | **The Analytics billing table ignores `livemode`**, so test and live rows can look duplicated. | `ops.tsx` Analytics (inferred) | DEV-080 |
| B-14 | P3 | **A stylesheet comment says "System fonts"**, but the app self-hosts Fraunces and Inter. | `ops-app/src/styles.css:1,11-12` | DEV-021 |

**B-06 copy problems:**
- `panels.tsx:144` says "Approve the send in the client record", but no such control exists.
- `panels.tsx:131` says "The calendar adapter confirms it", but with the flag off the appointment is confirmed internally.
- `panels.tsx:343` shows "Agent run finished" even when the run was refused (`lib.tsx:146-152` ignores the result).
- `ops.tsx:262` says the reject reason is "shown to the requester", but it never is. It also uses `window.prompt`.
- `panels.tsx:145` hardcodes a 30-minute reschedule.
- `panels.tsx:84` references a nonexistent `awaiting_approval` status.

---

## 4. Cross-repository facts

**EcoDeMarq: the only runtime dependency (confirmed)**
- The website's pay broker POSTs to `ECODEMARQ_BILLING_URL/api/billing/embed/{summary,session}` (`worker/lib/pay.ts:92,302-312`).
- Disabled-backend mode allow-lists exactly that origin (`server/outbound.ts:12-27`).
- Those endpoints, the owner `embed-link` route and migration 027 exist **only on the local, unmerged EcoDeMarq branch `claude/prj-004-embedded-checkout`**. They are not on `ecodemarq@58f32f7`. Whether that branch is pushed is unverified.
- Against an EcoDeMarq built from main, the Made by Marq pay page would get 404s and show "unavailable" (inferred).
- The ops CRM (`server/ops/*`) makes **no** calls to EcoDeMarq. The only references are provenance comments.

**EcoDeMarq: what exists, for reference only (port concepts, not code)**
- **Billing:** a sign → pay → countersign flow; a 256-bit pay token stored as SHA-256 with TTL and rotation; a 23-hour Stripe idempotency window with `needs_reconcile`; dispute auto-suspend; a live-mode approval reference.
- **Lead rubric (not implemented):** the 100-point rubric exists only as text (`ecodemarq@58f32f7:docs/handoffs/EDM-002-madebymarq-bpo.md:18,72-73`).
- **Proposal readiness:** weights 10/15/10/20/10/5/15/15, capped at 99 until every check passes (`server/src/agency/readiness.ts:41-76`).
- **Academy:** action-class authorization (`server/src/academy/autonomy.ts:30-52`) and certification rules: 90 days, ≥80% pass, ≥3 repeats, live evidence only (`certification.ts:6-9`).

**Mastermind-by-MARQ: a UX reference only (confirmed paths)**
- `MadeByBoard.tsx` (six-step board, waiting-days ring, Launch gate), `madebyJourney.ts`, `staleDeal.ts`, `leadTemperature.ts`.
- `PeopleScreen.tsx`, `PersonPage.tsx`, `src/team/pipeline.ts`, `TeamPortal.tsx`, `src/team/access.ts`.
- `src/data/scorecard.ts`: eight metrics; progress = clamp((now−base)/(target−base), 0, 1); weakest metric chosen leak-first.
- `src/data/monthlyReport.ts`, `ClientReportsTab.tsx`.
- **What not to copy:**
  - Booking sets `text_consent: true` (`worker/lib/outreach/booking.ts:53`).
  - SMS replies bypass the live gate, with no START/HELP and no quiet hours (`worker/handlers/sms.ts:52-117`).
  - `window.prompt`/`alert`; ignored update errors (`MadeByBoard.tsx:85,91,94`).
  - Single-tenant hardcoding (owner IDs, slugs, room names).

**Agent folders: none reviewed or approved (confirmed)**
- All six folders in `ecodemarq-workspace@cc5d048:agents/*` are "Exported, Committed; Manually reviewed: Not recorded; Owner approved: No; adaptation: Not started" (`docs/MIGRATION_TRACKER.md:5-12`).
- Verdicts are in [03 §8](03-functional-spec.md#8-agents).

**Workspace SOP: proposed, not adopted**
- The `madebymarq-workspace` main branch holds only a README.
- The SOP (task IDs `MBM-TASK-0001`…, project IDs MBM-001…015, progress snapshots, handoff records) is only on unmerged PR #1 (`e7c86b5`). This plan follows it as a proposal.

**Excluded businesses:**
- 0 word-boundary hits in the six agent folders and in the Made by Marq repo.
- Mastermind has one hardcoded room label that names an excluded business (`mastermind-by-marq@c16464f:src/data/madeby.ts:87`). It is not quoted, referenced or copied by this plan.

---

## 5. Security and reliability posture: what to preserve

Keep these unchanged in every phase:
- MFA before any session.
- Owner step-up (10 minutes).
- The `__Host-` HttpOnly SameSite=Strict cookie; 120-minute idle and 12-hour absolute session limits.
- Generic login errors and the three rate limiters.
- Invitation-only signup; recovery that fails closed.
- Origin and JSON-only checks on mutations; CSP.
- Composite-key tenancy, with 404 for both missing and forbidden records.
- Append-only, redacted audit.
- Server-side totals, with browser totals refused.
- Stripe signature verification with 300-second tolerance.
- Receipt dedupe; immutable livemode.
- Live mode gated on production plus an approval reference.
- DocuSeal `ambiguous` never retried.
- All `OPS_FLAG_*` default off.
- Fixture mode blocks outbound fetch.
- Outbox with SKIP LOCKED, backoff, dead letters and owner-only replay.
- Migration checksums and drift detection.

**Weaknesses carried into the risk register ([08](08-risk-register.md)):**
- No Postgres RLS.
- DocuSeal webhook authenticated by a shared header.
- 503 on pause.
- Rollback not gated.
- Ledger drift on disputes and partial refunds.
- Adapters never exercised live.
- No deployment evidence.
