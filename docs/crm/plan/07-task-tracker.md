# 07. Master task tracker

**Snapshot:** 2026-12-09, from `MADE-BY-MARQ@bbb60aa`.

This page is a **navigational snapshot**. The canonical records are GitHub issues: the existing `OT-*` entries in `ops/owner-tasks/README.md`, and the issues listed under "Link".

New owner tasks get permanent `MBM-TASK-####` IDs, per the proposed workspace SOP, **when their issue is created**. Search for an existing issue first; never reuse an ID. No issue was created for this plan without the owner's approval.

## Status meanings

| Status | Meaning |
|---|---|
| `decision needed` | Waiting on an owner decision in [10](10-owner-decisions.md). |
| `open` | Can be done now. |
| `blocked` | Waiting on another task. |
| `in progress` | Being worked on. |
| `done (unverified)` | Code or docs exist, but the owner-run evidence is missing. |
| `verified` | The evidence is recorded. |

**Nothing is `verified` because code exists.**

## Running counts

| | Total | Open | Decision needed | Blocked | In progress | Done (unverified) | Verified |
|---|---|---|---|---|---|---|---|
| Owner tasks | 24 | 11 | 6 | 7 | 0 | 0 | 0 |
| Development tasks | 37 | 0 authorized\* | n/a | n/a | 0 | 0 | 0 |

\* **Development tasks:** every DEV task is a **proposal awaiting authorization**. The only exception is the issue #12 part of DEV-007, which is already `claude-ready` and not started. 14 DEV tasks have no dependency and can start as soon as they are authorized; 23 also wait on a decision or another task (some only softly).

---

## A. Owner tasks (Cristopher)

| ID | Title | Priority | Status | Depends on | Done when (evidence) | Link |
|---|---|---|---|---|---|---|
| OT-REVIEW-01 | Review this plan; authorize Phase 0 (DEV-001…009) and DEV-010, DEV-020 | P0 | open | none | `claude-ready` issues created, or a written go | (new issue) |
| OT-STAGING-01 | Staging ops app, DB and migrations on Dokploy | P0 | open | none | `/readyz` shows 8 applied migrations, 0 pending, no drift; screenshot dated. Issue #16's "7 migrations" claim needs re-checking: main now has 8 | `ops/owner-tasks/README.md:290` |
| OT-AUTH-01 | Supabase Auth plus owner bootstrap on staging | P0 | open | OT-STAGING-01; DEV-006 for the audit step | Owner signs in with TOTP; denied attempts visible in Team → Audit | `README.md:29` |
| OT-LOGIN-01 | Partner Login domain `ops.madebymarquez.com`: DNS, TLS, `VITE_PARTNER_LOGIN_URL` | P1 | blocked | DEV-007 (#12 docs), OT-STAGING-01 | Footer link opens the login page over HTTPS | #12, `README.md:89` |
| OT-STORAGE-01 | Private storage bucket for client uploads | P1 | open | OT-STAGING-01 | Upload and download in staging; bucket not public | `README.md:109` |
| OT-STRIPE-01 | Stripe **sandbox** keys (restricted) and webhook secret on staging | P0 | open | OT-STAGING-01 | A test payment applied by webhook; a refund shows `refunded` (corrected expectation) | `README.md:185` |
| OT-STRIPE-02 | Payment and countersign order | P0 | decision needed | D-04 | Decision recorded | `README.md:214` |
| OT-DOCUSEAL-01 | DocuSeal plan, template and signer roles; webhook auth method | P0 | decision needed | D-03 | Sandbox submission signed; webhook received | `README.md:135` |
| OT-CAL-01 | Calendar authority | P1 | decision needed | D-09 | Decision recorded | `README.md:165` |
| OT-EMAIL-01 | Sender domain (SPF/DKIM) and a synthetic inbox | P1 | open | OT-STAGING-01; DEV-004 to approve sends in the UI | Fixture-free test email received at the synthetic inbox | `README.md:227` |
| OT-AGENT-01 | Agent roles, Anthropic workspace, key and monthly cap | P1 | decision needed | D-13 | Dedicated workspace with a spend limit; key stored as a secret | `README.md:255` |
| OT-DATA-01 | Import legacy website leads and audits (dry run → apply) | P1 | blocked | OT-STAGING-01 | Import counts match the source; nothing discarded | `README.md:275` |
| OT-STAGING-02 | Synthetic end-to-end run and rollout decision | P1 | decision needed | D-20 | Decision recorded | `README.md:321` |
| OT-PAY-E2E | Staging test-mode payment journey (14 steps, [09 §3](09-test-plan.md#3-staging-test-mode)) | P0 | blocked | DEV-010, DEV-011, OT-STRIPE-01, OT-DOCUSEAL-01 | Evidence pack signed by the owner | #16 |
| OT-FUNNEL-E2E | Staging intake run with the owner's own phone | P1 | blocked | DEV-051…054 | Evidence pack; written go/no-go | #23 |
| OT-DESIGN-01 | Approve the design previews (white vs cream, logo use) | P1 | done (2026-12-10: white page, cream for raised surfaces only; Fraunces Overview title; no changes) | DEV-020 | Written approval of one variant | (new issue) |
| OT-NET-01 | Allow vendor-doc hosts for research, or paste the pages | P2 | open | none | DEV-002 can verify facts | (new issue) |
| OT-LEGAL-01 | Counsel review: WhatsApp consent text, TCPA/Utah, privacy policy | P0 before any real message | open | none | Written advice on file | (new issue) |
| OT-TAX-01 | CPA: Utah taxability per line type, registrations, tax codes | P1 before live payments | open | none | Written advice; product/tax-code map | (new issue) |
| OT-WA-01 | Meta Business Portfolio, business verification, dedicated number, display name | P1 | decision needed | D-10 | WABA created; verification submitted | (new issue) |
| OT-GOOGLE-01 | Google OAuth app ("In production") or Workspace service account | P1 | blocked | D-09 | Test calendar connected in staging | (new issue) |
| OT-AGENT-02 | Review the six agent-folder packets | P2 | blocked | DEV-072 | Per-folder decision recorded | (new issue) |
| OT-WORKSPACE-01 | Review `madebymarq-workspace` PR #1 (workspace SOP) | P2 | open | none | Merged or changes requested | madebymarq-workspace #1 |
| OT-ECO-01 | Confirm no real client received an EcoDeMarq pay link (D-21) | P1 | open | none | Written confirmation | (new issue) |

**Counts:**
- **Open (11):** REVIEW-01, STAGING-01, AUTH-01, STORAGE-01, STRIPE-01, EMAIL-01, NET-01, LEGAL-01, TAX-01, WORKSPACE-01, ECO-01.
- **Decision needed (6):** STRIPE-02, DOCUSEAL-01, CAL-01, AGENT-01, STAGING-02, WA-01.
- **Blocked (6):** LOGIN-01, DATA-01, PAY-E2E, FUNNEL-E2E, GOOGLE-01, AGENT-02.
- **Done (1):** DESIGN-01.

Some "open" tasks can start now but only finish after OT-STAGING-01 (AUTH-01, STORAGE-01, STRIPE-01, EMAIL-01).

## B. Development tasks (Claude)

| ID | Title | Priority | Status | Depends on | Acceptance | Link |
|---|---|---|---|---|---|---|
| DEV-001 | Portal crash on proposals (B-01) | P0 | proposed | none | [06](06-implementation-briefs.md#dev-001-fix-the-portal-crash-on-proposals-b-01-p0) | none |
| DEV-002 | Verify vendor facts | P2 | proposed | OT-NET-01 | 06 | none |
| DEV-003 | Honest UI copy and results | P1 | proposed | none | 06 | none |
| DEV-004 | Deliveries UI | P1 | proposed | none | 06 | none |
| DEV-005 | Client-record editing | P1 | proposed | none | 06 | none |
| DEV-006 | Team Audit and System tabs | P1 | proposed | none | 06 | none |
| DEV-007 | Docs corrections incl. issue #12 | P1 | #12 part authorized, not started | none | 06 | #12 |
| DEV-008 | Rollback approval gate | P2 | proposed | none | 06 | none |
| DEV-009 | Staff download of uploads | P2 | proposed | none | 06 | none |
| DEV-010 | Pay link and real checkout | P0 | proposed | none | 06 | #14 |
| DEV-011 | DocuSeal redirect and webhook auth | P0 | proposed | DEV-010, D-03 | 06 | #15 |
| DEV-012 | Payments pause keeps webhooks | P1 | proposed | DEV-010 | 06 | #17 |
| DEV-013 | Reconciliation, disputes, partial refunds | P1 | proposed | DEV-010 | 06 | none |
| DEV-020 | Design previews | P1 | done (#30) | none | 06 | none |
| DEV-021 | Design system and shell | P1 | in review (draft PR) | OT-DESIGN-01 | 06 | none |
| DEV-030 | Overview v2 | P1 | proposed | DEV-021 (soft) | 06 | none |
| DEV-031 | Deal board | P1 | proposed | DEV-021 (soft) | 06 | none |
| DEV-032 | Forecast view | P2 | proposed | D-14, DEV-031 | 06 | none |
| DEV-033 | List, inbox, import UI | P2 | proposed | none | 06 | none |
| DEV-040 | Billing tab v1 | P1 | proposed | DEV-010, D-11 | 06 | none |
| DEV-041 | Site broker → ops | P1 | proposed | DEV-010 | 06 | none |
| DEV-050 | Editable onboarding requirements | P2 | proposed | none | 06 | none |
| DEV-051 | Quiz and intake ingest | P1 | proposed | D-16, D-17, D-10 (consent wording) | 06 | #19 |
| DEV-052 | Google Calendar and Meet | P1 | proposed | D-09 | 06 | #20 |
| DEV-053 | WhatsApp adapter | P1 | proposed | D-10, OT-LEGAL-01 | 06 | #21 |
| DEV-054 | Qualification state machine | P1 | proposed | DEV-051…053, D-15 | 06 | #22 |
| DEV-055 | Discovery draft and owner briefing | P2 | proposed | DEV-052 | 06 | none |
| DEV-060 | Projects KPIs and health | P2 | proposed | none | 06 | none |
| DEV-061 | Client monthly report | P2 | proposed | DEV-060 | 06 | none |
| DEV-062 | Team person page | P2 | proposed | DEV-006 | 06 | none |
| DEV-070 | LLM adapter and usage ledger | P1 | proposed | D-13 | 06 | none |
| DEV-071 | Agents tab | P2 | proposed | DEV-070 (soft) | 06 | none |
| DEV-072 | Agent review packets | P2 | proposed | none | 06 | none |
| DEV-073 | Evaluation scenarios and rubrics | P2 | proposed | DEV-072 | 06 | none |
| DEV-080 | Analytics v2 | P2 | proposed | DEV-051, DEV-070 (parts) | 06 | none |
| DEV-090 | Acceptance suite and evidence pack | P1 | proposed | Phases 2 and 4 | 06 | none |
| DEV-091 | Postgres RLS | P3 | proposed | second organization | 06 | none |

**Startable on authorization (14):** DEV-001, 003, 004, 005, 006, 007, 008, 009, 010, 020, 033, 050, 060, 072. The recommended first batch is DEV-001, 003, 004, 005, 006, 007, 010 and 020.
