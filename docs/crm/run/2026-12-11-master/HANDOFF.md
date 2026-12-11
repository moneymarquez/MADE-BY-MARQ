# Morning handoff — master implementation run (Dec 11, 2026)

**PR:** <https://github.com/moneymarquez/MADE-BY-MARQ/pull/66> (draft, branch `claude/new-session-y02hvu`)
**Workspace record:** `madebymarq-workspace` branch `claude/home-design-tracking-2026-12-11` (draft PR #6)

## Classification

__CLASSIFICATION__

## Completion (verified requirements)

__COMPLETION__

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
| Wave 2 | __WAVE2__ | `ws-g1.md`, `ws-g2.md`, `ws-g3.md` |

## Tests and CI

__TESTS__

## Conflicts and migrations

- `main` has no commits that this branch lacks, and the branch merges cleanly.
- `main` ends at migration 0025. This branch adds __MIGRATIONS__, all with down files.
- Tested in `migrations.test.ts`:
  - a fresh database;
  - concurrent migrators;
  - a full rollback and re-apply;
  - an upgrade from 0025 with existing data (that is production today).

## Independent review

See `REVIEW.md`:

- 1 blocking finding: dialing permissions were not enforced on the server. Fixed, with 10 tests.
- 6 should-fix findings: 5 fixed, with regression tests that fail without the fix. 1 answered with reasons.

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

__NOTDONE__

## Merge and deploy instructions

`DEPLOY.md` covers environment variables (none new), migrations, deploy order, health checks, smoke tests, rollback, and the post-deploy checklist.
