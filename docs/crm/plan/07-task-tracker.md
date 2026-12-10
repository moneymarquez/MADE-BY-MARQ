# 07. Master task tracker

**Snapshot:** 2026-12-10, from `MADE-BY-MARQ@361f10a`. It replaces the Dec 9 snapshot taken at `bbb60aa`.

This page is a **navigational snapshot**. The canonical records are:
- the `OT-*` entries in `ops/owner-tasks/README.md` (owner tasks; ADR-10);
- GitHub issues and PRs (development tasks).

New owner tasks get permanent `MBM-TASK-####` IDs **when their issue is created** (D-19, still open). Search for an existing issue first and never reuse an ID. No issue was created for this plan without the owner's approval.

## Status meanings

| Status | Meaning |
|---|---|
| `decision needed` | Waiting on an owner decision in [10](10-owner-decisions.md) |
| `open` | Can be done now |
| `blocked` | Waiting on another task |
| `in progress` | Being worked on |
| `merged (unverified)` | Code is on main with fixture tests; no owner-run evidence yet |
| `verified` | Evidence is recorded |

**Nothing is `verified` because code exists.** Nothing on this page is verified yet.

## Running counts

| | Total | Open | Decision needed | Blocked | Merged (unverified) | Verified |
|---|---|---|---|---|---|---|
| Owner tasks | 32 | 18 | 3 | 8 | n/a | 0 (3 more are done or closed without evidence: OT-DESIGN-01 decision recorded, OT-REVIEW-01 done in practice, OT-GOOGLE-01 merged into OT-CAL-01) |
| Development tasks (Dec 9 set) | 37 | n/a | n/a | n/a | 15 | 0 |
| Development tasks (Dec 10 set, DEV-1xx) | 21 | 0 authorized | n/a | n/a | 0 | 0 |

## A. Owner tasks (Cristopher)

| ID | Title | Priority | Status | Depends on | Done when (evidence) |
|---|---|---|---|---|---|
| **OT-REVIEW-02** | Review the Dec 10 reconciliation ([11](11-reconciliation-2026-12-10.md), [12](12-scaling-engine-spec.md)); answer D-24…D-37; authorize Phase 0 (DEV-100, DEV-101) and DEV-110 | P0 | open | none | `claude-ready` issues created, or a written go |
| **OT-BRIEF-01** | Commit or paste the **Dec 10 redesign brief**, the **Business Scaling Task Catalog** and the **AI Automation Catalog** | P0 for Phases 3 and 6 | open | none | Files in `madebymarq-workspace` (or pasted); DEV-130 and DEV-160 can import them |
| **OT-DESIGN-02** | Pick the drawer and preview variants (DEV-110) | P1 | blocked | DEV-110 | Written choice for D-24, D-25, D-31, D-34 |
| **OT-LEGAL-02** | Counsel: AI receptionist call recording and disclosure (two-party-consent states) | P2 before any voice pilot | open | none | Written advice |
| **OT-WORKSPACE-02** | Decide whether to move the Made by Marq notes kept in EcoDeMarq's workspace (`knowledge/madebymarq/`) into `madebymarq-workspace`, after re-verifying them | P3 | open | OT-WORKSPACE-01 | Decision recorded |
| OT-REVIEW-01 | Review the Dec 9 plan; authorize Phase 0 | P0 | done in practice | none | Authorizations were given per issue (#14, #15, #17, #19–#21) |
| OT-STAGING-01 | Staging ops app, DB and migrations on Dokploy | P0 | open | none | `/readyz` shows **13** applied migrations (0001–0010, 0012–0014), 0 pending, no drift; screenshot dated |
| OT-AUTH-01 | Supabase Auth plus owner bootstrap on staging | P0 | open | OT-STAGING-01 | Owner signs in with TOTP; denied attempts visible in Team → Audit |
| OT-LOGIN-01 | Partner Login domain `ops.madebymarquez.com` | P1 | blocked | OT-STAGING-01 | Footer link opens the login page over HTTPS |
| OT-STORAGE-01 | Private storage bucket | P1 | open | OT-STAGING-01 | Upload and download in staging; bucket not public |
| OT-STRIPE-01 | Stripe **sandbox** keys and webhook secret on staging | P0 | open | OT-STAGING-01 | A test payment applied by webhook; a refund shows `refunded` |
| OT-STRIPE-02 | Payment and countersign order | P0 | decision needed | D-04 | Decision recorded (the code already enforces the recommendation) |
| OT-STRIPE-03 | Live payments readiness, pause and daily reconciliation | P1 | blocked | OT-STRIPE-01, OT-STRIPE-02, OT-STAGING-02 | Runbook rehearsed in staging |
| OT-DOCUSEAL-01 | DocuSeal template and signer roles; webhook auth method | P0 | open (D-03 decided) | none | Sandbox submission signed; webhook received |
| OT-CAL-01 | Google Workspace OAuth client, Internal consent screen | P1 | open (D-09 decided) | OT-STAGING-01 | Test calendar connected in staging |
| OT-EMAIL-01 | Sender domain (SPF/DKIM) and a synthetic inbox | P1 | open | OT-STAGING-01 | Test email received at the synthetic inbox |
| OT-INTAKE-01 | Connect the website quiz to the lead inbox | P1 | blocked | OT-STAGING-01 | A synthetic quiz lead appears in the inbox |
| OT-WA-01 | Meta Business verification, dedicated number, webhook | P1 | open (D-10 decided) | OT-LEGAL-01 before sending | WABA created; webhook verifies in staging |
| OT-AGENT-01 | Agent roles, Anthropic workspace, key and monthly cap | P1 | decision needed | D-13, D-23 | Dedicated workspace with a spend limit |
| OT-AGENT-02 | Review the agent-folder packets | P2 | blocked | DEV-072 | Per-folder decision recorded |
| OT-DATA-01 | Import legacy website leads (dry run → apply) | P1 | blocked | OT-STAGING-01 | Import counts match the source |
| OT-STAGING-02 | Synthetic end-to-end run and rollout decision | P1 | decision needed | D-20 | Decision recorded |
| OT-PAY-E2E | Staging test-mode payment journey (#16) | P0 | blocked | OT-STRIPE-01, OT-DOCUSEAL-01 | Evidence pack signed |
| OT-FUNNEL-E2E | Staging intake run (#23) | P1 | blocked | DEV-054, OT-WA-01, OT-CAL-01 | Evidence pack; go/no-go |
| OT-DESIGN-01 | Approve the DEV-020 previews | P1 | **done** (Dec 10: white page, cream raised surfaces, Fraunces Overview title) | n/a | Recorded in PR #30 |
| OT-NET-01 | Allow vendor-doc hosts for research, or paste pages | P2 | open | none | DEV-002 and DEV-162 can verify prices |
| OT-LEGAL-01 | Counsel: WhatsApp consent text, TCPA/Utah, privacy policy | P0 before any real message | open | none | Written advice |
| OT-TAX-01 | CPA: Utah taxability, registrations, tax codes | P1 before live payments | open | none | Written advice |
| OT-GOOGLE-01 | Merged into OT-CAL-01 (Workspace chosen) | n/a | closed | n/a | n/a |
| OT-WORKSPACE-01 | Review `madebymarq-workspace` PR #1 (workspace SOP) | P2 | open | none | Merged or changes requested |
| OT-ECO-01 | Confirm no real client received an EcoDeMarq pay link (D-21) | P1 | open | none | Written confirmation |
| OT-FUNNEL-DECIDE | #18 remaining items | P2 | open | none | #18 closed |

## B. Development tasks: December 9 set

| ID | Title | Status | Link |
|---|---|---|---|
| DEV-001, DEV-003 | Portal crash; honest UI copy | merged (unverified) | #25 |
| DEV-004, DEV-005 | Deliveries UI; client-record editing | merged (unverified) | #29 |
| DEV-006, DEV-008, DEV-009 | Audit and System tabs; rollback gate; upload download | merged (unverified) | #28 |
| DEV-007 | Docs corrections (#12) | merged | #26 |
| DEV-010 | Pay link and real checkout (#14) | merged (unverified) | #27 |
| DEV-011 | DocuSeal redirect to the pay link (#15) | merged (unverified) | #33 |
| DEV-012 | Payments pause keeps webhooks (#17) | merged (unverified) | #32 |
| DEV-020 | Design previews | done; approved | #30 |
| DEV-021 | Design system and shell | merged | #31 |
| DEV-051 | Quiz intake and WhatsApp consent (#19) | merged (unverified) | #34 |
| DEV-052 | Google Calendar + Meet (#20) | merged (unverified) | #35 |
| DEV-053 | WhatsApp adapter (#21) | merged (unverified) | #36 |
| DEV-054 | Qualification state machine (#22) | proposed | #22 |
| DEV-002 | Verify vendor facts | blocked | OT-NET-01 |
| DEV-013 | Reconciliation, disputes, partial refunds | proposed | none |
| DEV-030…033 | Overview v2, deal board, forecast, list/import UI | proposed; **overlaps DEV-113/114** (fold in when built) | none |
| DEV-040 | Billing tab v1 | proposed; D-11, D-35 | none |
| DEV-041 | Site pay broker → ops | proposed | none |
| DEV-050 | Editable onboarding requirements | proposed | none |
| DEV-055 | Discovery draft and owner briefing | proposed; **overlaps DEV-125** | none |
| DEV-060, DEV-061 | KPIs and health; client monthly report | proposed; DEV-170 needs DEV-060 | none |
| DEV-062 | Team person page | proposed | none |
| DEV-070 | LLM adapter and usage ledger | proposed; D-13 | none |
| DEV-071 | Agents tab | **superseded by DEV-150** | none |
| DEV-072, DEV-073 | Agent review packets; eval scenarios | proposed | none |
| DEV-080 | Analytics v2 | proposed | none |
| DEV-090 | Acceptance suite | **superseded by DEV-171** | none |
| DEV-091 | Postgres RLS | proposed (before a second organization) | none |

## C. Development tasks: December 10 set (DEV-1xx)

**None of these is authorized.** All are `proposed`; the briefs are in [06](06-implementation-briefs.md#december-10-additions-dev-1xx-business-scaling-engine).

| ID | Title | Priority | Depends on | Owner decision |
|---|---|---|---|---|
| DEV-100 | Mobile shell hotfix | P0 | none | none |
| DEV-101 | Projects empty state + New Project from client | P0 | none | none |
| DEV-110 | Design previews (drawer, sheets, Scaling Map, Explain, catalog) | P1 | none | D-24, D-25, D-31, D-34 |
| DEV-111 | Tokens and UI kit | P1 | DEV-100, DEV-110 | none |
| DEV-112 | Hamburger drawer shell | P1 | DEV-111 | **D-24 (hard)**, D-25 |
| DEV-113 | Overview, Onboarding, Projects restyle | P2 | DEV-111 | none |
| DEV-114 | Outreach, Team, Analytics, auth, portal restyle | P2 | DEV-111 | none |
| DEV-120 | Scaling Map v1 | P1 | DEV-111 (soft) | D-24 |
| DEV-121 | Explain system | P2 | DEV-111 | D-32 |
| DEV-122 | Guided Mode and guide library | P2 | DEV-121 | D-32 |
| DEV-125 | Business profile and diagnostic v1 (added) | P1 | none | D-29 |
| DEV-126 | Adaptive questionnaires (added) | P1 | DEV-125 | D-36 |
| DEV-130 | Service catalog schema and seed | P1 | **OT-BRIEF-01** (seed) | D-27, D-28 |
| DEV-131 | Service catalog UI | P2 | DEV-130, DEV-111 | D-28 |
| DEV-132 | Catalog-driven proposal builder | P1 | DEV-130 | D-28 |
| DEV-135 | Industry playbook packages (added) | P2 | DEV-125, DEV-126, DEV-130 | D-36 |
| DEV-140 | Generate plans from approved services | P2 | DEV-132 | none |
| DEV-141 | Task dependencies, gates, progress | P2 | DEV-140 (soft) | none |
| DEV-142 | Project detail v2, templates, practice projects | P2 | DEV-101, DEV-140 | D-30 |
| DEV-150 | Agent registry and screen | P2 | DEV-111 | D-23, D-26, D-31 |
| DEV-151 | Run logs, event logs, review queue | P2 | DEV-150 (DEV-070 for live) | D-13 |
| DEV-160 | Automation module registry | P2 | **OT-BRIEF-01** | D-28 |
| DEV-161 | Client module installations | P3 | DEV-160 | none |
| DEV-162 | AI receptionist research and fixture interface (added) | P3 | DEV-160 | D-37 |
| DEV-170 | Scaling Map v2 | P3 | DEV-120, DEV-125, DEV-132, DEV-151, DEV-161, DEV-060 | none |
| DEV-171 | Full acceptance suite and evidence pack | P1 at the end | all | D-20 |

**Startable on authorization, with no dependency:** DEV-100, DEV-101, DEV-110, DEV-125. **Recommended first batch:** DEV-100 and DEV-101 (draft PRs prepared for review), then DEV-110 and DEV-125 in parallel.
