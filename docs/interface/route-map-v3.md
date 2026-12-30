# Interface v3: where every current screen goes

Measured against main after PRs #116 to #119 and the v3 prototype
(`MBM-Ops-Experience-v3.html`). Step A (PR #120) puts this map into the app.
**No page moved address**: every menu entry opens the same page at the same
URL as before, so bookmarks and old links keep working. The client portal's
old addresses (`#/progress`, `#/numbers`, `#/help`) open the renamed tabs.

## Owner and manager: Home, Sales, Clients, Management, Workforce

| Area | Menu entry | Page (URL) |
|---|---|---|
| **Home** | Today | `/app/overview` (also `/app`, `/app/home`) |
| | Approvals & inbox | `/app/overview/inbox` |
| | Calendar | `/app/overview/calendar` |
| **Sales** | Power Hour | `/app/outreach/calls` (and each Lead Card, `/app/outreach/call/:id`). Step B rebuilds this screen as Power Hour |
| | Follow-ups | `/app/outreach/follow-ups` |
| | Pipeline | `/app/outreach/pipeline` (also leads and companies) |
| | Lead pool, Approve new leads, Find leads | `/app/outreach/pool`, `/approve`, `/find` |
| | Cold email | `/app/outreach/channel/business_prospecting` |
| | Website inquiries | `/app/outreach/channel/website_inquiries` (people asking to buy) |
| | Scorecard | `/app/outreach/analytics` (was "Call scoreboard") |
| | Pitches | `/app/outreach/pitches`. The Mil pitch is unchanged |
| **Clients** | Client profiles | `/app/onboarding`, `/app/outreach/client/:id` |
| | Projects, Studio, Task Desk | `/app/projects`, `/app/studio`, `/app/taskdesk` |
| **Management** | Growth plans | `/app/scaling-map` (was "Scaling Map") |
| | Billing & pricing | `/app/billing`, incl. Services & pricing (was "Billing & plans") |
| | Analytics | `/app/analytics` |
| | Integrations | `/app/team/integrations` |
| | Social & content, Paid ads, Referrals | `/app/outreach/channel/organic_marketing`, `paid_advertising`, `referrals` (marketing and growth operations) |
| **Workforce** | People | `/app/team` (incl. the Onboarding tab) |
| | AI workforce | `/app/team/ai` |
| | Agent settings | `/app/outreach/autonomy` (limits and AI spending) |
| | Academy | `/app/team/academy` |
| | Recruiting | `/app/outreach/channel/recruitment` |

Settings, the tour, the calendar and sign-out stay behind the profile button.

## Rep (staff): Today, Power Hour, Follow-ups, My pipeline, Training

| Area | Menu entries |
|---|---|
| Today | Today (the rep home: call goal, callbacks due), Approvals & inbox, Calendar |
| Power Hour | Power Hour, Lead pool, Approve new leads, Find leads, Cold email, Website inquiries, Pitches |
| Follow-ups | Follow-ups |
| My pipeline | My pipeline, Scorecard, Client profiles, Projects, Studio, Task Desk. Reps only see companies they own, were granted or have work in |
| Training | Academy, People. **Becomes "Agent guide"** once the supervision walkthrough is built (see below) |

Marketing channels and Recruiting are no longer in the rep menu. Access is
unchanged: a rep who opens one of those addresses still gets the same page.

## Client portal: Overview, My project, Results, Billing, Support

| Tab | Was | Holds |
|---|---|---|
| Overview | Home | Growth team, approvals waiting, progress, this week, a link to Billing |
| My project | Progress | Getting-started items (moved from Home), what changed, files |
| Results | Numbers | Verified numbers only |
| Billing | (on Home) | Proposals, agreements and payments (moved from Home) |
| Support | Help | Requests to the team |

## Order of work (each its own PR, approved separately)

1. **A: shell, menus and tours** (this PR).
2. **B: Sales.** Power Hour rebuilt (lead brief, outcomes and follow-ups on one screen), the rep Today page, My pipeline, the Quick Wins / Growth / All focus filter.
3. **Rep agent supervision** (three PRs, brief §7): run list and task view; versioned hold, correction and escalation; fixture end-to-end test. Here "Training" becomes the **Agent guide**: the rep learns to inspect agent work, hold it, request a correction and escalate, on the real run APIs (`server/ops/agent-runtime-routes.ts`) in practice mode.
4. **C: Client portal.** Business setup, review work, files and updates.
5. **D: commercial journey.** Per-client workspace (Overview, Proposal & billing, Delivery, Portal access), agreement from the approved proposal, Stripe test payment, project activation, hosted synthetic end-to-end test.
6. **E: Management and Workforce.** Portfolio, Activity, Quality review. Only after Quick Wins selling works.
