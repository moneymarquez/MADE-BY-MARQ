# 11. Reconciliation: the December 10 master brief against main

**Date:** 2026-12-10.
**Audited revisions:**
- `MADE-BY-MARQ@361f10a` (main, after PRs #32–#36)
- `madebymarq-workspace@9bca889`
- `mastermind-by-marq@c16464f`
- `ecodemarq@58f32f7`
- `ecodemarq-workspace@cc5d048`

**Briefs reconciled:**
- The December 9 master brief, which this folder's files 01–10 answered.
- The December 10 brief *"Unified Master CRM, Business Scaling Engine, AI Workforce & Automation Infrastructure Brief" v1.0*.
- Its amendment, *"Universal business support"*.

**What this is:** a read-only audit and a plan. Nothing was built, merged, deployed, sent or spent while preparing it.

## Status labels

The brief asks for four labels. They are used exactly as defined there:

| Label | Meaning here |
|---|---|
| **Implemented** | In code on main, with automated tests (fixture providers) |
| **Partially implemented** | In code, but incomplete, not wired to the UI, or without tests |
| **Planned** | Written in a plan or brief; no code |
| **Verified** | Shown working in the intended environment (staging or production) with recorded evidence |

**Nothing in this CRM is Verified yet.** No owner-run evidence has been recorded for any OT task, and no adapter has run against a real Stripe, DocuSeal, Resend, Supabase, Google, Meta or Anthropic account. A passing fixture suite is not proof that an integration works.

## Source documents that could not be found

The brief refers to three documents that are **not in any of the five repositories** or their issues:

1. **The December 10 redesign brief.** It is the source of the DEV-1xx sequence and the "twelve questions". This plan uses the DEV-1xx list and the twelve questions as quoted in the v1.0 brief.
2. **The Complete Business Scaling Task Catalog.** It holds the service families, six service phases and Basic/Intermediate/Advanced levels.
3. **The Made by Marq AI Automation Catalog.** It holds the module families and modules.

Without them, the catalog schemas below are complete, but **no catalog rows are seeded from them**. The owner task **OT-BRIEF-01** asks for the three files to be committed (or pasted) so DEV-130 and DEV-160 can import them verbatim instead of inventing entries.

---

## 1. Current state, by brief section

Citations are `path:line` on `MADE-BY-MARQ@361f10a`.

### 1.1 Already implemented (with tests)

| Area | What exists | Evidence |
|---|---|---|
| Twelve-stage lifecycle | `lead → questionnaire → meeting → proposal → agreement → payment → onboarding → scaling_project → execution → owner_approval → delivery → ongoing_service`, plus `closed`. Transitions are linear, idempotent and version-locked, and every stage has a named blocker. | `server/ops/lifecycle.ts:15-18`, `:40-104`; `tests/ops/lifecycle.test.ts` |
| Leads and consent | Lead sources, duplicates flagged rather than merged (owner decision on #34), lead inbox, convert and disqualify. Consent and suppression per channel, failing closed. Import with dry run → apply → rollback. | `server/ops/crm.ts:287-556`; `0002`, `0012` |
| Questionnaires | Versioned templates (`content_hash`, draft/published/retired); guest links with autosave; the 4-question quiz (`quiz-a-v1`) with scoring | `server/ops/questionnaires.ts`; `worker/lib/quiz.ts:133` |
| Proposals | Versions with a server-side price, plan percentages that must total 100, and hash-bound approval and acceptance. Browser-supplied totals are refused. | `server/ops/commercial.ts:26-112`; `app.ts:550-555` |
| Contract to cash | DocuSeal send through owner approval; the signed redirect goes to the pay link; webhook-verified Stripe payment; countersign only after payment 1; payments pause; DocuSeal send pause | `commercial.ts:124-485`; `pay.ts`; `docuseal-redirect.test.ts`, `payments-pause.test.ts`, `pay-links.test.ts` |
| Onboarding | Checklist; accept or return; upload and download | `commercial.ts:433-485` |
| Projects | One project per engagement, created only after an accepted proposal and a complete onboarding checklist. Versioned plans; milestones become tasks on owner approval. **Task dependencies are enforced.** Evidence capture, deliverables, release approval and ongoing service. | `server/ops/delivery.ts:27-438`; `0004` |
| Academy and agents | SOP versions with provenance and sanitization checks. Six-dimension evaluations, each scenario run twice, with human review. Capability request → owner approval. `agentGate` checks the flag, status, budget, assignment, certification and the latest evaluation. Runs produce drafts only; side-effect actions are refused; cost is ledgered. | `server/ops/academy.ts:18-292`; `academy.test.ts` |
| Scheduling | Google Calendar + Meet: per-user OAuth, two freshly checked slots, holds with an exclusion constraint, sync and reconcile. 60-minute default calls up to 120 minutes. Busy-day alert. | `scheduling.ts`, `google.ts`, `busyday.ts`; `0014` |
| WhatsApp | Meta Cloud API adapter with consent, the 24-hour window, owner-approved templates, quiet hours, STOP opt-out and a signed webhook | `messaging.ts`; `0013`; `whatsapp.test.ts` |
| Security | MFA at aal2 on every request; owner step-up; staff scoping; tenant-composite keys; append-only audit; outbox with dedupe; rate limits; webhook signatures; backup round-trip; gated rollback | `authz.ts`; `0006`; `migrations.test.ts`; `backup.test.ts` |
| Feature flags | `OPS_FLAG_OUTREACH`, `_PAYMENTS`, `_EMAIL`, `_CALENDAR`, `_AGENT_ACTIONS`, `_WHATSAPP`, plus `OPS_PAYMENTS_PAUSE` and `OPS_DOCUSEAL_PAUSE_SENDS`. **All default off.** Provider mode defaults to `fixture`. | `config.ts:181`, `:212-219`; `units.test.ts:21` |
| Design system | White page, cream raised surfaces, brand tokens, Fraunces and Inter, the official wordmark, grouped navigation (sidebar, icon rail, bottom bar) | `ops-app/src/ui/tokens.css:7-37`; `ui/shell.tsx`; previews approved (OT-DESIGN-01) |

**Test count:** 27 files and 357 passing tests on the last full local run.

### 1.2 Partially implemented

| Area | What is missing | Evidence |
|---|---|---|
| Proposal stage check | Creating a proposal reads the engagement stage but never checks it | `commercial.ts:52` |
| Disputes | Marked `needs_reconciliation`; no resolution flow (DEV-013 not built) | `commercial.ts:328-396` |
| Agent capabilities | Five capabilities exist in the enum, but only `draft_task_output` can run | `0005:100`; `app.ts:628` |
| Agents in the UI | Academy is a tab inside Team. No Agents section, roster page or review queue screen. | `ops.tsx:700-703` |
| Milestone progress | Milestones show as text "key → status", and `progress` is never computed (R-12) | `ops.tsx:605-691` |
| Billing | No Billing screen; totals appear only on Analytics. The preview's Billing screen was approved but not built. | `nav.ts:8-9` |
| Outreach board | The preview's Kanban, list and forecast views are not built; Pipeline is a table | design-previews README |
| Demo data | `is_demo` exists on clients, leads and events, and analytics exclude it. There are no practice projects. | `0002`; `analytics.ts` |
| Client portal styling | The portal and the public questionnaire still use the old dark theme | `ops-app/src/styles.css:10-15` |
| Mobile shell | Bottom bar is `sticky`, not fixed. No `viewport-fit=cover`, so the `env()` insets resolve to 0. `100vh` everywhere. Root font 15px, so iOS zooms into inputs. The More sheet has no backdrop, focus trap or scroll lock. The phone header is crowded. | `ops.css:87-162`; `ops-app/index.html:5`; `tokens.css:37` |
| Empty states | One dashed box with one line; no next step | `lib.tsx:107-114`, `:312-313` |
| Project creation | No **New Project** button. The only way is **Open scaling project**, inside an engagement on the client record. | `panels.tsx:244-252`; `ops.tsx:591-603` |

### 1.3 Planned only (no code)

Each item below is from the December 10 brief. None exists in code; the "In the Dec 9 plan?" column says whether the earlier plan already covered it.

| Item | In the Dec 9 plan? |
|---|---|
| Universal business diagnostic (situations A–F, 23 dimensions, report) | No. Mastermind's leak-first scorecard is referenced for KPIs only. |
| Adaptive (branching) questionnaires | No. Questions are versioned but have no conditions. |
| Industry field and industry research | No. "Industry" is free text inside the legacy audit answers only. |
| Service catalog (structured, versioned, priced) | No |
| AI automation module registry and installations | No |
| AI receptionist | No |
| Proposal tiers (three options) built from the catalog | No. One line-item list per version. |
| Scaling Map (company and client views) | No |
| Explain control, Guided Mode, guide library | No |
| Practice projects and project templates | No |
| Hamburger drawer navigation | No. The approved design has a sidebar, an icon rail and a bottom bar. |
| Industry playbooks as optional packages | No |
| KPIs, baselines and client reports | Yes: DEV-060, DEV-061, M-0018 |
| LLM adapter and usage ledger | Yes: DEV-070, M-0017 |
| Agents tab, review packets, eval scenarios | Yes: DEV-071, DEV-072, DEV-073 |
| Qualification state machine | Yes: DEV-054, issue #22 |

### 1.4 Verified

**None.** The staging journeys that would verify the money path (#16) and the intake funnel (#23) are owner tasks that have not been run.

---

## 2. Gap analysis against the three visions

| Vision | Covered today | Gap |
|---|---|---|
| **Business Scaling Engine** (diagnose → strategize → propose → approve → execute → verify → optimize) | Propose → approve → execute → deliver is strong and gated | No diagnostic record, no strategy step between questionnaire and proposal, and no "verify/optimize" loop (KPIs not built) |
| **Service and automation catalogs** | Nothing | Two schemas, owner-approved seed data from the source catalogs, a catalog UI, catalog-driven proposals and plan generation |
| **AI workforce** | The Academy's governance core (SOPs, evals, capabilities, gate, drafts only) | A roster screen, run and event logs in the UI, a review queue screen, an Orchestrator dispatch loop, an LLM adapter, usage budgets per agent |
| **Universal business support** (amendment) | Lifecycle, questionnaires and projects are industry-neutral already: nothing in code limits industry | Industry as structured data, adaptive question sets, research with cited evidence, unknowns lists, specialist flags, and knowledge promotion with review |
| **Design** | Tokens, wordmark, light theme, grouped nav | Drawer nav decision, sheet components, empty states, mobile fixes, Scaling Map visuals, Explain |

---

## 3. Design conflicts and how this plan resolves them

| # | Conflict | Resolution proposed | Owner decision |
|---|---|---|---|
| C-1 | The brief replaces the phone bottom bar and tablet icon rail with a **left hamburger drawer**. The previews the owner approved on Dec 10 (OT-DESIGN-01) used a bottom bar and an icon rail. | **Resolved Dec 10:** the owner chose the drawer (D-24). The visuals are approved from the DEV-110 previews (PR #40) before DEV-112 builds it. Meanwhile DEV-100 (PR #38) fixes the current bar. | D-24 (decided) |
| C-2 | The brief's nav groups (Today, Sales, Delivery, Automation, Business, Help) differ from the live groups (Today, Sell, Deliver, Business). | Adopt the brief's groups when the drawer ships; keep the route ids (`/app/outreach` and so on) so links survive. | D-24 |
| C-3 | **Billing** appears as a nav item, but D-11 (who sees Billing) is still open and DEV-040 is not built. | Show Billing only when DEV-040 ships, owner-only until D-11 is answered. | D-11, D-35 |
| C-4 | The brief lists **Backend** among proposed roles; D-23 (recommended, not yet confirmed) rejects Backend as an in-app agent, and the brief itself says to preserve that. The seed still marks `backend` as `defer`. | Keep Backend as a **builder** role (Claude Code), shown on the roster as "Builder, not an in-app agent". Change the seed verdict to `reject` only after D-23 is confirmed. | D-23, D-26 |
| C-5 | The brief's twelve stages are the live ones, but the brief also asks for "phases". | Phases are **display groups only** (see [12 §5](12-scaling-engine-spec.md#5-scaling-map)); stage ids do not change. | none |
| C-6 | The brief says service phases and Basic/Intermediate/Advanced levels must stay separate; a single "tier" field would collapse them. | The catalog schema keeps `phase` and `complexity` as separate fields; proposal **tiers** are a third, unrelated concept (Good/Better/Best options). | D-27 |
| C-7 | "Academy location": the Academy is a tab in Team today; the brief puts Agents in an Automation group. | Move the roster to **Automation → Agents**; keep certification inside the agent page; Team keeps people only. | D-31 |
| C-8 | The brief says a project can be created "from a template" and as "practice". Today only a paid, onboarded engagement can open one. | Templates are **previews** until attached to an engagement that passes the existing gates. Practice projects live in an isolated **practice client** that is flagged `is_demo` and blocked at the outbox and provider layer. | D-30 |
| C-9 | Universal support vs. "industry playbooks": a fixed industry list would become a gate. | Industry is free text plus an optional NAICS code; playbooks are optional packages attached by match, never a required choice. | D-36 |
| C-10 | The portal still uses the dark theme while the ops app is light. | Restyle the portal in DEV-114 with the same tokens. | none (follows D-01) |
| C-11 | The brief's "Proposals" nav item vs. proposals living on the client record. | A Proposals list screen (all open versions) that links to the client record; no second editor. | none |

---

## 4. Reuse and conflict matrix

See [12 §10](12-scaling-engine-spec.md#10-reuse-and-conflict-matrix).

---

## 5. What does not change

- The commercial sequence (D-04): the client signs, pays (webhook-verified), then the owner countersigns, then onboarding.
- Made by Marq is the system of record (ADR-01). EcoDeMarq is not a runtime dependency (ADR-02).
- Every sending flag defaults off. Agents draft; humans approve.
- Stage identifiers, migrations 0001–0014, audit append-only, idempotency keys.
- `ops/owner-tasks/README.md` stays the canonical owner-task register (ADR-10).
