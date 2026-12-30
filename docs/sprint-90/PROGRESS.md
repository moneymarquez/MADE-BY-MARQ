# 90-day sprint: Progress and Open Tasks

The working checklist for the implementation of `docs/sprint-90` (handoff in
PR #121). Updated with every slice. Blocked is not passed; nothing here is
live until the owner deploys and turns it on.

## Base

- Base: `main` at `b0cee10` (after PR #120), 2026-12-30.
- Open branches that touch the same areas: PRs #92–#96 (older redesign
  drafts, issues #86–#90). Not merged into this work and not changed by it.
- Migration state assumed from the owner's notes: 0052–0054 applied on
  production, 0055 not applied. This work adds 0056 (file only).

## Slices

| # | Slice | Branch / PR | State |
|---|---|---|---|
| 1 | Home → Today: owner sprint panel, Today queue and API | `claude/sprint-90-today`, PR #122 | Built and tested locally; draft, awaiting owner review |
| 2 | Sales → Power Hour: Quick Wins / Growth / All lanes and the owner playbook | `claude/sprint-90-power-hour` (stacked on #122) | Built and tested locally; draft, awaiting owner review |
| 3 | Management → sprint offers (draft package versions, opt-in $99 care, Growth monthly terms); Clients → checklist once after verified payment | `claude/sprint-90-offers` (stacked on slice 2) | Built and tested locally; draft, awaiting owner review |
| 4 | Management → weekly results, net receipts and coaching triggers; day-90 frozen report and export | — | Planned |
| 5 | Workforce → versioned SOPs, certification and quality review for delivery cards | — | Planned |

## Slice 1 — Home → Today (owner sprint panel)

**What changed**
- Migration `0056_owner_sprint.sql` (file only, not applied anywhere):
  `owner_sprints` (one active per owner and workspace; Denver start date,
  versioned policy, revision, recent idempotency keys),
  `owner_sprint_days` (mode, reason, minutes, blocker, next action, close
  time), `owner_sprint_events` (deferrals with reason and return date).
  Rollback `0056_owner_sprint.down.sql` refuses while sprint rows exist.
- `server/ops/sprint.ts`: the Today read model from existing records —
  callbacks they asked for (`lie_follow_ups`), meetings today
  (`lie_bookings`, `appointments`), open project tasks due by tonight,
  unanswered calls at +3 and +7 business days, ready approved leads per lane
  (Quick Wins = `quick_wins` campaigns, Growth = the rest), first connected
  contacts today (once per business), leads waiting for approval, and cash
  collected since Start (payments less refunds, demo and pre-sprint
  excluded). Order: promises, overdue delivery, due delivery, routine
  follow-ups (capped at 15), new leads, review, supply gaps; ties by due,
  created, id. Delivery and weekend days keep promises and due work only.
- API (owner only, flag `OPS_FLAG_SPRINT`): `GET /api/sprint/today`,
  `POST /api/sprint/start | day | close | reopen | defer | policy | finish`.
  Changes need an idempotency key and the expected revision; a stale
  revision is refused (409) and a retried key is not applied twice. Start
  returns the same sprint on retry and under concurrent presses.
  Promises and due client work cannot be deferred. Overriding the
  suggested mode, closing before 5 PM and finishing need a reason. Every
  change is audited (`sprint.*`), policy changes with old and new values.
  Reads never queue or send anything.
- Home (`ops-app/src/ui/sprint-panel.tsx`): owner-only panel above the
  existing Home, which is unchanged below it. Before Start: the plan and a
  Start button with a confirmation. After: day N of 90 (Denver date), cash
  collected toward the first $300 and the next cumulative goal, one next
  action with its reason, due time and record link, the two lanes with
  ready counts and gaps, today's counts, the rest of the queue, blockers,
  the day plan (display only) with the mode switch, and close-out.
  Recomputes on return to the tab, reconnect, local midnight and after
  each change. Offline shows a notice and replays nothing. Hidden for
  managers, reps and clients, and when the flag is off.
- Home itself now refetches on reconnect, and the panel stays up while the
  dashboard below loads or fails (found by the offline test).

**Tests actually run (local, this container)**
- `tests/ops/sprint.test.ts` 13/13: DST and day 90/91 arithmetic, lane gaps
  (8 contacted + 12 ready → 10; 3 + 9 → 0), queue order, delivery/weekend
  filtering, +3/+7 business-day follow-ups, targets; flag off; owner-only
  (manager, rep, client 403; anonymous 401; other workspace sees nothing);
  concurrent starts → one sprint; eligible-only lane counts (pending,
  suppressed, no phone, leased and unanswered excluded; a business reached
  twice counts once); callback first, kept on a delivery day; stale edit
  409; idempotent retry; promise deferral refused; two $300 payments and a
  $50 refund → $550, demo and pre-sprint excluded; early close needs a
  blocker; reopen once; policy change audited; finish freezes; a new sprint
  only on an explicit press.
- `tests/ops/browser-sprint.test.ts` 3/3 (run 5 times in a row after the
  offline fix): Start, callback first, open the record and return, delivery
  day, close-out and reopen, nothing queued; 390 and 1440 in light and dark
  with axe and no sideways scroll; hidden for manager and rep (no sprint
  request made), flag off, offline and back online.
- Typecheck clean; lint at the existing baseline (no new warnings).
- Full server suite and the browser suite: see the PR for the final run.

**Screenshots**: `docs/sprint-90/screens/` (390 and 1440, light and dark).

**Rollback**: unset `OPS_FLAG_SPRINT` (or set it off) and redeploy. The panel
and the API disappear; sprint rows stay. The migration's own rollback
refuses while sprint rows exist.

**Known limits in this slice**
- First contacts count connected calls only. Confirmed cold emails are not
  credited yet because `ge_actions` does not link a send to a lead
  business; slice 2 adds the link.
- "Client work due" reads project tasks; Task Desk items without a project
  task are not in the queue yet.
- Mode suggestion uses overdue tasks, not hours: tasks have no time
  estimates yet (slice 5 adds estimate vs actual on delivery cards).
- The Power Hour link opens the existing calls page; the Quick Wins /
  Growth filter there is slice 2.

## Slice 2 — Sales → Power Hour lanes and playbook

**What changed**
- The call queue API (`GET /api/lie/queue`) returns each lead's lane:
  Quick Wins for leads from Quick Wins searches, Growth for every other
  search. Nothing else about who is callable changed.
- Power Hour (`/app/outreach/calls`) has a **Quick Wins / Growth / All**
  filter with counts, kept in the address (`?lane=quick_wins`), so the
  Home panel's lane items open the right list. "Call these N" starts a
  session from the leads shown, as before.
- Owner playbook (`ops-app/src/outreach/playbook.ts`): the two openers,
  the 20 industry presets (look for / show / repeat), the demo for each
  lane, the draft offers and the objection replies, from `Playbook.md`.
  Shown as a collapsible card on the queue (when a lane is picked) and
  on each lead's call screen with the preset for its industry. Owner
  only, while `OPS_FLAG_SPRINT` is on (`GET /api/sprint/status`); reps
  never see the draft prices. It is guidance text: not a pitch version,
  the Mil pitch is untouched, nothing is sent.

**Tests actually run**
- `sprint.test.ts` 15/15 (adds: presets, 10 per lane, industry matching
  such as "roofing_contractor" → Roofing; status owner-only; queue lanes).
- `browser-sprint.test.ts` 4/4 (adds: lanes 12/4/16 with the callback
  lead excluded, URL kept, playbook per lane, hidden on All, preset on a
  lead, axe and no sideways scroll at 1440 light and 390 dark).
- Existing: `lie*` and `team-dialing` 141/141; browser outreach,
  lead approvals, lead2 and call dock pass.

**Rollback**: same flag as slice 1. The lane filter is harmless without it.

**Not yet (moved to later slices)**: crediting confirmed emails as first
contacts, evidence review inside the lead card beyond the existing
Showcase tab, and resume position beyond the existing session position.

## Slice 3 — Sprint offers and the package checklist

**What changed**
- `server/ops/sprint-offers.ts`: four catalog rows, loaded through the
  existing catalog import as **drafts** (family "Sprint offers"):
  SB-BOOST Booking Boost $300 once; SB-CARE optional care $99 a month
  (its own item, so it is never added by default; only with the client's
  separate yes); SB-ACQ Customer Acquisition System $2,500 setup; SB-ACQ-MO
  $750 a month with explicit monthly terms. Each has deliverables,
  exclusions (no guaranteed bookings; ad spend separate; no passwords in
  notes), what the client provides, turnaround and revisions. Labor cost is
  unknown until you set it, so margins show as incomplete, never zero.
- Management → Billing & pricing → Services & pricing: **Load the sprint
  offers** (owner, step-up), like the Quick Wins button. Approval and
  expiry are the catalog's and proposal's existing rules.
- The legacy Quick Wins $500/$750/$1,000 packages, signed quotes and the
  Mil pitch are unchanged.
- Package checklist: when a project starts (which already requires an
  accepted proposal, a verified payment and a countersigned agreement, and
  runs once per engagement), the accepted option's Booking Boost (8 steps)
  or Acquisition System (10 steps) checklist is created as project tasks,
  exactly once, and recorded in the audit event.

**Tests actually run**
- `sprint-offers.test.ts` 5/5: prices and terms; drafts beside Quick Wins
  with legacy prices unchanged; loading twice adds nothing; staff refused;
  manager can't apply; Booking Boost sale → 8 tasks once, two concurrent
  retries replay; Acquisition sale → 10 tasks, care adds none, a legacy
  package adds none; a failed payment or missing countersignature → no
  project and no checklist.
- `quick-wins`, `project-readiness`, `catalog`, `lifecycle` pass.
- `browser-analytics` 6/6, now loading the sprint offers and opening
  Booking Boost at 390 and 1280 with axe and no sideways scroll.

**Needs**: migration 0055 applied (package terms), same as OT-QW-01.

## Open tasks (engineering)

- [x] Slice 2: lane filter in Power Hour and the owner playbook.
- [ ] Credit confirmed cold emails as first contacts once per business
      (needs a link from `ge_actions` to the lead business).
- [x] Slice 3: sprint offers as catalog drafts beside the legacy packages;
      package checklist once after a verified payment and countersignature.
- [ ] Recurring billing for $99 care and $750 monthly: listed on the
      proposal, but billing it is the separate recurring-billing step, which
      is **not tested and not represented as working**.
- [ ] Slice 4: weekly and day 30/60/90 review by offer, channel and
      industry with denominators; frozen day-90 report and export; payment
      corrections after day 90 shown separately.
- [ ] Slice 5: delivery cards with estimate vs actual minutes, blocked
      reason and evidence; SOP versions and certification.
- [ ] Staging rehearsal (needs the owner): restore a backup in isolation,
      apply 0056, compare counts, turn the flag on for the owner only.

## Open tasks (owner) — need your approval or account

- [ ] **OT-SPRINT-01** — review the panel (screenshots in the PR), then
      back up, apply migration 0056 and set `OPS_FLAG_SPRINT=on` in Dokploy.
      Details in `ops/owner-tasks/README.md`.
- [ ] **OT-SPRINT-02** — after 0055: load the sprint offers, edit them,
      set labor cost, send each for approval and approve.
- [ ] Earlier items still open: back up and apply 0055, approve the Quick
      Wins packages (OT-QW-01), real AI key (OT-AI-01), tours flag
      (OT-UI-01), `OPS_FLAG_LIE_OSM_PULL=on`, mailbox warm-up.
