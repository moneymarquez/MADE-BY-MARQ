# 09. End-to-end test plan

The plan has four levels. Each level proves something different, and **a lower level never stands in for a higher one**.

| Level | Where | Who runs it | What it proves | What it does **not** prove |
|---|---|---|---|---|
| 1. Fixture | CI and local: Postgres 16, fixture providers, stubbed HTTP, Playwright with axe at 390/820/1440 px | Claude, automatically on every PR | Our logic, permissions, idempotency, migrations, UI states | That any vendor accepts our requests |
| 2. Sandbox | Vendor sandboxes (Stripe sandbox, DocuSeal sandbox, a Google test calendar, a WhatsApp test number) called from a developer machine or staging | Owner, or Claude with the owner's sandbox keys stored as secrets (never in chat) | Request shapes, signatures, webhook delivery | Production config, DNS, deliverability |
| 3. Staging | The ops staging app plus staging site, test mode, synthetic client, owner's own phone and email | Owner (guided runbook) | The whole journey on real infrastructure | Live money and real clients |
| 4. Production | Live, after go/no-go | Owner | Real operation | n/a |

**Evidence rule:** each staging or production step records a date, a screenshot or log line, and the record ID. **Never** record a secret, a full card number or a real client's personal data.

---

## 1. Fixture suite (exists, extended per brief)

The current suite has 238 tests (`tests/ops/*`, `tests/*`): auth, team, CRM, outbox, lifecycle, academy, adapters (stubbed), migrations, backup and browser.

New fixture tests required by the briefs:

| Area | Test | Brief |
|---|---|---|
| Portal | Client with a sent proposal renders line items and the plan | DEV-001 |
| UI honesty | A refused agent run shows the refusal; flag-off sends never say "sent" | DEV-003, DEV-004 |
| Primary contact | The "primary contact" blocker is cleared from the UI | DEV-005 |
| Audit | Denied requests are listed for the owner and hidden from staff | DEV-006 |
| Pay link | Mint, rotate, revoke, expire; installment 2 is payable; an expired session is re-minted; a browser amount is ignored; the return page changes nothing | DEV-010 |
| Pause | A webhook during a pause is applied; unconfigured payments store `rejected` and return 200 | DEV-012 |
| Ledger | Dispute open and close, partial refund, ACH async success and failure; the reconciliation item opens on a mismatch | DEV-013 |
| Board | Keyboard move; a refused move reverts with blockers; column totals equal the sum of values | DEV-031 |
| Intake | Consent unticked → no WhatsApp send; STOP → suppression → no send; quiz-to-lead match never merges automatically | DEV-051, DEV-053 |
| Scheduling | Overlapping holds rejected by the DB; a stale slot is re-offered; double-click booking yields one event | DEV-052 |
| Agents | No budget → refused before the call; a cap error stops the run; lifecycle steps cannot be skipped | DEV-070, DEV-071 |
| KPIs | Progress formula including lower-is-better; missing baseline shows "No baseline yet" | DEV-060 |

## 2. Sandbox checks (owner keys, no real customers)

| Vendor | Check | Pass when |
|---|---|---|
| Stripe sandbox | Create an embedded Checkout Session; pay with 4242; receive `checkout.session.completed`; resend it | Installment `paid`; the resend gives `ignored_duplicate` |
| Stripe sandbox | Card decline (4000 0000 0000 0002); ACH test account; refund; dispute (4000 0000 0000 0259) | States as specified in DEV-013 |
| DocuSeal sandbox | Create a submission from the template; sign as the client | `completed_redirect_url` lands on `/#/pay/<token>`; the webhook is verified |
| Google | freeBusy plus insert with Meet on a test calendar | Unique Meet link; the watch notification arrives |
| WhatsApp (Meta test number) | Inbound "hi", free-form reply, utility template, STOP | Window tracked; STOP suppresses |
| Anthropic | One evaluation run in a dedicated workspace with a $5 cap | Usage ledger equals the Console usage |

## 3. Staging, test mode

### Payment journey (14 steps; issue #16 / OT-PAY-E2E)

Prerequisites: OT-STAGING-01, OT-AUTH-01, OT-STRIPE-01, OT-DOCUSEAL-01, OT-STORAGE-01, DEV-010, DEV-011.

1. `/readyz` reports 200 with every migration applied, nothing pending and no drift. Record the count, which is 8 today.
2. Sign in as owner with TOTP; step-up works.
3. Create the synthetic company "Test Co (synthetic)" with your own test email as the primary contact.
4. Create a proposal (two installments, for example $10 + $10 in test mode), submit it, and approve it with step-up.
5. Record acceptance (or accept in the portal as the synthetic client). **The portal shows the line items without crashing** (B-01).
6. Draft the agreement and approve the send. The DocuSeal email arrives at the synthetic inbox.
7. Sign as the client. You land on `/#/pay/<token>`. "Please sign first" never appears after signing.
8. Pay installment 1 with 4242 in embedded Checkout. The return page says "confirming" and does **not** mark anything paid by itself.
9. The webhook arrives. The installment is `paid`, the ledger has a payment row, and Overview → Payments shows nothing to fix.
10. Countersign as owner with step-up. It is refused before step 9 and allowed after.
11. Onboarding starts. Upload one file as the client; staff can download it (DEV-009).
12. Copy the pay link for installment 2 and pay it. It is `paid` (B-04 fixed).
13. Refund installment 2 in the Stripe sandbox Dashboard. The installment shows `refunded`, with a negative ledger row and outcome `applied` (corrected expectation).
14. Resend an old webhook from the Dashboard. The outcome is `ignored_duplicate` and nothing changes.

**Pass:** all 14 steps have evidence; no step needed a database edit; no real card or real client was used.

### Intake journey (issue #23 / OT-FUNNEL-E2E)

1. Take the quiz on the staging site and leave the consent box **unticked**. Expect no WhatsApp message.
2. Retake it and tick consent. A lead appears with source `website_quiz`, and the consent evidence is stored.
3. Tap "Continue on WhatsApp", or receive the utility template.
4. Answer 2–4 questions. The discovery draft appears for approval.
5. Two slots are offered, both free on the owner's calendar. Pick one: one event is created, with a Meet link and an invite.
6. The owner's briefing email arrives 2 hours before the call.
7. Send STOP. Suppression is recorded, and no further messages arrive.
8. Cancel from Google Calendar. The CRM reflects the cancellation within one reconcile cycle.

## 4. Production go/no-go (D-20)

**Go** requires every item below:
- Both staging journeys pass with evidence.
- OT-LEGAL-01 and OT-TAX-01 advice is on file.
- `OPS_LIVE_APPROVAL_REF` is recorded.
- Restricted live keys are set.
- Live webhook endpoints are separate from test.
- `OPS_PAYMENTS_PAUSE` has been tested.
- Backup restore is rehearsed on staging.
- The rollback runbook has been read.

**First live use:** one real, consenting client chosen by the owner. Monitor for 7 days, then the owner decides on wider use.
