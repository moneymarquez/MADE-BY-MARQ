# Master implementation run, Dec 11 2026

The owner's master brief (`MASTER-BRIEF.md`, stored verbatim here) is the
authority for this run. It overrides earlier conflicting design and navigation
decisions (bottom bar, tablet rail, fixed phases, serif headings, generic
metric grids). The sources it incorporates:

- `sources/ops-app-redesign-brief.md` (Dec 10 redesign brief): already stored
  in the workspace as `sources/briefs/2026-12-10-redesign-brief.md` (OT-BRIEF-01).
- `sources/ops-crm-master-brief-PASTE.txt` (Dec 9 CRM brief).
- `sources/MBM-automation-field-guide.html`: the 137-workflow field guide,
  already stored as `docs/crm/field-guide/` and reconciled in
  `docs/crm/plan/13-field-guide-reconciliation.md`.
- The two original catalogs (`scaling-task-catalog.txt`,
  `ai-automation-catalog.txt`) are **not** in the package or any repository.
  That is an owner task (OT-CAT-01). Summaries are not treated as originals.

Visual precedence is in `visuals-READ-ME.md`. The approved two-scroll
Overview is the primary authority. The correction images are corrections, not
designs to copy.

## Rules for every workstream

- Read `START_HERE.md`, `AGENTS.md`, `CLAUDE.md` (workspace), `docs/crm/PROGRESS.md`
  and `ops/owner-tasks/README.md` before work.
- **No sends, no spend, no live providers, no deploys, no merges.** Every
  outward path stays behind its `OPS_FLAG_*` (off by default) and an owner
  approval. Never accept money amounts from the browser.
- **No fake data in real screens.** Numbers come from real rows or say
  "Not available" with the reason. Fixtures only in tests and the labelled
  preview (`ops-app/preview`).
- **Authorization is enforced server-side** for every route (role, client
  scope, permission switches), with negative tests.
- Toggle switches (green on, gray off) for permissions, capabilities and
  settings. Checkboxes only for multi-select; checkmarks for completed tasks.
  No strikethrough.
- New UI is built inside the new shell (`.mbm` tokens: white, charcoal
  sans-serif headings, brand gold accents, thin dividers). 16px card padding,
  8px title→support, 24px section gaps. No repetitive metric-box grids
  outside the approved Overview 2×2; use bar graphs where a graph helps.
- Two layouts only: phone (<700px) and desktop command center (≥700px,
  including iPad). Desktop is multi-column, not a stretched phone.

## Workstreams, file ownership, migrations, ports

| WS | Scope (brief §) | Owns | Migrations | Browser test port |
|---|---|---|---|---|
| W0 (lead) | Shell, nav, desktop sidebar, layout preference, PWA, Overview, integration, docs, traceability | `ops-app/src/ops.tsx`, `ops-app/src/ui/*` (shell), `server/ops/app.ts`, `public` PWA files, docs | 0026 | 3205 |
| W1 | Outreach and calling (§4, §5) | `ops-app/src/lie*.tsx`, `lie.css`, `ops-app/src/outreach/*`, `server/ops/lie-*.ts`, `tests/ops/lie-*`, `browser-lie*` | 0027–0028 | 3201 |
| W2 | Onboarding lifecycle and Studio (§6, §7, §8 surfaces) | `ops-app/src/onboarding/*`, `ops-app/src/studio/*`, `server/ops/studio*.ts`, `server/ops/onboarding-flow*.ts` | 0029–0030 | 3202 |
| W3 | Analytics and Billing (§11, §12) | `ops-app/src/analytics/*`, `ops-app/src/billing*`, `server/ops/analytics*.ts`, `server/ops/billing*.ts` | 0031 | 3203 |
| W4 | Team, dialing permissions and client portal (§10, §13) | `ops-app/src/team/*`, `ops-app/src/portal*`, `server/ops/team*.ts`, `server/ops/people.ts`, `server/ops/portal*.ts`, `server/ops/dialing*.ts` | 0032–0033 | 3204 |

Workstreams run in separate git worktrees. Shared files are touched
minimally: in `ops.tsx` only the `case` lines of `Section` for their own
routes; in `server/ops/app.ts` only one import and one
`registerXRoutes(route, db)` line next to `registerAiRoutes`. They do not
edit `nav.ts`, `ui/home*.tsx`, `docs/crm/PROGRESS.md` or
`ops/owner-tasks/README.md`; W0 merges and resolves those. Each
writes its evidence to `ws-<n>.md` in this folder; W0 folds it into
PROGRESS, the owner task register and `TRACEABILITY.md`.

## Wave 2 (after integration and review)

| Stream | Scope (traceability rows) | Migration | Browser port |
|---|---|---|---|
| G1 | Client questionnaire one question at a time, palettes, uploads; team phone entry (MB-6.6, MB-6.7) | 0034 | 3208 |
| G2 | Portal authoring on the client record; staff screens follow dialing permissions; per-pitch stats (MB-10.8, MB-13.14 UI, MB-4.15) | 0036 | 3209 |
| G3 | Proposal option cost and margin (owner only); delivery targets; speed-to-lead (MB-6.11, MB-8.9) | 0035 | 3210 |

The lead merges each branch, runs the full suite and updates TRACEABILITY.md from `ws-g1.md`…`ws-g3.md`.
