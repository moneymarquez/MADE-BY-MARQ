# 12. Business Scaling Engine: functional spec and schemas

**Date:** 2026-12-10.
**Status:** proposed. **Nothing here is built or authorized.** Every table and endpoint below is new unless it is marked **(E)** for existing.
**Answers:** the December 10 brief §4–§15 and its "universal business support" amendment.
**Reads with:**
- [11](11-reconciliation-2026-12-10.md): the current state.
- [06](06-implementation-briefs.md): DEV-1xx briefs.
- [10](10-owner-decisions.md): D-24…D-37.

## 0. Principles that bind every section

1. **Diagnose before prescribing.** No service is recommended without a finding it addresses. Every recommendation records *why*, and every excluded service can say why it was excluded.
2. **Evidence labels on every claim:**
   - `verified`: from a document, the client, or a measured record.
   - `assumption`: needs confirmation.
   - `research`: from a cited source.
   - `hypothesis`: an expected impact.
   - The UI shows the label beside the claim.
3. **No invented expertise.** Where the system lacks reliable knowledge of an industry or a capability, it writes an **unknown**, and a **specialist flag** where a licensed professional or vendor is needed. It never fills the gap with a guess.
4. **Industry is data, never a gate.**
   - Any lawful business can be entered. A playbook is attached if one matches, and its absence blocks nothing.
   - This is the amendment's architecture requirement, and the acceptance test is in [09 §6](09-test-plan.md#6-scaling-engine-acceptance-dec-10-brief).
5. **Catalog rows start unapproved.** Prices, hours and costs are editable and flagged `unapproved` until the owner approves each version. A proposal cannot use an unapproved price without the owner confirming it on that proposal.
6. **Existing gates are untouched:**
   - The commercial sequence (D-04), project prerequisites (`delivery.ts:36`) and approval kinds (`approvals.ts:21-72`) stay as they are.
   - Agents still draft only, and the Scaling Map reads these same records.
7. **Honest status.** Every status shown comes from a row. Planned capability is styled differently from live capability: an outlined chip with the word "Planned", never colour alone.

---

## 1. Universal business diagnostic

### 1.1 Records

| Table | Purpose | Key columns |
|---|---|---|
| `business_profiles` | One per client, versioned | `client_id`; `version`; `business_name`; `industry_text` (free text, required); `naics_code` (optional, 2–6 digits); `business_model` (free text plus an optional tag list); `stage_situations text[]` (any of `idea, early_launch, struggling, healthy_growth, overwhelmed, expansion`); `geographies jsonb`; `customer_types text[]`; `goals jsonb`; `constraints jsonb`; `size_band` (`pre_revenue, solo, small, mid, large`); `source` (`intake, staff, import`); `created_by` |
| `diagnostics` | One assessment, versioned and approvable | `engagement_id`; `profile_version`; `status` (`draft, in_review, approved, superseded`); `content_hash`; `approved_by/at`; `generated_by` (`human`, or `agent:<id>` with run id) |
| `diagnostic_findings` | Rows under a diagnostic | `dimension` (one of the 23 below); `kind` (`strength, problem, opportunity, blocker, unknown, specialist_needed`); `statement`; `evidence_label` (`verified, assumption, research, hypothesis`); `evidence jsonb` (source, date, quote or record id); `severity 1–3`; `confidence` (`low, medium, high`); `root_cause_hypothesis`; `owner_confirmed_at` |
| `diagnostic_recommendations` | Catalog rows chosen or excluded | `finding_ids uuid[]`; `service_id` or `module_id` with version; `decision` (`recommended, optional, excluded`); `rationale` (required); `expected_impact` (a hypothesis, never a promise); `effort_estimate`; `cost_estimate_minor` (unapproved unless the catalog row is approved) |
| `diagnostic_roadmap_items` | 30/60/90-day plan | `window` (`30, 60, 90`); `title`; `depends_on`; `recommendation_id` |

### 1.2 The 23 dimensions (the brief §4.2)

The 23 dimensions are fixed keys. The `dimension` column takes `identity_ownership`, `products_services`, `target_customers`, `market_demand`, `competition`, `branding`, `web_presence`, `search`, `social`, `advertising`, `lead_generation`, `sales_conversion`, `retention`, `reputation`, `pricing_profitability`, `payments_billing`, `fulfillment_ops`, `staffing_training`, `software`, `automation_readiness`, `legal_industry_constraints`, `capacity`, or `goals_opportunities`.

**Not every dimension applies to every business:**
- A dimension can be marked `not_applicable`, with a reason.
- For situation `idea`, financial history is **never required**. Missing historical metrics become `unknown` findings, not failures.

### 1.3 Output (report sections)

The report is a view over the rows above, not stored prose. It has these sections:
- Executive summary
- Situation
- Verified findings
- Assumptions to confirm
- Strengths
- Problems and root-cause hypotheses
- Opportunities
- Hard blockers
- Recommended services
- Recommended automations
- Effort and cost assumptions
- Expected impact (hypotheses)
- Dependencies
- 30/60/90 roadmap
- Owner decisions required
- **Draft proposal**: a link to the proposal builder, prefilled

### 1.4 Rules

- A diagnostic can be drafted by staff or by a certified agent (capability `draft_diagnostic`, new). **Approval is owner-only**, hash-bound, through the existing approvals table (new kind `diagnostic`).
- An unresolved `blocker` finding blocks submitting a proposal built from that diagnostic (§7).
- Approving a diagnostic never changes the engagement stage on its own. The stage still moves through the existing blockers.

### 1.5 Where it sits in the lifecycle

The diagnostic sits between `questionnaire` and `proposal`, and is **not a new stage**. The `meeting → proposal` blocker stays as it is. A new, *soft* readiness check shows "No approved diagnostic" on the proposal step, which the owner can override with a reason. That keeps today's flow working (D-29).

---

## 2. Adaptive questionnaires

This extends the existing versioned questionnaires (E: `questionnaire_versions.questions jsonb`).

- **Question fields added** (pattern from Mastermind's intake, re-implemented here):
  - `key`: stable. **A retired key is never reused.**
  - `section`
  - `dimension`: one of the 23
  - `requiredIf` and `showIf`: simple conditions on earlier answers, using `eq`, `in`, `gt` and `lt`; **no code**
  - `exclusive`: an option that must be picked alone
  - `appliesTo`: situations or tags
- **Question sets:**
  - A **universal core** (answers any business).
  - **Situation modules**: idea, struggling, overwhelmed and so on.
  - **Optional playbook modules**: added by match.
  - The composed version is pinned on the link, so a client's answers always map to the exact questions they saw.
- **Unknown industry:**
  - With no playbook match, the core and the situation modules still apply. A staff member or a certified agent may **draft extra questions** for that business. They are stored as a `draft` module that the owner approves before it is sent.
  - This is how the amendment's "generate an adaptive questionnaire" step works **without a developer adding an industry**.
- **Validation runs on the server.** The guest form evaluates `showIf` on the client side for display only; the server re-evaluates on submit, and hidden answers are dropped.

---

## 3. Universal service catalog

### 3.1 Schema (`service_catalog_items`, versioned)

| Column | Notes |
|---|---|
| `service_code` | Stable, e.g. `WEB-01`; never reused |
| `version`, `status` | `draft, approved, retired`; `approved_by/at` |
| `name`, `description` | Client-facing one-liner plus an internal description |
| `family` | One of the 12 families in §3.2 |
| `phase` | The source catalog's **six service phases**, kept separate (D-27) |
| `complexity` | `basic, intermediate, advanced`, kept separate (D-27) |
| `situations text[]` | Which of the six situations it serves |
| `industry_applicability` | `universal`, or a tag list; **universal is the default** |
| `required_inputs jsonb`, `deliverables jsonb` | |
| `labor_hours_min/max`, `internal_cost_minor_min/max` | `estimate_status`: `unapproved` until the owner approves |
| `price_minor_min/max`, `price_unit` | Units: `flat, per_location, per_month, pct_ad_spend, hourly`. **`price_status` starts `unapproved`.** |
| `recurring jsonb` | Cadence, amount range, `unapproved` |
| `third_party_costs jsonb` | Vendor, basis, pass-through flag |
| `required_integrations text[]` | Must be ids from the integration manifest |
| `required_permissions text[]` | Client-side accesses needed (GBP, ads account and so on) |
| `prerequisites text[]` | Other service codes |
| `hard_blockers jsonb` | Conditions that stop the service, e.g. a missing licence |
| `responsible_role` | `owner, manager, staff, specialist`, or an agent role |
| `agent_capabilities text[]` | Needed for agent drafting; an empty list means humans only |
| `human_review` | `always, sample, none`; `none` is not allowed for client-facing output |
| `quality_checklist jsonb`, `acceptance_tests jsonb` | |
| `measurable_outcome` | Metric key from the KPI dictionary, plus the direction |
| `project_template jsonb` | Milestones and tasks with `dependsOn`, used by plan generation (§8) |
| `source` | Source document and section, e.g. "Business Scaling Task Catalog §4.2" |

Mastermind's `catalog.ts` structure (code, ranges, units, size tiers) is reused **as a pattern only**. Its prices are unapproved estimates and are not copied.

### 3.2 Families (the brief §5)

1. discovery_strategy
2. branding_design
3. web_ecommerce
4. seo
5. social
6. paid_acquisition
7. crm_sales_automation
8. messaging_retention (email, SMS, WhatsApp)
9. payments_billing_finance
10. operations_ai
11. industry_specific
12. analytics_reporting

### 3.3 Selection logic

The Orchestrator, or staff, propose a set. The rules:
- **Each recommendation must cite at least one finding.** A service with no finding can only be added by a person, with a rationale.
- **Exclusions are recorded too.** Services that match the industry or situation but address no finding are listed as `excluded`, with a reason, e.g. "Website rebuild excluded: the site converts; the problem is retention."
- **Prerequisites and blockers are checked.**
  - A missing prerequisite is added as `optional`, with the reason.
  - A blocker turns into a `blocker` finding.
- **Ordering:**
  - Ranked by `(severity of the findings addressed) × (confidence) ÷ (effort)`.
  - Ties go to the lower recurring cost.
  - The score is shown with its parts. It is a **sort aid, not a promise**.

---

## 4. AI automation module registry

This is separate from the services, and linked to them by `service_code` where a service installs a module.

### 4.1 `automation_modules` (versioned catalog)

The table has these columns:
- `module_code`, `version`, `family` (the 12 families in the brief §6.1), `name`, `description`
- `business_outcome`, `compatible_situations`, `compatible_tags`
- `provider_options jsonb`: vendor, plan, **unverified** pricing with a date, and a link to the research row in [04](04-integration-research.md)
- `setup_checklist jsonb`, `required_credentials` (env-var names and scopes only, never values)
- `setup_cost_minor_range`, `monthly_cost_minor_range`, `usage_cost_basis` (e.g. per minute or per message), all `unapproved`
- `data_access jsonb`, `consent_requirements jsonb`
- `feature_flag`: an env-var name, **default off**
- `human_approval jsonb`: which actions need approval
- `test_scenarios jsonb`, `failure_fallback jsonb`, `monitoring jsonb`
- `audit_events text[]`, `outcome_metrics text[]`
- `implementation_status`: `planned` or `available`. `available` means code exists on main with tests.

### 4.2 `client_module_installations`

| Column | Notes |
|---|---|
| `client_id`, `project_id`, `module_code`, `module_version` | |
| `status` | `planned → configured → tested → approved → live`, plus `paused` and `failed` at any point. These are the brief's eight states. |
| `checklist_progress jsonb` | One entry per setup step: done by whom, when and with what evidence |
| `config jsonb` | Non-secret settings only; secrets live in the environment |
| `approved_by/at`, `live_at`, `paused_reason`, `last_health_at`, `last_error` | |

### 4.3 Transitions (server-enforced)

| Move | Requirement |
|---|---|
| `planned` → `configured` | Every checklist step done |
| → `tested` | A recorded test run whose scenario results pass. Fixture runs are labelled `fixture` and **do not count toward `live`**. |
| → `approved` | Owner, with step-up |
| → `live` | Owner, with step-up, **plus** the module's feature flag on **plus** the provider not in fixture mode **plus** consent requirements met |
| → `paused` | Any time, owner or manager. Pausing takes effect before the next action. |
| → `failed` | Set by monitoring; needs a person to resolve it |

### 4.4 Priority modules (the brief §6.2), as registry rows

The registry starts with these twelve rows, all `planned` except where noted:
1. 24/7 AI receptionist
2. Instant lead follow-up: the outbox plus WhatsApp/email exist, but there is no auto mode yet (D-15)
3. AI appointment booking: **partially available**, through the Google Calendar adapter and two-slot offers
4. Website AI sales assistant
5. CRM lead qualification: the DEV-054 state machine is planned
6. Estimate and proposal drafting: capability `draft_proposal` exists in the enum but is not runnable
7. Appointment reminders
8. Review and referral workflows
9. Customer support automation
10. Project and task orchestration
11. AI content production
12. Revenue and operations reporting: Analytics exists for Made by Marq itself, not for clients

### 4.5 AI receptionist (provider-independent design; research before any build)

- **Interface (`VoiceAgentProvider`):**
  - Inbound call webhook; session start; a turn handler with tool calls (`lookupKnowledge`, `checkAvailability`, `createLead`, `bookAppointment`, `takeMessage`, `transferToHuman`); call end with a summary.
  - Recording on or off per consent.
  - Usage events: minutes, cost.
- **Behaviour:**
  - Business-hours and after-hours scripts.
  - Answers only from **approved business knowledge**; it does not invent answers.
  - Qualification questions come from the client's question set.
  - Bookings go through the same slot rules as DEV-052. Sensitive requests (legal, medical, billing disputes) escalate to a human.
  - Voicemail fallback on provider error.
  - Language configured per install.
- **Consent:**
  - A recording disclosure at call start, where recording is enabled. Two-party-consent states are treated as the default (counsel review: OT-LEGAL-02).
  - Transcripts are retained under the client's retention policy.
- **Cost controls:**
  - Per-install monthly minute cap.
  - At 80% of the cap the owner gets an alert; at 100% the module pauses and calls go to voicemail.
- **Provider choice is open (D-37):** candidate families are listed in [04](04-integration-research.md), all **unverified** until DEV-002 or the owner pastes current pricing.
- **Not assumed for everyone:** the diagnostic recommends it only where a finding shows missed calls or after-hours demand.

---

## 5. Scaling Map

### 5.1 Phases are display groups over the existing twelve stages (no backend change)

| Phase | Stages |
|---|---|
| Attract | `lead`, `questionnaire` |
| Diagnose | `meeting`, plus "diagnostic approved" (a milestone, not a stage) |
| Commit | `proposal`, `agreement`, `payment` |
| Launch | `onboarding`, `scaling_project` |
| Build | `execution`, `owner_approval`, `delivery` |
| Grow | `ongoing_service` |

### 5.2 Company map (`GET /api/scaling-map`, owner and manager)

- **Counts per stage:** from `engagements` where status is open, excluding `is_demo` unless the user switches to the practice view.
- **Bottlenecks:** stages ranked by the number of engagements whose blocker is unmet, oldest first. The blocker text comes from `lifecycle.ts`.
- **Pending approvals:** from `approvals` by kind.
- **Incomplete integrations:** from the run manifest and `client_module_installations` not `live`.
- **Blocked projects:** tasks `blocked` plus unmet dependencies.
- **Agent readiness:** the count of agents per lifecycle step ([03 §8.2](03-functional-spec.md#82-lifecycle-no-step-may-be-skipped)).
- **Automation readiness:** installations by status.
- **Delivery progress:** releases ÷ deliverables in approved plans.

### 5.3 Client map (`GET /api/engagements/:id/scaling-map`, scoped like the client record)

It shows:
- The current stage and phase.
- The approved diagnostic (or "None yet").
- Selected services and modules with their status.
- Milestones and tasks, with dependency edges.
- Who is assigned (people and agents), deliverables and their approval state, and gates passed and pending.
- Current blockers, completed work and upcoming work.
- KPI baseline, target and current, once DEV-060 lands. Until then the map says "No KPIs recorded".

### 5.4 Rules

- **No figure is computed in the browser.** Each node carries `source` (table plus id), so the **Explain** control can say where the number came from.
- **Planned items** (modules `planned`, services not yet in a plan) render outlined, with the word "Planned".
- **Accessible equivalent:** every map has a "List view" toggle rendering the same data as a table. Keyboard order follows the phases. Colour is never the only signal.
- **Performance:** one query per map. The company map is cached for 60 seconds per organization.

---

## 6. Explain and Guided Mode

### 6.1 Explain

- A `?` control beside each screen title, each map node, each approval and each module.
- It opens a side sheet (bottom sheet on phone) with the brief's eight answers:
  1. What is this?
  2. Why does it matter?
  3. What is happening now?
  4. What data is used?
  5. How does the automation work?
  6. How to do it by hand.
  7. What could go wrong.
  8. How to verify.
- **Answer 3 ("happening now") is live:** filled from the same record the screen shows, with its `source`. **Answers 4–8 are guide content.**

### 6.2 Guides

| Table | Columns |
|---|---|
| `guides` | `key` (e.g. `explain.proposal`, `guided.add_lead`); `version`; `status` (`draft, approved, retired`); `body jsonb` (the eight answers, or steps); `applies_to` (screen or route); `approved_by/at`; `source` |

- Only `approved` content shows a normal badge. Drafts show "Draft guide, not reviewed" (D-32).

### 6.3 Guided Mode

- A per-user toggle (stored on `memberships.preferences`).
- When on, the workflow cards listed in the brief (add a lead, qualify, build a proposal, approve a contract, **test** a payment, create a project, assign an agent, configure an automation, review a deliverable, read reports) show step-by-step overlays. Each step points at the real control and explains it.
- **Guided Mode never performs an action itself.** The user clicks the real button, and every existing gate applies.
- **Test a payment** runs only on a practice project, or in fixture mode.

---

## 7. Proposal builder with tiers

This extends `proposal_versions` (E). It does not replace it.

- **Options:** a version gains `options jsonb`, holding up to three named options (default names "Essential", "Growth", "Scale"; editable). Each option has:
  - line items, each with `service_code` and version (or custom), quantity and unit price
  - setup and recurring fees; third-party costs (shown, not billed by us unless marked); ad budget (shown, paid to the platform)
  - timeline, client responsibilities, assumptions, dependencies, exclusions, and approval requirements
- **Totals:**
  - Computed on the server by the existing `priceProposal` (E), applied per option. Browser totals stay refused (E).
  - Each line shows its catalog `price_status`. An `unapproved` catalog price needs the owner's explicit confirmation on that proposal, recorded in the approval.
- **Acceptance:**
  - The client picks one option. The accepted hash covers the whole version plus the picked option.
  - The billing schedule is built from the picked option only.
  - Hash rules stay as they are (E).
- **Submit is blocked** while:
  - any linked diagnostic `blocker` finding is unresolved, or
  - any line has a prerequisite missing from the same option, or
  - an option total is 0.
- A version with no options behaves exactly as today.

---

## 8. Project creation, templates, practice projects

### 8.1 The New Project button (Projects screen)

It offers three choices:
1. **From an existing client.** Pick an engagement. The sheet lists the prerequisites from `delivery.ts:36` (accepted proposal; onboarding checklist complete) and the approvals still missing. **Create** is enabled only when they are met, and it calls the existing endpoint (E `POST /api/engagements/:id/project`).
2. **From a template (preview only).** Shows a template's milestones and tasks (from catalog `project_template` or a playbook). It can be **applied** only to an engagement that passes the same gates. There is no bypass.
3. **Practice project.**
   - Created in the organization's **practice client** (`clients.is_demo = true`, name "Practice — <name>").
   - It gets a synthetic engagement that skips commercial steps **only because it is a practice client**. The server checks `is_demo` and records the reason "practice".
   - Practice records are excluded from analytics and the company map by default.
   - **The outbox, providers and agent runs refuse any job whose client is `is_demo`,** except fixture providers. This is enforced in `wrapProvider` and `agentGate`, not in the UI.
   - The result: no messages, payments, signatures, spend or agent model calls.

### 8.2 Plan generation from approved services

- **Input:** an approved diagnostic and the accepted proposal option.
- **Output:** a *draft* plan version. Its milestones and tasks come from each service's `project_template`. Dependencies use the catalog `prerequisites` and the template `dependsOn`.
- Dependency cycles are rejected with the cycle path. Each task carries `responsible_role` and `agent_capabilities`.
- The plan is submitted through the existing plan approval (E). On approval, tasks are created exactly once (E `applyPlanApproval`).

---

## 9. Agent workforce

This builds on [03 §8](03-functional-spec.md#8-agents) and the existing Academy.

| Role | Kind | Status |
|---|---|---|
| Orchestrator | AI agent | Review (D-23) |
| Design | AI agent | Review |
| Marketing (Made by Marq only) | AI agent | Review |
| SEO (rules and rubric) | AI agent | Review |
| Sales | AI agent | Planned (new) |
| Customer Support | AI agent | Planned (new) |
| Operations | AI agent | Planned (new) |
| Analytics | AI agent | Planned (new) |
| Assistant | AI agent | Deferred |
| Backend | **Builder** (Claude Code), not an in-app agent | Per D-23, unless the owner changes it (D-26) |

**Definitions shown in the UI:**
- **AI agent:** interprets and drafts.
- **Automation:** deterministic workflow.
- **Builder:** writes software.
- **Human expert:** specialist judgment.

### 9.1 Academy additions (per role)

These fields are added to the existing role and identity records:
- mission
- approved tools
- allowed data
- prohibited actions
- knowledge sources (with review status)
- training scenarios
- model config
- usage budget
- version history
- performance (from `agent_runs` and evaluation scores)

**"Trained" still means lifecycle steps 1–6 are complete.** Certification rules stay EcoDeMarq-style: at least 80% on at least 3 live sittings, valid 90 days for that exact SOP version, and simulated sittings never count (E `academy.ts`). Re-implemented, not shared.

### 9.2 Orchestrator dispatch (DEV-151)

- `dispatch_requests` (task_id, agent_id, capability, idempotency_key **unique**, status `queued, running, needs_review, accepted, revision_requested, rejected, refused`, refusal_reason).
- The steps follow the brief §7.3:
  1. Read the approved scope.
  2. Check task prerequisites (E dependency table).
  3. Pick a certified agent (E `agentGate`).
  4. Check the budget (pre-flight, DEV-070).
  5. Dispatch.
  6. Record the run (E `agent_runs`, append-only).
  7. Route the draft to the review queue.
  8. On revision, start a new run linked to the old one.
  9. Mark the task done **only** after a human accepts **and** the task's evidence rule is met (E).
- **No external action runs because an agent proposed it.** Proposals become approval requests of the right kind. Action classes follow EcoDeMarq's fail-closed pattern: internal drafts and research are automatic; anything external, spending, publishing or config-changing needs the owner.

---

## 10. Reuse and conflict matrix

| Item | Source | Decision | Reason |
|---|---|---|---|
| Catalog item shape (code, ranges, units, size tiers, verticals) | `mastermind-by-marq@c16464f:src/data/catalog.ts` | **Pattern** | Clean, typed structure. Prices are unapproved estimates: do not copy the numbers. |
| Catalog-to-SQL generator | `mastermind…:scripts/catalogSql.ts` | **Do not reuse** | Bound to Mastermind's Supabase |
| Universal core + industry swap/add questions; stable keys; retired keys never reused; `requiredIf`/`exclusive` | `mastermind…:src/data/questionnaire.ts` | **Pattern** | The model for §2 |
| Pillar scoring → stage, flags, offer, next step (server-only) | `mastermind…:questionnaire.ts scoreIntake` | **Pattern** | Close to the diagnostic; scores stay server-side |
| Locked question copy from an external vault | `mastermind…:src/data/questionnaireLocked.ts` | **Do not reuse** | A different product's wording and source of truth |
| Leveled playbook → tasks | `mastermind…:src/data/seoPlaybook.ts` | **Pattern** | Basis for playbook packages (§11) |
| Journey steps → delivery phases | `mastermind…:src/data/madebyJourney.ts` | **Pattern** | A cross-check for the six service phases, once OT-BRIEF-01 provides the source |
| "Pending approval" price gate | `mastermind…:src/data/selfServePricing.ts` | **Pattern** | Fail-closed pricing (principle 5) |
| Action classes, fail-closed authorization, daily caps | `ecodemarq@58f32f7:server/src/academy/autonomy.ts` | **Pattern** | §9.2 |
| Certification and eval gate, rubrics, golden suites | `ecodemarq…:server/src/academy/{certification,gate}.ts` | **Pattern** | Already mirrored in `academy.ts`; extend, do not share |
| Budget reservation before a call; ledger | `ecodemarq…:server/src/llm/{budgets,ledger}.ts` | **Pattern** | DEV-070 |
| DocuSeal and Stripe services, accounts, data | `ecodemarq…:server/src/apps/agreements.ts`, `billing/` | **Do not reuse** (patterns already adopted) | EcoDeMarq's accounts and database (ADR-02) |
| START_HERE, DECISIONS template, UPDATE_POLICY, RUN and `claude-ready` contract, brief and status templates | `ecodemarq-workspace@cc5d048` | **Pattern** | Mirror in `madebymarq-workspace` with Made by Marq names (OT-WORKSPACE-01) |
| Agent knowledge-base content | `ecodemarq-workspace:agents/*` | **Do not reuse** | Owned by EcoDeMarq and unreviewed; verdicts in [03 §8.4](03-functional-spec.md#84-agent-folder-verdicts) |
| `knowledge/madebymarq/*` stored in EcoDeMarq's workspace | `ecodemarq-workspace:knowledge/madebymarq/` | **Pattern only; re-verify before moving** | Made by Marq facts living in another business's repo (OT-WORKSPACE-02) |
| Mastermind's `CLAUDE.md` auto-push and Supabase ids | `mastermind…:CLAUDE.md` | **Do not reuse** | Mastermind's Supabase must not be touched; we work through PRs only |

---

## 11. Industry playbooks (optional packages)

**A playbook is data, not code:** `playbooks` (key, version, status, `match jsonb`, `question_modules`, `service_codes`, `module_codes`, `risks`, `specialists`, `kpis`, `source`, `approved_by/at`).

- **Matching:**
  - Uses industry text, NAICS prefix and tags.
  - **Suggests** a playbook; staff confirm it.
  - No match = no playbook, and nothing is blocked.
- **Starter drafts** from the brief, all `draft` until approved (D-36): beef and food products, restaurants, home services, e-commerce brands, fitness, professional services.
  - They are **examples, not boundaries**.
  - The beef playbook lists processing, inspection and labeling as `specialist_needed`, because those are regulatory determinations the system must not make.
- **Learning loop:**
  - After a project closes, staff may propose a playbook update from what was verified: workflows that worked, mistakes, SOPs, research.
  - The proposal is a new `draft` playbook version, linked to the evidence. **Nothing reaches agent knowledge or a playbook without owner approval.**

### 11.1 Unknown industry (the amendment's twelve steps → where each lives)

| Step | Where |
|---|---|
| 1. Identify the business model, stage, geography, customers and goals | `business_profiles` (§1.1) |
| 2. Industry and competitor research, from approved sources | A research finding with `evidence_label=research` and a citation; agent capability `research` (draft) |
| 3. Regulations, licensing and specialists | `legal_industry_constraints` findings + `specialist_needed` |
| 4. Adaptive questionnaire | §2: a draft module, owner-approved |
| 5. Evaluate acquisition through growth | The 23 dimensions |
| 6. Select from the catalogs | §3.3, §4 |
| 7. Propose new services or modules | A `draft` catalog row with `implementation_status=planned`, flagged "new capability" |
| 8. Strategy, proposal, roadmap, tasks | §1.3, §7, §8.2 |
| 9. Licensed or specialist work | `specialist_needed` findings → excluded from our scope, or added as a third-party line |
| 10. Owner approval before execution | The existing approvals |
| 11. Client-specific metrics | KPIs (DEV-060) |
| 12. Knowledge promotion | §11, learning loop |

---

## 12. Navigation (proposed; needs D-24)

| Group | Items |
|---|---|
| Today | Overview, Scaling Map |
| Sales | Outreach, Proposals |
| Delivery | Onboarding, Projects, Service Catalog |
| Automation | Agents, Automation Modules |
| Business | Team, Analytics, Billing |
| Help | Guides |

- **Drawer:** a left drawer at every width, opened by a hamburger in the header. It is a modal sheet with a backdrop, focus trap and Escape to close; the first item receives focus; `inert` is set on the page behind it.
- **Desktop:** an optional pinned sidebar on desktop (D-25).
- **Visibility:** role-based exactly as today (`ops.tsx:35-42`). An item whose screen is not built does not appear; there are no dead links.
