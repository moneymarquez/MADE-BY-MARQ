# Made by Marq operations CRM: master research and implementation plan

> **December 10 update.** The Dec 10 master brief (Business Scaling Engine, AI workforce, automation infrastructure, universal business support) is reconciled in **[11](11-reconciliation-2026-12-10.md)** and specified in **[12](12-scaling-engine-spec.md)**, with additions to 02, 05–10 and `../permissions.md`. See [the Dec 10 deliverables](#december-10-deliverables) below.

**Date:** 2026-12-09.
**For:** owner review (Cristopher).
**Prepared from:** `MADE-BY-MARQ@bbb60aa`, `mastermind-by-marq@c16464f`, `ecodemarq@58f32f7`, `ecodemarq-workspace@cc5d048`, `madebymarq-workspace@9bca889` (PR #1 at `e7c86b5`).
**Status:** a proposal. It authorizes no build, merge, deploy, live payment, message or model spend.

## Evidence labels

- **confirmed**: read in code, or proved by a named test.
- **inferred**: follows from code that was read but not run.
- **unverified**: needs a live service, a vendor page that could not be fetched, or the owner.

Official vendor pages for Meta, Twilio, Google, Calendly, Stripe and DocuSeal were blocked by this session's network policy:
- Stripe facts come from Stripe's documentation search tool.
- The others come from quoted excerpts and are labelled as such.
- Anthropic pages were read directly.

## The ten deliverables

1. [Current-state audit](01-current-state-audit.md): implemented / fixture-tested / real-integrated / deployed, the defects found, and the brief's claims checked.
2. [Architecture decisions](02-architecture-decisions.md): ADR-01…11.
3. [Functional spec](03-functional-spec.md): the design system; the eight sections with every button's endpoint, permission, data change, audit, success, failure and duplicate behavior; the intake journey; quiz candidates; the agent lifecycle and folder verdicts.
4. [Integration research matrix](04-integration-research.md): WhatsApp, scheduling, Stripe, DocuSeal, Anthropic.
5. [Data model and migrations](05-data-model-and-migrations.md): M-0009…M-0021.
6. [Implementation briefs](06-implementation-briefs.md): DEV-001…091 in phases 0–7.
7. [Task tracker](07-task-tracker.md): owner tasks (24) separate from development tasks (37), with running counts.
8. [Risk register](08-risk-register.md): R-01…24.
9. [Test plan](09-test-plan.md): fixture, sandbox, staging (14-step payment journey, intake journey), production go/no-go.
10. [Owner decisions](10-owner-decisions.md): D-01…23 with recommendations.

## Executive summary

**1. The CRM's code is broad, but none of it is proven against a real service or deployed.**
- What is built and tested with fixtures: auth with MFA, team, CRM, a 13-stage lifecycle, questionnaires, proposals, DocuSeal and Stripe adapters, onboarding, projects, the academy, analytics, the outbox, migrations and backups.
- No owner task has evidence recorded.
- No adapter has run against a real service.
- Issue #16's "staging is up" claim is unverified.

**2. Four P0 defects sit on the path to money.** All are confirmed by reading code:
- The client portal crashes once a proposal exists (`ops-app/src/portal.tsx:62` vs `server/ops/commercial.ts:64`).
- There is no real pay link outside fixture mode (`commercial.ts:270-274`).
- The Stripe return URLs point to a route the Pay page doesn't handle (`providers.ts:323-324`).
- Installments 2+ never get a checkout (`commercial.ts:255,317,323`).

These come first. DEV-001 fixes the crash; DEV-010 (issue #14) fixes the other three.

**3. The only EcoDeMarq runtime dependency is the website pay broker**, and the EcoDeMarq endpoints it calls exist only on an unmerged branch. ADR-02 replaces it with an ops-owned pay API behind a switch, then removes it.

**4. Payments:**
- The flow: sign → pay on our page → webhook-verified payment → countersign → onboarding.
- Checkout Sessions are minted on demand. No automatic charging.
- A pause that keeps webhooks; reconciliation for disputes and partial refunds.
- Tax waits on a CPA.

**5. Outreach becomes a Pipedrive-quality board:**
- **Backed today:** stage, owner, next action and due date, timeline, blockers.
- **Needs migration M-0010/11 and decision D-14:** value, close date, probability, lost reason, avatars, labels.
- One pipeline.

**6. Intake:**
- **Quiz:** Candidate A (4 questions, no invented statistics) becomes the front door. The 23-question audit stays as the deeper step, and none of its data is discarded.
- **WhatsApp:** Meta Cloud API direct, consent-first, legal review before any real message.
- **Scheduling:** Google Calendar with Meet, and only freshly verified slots are offered.

**7. Agents:**
- None of the six imported folders is reviewed or approved.
- Orchestrator, Marketing (Made by Marq parts), SEO (rules only) and Design go to review; Assistant is deferred; Backend is rejected as an agent.
- The lifecycle: import → review → sanitize → approve SOP → evaluate → certify → assign → sandbox → approve → limited activation.
- Anthropic first, with a dedicated workspace, a spend limit and a usage ledger.

**8. Design:**
- A light white-and-gold system on the website's tokens, with the real wordmark.
- Previews for approval (DEV-020) before any restyle.
- Reliability work does not wait for the restyle.

## Fastest safe path

1. **Owner:** answer D-01…D-06, D-11 and D-21, and authorize Phase 0 plus DEV-010 and DEV-020 (OT-REVIEW-01).
2. **Claude:** DEV-001, 003–007, then DEV-010 and DEV-020, each in its own draft PR.
3. **Owner:** OT-STAGING-01, OT-AUTH-01, OT-STRIPE-01, OT-DOCUSEAL-01, then the 14-step staging payment journey.
4. **In parallel:** decide D-09, D-10, D-15, D-16 and D-17, and start OT-LEGAL-01, OT-TAX-01 and OT-WA-01. Meta business verification takes time.

## Boundaries kept while preparing this plan

- No application code changed. No merge, deploy, live call, message or model spend.
- No issues or comments were created.
- No EcoDeMarq data was copied.
- Nothing from excluded businesses was used.
- The raw research notes stay out of the repo because one of them quotes a label naming an excluded business. Every claim here cites code paths directly instead.

## December 10 deliverables

Prepared from `MADE-BY-MARQ@361f10a` and the same reference revisions as above. A proposal only: nothing is authorized, built, merged, deployed, sent or spent.

| # | Brief §20 deliverable | Where |
|---|---|---|
| 1 | Current-state GitHub audit | [11 §1](11-reconciliation-2026-12-10.md#1-current-state-by-brief-section) |
| 2 | Gap analysis against the three visions | [11 §2](11-reconciliation-2026-12-10.md#2-gap-analysis-against-the-three-visions) |
| 3 | Reuse and conflict matrix | [12 §10](12-scaling-engine-spec.md#10-reuse-and-conflict-matrix), [11 §3](11-reconciliation-2026-12-10.md#3-design-conflicts-and-how-this-plan-resolves-them) |
| 4 | Revised architecture decisions | [02, ADR-12…18](02-architecture-decisions.md#december-10-additions-adr-12adr-18-proposed) |
| 5 | Functional specification | [12](12-scaling-engine-spec.md) (and [03](03-functional-spec.md) for existing screens) |
| 6 | Database and migration plan | [05, Dec 10 update](05-data-model-and-migrations.md#december-10-update-what-was-built-and-the-new-proposed-migrations) |
| 7 | Implementation briefs | [06, DEV-1xx](06-implementation-briefs.md#december-10-additions-dev-1xx-business-scaling-engine) |
| 8 | Dependency-aware task tracker | [07](07-task-tracker.md), graph in [06](06-implementation-briefs.md#dependency-graph-dev-1xx) |
| 9 | Risk register | [08, R-25…36](08-risk-register.md#december-10-additions-r-25r-36) |
| 10 | Test plan | [09 §5–6](09-test-plan.md#5-dec-10-end-to-end-synthetic-scenario) |
| 11 | Owner decision register | [10, D-24…37](10-owner-decisions.md#december-10-brief-consolidated-decision-table-d-24d-37) |
| 12 | Design preview requirements | [design-previews README](../design-previews/README.md#next-round-dev-110-preview-requirements-december-10-brief-not-started) |
| 13 | AI service catalog schema | [12 §3](12-scaling-engine-spec.md#3-universal-service-catalog) |
| 14 | AI automation registry schema | [12 §4](12-scaling-engine-spec.md#4-ai-automation-module-registry) |
| 15 | Agent governance and Academy | [12 §9](12-scaling-engine-spec.md#9-agent-workforce), [03 §8](03-functional-spec.md#8-agents) |
| 16 | Industry playbook framework | [12 §11](12-scaling-engine-spec.md#11-industry-playbooks-optional-packages) |
| 17 | Cost and provider research matrix | [04](04-integration-research.md) (voice placeholder added; all prices unverified) |
| 18 | Staging acceptance checklist | [09 §6](09-test-plan.md#6-scaling-engine-acceptance-dec-10-brief) |

**Headline findings:**
1. **Most of the brief's commercial and delivery core already exists:** the twelve stages, gated proposals, contract to cash, onboarding, projects with task dependencies, the Academy, scheduling and WhatsApp. Nothing needs rebuilding.
2. **Nothing is Verified.** All of it is fixture-tested only; the staging journeys (#16, #23) are the next real proof.
3. **The scaling engine is new:**
   - diagnostic, adaptive questions, catalogs, module registry, Scaling Map, Explain, practice projects;
   - all specified as additive tables and screens on top of what exists.
4. **Three source documents are missing** (OT-BRIEF-01). The catalogs will not be filled with invented services or prices.
5. **The navigation conflict is resolved:** you chose the drawer on Dec 10 (D-24). The visuals are approved from the DEV-110 previews (PR #40) first. DEV-100 (PR #38) fixes the current shell meanwhile.
6. **Answer the open decisions in one place:** the [consolidated D-24…D-37 table](10-owner-decisions.md#december-10-brief-consolidated-decision-table-d-24d-37). **Owner tasks** live only in the [owner dashboard](../../ops/owner-tasks/README.md#owner-dashboard-as-of-2026-12-10).

