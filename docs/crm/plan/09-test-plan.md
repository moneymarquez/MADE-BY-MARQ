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

1. `/readyz` reports 200 with every migration in `ops/db/migrations` applied, nothing pending and no drift. Record the count it reports.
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
4. Answer the script's 3 questions (DEV-054). In approve mode, approve each message in the lead's WhatsApp panel. The company, its engagement and the draft project summary (a note on the engagement) appear.
5. Two slots are offered, both free on the owner's calendar. Pick one: one event is created, with a Meet link and an invite. The close message ("we have enough to hop on the call") follows, and the owner gets the handoff email.
6. The owner's briefing email arrives 2 hours before the call. **Not built yet:** this is DEV-055 (see #22's PR); until then, record this step as not applicable.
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

## 5. Dec 10 end-to-end synthetic scenario

This is DEV-171. It runs in fixture mode only: **zero outbound calls**, which the harness asserts. It uses one synthetic business, "Riverbend Provisions", a hypothetical beef-products start-up with **no real name or data**.

| # | Step | What the test asserts |
|---|---|---|
| 1 | Lead submits the website quiz | `website_quiz` lead created through the intake broker |
| 2 | Questionnaire completed | Adaptive version pinned; hidden answers dropped |
| 3 | Lead in the CRM | Inbox row; duplicates flagged, not merged |
| 4 | Consent recorded | WhatsApp and email consent with text version and evidence |
| 5 | Meeting offered and booked | Two freshly checked fixture slots; booking idempotent |
| 6 | Diagnostic created | Profile with `industry_text`; findings carry evidence labels; unknowns listed |
| 7 | Services recommended | Each cites a finding; exclusions have reasons |
| 8 | Modules recommended | Only modules addressing a finding; `planned` modules labelled |
| 9 | Proposal drafted | Three options; server totals |
| 10 | Owner approves | Hash-bound approval; unapproved prices confirmed |
| 11 | Agreement signed (fixture) | DocuSeal fixture; the redirect goes to the pay link |
| 12 | Payment verified (fixture) | Only a signed webhook marks it paid; a return URL never does |
| 13 | Owner countersigns | Allowed only after payment 1 |
| 14 | Onboarding completes | Checklist accepted |
| 15 | Project created | Through the gates |
| 16 | Plan generated | From the picked option's services; no cycles |
| 17 | Tasks and dependencies | Exactly once on plan approval |
| 18 | Agent receives an approved task | Certified fixture agent; dispatch idempotent |
| 19 | Agent drafts | Draft artifact only |
| 20 | Owner reviews | Accept, or request changes and see a linked revision run |
| 21 | Deliverable released (test mode) | Release approval with step-up |
| 22 | Scaling Map reflects reality | Counts and nodes equal the rows; every node has a source |
| 23 | Analytics reflects test records | Demo-excluded by default; included with the toggle |
| 24 | Guides explain each step | Every screen touched has an Explain entry (draft or approved) |

**Negative tests, each asserting its refusal code:**
- **Blocked payment:**
  - Paused → `payments_paused`.
  - Mode mismatch → `unavailable`.
- **Missing consent:** a WhatsApp send is refused.
- **Unapproved actions:**
  - An agent's proposed external action becomes an approval, not an execution.
  - An unapproved catalog price is refused at approval.
- **Insufficient permissions:**
  - Staff on the company map → 403.
  - Out-of-scope client → 404.
  - Staff approving → 403.
- **Unavailable provider:** a fixture outage → 503 and a retry; no duplicate effect.
- **Duplicate requests:**
  - A double-click booking yields one booking.
  - A task dispatched twice yields one run.
  - A webhook replay is `ignored_duplicate`.
- **Invalid task dependencies:**
  - A cycle is rejected with its path.
  - Starting with an unmet prerequisite is refused.
- **Practice isolation:** with every flag on, a practice client cannot send, charge, sign or call a model.

## 6. Scaling Engine acceptance (Dec 10 brief)

**Unknown-industry test (the amendment's acceptance test):**
1. Create a synthetic client whose industry is **"mobile sauna rental"**. No playbook exists for it, and none is added for the test.
2. The profile saves with free-text industry and no developer change.
3. The questionnaire composes from the core and situation modules. A staff-drafted extra module ("permits for public events", "trailer towing licence") is owner-approved and then sent.
4. The diagnostic records:
   - research findings with citations, labelled `research`;
   - at least one `unknown`, e.g. local permit rules;
   - at least one `specialist_needed`, e.g. insurance and liability.
5. Recommendations come only from catalog rows that address findings. A missing capability is proposed as a **draft "new capability"** row, `planned`, not sold.
6. A proposal and a draft plan are generated. The plan's tasks carry roles and dependencies.
7. Assert that nothing in the flow read an industry enum or a required playbook.

**Staging acceptance checklist (owner-run, after DEV-171):**

| Area | Evidence |
|---|---|
| `/readyz` | Migrations applied, 0 pending, no drift, all flags as expected (off unless a step needs one) |
| Payment journey | #16's 14 steps, test mode |
| Intake journey | #23 steps with the owner's own phone |
| Scaling Map | Matches a manual count of three engagements |
| Practice project | Created, and shown to send nothing (outbox empty) |
| Explain | Five screens checked; drafts labelled |
| Catalog | One service approved end to end; a proposal uses it |
| Agents | One fixture dispatch → review → accept |
| Rollback | Migration down and up on a staging copy |
| Backups | Restore test dated |
