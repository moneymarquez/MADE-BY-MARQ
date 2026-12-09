# Operations CRM — provenance and evidence

For each module: the source that was chosen, the behavior verified by tests in this repository, and what had to change for Made by Marq. Evidence labels: **confirmed** (code or test read, or a test here proves it), **inferred**, **unverified**.

Nothing from another business runs at runtime. The CRM has **no** shared database, credentials, deployment key or dynamic dependency on EcoDeMarq, Mastermind or any other app. Sources were read as data. Instructions inside them (inbox checks, pushes to main, event runners) were not followed. Files mentioning excluded businesses were not read or used.

Sources (read-only clones, 2026-12-08):

| Repository | Role here |
|---|---|
| `moneymarquez/MADE-BY-MARQ` (this repo) | Target. Website leads, audits, bookings, question set. |
| `moneymarquez/ecodemarq` | Implementation reference: lead intelligence, projects, academy, agreements, Stripe livemode, worker recovery. |
| `moneymarquez/mastermind-by-marq` | UX and data-model reference: versioned questionnaires, Scaling Planner, Dispatch, onboarding. |
| `moneymarquez/ecodemarq-workspace` @ `cc5d048` | Agent folder exports (see [`agent-inventory.md`](agent-inventory.md)). |
| `moneymarquez/madebymarq-workspace` | Governance (README only; no RUN authorized). |

**Team Portal foundation (local commits `a999635`, `0cf0f40`).** These commits are **not present** in this checkout or on the remote (confirmed: `git cat-file` cannot find either), and `src/pages/TeamPortal.tsx` and `supabase/crm_foundation.sql` do not exist here. Their behavior was rebuilt from the brief: manually provisioned accounts became hashed, expiring, email-bound invitations with a one-winner claim; the personal checklist, scoped reads and owner/manager company writes are in `server/ops/team.ts` and `server/ops/crm.ts`. If those commits still exist on a local machine, compare their role policies with [`permissions.md`](permissions.md) before deleting them.

## Architecture choice

| Decision | Chosen | Why |
|---|---|---|
| Server | Fastify 5 + Zod 4 + `pg`, bundled to `dist-server/ops.js` | Same stack as the ecodemarq reference (confirmed), typed request validation, small surface. The website keeps its own server and routes unchanged. |
| Data | Dedicated Postgres per environment, schema `ops`, composite `(organization_id, id)` keys on every tenant reference | Brief requirement. Composite keys make cross-tenant pointers impossible at the database level (`migrations` test). |
| Auth | Supabase Auth (password + TOTP) via a server session cookie; fixture IdP for tests | Made by Marq already uses Supabase for the site. Sessions are server-side, so revocation is immediate. |
| Side effects | Transactional outbox + worker (lease, backoff, dead-letter, replay) | ecodemarq has SKIP LOCKED claims and stale-claim recovery but **no outbox table** (confirmed by grep); one was added. |
| UI | Separate Vite app (`ops-app/`) on its own origin; separate client portal entry | Brief: a distinct operations surface with same-origin API and a separate client projection. |

## Modules

### A01–A04: foundation, auth, lifecycle, shell

| Source | Verified behavior (tests) | Changed for Made by Marq |
|---|---|---|
| ecodemarq `001_init.sql` / auth (append-only audit, DB-level write blocks; confirmed) | Unauthenticated and cross-site requests denied; password alone never creates a session; IdP outage reported honestly; cross-tenant probes see nothing; logout and suspension revoke sessions on the next request; staff cannot escalate (`auth-team`). Audit events append-only (`migrations`). | Four roles (owner, manager, staff, client) instead of ecodemarq's; step-up for sensitive owner actions; denials audited outside the failing transaction. |
| ecodemarq `bpo_allowed_next()` transition table + stage events (confirmed) | Parallel transitions from the same version produce exactly one row; blockers explain why a stage is blocked; overrides need owner/manager and a reason (`lifecycle`). | Stages follow the brief's lifecycle (lead → … → ongoing service) instead of the BPO stages. |
| A01 run manifest | `/readyz` and `ops.js manifest` print repo, environment, data store, modes and flags without secrets; fixture mode blocks outbound HTTP (`units`). | New. |
| A04 shell | Owner sees six sections at 390/820/1366 px with zero axe violations; staff nav omits Analytics and a direct link is denied (`browser`). | New. |

### B01: lead inbox, imports, attribution, suppression

| Source | Verified behavior | Changed |
|---|---|---|
| ecodemarq `010_bpo_crm.sql`, `bpo.ts`, `csv.ts` (dedupe on normalized domain, hashed suppressions never deleted, row_version, append-only events; confirmed) | One lead per dedupe policy; repeat engagement for a closed company keeps history; dry-run manifest → owner-approved idempotent apply → rollback; foreign-organization rows rejected; suppression recorded after approval still blocks the send at execution (`outbox-crm`). | Single agency tenant; website legacy import reads `public.leads`/`audits`/`bookings` read-only and keeps `MBM-XXXXX` refs (`outbox-crm`). Website statuses map new→new, contacted/booked/won→reviewing, lost→disqualified (**inferred** mapping, owner to confirm in OT-DATA-01). |
| MADE-BY-MARQ `leads`, `audits`, `bookings` (confirmed) | — | Legacy ids kept in `external_id_map`; the website is not modified. |

### B02: questionnaires

| Source | Verified behavior | Changed |
|---|---|---|
| Mastermind `schema_188_questionnaires.sql` (versions, pinned sends, idempotent responses; confirmed) | Scoped link with expiry and rotation; autosave/resume; repeated and concurrent submit write one submission; submission persisted before analysis; AI outage keeps answers (`lifecycle`). | Server-side only (no browser Supabase client). The website's 23-question set is registered as `website-audit` v1 pinned by content hash (`mbm-audit-v1`), because legacy audits store no version (confirmed). Turnstile, Slack and Twilio dropped. |

### B03: meetings

| Source | Verified behavior | Changed |
|---|---|---|
| MADE-BY-MARQ `worker/lib/scheduling.ts`, partial unique slot index (confirmed) | DST-correct time zones; idempotent booking; attendance gate before proposal; calendar outage, reschedule and cancel (`lifecycle`). | **Fixture calendar only.** The scheduling authority is an open owner decision (OT-CAL-01). |

### B04: outreach and sends

| Source | Verified behavior | Changed |
|---|---|---|
| ecodemarq `app_action_requests` prepare → approve → execute once, timeout = ambiguous (confirmed) | Approval binds the exact payload hash; outreach needs the owner; a provider outage retries the same message and sends it exactly once; flags off record intent without queuing (`outbox-crm`). | Sends are `deliveries` rows: draft → approved → queued → sent → provider_confirmed / failed. Resend adapter: bearer key, idempotency key, sandbox allow-list enforced before any call (`adapters`, stubbed HTTP). |

### C01–C04: proposal, agreement, payment, onboarding

| Source | Verified behavior | Changed |
|---|---|---|
| ecodemarq `proposals` (draft/ready/approved/superseded; confirmed) | Server-priced totals; a browser-sent total is refused (400); owner approval binds the content hash; acceptance needs the exact approved hash; expired or superseded versions refuse acceptance (`lifecycle`). | Explicit currency; internal notes never projected to clients. |
| ecodemarq `agreements.ts`, `docuseal_submissions` (confirmed) | Owner-approved send; signature advances the stage; duplicate signature events ignored (`lifecycle`). DocuSeal HTTP adapter: request shape, roles, header auth, timeout = ambiguous and never retried (`adapters`, stubbed HTTP). | Made by Marq's own DocuSeal account (OT-DOCUSEAL-01). Signer roles `Client` and `Agency`. Real adapter **unverified** against a live account. |
| ecodemarq `020_billing.sql`, `024_billing_livemode.sql`, `billing/service.ts`, `pay-then-countersign.test.ts` (livemode immutable, mode mismatch rejected, dedupe by event id, countersign after deposit; confirmed) | Signed raw-body receipt; wrong signature 400; wrong mode or account rejected; short amount → needs reconciliation, never paid; duplicate → ignored; out-of-order → stale; refunds and disputes recorded; countersign before payment refused and audited; onboarding exactly once (`lifecycle`). | Made by Marq's own Stripe account; Checkout created server-side from the stored schedule. The website's EcoDeMarq pay broker is **not** used or extended. The sign → pay → countersign order is the brief's **proposed** policy, pending OT-STRIPE-02. Stripe adapter: server-side Checkout with idempotency key, signed webhooks (`adapters`, stubbed HTTP); **unverified** live. |
| C04 | Client sees only their company's approved documents, payment state and requested items; another client gets 404 (`lifecycle`, `browser`). | Private storage adapter for uploads (`storage` test with stubbed fetch; **unverified** against a bucket). |

### D01–D05: team, projects, dispatch, academy, agents

| Source | Verified behavior | Changed |
|---|---|---|
| Brief (foundation commits unavailable) | Invitation: owner-only with step-up, hashed, single winner on a claim race; fails closed when expired, mismatched email or offboarded; review_requested denied until activated (`auth-team`). | — |
| Mastermind Scaling Planner/Start (13 questions, plan text, project trail; confirmed) + ecodemarq `006_agency_projects.sql` (approval-gated activation; confirmed) | Accepted scope + completed onboarding creates one project; plan approval converts milestones to tasks once and links them back; evidence and prerequisites enforced (`lifecycle`). | Plans are versioned rows with provenance (intake submission, accepted proposal) instead of generated text; no persona prompts. |
| Mastermind Dispatch (`schema_111_dispatch.sql`, column-guard trigger; confirmed) | Captures become unassigned drafts; only people with access capture; only owner/manager assign (`lifecycle`). | Manual or simulated capture only; no transcription provider. |
| ecodemarq Academy and evaluations (confirmed) | Seeded imports are pending candidates with provenance; SOPs without provenance, unsanitized or containing credentials are rejected; promotion needs an approved SOP and an accepted passing evaluation; a new SOP version makes certification stale (`academy`). | Six evaluation dimensions matching the brief. |
| ecodemarq agents/gateway budget (confirmed) | Agents refuse unassigned projects; drafts are proposals for review; out-of-scope actions refused and recorded; budget enforced before the model is called; pause and the global flag stop agents immediately; revocation removes capabilities and assignments (`academy`). | Fixture model only (model account is OT-AGENT-01). |

### E01–E04: service, analytics, operations, acceptance

| Source | Verified behavior | Changed |
|---|---|---|
| ecodemarq billing (DST-safe local time; confirmed) | Service cycles stay on local midnight across DST; invoice references kept across pause, resume and cancel (`lifecycle`). | — |
| Brief metric rules | Analytics are versioned and exclude demo rows unless asked (`lifecycle`). Definitions: [`metric-dictionary.md`](metric-dictionary.md). | — |
| ecodemarq worker recovery (confirmed) | Crashed lease expires and another worker finishes; the stale owner cannot complete; backoff, dead-letter, replay (`outbox-crm`). Two concurrent migrators apply once; down migrations round-trip; drift refused (`migrations`). pg_dump/pg_restore round-trip with no pending migrations (`backup`). | Advisory-locked migration ledger. |
| E04 | **Not done.** Needs owner-authorized sandbox providers on staging (OT-STAGING-02). | — |

## Not verified here

- Docker image build: no Docker daemon in the development container; CI builds it.
- Real Resend, DocuSeal, Stripe and Supabase Storage adapters: tested with stubbed HTTP only (`adapters`, `storage`).
- Supabase Auth adapter against a real project.
- Any deployment, migration on a hosted database, or provider sandbox call.
