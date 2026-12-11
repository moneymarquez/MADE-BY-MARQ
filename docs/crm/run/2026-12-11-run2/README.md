# Run 2: close the remaining gaps (Dec 11, 2026)

**Started:** after PR #66 merged (main at `346c090`).
**Owner instruction:** close every remaining implementation gap. Build the underlying application even where live credentials are missing, using isolated test providers. Do not merge, deploy, spend money, contact prospects, activate live integrations, or import EcoDeMarq financial or client records.

**Sources:**
- `../2026-12-11-master/MASTER-BRIEF.md`
- `../2026-12-11-master/TRACEABILITY.md` (canonical matrix, updated in place)
- `ws-*.md` (workstream reports), `REVIEW.md`, `DEPLOY.md`
- Workspace: Progress and Open Tasks

## Workstreams

Each workstream runs in its own worktree. It owns its files, and touches a shared file only with the one-line registration named here.

| WS | Scope (traceability rows) | Migration | Browser port |
|---|---|---|---|
| A | Agent runtime: provider adapters, execution lifecycle, task cost, budgets, cancellation, permissions, evidence, certification. Academy: scoped knowledge, regression, rollback, revocation (MB-6.4 runtime side, 8.5, 14.5, 14.6) | 0036 | 3211 |
| B | War Room collaboration, @mentions, Efficient/Deep/Manual modes, human team conversations, Client Growth Manager monitor and improve (MB-8.6, 14.1, §8 Growth Manager) | 0037 | 3212 |
| C | Voice delegation: transcription provider abstraction, recording permissions, structured delegation, review (MB-14.4) | 0038 | 3213 |
| D | Design Studio: preview at three sizes, visual editor, element feedback, revision queue, versions, layered brand/social/ad sources; website, social and marketing mockups (MB-6.10, 7.5 Design) | 0039 | 3214 |
| E | Automation and Backend Studio: workflow canvas, receptionist configuration and test conversations, environments, integration checklists, testing, costs (MB-7.5 Automation/Backend) | 0040 | 3215 |
| F | Marketing Studio: campaign workspace, strategy, readiness, creatives, content calendar, performance (MB-7.5 Marketing, 4.4 app side) | 0041 | 3216 |
| G | SEO Studio: audits with evidence, keywords, local SEO, page meta drafts, competitors, performance (MB-7.5 SEO) | 0042 | 3217 |
| H | Adaptive questionnaire generation, business plan generation, Explain and Guided Mode, Task Desk details, authorization verification and dependency resumption, registry fields (MB-6.4, 7.8, 9.3, 9.5, 9.9, 9.10 app side) | 0043 | 3218 |
| I | Outreach: city and radius search, speed-to-lead stages and the contact-attempt button, recruitment and CAC analytics, referral commissions and compensation records, "confirmed no website" (MB-4.6, 4.10, 5.5, 8.9, 13.15) | 0044 | 3219 |
| J | Agent run stage follows AI-workspace review and practical verification (after review) | — | 3221 |
| K | SEO monitors and receptionist transcript retention on the worker tick; isolated periodic jobs | 0045 | — |
| L | Design Studio image upload; Backend Studio Client development view | 0046 | 3222 |
| M | Review fixes: commission claw-back and disputes, one payee per client, model cost accounting | — | — |
| Lead | Global design corrections, navigation links, dialing UI gaps, docs, integration, review, CI (MB-1.2, 1.3, 2.2, 2.4, 2.15, 2.16, 13.14, 15.x) | — | — |

## Shared scaffolding (lead, before the workstreams start)

- **Studio UI:** `ops-app/src/studio/tools/<dept>.tsx`, one file per department, rendered by `tools/index.tsx` on both the client department page and the global dashboard.
- **Studio server:** `server/ops/studio-tools/<dept>.ts`, one file per department, registered by `studio-tools/index.ts`. Routes go under `/api/studio-tools/<dept>/...`.

## Rules

- No fake data, activity, progress or ranks. When nothing is measured, the screen says so and why.
- Live providers stay behind fixtures and flags. Nothing sends, spends or calls a live model.
- Every new route checks role, organization and client scope on the server, and audits privileged writes.
- Tests: server tests, plus browser tests at 390 and 1280 wide with axe accessibility checks and a no-sideways-scroll check.
