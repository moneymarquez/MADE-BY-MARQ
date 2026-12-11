# Run 2 handoff (Dec 11, 2026) — DRAFT, updated as workstreams land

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

See `README.md` in this folder and each `ws-*.md` report.
