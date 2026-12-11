# Morning handoff — master implementation run (Dec 11, 2026)

**PR:** <https://github.com/moneymarquez/MADE-BY-MARQ/pull/66> (draft, branch `claude/new-session-y02hvu`)
**Workspace record:** `madebymarq-workspace` branch `claude/home-design-tracking-2026-12-11` (draft PR #6)

## Classification

**NOT READY TO MERGE** as a complete implementation of the brief.

The branch itself is stable: tests pass, there is an independent review, and no
flags are on. It could be merged as an increment if you accept the gaps listed
under "Not done, and why". It does not yet meet the brief in full, for two reasons:

- About 15 requirements are only partly built, and the remaining work is code,
  not configuration. Examples: the "Record contact attempt" button, generated
  mockups, Guided mode, the last checkbox-to-switch conversions and the agent
  conversation surfaces.
- The design has not been visually approved by you (OT-DESIGN-04).

"Implementation ready, owner configuration required" would overstate it.

## Completion (verified requirements)

Of 159 traceable requirements (MASTER-BRIEF §0–§15):

| Status | Count |
|---|---|
| Done | 127 (80%) |
| Partial | 24 |
| Blocked on you | 7 |
| Not started | 1 (voice delegation: needs OT-VOICE-01 and the agent runtime) |

Each count comes from `TRACEABILITY.md`. "Done" means implemented and covered
by an automated test on this branch. It never means deployed or seen on your
device. Nothing was deployed, merged, migrated on a live database, sent,
charged or switched on.

## What was built

| Area (brief §) | What you'll see | Evidence |
|---|---|---|
| Shell, two layouts, PWA (§2) | Phone: menu drawer, centered logo, bot, profile, no bottom bar. iPad and desktop: left sidebar that can be hidden, with a Layout switch in Settings (Automatic / Mobile / Desktop). Installable app with offline page. | `browser.test.ts`, `browser-screens.test.ts` (7 widths) |
| Overview (§3) | The approved dashboard for owner and managers. Staff get their own home: the sales home, or their Task Desk work for non-sales roles. | `browser-home.test.ts` |
| Outreach and calling (§4–5) | Outreach home, six channel dashboards (ads/organic honestly "Not available"), Find leads with three methods and the US map, Lead Pool, neighborhoods, the calling workspace with all outcomes | `ws-1.md`, `lie-outreach.test.ts`, `browser-outreach.test.ts` |
| Onboarding and activation (§6) | Profiles with the seven derived stages, discovery notes, questionnaire review, versioned business plan, readiness 0–100, owner-only activation gate | `ws-2.md`, `studio.test.ts` |
| Studio and Scaling Map (§7–8) | Project list, project workspace (11 rows), department dashboards, owner takeover/return, four Scaling Map views, War Room thread, Growth Manager identity (never runs a model) | `ws-2.md`, `browser-studio.test.ts` |
| Task Desk (§9) | Inbox: Needs me / Workforce / Client actions, with why, dependencies and how-to | `task-inbox.test.ts` |
| Client portal (§10) | Home / Progress / Numbers / Help, version-specific approvals, tickets, owner "View as client" | `ws-4.md`, `portal-v2.test.ts` |
| Analytics (§11) | Made by Marq funnel and rates, client growth score, AI workforce, profitability (owner only) | `ws-3.md`, `analytics-*.test.ts` |
| Billing (§12) | Overview, client billing (old ledger, unchanged), expenses (owner only), services and pricing (versioned, future-only), forecast | `ws-3.md` |
| Team and dialing (§13) | People, AI workforce, Academy, Onboarding, Integrations. Dialing permissions are switches, and the server enforces them on every lead route. Includes human onboarding and offboarding. | `ws-4.md`, `team-dialing.test.ts`, `lie-dialing.test.ts` |
| Wave 2 | Client questionnaire one question at a time, with palettes, uploads and resume (`/questionnaire.html`; older links redirect to it). "Fill in during a call" on the onboarding profile. Pitch results per pitch version. Portal authoring on the client record. Staff screens hide or explain what a rep can't do. Owner-only proposal cost and margin. Delivery targets on the Scaling Map. Speed to lead in Analytics. | `ws-g1.md`, `ws-g2.md`, `ws-g3.md` |

## Tests and CI

- **Full local suite on the final code (119fbd3): 73 files, 818 of 818 tests passed.**
  - Earlier full runs each had one browser test hit its time limit under load. Each of those tests passed when run alone, and none failed in the final run.
- Type checks (server, app, `tsc -b`) are clean. Lint has 0 errors.
  `npm run build:ops` succeeds.
- Browser tests cover 7 widths (375 to 1920) with axe accessibility checks,
  no sideways scroll, and real sign-in for each role.
- **CI on GitHub: all checks pass on `dc99243`** (ops, test, image and the
  Cloudflare preview). The PR can be merged cleanly, and `main` has no commits
  this branch lacks. Any later commit changes only docs.

## Conflicts and migrations

- `main` has no commits that this branch lacks, and the branch merges cleanly.
- `main` ends at migration 0025. This branch adds 0027, 0028, 0029, 0031, 0032, 0033, 0034 and 0035, all with down files.
- Tested in `migrations.test.ts`:
  - a fresh database;
  - concurrent migrators;
  - a full rollback and re-apply;
  - an upgrade from 0025 with existing data (that is production today).

## Independent review

See `REVIEW.md`:

- 1 blocking finding: dialing permissions were not enforced on the server. Fixed, with 10 tests.
- 6 should-fix findings: 5 fixed, with regression tests that fail without the fix. 1 answered with reasons.
- **Wave 2 had its own review, with no blocking findings:**
  - Two speed-to-lead counting problems: fixed.
  - A **pre-existing** issue: import rollback was not limited to the owner's own organization. Fixed, with a test that fails on the old code.
  - Four small items are left open and listed in `REVIEW.md`.

## Security

- No secrets or personal data in the repo, tests or logs; synthetic data only.
- Every new route checks role, organization and client scope on the server.
- Costs and profitability are owner only.
- Activation, waivers, price changes and dialing changes need the owner's fresh authenticator code and are audited.
- The service worker never caches `/api/`, webhooks or pages.
- Sending flags remain off: WhatsApp, email, calendar, payments, agent actions.

## Screenshots

Real screens with synthetic data are in `screens/` at 390, 820 and 1440 for:

- Overview and Approvals
- Outreach
- Onboarding
- Studio and Scaling Map
- Task Desk (inbox and workflows)
- Billing
- Analytics
- Team

## What only you can do (in order)

1. **Review PR #66** and the screenshots. Approve the design or list changes (OT-DESIGN-04).
2. **Merge PR #66** when you're satisfied. Claude did not merge.
3. **OT-DEPLOY-01:** back up, deploy to staging, run `migrate`, check `/readyz`, run the smoke tests, then do the same on production. Steps are in `DEPLOY.md`. This also fixes "dashboard couldn't load" on production.
4. **OT-TEAM-01:** right after deploy, set each rep's dialing permissions. Reps without a policy lose lead searches and the Lead Pool.
5. **OT-PWA-01:** install the app on your iPhone and iPad.
6. **Decisions when convenient:**
   - OT-FIN-01 (CPA on revenue recognition)
   - OT-FIN-02 (EcoDeMarq billing history)
   - OT-ADS-01 (ad and organic sources)
   - OT-LIE-06 (NOAA demand data)
   - OT-VOICE-01 (speech provider)
   - OT-BRIEF-01 (the two missing catalogs)

The full list with exact steps is in `ops/owner-tasks/README.md`.

## Not done, and why

**Code still to write (no owner input needed):**

- **Lead screen:** no "Record contact attempt" button. The API exists. Speed to
  lead only counts attempts recorded through the API, outreach deliveries and
  LIE calls (MB-8.9).
- **Speed to lead:** the brief's other stages (notification, authorized response,
  booking, missed inquiries) have no recorded data yet (MB-8.9).
- **Proposals:** the cost panel only appears for proposals with options.
  Free-form proposals are API only (MB-6.11).
- **Questionnaire builder buttons:** they still show in `lie-call.tsx` for reps who
  lack the permission. The server refuses them.
- **`offer_discounts` dialing capability:** not wired, because no route takes a
  discount (MB-13.14).
- **Checkboxes:** some older screens still use checkboxes where the brief asks for
  switches (MB-2.4). Older cards keep their earlier spacing (MB-2.2).
- **Not built:**
  - generated mockups (MB-6.10)
  - a separate Guided mode (MB-7.8)
  - department and takeover fields on every Task Desk row (MB-9.3)
- **"Confirmed no website":** set only from a rep's confirmation or a dead site;
  there is no external check (MB-5.5).
- **AI workspace:** the bot exists with direct, orchestrator and group threads.
  War Room agent collaboration and @mentions need the agent runtime (MB-14.1,
  MB-8.6).
- **Academy and agent safety:** earlier work stands. The full certification,
  regression and revocation loop is not complete (MB-14.5, MB-14.6).

**Blocked on you:**

- **OT-BRIEF-01:** the two original catalogs (MB-0.5, MB-9.8, and content for MB-9.9).
- **OT-AGENTS / OT-AGENT-01:** certify agents before agents can generate
  questionnaires (MB-6.4).
- **Provider verification:** department tools (MB-7.5) and workflow vendor facts
  (MB-9.10, OT-NET-01).
- **Decisions:**
  - the cost source for per-task budgets (MB-8.5)
  - where compensation is recorded (MB-13.15)
  - EcoDeMarq billing history (OT-FIN-02, MB-12.7)
- **Ads and organic connectors** (OT-ADS-01, MB-4.4); the recruitment and CAC data
  sources (MB-4.6); a Census places import (MB-4.10).
- **Voice delegation** (OT-VOICE-01, MB-14.4).
- **OT-BACKUP-01:** a tested backup and restore on the real database (MB-15.8).
- **OT-DESIGN-04:** visual approval (MB-15.9).

Every row, with evidence, is in `TRACEABILITY.md`.

## Merge and deploy instructions

`DEPLOY.md` covers environment variables (none new), migrations, deploy order, health checks, smoke tests, rollback, and the post-deploy checklist.
