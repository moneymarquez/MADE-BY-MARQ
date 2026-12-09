# Made by Marq operations CRM: master research and implementation plan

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
