# Deploying the master implementation run (PR #66)

Nothing in this run was deployed, merged, migrated on a live database, sent,
charged or switched on. Every step below is for the owner, after the owner
reviews and merges PR #66. Steps reuse the existing runbooks; they are not
repeated here.

- Ops app and Dokploy: [`ops/README.md`](../../../../ops/README.md) (sections "Deploying on Dokploy", "Migrations", "Rollback")
- Backups: [`docs/crm/runbooks/backup-and-restore.md`](../../runbooks/backup-and-restore.md)
- Website deploy (Cloudflare / Dokploy image): [`DEPLOYMENT.md`](../../../../DEPLOYMENT.md)
- Owner tasks with exact steps: [`ops/owner-tasks/README.md`](../../../../ops/owner-tasks/README.md)

Dashboards (owner signs in; Claude has no access):
Dokploy (your server's Dokploy URL) · Cloudflare <https://dash.cloudflare.com> ·
GitHub PR <https://github.com/moneymarquez/MADE-BY-MARQ/pull/66> ·
GitHub Actions <https://github.com/moneymarquez/MADE-BY-MARQ/actions>.

## 1. What changes

| Area | Change | Needs a migration |
|---|---|---|
| Shell | New global navigation (Overview, Outreach, Clients → Onboarding / Studio / Billing, Analytics, Team), desktop sidebar, phone drawer, layout preference | no |
| PWA | `/manifest.webmanifest`, `/sw.js`, `/offline.html`, `/icons/*` served from `dist-ops`; `sw.js` and the manifest are `Cache-Control: no-cache`; the worker never caches `/api/` or `/webhooks/` | no |
| Task Desk inbox | `GET /api/task-inbox` | no (reads existing tables) |
| Onboarding, Studio, Scaling Map (W2) | profiles, discovery, plan versions, activation gate, department dashboards, takeover, War Room, Growth Manager | **0029_studio** |
| Outreach and calling (W1) | Outreach home, channel dashboards, Find leads map, Lead Pool, neighborhoods, calling workspace | **0027, 0028** |
| Analytics and Billing (W3) | four Analytics tabs, five Billing tabs, expenses, price versions, forecast | **0031** |
| Team, dialing, portal, integrations (W4) | Team tabs, dialing permissions enforced on LIE routes, human onboarding, client portal v2 | **0032, 0033** |
| Client questionnaire and phone entry (G1) | one-question-at-a-time page `/questionnaire.html`, palette and upload questions, team entry during a call; older questionnaire links redirect | **0034** |
| Pitch results, portal authoring, staff dialing screens (G2) | pitch stats, portal authoring on the client record | no |
| Proposal cost and margin, delivery targets, speed to lead (G3) | owner-only option costs, targets on the Scaling Map, speed to lead in Analytics, lead contact attempts | **0035** |

The final list of new migration files is in §3 and is checked by
`tests/ops/migrations.test.ts` (fresh apply → full rollback → re-apply).

## 2. Environment variables

No new required variable. Every provider flag stays **off**:
`OPS_FLAG_WHATSAPP`, `OPS_FLAG_EMAIL`, `OPS_FLAG_CALENDAR`,
`OPS_FLAG_PAYMENTS`, `OPS_FLAG_AGENT_ACTIONS`. Do not turn any on as part of
this deploy. If a workstream report (`ws-N.md`) names an optional variable, it
is optional and its feature shows "Not configured" without it.

## 3. Migrations

Pending after this PR (on a database that already has 0001–0025):

```
0027_outreach_workspace   (W1: outcomes, neighborhoods, queue leases)
0028_demand_signals       (W1: demand events; NOAA stays off)
0029_studio               (W2: discovery, plan versions, activations, takeovers, Growth Manager)
0031_analytics_billing    (W3: expenses, growth scopes/metrics/readings)
0032_team_dialing         (W4: dialing policies, team onboarding, documents)
0033_client_portal        (W4: portal reviews, tickets, messages, metrics)
0034_questionnaire_flow   (G1: submission entry channel and resume position, private questionnaire files)
0035_g3_costs_targets_speed (G3: owner-only option costs, delivery targets, append-only lead contact attempts)
```

Gaps in numbering (0026 and 0030 are unused) are fine: the runner
applies files in name order and tracks each id separately
(`server/ops/db.ts` `readMigrations`, `migrationStatus`).

**Production `/app/home` currently says "dashboard couldn't load"** because
migrations up to 0025 were never applied there. Applying the migrations below
also fixes that (owner task OT-DEPLOY-01).

## 4. Deploy order (staging first, then production)

1. Merge PR #66 into `main` (owner). CI must be green on the merge commit.
2. **Backup** the ops database (runbook §3 "Running by hand": `scripts/ops-backup.sh`).
3. Build the image from `main` as usual and deploy it to the **staging** ops app
   (same image tag for website and ops apps).
4. In a Dokploy terminal on the staging ops app:
   ```sh
   node dist-server/ops.js migrate:status   # expect the pending list in §3, no drift
   node dist-server/ops.js migrate
   node dist-server/ops.js migrate:status   # expect pending: [] and drift: []
   ```
5. Health check: `GET https://ops-staging.madebymarquez.com/readyz` returns
   200 with `checks.database = "ok"`, `checks.static = "ok"`,
   `migrations.pending = []`. `GET /healthz` returns `{status:"ok"}`.
6. Smoke tests (§5) on staging.
7. Repeat steps 2–6 on **production** with the same image tag.

**Behavior change for existing staff:** dialing permissions are now enforced
on the server. A staff member without a saved policy gets the *basic* preset
(their assigned leads: call, log follow-ups, book, read intelligence,
showcase, pitches) and is refused lead searches, the shared Lead Pool,
neighborhoods and questionnaire sends. Right after deploying, open
Team → People → each rep → Permissions and switch on what they need
(OT-TEAM-01).

## 5. Smoke tests (signed in as owner, then as a staff user)

| Check | Expected |
|---|---|
| `/app/overview` on a phone | greeting, call goal, no bottom bar; Menu opens the drawer with the five groups |
| `/app/overview` on an iPad / laptop | left sidebar; "Hide sidebar" collapses it and stays collapsed after reload |
| Profile → Settings and layout | Automatic / Mobile / Desktop switch changes the layout and survives reload |
| Install | Safari "Add to Home Screen" (iPhone/iPad) or Chrome install icon shows "Made by Marq" with the gold mark (OT-PWA-01) |
| `/sw.js` response headers | `cache-control: no-cache` |
| `/app/taskdesk` | Needs me / Workforce / Client actions tabs with counts; an expanded task shows why and "How to do this" |
| `/app/onboarding` | profiles with the seven stages; activation refuses with the missing requirements listed |
| `/app/studio` | project list; a department page shows no metric boxes |
| `/app/outreach`, `/app/analytics`, `/app/billing`, `/app/team` | load without error; missing providers show "Not configured", never invented numbers |
| Staff user | no Billing or Analytics in the menu; direct URL is refused |
| Team → a rep → Permissions | switches save after the step-up prompt; a rep without "Create lead searches" is refused a search |
| `/readyz` | 200 |

## 6. Rollback

1. **Preferred:** point the ops app back at the previous image tag. All
   migrations in this run are additive, so the previous version runs against
   the newer schema.
2. Clear the PWA on devices only if a stale shell is seen: Profile → Sign out
   clears the offline cache; the worker also replaces itself on the next
   visit (`UpdateBar` → "Reload").
3. **Schema rollback** destroys the data in the new tables. Back up first, then
   follow `ops/README.md` → Rollback, e.g.
   `node dist-server/ops.js rollback 0025_ai_workspace --approval-ref <PR or issue> --confirm 0025_ai_workspace`.

## 7. After deploy

- Tick OT-DEPLOY-01 and OT-PWA-01 in the owner register with the date.
- Look at the five screens on the phone and iPad and approve or list changes
  (OT-DESIGN-04).
- Nothing else is switched on by this deploy; each provider keeps its own
  owner task.
