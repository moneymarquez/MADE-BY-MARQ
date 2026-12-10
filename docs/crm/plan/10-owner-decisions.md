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
| D-01 | **White page, cream for raised surfaces only**; Fraunces for the Overview title; no dark mode | OT-DESIGN-01, owner, Dec 10 (PR #30) |
| D-03 | **Option C**: sign → redirect to our pay link; DocuSeal sandbox for now | Owner, Dec 9 11:20 PM MT (issue #15) |
| D-09 | **Google Calendar + Meet on Google Workspace**, Internal consent screen | Owner, Dec 9 (#18) and Dec 10 2:29 AM MT (#35) |
| D-10 | **Meta Cloud API direct**, new dedicated number | Owner, Dec 9 11:32 PM MT (#18) |
| D-15 | **Approve each message** in staging and for the first 20 real leads; then automatic for the fixed script only | Owner, Dec 9 (#18) |
| D-16 | **Quiz Candidate A** as the front door; keep the audit as the optional deeper step | Owner, Dec 9 (#18) |
| D-17 | **Site backend on narrowly**: only `/api/intake` and the pay routes | Owner, Dec 9 (#18) |
| D-00e | Calls default to **1 hour**, up to **2 hours**; busy-day heads-up at 3+ calls; weekday hours | Owner, Dec 10 (#35) |
| D-00f | Duplicate leads (same email or phone) are **flagged for review, never auto-merged** | Owner, Dec 10 (#34) |
| D-00g | Made by Marq is **industry-agnostic**: playbooks are optional packages, never limits | Dec 10 brief amendment |

Rows D-01, D-03, D-09, D-10, D-15, D-16 and D-17 below are kept for history; their status is **decided** as above.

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

## December 10 brief: new decisions (D-24…D-37)

Recommended defaults are given; **none is decided until the owner answers.** None of them reverses an earlier approval silently. Where a recommendation changes something already approved, the row says so.

### The twelve questions from the redesign brief

| ID | Question | Recommendation | Blocks |
|---|---|---|---|
| **D-24** | Left hamburger drawer, or a dropdown menu? | **Left drawer at every width.** It holds six groups without crowding and works one-handed on a phone. **Note: this changes the bottom bar and icon rail you approved on Dec 10 (OT-DESIGN-01).** Decide from the DEV-110 previews. Until then, DEV-100 fixes the current bar. | DEV-112 |
| **D-25** | Pin the navigation on desktop? | **Yes, pinned on screens ≥1100px**, collapsible; drawer below that. | DEV-112 |
| **D-26** | Backend builder and future AI roles | **Confirm D-23:** Backend is a builder (Claude Code), not an in-app agent. Add **Sales, Customer Support, Operations, Analytics** as *planned* roles; none enters review until Orchestrator and Design are certified. | DEV-150 |
| **D-27** | Service phases vs. complexity tiers | **Keep both as separate fields** (the source catalog's six phases, and Basic/Intermediate/Advanced). Proposal options (Essential/Growth/Scale) are a third, separate thing. | DEV-130 |
| **D-28** | Who owns each service category, and who approves hours, costs and prices? | **Owner approves every price and cost version.** Manager may edit drafts. Every imported row starts unapproved; nothing goes into a proposal unconfirmed. | DEV-130, DEV-132, DEV-160 |
| **D-29** | Diagnostic before proposal: required or advisory? | **Advisory at first:** a soft "No approved diagnostic" note the owner can override with a reason. Make it required after 5 real diagnostics. | DEV-125 |
| **D-30** | Practice projects | **Yes**, in a practice client flagged `is_demo`, blocked at the provider layer from any message, payment, signature, spend or model call. Excluded from analytics. | DEV-142 |
| **D-31** | Where does the Academy live? | **Automation → Agents**; certification inside each agent's page; Team keeps people only. | DEV-150 |
| **D-32** | Guide depth and content approval | **Eight-answer Explain for every screen; ten Guided workflows.** Drafts show a "not reviewed" badge; the owner approves each guide version. | DEV-121, DEV-122 |
| **D-33** | Real client names in demo data? | **No.** Synthetic names only, in tests, previews and practice projects. | DEV-110, DEV-142 |
| **D-34** | Mobile onboarding navigation | **Onboarding inside the drawer** (Delivery group) plus an Overview card when items wait for review; no separate bottom tab. | DEV-112 |
| **D-35** | Billing navigation and timing | **Show Billing only when DEV-040 ships**, owner-only until D-11 is answered. Build DEV-040 after DEV-113. | DEV-040, DEV-112 |

### Universal scaling engine

| ID | Question | Recommendation | Blocks |
|---|---|---|---|
| **D-36** | Industry model | **Free-text industry plus optional NAICS code.** Six starter playbooks as drafts; none required; agents may draft extra question modules for unknown industries, approved by you before use. | DEV-126, DEV-135 |
| **D-37** | AI receptionist provider | **Undecided until research** (DEV-162). Fixture interface first; no account, number or spend. Counsel review of call recording (OT-LEGAL-02) before any pilot. | DEV-162 |

### Still open from December 9 (unchanged recommendations)

D-02, D-04, D-05, D-06, D-07, D-08, D-11, D-12, D-13, D-14, D-18, D-19, D-20, D-21, D-22, D-23. The ones that gate the new work most: **D-04** (already enforced in code), **D-11** (Billing visibility), **D-13** (agent model and budget, gates real agent runs), **D-23** (agent roles).
