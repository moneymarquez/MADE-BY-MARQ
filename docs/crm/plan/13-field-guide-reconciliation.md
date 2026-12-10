# Automation Field Guide: reconciliation with Made by Marq

**Date:** 2026-12-10. **Compared against:** `origin/main` at `361f10a`; draft PRs #37 (plan), #38, #39, #40, #41 and #42. **Updated after #43 (DEV-126) and #44 (catalog foundations) were pushed:** FG-121, FG-129 and FG-130 move from `build` to `in_pr` (#44). FG-107 gains the reusable connector table from #44. The counts below include these changes. `docs/crm/execution-model.md` now exists in #44.

**How to read this:**
- **exists** means working code on main, with tests run against fixtures. Nothing here has been verified by you on staging yet (the task tracker still lists every merged item as "merged (unverified)").
- **in_pr** means it is in an open draft PR and not merged.
- **extend** means something related exists and needs extending. Often it already works for Made by Marq itself but not for a client.
- **build** means nothing exists yet. A plan brief may exist, but a brief is a description, not an automation.
- Any provider feature not implemented in this repository is marked **unverified**. No vendor page was checked.

The machine-readable version, with evidence and gaps for every row, is `reconciliation.json` in the same folder.

## 1. Summary

| Status | Count |
|---|---|
| exists | 7 |
| in_pr | 15 |
| extend | 41 |
| build | 74 |
| **Total** | **137** |

| Kind | exists | in_pr | extend | build | Total |
|---|---|---|---|---|---|
| internal_build | 7 | 12 | 24 | 6 | 49 |
| client_service | 0 | 3 | 17 | 68 | 88 |

| Department | Workflows | internal_build | client_service | exists | in_pr | extend | build |
|---|---|---|---|---|---|---|---|
| Strategy & research | 24 | 2 | 22 | 0 | 5 | 4 | 15 |
| Design studio | 15 | 6 | 9 | 0 | 2 | 5 | 8 |
| SEO | 14 | 0 | 14 | 0 | 0 | 0 | 14 |
| Marketing | 21 | 0 | 21 | 0 | 0 | 3 | 18 |
| Sales & client delivery | 14 | 6 | 8 | 3 | 0 | 10 | 1 |
| Commerce & finance | 8 | 3 | 5 | 2 | 0 | 1 | 5 |
| Automation & Academy | 11 | 6 | 5 | 0 | 2 | 5 | 4 |
| Backend & infrastructure | 15 | 11 | 4 | 2 | 0 | 7 | 6 |
| Product & operations | 15 | 15 | 0 | 0 | 6 | 6 | 3 |

**Execution modes.** Every workflow can be done by you or delegated to a person. 123 of 137 could also be run by an AI agent, under the conditions in each row; the other 14 are "human or specialist completion" in the guide, or depend on a step only the client can do in a provider screen. For internal builds, "ai_agent" means the builder (Claude Code) writing code through reviewed PRs (D-26), not an in-app agent.

**The short version:**
- The **contract-to-cash and delivery spine** is built: countersign gate, agreements, deposits and installments, onboarding, the private portal, the outbox and verified provider webhooks. All 7 `exists` rows are in this group, and none has staging evidence yet.
- Much of the **lead conversion** work (quiz intake, consent, WhatsApp, Google Calendar booking, lead import) works **for Made by Marq itself**. Offering the same thing to a client needs per-client installations (DEV-161), which are not built.
- **SEO, paid ads, social, e-commerce and finance services for clients** have no software at all: 14 of 14 SEO rows and 18 of 21 Marketing rows are `build`. Each one needs a connector to an outside provider that the repository does not have.
- The **diagnostic** (PR #41) already covers the Strategy & research workflows as findings, but it records text. It does not calculate break-even, capacity, demand or funnels.

### Build status after the overnight run (Dec 10)
- **#46 Task Desk:** all 137 workflows can be imported as **draft** catalog items, keeping their source IDs (FG-001…FG-137). An import is a **description, not an automation**. The reconciliation statuses below describe working functionality and are unchanged by it.
- **#45 Client connectors:** reusable fixture adapters for search, analytics, listings, ads, social, site/DNS, commerce, accounting and voice. Every vendor capability is unverified, and there are no live adapters yet.
- **#47 Academy practicals:** certification now needs a passed practice run that a person verified.

## 2. How the field guide fits what you already have (no second system)

The guide should become **content inside the systems already planned**, not a new section, table set or tracker. Each part of a guide row has an existing home:

| Guide field | Where it goes | Existing or planned record |
|---|---|---|
| A client-service workflow (88 rows) | One **Service Catalog** row each | `service_catalog_items` (DEV-130, 12 §3.1). `source` = "Automation Field Guide FG-xxx". Starts `draft` and `unapproved` (D-28). |
| Its steps | The service's task list | `project_template` on the catalog row, turned into real tasks by plan generation (DEV-140) and dependencies (DEV-141) |
| Completion evidence | The acceptance rule | `acceptance_tests` / `quality_checklist` on the catalog row, and the task evidence rule that already exists (`tasks.evidence_required`, delivery.ts:142) |
| Rows that install software for a client (receptionist, follow-up, booking, reviews, support, content, reporting, messaging) | An **Automation Registry** row, linked to the service by `service_code` | `automation_modules` (DEV-160, 12 §4.1) and `client_module_installations` (DEV-161) |
| Links and named software | Provider options and required credentials | `provider_options` (all **unverified** until checked) and `required_credentials` (names only, never values) in the registry |
| Classification and "bot workflow" | Who can do it | `responsible_role`, `agent_capabilities` (empty = humans only) and `human_review` on the catalog row. This is how the three execution modes are recorded. |
| "Bot workflow", "Do it yourself", completion evidence | **Explain** answers 5, 6 and 8 ("How does the automation work?", "How to do it by hand", "How to verify") | `guides` (DEV-121, 12 §6). Imported as `draft` with the "not reviewed" badge until you approve each one (D-32). |
| The same text, as steps | **Guided Mode** walkthroughs | `guides` (DEV-122). Guided Mode never acts by itself. |
| Strategy & research rows | The 23 diagnostic dimensions | `diagnostic_findings.dimension` (PR #41). The guide rows become prompts and checklists per dimension, not a separate assessment. |
| Industry playbooks (FG-090 to FG-096) | Draft playbooks | `playbooks` (DEV-135, 12 §11). Examples, never gates (D-36). |
| Agent SOPs and training | Academy | SOP versions and evaluation scenarios (academy.ts). Completion evidence becomes evaluation cases. Certification rules stay as they are. |
| Status of any of the above | **Scaling Map** and **Projects** | Read from the rows above (ADR-16). The Map never stores its own copy. |
| Internal-build rows (49) | DEV briefs and the task tracker | `06-implementation-briefs.md` and `07-task-tracker.md`; owner work in `ops/owner-tasks/README.md` (D-19). **Not** catalog rows. |

**Department to catalog family** (12 §3.2). The guide's nine departments are a reading order, not a new taxonomy. Keep each row's `group` as a tag:

| Guide department | Catalog family |
|---|---|
| Strategy & research | discovery_strategy; industry_specific for FG-090 to FG-096 |
| Design studio | branding_design; web_ecommerce (FG-021 to FG-024). DEV-1xx rows are internal. |
| SEO | seo |
| Marketing | social; paid_acquisition; messaging_retention (FG-066, FG-067, FG-075); analytics_reporting (FG-045, FG-053) |
| Sales & client delivery | crm_sales_automation; the commercial and portal rows are internal |
| Commerce & finance | payments_billing_finance; web_ecommerce (Shopify, shipping) |
| Automation & Academy | messaging_retention (SMS, WhatsApp); operations_ai (receptionist, sales assistant); DEV-15x/16x rows are internal |
| Backend & infrastructure | web_ecommerce for client domains and sites (FG-019, 020, 025, 026); the rest is internal |
| Product & operations | internal only |

**Two things to decide before importing:**
1. **Is the field guide one of the catalogs OT-BRIEF-01 asks for?** If so, it can seed DEV-130 and DEV-160 as soon as those tables exist. Every price, hour and cost stays `unapproved` (D-28). The guide contains no prices, so nothing would be invented.
2. **Service phase and complexity (D-27)** are not in the guide. They must be filled in per row, or left blank until you set them.

## 3. Internal-build workflows, mapped to DEV briefs

"New brief" means no existing DEV brief covers the gap; a proposed brief is listed in §3.1.

| ID | Title | Status | Existing briefs / tasks | Needs a new brief? |
|---|---|---|---|---|
| FG-002 | Unfamiliar industry intake | in_pr | DEV-125, DEV-126, D-36, ADR-12 | no |
| FG-097 | Unfamiliar sector rehearsal | in_pr | DEV-171, DEV-126, DEV-130, DEV-140 | no |
| FG-111 | DEV-100 Mobile shell | in_pr | DEV-100 | no |
| FG-113 | DEV-110 Design preview | in_pr | DEV-110, D-24, D-25, D-31, D-34 | no |
| FG-114 | DEV-111 UI components | extend | DEV-111, DEV-021, D-01 | no |
| FG-115 | DEV-112 Navigation | build | DEV-112, D-24, D-25 | no |
| FG-116 | DEV-113 Core screens | extend | DEV-113 | no |
| FG-117 | DEV-114 Other screens | extend | DEV-114 | no |
| FG-074 | Sales pipeline and follow-up | extend | DEV-030, DEV-031, DEV-032, D-14 | no |
| FG-080 | Countersign and onboarding gate | exists | DEV-010, DEV-011, ADR-03, D-04 | no |
| FG-081 | Onboarding and asset collection | exists | DEV-050, DEV-009 | no |
| FG-089 | Project delivery and client reporting | extend | DEV-140, DEV-060, DEV-061 | no |
| FG-134 | Private portal and release | exists | DEV-004, DEV-009 | no |
| FG-135 | Baseline reporting and KPI definitions | extend | DEV-060, DEV-061 | no |
| FG-077 | Agreements and signatures | exists | DEV-011, ADR-03, D-03 | no |
| FG-078 | Deposits, invoices and installments | exists | DEV-010, DEV-012, ADR-04, ADR-05, D-06, D-07 | no |
| FG-079 | Refunds and disputes | extend | DEV-013 | no |
| FG-127 | DEV-150 Agent registry and Academy | extend | DEV-150, D-23, D-26, D-31 | no |
| FG-128 | DEV-151 Agent runs and review | extend | DEV-151, DEV-070 | no |
| FG-129 | DEV-160 Automation registry | in_pr | DEV-160 | no |
| FG-130 | DEV-161 Client installations | in_pr | DEV-161 | no |
| FG-133 | Team onboarding and access removal | extend | DEV-062, D-31 | extend DEV-062 |
| FG-136 | Continuous learning | extend | DEV-135, DEV-073 | no |
| FG-101 | Infrastructure provisioning | extend | OT-STAGING-01, D-20 | N-05 |
| FG-137 | Release and incident management | extend | DEV-008, DEV-171, D-20 | N-05 |
| FG-102 | Database and tenant isolation | extend | DEV-091, ADR-11 | no |
| FG-103 | Supabase dependency removal | build | OT-AUTH-01, OT-STORAGE-01, ADR-11 | N-06 (only if you decide to remove Supabase) |
| FG-104 | Assets and backups | extend | OT-STAGING-01 | N-04 |
| FG-105 | Point-in-time recovery | build | OT-STAGING-01 | N-04 |
| FG-106 | Job queue and outbox | exists | ADR-01 | no |
| FG-107 | Adapter onboarding and secrets | extend | DEV-161 | no |
| FG-108 | Consent and offboarding | extend | OT-LEGAL-01 | N-03 |
| FG-109 | Cost and approval controls | extend | DEV-070, ADR-15 | N-02 |
| FG-110 | Provider events and outages | exists | ADR-01, ADR-05 | no |
| FG-098 | Fresh audit and reconciliation | in_pr | — | no |
| FG-099 | Planning and workspace SOP | in_pr | D-19, ADR-10, OT-WORKSPACE-01 | no |
| FG-100 | Design and policy decisions | in_pr | D-24, D-25, D-26, D-27, D-28, D-29, D-30, D-31, D-32, D-33, D-34, D-35 | no |
| FG-112 | DEV-101 Projects creation | in_pr | DEV-101 | no |
| FG-118 | DEV-120 Company Scaling Map | in_pr | DEV-120 | no |
| FG-119 | DEV-121 Explain | build | DEV-121, D-32 | no |
| FG-120 | DEV-122 Guided Mode | build | DEV-122, D-32 | no |
| FG-124 | DEV-140 Generate project plan | extend | DEV-140 | no |
| FG-125 | DEV-141 Dependencies and gates | extend | DEV-141 | no |
| FG-126 | DEV-142 Templates and practice | extend | DEV-142, ADR-17, D-30, D-33 | no |
| FG-131 | DEV-170 Project Scaling Map | extend | DEV-170 | no |
| FG-121 | DEV-130 Service catalog schema | in_pr | DEV-130, D-27, D-28 | no |
| FG-122 | DEV-131 Catalog UI | build | DEV-131 | no |
| FG-123 | DEV-132 Proposal builder | extend | DEV-132 | no |
| FG-132 | DEV-171 Acceptance evidence | extend | DEV-171 | no |

### 3.1 Proposed new briefs (names only; IDs to be assigned in the tracker)

- **N-01.** Provider connectors for client work, one brief per provider, each behind DEV-161 installations: Google Search Console + GA4 (read), Google Business Profile, Meta Marketing API (ads, lead forms, Conversions API), Google Ads + Data Manager, Buffer, Cloudflare DNS, client sending domains on Resend, Shopify, Shippo, QuickBooks Online, Twilio SMS. Each brief starts with a fixture adapter and a read-only smoke test. **Needed by 60+ client-service rows.**
- **N-02.** Spend- and publish-bound approvals: new approval kinds (ad change, publish, DNS change) that bind the client, provider account, audience, budget ceiling and expiry to the payload hash, and require fresh approval when any of them changes (FG-109; used by FG-043, 046, 049, 051, 057, 020, 026). Extends approvals.ts and DEV-070.
- **N-03.** Client data export, deletion and offboarding: export, withdrawal, grant revocation and evidence (FG-108). Needs OT-LEGAL-01 first.
- **N-04.** Scheduled off-host backups, timed restore drill and optional point-in-time recovery (FG-104, FG-105). Today there is a manual procedure and one test.
- **N-05.** Release and incident management: release IDs, alert thresholds, runbook; optional Dokploy API provisioning (FG-101, FG-137).
- **N-06.** Supabase replacement for sign-in and file storage, only if you decide to remove Supabase (FG-103). See §7.
- **N-07.** Appointment reminders: reminder jobs that are cancelled or replaced on reschedule (FG-065). There is no reminder job today.
- **N-08.** Diagnostic worksheets: break-even, capacity, funnel and experiment (threshold, review date, stop rule) records attached to findings (FG-007, 008, 009, 012). Extends DEV-125.
- **N-09.** Client KPI connectors for reporting (GA4, Search Console, ad platforms) feeding DEV-060/061 (FG-009, 040, 059, 135). Could be folded into N-01.
- **N-10.** Business identity fields on the profile: legal entity, trading names, asset owners, signing authority, with client confirmation (FG-001). A DEV-125 follow-up.

## 4. Client services by department

### Strategy & research (22)

| ID | Title | Status | Modes | Main gap |
|---|---|---|---|---|
| FG-001 | Business identity and ownership | in_pr | owner, delegate, AI | business_profiles has business_name, geographies and goals, but no legal entity, trading names, asset owners or signing authority fields |
| FG-003 | Products and customer segments | extend | owner, delegate, AI | Findings can record segments as text, but there is no offer-to-buyer map structure (buyer, trigger, channel) |
| FG-004 | Demand and market sizing | build | owner, delegate, AI | No data retrieval or low/base/high demand model; only a finding row with evidence_label=research |
| FG-005 | Competitor and substitute research | build | owner, delegate, AI | No competitor record with dated prices, hours and terms; findings only |
| FG-006 | Customer interviews and validation | build | owner, delegate | No interview-notes record with consent; notes are free text (crm.ts:230) |
| FG-010 | Software and automation audit | extend | owner, delegate, AI | No tool inventory or time-per-task capture; findings are text |
| FG-011 | Regulatory and specialist dependencies | in_pr | owner, delegate | Jurisdiction, source and effective date live only in free-form evidence jsonb |
| FG-007 | Pricing and break-even | build | owner, delegate, AI | No unit-economics or break-even calculator; priceProposal (commercial.ts:26) prices MBM proposals only |
| FG-008 | Capacity and staffing | build | owner, delegate, AI | No capacity model by shift, location or equipment |
| FG-009 | Funnel and retention diagnosis | extend | owner, delegate, AI | Funnel analytics exist for Made by Marq itself only (analytics.ts:16) |
| FG-012 | Recovery strategy | extend | owner, delegate, AI | No experiment record with success threshold, review date and stop rule |
| FG-013 | Expansion and channel strategy | build | owner, delegate, AI | No scenario comparison or go/no-go memo template |
| FG-014 | Roadmap and diagnostic report | in_pr | owner, delegate, AI | KPI per priority needs DEV-060 (not built) |
| FG-087 | Global sales readiness | build | owner, delegate | Nothing for landed cost, duties or settlement currency |
| FG-088 | Physical expansion and channel partners | build | owner, delegate | No location P&L or partner-terms model |
| FG-090 | Food and beef sales | build | owner, delegate | Playbook tables do not exist |
| FG-091 | Restaurant recovery | build | owner, delegate, AI | No POS import or daypart analysis |
| FG-092 | Restaurant growth | build | owner, delegate, AI | No capacity-by-labour-hour model |
| FG-093 | Home-service operations | build | owner, delegate, AI | No missed-call tracking, dispatch or job-cost records |
| FG-094 | E-commerce scaling | build | owner, delegate, AI | No SKU margin model or Shopify connector |
| FG-095 | Fitness and memberships | build | owner, delegate, AI | No membership, trial or class-capacity records |
| FG-096 | Professional services | build | owner, delegate | No conflict-screening or engagement-type routing |

### Design studio (9)

| ID | Title | Status | Modes | Main gap |
|---|---|---|---|---|
| FG-015 | Positioning and messaging | build | owner, delegate, AI | No message-guide deliverable template; the generic task/artifact/release pipeline would carry it once a catalog row exists |
| FG-016 | Naming and brand rights | build | owner, delegate | No name-clearance record |
| FG-017 | Identity and assets | build | owner, delegate, AI | No asset-kit deliverable type with usage rights; Design agent not certified (D-23) |
| FG-018 | Photography and proof | build | owner, delegate | No testimonial-permission record with channel and expiry |
| FG-056 | Social content production | build | owner, delegate, AI | No content calendar or rights register |
| FG-021 | Website architecture and build | build | owner, delegate, AI | No client-site repository or preview-branch workflow in the platform |
| FG-022 | Intake and conversion | extend | owner, delegate, AI | Quiz, consent and booking work for Made by Marq's own site only |
| FG-023 | Landing page experiments | build | owner, delegate, AI | No experiment record (variants, split, sample, decision) |
| FG-024 | Accessibility and mobile QA | extend | owner, delegate, AI | axe checks and browser tests run for Made by Marq screens only |

### SEO (14)

| ID | Title | Status | Modes | Main gap |
|---|---|---|---|---|
| FG-027 | Search property setup | build | owner, delegate, AI | No Search Console connector; no per-client credential reference |
| FG-028 | Keyword and intent research | build | owner, delegate, AI | No keyword-to-page map |
| FG-029 | On-page optimization | build | owner, delegate, AI | No page-diff deliverable; SEO agent at review stage only (D-23) |
| FG-030 | Technical crawl | build | owner, delegate, AI | No crawler in the platform |
| FG-031 | Structured data | build | owner, delegate, AI | No structured-data deliverable or validation step |
| FG-032 | Sitemaps and index monitoring | build | owner, delegate, AI | No sitemap submission or coverage history |
| FG-033 | Indexing requests | build | owner, delegate, AI | No page-type eligibility check |
| FG-034 | Local listing claim and verification | build | owner, delegate | Verification is completed by the client in Google's UI; nothing in the platform |
| FG-035 | Local listing maintenance | build | owner, delegate, AI | No listing record or change approval |
| FG-036 | Apple and secondary discovery | build | owner, delegate, AI | No NAP consistency record |
| FG-037 | Reviews and responses | build | owner, delegate, AI | No review-request trigger, response drafting or opt-out tracking for clients |
| FG-038 | Editorial SEO and authority | build | owner, delegate, AI | No editorial workflow with expert sign-off and provenance |
| FG-039 | International SEO | build | owner, delegate, AI | No locale/hreflang mapping |
| FG-040 | Search reporting | build | owner, delegate, AI | Analytics covers Made by Marq only; no client search report |

### Marketing (21)

| ID | Title | Status | Modes | Main gap |
|---|---|---|---|---|
| FG-042 | Meta ad account setup | build | owner, delegate, AI | No Meta ads connector; the Meta app on file is for WhatsApp (OT-WA-01) |
| FG-043 | Meta campaigns and creative | build | owner, delegate, AI | No campaign builder; no ad-spend approval kind |
| FG-044 | Meta lead capture | extend | owner, delegate, AI | Lead intake, dedupe and consent exist for Made by Marq; no Meta leadgen webhook or per-client routing |
| FG-045 | Meta conversion measurement | build | owner, delegate, AI | No server-event sender or event-ID matching |
| FG-046 | Meta spend optimization | build | owner, delegate, AI | No insights reader; no spend-ceiling approval with expiry |
| FG-047 | Google Ads client creation | build | owner, delegate, AI | No Google Ads connector |
| FG-048 | Google Ads access and authentication | build | owner, delegate, AI | No credential reference or read-only smoke test |
| FG-049 | Google search campaign | build | owner, delegate, AI | No campaign drafting; no ad-spend approval kind |
| FG-050 | Shopping and catalog ads | build | owner, delegate, AI | No feed diagnostics |
| FG-051 | Search terms and budget pacing | build | owner, delegate, AI | No search-term review or budget variance alert |
| FG-052 | Offline lead conversion | build | owner, delegate, AI | CRM outcomes exist (appointment outcome, verified payment) but no conversion export, consent check or identifier hashing |
| FG-053 | Attribution instrumentation | build | owner, delegate, AI | No UTM scheme registry or GTM workspace change flow |
| FG-054 | Ad QA and disapproval | build | owner, delegate, AI | No disapproval tracking or appeal record |
| FG-055 | Social account creation | build | owner, delegate | Account creation is done by the client; only a checklist could be added |
| FG-057 | Social scheduling and publishing | build | owner, delegate, AI | No Buffer connector; no publish approval kind |
| FG-058 | Community and inbox | build | owner, delegate, AI | No social inbox ingestion |
| FG-059 | Organic performance | build | owner, delegate, AI | No social insights import |
| FG-060 | Creator and referral partnerships | build | owner, delegate | No partner agreement or tracked-link record |
| FG-066 | Email setup and deliverability | extend | owner, delegate, AI | Resend adapter and suppression exist for Made by Marq; no client sending domains, bounce or complaint ingestion |
| FG-067 | Transactional and retention email | extend | owner, delegate, AI | Deliveries are one-recipient, approval-bound drafts; no segments, cohort sends, unsubscribe links or holdout measurement |
| FG-075 | Retention, loyalty and referrals | build | owner, delegate, AI | No cohort, offer-cost model or holdout |

### Sales & client delivery (8)

| ID | Title | Status | Modes | Main gap |
|---|---|---|---|---|
| FG-041 | Client account handoff | extend | owner, delegate | Onboarding has one "Access to social accounts / website" item (commercial.ts:426); no per-asset inventory, delegated-access test or offboarding owner |
| FG-061 | Lead sourcing and import | extend | owner, delegate, AI | Import with dry run, dedupe and rollback exists for Made by Marq; no source-rights field, CSV mapping UI (DEV-033) or client tenant |
| FG-062 | Lead qualification and routing | extend | owner, delegate, AI | Lead inbox exists; scoring, routing, SLA and override reasons are DEV-054 (proposed) |
| FG-063 | Instant lead follow-up | extend | owner, delegate, AI | Approval-bound sends with consent and quiet hours exist; no auto mode for the fixed script (D-15) or escalation timers |
| FG-073 | Estimates and proposal drafts | extend | owner, delegate, AI | Deterministic pricing exists for single-option proposals; no catalog, three tiers or prerequisite blockers |
| FG-064 | Appointment availability and booking | extend | owner, delegate, AI | Works for Made by Marq staff calendars; no per-client calendar installation |
| FG-065 | Rescheduling, reminders and no-shows | extend | owner, delegate, AI | Cancel, reschedule and outcome exist; no reminder sending or stale-reminder cancellation (no reminder job in jobs.ts:26) |
| FG-076 | Customer service automation | build | owner, delegate, AI | Only service issues on projects exist (delivery.ts:431); no request classification, policy retrieval or routing |

### Commerce & finance (5)

| ID | Title | Status | Modes | Main gap |
|---|---|---|---|---|
| FG-085 | Recurring billing and membership | build | owner, delegate, AI | Nothing for client subscriptions or entitlements |
| FG-086 | Bookkeeping and reconciliation | build | owner, delegate, AI | Made by Marq has a ledger but no payout reconciliation (DEV-013) and no accounting export |
| FG-082 | Product and inventory catalog | build | owner, delegate, AI | No Shopify connector |
| FG-083 | Storefront and checkout | build | owner, delegate, AI | No storefront workflow |
| FG-084 | Fulfillment, labels and returns | build | owner, delegate, AI | No shipping connector |

### Automation & Academy (5)

| ID | Title | Status | Modes | Main gap |
|---|---|---|---|---|
| FG-068 | SMS registration and lifecycle | build | owner, delegate, AI | No SMS adapter; WhatsApp opt-out logic could be reused |
| FG-069 | WhatsApp business messaging | extend | owner, delegate, AI | Adapter serves one Made by Marq number; no per-client WABA credentials or installation |
| FG-070 | AI receptionist and call routing | build | owner, delegate, AI | No VoiceAgentProvider interface or fixture |
| FG-071 | Voice escalation and cost control | build | owner, delegate, AI | No minute caps, voicemail fallback or callback task |
| FG-072 | Website AI sales assistant | build | owner, delegate, AI | No chat widget, approved-knowledge store or takeover |

### Backend & infrastructure (4)

| ID | Title | Status | Modes | Main gap |
|---|---|---|---|---|
| FG-019 | Domain and ownership | build | owner, delegate, AI | No domain inventory or renewal reminders |
| FG-020 | DNS and TLS cutover | build | owner, delegate, AI | Made by Marq's own cutover is a manual document; no DNS diff, staged change or approval kind |
| FG-025 | Performance and reliability | build | owner, delegate, AI | No performance measurement store |
| FG-026 | Site launch and migration | build | owner, delegate, AI | No redirect map, release record or rollback automation for client sites |

## 5. Providers

| Provider | Status for you | Workflows | Notes |
|---|---|---|---|
| Meta ads platform (Marketing, Business Management, Conversions, Lead Ads APIs) | On your stack | FG-041, FG-042, FG-043, FG-044, FG-045, FG-046, FG-054 | You use Meta Ads. No ads code in the repo; every API capability **unverified**. The Meta app on file is for WhatsApp (OT-WA-01). |
| Stripe (incl. Billing on client accounts) | On your stack | FG-078, FG-079, FG-080, FG-085, FG-086, FG-095, FG-110 | You use it. Adapter in code for Made by Marq's own payments (pay.ts, commercial.ts:328); fixture-tested, no sandbox keys yet (OT-STRIPE-01). Client-account use and Billing features **unverified**. |
| Anthropic | On your stack | FG-070, FG-072, FG-076, FG-127, FG-128, FG-136 | Approved AI provider (ADR-08). Used by the website audit (worker/lib/analysis.ts:99). The ops LLM adapter (DEV-070) is not built (OT-AGENT-01). |
| Google Ads API (incl. Data Manager) | On your stack | FG-047, FG-048, FG-049, FG-051, FG-052, FG-054 | You use Google Ads. No ads code; every API capability **unverified**. |
| PostgreSQL | On your stack | FG-101, FG-102, FG-103, FG-104, FG-105, FG-106 | You use it: the ops database. |
| GitHub | On your stack | FG-021, FG-026, FG-098, FG-099, FG-137 | You use it for code and PRs. No GitHub API integration in the app. |
| Buffer (publishing; inbox and analytics APIs unknown) | On your stack | FG-056, FG-057, FG-058, FG-059 | You use Buffer. No code; API availability **unverified**. |
| Cloudflare (DNS API; registrar) | On your stack | FG-019, FG-020, FG-027, FG-066 | You use it (DNS; the website still runs on a Cloudflare Worker, wrangler.jsonc). No Cloudflare API code; API and registrar features **unverified**. |
| Dokploy (deploy, Postgres, backups API) | On your stack | FG-026, FG-101, FG-104, FG-137 | You use it (DEPLOYMENT.md). Nothing provisioned yet (OT-STAGING-01). No API code; API **unverified**. |
| DocuSeal | On your stack | FG-077, FG-080, FG-110 | You use it. Adapter in code (providers.ts:427); fixture-tested (OT-DOCUSEAL-01). Webhook signature method **unverified**. |
| Google Calendar and Meet | On your stack | FG-064, FG-065, FG-110 | You use it. Adapter in code (google.ts:100); fixture-tested (OT-CAL-01). |
| Trybe | On your stack | FG-095 | You use Trybe. No guide row names it and there is no code; fit for FG-095 **unverified**. |
| Meta WhatsApp Cloud API | In code already | FG-063, FG-065, FG-069, FG-110 | In code (providers.ts:599); fixture-tested (OT-WA-01). Not on your stated list but already chosen (D-10). |
| Supabase Auth and Storage | In code already | FG-103, FG-104, FG-133, FG-134 | In code for sign-in and files (auth/idp.ts:36, providers.ts:676). Not on your stated list; see conflict 1 in §7. |
| Resend (email) | In code already | FG-063, FG-066, FG-067 | In code (providers.ts:706-716); off until OT-EMAIL-01. Not on your stated list but already in use by the website. |
| Google Search Console (incl. Indexing API) | New | FG-027, FG-028, FG-029, FG-030, FG-031, FG-032, FG-033, FG-039, FG-040 | No code; every capability **unverified**. |
| Shopify (Admin GraphQL API, Markets) | New | FG-039, FG-082, FG-083, FG-094 | No code; every capability **unverified**. |
| Twilio (SMS, voice) | New | FG-068, FG-070, FG-071, FG-093 | No code; every capability **unverified**. |
| Google Analytics 4 Data API | New | FG-009, FG-023, FG-135 | No code; every capability **unverified**. |
| Google Business Profile APIs | New | FG-034, FG-035, FG-037 | No code; every capability **unverified**. |
| Client point-of-sale / reservation systems (unnamed) | New | FG-091, FG-092 | No code; every capability **unverified**. |
| Google Places API | New | FG-005, FG-061 | No code; every capability **unverified**. |
| Native social-platform insights and inboxes | New | FG-058, FG-059 | No code; every capability **unverified**. |
| US Census Data API | New | FG-003, FG-004 | No code; every capability **unverified**. |
| Apple Business Connect | New | FG-036 | No code; every capability **unverified**. |
| Bing Places | New | FG-036 | No code; every capability **unverified**. |
| DataForSEO | New | FG-028 | No code; every capability **unverified**. |
| Google Merchant API | New | FG-050 | No code; every capability **unverified**. |
| Google Tag Manager API | New | FG-053 | No code; every capability **unverified**. |
| PageSpeed Insights API | New | FG-025 | No code; every capability **unverified**. |
| QuickBooks Online API | New | FG-086 | No code; every capability **unverified**. |
| Shippo | New | FG-084 | No code; every capability **unverified**. |
| Voice-agent vendors: Retell AI, Vapi (research shortlist) | New | FG-070 | No code; every capability **unverified**. |

**Reference-only links** (guidance, not software): SBA, trade.gov, USDA FSIS, FTC, W3C WAI/WCAG, EU data-transfer rules, Google Workspace sender guidelines.

## 6. New owner dependencies

Existing owner tasks that this work also leans on: OT-AGENT-01 (any AI-agent mode), OT-BRIEF-01 (catalog seed), OT-DESIGN-02, OT-REVIEW-02 (merge the draft PRs), OT-EMAIL-01, OT-WA-01, OT-CAL-01, OT-LEGAL-01, OT-LEGAL-02, OT-NET-01, OT-STAGING-01, OT-STRIPE-01, OT-DOCUSEAL-01, OT-TAX-01, OT-DATA-01.

**New** (no OT entry fits; each would get an entry in `ops/owner-tasks/README.md` only when you start that service):

| Dependency | Who | Workflows |
|---|---|---|
| Named specialists per client (counsel, food safety, customs, trademark, native-language reviewers) | Per client | FG-011, FG-016, FG-039, FG-060, FG-087, FG-088, FG-090, FG-096 |
| Google Ads: manager (MCC) account and API developer token for Made by Marq; each client links its account and conversion actions | Both | FG-047, FG-048, FG-049, FG-051, FG-052 |
| Google Search Console: Made by Marq Google Cloud project with Search Console scopes (OT-CAL-01 covers Calendar only); each client grants property access | Both | FG-027, FG-028, FG-032, FG-033, FG-040 |
| Meta ads: Business Manager partner setup and app review for ads and lead scopes for Made by Marq; each client grants partner, Page and dataset access and owns funding | Both | FG-042, FG-043, FG-044, FG-045, FG-046 |
| Google Analytics 4: each client grants read access | Per client | FG-009, FG-023, FG-135 |
| Google Business Profile: API access approval for Made by Marq; each client grants manager access | Both | FG-034, FG-035, FG-037 |
| Shopify: a custom app or staff access per client | Per client | FG-082, FG-083, FG-094 |
| Buffer: API access for Made by Marq's account | Made by Marq | FG-056, FG-057 |
| Dokploy API token (only if provisioning or client launches are automated) | Made by Marq | FG-026, FG-101 |
| Per-client Google calendar authorization | Per client | FG-022, FG-064 |
| Cloudflare API token scoped per zone | Both | FG-020 |
| DataForSEO account (only if licensed keyword data is justified) | Made by Marq | FG-028 |
| Decision: keep or remove Supabase (conflict 1 in §7) | Made by Marq | FG-103 |
| Google Maps Platform API key and billing | Made by Marq | FG-005 |
| Off-host backup destination and retention | Made by Marq | FG-104 |
| PageSpeed API key (optional) | Made by Marq | FG-025 |
| QuickBooks Online: Intuit developer app for Made by Marq; client authorization and bookkeeper | Both | FG-086 |
| Recovery point and time objectives | Made by Marq | FG-105 |
| Twilio: account and A2P registration per client | Both | FG-068 |
| WhatsApp: client WABA and number | Per client | FG-069 |
| Client access or input: client CMS or repo access | Per client | FG-029, FG-031 |
| Client access or input: client Apple Business Connect access | Per client | FG-036 |
| Client access or input: client DNS access | Per client | FG-066 |
| Client access or input: client GTM access | Per client | FG-053 |
| Client access or input: client Merchant Center access | Per client | FG-050 |
| Client access or input: client POS export or API access | Per client | FG-091 |
| Client access or input: client POS or reservation data access | Per client | FG-092 |
| Client access or input: client Shippo or carrier account | Per client | FG-084 |
| Client access or input: client Stripe account access | Per client | FG-085 |
| Client access or input: client billing or booking-system access | Per client | FG-095 |
| Client access or input: client channel access | Per client | FG-059 |
| Client access or input: client completes registration and MFA | Per client | FG-055 |
| Client access or input: client hosting decision | Per client | FG-026 |
| Client access or input: client inbox access | Per client | FG-058 |
| Client access or input: client invites Made by Marq to each asset | Per client | FG-041 |
| Client access or input: client registrar access | Per client | FG-019 |
| Client access or input: client repository and hosting access | Per client | FG-021 |
| Client access or input: client site preview access | Per client | FG-024 |
| Client access or input: client substantiation documents | Per client | FG-054 |
| Client access or input: licensed data source if used | Per client | FG-061 |
| Client access or input: written authorization to crawl each client site | Per client | FG-030 |

None of these is needed to keep building the planned DEV-1xx work. The Made by Marq-level items only matter when you decide to offer that service; the per-client items are part of each client's onboarding (they fit the catalog's `required_permissions`, 12 §3.1).

## 7. Conflicts with approved decisions

1. **Supabase removal (FG-103) vs. the current setup** (now decision **D-38**). Sign-in and private files use Supabase today (auth/idp.ts:36, providers.ts:676), and the open owner tasks OT-AUTH-01 and OT-STORAGE-01 set it up. The guide asks to remove it. No decision covers this. **Needs a new owner decision** before anyone builds FG-103; until then, OT-AUTH-01 and OT-STORAGE-01 stand.
2. **AI agents doing client marketing and SEO vs. D-23 and D-26** (now decision **D-39**). D-23 limits the Marketing agent to Made by Marq only and the SEO agent to rules and rubric. D-26 lists only Sales, Customer Support, Operations and Analytics as planned roles. The guide implies agents for client ads, social, content and SEO (FG-015, 029, 043, 046, 049, 051, 056, 057). Those rows show `ai_agent` as **possible**, but it needs a new or widened role decision first.
3. **Agents executing external actions.** ADR-08 says agents only draft. Your D-26 clarification says the platform must later allow authorized technical execution under certification, permissions, budgets, approvals and audit. The guide's "API-assisted with owner approval" fits D-26. `docs/crm/execution-model.md` is now in PR #44, together with the `authorizeExecution` gate: grants, certification, budgets, approval policy, the flag, and audit. Until a grant exists, every external action remains an approval request (ADR-15).
4. **Design tokens wording (FG-114).** The guide says "cream, charcoal and gold". D-01 says a white page, cream for raised surfaces only, gold for accents. Follow D-01.
5. **SMS and voice through Twilio (FG-068, 070, 071, 093).** The guide links Twilio. For Made by Marq itself, D-10 chose Meta direct with no SMS. D-37 keeps the voice provider open, and the research shortlist is Retell AI or Vapi (all unverified). For client installs, keep Twilio as one provider option behind the adapter, not a decision.
6. **Recurring billing (FG-085)** is fine for a client's own Stripe account. It must not be applied to Made by Marq's retainers, where D-08 says no automatic charging.
7. **Instant lead follow-up (FG-063)** is compatible with D-15 only if it stays approval-per-message for staging and the first 20 real leads.

Not conflicts, but worth knowing: FG-097 rehearses a calibration firm while the test plan (09 §6) uses "mobile sauna rental", so add it as a second case. The DEV-1xx rows in the guide (FG-111 to FG-132) restate existing briefs and add no new scope, except that FG-132 matches the 24-step scenario in 09 §5.

## 8. All 137 workflows

Modes: O = owner manual, H = human delegate, A = AI agent.

| ID | Title | Department | Kind | Status | Maps to | Modes |
|---|---|---|---|---|---|---|
| FG-001 | Business identity and ownership | Strategy & research | client | in_pr | DEV-125; 12 §1.1; dimension identity_ownership | OHA |
| FG-002 | Unfamiliar industry intake | Strategy & research | internal | in_pr | DEV-125; DEV-126; 12 §2; 12 §11.1; D-36; ADR-12 | OHA |
| FG-003 | Products and customer segments | Strategy & research | client | extend | DEV-125; dimensions products_services, target_customers | OHA |
| FG-004 | Demand and market sizing | Strategy & research | client | build | DEV-125 (dimension market_demand); 12 §11.1 step 2 (research findings) | OHA |
| FG-005 | Competitor and substitute research | Strategy & research | client | build | DEV-125 (dimension competition); 12 §11.1 step 2 | OHA |
| FG-006 | Customer interviews and validation | Strategy & research | client | build | DEV-125 (findings with evidence_label=verified) | OH |
| FG-007 | Pricing and break-even | Strategy & research | client | build | DEV-125 (dimension pricing_profitability) | OHA |
| FG-008 | Capacity and staffing | Strategy & research | client | build | DEV-125 (dimension capacity) | OHA |
| FG-009 | Funnel and retention diagnosis | Strategy & research | client | extend | DEV-060; DEV-125 (dimensions lead_generation, sales_conversion, retention) | OHA |
| FG-010 | Software and automation audit | Strategy & research | client | extend | DEV-125 (dimensions software, automation_readiness); DEV-160; 12 §4 | OHA |
| FG-011 | Regulatory and specialist dependencies | Strategy & research | client | in_pr | DEV-125 (dimension legal_industry_constraints, kind specialist_needed); 12 §0.3; ADR-12 | OH |
| FG-012 | Recovery strategy | Strategy & research | client | extend | DEV-125 (root_cause_hypothesis on findings, roadmap items) | OHA |
| FG-013 | Expansion and channel strategy | Strategy & research | client | build | DEV-125 (situation expansion) | OHA |
| FG-014 | Roadmap and diagnostic report | Strategy & research | client | in_pr | DEV-125; 12 §1.3; 12 §1.4; D-29; DEV-060 | OHA |
| FG-015 | Positioning and messaging | Design studio | client | build | DEV-130 (service row, family branding_design); DEV-125 (dimension branding) | OHA |
| FG-016 | Naming and brand rights | Design studio | client | build | DEV-130 (branding_design) | OH |
| FG-017 | Identity and assets | Design studio | client | build | DEV-130 (branding_design); 03 §8.3 (Design agent rubric) | OHA |
| FG-018 | Photography and proof | Design studio | client | build | DEV-130 | OH |
| FG-019 | Domain and ownership | Backend & infrastructure | client | build | DEV-130 (web_ecommerce) | OHA |
| FG-020 | DNS and TLS cutover | Backend & infrastructure | client | build | DEV-130 (web_ecommerce); ADR-15 | OHA |
| FG-021 | Website architecture and build | Design studio | client | build | DEV-130 (family web_ecommerce); D-26 (agent technical execution later) | OHA |
| FG-022 | Intake and conversion | Design studio | client | extend | DEV-051 (merged); DEV-052 (merged); DEV-161 | OHA |
| FG-023 | Landing page experiments | Design studio | client | build | DEV-130 (web_ecommerce) | OHA |
| FG-024 | Accessibility and mobile QA | Design studio | client | extend | DEV-130 (web_ecommerce) | OHA |
| FG-025 | Performance and reliability | Backend & infrastructure | client | build | DEV-130 (web_ecommerce) | OHA |
| FG-026 | Site launch and migration | Backend & infrastructure | client | build | DEV-130 (web_ecommerce); ADR-15 | OHA |
| FG-027 | Search property setup | SEO | client | build | DEV-130 (family seo); DEV-161 | OHA |
| FG-028 | Keyword and intent research | SEO | client | build | DEV-130 (seo) | OHA |
| FG-029 | On-page optimization | SEO | client | build | DEV-130 (seo); 03 §8.3 (SEO agent rubric) | OHA |
| FG-030 | Technical crawl | SEO | client | build | DEV-130 (seo) | OHA |
| FG-031 | Structured data | SEO | client | build | DEV-130 (seo) | OHA |
| FG-032 | Sitemaps and index monitoring | SEO | client | build | DEV-130 (seo) | OHA |
| FG-033 | Indexing requests | SEO | client | build | DEV-130 (seo) | OHA |
| FG-034 | Local listing claim and verification | SEO | client | build | DEV-130 (seo, local) | OH |
| FG-035 | Local listing maintenance | SEO | client | build | DEV-130 (seo, local) | OHA |
| FG-036 | Apple and secondary discovery | SEO | client | build | DEV-130 (seo, local) | OHA |
| FG-037 | Reviews and responses | SEO | client | build | DEV-160 (module 8: review and referral workflows); 12 §4.4 | OHA |
| FG-038 | Editorial SEO and authority | SEO | client | build | DEV-130 (seo) | OHA |
| FG-039 | International SEO | SEO | client | build | DEV-130 (seo) | OHA |
| FG-040 | Search reporting | SEO | client | build | DEV-061 (client monthly report); DEV-060 | OHA |
| FG-041 | Client account handoff | Sales & client delivery | client | extend | DEV-050; 12 §3.1 required_permissions | OH |
| FG-042 | Meta ad account setup | Marketing | client | build | DEV-130 (family paid_acquisition); DEV-161 | OHA |
| FG-043 | Meta campaigns and creative | Marketing | client | build | DEV-130 (paid_acquisition); ADR-15; FG-109 controls | OHA |
| FG-044 | Meta lead capture | Marketing | client | extend | DEV-161; D-00f | OHA |
| FG-045 | Meta conversion measurement | Marketing | client | build | DEV-130 (analytics_reporting) | OHA |
| FG-046 | Meta spend optimization | Marketing | client | build | DEV-130 (paid_acquisition); ADR-15 | OHA |
| FG-047 | Google Ads client creation | Marketing | client | build | DEV-130 (paid_acquisition) | OHA |
| FG-048 | Google Ads access and authentication | Marketing | client | build | DEV-161; 12 §4.1 required_credentials | OHA |
| FG-049 | Google search campaign | Marketing | client | build | DEV-130 (paid_acquisition); ADR-15 | OHA |
| FG-050 | Shopping and catalog ads | Marketing | client | build | DEV-130 (paid_acquisition) | OHA |
| FG-051 | Search terms and budget pacing | Marketing | client | build | DEV-130 (paid_acquisition); ADR-15 | OHA |
| FG-052 | Offline lead conversion | Marketing | client | build | DEV-060; DEV-161 | OHA |
| FG-053 | Attribution instrumentation | Marketing | client | build | DEV-130 (analytics_reporting) | OHA |
| FG-054 | Ad QA and disapproval | Marketing | client | build | DEV-130 (paid_acquisition) | OHA |
| FG-055 | Social account creation | Marketing | client | build | DEV-130 (social) | OH |
| FG-056 | Social content production | Design studio | client | build | DEV-130 (family social); DEV-160 (module 11: AI content production) | OHA |
| FG-057 | Social scheduling and publishing | Marketing | client | build | DEV-130 (social); DEV-160 (module 11); ADR-15 | OHA |
| FG-058 | Community and inbox | Marketing | client | build | DEV-160 (module 9: customer support automation) | OHA |
| FG-059 | Organic performance | Marketing | client | build | DEV-061; DEV-060 | OHA |
| FG-060 | Creator and referral partnerships | Marketing | client | build | DEV-130 (social) | OH |
| FG-061 | Lead sourcing and import | Sales & client delivery | client | extend | DEV-033; OT-DATA-01 | OHA |
| FG-062 | Lead qualification and routing | Sales & client delivery | client | extend | DEV-054; DEV-160 (module 5: CRM lead qualification) | OHA |
| FG-063 | Instant lead follow-up | Sales & client delivery | client | extend | DEV-054; D-15; DEV-160 (module 2: instant lead follow-up) | OHA |
| FG-064 | Appointment availability and booking | Sales & client delivery | client | extend | DEV-052 (merged); ADR-06; DEV-160 (module 3: AI appointment booking) | OHA |
| FG-065 | Rescheduling, reminders and no-shows | Sales & client delivery | client | extend | DEV-052; DEV-160 (module 7: appointment reminders) | OHA |
| FG-066 | Email setup and deliverability | Marketing | client | extend | OT-EMAIL-01; DEV-161 | OHA |
| FG-067 | Transactional and retention email | Marketing | client | extend | DEV-160 (module 7: reminders); DEV-161 | OHA |
| FG-068 | SMS registration and lifecycle | Automation & Academy | client | build | DEV-160 (messaging_retention); D-10 | OHA |
| FG-069 | WhatsApp business messaging | Automation & Academy | client | extend | DEV-053 (merged); ADR-07; DEV-161 | OHA |
| FG-070 | AI receptionist and call routing | Automation & Academy | client | build | DEV-162; 12 §4.5; D-37 | OHA |
| FG-071 | Voice escalation and cost control | Automation & Academy | client | build | DEV-162; 12 §4.5 | OHA |
| FG-072 | Website AI sales assistant | Automation & Academy | client | build | DEV-160 (module 4: website AI sales assistant) | OHA |
| FG-073 | Estimates and proposal drafts | Sales & client delivery | client | extend | DEV-132; DEV-130; DEV-160 (module 6: estimate and proposal drafting) | OHA |
| FG-074 | Sales pipeline and follow-up | Sales & client delivery | internal | extend | DEV-030; DEV-031; DEV-032; D-14 | OHA |
| FG-075 | Retention, loyalty and referrals | Marketing | client | build | DEV-130 (messaging_retention); DEV-160 (module 8) | OHA |
| FG-076 | Customer service automation | Sales & client delivery | client | build | DEV-160 (module 9: customer support automation); 12 §9 (Customer Support role, planned) | OHA |
| FG-077 | Agreements and signatures | Commerce & finance | internal | exists | DEV-011; ADR-03; D-03 | OHA |
| FG-078 | Deposits, invoices and installments | Commerce & finance | internal | exists | DEV-010; DEV-012; ADR-04; ADR-05; D-06; D-07 | OHA |
| FG-079 | Refunds and disputes | Commerce & finance | internal | extend | DEV-013 | OHA |
| FG-080 | Countersign and onboarding gate | Sales & client delivery | internal | exists | DEV-010; DEV-011; ADR-03; D-04 | OHA |
| FG-081 | Onboarding and asset collection | Sales & client delivery | internal | exists | DEV-050; DEV-009 | OHA |
| FG-082 | Product and inventory catalog | Commerce & finance | client | build | DEV-130 (web_ecommerce) | OHA |
| FG-083 | Storefront and checkout | Commerce & finance | client | build | DEV-130 (web_ecommerce) | OHA |
| FG-084 | Fulfillment, labels and returns | Commerce & finance | client | build | DEV-130 (web_ecommerce) | OHA |
| FG-085 | Recurring billing and membership | Commerce & finance | client | build | DEV-130 (payments_billing_finance); D-08 | OHA |
| FG-086 | Bookkeeping and reconciliation | Commerce & finance | client | build | DEV-013; DEV-040 | OHA |
| FG-087 | Global sales readiness | Strategy & research | client | build | DEV-135 (specialist_needed findings); 12 §11.1 step 9 | OH |
| FG-088 | Physical expansion and channel partners | Strategy & research | client | build | DEV-125 (situation expansion); 12 §11.1 step 9 | OH |
| FG-089 | Project delivery and client reporting | Sales & client delivery | internal | extend | DEV-140; DEV-060; DEV-061 | OHA |
| FG-090 | Food and beef sales | Strategy & research | client | build | DEV-135 (beef starter playbook, draft); 12 §11; 09 §5 (synthetic beef business) | OH |
| FG-091 | Restaurant recovery | Strategy & research | client | build | DEV-135 (restaurant playbook, draft); 12 §11 | OHA |
| FG-092 | Restaurant growth | Strategy & research | client | build | DEV-135 (restaurant playbook, draft) | OHA |
| FG-093 | Home-service operations | Strategy & research | client | build | DEV-135 (home services playbook, draft); DEV-162; 12 §4.5 | OHA |
| FG-094 | E-commerce scaling | Strategy & research | client | build | DEV-135 (e-commerce playbook, draft) | OHA |
| FG-095 | Fitness and memberships | Strategy & research | client | build | DEV-135 (fitness playbook, draft) | OHA |
| FG-096 | Professional services | Strategy & research | client | build | DEV-135 (professional services playbook, draft) | OH |
| FG-097 | Unfamiliar sector rehearsal | Strategy & research | internal | in_pr | DEV-171; 09 §6; DEV-126; DEV-130; DEV-140 | OHA |
| FG-098 | Fresh audit and reconciliation | Product & operations | internal | in_pr | 11; 01 | OHA |
| FG-099 | Planning and workspace SOP | Product & operations | internal | in_pr | D-19; ADR-10; OT-WORKSPACE-01 | OHA |
| FG-100 | Design and policy decisions | Product & operations | internal | in_pr | D-24; D-25; D-26; D-27; D-28; D-29; D-30; D-31; D-32; D-33; D-34; D-35 | OH |
| FG-101 | Infrastructure provisioning | Backend & infrastructure | internal | extend | OT-STAGING-01; D-20 | OHA |
| FG-102 | Database and tenant isolation | Backend & infrastructure | internal | extend | DEV-091; ADR-11 | OHA |
| FG-103 | Supabase dependency removal | Backend & infrastructure | internal | build | OT-AUTH-01; OT-STORAGE-01; ADR-11 | OHA |
| FG-104 | Assets and backups | Backend & infrastructure | internal | extend | OT-STAGING-01 | OHA |
| FG-105 | Point-in-time recovery | Backend & infrastructure | internal | build | OT-STAGING-01 | OHA |
| FG-106 | Job queue and outbox | Backend & infrastructure | internal | exists | ADR-01 | OHA |
| FG-107 | Adapter onboarding and secrets | Backend & infrastructure | internal | extend | DEV-161; 12 §4.1 required_credentials | OHA |
| FG-108 | Consent and offboarding | Backend & infrastructure | internal | extend | OT-LEGAL-01 | OHA |
| FG-109 | Cost and approval controls | Backend & infrastructure | internal | extend | DEV-070; ADR-15; 12 §9.2 | OHA |
| FG-110 | Provider events and outages | Backend & infrastructure | internal | exists | ADR-01; ADR-05 | OHA |
| FG-111 | DEV-100 Mobile shell | Design studio | internal | in_pr | DEV-100 | OHA |
| FG-112 | DEV-101 Projects creation | Product & operations | internal | in_pr | DEV-101 | OHA |
| FG-113 | DEV-110 Design preview | Design studio | internal | in_pr | DEV-110; D-24; D-25; D-31; D-34 | OH |
| FG-114 | DEV-111 UI components | Design studio | internal | extend | DEV-111; DEV-021; D-01 | OHA |
| FG-115 | DEV-112 Navigation | Design studio | internal | build | DEV-112; D-24; D-25; 12 §12 | OHA |
| FG-116 | DEV-113 Core screens | Design studio | internal | extend | DEV-113 | OHA |
| FG-117 | DEV-114 Other screens | Design studio | internal | extend | DEV-114 | OHA |
| FG-118 | DEV-120 Company Scaling Map | Product & operations | internal | in_pr | DEV-120; 12 §5 | OHA |
| FG-119 | DEV-121 Explain | Product & operations | internal | build | DEV-121; 12 §6.1; D-32 | OHA |
| FG-120 | DEV-122 Guided Mode | Product & operations | internal | build | DEV-122; 12 §6.3; D-32 | OHA |
| FG-121 | DEV-130 Service catalog schema | Product & operations | internal | in_pr | DEV-130; 12 §3; D-27; D-28; branch claude/catalog-foundations (not pushed yet) | OHA |
| FG-122 | DEV-131 Catalog UI | Product & operations | internal | build | DEV-131 | OHA |
| FG-123 | DEV-132 Proposal builder | Product & operations | internal | extend | DEV-132; 12 §7 | OHA |
| FG-124 | DEV-140 Generate project plan | Product & operations | internal | extend | DEV-140; 12 §8.2 | OHA |
| FG-125 | DEV-141 Dependencies and gates | Product & operations | internal | extend | DEV-141 | OHA |
| FG-126 | DEV-142 Templates and practice | Product & operations | internal | extend | DEV-142; ADR-17; D-30; D-33 | OHA |
| FG-127 | DEV-150 Agent registry and Academy | Automation & Academy | internal | extend | DEV-150; 12 §9.1; D-23; D-26; D-31 | OHA |
| FG-128 | DEV-151 Agent runs and review | Automation & Academy | internal | extend | DEV-151; 12 §9.2; DEV-070 | OHA |
| FG-129 | DEV-160 Automation registry | Automation & Academy | internal | in_pr | DEV-160; 12 §4.1; branch claude/catalog-foundations (not pushed yet) | OHA |
| FG-130 | DEV-161 Client installations | Automation & Academy | internal | in_pr | DEV-161; 12 §4.2-4.3 | OHA |
| FG-131 | DEV-170 Project Scaling Map | Product & operations | internal | extend | DEV-170; 12 §5.3 | OHA |
| FG-132 | DEV-171 Acceptance evidence | Product & operations | internal | extend | DEV-171; 09 §5; 09 §6 | OHA |
| FG-133 | Team onboarding and access removal | Automation & Academy | internal | extend | DEV-062; D-31 | OHA |
| FG-134 | Private portal and release | Sales & client delivery | internal | exists | DEV-004; DEV-009 | OHA |
| FG-135 | Baseline reporting and KPI definitions | Sales & client delivery | internal | extend | DEV-060; DEV-061; 12 §5.3 | OHA |
| FG-136 | Continuous learning | Automation & Academy | internal | extend | 12 §11 (learning loop); DEV-135; DEV-073 | OHA |
| FG-137 | Release and incident management | Backend & infrastructure | internal | extend | DEV-008; DEV-171; D-20 | OHA |
