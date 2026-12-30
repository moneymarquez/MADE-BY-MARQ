# Interface v3: where every current screen goes

Step A groundwork for `master-brief-v3.md`, measured against main after PRs
#116 to #119. **No screen moves until the owner approves the v3 prototype
(MBM-Ops-Experience-v3.html) and this map.** Every old URL keeps working
during the move: each becomes a redirect to its new home, never a dead link.

Today the owner menu is five tabs (Home, Leads, Clients, Marketing, Admin)
holding 27 pages (`ops-app/src/ui/nav.ts`). The client portal has Home,
Progress, Numbers and Help (`ops-app/src/portal-home.tsx`). Staff share the owner menu, minus
Billing, Analytics, Integrations and Agent settings.

## Owner: Home, Sales, Clients, Management, Workforce

| New area | Current page (URL) | Note |
|---|---|---|
| **Home** | Today (`/app/overview`) | One next action, with the reason; Quick Wins / Growth / All focus filter |
| | Approvals & inbox (`/app/overview/inbox`) | The decision inbox |
| | Calendar (`/app/overview/calendar`) | Also reachable from Sales |
| **Sales** | **Power Hour** (new) | Built here, once: the call queue's lead card + outcomes + follow-ups in one screen. Replaces the separate Call queue entry |
| | Call queue (`/app/outreach/calls`) | Redirects to Power Hour |
| | Approve new leads (`/app/outreach/approve`), Find leads (`/find`), Lead pool (`/pool`) | Grouped as **Lead pool** |
| | Follow-ups (`/app/outreach/follow-ups`) | |
| | Pipeline (`/app/outreach/pipeline`) | |
| | Cold email (`/channel/business_prospecting`), Website inquiries, Social & content, Paid ads, Referrals | Grouped as **Outreach**; the Marketing tab goes away |
| | Pitches (`/app/outreach/pitches`), Call scoreboard (`/app/outreach/analytics`) | Scorecard; the Mil pitch is unchanged |
| **Clients** | Client profiles (`/app/onboarding`, `/app/outreach/client/:id`) | One company workspace: profile, discovery, proposal, agreement, payment, delivery, portal access |
| | Projects (`/app/projects`), Studio (`/app/studio`), Task Desk (`/app/taskdesk`) | Delivery |
| **Management** | Scaling Map (`/app/scaling-map`) | Growth plans |
| | Billing & plans (`/app/billing`), incl. Services & pricing | Catalog, costs, financial reports |
| | Analytics (`/app/analytics`) | Portfolio results |
| | Integrations (`/app/team/integrations`) | Integration registry |
| **Workforce** | Team: People, Onboarding (`/app/team`) | People and invitations |
| | AI workforce (`/app/team/ai`), Agent settings (`/app/outreach/autonomy`) | Agent activity, limits, AI spending |
| | Academy (`/app/team/academy`) | SOPs, certification, quality review |
| | Recruiting (`/channel/recruitment`) | |

Settings, security and sign-out stay behind the profile button, not a sixth tab.

## Rep (staff): Today, Power Hour, Follow-ups, My pipeline, Agent guide

| New area | Built from |
|---|---|
| Today | Staff home (`staffhome.tsx`): daily call goal, due callbacks, training status |
| Power Hour | The same Power Hour screen as Sales, limited to the rep's assigned leads |
| Follow-ups | Follow-ups, filtered to their own |
| My pipeline | Pipeline and scoreboard, their own records only; earnings only once a commission plan is approved |
| Agent guide | **New.** First login lands here. Built on the existing run and assignment APIs (`agent-runtime-routes.ts`), in practice mode with integrations off |

## Client portal: Overview, My project, Results, Billing, Support

| New area | Current |
|---|---|
| Overview | Home |
| My project | Progress, plus setup and deliverable approvals (new) |
| Results | Numbers |
| Billing | Proposals, agreements and payments (today on Home), incl. the package terms from #119 |
| Support | Help |

## Order of work (each its own PR, each approved separately)

1. **A: shell and redirects.** The new menus for the three roles, old URLs redirected, first-login tours (stored per user, role and tour version), role-scope tests at 320, 390, 768, 1024 and 1440 px. No page content changes.
2. **B: Sales.** Power Hour, the rep Today page, My pipeline, then the Agent guide.
3. **C: Client portal.** Overview, My project with approvals, Billing, Support.
4. **D: commercial journey.** Agreement filled from the approved proposal, Stripe test payment, project activation; the hosted synthetic end-to-end test.
5. **E: Management and Workforce.** Only after Quick Wins selling works.

## Needed from the owner before A starts

- The prototype file itself (only the brief has been shared so far).
- Approval of this map, or changes to it.
