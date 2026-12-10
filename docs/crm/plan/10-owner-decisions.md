# 10. Owner decision list

Each decision has a recommendation, what it blocks, and its status. **Already decided** items are recorded so they are not reopened silently.

**Dec 10 decisions:** see the [consolidated table](#december-10-brief-consolidated-decision-table-d-24d-37) (ID, question, options, recommendation, why, blocks, changeable later).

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
| D-19 | **One canonical owner-task register in the repository** (`ops/owner-tasks/README.md`); GitHub Issues are synchronized where useful, linking back to the register entry. Never two independent sources of truth. | Owner, Dec 10 (chat) |
| D-25…D-37 | **Option A for each** (see the consolidated table), with the owner's clarifications on D-26, D-29 and D-37 recorded in their rows | Owner, Dec 10 (chat) |
| D-24 | **Left hamburger drawer** replaces the bottom bar and tablet icon rail. The look is Apple-inspired, in white, cream and gold. The visuals are approved from the DEV-110 previews before the redesign is built. | Owner, Dec 10 (chat) |
| D-38, D-39, D-41 | **Option A for each** (the recommended option; see their rows below). | Owner, Dec 10 (merge review) |
| D-40 | **NO for now. Revisit later.** Practice runs stay on fixture models only: no real-model calls, no model budget, no spend. | Owner, Dec 10 (merge review) |
| D-42 | **YES (A): only the owner issues and revokes pay links**, the same as the Billing tab. Managers get 403 on both routes and no button on the client record. Built as its own small change after #56. | Owner, Dec 10 (merge review) |
| D-41 setting | The owner may verify their own practice runs while they are the only owner or manager (recorded as self-verified). It is a setting, on by default, that the owner turns off once staff exist (Team → Agents → Practicals; owner, fresh sign-in, audited). | Owner, Dec 10 (merge instruction, #47) |
| Plan health | A plan task **7 days overdue is off track** (6 days is at risk). | Owner, Dec 10 (merge instruction, #52) |
| Access removal | Removing someone's access **suspends** their membership (never deletes it) and **signs them out of every organization**. | Owner, Dec 10 (merge instruction, #53) |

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
| **D-19** (**decided Dec 10**: one register in the repo, Issues synced where useful) | Adopt the workspace SOP (`madebymarq-workspace` PR #1) and the `MBM-TASK-####` issue IDs? | **Yes.** It matches this plan's two task systems. | Tracker as issues |
| **D-20** | Rollout (OT-STAGING-02) | Staging journeys → one consenting pilot client → 7-day watch → wider use ([09 §4](09-test-plan.md#4-production-gono-go-d-20)). | Live use |
| **D-22** | Allow vendor documentation hosts in this environment's network settings for research? | **Yes, read-only docs hosts only.** It lets DEV-002 verify the facts marked unverified. Optional. | DEV-002 |
| **D-23** | Which six agent roles go forward | **Orchestrator, Marketing (Made by Marq only), SEO (rules), Design** to review. **Assistant deferred. Backend rejected as an agent.** | DEV-072 |

## December 10 brief: consolidated decision table (D-24…D-37)

This is the **one place** for the Dec 10 decisions; the other plan files link here. **All are decided (owner, Dec 10):** D-24 as noted, and **option A for D-25…D-37**, with the owner's clarifications in the D-26, D-29 and D-37 rows. Where a recommendation would change something you already approved, the row says so. "Can change later" means how expensive it is to reverse once built.

| ID | Plain question | Options | Recommendation | Why | Blocks | Can change later? |
|---|---|---|---|---|---|---|
| **D-24** | How do you move between sections on phone, tablet and desktop? | A. Left hamburger drawer · B. Keep the bottom bar and icon rail · C. Dropdown menu | **DECIDED (owner, Dec 10): A, a left drawer.** It replaces the bottom bar and the tablet icon rail and changes OT-DESIGN-01 by your choice. Look and feel: Apple-inspired calm in white, cream and gold. You approve the visuals from the DEV-110 previews (PR #40) before DEV-112 builds it. | Six groups don't fit in a bottom bar, and one-handed reach is good from a left edge. | DEV-112 (after you approve the visuals) | Yes. It is UI only; switching back costs about one shell PR. |
| **D-25** | On a big screen, should the menu stay open (pinned)? | A. Pinned sidebar at 1100 px and wider, collapsible · B. Drawer at every width | **DECIDED (owner, Dec 10): A.** **A.** Both are shown in the PR #40 toolbar. | On a desktop the menu is always one glance away; phones and tablets still get the drawer. | DEV-112 | Yes. It is a CSS and layout switch. |
| **D-26** | Is "Backend" an in-app AI agent, and which other AI roles are planned? | A. Backend is a builder (Claude Code), not an in-app agent · B. Backend is an in-app agent | **DECIDED (owner, Dec 10): A.** **A** (confirms D-23). List Sales, Customer Support, Operations and Analytics as **planned** roles. None goes to review until Orchestrator and Design are certified. **Owner clarification:** Claude Code stays the software builder, but the architecture must support *authorized technical execution* by trained AI agents later (website development, SEO implementation, integrations and other client delivery). This comes through certification, scoped permissions, budgets, approval policies and audit logs. The platform is never limited to draft-only agents (see `docs/crm/execution-model.md`). | An in-app agent that changes code or infrastructure is too much access to give away. | DEV-150 | Yes. Roles are registry rows. |
| **D-27** | Should service phases and complexity tiers be one field or two? | A. Two separate fields, phase and complexity (proposal options are a third) · B. Merge them | **DECIDED (owner, Dec 10): A.** **A.** | They answer different questions: *when* in the journey vs. *how hard*. Merging them loses information. | DEV-130 | Hard. Splitting after data exists needs a migration. |
| **D-28** | Who approves service hours, costs and prices? | A. Owner approves every price and cost version; managers edit drafts · B. Managers can approve too | **DECIDED (owner, Dec 10): A.** **A.** Every imported catalog row starts *unapproved* and can't go into a proposal until approved. | Prices are commitments to clients. Nothing invented should reach one. | DEV-130, DEV-132, DEV-160 | Yes. It is a permission setting. |
| **D-29** | Must a client have an approved diagnostic before a proposal? | A. Advisory: a soft note you can dismiss · B. Required gate · C. Neither | **DECIDED (owner, Dec 10): A.** **A for now.** Make it required after 5 real diagnostics. DEV-125 builds A. **Owner clarification:** stays advisory. After five real diagnostics, present the evidence and **ask the owner** whether to make it mandatory. The policy is never changed automatically. | A hard gate before the diagnostic is proven would slow sales. | DEV-125 (built as A), DEV-132 | Yes. Advisory to required is a small change. |
| **D-30** | Allow practice projects to learn on without risk? | A. Yes, in a practice client flagged `is_demo` that can never send, charge, sign, spend or call a model · B. No | **DECIDED (owner, Dec 10): A.** **A.** Practice data is left out of analytics. | Safe training for staff and agents. | DEV-142 | Yes. |
| **D-31** | Where does agent training (the Academy) live? | A. Automation → Agents, with certification on each agent's page · B. Team · C. A separate Academy section | **DECIDED (owner, Dec 10): A.** **A.** Team keeps people only. | Certification belongs with the agent it certifies. | DEV-150 | Yes. It is a navigation change. |
| **D-32** | How deep should in-app guides go, and who approves them? | A. An eight-answer Explain sheet for every screen, plus ten Guided workflows; you approve each guide version · B. Lighter tooltips only | **DECIDED (owner, Dec 10): A.** **A.** Drafts show a "not reviewed" badge until approved. | Staff and clients can see how each step works, and what is live versus planned. | DEV-121, DEV-122 | Yes. It is content. |
| **D-33** | Can real client names appear in demos, previews or tests? | A. No, synthetic names only · B. Yes | **DECIDED (owner, Dec 10): A.** **A.** Already followed in every PR. | Privacy. | DEV-110, DEV-142 | n/a (a rule) |
| **D-34** | Where does Onboarding go on a phone? | A. In the drawer (Delivery group) plus an Overview card when items wait · B. A separate tab | **DECIDED (owner, Dec 10): A.** **A.** | Consistent with D-24, and the Overview card shows when something waits. | DEV-112 | Yes. |
| **D-35** | When does Billing appear in the menu? | A. Only once DEV-040 ships, owner-only until D-11 · B. Now, as a placeholder | **DECIDED (owner, Dec 10): A.** **A.** | No section that does nothing. | DEV-040, DEV-112 | Yes. |
| **D-36** | How are industries modelled? | A. Free-text industry plus an optional NAICS code, with optional draft playbooks · B. A fixed industry list | **DECIDED (owner, Dec 10): A.** **A.** DEV-125 is built this way (no list). | Any business must fit, including industries we haven't seen. | DEV-126, DEV-135 | Hard. Moving to a fixed list later would break existing records. |
| **D-37** | Which AI receptionist provider? | A. Decide after research; build a fixture interface first · B. Pick a vendor now | **DECIDED (owner, Dec 10): A.** **A.** No account, phone number or spend. Counsel reviews call recording first (OT-LEGAL-02). **Owner clarification:** research the best voice and receptionist infrastructure before choosing, covering quality, latency, API capabilities, operating cost, scalability, white-label options, human transfer and CRM integration. Research: `docs/crm/research/voice-receptionist.md`. | Prices and capabilities aren't verified (OT-NET-01). | DEV-162 | Yes. It sits behind an adapter. |

### New from the field guide (decided Dec 10: A for D-38, D-39, D-41 and D-42; D-40 is NO for now)

| ID | Plain question | Options | Recommendation | Why | Blocks | Can change later? |
|---|---|---|---|---|---|---|
| **D-38** | The field guide (FG-103) says to remove Supabase. Should sign-in and file storage stay on Supabase? | A. Keep Supabase for sign-in and storage only; all business data stays in our own PostgreSQL · B. Replace it with self-hosted auth and storage (for example on Dokploy) · C. Decide after staging | **DECIDED (owner, Dec 10): A.** **A for now, and revisit after staging.** Owner tasks OT-AUTH-01 and OT-STORAGE-01 are already written for it. Application data is already in PostgreSQL, so Supabase is limited to the two services where it saves work: MFA sign-in and private files. Both sit behind adapters, so swapping them later is a contained change. | Your preference is PostgreSQL first, using Supabase only where it adds real value. Replacing working auth before staging delays everything. | FG-103; OT-AUTH-01, OT-STORAGE-01 | Yes. Both are behind adapters (`auth/idp.ts`, the storage provider). |
| **D-39** | Which AI agent roles may do **client** marketing, ads, social and SEO work? D-23 limited the Marketing agent to Made by Marq itself, and SEO to rules only. | A. Add client-delivery roles (Client SEO, Client Ads, Client Social and Content) as **planned**. Each gets Academy certification by real practice runs before any grant, and every external action stays under approval until you set a budgeted grant · B. Keep D-23 as is | **DECIDED (owner, Dec 10): A.** **A.** It follows your D-26 clarification and the autonomy goal, and nothing runs until certified and granted. | The field guide's marketing and SEO workflows (FG-015, 029, 043, 046, 049, 051, 056, 057) need it. | Agent execution for those workflows (manual and delegated modes work without it) | Yes. Roles are registry rows; grants can be revoked. |
| **D-40** | D-30 says a practice client may never call an AI model. Certification now requires a passed practice run (PR #47). Should practice runs be allowed to call the **approved** model, with no other external action? | A. Yes, model calls only: use the D-13 model, cap them at a small separate monthly budget, keep every other block on practice clients (no sending, charging, signing or spending) · B. No: practice runs use the fixture model only, so no agent can be certified in production | **DECIDED (owner, Dec 10): NO for now (B), revisit later.** Practice runs stay on fixture models only; no real-model budget or spend. The recommendation was: **A.** A practice run on a fixture model proves the plumbing works, not that the agent can do the job. Your certification rule (demonstrated execution, verified results) needs real model output. | Under B, certification only ever sees fixture output. | Certifying any agent in production | Yes. It's a flag and a budget. |
| **D-41** | Who may verify a practice run? | A. Never the person who started it. If you are the only owner or manager, you verify your own, and the attempt is labelled **self-verified** for later review · B. Always a second person; with a single owner, nothing can be certified | **DECIDED (owner, Dec 10): A.** **A while you are the only reviewer**, then B once there is a second manager. This is what PR #47 does; the owner turns self-verification off with a setting once staff exist. | Under B, a one-person business could never certify an agent. | Certifying agents | Yes. |
| **D-42** | Should managers still be able to issue and revoke pay links from the client record? | A. Owner only, matching the Billing tab (PR #56) and D-11 · B. Keep managers able to issue and revoke | **DECIDED (owner, Dec 10): A, YES (owner only).** **A.** Pay links move money. D-11 gives managers read-only billing. | The record page allows managers today (older behaviour), and the Billing tab doesn't. | Consistent billing permissions | Yes. It's a route permission change. |

### Still open from December 9 (unchanged recommendations)

D-02, D-04, D-05, D-06, D-07, D-08, D-11, D-12, D-13, D-14, D-18, D-20, D-21, D-22, D-23. The ones that gate the new work most: **D-04** (already enforced in code), **D-11** (Billing visibility), **D-13** (agent model and budget, gates real agent runs), **D-23** (agent roles).
