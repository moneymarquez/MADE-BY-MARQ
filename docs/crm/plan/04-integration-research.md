# 04. Integration research matrix

**Date:** 2026-12-09.

## How these facts were sourced

The session's network policy **blocked direct fetches** of developers.facebook.com, twilio.com, developers.google.com, calendly.com, stripe.com and docuseal.com. Each fact is labelled by where it came from:

| Label | Meaning |
|---|---|
| **[docs]** | Read in official documentation: Stripe through Stripe's documentation search tool, Anthropic pages fetched directly. |
| **[official excerpt]** | An official page as quoted in search results. The page itself was not opened. |
| **[third party]** | A secondary source. |
| **[unverified]** | Treat it as a question to check. |

Any **[official excerpt]**, **[third party]** or **[unverified]** fact must be re-checked against the vendor page before the owner relies on it (task DEV-002). Allowing these hosts in the environment's network settings would let the next session verify them directly.

---

## 1. WhatsApp: Meta Cloud API vs Twilio

| Criterion | Meta Cloud API (direct) | Twilio (a Meta business partner) |
|---|---|---|
| Setup | Meta Business Portfolio, developer app, WhatsApp Business Account (WABA), a dedicated number, display name, system-user token [official excerpt] | The same Meta setup, plus a Twilio account, sign-up flow and Messaging Service [official excerpt] |
| First contact from the business | Needs an approved **template**. **Marketing templates have not been delivered to US numbers since Apr 1, 2025 (error 131049)**, so the first message to a US lead must be a **utility** template [official excerpt] | Same Meta rules |
| Free-form messages | Only inside the 24-hour customer service window, which opens on each inbound message [official excerpt] | Same |
| Price (US) | Service replies free for the first 1,000 per number per month (since Oct 1, 2026); utility ≈ $0.0034, marketing ≈ $0.025 [third party]. Issue #18 notes new rates from Jan 1, 2027 [official excerpt] | Meta fees **+ $0.005 per message** each way, + $0.001 per failed message [official excerpt] |
| Starting limit | 250 unique users per 24 hours for a new portfolio [official excerpt] | 50 per 24 hours until verified (stated in one source) [unverified] |
| Opt-out | **No built-in STOP keyword handling.** Opt-out arrives as a `user_preferences` webhook, so we must code it [official excerpt] | Advanced Opt-Out, exact single-word matches only, through a Messaging Service [official excerpt] |
| Webhooks | HMAC-SHA256 `X-Hub-Signature-256`; retried for up to 7 days (stated in the Calling FAQ only) [official excerpt] | `X-Twilio-Signature` status callbacks [official excerpt] |
| SMS fallback | None | Same API |
| Number | Must not be registered on the consumer or Business app, unless a partner offers coexistence [official excerpt] | Same |

**Recommendation:** use the **Meta Cloud API directly** (ADR-07). Choose Twilio only if the owner wants SMS fallback (D-10).

**Rules for either provider:**
- **Consent:** store phone-keyed consent with the evidence: text version, time, page, IP hash and user agent.
- **Sending:** send only through approval-bound deliveries, and only between 8 AM and 9 PM recipient-local.
- **Opt-out:** treat STOP, UNSUBSCRIBE, PARAR and similar keywords, in any letter case, as suppression. Also treat the `user_preferences` webhook as suppression.

**Legal:** whether the TCPA and Utah law apply to WhatsApp is **[unverified]**; this needs counsel (OT-LEGAL-01).

## 2. Scheduling: Google Calendar with Meet vs Calendly

| Criterion | Google Calendar API + Meet | Calendly |
|---|---|---|
| Meet link | `events.insert?conferenceDataVersion=1` with `createRequest.conferenceSolutionKey.type=hangoutsMeet`. One unique link per event, **created asynchronously**: poll `events.get` while `status=pending` [official excerpt] | Through Calendly's Google Meet integration |
| Availability | `freeBusy.query` across calendars; we compute the slots (buffers, notice, working hours) | Calendly computes it |
| Double-booking | Our job: hold the slot, re-check freeBusy at pick time, use a deterministic event id, re-check for overlap after insert | Calendly rejects a slot that is gone (inferred) |
| Reconcile | `events.watch` (renew in under 7 days) + `syncToken` (410 → full sync) + a nightly job [official excerpt] | `invitee.created/canceled` webhooks |
| Auth | Workspace: OAuth client set to Internal, or a service account with domain-wide delegation. Personal Gmail: OAuth app **set to "In production"**; refresh tokens of apps in Testing expire in 7 days [official excerpt] | Personal access token or OAuth |
| Booking from WhatsApp | Native: two reply buttons, then book | `POST /invitees` (Scheduling API) [official excerpt]; whether the Free plan allows it is [unverified] |
| Cost | $0 | ≈ $10–12 per seat per month for Standard [third party] |

**Recommendation:** use Google (ADR-06). The algorithm has 12 steps:
1. Compute candidate slots in America/Denver, using IANA zones.
2. Pick 2 well-separated slots.
3. Hold them (a unique DB constraint, plus an optional tentative calendar event).
4. Send both, with both time zones shown.
5. On pick, take a lock and check the hold.
6. Re-check freeBusy.
7. Insert with a deterministic id and `sendUpdates=all`.
8. Re-check for overlap after the insert.
9. Poll for the Meet link.
10. Reconcile with watch, syncToken and the nightly job.
11. Send reminders: a utility template outside the window.
12. Handle a cancel or reschedule from the lead.

## 3. Stripe

The full detail is in `docs/PAYMENTS.md` and in the research notes. Summary:

| Topic | Finding | Label |
|---|---|---|
| Deposit | A Checkout Session per payment. `metadata`, `client_reference_id`, `payment_intent_data.metadata` and `customer` are all supported. Embedded mode is `ui_mode: embedded_page` with `return_url` containing `{CHECKOUT_SESSION_ID}` | [docs] |
| Fulfillment | Only from `checkout.session.completed` (check `payment_status`), plus the `async_payment_succeeded/failed` events for ACH. Never from the return page | [docs] |
| Installments without auto-charge | **Invoice payment plans** (up to 50 installments; "do not auto-charge"; one related webhook is private preview), **or** a `send_invoice` invoice per installment, **or** a Checkout Session per installment, which is the current design | [docs] |
| Saved-card off-session | Needs explicit consent, recorded terms and stored-credential flags. **Not to be built without the owner's written authorization** | [docs] |
| Retainers | Checkout `mode=subscription` plus the customer portal (this auto-charges), or `collection_method=send_invoice` | [docs] |
| Catalog | Products carry the tax code. Inline `price_data` can reference a `product` | [docs] |
| Tax | Stripe Tax calculates only where registrations exist. **Utah taxes services at the destination.** Custom web design may be non-taxable while prewritten software is taxable (Utah Private Letter Ruling 04-008). **Needs a CPA** | [docs] / [unverified] |
| Webhooks | Verify against the raw body. Live mode retries for up to 3 days, sandbox only a few times over hours. No ordering guarantee, so dedupe on `event.id`. Idempotency keys last 24 hours (API v1) | [docs] |
| Sandboxes | Isolated sandboxes, each with its own keys. Restricted keys, one per service | [docs] |
| Fees | Cards 2.9% + 30¢; ACH 0.8%, capped at $5; Tax 0.5%; Invoicing 0.4% | [unverified] |
| Payouts | Daily rolling by default; Instant Payouts are not available to new accounts at first. **This is owner Dashboard work, not CRM code** | [docs] |

## 4. DocuSeal

| Topic | Finding | Label |
|---|---|---|
| Pricing | Pro is $20 per seat per month. API documents cost $0.20 each and need a Pro seat. The sandbox is free | [official excerpt] |
| Native payment field | A 4% commission on the Free plan. The charge runs through DocuSeal's Stripe Connect flow | [official excerpt] / [unverified] |
| `completed_redirect_url` | Set per submitter | [official excerpt] |
| Webhooks | `form.completed` per submitter; `submission.completed` when all parties finish. Authenticity is a custom secret header **or** an HMAC `X-Docuseal-Signature` header, depending on the plan | [unverified]: check in the console |
| Recommendation | **Option C:** signature in DocuSeal → redirect to our pay page → payment confirmed by our Stripe webhook. Store the audit certificate and the signed PDF | inferred |

## 5. Anthropic (agents)

| Topic | Finding | Label |
|---|---|---|
| Prices, $ per million tokens (input / output) | Opus 5.5 $4 / $20; Sonnet 5.5 $2 / $10; Haiku 5.5 $0.10 / $0.50 (prompts of 100k tokens or less); Fable 5.2 $8 / $40 | [docs] |
| Discounts | Batch 50% off. A cache hit costs 0.05× input on Opus 5.5 and Sonnet 5.5 | [docs] |
| Tier caps | Start $500, Build $1,000, Scale $200,000 per month. A cap returns 429 `enforced_spend_limit_reached` with no retry-after | [docs] |
| Workspaces | Keys scoped to one workspace, with per-workspace spend limits. Archiving a workspace is a kill switch | [docs] |
| Retention | Fable models require 30-day retention. Batch is not eligible for zero data retention | [docs] |
| Recommendation | A dedicated workspace and key, a Postgres usage ledger with a pre-flight budget check, and the official SDK (ADR-08) | inferred |

## 6. Remaining uncertainties (each one becomes a check in DEV-002 or an owner task)

1. The Meta US rate card from Jan 1, 2027, and whether our follow-up template stays categorized as utility.
2. Whether direct Cloud API users can use WhatsApp Business app coexistence.
3. Whether Calendly's Free plan includes the Scheduling API and webhooks.
4. Whether Stripe Invoice payment plans are available on the owner's account.
5. Whether the legacy `ui_mode: embedded` value still works on the pinned API version.
6. DocuSeal's webhook signature method on the owner's plan, and the 4% fee.
7. Stripe fee amounts.
8. Utah sales-tax treatment (CPA, OT-TAX-01).
9. TCPA and state-law applicability (counsel, OT-LEGAL-01).

## Dec 10 addition: AI receptionist (voice) providers — research placeholder

**Status:** not researched. Every entry is **unverified**: vendor pages are blocked in this environment (OT-NET-01), and no account, number or spend is authorized (D-37). DEV-162 fills this table.

| Column to fill | Why it matters |
|---|---|
| Provider family (an all-in-one voice-agent platform; a telephony carrier plus a speech pipeline we orchestrate; a contact-centre suite) | Who owns the call flow and the data |
| Per-minute cost (telephony + speech + model), with the date checked | Monthly cost cap per installation |
| Recording and transcript controls; data retention; deletion API | Consent (OT-LEGAL-02) and client retention policy |
| Tool calling to our API (availability, booking, lead creation) | Bookings must use the DEV-052 slot rules |
| Human transfer and voicemail fallback | Required by the brief §6.3 |
| Languages and voices | Per-install language setting |
| Latency and outage behaviour | Fallback to voicemail on error |
| Webhook signing | Same verification standard as Stripe/Meta |
| Number porting and A2P/CNAM registration needs | Owner setup steps |

