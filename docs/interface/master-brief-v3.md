# Made by Marq Ops — Interface & Portal Master Brief v3
**Status:** review candidate, not deployment authorization.  
**Companion:** MBM-Ops-Experience-v3.html. This is a standalone interactive demonstration with fictional data, not an application connected to real services.  
**Repository:** moneymarquez/MADE-BY-MARQ. Preserve existing operational functionality. Build from current main and coordinate with in-flight PRs. This specification supersedes the first prototype only after the owner's approval.

## 1. Product decision

One agency operating system, three distinct role experiences. The owner runs the company; reps supervise assigned agents, sell and hand off work; clients see the work and business results that concern them. A single business identity and shared, server-backed lifecycle must connect all authorized views. Do not create duplicate leads, client profiles, pricing calculators, contracts, projects, support queues or agent runtimes.

Two revenue motions (Quick Wins / Growth / All) are a persistent **owner focus filter**, not a separate product, access control or database. Quick Wins prioritizes fast, straightforward website, booking, SEO, design, Shopify and integration work. Growth prioritizes customer acquisition and retention in higher-value businesses. Target actual evidence of need and economics, never stereotypes or a guarantee of results. Keep the current Mil pitch untouched until owner provides copy.

### Interface principles
- Use the existing Made by Marq wordmark, light surface language and restrained blue accent for internal views; gold accent in client-facing views. Preserve brand assets and approved master files. No gratuitous gradients, badges, duplicate metrics, oversized explanatory banners, or piles of nested navigation.
- Five persistent areas per role; subnavigation only for the chosen department. At any moment one primary action, a compact supporting context, and clear empty/loading/error states. Deep links and browser Back must work; desktop left rail, mobile bottom bar or accessible responsive equivalent.
- Read models should be fast; never wait for an LLM to paint an entire screen. Fetch only needed data, paginate, use stable cached last-known data with timestamps, skeletons when loading, and reconcile optimistic actions from the authoritative response. Use asynchronous agent job events or bounded polling. Distinguish working, queued, awaiting review, blocked, failed, canceled, completed; no fake online or live progress.
- Use accessible landmarks, semantic headings, labeled controls, focus rings, 44px practical touch targets, keyboard modal focus trap/return, reduced motion, sensible contrast, no horizontal page scroll. Target 320/390/768/1024/1440 px; avoid clipping, dense mobile tables, sticky controls obscuring content.
- Treat unknown measurements, costs, connector states and unavailable results as unknown, not zero. Keep illustrative data confined to an explicitly isolated demo environment; no fake business metrics in real portals.

## 2. Role-specific navigation

Owner:
| Primary area | Secondary views | Next action |
|---|---|---|
| Home | Decision inbox, daily routine, relevant focus KPIs, recent activity | Prioritized action with reason, owner approval or Power Hour |
| Sales | Power Hour, lead pool, follow-ups, pipeline, outreach, scorecard | Review/call/contact only if eligible |
| Clients | Searchable portfolio, company profile, discovery, proposal & agreement & payment, delivery, portal access | Resume current stage; forms unlock progressively |
| Management | Portfolio, growth plans, catalog, cost/financial reports, integration registry, ongoing service | Resolve prioritized issues and validate results |
| Workforce | Activity, people/invites, Academy/SOPs, quality review, agent limits/settings | Review evidence or grant capability |

Rep:
| Primary area | Secondary views | Next action |
|---|---|---|
| Today | Assigned daily target, required tasks, due callbacks, readiness | Continue training or start assigned Power Hour |
| Power Hour | Lead card, research evidence, permitted contact channels, notes, approved pitch, outcomes | One eligible lead at a time |
| Follow-ups | Due, upcoming, completed, overdue; search and filter | Call/review/reschedule using approved policy |
| My pipeline | Assigned leads, meetings, handoff status, personal activity/scorecard, earnings if configured | Continue next authorized sales step or handoff |
| Agent guide | Capability, example input, result, evidence, intervention controls and practice | Inspect one sample run and handle an exception |

Client:
| Primary area | Secondary views | Next action |
|---|---|---|
| Overview | Current lifecycle, contact, action list, latest client-visible update | Continue setup, review work, or inspect results |
| My project | Setup, roadmap, deliverables, versioned feedback, files, change orders, updates | Provide missing input or approve a specific revision |
| Results | Baseline, agreed KPIs, trends, source coverage, reports, growth plans | Understand impact and review recommendations |
| Billing | Released proposals, agreements, invoices/installments, payment receipts, renewal/retainer terms | Review/sign/pay via authorized providers |
| Support | User-visible requests, threads, status, attachments, escalation/contact | Submit request or reply |

Account settings and security: role-aware profile, password/MFA, notification preferences, privacy, sign out. Do not force a sixth primary tab. Mobile should maintain the same mental model.

## 3. Identity, invitations and first-run experience

Reuse existing authentication and organization-scoped role enforcement. Owner/authorized manager can create invitations after review, assign only the intended role, organization, sales territory/lead assignment or client membership, and see pending/accepted/expired/revoked statuses. Tokens are single-use, expiring, hashed server-side, not in logs; safe repeat invitation and revocation. Client users belong only to their client account, potentially several explicitly assigned client contacts. Reps belong only to their agency and assigned records. Show no cross-tenant data even via URL, API, search, notification, export, file link, cached response or attachment. Owner view-as is a read-only audited projection, not impersonation with mutation authority. Demo role switch is absent in production. API permissions, not hidden UI alone, decide access.

First-login guide: role-aware five contextual steps, with an optional skip and replay. Provide a genuine welcome, role-specific examples, focus the actual UI target or safe walkthrough panel, let users resume. Persist completion per user, role and tour version; don't force repeat after each login. Mobile role tour should avoid covering actionable content; reduced-motion and keyboard support. Separate fictional training sandbox from live data. Invitations never send real mail without the existing approved send gate.

Owner: priorities → sales → client record → managed portfolio → agents. First-time reps land directly in the agent guide. Returning reps can replay it from Today. Client: overview → setup/project → results → billing → support. New client first login should offer setup as first action; managed client should see current service results. Completion of a tour is not approval, certification or consent.

## 4. Rep portal — operational depth

### First-login agent walkthrough

Open directly on the assigned agent workspace. Teach the controls with one fictional business and a short, replayable task. The rep can skip the demo. Power Hour, pipeline and follow-ups stay available under Sales. Introductory rep training covers operating the agents. The existing Academy continues to govern agent SOPs and capabilities.

1. Show each capability with its inputs, example output, last successful test and current availability. Lead research prepares evidence, outreach prepares a draft, QA flags an issue, delivery and growth modules report only what is implemented and permitted. Derive Live, Configured, Practice or Planned from backend configuration, access and test evidence.
2. Let the rep choose a bounded task for an assigned business, review its instructions and permitted downstream actions, and start it. Show the actual run ID, responsible agent, current step, last update and output.
3. In practice the researcher concludes “no website” from an empty directory field. Put that finding beside its source. If the rep accepts it, explain precisely what the directory proves and let them try again.
4. Hold downstream work, explain the evidence gap and request a corrected draft. Show the original and revised version, source and task history. Allow another correction or a handoff to the owner. If the rep lacks intervention permission, route the exception immediately to the authorized reviewer.
5. Pass the exact reviewed version to the next authorized step. Persist walkthrough progress separately from operational permissions. Completion has no effect on model spend, messages or access grants.

### Live controls and implementation order

Verified on main: server/ops/agent-runtime-routes.ts exposes run cancellation and assignment pause. server/ops/agent-runtime.ts checks capability, assignment and budget before paid work. Assignment pause affects the agent on that project. A run cancellation can take effect at the next cooperative checkpoint. The UI must show the scope and the server-confirmed state. Holding a single draft before release requires its own explicit review state.

First implementation PR: connect the assigned run list, step log, original output, evidence and last update to a rep-visible task view. Filter in the server by organization, project, assignment and capability. Display available actions from server authorization. Practice remains available with all integrations off.

Second PR: add versioned hold, correction and escalation commands for assigned drafts. Separate them from project-wide pause and cancellation. Route consequential actions to the owner. Record the actor, reason, run, output version, SOP version, timestamps and recipient of the handoff. Respect completed side effects, stale revisions, pending provider responses and retry limits.

Third PR: run one fixture lead from research through an unsupported claim, correction, new draft, supervisor review and authorized next step. Verify duplicate clicks, competing reviews, budget exhaustion, provider failure, timeout, permission loss and reconnect. Then verify one capped Anthropic task in staging with the owner. Use the same controls in the guide and assigned work. Add remaining capability-specific workflows as each passes its own end-to-end check.

### Daily selling
- A single eligible, assigned lead card: business name, phone/contact only when authorized, industry/area, evidence and source date, opportunity, contact eligibility, suppression status, assigned offer fit, approved pitch version when available, notes and history. Distinguish missing evidence from proof of no website.
- Five outcomes: no answer (eligible future follow-up), not interested (stop/review policy), do not contact (suppression across applicable channels immediately), book meeting (date/time/timezone, calendar id after authorized send), qualified/profile handoff (idempotent conversion and designated owner). Use backend established outcomes and mappings; don't split the workflow into parallel implementations.
- Require notes when necessary; no guessed invalid contact data; duplicate prevention and assignment conflict locks. Allow pause/resume and next lead; no repeat of suppressed or closed lead. Follow-up due date, reason, snooze/resolve, audit, owner escalation. Appointment availability, booking conflict and reschedule handling.
- Sales pipeline with state transitions and history, personal conversion rate with numerator/denominator, period and pitch/version breakdown where allowed; show next action. Rep can prepare client discovery and proposed scope only within permissions. Owner remains approval authority on overrides, discounts, contract releases, campaign sending and payments.
- Earnings only after approved commission plan exists: calculation version, eligible sale, attribution, paid vs pending vs reversed, dispute process, refund/chargeback adjustment. No fabricated commission rates or estimates portrayed as payable. Rep never sees agency-wide margin or another rep's private records.
- Support and training resources searchable by approved SOP, service, and topic. Managers can assign, view and coach without being given owner-only secrets or financial cost components.

## 5. Client portal — full lifecycle

### Pre-sale, acceptance and onboarding
- Invite only to a valid client relationship (prospect/pre-sale roles can see specifically released quote/signature flow; no project status until project exists).
- Client confirms contact, services/locations/hours, goals, brand, existing web/social presence, domain/hosting/booking/account ownership, brand assets and constraints. Collect only necessary data. Use secure scoped uploads and validated accepted types/size; malware scan, file access controls, expiration and deletion policy. Never collect provider passwords or API keys in general intake/chat; use approved delegated integrations or external password manager.
- Explicit current stage: invited, onboarding, proposal, agreement, payment-required, kickoff, design, review, implementation, QA, launch, handoff, ongoing service, paused/blocked, completed. Map to existing lifecycle entities rather than creating conflicting states. Single verified state and clear next blocker/action; don't claim actively building if no project exists.
- A released proposal must show exact services, quantities, terms, deliverables, exclusions, client responsibilities, revisions, dates, third party fees (known/unknown), one-time/setup and recurring amounts, taxes/fees if applicable and approval version. No internal list price, rationale, margin, agent notes or catalog identifiers. Client cannot change price directly; change requests go through scope modification and new approved version. Accepted/signed versions immutable.
- DocuSeal: exact approved commercial snapshot fills the agreement; signed webhook and provider record verified. Only after gate may a Stripe test/live link for the exact approved schedule be released. Link scoped to client/agreement/installment, short-lived as appropriate; never accept browser-provided amount, payment status, or arbitrary URL. Use webhook idempotency, retry, duplicate handling, refunds/failed/partial payment states. Recurring charges must not be treated as implemented until a subscription flow is tested.
- Once configured conditions are met, show payment-confirmed and kickoff steps, assign fulfillment tasks based on approved scope and SOP. If manual activation remains necessary, surface it honestly.

### Delivery, approval, communication
- Live roadmap for contracted scope only, with milestone owner, due/actual dates, verified evidence, dependencies, blockers and last updated. Compute progress from meaningful completed milestones, not arbitrary percentages. Indicate external dependency and what the client must supply.
- Deliverables have version, description, preview, attachments, proposed next milestone, and visible approval status. Review exact version; accept or request change with notes. Validate stale versions, prevent duplicate submissions, distinguish revisions included vs paid change orders. Every release and response stored with actor and time. Client may only see client-visible artifact projection, never raw agent prompts, internal work notes, secrets or protected files.
- Weekly client update: what completed, current work, what is due, blockers, upcoming decisions. Published by authorized users; agent drafts remain private until approved. Clear next contact and calendar; client notifications should deep-link to the relevant authorized view.
- Support: request subject, category, impact, description, permitted attachments, assigned response team, status open/in progress/waiting/resolved, timestamps, reply thread, escalation. Show promised response targets only if contract/policy defines them. Rep or agent may draft replies; outside communication requires send authorization. Owner can publish client-visible reply separately from internal notes. Include support history and reopening.
- At launch: explicit QA evidence, domain/hosting/booking integrations tested, agreed acceptance, handoff instructions and credential ownership. Keep project history available under authorized retention rules. Moving to Management requires an approved ongoing engagement; no inferred active retainer.

### Results and growth
- Client results vary by services actually contracted. Starter site may show launch and basic traffic if connected, not a fabricated revenue chart. Growth clients may show leads, qualified inquiries, appointments, sales/attributed revenue, conversion, ranking/visibility, email campaign metrics and retention/loyalty when genuinely measured and relevant.
- Every KPI includes meaning, reporting period, source, baseline/comparison when valid, sync timestamp, coverage, attribution and missing-data status. Separate confirmed facts, estimates and proposed strategies. Revenue/ad performance cannot be called verified without evidence. Avoid promises of guaranteed revenue or lead counts. Recommendations contain evidence, expected impact as hypothesis, cost/effort, dependency and approval requirements.
- Financial client interface shows only their agreements/payments, installment dates, receipts, subscriptions if implemented, renewal dates/cancellation terms and authorized changes. Owner-only cost/margin/AI/token data never enters the client payload.

## 6. Owner control plane and agent work

Home has an action-driven command center: actual collected revenue, sales performance, outstanding owner decisions, priority account risk and next action; not duplicate metrics. The Quick Wins/Growth filter changes relevant queue/offer/dashboard emphasis while preserving records and other filters. Use versioned catalog as the sole new-proposal price path. Owner confirms overrides/discounts/custom items and reasons, no silent edits; true costs broken down into labor, contractors, provider, AI, software, fees and overhead, unknowns explicit, actual versus estimated tracked separately. Include decision evidence, risk, proposed action and exact authorization scopes.

Workforce: async task list with agent identity, assigned project/business, stage, work progress, source evidence, output, model/token/cost ledger, last heartbeat, retries, failure, cancel status. Reconcile with server events; no made-up real-time statuses. Agent academy: versioned SOPs, daily concise evidence digest, practical benchmark, certification, reviewer feedback, proposed changes requiring approval. Grok QA/Revenue Advisor planned isolated machine principals with scoped read/review/notify/suggest capabilities—never share owner password or full admin role, no agent can self-approve. Set Anthropic spending limits with real model price verification and keep payments/email independent. No model invocation in prototype; $75/month/$5/day proposal remains subject to operational review.

Management: portfolio by client, lifecycle, service plan, outcomes, current blockers, health indicators with evidence, owner decisions, next service cycle and financial performance. Catalog/integration registry: actual version, install per client, dependencies, purpose, supported industry, documentation, verified date, costs, required permissions and failure handling. Growth plan uses customer acquisition plus retention (e.g. loyalty, referrals or follow-up) only after offer economics, consent and legal/platform requirements assessed. No campaign spend or messages without approved gates.

## 7. Existing implementation and phased handoff

Reference current audit: docs/launch/audit-2026-12-29.md on main. PRs #116 and #117 have merged. PRs #118 and #119 are open. Live activation requires separate verification. Re-read current PR states and actual merged code before implementation. Do not duplicate or overwrite these concurrent changes. Existing pieces: call queue/lead card/outcomes/follow-ups, versioned pitches, score data, owner approvals, CRM lifecycle, Academy/SOP and certification, portal Home/Progress/Numbers/Help, provider fixtures. Audit says live provider end-to-end validation, Power Hour page, complete pricing/scope wiring, overnight routine, management portfolio and supervisor identity were missing/partial at audit time.

Implement in reviewable PRs:
A. Route inventory and UI shell: roles, nav mapping, feature flags, existing links/redirects, interface tokens; preserve old routes during migration. Add user-specific onboarding tours and demo fixtures. Test role scopes and responsive layout before converting screens.
B. Sales/rep: reuse real Lead Card, assigned queue, follow-ups, suppression, score and Academy. Implement single Power Hour surface, rep daily dashboard, assigned pipeline, agent guide, invitation and rep deep links. Connect real data; no duplicate runtime.
C. Client: build current-state Overview and project roadmap, setup with safe file intake, released versioned approvals, tickets and updates; move existing Progress/Numbers/Help to new navigation compatibly. Keep published/private projections separate. Billing uses approved proposal/provider flow only.
D. Commercial integration: integrate #118+#119 after review/migration, exact agreement fields, client signature/Stripe test schedule, immutable versions and actual/estimated costs. Hosted synthetic end-to-end journey before any live activation.
E. Management/workforce: portfolio, service-cycle metrics, live job activity, reliable statuses, approval inbox, secure machine principals, digest and quality review. Only after Quick Wins launch blockers are cleared; don't delay selling with speculative functionality.
F. Final accessibility, security, reality and performance pass. Migrate incrementally with rollback and backup; record screenshots and acceptance results. No production deployment or live sends, real contracts, real payment, paid API activation, credential changes without owner approval.

## 8. Definition of done / acceptance evidence

Each PR must include changed route mapping, permissions matrix, tests, visual before/after, screenshots at desktop/mobile, test results, known limitations, migration/rollback, and owner action list. Verify rendered interface against approved prototype, not merely build success. Preserve design master; isolate changes; compare and reject unintended drift.

**Role/security:** anonymous access denied; rep cannot read another rep's lead by ID, client cannot read another client's project/billing/attachment/search/notification; manager cannot read owner-only costs; revoked/inactive invitations and roles denied; UI never elevates; audit actor and exact scope; view-as read-only.

**End-to-end synthetic acceptance:** approved owner creates sample target and lead; rep invited, tour persists, inspects sample evidence, intervenes, reviews a correction and escalates a task with history; lead assigned; call/meeting and follow-up recorded; do-not-contact suppresses; handoff creates/reuses company; owner builds catalog proposal with reasoned price adjustment; client sees exactly released scope only; DocuSeal test signature verified, Stripe test checkout and webhook, project activates when approved prerequisites met; client supplies assets; exact deliverable reviewed, change requested then revised/approved; owner sees decision; QA/launch evidence recorded; client sees appropriate reports plus ticket/reply; owner moves to ongoing management only when scope approved. Confirm no real charge or message. Replay all webhook and command idempotency cases. Invalidate stale approval versions and attempt unauthorized transitions.

**UI:** run every role's route/subroute on 320/390/768/1024/1440, desktop/mobile navigation, screen reader labels, keyboard/focus, contrast (axe), no horizontal page scroll, inspect long names/empty/loading/error/disconnected state, dark theme only if existing supported and verified. No clipped modals or sticky overlays. Tour skip/back/finish/replay, version persistence. Timings: capture p50/p95 route data and interactions, separate provider latency, prove UI is not blocked by slow agent job. Test reduced motion. Test actual signed-in representative/client accounts in isolated staging, not owner preview alone.

**Prototype verification.** The v3 session simulation covers 34 screen combinations and all 15 tour steps. Checks exercise an unsupported claim, invalid correction, corrected output, escalation, owner visibility, meeting and proposal flows, payment simulation, setup and support. Hosted role enforcement, browser layout, paid model execution and downstream provider behavior require staging validation.

## 9. Owner decision gate
Review the prototype's three experiences and choose any navigation or brand refinements before adopting as the visual target. Approve PR A separately, then integrate the live operational workflows. Explicitly approve each merge/deploy/activation and verify the launch journey. Leave existing sales pitch unchanged. Quick Wins revenue readiness takes priority over broad speculative feature expansion.
