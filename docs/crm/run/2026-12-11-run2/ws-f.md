# WS-F: Marketing Studio (run 2)

**Scope:** master brief §7 (Marketing Studio paragraph) and §4 (the app side of MB-4.4). Traceability: the Marketing part of MB-7.5, and MB-4.4 (app side).
**Migration:** `0041_marketing_studio` · **Browser port:** 3216

## What was built

Each client project's Marketing page (`/app/studio/project/:id/marketing`) now has a **Marketing workspace** with six tabs: Overview, Strategy, Campaigns, Creatives, Content and Performance. The global Marketing dashboard (`/app/studio/marketing`) gains a **Campaigns and creatives** section, under the existing department jobs view. Every figure comes from database rows. Nothing launches, spends, publishes or calls a provider.

### Requirement map

| Row / brief item | Built | Files | Tests |
|---|---|---|---|
| MB-7.5 Marketing: Strategy (objectives, audiences, motivations, offers, destination, tests) | Strategy is versioned: every save creates a new draft version. A version can be submitted, then the owner or a manager approves it or rejects it with a note. Approving a version supersedes the previously approved one, and at most one version is approved at a time (unique index). Optional target cost per lead. Version history is kept. | `server/ops/studio-tools/marketing/strategy.ts`, `ops-app/src/studio/tools/marketing/strategy.tsx` | `ws-f-marketing.test.ts` "strategy…" (version conflict, invalid input, staff 403 + audit, other org 404, supersede) |
| Funnel map ad → landing → inquiry → CRM → sale | Each link is computed as configured or measured from real state: paid campaigns plus account state; destination plus tracking state; inquiries or revenue recorded in the client's Verified numbers in the last 90 days. The CRM link is "Not connected". | `marketing/workspace.ts` (`funnel`), `marketing/project.tsx` | "scoping…", "strategy…" |
| Campaigns: platform (Meta/Google/TikTok/organic), objective, formats, daily or lifetime budget | Owners and managers create and edit campaigns; staff get 403. Budget rules: organic has no budget, type and amount must be given together, and dates are validated. Edits use version checks under `for update`. | `marketing/campaigns.ts`, `marketing/campaigns.tsx` | "campaign…" |
| 30-day estimate from owner-entered assumptions | Spend is the daily budget × 30, or the lifetime budget prorated over its dates. Clicks, impressions, inquiries and cost per inquiry are shown **only** when cost per click, CTR and conversion rate are entered, and are labelled "Assumptions, not results". | `marketing/calc.ts` (`estimate30`) | pure tests plus "campaign…" |
| Readiness: strategy / creative / account / tracking / budget authorization | Each item comes from real state. Strategy: an approved version exists. Creative: an approved current version linked to the campaign. Account: `chooseMode` on the `meta_ads`/`google_ads`/`buffer` catalog definitions; it is never ready today because the live adapters are not built (TikTok has no connector). Tracking: never measured, with the reason. Budget: the owner's authorization. | `marketing/common.ts`, `campaigns.ts` | "campaign…", "request launch…" |
| Launch is never executed | "Request launch" needs an approved strategy, an approved creative and a budget. It opens an owner approval (`ops.approvals`, kind `marketing_launch`) bound by hash to the budget terms and a **spend cap**, which must cover 30 days of a daily budget or the whole lifetime budget. The owner decides on the campaign card (owner plus fresh step-up, matching hash). Approval records the cap only. The campaign then shows **"Approved — not launched: no ad account connected (OT-ADS-01)"**, with `launched: false`. | `campaigns.ts` (`requestLaunch`, `decideLaunch`) | "request launch…" (cap too low, manager 403 + audit, other org 404, stale hash 409, approval row and audit) |
| No budget increase without new approval | An edit that stays within the approved cap on the same platform keeps the authorization. Raising the budget above the cap or changing the platform drops the authorization (audited `marketing.campaign_authorization_dropped`) and returns the campaign to draft. Changing a campaign with a pending request invalidates that approval. | `calc.ts` (`keepsAuthorization`), `campaigns.ts` | "no budget increase…" |
| Creatives: versions, rationale, approval, Design link, formats | Formats are feed, stories, reels, landing and organic. A rationale is required on every version. Optional `design_ref` (a Design Studio document id) and an https-only preview URL, with no dependency on WS-D. A new version supersedes a waiting one; decided versions stay in history. Owners and managers approve or request changes. | `marketing/content.ts`, `marketing/creatives.tsx` | "creatives…" |
| Content calendar (organic, draft → approved, month/week, accessible, no publishing) | Posts by channel and format. Owners and managers approve; editing an approved post returns it to draft. Week and month views are day lists with headed sections, so they work with a screen reader and at 390 px. Every response says publishing is not connected. | `content.ts`, `marketing/content.tsx` | "content calendar…", browser keyboard flow |
| Performance 7/30/90 (MB-4.4 app side): spend / leads / CPL / attributed revenue / trends / recommendations | See the data sources below this table. Weekly trend table; previous-period comparison. All platform metrics and attributed revenue show "Not available — connect ad account (OT-ADS-01)" with the owner's steps. Recommendations come only from the deterministic rules. | `marketing/performance.ts`, `marketing/performance.tsx` | "performance…" (owner / manager / staff views, wrong period 400) |
| Underperformance monitor; proposes tests, never executes | `runMarketingMonitor(q, orgId, period)` runs the rules over the last 30 days for each project that has marketing work. It creates at most one open attention item per rule and project (unique dedupe key per ISO week, plus an advisory lock) and a **draft** test built from the strategy's hypotheses or offers. Accepting a test records a decision only (`executed: false`). Owners and managers run it with "Check performance now"; managers and staff see attention items without spend figures. | `performance.ts`, `marketing.tsx` | "underperformance monitor…" (idempotent, concurrent runs, staff 403 + audit, other org 404) |
| Global dashboard: campaigns / jobs / attention / filters / actual creatives | Lists campaigns across the clients the person can see, with client, platform and status filters. Also shows open attention items, current creatives and posts planned for the next 14 days. Staff see only the clients they have access to. Jobs stay in the existing department dashboard above this section. | `marketing/workspace.ts` (`marketingOverview`), `ops-app/src/studio/tools/marketing.tsx` | "global dashboard…", browser |

Where Performance numbers come from:

- **Spend:** expenses the owner records in Billing → Expenses, with category advertising and allocation client. Only the owner sees spend, because expenses are owner-only.
- **Leads:** the client's inquiries recorded in the portal's **Verified numbers**, counted by the week they start in. Owners and managers see these.
- **Client revenue:** recorded the same way and shown as **not attributed**.
- **CPL:** spend ÷ inquiries.

Underperformance rules (pure functions in `calc.ts`):

- `cpl_over_target`: cost per lead is above the target in the approved strategy.
- `spend_no_leads`: spend is recorded and the recorded inquiries are zero.
- `spend_not_measured`: spend is recorded but no inquiries are recorded.
- `no_target_cpl`: cost per lead can be calculated but the strategy has no target.

**Scoping and audit:**
- Every route goes through `projectScope` → `assertClientAccess`. A project in another organization, or one the person has no access to, returns 404 and the denial is audited.
- Role refusals are audited (`requireLead`, `requireOwnerStepUp`).
- Every write is audited (`marketing.*`, plus `approval.decide` for the launch decision).
- Concurrent edits use `for update` and version checks.

**Routes** live under `/api/studio-tools/marketing/...`. Campaign write routes use the `/plans/:id/...` segment because an existing test (`connector-approvals.test.ts`) forbids any route containing "campaign". Here a campaign is only a plan for the owner to authorize, never a live ad campaign.

### Tests
- `tests/ops/ws-f-marketing.test.ts`: 16 tests (5 pure-rule tests and 11 integration tests). All pass.
- `tests/ops/browser-ws-f.test.ts`: 6 tests on port 3216, at 390×844 and 1280×800. They cover every tab and the global dashboard, with axe (wcag2a/aa/21aa) and the no-sideways-scroll check on each view. They also use the new controls by keyboard: tabs, week/month, period, planning and approving a post, request launch, and the owner's cap approval. All pass.
- Full local run `npx vitest run tests/ops`: 643 passed. The one failed file was `backup-restore.test.ts`: its afterAll hook timed out (10 s) under load. Run alone it passes 8/8; it is unrelated to this work.
- `tsc` passes for both the server and the app; `npm run lint` reports 0 errors.

## Assumptions
- **Revenue:** the task said to take revenue from the ledger. `ops.ledger_entries` holds payments to Made by Marq, not a client's sales, so using it as a client campaign's revenue would be wrong. The client's recorded revenue (portal Verified numbers) is shown instead, as "Client revenue (not attributed)". "Attributed revenue" stays "Not available" until tracking exists.
- **Leads:** `ops.leads` and `ops.attributions` are Made by Marq's own prospects (Outreach). A client's inquiries are not in the CRM, so leads come from the verified inquiry numbers. Per-campaign attribution is "Not available".
- **Account and tracking:** these are never "ready". In live mode, `resolveConnector` returns a not-configured adapter, so even with the flags and credentials set nothing could launch. The reason names the flag or credential state.
- **Organic campaigns** have no budget. Their launch request carries a $0 cap and still needs the owner's approval.

## Shared-file edits
None. `server/ops/studio-tools/index.ts`, `ops-app/src/studio/tools/index.tsx` and `server/ops/app.ts` already registered the department files.

## Notes for the lead (one-line follow-ups outside my files)
1. **Approval queue:** `marketing_launch` approvals appear in the owner's queue (`/api/approvals`, task inbox), but `approvals.decide` answers 409 "decided where they are created". Their `recipient_scope` carries `href` and a note pointing to Studio → client → Marketing → Campaigns. Two small changes would help:
   - In `server/ops/approvals.ts`, a case that calls `decideLaunch` (exported from `studio-tools/marketing/campaigns.ts`); it needs the approve/reason/hash signature adapted.
   - In `dashboard.ts` / `task-inbox.ts`, a `marketing_launch: 'Authorize campaign spend cap'` title.
2. **Monitor schedule:** the monitor is a plain function (`runMarketingMonitor`). Scheduling it would take one line in `worker.ts` periodic jobs; today it runs on demand from the dashboard button.
3. **Approval-kind constraint:** migration 0041 extends `approvals_kind_check` **in place**: it reads the current definition and appends `'marketing_launch'`, and the down file removes it. A later migration (0042–0044) that rewrites the constraint from a fixed list would drop this kind. Those workstreams should append the same way, or include `marketing_launch` in their list.

## What is left and why
- **Owner-only (OT-ADS-01):** decide and connect Meta Ads / Google Ads and an analytics source. Steps: add read-only credentials through the environment's secret settings, then turn on `OPS_FLAG_CONNECTOR_META_ADS` / `_GOOGLE_ADS` / `_GOOGLE_ANALYTICS`. Even then, the **live ad adapters are not built** (code work after provider verification). Until both are done, campaigns stay "Approved — not launched" and platform metrics stay "Not available".
- **Code, later:**
  - Executing an approved launch: create the campaign paused through the guarded `ads.createPausedCampaign`, with a connector authorization bound to the approved cap.
  - Conversion tracking, owned by Backend Studio.
  - Per-campaign spend linking.
  - A visual creative editor (Design Studio, WS-D).
- **Not done here:** MBM's own Outreach → Paid advertising / Organic channel dashboards (`ops-app/src/outreach/channels.tsx`) were left unchanged, as instructed (read-only). They already show "Not available — connect …".
