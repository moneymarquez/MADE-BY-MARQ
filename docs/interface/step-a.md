# Interface v3, step A: menus, portal tabs and first-login tours

Step A of `master-brief-v3.md`. Baseline: main after #116 to #119. Visual
target: `MBM-Ops-Experience-v3.html` (in this folder). Where every screen
went: `route-map-v3.md`.

## What changed

- **Owner and manager menu:** Home, Sales, Clients, Management, Workforce,
  replacing Home, Leads, Clients, Marketing, Admin. Same desktop rail, phone
  tab bar, pills and ☰ menu; the area name shows above each page title.
- **Rep (staff) menu:** Today, Power Hour, Follow-ups, My pipeline, Training.
- **Client portal:** Overview, My project, Results, Billing, Support.
  Proposals and payments moved from Home to Billing; getting-started items
  moved to My project. Old addresses open the new tabs.
- **First-login tour:** five steps per role (owner, rep, client), with Next,
  Back, Skip and Done.

No page moved address, no permission changed, no data model changed and no
migration is needed.

## Operating instructions

**Turning the tours on.** The tour opens by itself only when
`OPS_FLAG_TOURS=on` is set in Dokploy (it is off unless set). With it on,
each person sees their role's tour once, at their next sign-in. Without
it, anyone can still open the tour by hand.

**Replaying.** In the ops app: profile button → **Take the tour**. In the
client portal: the **Guide** button at the top. Escape or **Skip tour** closes it.

**What is saved.** Finishing or skipping is saved on the person's membership
(`memberships.onboarding`, key `tour_<role>_v<version>`), with the time,
and written to the audit log (`tour.done`, `tour.skipped`). Managers share
the owner tour. When the tour text changes, raise `TOUR_VERSION` in
`server/ops/tours.ts` so everyone sees the new version once.

**Changing the tour text.** `ops-app/src/ui/tour.tsx` (`TOURS`).
**Changing the menus.** `ops-app/src/ui/nav.ts` (`MENU` for owners and
managers, `REP_MENU` for reps). Each entry names an existing page and the
access key it needs.

**API.** `GET /api/me/tour` returns `{ role, version, status, autoStart }`.
`POST /api/me/tour` with `{ version, status: 'done' | 'skipped' }`. Both work
for team members and for signed-in clients. A stale version is refused.

## Prototype compared with this step

| Prototype | In step A | Later |
|---|---|---|
| Owner areas Home, Sales, Clients, Management, Workforce | Same names and order | |
| Sales: Power Hour, Lead pool, Follow-ups, Pipeline, Outreach, Scorecard | Each existing page listed. Power Hour opens today's call queue | B rebuilds Power Hour |
| Clients: one workspace per client (Overview, Proposal & billing, Delivery, Portal access) | Client profiles, Projects, Studio, Task Desk | D |
| Management: Portfolio, Services & pricing, Growth plans, Integrations | Growth plans, Billing & pricing, Analytics, Integrations, plus the marketing channels | E: Portfolio |
| Workforce: Activity, People & invites, Academy, Quality review | People, AI workforce, Agent settings, Academy, Recruiting | Supervision PRs: Quality review |
| Rep: Today, Power Hour, Follow-ups, My pipeline, Agent guide | The fifth area is **Training** (Academy) until the Agent guide exists. No placeholder screen | Supervision PRs |
| Rep pipeline: Opportunities, Scorecard, Earnings | Pipeline and Scorecard | Earnings once a commission plan is approved |
| Client: Overview, My project, Results, Billing, Support | Same tabs | C: Business setup, Review work |
| Quick Wins / Growth / All focus filter | Not yet: it needs real filtering of leads and work | B |
| Guide button and five-step tours | Yes, saved on the server | |
| Owner / Rep / Client switcher, "Sample data" badge | Not built: the brief says a demo role switch must not exist in production | |

Brand: the Made by Marq wordmark, the Liquid Glass tokens (light and dark,
blue accent) for the team, and the white-and-gold portal for clients, as
before. The Mil pitch is untouched.

## Decisions for the owner

1. Approve the menus, or name changes (for example, whether Website
   inquiries belong under Sales or Management).
2. Whether reps should keep Cold email and Website inquiries under Power Hour.
3. When to set `OPS_FLAG_TOURS=on` (after the redeploy).

## Test evidence

- `tests/ops/tours.test.ts`: menus per role; every old page still listed at
  the same address; tours saved per person, role and version, audited, the
  stale version refused, and no automatic opening with the flag off.
- `tests/ops/browser-interface-v3.test.ts`: real browser, all three roles.
  The tour opens once and is saved; it does not open again after a reload;
  replay and skip work; old addresses open the right area and tab. axe and
  no sideways scroll on every screen, at 390 and 1440, light and dark.
  Screenshots: `docs/interface/step-a-screens/` (from `test-results/interface-v3/`).
- The existing browser tests that check the menu and the portal tabs were
  updated to the new names, including the whole-site sweep.
