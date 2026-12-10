# 02. Architecture decision record

**Status:** Proposed. Each ADR is either accepted already by the owner, marked **Proposed**, or needs a decision from [10](10-owner-decisions.md). Nothing here is built yet.

**Date:** 2026-12-09. **Evidence:** [01](01-current-state-audit.md) and [04](04-integration-research.md).

---

## ADR-01: Made by Marq is the system of record

**Decision (owner directive, Dec 9):** the ops CRM (`server/ops`, schema `ops`) is authoritative for:
- leads, companies, contacts and engagements
- proposals, agreements and approvals
- billing schedules, installments and the ledger
- onboarding, projects, tasks and deliverables
- team, agent identities, assignments and evaluations
- reporting

External providers hold copies keyed by our IDs:
- **Stripe** processes payments.
- **DocuSeal** collects signatures.
- **Google Calendar** holds availability and the Meet link.
- **Anthropic** runs agent model calls.

Every state change that comes from a provider arrives through a signed webhook, which is recorded in `ops.provider_receipts` and applied idempotently. Changes that start in our UI go out through the outbox.

**Consequences:**
- No client work lives in EcoDeMarq.
- Billing questions are answered from `ops.billing_*` and `ops.ledger_entries`, cross-checked against Stripe by a reconciliation job (DEV-013).

## ADR-02: EcoDeMarq is not a runtime dependency

**Decision:** remove the only runtime dependency, the website pay broker to EcoDeMarq (`worker/lib/pay.ts`, `src/pages/Pay.tsx`). Do it by migration, not by deletion.

**Why it matters now:** the EcoDeMarq endpoints it calls exist only on an unmerged local branch ([01 §4](01-current-state-audit.md#4-cross-repository-facts)). The dependency is fragile and also unshipped.

**Migration and compatibility plan:**
1. **Build the ops pay API** (issue #14 / DEV-010):
   - `POST /api/pay/summary` and `POST /api/pay/session` on the ops server, behind a broker secret and an `X-Embed-Origin` check.
   - The contract mirrors the current broker contract: v1 in `docs/PAYMENTS.md`.
   - The token is minted by ops: 32 random bytes in base64url, stored as SHA-256 only, with a TTL and rotation.
2. **Add a second upstream to the website broker:**
   - Add `OPS_BILLING_URL` and `OPS_BROKER_SECRET` beside `ECODEMARQ_BILLING_URL`.
   - Add a version flag `PAY_UPSTREAM=ecodemarq|ops`, default `ecodemarq`.
   - Allow both origins in `server/outbound.ts`.
   - The token format is identical, so the browser code doesn't change.
3. **Staging:** set `PAY_UPSTREAM=ops`, then run the 14-step journey in test mode ([09 §3](09-test-plan.md#3-staging-test-mode)).
4. **Production:** switch to `ops` only after the owner signs off on #16. No EcoDeMarq pay link has ever been issued to a real client (inferred: the endpoints were never merged), so no live links need honoring. **The owner should confirm this** (D-21).
5. **Remove the EcoDeMarq upstream** in a separate PR, after one clean month or immediately if D-21 confirms that nothing was issued.

**Rollback:** set `PAY_UPSTREAM=ecodemarq`.

**Constraints:**
- No EcoDeMarq data is copied into Made by Marq.
- The EcoDeMarq branch is left untouched.

## ADR-03: Contract-to-cash sequence

**Decision (Proposed, D-04; deposit size D-05):** this is the order the code already enforces:
1. The owner approves the proposal.
2. The agreement is sent through DocuSeal; the client signs.
3. DocuSeal's `completed_redirect_url` sends the client to the MBM pay page (`/#/pay/<token>`).
4. The client pays through Stripe Checkout.
5. A **signed webhook** confirms payment; the installment is marked paid and the ledger is updated.
6. The owner countersigns, with step-up. Countersigning is allowed only after the webhook-verified payment.
7. Onboarding starts.

Rules:
- A browser return **never** marks anything paid or unlocks countersign.
- DocuSeal's native payment field (Option A) is rejected:
  - it charges a 4% fee on the free plan (unverified);
  - the charge would be created by DocuSeal's Connect flow, so our ledger wouldn't own it;
  - per-engagement amounts are awkward.

## ADR-04: Stripe object model

**Decision (Proposed, D-06/D-07/D-08):**

| Payment kind | Stripe object | Auto-charge? | Status |
|---|---|---|---|
| Deposit and each installment | One **Checkout Session minted on demand** when the client opens a valid pay link. Embedded (`ui_mode: embedded_page`) on our page. Reuse an open session for that installment; re-mint when one has expired. | **No**: the client initiates each payment | Proposed |
| Later installments, optional alternative | **Invoice payment plans** or `send_invoice` invoices, if the owner prefers Stripe-hosted reminders | No | Deferred (D-07) |
| Monthly retainer | Checkout `mode=subscription` (auto-charge, with the mandate written into the signed agreement), **or** `collection_method=send_invoice` | Only with the owner's explicit approval **and** the client's mandate | **Not built** until D-08 |
| Products | A small catalog: one Product per service type with a tax code. Engagement amounts use inline `price_data` referencing that Product. | n/a | Waits on the CPA (D-12) |

Rules:
- **No saved-card off-session charging** and no Subscription Schedules, unless the owner authorizes it in writing (D-08).
- Idempotency keys are deterministic per action, for example `checkout:{installment_id}:{attempt}`.
- Every payment-affecting event is applied only from a verified webhook.
- `livemode` is checked on every event and row.

## ADR-05: Pausing payments does not drop webhooks

**Decision (Proposed, issue #17 / DEV-012):** add `OPS_PAYMENTS_PAUSE`:
- It blocks **new** Checkout Sessions and pay-link minting.
- Webhooks keep being verified and applied.

`OPS_FLAG_PAYMENTS=false` remains the "never configured" state. The webhook route should then answer **200 with outcome `rejected` stored**, not 503, once a Stripe secret exists. The current 503 at `app.ts:612` makes Stripe retry for three days while payments go unrecorded.

## ADR-06: Scheduling authority is Google Calendar with Meet

**Decision (Proposed, D-09; resolves OT-CAL-01):**
- Build a `GoogleCalendarProvider` that implements the existing `CalendarProvider` interface, plus a new `freeSlots`.
- Use `events.insert?conferenceDataVersion=1&sendUpdates=all` with `createRequest: hangoutsMeet`, a deterministic event id, a held-slot table, a freeBusy re-check at pick time and a post-insert overlap check.
- Reconcile with `events.watch` plus syncToken, and a nightly job.
- **Never offer a slot that has not just been checked against freeBusy.**

Calendly is the fallback if the owner doesn't want to maintain availability rules. It is not chosen because:
- the conversational two-slot offer in WhatsApp needs custom code anyway;
- it adds one more vendor holding lead data.

## ADR-07: WhatsApp goes through the Meta Cloud API directly

**Decision (Proposed, D-10, legal review required):** build a `MessagingProvider` adapter for the Meta Cloud API:
- **Inbound:** verify the HMAC `X-Hub-Signature-256` on the raw body; dedupe on the message id.
- **Outbound:** only through the approval-bound deliveries pipeline, with a new `whatsapp` channel.

The send gate checks all of:
- recorded WhatsApp consent, phone-keyed, with the text version, timestamp, IP and user agent;
- no suppression;
- within the 24-hour service window, or an approved **utility** template;
- recipient local time between 8 AM and 9 PM;
- the flag is on.

Opt-out (STOP, UNSUBSCRIBE, PARAR and similar, plus Meta's `user_preferences` webhook) becomes a suppression **before** any reply.

The first contact should be the lead tapping **"Continue on WhatsApp"** (a wa.me link with a reference code), so the lead opens the window.

Twilio is the alternative if the owner wants SMS fallback from one API (D-10).

**No real message goes out until:**
- legal review is done (OT-LEGAL-01);
- the owner has approved the templates;
- the owner has signed off on the staging run (#23).

## ADR-08: The agent model adapter, starting with Anthropic

**Decision (Proposed, D-13):**
- An `LLMProvider` interface: `complete`, `countTokens`, a price table and error mapping.
- The first implementation uses the official `@anthropic-ai/sdk`.
- A **dedicated Anthropic workspace** with its own key and a workspace spend limit as the hard backstop.
- An `ops.agent_usage` ledger with a **pre-flight budget check**: month-to-date cost plus the worst-case cost of this call must not exceed the budget.
- Spend-limit errors stop the run and alert; they are never retried.

The defaults depend on D-13:
- Sonnet 5.5 for drafting, Haiku 5.5 for classification.
- Opus 5.5 only where an evaluation shows it pays off.
- Fable 5.2 not used unless the owner accepts its price and 30-day retention.

**Agents only draft.** Certification is not permission. Each capability needs owner approval, and every client-facing output stays a draft until a human approves it.

## ADR-09: One design system, light by default

**Decision (Proposed, D-01):**
- Replace the dark-only ops theme with a light white-and-gold system built on the website's existing tokens.
- Use the real wordmark in the shell.
- Keep Fraunces and Inter.
- Keep dark mode only if the owner asks.

**Design previews (DEV-020) go to the owner before any sweeping restyle.** The palette and tokens are in [03 §0](03-functional-spec.md#0-design-system).

## ADR-10: Two task systems, GitHub as the canon

**Decision (Proposed; adopts the workspace SOP in `madebymarq-workspace` PR #1):**
- Owner tasks live as GitHub Issues with permanent IDs (`MBM-TASK-0001`…).
- Development tasks are `claude-ready` issues created by the owner, or approved RUN issues.
- The table in [07](07-task-tracker.md) is a navigational snapshot, not the source of truth.
- Never mark something complete because code exists. "Verified" requires the evidence named in the task.

## ADR-11: Tenancy stays in the application layer for now

**Decision (Proposed):**
- Keep application-layer tenancy (composite keys, scoped queries, 404 on forbidden) for the single-organization launch.
- Add Postgres RLS as defense in depth **before** any second organization or client-facing direct database access (R-09).
- Do not touch Mastermind's Supabase.
- No shared database or credentials with EcoDeMarq.

---

## December 10 additions (ADR-12…ADR-18), proposed

### ADR-12: Industry-agnostic by construction
- **Industry is free text plus an optional NAICS code.** No enum, required dropdown or code branch keys off industry.
- Playbooks are optional, versioned data packages that are **suggested**, never required.
- The system records `unknown` and `specialist_needed` findings rather than filling gaps.
- **Consequence:** a new industry never needs a developer. Quality depends on research evidence and owner review, which the diagnostic makes visible.

### ADR-13: Catalogs are versioned data with owner-approved prices
- The service catalog and the automation module registry are separate tables, linked by code. Rows are versioned, and approval is per version.
- Every imported number starts `unapproved`.
- Service **phase**, **complexity** and proposal **option** are three separate concepts.

### ADR-14: The diagnostic is a record, not a document
- Findings, recommendations and roadmap items are rows with evidence labels. The report is a view.
- Approval is hash-bound through the existing approvals table.
- It sits beside the lifecycle (not a new stage), so the twelve stage ids and their blockers stay unchanged.

### ADR-15: Orchestrator dispatch is idempotent and draft-only
- Dispatch records carry a unique idempotency key.
- Agent proposals of external actions become approval requests. Nothing executes because an agent proposed it.
- Action classes follow a fail-closed split: internal drafts and research are automatic; anything external, spending, publishing or config-changing needs the owner. This is EcoDeMarq's pattern, re-implemented with no shared runtime.

### ADR-16: Status shown is status stored
- The Scaling Map, Overview tiles, module states and agent readiness are computed on the server from rows. Each figure carries a `source`.
- Planned capability is visually distinct and labelled with text.

### ADR-17: Practice isolation is enforced at the provider layer
- Practice projects live under an `is_demo` client.
- `wrapProvider` (outbox), the pay and e-sign paths and `agentGate` refuse demo clients outside fixture mode. UI hiding is secondary.

### ADR-18: Navigation follows the owner's decision, behind previews
- **Decided Dec 10:** the owner chose the left drawer (D-24), changing the approved bottom bar and icon rail. It ships only after the owner approves the visuals from the DEV-110 previews (PR #40).
- Until then, DEV-100 repairs the approved shell.
