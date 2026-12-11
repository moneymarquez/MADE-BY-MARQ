# Operations CRM — identities and permissions

Every rule below is enforced **on the server, on every request** (`server/ops/authz.ts` and the module that owns the action). The UI hides what a role cannot do, but hiding is only for clarity: a direct link or a hand-made request gets the same denial. Evidence for each row is in the tests named in the last column.

## Identities

| Identity | How it authenticates | Scope |
|---|---|---|
| **Owner** | Supabase password + TOTP (`aal2`), server session cookie. Signs in at `/login` with a username (`fluffyzebra`) or email; the username only maps to the account email on the server and grants nothing by itself (`tests/ops/partner-login.test.ts`). | Everything in the organization. Sensitive changes need a **fresh step-up**: the authenticator code re-entered within `OPS_STEP_UP_MINUTES` (default 10). |
| **Manager** | Same | All companies, pipeline and projects. Prepares commercial and delivery work. Cannot change rates once approved, contracts, payments, access, roles or agent capabilities. |
| **Staff** | Same | Only companies they own, were explicitly granted (`client_access`), or have open assigned tasks in. Same "not found" answer for missing and forbidden records (no existence oracle). |
| **Client** | Same account type, membership role `client` bound to one company | Portal projection of their own company only (`/api/portal*`). Never the staff API. Never sees internal notes, tasks, scores, transcripts, team paperwork or other clients' ids. |
| **Agent** | No login. A service identity (`agent_identities`) invoked by an owner/manager on a task | Project-scoped (`agent_assignments`), capability-scoped (`agent_capabilities` tied to an approved SOP version, a passing, human-accepted evaluation, a passed human-verified practical in a practice project, owner approval and an expiry; see [academy-certification.md](academy-certification.md)), budget-capped. Today's runner (`runAgentTask`) drafts only. Catalog and module work beyond drafting is authorized only by an owner-approved execution grant through `authorizeExecution` ([execution model](execution-model.md)); no executor calls it yet. |
| **Guest** | Public questionnaire token (hashed, expiring, rotatable) | Read its questions, autosave, submit once. Nothing else. |
| **Provider** | Webhook signature (`stripe-signature` HMAC with timestamp tolerance; DocuSeal shared header) | Its own receipt route. Deduplicated per provider, account, environment and event id. |

Human and agent identities are separate tables and separate principal kinds; audit events record `actor_kind` (`user`, `agent`, `system`, `provider`, `guest`).

## Membership lifecycle

`invited` → claim (email-bound, hashed, single-use, expiring token; one winner in a race) → `review_requested` → owner activates → `active` ↔ `suspended` → `offboarded`.

- Suspended, offboarded and review-requested members get an explicit denial on every request.
- Role change, suspension, offboarding and access revocation take effect **on the next request**: authorization reads the membership row each time, and sessions of offboarded or suspended members are revoked.
- Access removal (DEV-062, FG-133) suspends the membership rather than offboarding it, so the owner can later reactivate it; company grants must then be granted again. The membership rows of every owner are locked during removal, so two owners removing each other at the same moment cannot leave the organization without an active owner. Removal also revokes the person's open execution grants and cancels the open workflow runs assigned to them (their tasks are handed over or flagged as usual). Removal does **not** touch accounts outside this app (Google Workspace, GitHub, Dokploy, Stripe, DocuSeal and WhatsApp); the dialog says so, and the owner removes those in each service.
- MFA is required before any internal workflow. A password-only session (`aal1`) can only finish enrollment or verification.

## Action matrix

`✓` allowed · `step-up` owner with fresh step-up · `scoped` staff only within their company scope · `—` denied · `gate` only with a decision token from the execution gate (`authorizeExecution` not denied; for connector spend, publish and DNS actions also an owner approval of the exact payload)

| Area | Action | Owner | Manager | Staff | Tests |
|---|---|---|---|---|---|
| Team | Invite, revoke invitation | step-up | — | — | auth-team |
| | Change role, suspend, offboard, reactivate | step-up | — | — | auth-team |
| | Grant or revoke company access | step-up | — | — | auth-team |
| | Own checklist and profile | ✓ | ✓ | ✓ | auth-team |
| | Person page (role, status, grants, open tasks, recent activity, onboarding checklist) | ✓ (with audit details) | ✓ (no audit details) | own page only (others answer 404) | team-person |
| | Tick the manual onboarding item ("Role SOPs read"); computed items cannot be ticked | ✓ | ✓ | own page only | team-person |
| | Remove access (suspend, revoke every grant, end sessions, hand over or flag open tasks; one transaction, idempotent, audited) | step-up (never self; never the last active owner) | — | — | team-person |
| CRM | Read and edit companies, contacts, notes, follow-ups | ✓ | ✓ | scoped | auth-team, outbox-crm |
| | Lead inbox | ✓ | ✓ | scoped (converted leads of their companies) | outbox-crm |
| | Add a lead | ✓ | ✓ | ✓ | outbox-crm |
| | Convert lead to company + engagement | ✓ | ✓ | — | outbox-crm |
| | WhatsApp qualification script (#22): view it, start it, record an answer, offer new times, resume, stop, clear a flag | ✓ | ✓ | — | qualification |
| | Qualification settings: automatic start, templates, approve-each mode | ✓ | read only | — | qualification |
| | Switch the script to automatic mode (D-15: refused on staging and before 20 approved handoffs) | step-up | — | — | qualification |
| | Approve a scripted WhatsApp message (approve mode) | ✓ | — | — | qualification |
| | Record consent or suppression | ✓ | ✓ | ✓ | outbox-crm |
| | Lift a suppression | ✓ | ✓ | — | outbox-crm |
| | Import dry run | ✓ | ✓ | — | outbox-crm |
| | Import apply, import rollback | step-up | — | — | outbox-crm |
| Lifecycle | Stage transition (validated, versioned, idempotent) | ✓ | ✓ | scoped | lifecycle |
| | Skip questionnaire (override with reason) | ✓ | ✓ | — | lifecycle |
| Questionnaires | Create or publish a version | ✓ | ✓ | — | lifecycle |
| | Create or rotate a client link | ✓ | ✓ | scoped | lifecycle |
| Meetings | Request, reschedule, cancel, outcome, calendar link draft | ✓ | ✓ | scoped | lifecycle |
| Sends | Approve a document, calendar or questionnaire send | ✓ | ✓ | scoped | outbox-crm |
| | Approve an outreach send | ✓ | — | — | outbox-crm |
| Commercial | Draft and submit a proposal version | ✓ | ✓ | scoped | lifecycle |
| | Approve a proposal, agreement send, plan, release or capability (approval queue) | step-up | — | — | lifecycle |
| | Record client acceptance (exact approved hash) | ✓ | ✓ | scoped | lifecycle |
| | Build a proposal with options from the catalog (preview and save; prices only from approved catalog versions) | ✓ | ✓ | scoped | proposal-options |
| | Approve a proposal whose line price the catalog no longer approves (explicit per-line confirmation) | step-up | — | — | proposal-options |
| | Create agreement draft | ✓ | ✓ | scoped | lifecycle |
| | Countersign (after verified first installment) | step-up | — | — | lifecycle |
| | Cancel an agreement | step-up | — | — | lifecycle |
| | Authorize manual onboarding (no payment gate, reason recorded) | step-up | — | — | lifecycle |
| Diagnostic | View or save the business profile (each save is a new version) | ✓ | ✓ | scoped | diagnostic |
| | Draft a diagnostic; add, edit or remove findings, recommendations and roadmap items (draft only); submit; start a new version | ✓ | ✓ | scoped | diagnostic |
| | Approve a diagnostic (approval queue, hash-bound) | step-up | — | — | diagnostic |
| | View the D-29 checkpoint (`GET /api/diagnostics/checkpoint`: approved diagnostics for real companies, threshold 5, evidence). Read-only; it never changes the advisory policy. The Overview notice is shown to the owner only | ✓ | ✓ | — (403; clients 403) | taskdesk-plan-link |
| Adaptive questionnaires | List, view, create draft question modules (new version per key); submit a module for approval; preview for any profile | ✓ | ✓ | — | adaptive |
| | Approve a question module version (approval queue, hash-bound; retires the previous version) | step-up | — | — | adaptive |
| | Preview a client's assembled questions; start, fill in, save and submit an adaptive questionnaire; prefill the draft diagnostic | ✓ | ✓ | scoped | adaptive |
| Catalog | View families, items, versions, usability, modules, connectors | ✓ | ✓ | ✓ | catalog |
| | Create families; create items and modules; edit drafts; start a new version; submit for approval | ✓ | ✓ | — | catalog |
| | Approve a catalog or module version (approval queue, hash-bound) | step-up | — | — | catalog |
| | Retire an item or module (its code is never reused) | step-up | — | — | catalog |
| | Import dry run (JSON or CSV; no catalog writes) | ✓ | ✓ | — | catalog |
| | Import apply (creates unapproved drafts only) | step-up | — | — | catalog |
| | Create or edit a connector (credential env-var NAMES only); mark it `planned` or `fixture` | ✓ | ✓ | — | catalog |
| | Mark a connector `live_ready` (its flag must be on) | step-up | — | — | catalog |
| | View the client-delivery connector catalog (links, flag state, credential NAMES with set/unset only; never a value) | ✓ | ✓ | — | connectors |
| | Run a connector check on an installation (fixture test connection; recorded through the installation test path) | ✓ | ✓ | — | connectors |
| | Seed the connector catalog (helper only, no endpoint; inserts missing rows at `fixture`, never `live_ready`) | ✓ | ✓ | — | connectors |
| | Resolve a connector adapter for an installation (server code; also system/agent principals of the organization) | ✓ | ✓ | — | connectors |
| | Ads create-paused/pause, scheduled social posts, DNS apply: only with a single-use token from the durable store (`connector_action_authorizations`), issued after the gate did not deny and the owner approved the exact payload hash; the call must match that payload; no endpoint performs them | gate | gate | — | connectors, connector-approvals |
| | Request a connector action authorization (`POST /api/module-installations/:id/connector-actions`; opens an `ad_change`, `publish` or `dns_change` approval; never returns a token) | ✓ | ✓ | — | connector-approvals |
| | Read connector action authorizations and their status (never the token or its hash) | ✓ | ✓ | — | connector-approvals |
| | Approve or reject a connector action (`ad_change`, `publish`, `dns_change`; approval queue, bound to client, provider account, audience/target, budget ceiling, content and expiry) | step-up | — | — | connector-approvals |
| | Issue the token for an approved action (server code only; also system/agent principals of the organization) | ✓ | ✓ | — | connector-approvals |
| | View per-client connector credential metadata (scopes, expiry, revoked; never a value) | ✓ | ✓ | — | connector-approvals |
| | Revoke an installation's connector credentials (immediate; erases the sealed value) | ✓ | ✓ | — | connector-approvals |
| | Store a per-client connector credential (server helper only, sealed with `OPS_GOOGLE_TOKEN_KEY`; no endpoint, unused live) | ✓ | ✓ | — | connector-approvals |
| Modules | Install a module for a client (approved version only), checklist, record a test, pause, fail, retire, move to configured or tested | ✓ | ✓ | — | catalog |
| | Move an installation to `approved` or `live` | step-up | — | — | catalog |
| Execution | View grants; check a decision with the gate | ✓ | ✓ | — | execution |
| | Request an execution grant (agent or delegate) | ✓ | ✓ | — | execution |
| | Approve a grant (approval queue, hash-bound) | step-up | — | — | execution |
| | Revoke a grant (immediate) | ✓ | — | — | execution |
| Lead Intelligence (LIE) | View the catalog, extracts, territory recommendation; save **their own** standing preferences (versioned per person) | ✓ | ✓ | ✓ | lie |
| | Create a campaign and run; pause, resume, cancel; view runs and businesses | ✓ | ✓ | ✓ | lie |
| | Confirm, correct, dismiss or recheck a finding; add a manual finding; single-issue exception (written rationale, audited); add a manual prospect | ✓ | ✓ | ✓ | lie |
| | Start a call session (1–30 leads); record outcomes; follow-ups and reschedules; interest intake | ✓ | ✓ | own sessions, leads and follow-ups only (others answer 404) | lie |
| | Read another caller's private impressions | ✓ | ✓ | — (field removed) | lie |
| | Edit a shared pitch template (new version, stale save refused); create a personal variant | ✓ | ✓ | ✓ (others' variants answer 404) | lie |
| | Add a do-not-contact suppression | ✓ | ✓ | ✓ | lie |
| | Lift a do-not-contact suppression | ✓ (owner only) | — | — | lie |
| | Save the prospect to Made by Marq; book (free/busy re-checked); questionnaire draft, edit, approve, send (link + email draft for the approval queue) | ✓ | ✓ | own leads | lie |
| | Presales profile, mock-up and plan artifacts, meeting outcome; handoff (needs an accepted proposal version; one engagement only) | ✓ | ✓ | own leads | lie |
| | Scoreboard (staff see their own attempts only) | ✓ | ✓ | own | lie |
| Guest (LIE questionnaire) | Read its questions, autosave, palette and domain checks, submit once (hashed, expiring token; `/api/lq/:token`) | — | — | — | lie |
| Task Desk | View the desk (departments, groups, workflows, search, filters, counts) and any workflow's details and guide | ✓ | ✓ | ✓ | taskdesk |
| | Import the field guide: dry run (no catalog writes) | ✓ | — | — | taskdesk |
| | Import the field guide: apply (drafts only) | step-up | — | — | taskdesk |
| | Start an owner-manual run (a draft version is allowed) | ✓ | — | — | taskdesk |
| | Start a delegated run (approved version; assignee is a manager or staff member; the execution gate applies any limits) | ✓ | ✓ | — | taskdesk |
| | Start an agent run (approved version; agent on the project; denied, waiting for approval, or allowed by the execution gate) | ✓ | ✓ | — | taskdesk |
| | Approve or reject a waiting agent run (approval queue, hash-bound; the gate is checked again) | step-up | — | — | taskdesk |
| | View runs; add evidence; complete (needs evidence; the assignee's completion goes to review, a manager's to done) | ✓ | ✓ | own runs / scoped | taskdesk |
| | Cancel a run (an owner-manual run: owner only) | ✓ | ✓ | — | taskdesk |
| | "Do this with Task Desk" on a task from an approved generated plan: the run links that task (no new task). Another project's task: 409 (404 when out of scope); a catalog item other than the task's plan provenance: 409 | ✓ (any mode) | ✓ (delegate, agent) | — (403) | taskdesk-plan-link |
| | See a task's catalog code (`catalogCode` on project tasks and progress) | ✓ | ✓ | scoped | taskdesk-plan-link |





| | Authorize manual onboarding (no payment gate; reason recorded; names each waived project requirement, at least one) | step-up | — | — | project-readiness |
| | Waive a project requirement (`payment_verified` or `countersigned` only; reason required; one audited approval per requirement) | step-up | — | — | project-readiness |
| Onboarding | Start checklist (once), accept or return items | ✓ | ✓ | scoped | lifecycle |
| | Waive an onboarding checklist item | ✓ | ✓ | — | lifecycle |
| Projects | Create the project (once; all four readiness requirements met or owner-waived) | ✓ | ✓ | — | lifecycle, project-readiness |
| | Revise or submit the plan | ✓ | ✓ | scoped | lifecycle |
| | Generate a draft plan from the accepted proposal option (out-of-scope staff get 404, scoped staff and clients 403) | ✓ | ✓ | — | plan-generation |
| | View progress, dependencies, health and the gate timeline | ✓ | ✓ | scoped | plan-generation |
| | Create tasks | ✓ | ✓ | scoped | lifecycle |
| | Assign or reassign tasks | ✓ | ✓ | — | lifecycle |
| | Move own task (evidence and prerequisites enforced) | ✓ | ✓ | own only | lifecycle |
| | Finish a task out of review | ✓ | ✓ | — | lifecycle |
| | Capture, triage dispatch (triage creates an unassigned draft task) | ✓ | ✓ | scoped | lifecycle |
| | Artifact versions, submit for release | ✓ | ✓ | scoped | lifecycle |
| Service | Create plan, change status (activate, pause, resume, cancel) | ✓ | ✓ | — | lifecycle |
| | Schedule the next cycle, complete a cycle, open an issue | ✓ | ✓ | scoped | lifecycle |
| Academy | View, run fixture evaluation, review evaluation | ✓ | ✓ | — | academy |
| | Create SOP version (always a draft) | ✓ | ✓ | — | academy |
| | Approve an SOP version | step-up | — | — | academy |
| | Create agent | step-up | — | — | academy |
| | Request a capability (goes to the approval queue) | ✓ | ✓ | — | academy |
| | Pause an agent | ✓ | — | — | academy |
| | Activate or revoke an agent | step-up | — | — | academy |
| | Assign an agent to a project, revoke a capability | ✓ | — | — | academy |
| | Run an agent on its assigned task | ✓ | ✓ | — | academy |
| | Create a practical (always a draft; goes to the approval queue) | ✓ | ✓ | — | academy-practicals |
| | Approve a practical (hash-bound, approval kind `academy_practical`) | step-up | — | — | academy-practicals |
| | Start a practical attempt (practice client only), run it, record evidence | ✓ | ✓ | — | academy-practicals |
| | Verify an attempt, criterion by criterion (not the person who started it, unless no other owner/manager exists) | ✓ | ✓ | — | academy-practicals |
| | View readiness; edit an agent's profile | ✓ | ✓ | — | academy-practicals |

| Billing | View the reconciliation queue and recent runs (D-11: manager read-only) | ✓ | ✓ | — | reconciliation |
| | Run reconciliation on demand (read-only at Stripe) | step-up | — | — | reconciliation |
| | Resolve a reconciliation item with a note (audited; changes no money) | step-up | — | — | reconciliation |
| | Mark paid, or issue a refund | — | — | — | none: no such route. Refunds are made in the Stripe Dashboard and arrive by webhook |
| | Billing tab: balances by engagement, payment states, refunds, disputes, pay-link and checkout status (`GET /api/billing`; D-11) | ✓ | ✓ (read-only) | — | billing-tab, browser |
| | Billing tab: checkout, refund and dispute history (signed provider events) | ✓ | — | — | billing-tab |
| | Rotate or revoke a pay link from Billing (`/api/billing/installments/:id/pay-link/rotate`, `…/revoke`; reuses the pay-link functions; audited) | step-up | — | — | billing-tab, browser |
| | Issue or revoke a pay link from the client record (`POST /api/installments/:id/pay-link`, `…/pay-link/revoke`; D-42: owner only, the same as the Billing tab; the button shows only for the owner) | ✓ | — (403) | — | pay-links |
| | Export ledger or payments CSV (`POST /api/billing/export`; integers of minor units plus currency; formula cells escaped; audited) | step-up | — | — | billing-tab |
| | Billing v2 Overview (`GET /api/billing/summary`): cash collected, MRR, outstanding, upcoming 30 days, cash by month | ✓ | ✓ (read-only) | — (403, denial audited) | analytics-billing, browser-analytics |
| | Billing v2 Client billing (`GET /api/billing/clients`): contracts, service plans, schedules per client | ✓ | ✓ (read-only) | — (403) | analytics-billing, browser-analytics |
| | Services & pricing (`GET /api/billing/pricing`): versions, delivery estimates, estimated margins; direct cost shown to the owner only. New prices are proposed as catalog versions (D-28, owner approval, future-only) | ✓ | ✓ (read-only, no costs) | — (403) | analytics-billing, browser-analytics |
| | Expenses (`GET/POST /api/billing/expenses`, `PUT /api/billing/expenses/:id` with version, `POST …/:id/void`): bookkeeping only, minor units, void not delete, every write audited (`expense.create/update/void`) | ✓ | — (403, denial audited) | — (403) | analytics-billing, browser-analytics |
| | Financial forecast (`GET /api/billing/forecast`): projected vs actual cash, scenarios (audited `billing.forecast`) | ✓ | — (403, denial audited) | — (403) | analytics-billing, browser-analytics |
| | Charge, refund or move money from Billing v2 | — | — | — | none: no such route; amounts typed in the browser never reach Stripe |
| Proposals (G3) | Option cost and margin (`GET /api/proposals/:id/costs`): internal estimated delivery cost per option (owner-set, else the catalog estimate), margin and margin %. Not part of the proposal row, its content hash, the commercial panel, approvals, portal, pay links or agreements | ✓ | — (403, denial audited `proposal.costs`) | — (403) | g3, browser-g3 |
| | Set an option's cost (`PUT /api/proposals/:id/costs/:option`, version-checked, audited `proposal.cost_set` with from/to; no money moves, approval flow unchanged) | ✓ | — (403, audited) | — (403) | g3, browser-g3 |
| Leads (G3) | Record a contact attempt on a lead (`POST /api/leads/:id/contact-attempts`, append-only, audited `lead.contact_attempt`; nothing is sent) and list them | ✓ | ✓ | — (403) | g3 |


| Scaling Map | Company map (`GET /api/scaling-map`): phase and stage counts, bottlenecks, pending approvals, integrations not live (read-only) | ✓ | ✓ | scoped (only their companies; approvals without a company hidden) | scalingmap, browser |
| | Client map (`GET /api/clients/:id/scaling-map`): journey, gates, blockers, milestones, approvals (read-only) | ✓ | ✓ | scoped (404 otherwise) | scalingmap, browser |
| | Project Scaling Map delivery targets (in `GET /api/studio/projects/:id/map` header): on track / at risk / late from real tasks | ✓ | ✓ | scoped (read only) | g3, browser-g3 |
| | Set, adjust or clear a delivery target (`PUT /api/studio/projects/:id/targets`, version-checked, audited `delivery_target.set` / `.clear`) | ✓ | ✓ | — (403, denial audited) | g3, browser-g3 |
| Analytics | Funnel, sources, latency, billing, agents, operations | ✓ | ✓ | — | lifecycle (E02), browser |
| | Made by Marq (`GET /api/analytics/agency`): calls funnel, rates, conversion by group, channels, recommendations, cash collected | ✓ | ✓ (acquisition spend and CAC shown as "Owner only") | — (403, denial audited) | analytics-billing, browser-analytics |
| | Client growth (`GET /api/analytics/growth`, `…/growth/clients/:id`): portfolio and per-client score with evidence | ✓ | ✓ | — (403) | analytics-billing, browser-analytics |
| | Client growth writes: scope switch (`PUT …/scope`, reason required to turn off), new metric, reading (append-only), archive metric; each audited `growth.*` | ✓ | ✓ | — (403) | analytics-billing, browser-analytics |
| | AI workforce (`GET /api/analytics/workforce`): verified tasks, first-pass acceptance, corrections, reliability, cost per verified task, per agent | ✓ | ✓ | — (403) | analytics-billing, browser-analytics |
| | Profitability (`GET /api/analytics/profitability`): recognized revenue, collected cash, expenses, operating profit before tax, contribution margins (audited `analytics.profitability`) | ✓ | — (403 "Only the owner can do this.", denial audited) | — (403) | analytics-billing, browser-analytics |
| | Replay a dead-lettered job | ✓ | — | — | outbox-crm |
| Home (`/app/home`, Dec 11 design) | Dashboard (`GET /api/dashboard`): active clients, calls due, attention, workforce, activity, schedule, projects | ✓ | ✓ | scoped (their companies; only their own finished tasks in activity) | dashboard, browser-home |
| | New leads and revenue month to date on the dashboard | ✓ | ✓ | — (shown as "—" with a reason) | dashboard, browser-home |
| | Set their own daily cold-call goal (`PUT /api/dashboard/settings`, 1–200, default 20) | ✓ | ✓ | ✓ (their own only) | dashboard, browser-home |
| AI workspace | List agents, the orchestrator's state and their conversations (`GET /api/ai/workspace`) | ✓ | ✓ | scoped (conversations they take part in, and project conversations for companies they can access) | ai-workspace |
| | Start a direct, orchestrator, group or project conversation; post a message (`POST /api/ai/threads`, `…/messages`). Bodies never take an author, provider or model; agents do not reply to chat | ✓ | ✓ | scoped | ai-workspace |
| | Delegate a Task Desk task to an agent in the conversation (`POST /api/ai/threads/:id/delegate`; runs `runAgentTask` with every existing gate: flag, status, budget, assignment, certification, approval) | ✓ | ✓ | — (403) | ai-workspace |
| | Accept or reject an agent's output, once (`POST /api/ai/messages/:id/review`) | ✓ | ✓ | — (403) | ai-workspace |

Client portal actions (accept the proposal version shown, by its hash, and for a proposal with options the one option picked, DEV-132; submit onboarding items and files; download published files) are scoped to the client's own company. Another client's ids return 404 (`lifecycle` test "portal is isolated to its own company").

## Agent gates

An agent run produces an effect (a draft attached to the task, moved to review) only if **all** of these hold at run time:

1. `OPS_FLAG_AGENT_ACTIONS` is on.
2. The agent is `active` (not pending, paused or revoked).
3. It is assigned to the task's project and the task is assigned to it.
4. It holds an `active`, owner-approved, unexpired capability for the action, whose SOP version is still `approved`, whose evaluation is `passed` and human-`accepted`, and which is bound to a **passed practical attempt run in a practice client and verified by a person**. A newer SOP version, a failed re-evaluation or a failed practical suspends the capability.
5. In a practice project, only fixture providers are used: no live model call and no spend.
6. The estimated cost fits its remaining budget.

Otherwise the run is recorded as `refused` with the reason. Output that proposes a side effect, or follows instructions found in client-supplied text, fails evaluation. Every run logs model, prompt version, SOP version, cost and outcome.

## Practice environment (D-30)

A practice client (`clients.is_demo = true`) can never send, charge, sign, spend or reach a live provider or model. Enforced in code: the outbox job layer refuses (dead-letters and audits `practice.job_refused`) any job whose subject belongs to a practice client; the pay page shows "unavailable" for one; `authorizeExecution` denies external classes; `agentGate` refuses practice-project runs unless providers are fixtures. Practice data is excluded from analytics unless `includeDemo=true`. See [academy-certification.md](academy-certification.md).

## Execution grants

`authorizeExecution` (`server/ops/execution.ts`) answers `allowed`, `needs_approval` or `denied` with reasons, fails closed, and audits every decision (`execution.authorize`). The owner performs any approved item manually; managers and staff perform items whose approved version allows `human_delegate` (plus any owner-set limits); an agent needs an active, unexpired, unrevoked, untampered grant covering the code and action class, a current certification, budget room for the period, `OPS_FLAG_AGENT_ACTIONS` on for `external_send`/`spend`/`code_change`/`deploy`, and then the grant's approval policy. Clients are refused. External action classes are denied for any request that names a practice (`is_demo`) client. See [execution-model.md](execution-model.md).

## Proposed actions (December 10 brief; not built)

These rows are **proposals** from [plan 12](plan/12-scaling-engine-spec.md). They become part of the action matrix only when their brief ships. Server enforcement follows the same rules as above: hiding a control in the UI is never the protection.

| Action | Owner | Manager | Staff | Client | Notes |
|---|---|---|---|---|---|
| View company Scaling Map | ✓ | ✓ | – | – | DEV-120 |
| View a client's Scaling Map | ✓ | ✓ | scoped | – | Same scope as the client record |
| Draft business profile / diagnostic | ✓ | ✓ | scoped | – | DEV-125 |
| Approve diagnostic | ✓ + step-up | – | – | – | Hash-bound |
| Edit draft catalog row (service or module) | ✓ | ✓ | – | – | DEV-130, DEV-160 |
| Approve catalog version (prices, hours, costs) | ✓ + step-up | – | – | – | D-28 |
| Use an unapproved price on a proposal | ✓ (confirmed at approval) | – | – | – | Recorded in the approval |
| Approve question module / playbook | ✓ | – | – | – | DEV-126, DEV-135 |
| Create practice project | ✓ | ✓ | – | – | DEV-142; never sends, charges, signs or calls a model |
| Apply project template | ✓ | ✓ | – | – | Only to an engagement that passes the gates |
| Edit / approve guide | ✓ | – | – | – | DEV-121 |
| Toggle own Guided Mode | ✓ | ✓ | ✓ | – | Own preference only |
| Dispatch agent task | ✓ | ✓ | – | – | DEV-151; all agent gates apply |
| Review agent draft | ✓ | ✓ | – | – | Accept / request changes / reject |
| Module installation: configure, test | ✓ | ✓ | – | – | DEV-161 |
| Module installation: approve, go live | ✓ + step-up | – | – | – | Plus flag, non-fixture provider and consent |
| Pause module / agent | ✓ | ✓ | – | – | Takes effect before the next action |

## Audit

Every elevated action, and every denial of one, writes an `audit_events` row: actor, organization, correlation id, subject, outcome and redacted metadata. Denials are written outside the failing transaction so a rollback cannot erase them. The table is append-only: migration `0006_audit_append_only` rejects update, delete and truncate (`migrations` test). The money ledger (`ledger_entries`) is append-only too, from migration `0022_reconciliation` (`reconciliation` test): corrections such as dispute releases and refund reversals are new entries.
