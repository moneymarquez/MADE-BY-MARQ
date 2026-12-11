# Run 2 handoff (Dec 11, 2026)

Run 2 started from `main` at `346c090` (PR #66 merged) on branch
`claude/new-session-y02hvu`. Nothing in this run was deployed, merged, sent,
charged or switched on. Sending flags stay off (`OPS_FLAG_WHATSAPP`,
`OPS_FLAG_EMAIL`, `OPS_FLAG_CALENDAR`, `OPS_FLAG_PAYMENTS`,
`OPS_FLAG_AGENT_ACTIONS`). Every provider used in tests is a fixture.

## 1. Blocked rows, reclassified

Run 1 left rows "Blocked" when an outside account or decision was missing.
Run 2 splits each into the application work that can be built without the
owner (built in this run, see the matrix) and what genuinely only the owner
can do.

| Row | Built in run 2 without the owner | Only the owner can do | Owner task |
|---|---|---|---|
| MB-0.5, MB-9.8 Original catalogs | Nothing to build: the catalog importer and reconciliation already exist; they need the files | Provide `scaling-task-catalog.txt` and `ai-automation-catalog.txt` | OT-BRIEF-01 |
| MB-6.4 Tailored questionnaire from evidence | Generation pipeline on the agent runtime with a provider interface; fixture provider in tests; output is a draft for review (WS-H, WS-A) | Choose and fund a model provider, certify the agent, then turn on `OPS_FLAG_AGENT_ACTIONS` | OT-AGENT-01, OT-ACAD-01 |
| MB-7.5 Department tools | Visual editor, campaign workspace, SEO audits, environments, workflow canvas, receptionist configuration (WS-D/E/F/G) | Connect each outside tool one at a time (hosting, ad accounts, search console, telephony) | OT-CONN-01, OT-ADS-01, OT-LEGAL-02 |
| MB-8.5 Cost per task, caps | Task-level cost ledger, budgets, enforcement before a run, cancellation (WS-A) | Set the real budgets once a provider is chosen | OT-AGENT-01 |
| MB-12.7 EcoDeMarq billing history | Nothing imported (the brief forbids it without approval) | Decide: read-only import or start fresh | OT-FIN-02 |
| MB-13.15 Compensation | Compensation plans and referral commissions recorded in the app (WS-I) | Set each rep's actual plan | OT-TEAM-01 |
| MB-14.4 Voice delegation | Transcription provider interface, recording permission, structured delegation and review (WS-C; fixture transcriber) | Choose a speech provider and budget | OT-VOICE-01 |
| MB-4.4 Ad / organic performance | Connector interfaces and honest "not connected" states (run 1) | Connect Meta/Google Ads and an organic analytics source | OT-ADS-01 |
| MB-4.10 City / radius | Radius search over the seeded places (WS-I) | Approve the Census places import beyond the seed list | OT-LIE-03 |
| MB-15.8 Backup and restore | Drill tests run against local Postgres 16 with every run-2 migration | Schedule backups on the host and verify the S3 upload against a real bucket | OT-BACKUP-01 |
| MB-15.9 Visual comparison | Real screenshots regenerated for run 2 | Approve the screens on the owner's own device | OT-DESIGN-04 |

## 2. Lead changes

- **Switches for settings (MB-2.4).** `ops-app/src/ui/switch.tsx`; used for
  qualification auto-start, Academy self-verify and evidence-required, Scaling
  Map practice data, and call-booking Meet/invitation options.
- **Discount enforcement (MB-13.14).** A quoted price below the offer's opening
  price is a discount; it needs `offer_discounts` within the rep's limit
  (`server/ops/lie-routes.ts`, `tests/ops/lie-dialing.test.ts`). The
  questionnaire builder is locked without `send_proposals`.
- **Team calendar (MB-2.15).** `/app/overview/calendar`, `GET /api/calendar`;
  managers see every appointment, staff their own. Tests: `calendar.test.ts`,
  `browser-lead2.test.ts`.
- **Spacing (MB-2.2)** on every older screen inside the shell.
- **Nav (MB-2.16).** AI analytics links straight to the Academy tab.

## 3. Workstreams

Thirteen workstreams (A–M) ran in separate worktrees and were merged here.
See `README.md` for scope and `ws-*.md` for each report. J–M were started
after the independent review to close the gaps A–I left
(`REVIEW.md` has every finding and its disposition).

## 4. Verification

- Full suite (`npx vitest run tests/ops`, after `npm run build:ops`): **915/915 tests in 92 files** (Dec 11, after all thirteen workstreams merged).
- Both typechecks clean; lint has no errors (existing warnings only).
- `migrations.test.ts` applies 0001–0046 to an empty database, rolls every one back and applies them again.
- Backup and restore drill tests pass against local Postgres 16 with every migration.
- Screenshots: `screens/` (390, 820, 1440; every main screen).
- Independent review: no blockers; 13 of 14 findings fixed (REVIEW.md).

## 5. What is still not built, and why

| Gap | Why | Who |
|---|---|---|
| Live ad launch, live keyword/rank data, Search Console/Analytics/Business Profile sync, GitHub commits in Client development, OAuth callbacks that store connector credentials | Each needs a chosen provider account and a verified live adapter; nothing live may be activated without approval | Owner chooses (OT-ADS-01, OT-CONN-01), then code per provider |
| Live workflow execution (Automation) | Needs a runtime or deployment target, an owner spend decision | Owner, then code |
| Rich guided content (videos, per-step screenshots) and the two original catalogs | The source documents were never provided | OT-BRIEF-01 |
| EcoDeMarq billing history | Import forbidden without approval | OT-FIN-02 |
| Deleting an uploaded design image; deliverable download links in Client development; SEO screens labelling scheduled runs | Small follow-ups found while building (ws-l, ws-k) | Code, next run |
| A live Academy evaluation that fails partway does not book the calls already made | Needs the evaluation id before the first call; bounded by the 500-cent ceiling | Code, next run |
| Backfill of practice runs and workspace reviews decided before workstream J | A one-off data fix, not written | Code, after deploy if wanted |
| Payouts, push/email/text notifications, interview invitations | Sending and paying stay off by instruction | Owner decision |

## 6. Owner actions, in order

The register (`ops/owner-tasks/README.md`) has the exact steps for each.

1. Review the run-2 draft PR and its screenshots (OT-DESIGN-04). Merge when satisfied.
2. Deploy: backup, staging first, `migrate` (0036–0046), smoke tests in `DEPLOY.md`, then production (OT-DEPLOY-01). Dokploy and GitHub Actions (<https://github.com/moneymarquez/MADE-BY-MARQ/actions>).
3. Right after deploying: each rep's dialing permissions and each person's compensation plan; confirm the two commission rules (OT-TEAM-01).
4. Decisions that unlock built features, in any order:
   - AI model account, monthly limit and prices (OT-AGENT-01; Anthropic console <https://console.anthropic.com>), then certify agents (OT-ACAD-01).
   - Speech-to-text provider for voice notes (OT-VOICE-01).
   - PageSpeed key for real SEO audits (OT-SEO-01; <https://console.cloud.google.com/apis/library/pagespeedonline.googleapis.com>).
   - Ad and analytics accounts (OT-ADS-01).
   - Billing history: import or start fresh (OT-FIN-02).
   - Send the redesign brief and the two catalogs (OT-BRIEF-01).
5. Production readiness: backups on the host with a real bucket (OT-BACKUP-01).

