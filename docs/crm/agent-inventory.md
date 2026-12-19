# Agent folder inventory and dispositions

Date: 2026-12-08. Evidence labels: **confirmed** (read in the source), **inferred** (follows from what was read, not traced end to end), **unverified** (stated in a document only).

Imported instructions are **candidates**. None is a live instruction. `seed-academy` creates one Made by Marq role folder per source folder and **draft** SOP candidates re-authored in Made by Marq's words (`server/ops/seed.ts`). Each draft needs owner approval of a specific version and a passing, human-accepted evaluation before any capability can be requested. Even then, agents only draft (permissions: [`permissions.md`](permissions.md#agent-gates)).

No secrets, client data or private provider payloads were copied. Files that mention excluded businesses were not read or described, and no content from them was imported.

## Source: `moneymarquez/ecodemarq-workspace` at revision `cc5d048`

Status framework in that repo (confirmed, `docs/STATUS_DEFINITIONS.md`): Exported → Committed → Manually reviewed → Owner approved → Production-ready, with a separate Claude-adaptation track. Its tracker (`docs/MIGRATION_TRACKER.md`, 2026-12-02, confirmed) records every agent as Exported and Committed, with manual review **not recorded**, owner approval **no**, adaptation **not started** and production-ready **no**. The sign-off log is empty. The exports are model self-exports with self-audits. A self-audit does not count as review.

Every folder has the same twelve files (confirmed): `AGENT_IDENTITY`, `AGENT_INSTRUCTIONS`, `CLAUDE_ADAPTATION` (placeholder), `CLAUDE_MIGRATION`, `COLLABORATION`, `KNOWLEDGE_BASE`, `MEMORY_AND_HISTORY`, `OPEN_QUESTIONS`, `README`, `SOURCE_MANIFEST`, `TOOLS_AND_INTEGRATIONS`, `WORKFLOWS`.

| Folder | Role (from its identity file) | Size | SOPs / procedures | Tool boundaries | Training fixtures | Evaluation evidence | Approval status | Dependencies | Missing or conflicting | Disposition | Made by Marq role folder |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `agents/orchestrator` | Routes work to specialists; solve the client's real problem with verified quality and gated consequential actions (confirmed) | ~1.9k lines | `WORKFLOWS.md`: intake, triage, approval gates (confirmed) | Gated consequential actions (confirmed) | None in source; Made by Marq fixtures added (3 scenarios) | None in source | Committed; not reviewed; not approved | Other agent folders it routes to | Overlaps with **assistant** on owner-facing coordination (inferred). Owner decides which one owns lead-to-project handoff. | **adapt** | `orchestrator`: draft SOP "Lead-to-project handoff (candidate)" |
| `agents/marketing` | Campaign strategy across several businesses, including Made by Marq (confirmed scope line) | ~2.2k | Campaign and outreach workflows (inferred from headings) | Not stated per tool (unverified) | `SIMULATED / EXAMPLE` material in source, **not** to be treated as real performance (confirmed label) | None | Committed; not reviewed; not approved | Brand and offer content | Mixed-business scope; only Made by Marq outreach/offer material is eligible. A handoff doc in the EcoDeMarq repo says to "reuse the marketing bot" (unverified intent). | **adapt** | `marketing`: draft SOP "Outreach draft (candidate)", limited to Made by Marq outreach drafts |
| `agents/seo` | SEO and local-search specialist; read and research only, no deploy, post or send (confirmed) | ~10.7k (+ `WORKING_SUMMARY.md`) | Website and local-presence audit rubric (confirmed headings) | Read/research only (confirmed) | None | None; `WORKING_SUMMARY` is derivative and unreviewed | Committed; not reviewed; not approved | — | Large; contains excluded material in `KNOWLEDGE_BASE.md` and `AGENT_INSTRUCTIONS.md` (not read). Must be split and reviewed before anything is imported. | **adapt** | `seo`: draft SOP "Local presence research checklist (candidate)", a short research-only checklist written for Made by Marq. No source text was copied; any further import waits for the split and review. |
| `agents/assistant` | Owner-facing executive assistant: planning, communication, priorities (confirmed) | ~1.2k | Personal planning | Not stated (unverified) | None | None | Committed; not reviewed; not approved | Owner's personal context | Owner-personal, not CRM functionality | **defer** | `assistant` (folder only, no SOP) |
| `agents/design` | "Studio": brand and website design workflows (confirmed) | ~1.3k | Brand and website workflows | Not stated (unverified) | None | Migration report dated 2026-12-02 (self-audit) | Committed; not reviewed; not approved | — | `SOURCE_MANIFEST.md` mentions excluded material (not read). Delivery-side; candidate project templates later. | **defer** | `design` (folder only) |
| `agents/backend` | Engineering agent across several businesses (confirmed) | ~1.9k | Engineering guidance | Not stated (unverified) | None | **Migration report missing** (confirmed) | Committed; not reviewed; not approved | Another business's infrastructure | Tied to EcoDeMarq infrastructure; no reviewable audit report | **defer** | `backend` (folder only) |

### Other folders in the same repository

| Path | Content | Evidence | Disposition | Reason |
|---|---|---|---|---|
| `knowledge/madebymarq/*` | Made by Marq offer, ideal customers, brand/website workflows, lead workflow (calling rules, do-not-call handling, daily calling block) | confirmed (headings and lead section) | **adapt** | Most CRM-relevant knowledge. Candidate SOPs for calling rules and lead workflow. No lead data imported. |
| `knowledge/ecodemarq/*`, `knowledge/masterminds/*` | Other businesses' state | inferred | **defer** | Not Made by Marq. |
| `knowledge/cross-business/README.md`, `shared-knowledge/README.md`, `integrations/README.md` | Placeholder rules (for example: never store tokens) | confirmed | **adopt (rules only)** | Match this CRM's governance. |
| `automation/CLAUDE_GITHUB_EVENT_SETUP.md` | Event-driven runner for the EcoDeMarq repository | confirmed | **defer** | EcoDeMarq-specific; not wired to Made by Marq. |
| `handoff/*` | Cross-agent handoff and update policy | inferred | **consolidate** | Candidate pattern for `madebymarq-workspace` governance after owner approval. |
| `migration-reports/*` | Per-agent self-audits (backend missing) | confirmed | **defer** | Evidence of the EcoDeMarq migration, not CRM. |
| `project-management/*` | EcoDeMarq briefs (call desk, livemode hardening) | confirmed (file names) | **defer** | Background for the code references below. |

## Agent-related code references (not agents to import)

| Source | What | Disposition | Use in this CRM |
|---|---|---|---|
| `ecodemarq` Academy (`server/src/academy/*`, migrations 004–019) | Versioned profiles and knowledge with review states; evaluation scenarios by category (task, grounding, policy, injection, privacy, escalation, brand) with dev/holdout split; append-only reviews; fail-closed certification | **adapt** | Re-authored as `ops.sop_versions`, `ops.eval_scenarios`, `ops.evaluations` with six dimensions (format, evidence, scope, untrusted text, retry safety, handoff). Tests: `tests/ops/academy.test.ts`. |
| `ecodemarq` agents (`server/src/agents/*`, scoped memory, LLM gateway ledger) | Scoped memory with confidence labels; budget reservations | **adapt (budget only)** / defer (memory) | Per-agent budget and run ledger; memory deferred. |
| `mastermind-by-marq` "Nova" persona prompts | Browser-side assistant persona | **defer** | Prompts are built server-side here; no persona. |
| `madebymarq-workspace` (`README.md` only; one commit) | States that governance, RUN authorizations and owner tasks are proposed in a later setup PR; no RUN authorized | confirmed | Governance source. `hooks/` and `settings.json` do not exist there (confirmed). |

## Made by Marq's own lead roles (added 2026-12-19)

Not imports. These three role folders are written for Made by Marq from `ops/agents/lie` and package v2, so their provenance names this repository, not the workspace export. Each has one **draft** SOP candidate (`server/ops/seed.ts`); the readable version is [`lead-sops.md`](lead-sops.md).

| Role folder | What it drafts | Never does | Disposition |
|---|---|---|---|
| `lead-researcher` | The next lead search: tier 1 trades, one territory, source, batch size | Start a run, pull an extract, contact anyone | **adopt** (draft, owner approval pending: OT-LIE-12) |
| `lead-verifier` | A verdict on one qualified lead, item by item against saved evidence | Approve, reject or edit a record | **adopt** (draft, owner approval pending) |
| `lead-outreach` | One first email and up to two follow-ups for one approved lead | Send, state a price, invent proof, write one message for many businesses | **adopt** (draft, owner approval pending) |

## What the owner reviews before activation

Tracked as owner task **OT-AGENT-01** in [`ops/owner-tasks/README.md`](../../ops/owner-tasks/README.md):

1. Read each draft SOP and its provenance in Team → Academy. Approve only the versions you accept (step-up).
2. Resolve the orchestrator/assistant overlap.
3. Decide whether the seo source should be split and reviewed for further import. The current draft is a short Made by Marq checklist and copies nothing from it.
4. Choose a model account and spend limits; until then agents use a fixture model.
5. Create agents with budgets, request capabilities from a passing human-accepted evaluation, and approve them in the approval queue.
