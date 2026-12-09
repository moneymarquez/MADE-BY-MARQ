# 10. Owner decision list

Each decision has a recommendation, what it blocks, and its status. **Already decided** items are recorded so they are not reopened silently.

**Answering:** reply with the ID and your choice, for example "D-01: white". Your answers get recorded in the matching OT entry and in PROGRESS.md.

## Already decided

| ID | Decision | Source |
|---|---|---|
| D-00a | The ops domain is `ops.madebymarquez.com` | Issue #12 (owner, Dec 9). The docs still need the update (DEV-007). |
| D-00b | Made by Marq is the system of record; EcoDeMarq is not a runtime dependency; the CRM is the operational center | Directive, Dec 9 |
| D-00c | Staging and test mode first. No live payments, messages, invites or billing without explicit approval. Agents draft and humans approve. | Directive and brief guardrails |
| D-00d | Light white-and-gold design with the real logo. Previews before any sweeping rebuild. | Directive §9 |

## Open decisions

### Blocking now (Phase 0–2)

| ID | Question | Recommendation | Blocks |
|---|---|---|---|
| **D-01** | Surface white `#ffffff` or cream `#fffdf7`? Keep a dark mode? | **White page with cream raised surfaces**; gold for accents only; no dark mode for now. Decide from the DEV-020 previews. | DEV-021 |
| **D-02** | Billing system of record | **The ops CRM** (`ops.billing_*` plus the ledger). Stripe is the processor. EcoDeMarq billing is not used for Made by Marq clients. | DEV-040, DEV-041 |
| **D-03** | DocuSeal option and plan | **Option C** (sign → redirect to our pay page). Sandbox now; **Pro, one seat**, plus about $0.20 per API document at go-live. Confirm the webhook signature method on your plan. | DEV-011, OT-DOCUSEAL-01 |
| **D-04** | Order of payment and countersign (OT-STRIPE-02) | **Client signs → pays (webhook-verified) → you countersign → onboarding.** This is what the code enforces. | OT-PAY-E2E |
| **D-05** | Deposit amount at signing | **50% deposit** for projects under $5k; **40/40/20** for larger ones (EcoDeMarq's default milestones). Owner's call per proposal. | Proposal templates |
| **D-06** | Checkout Sessions or Payment Links | **Checkout Sessions minted on demand** (embedded on our pay page). Payment Links only for ad-hoc no-code cases. | DEV-010 |
| **D-07** | Installment mechanism | **Pay link per installment** (current design, fixed by DEV-010). Reconsider Stripe Invoice payment plans later if you want Stripe-hosted reminders. | DEV-010 |
| **D-08** | Any automatic charging (saved cards, subscriptions for retainers)? | **No for now.** Retainers as `send_invoice` monthly invoices until you approve auto-charge in writing, with mandate wording in the agreement. | Retainer billing |
| **D-11** | Who sees Billing | **Owner: full. Manager: read-only balances, no ledger export. Staff: none.** | DEV-040 |
| **D-12** | Currency and tax | **USD only.** No tax collection until the CPA answers (OT-TAX-01). Then Products with tax codes and Stripe Tax for registered states. | Live payments |
| **D-18** | Payouts and bank | **Daily automatic payouts** to the business account, set in the Stripe Dashboard. No CRM payout code. | Live payments |
| **D-21** | Has any real client received an EcoDeMarq pay link? | Please confirm. If none, retire the EcoDeMarq broker as soon as the ops broker passes staging. | DEV-041 |

### Blocking Outreach and intake (Phases 3–4)

| ID | Question | Recommendation | Blocks |
|---|---|---|---|
| **D-09** | Calendar authority (OT-CAL-01) | **Google Calendar + Meet.** Say whether you use Google Workspace or personal Gmail; it changes the auth setup. | DEV-052 |
| **D-10** | WhatsApp provider and number | **Meta Cloud API direct**, with a **new dedicated number** that is not on the WhatsApp app. Choose Twilio only if you want SMS fallback. | DEV-053, OT-WA-01 |
| **D-14** | Stage names and win probabilities | Display groups: New lead 5%, Qualifying 10%, Meeting booked 25%, Discovery 40%, Proposal 60%, Agreement 80%, Payment 90%, Won 100%. **These are placeholders: adjust them to your history.** | DEV-032 |
| **D-15** | Automation, or approve each message? | **Approve each message in staging and for the first 20 real leads**, then automatic for the fixed script only. Every free-form reply stays approval-bound. | DEV-054 |
| **D-16** | Quiz copy, and does it replace the 23-question audit? | **Quiz Candidate A** ([03 §9.2](03-functional-spec.md#92-quiz-candidates)) as the front door. **Keep the audit** as the optional deeper step; it is not replaced. Approve the result-screen copy (no statistics). | DEV-051 |
| **D-17** | Turn on the site backend for intake? | **Yes, narrowly:** broker only `/api/intake` and the pay routes to ops. Keep everything else disabled. | DEV-051 |

### Agents, process and rollout

| ID | Question | Recommendation | Blocks |
|---|---|---|---|
| **D-13** | Agent model, monthly budget and approval cadence | **Sonnet 5.5** for drafting, **Haiku 5.5** for classification, Opus 5.5 only where evals show a gain. **Starting cap: $50/month** in a dedicated Anthropic workspace. A weekly review of drafts. **No Fable 5.2** for now (price and 30-day retention). | DEV-070, OT-AGENT-01 |
| **D-19** | Adopt the workspace SOP (`madebymarq-workspace` PR #1) and the `MBM-TASK-####` issue IDs? | **Yes.** It matches this plan's two task systems. | Tracker as issues |
| **D-20** | Rollout (OT-STAGING-02) | Staging journeys → one consenting pilot client → 7-day watch → wider use ([09 §4](09-test-plan.md#4-production-gono-go-d-20)). | Live use |
| **D-22** | Allow vendor documentation hosts in this environment's network settings for research? | **Yes, read-only docs hosts only.** It lets DEV-002 verify the facts marked unverified. Optional. | DEV-002 |
| **D-23** | Which six agent roles go forward | **Orchestrator, Marketing (Made by Marq only), SEO (rules), Design** to review. **Assistant deferred. Backend rejected as an agent.** | DEV-072 |
