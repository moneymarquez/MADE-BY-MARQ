# Operations CRM — metric dictionary

**Version `2026-12-11.2`** (`ANALYTICS_VERSION` in `server/ops/analytics-sections.ts`, carried by every `/api/analytics/agency|growth|workforce|profitability` and Billing v2 response). The older lifecycle endpoints (`/api/analytics`, `METRICS_VERSION` in `server/ops/analytics.ts`) still carry `2026-12-01.1`; their definitions below are unchanged. Change a definition only by bumping the version and noting the change below, so that reports from different versions are never compared silently.

## Sources of truth

| Ledger | What it records | Deduplication |
|---|---|---|
| `ops.domain_events` | Business events (below), one row per semantic transition | `unique (organization_id, dedupe_key)`; replays and duplicate webhooks write nothing |
| `ops.ledger_entries` | Money: payments, refunds, disputes, provider fees, agent cost | One entry per provider receipt or agent run |
| `ops.approvals` | Every approval request and decision with timestamps | One pending request per subject; decisions are final |
| `ops.provider_receipts` | Every signed webhook, with outcome | `unique (provider, provider_account, environment, external_id)` |
| `ops.outbox_jobs` | Background work and its attempts | `unique (organization_id, dedupe_key)` per semantic effect |

**Demo and sandbox exclusion.** Rows created by `seed-demo` carry `is_demo = true`. All reports exclude them unless the request sets `includeDemo=true`. Money is also split by `livemode`; test-mode payments are never added to live totals.

**Time.** All timestamps are stored in UTC. A date range `[from, to)` includes `from` and excludes `to`.

## Stable event names

| Event | Emitted when | Key properties |
|---|---|---|
| `lead.received` | A new lead enters the inbox (website import, manual, CSV) | `source` |
| `lead.duplicate_received` | A lead matches an existing person or company under the dedupe policy | `source` |
| `lead.converted` | A lead becomes a company + engagement | — |
| `engagement.opened` | An engagement is created (first or repeat work for a company) | — |
| `engagement.stage_entered` | An engagement enters a lifecycle stage | `from`, `to`, `override` |
| `questionnaire.submitted` | A questionnaire submission is persisted (before any scoring or AI) | version |
| `appointment.confirmed` | The calendar adapter confirms a meeting | — |
| `proposal.accepted` | The client accepts one approved proposal version | version, total |
| `agreement.sent` · `agreement.client_signed` · `agreement.countersigned` | E-signature milestones, from provider evidence or owner action | — |
| `payment.received` | A signed payment event is applied to an installment | `sequence`, `amount_minor`, `currency` |
| `onboarding.started` | The single onboarding checklist is created | basis (payment or manual) |
| `project.created` | The single scaling project is created | — |
| `plan.approved` | The owner approves a plan version | version |
| `diagnostic.approved` | The owner approves a business diagnostic version (DEV-125) | version |
| `approval.requested` · `approval.decided` | Approval queue activity | `kind`, decision |
| `delivery.sent` | An approved outbound message is handed to the provider | kind |
| `delivery.released` | An approved deliverable snapshot is published to the client | version |
| `service.cycle_completed` | A recurring service cycle is completed | sequence |
| `service.active` · `service.paused` · `service.cancelled` · `service.failed` | Service status changes | reason |

A notification (`delivery.sent`) is never used as evidence of a business transition. Stages advance only on their own authoritative event.

## Metrics

### Lifecycle funnel (cohort)

- **Cohort:** unique engagements with `engagement.opened` in `[from, to)`.
- **Stage count:** unique engagements of that cohort with at least one `engagement.stage_entered` to that stage, at any time up to now.
- **Rate:** stage count ÷ cohort size (`null` when the cohort is empty).
- **Stages, in order:** questionnaire, meeting, proposal, agreement, payment, onboarding, scaling_project, execution, owner_approval, delivery, ongoing_service.
- Repeat work for an existing company is a new engagement and counts in the cohort of its own open date.
- An overridden stage (for example a skipped questionnaire) still counts as entered; the override is visible in event properties.

### Lead sources (first touch)

- **Denominator:** leads received in `[from, to)`, excluding `duplicate` leads and demo rows.
- **Source:** the lead's first-touch attribution channel if recorded, otherwise its intake source.
- **Converted:** of those leads, how many now have status `converted`.
- Multi-touch reporting is a later decision; attributions are already stored per touch.

### Approval latency

- **Population:** approvals **decided** (approved or rejected) in `[from, to)`.
- **Value:** `decided_at − requested_at`, reported as count, median (p50) and p90, in seconds.
- Invalidated approvals (their subject changed before a decision) are excluded.

### Delivery latency

- **Population:** projects whose **first** approved plan version was approved in `[from, to)`.
- **Value:** time from that approval (approved scope) to the first released deliverable snapshot of the project, at or after the approval. Projects with no release yet are excluded from the median.
- Reported as count and median, in seconds.

### Billing outcomes

- **Population:** ledger entries with `occurred_at` in `[from, to)`, optionally one currency.
- **Grouping:** kind (payment, refund, dispute, provider_fee, agent_cost) × currency × livemode.
- **Values:** sum of `amount_minor` and entry count. Amounts are minor units of their own currency; currencies are never summed together.

### Agent quality and cost

- **Population:** agent runs created in `[from, to)`.
- **Per agent:** runs, runs that produced a draft for review (`proposed`), refused runs (gate failed), failed runs, and total `cost_minor`.
- The fixture model records a fixed cost (5 minor units per run, or the scripted cost in tests). Real model cost is recorded once a model account exists (owner task OT-AGENT-01).

### Operations (current state, not ranged)

| Metric | Definition |
|---|---|
| Queue pending | Outbox jobs `pending` or `leased` |
| Retrying | Pending jobs with at least one failed attempt |
| Oldest pending job | Seconds since the oldest pending or leased job was created. The Overview marks the queue **stale** above 15 minutes. |
| Dead-lettered | Jobs that exhausted their attempts (listed, replayable by the owner) |
| Webhooks unprocessed | Receipts in the last 30 days with no processed time |
| Webhooks rejected | Receipts in the last 30 days rejected (bad signature, wrong account or mode) |
| Webhook processing p50 | Median of `processed_at − received_at` in the last 30 days, ms |
| Needs reconciliation | Receipts whose outcome is `needs_reconciliation` (amount, currency or subject mismatch, refunds, disputes, missing installment) |

**Reconciliation drift** is the count of `needs_reconciliation` receipts that remain open. Each one links to its provider event so the owner can compare it with the provider dashboard.

## Version 2026-12-11.1: Analytics and Billing v2

### Periods and rules shared by every v2 metric

- **Period.** 7, 30 or 90 whole local days ending today, or a custom `from`–`to` (inclusive, at most 1,096 days). Days are in the business time zone (`OPS_SCHEDULE_TIMEZONE`, default `America/Denver`); each response states the zone and dates.
- **Rates.** `rate = numerator ÷ denominator`. A denominator of 0 gives "—" (null), never 0%. Every rate is shown with its "x of y".
- **Not available.** A figure that cannot be calculated honestly is returned as `{ value: null, reason }` and shown as "Not available" with the reason. Nothing is estimated or filled in.
- **Money.** Integers of minor units, USD only (D-12). Mode: `live` only when providers are live and payments are live; otherwise `test` (livemode = false entries). Practice (`is_demo`) clients are excluded.
- **Recommendations** appear only when derived from the period's data, each with its evidence; group comparisons need at least 20 businesses dialed per group (`MIN_SAMPLE`).

### Made by Marq (agency)

| Metric | Definition |
|---|---|
| Businesses dialed | Opportunities with at least one call attempt in the period (the cohort) |
| Conversations | Cohort members ever reached (owner or other person) |
| Interested | Cohort members ever marked interested |
| Meetings | Cohort members with a meeting booked |
| Closed | Cohort members that became a client. Stages are monotone: a later stage counts the earlier ones |
| Contact rate | Conversations ÷ businesses dialed |
| Interest rate | Interested ÷ conversations |
| Meeting rate | Meetings ÷ interested |
| Meeting to close | Closed ÷ meetings |
| Overall | Closed ÷ businesses dialed |
| Conversion by group | The same funnel split by industry, territory ("state · county"), pitch, offer/service, person (latest attempt in the period). Missing values are "Not recorded" |
| Acquisition channels | Leads received in the period by first-touch channel (else intake source), with how many became clients |
| Cash collected | Net ledger money in the period: payments − refunds − disputes (+ dispute releases) |
| New paying clients | Clients whose first payment falls in the period |
| Acquisition spend (owner only) | Non-voided expenses in the period with allocation `acquisition` |
| Customer acquisition cost (owner only) | Acquisition spend ÷ new paying clients. "Not available" until spend is recorded or when there are no new paying clients |

### Speed to lead (added in 2026-12-11.2)

Shown in Made by Marq (owner and manager). Times are measured instant to instant (seconds); the period selects leads by their creation time in the business time zone.

| Metric | Definition |
|---|---|
| Lead (denominator) | Created in the period: a lead in `ops.leads` (website inquiry, intake quiz or booking, manual, referral, import; not a duplicate, not practice), or a LIE prospect (`ops.lie_opportunities`). Creation = `received_at` for a lead, `created_at` for a prospect |
| Channel | A lead's first-touch attribution channel, else its intake source; every LIE prospect is `lie_prospecting` |
| First contact attempt | The earliest of, at or after creation and up to now: a recorded attempt (`ops.lead_contact_attempts`: phone, email, text, WhatsApp, in person, other); an email or WhatsApp delivery to the lead's company released to send (`queued_at`, else `sent_at`; kinds document, calendar link, questionnaire link, outreach); a LIE call attempt on the lead's company. For a LIE prospect: its first call attempt |
| Time to first contact | First contact attempt − creation, in seconds |
| Contacted / not contacted yet | Leads with / without a first contact attempt. Not-contacted leads are counted, never timed |
| Median, 90th percentile | Of time to first contact over contacted leads, linear interpolation between closest ranks (Postgres `percentile_cont`), rounded to whole seconds. No contacted lead → "—" (null) |
| Within 5 minutes | Contacted within 300 seconds ÷ contacted leads (the brief's "seconds where practical" target, as a share) |

Not measured yet: notification time, response authorization time, booking time and lead quality per channel (no records exist for them).

### Client growth

| Metric | Definition |
|---|---|
| Growth metric | A measured quantity for one client in one dimension, with baseline (value, date), target (value, date), unit and source |
| Reading | A dated value with evidence. Append-only (database trigger); one per metric per day |
| Metric progress | (latest − baseline) ÷ (target − baseline), clamped to 0–100; works for targets above or below baseline |
| Dimension score | Mean progress of the dimension's active metrics with at least one reading |
| Weights | Acquisition 30, revenue conversion 25, website UX 15, marketing/search 15, operations 15 |
| Scope | A dimension switched off (with a reason) is excluded; remaining weights are renormalized to 100 |
| Growth score (0–100) | Weighted mean of measured dimension scores over their weights only. Missing data does not lower the score |
| Confidence | Measured weight ÷ applicable weight; low < 0.5, medium, high ≥ 0.8; "none" when nothing is measured |
| Bottleneck | The measured dimension with the lowest score |
| Portfolio | Active clients, clients with a non-cancelled billing schedule, or clients with growth metrics |

### AI workforce

| Metric | Definition |
|---|---|
| Tasks run | Agent runs started in the period (practice excluded unless `includeDemo=true`) |
| Verified tasks | Runs whose output was accepted: artifact approved/released, or a review accepting it |
| First-pass acceptance | Runs accepted with no earlier rejection or later correction ÷ reviewed runs |
| Corrections | Runs rejected, review rejected, or replaced by a later human version |
| Reliability | (Runs − failed runs) ÷ runs |
| Cost per verified task | Agent cost (ledger `agent_cost`) in the period ÷ verified tasks |
| Time to verify | Median hours from run finish to acceptance |

### Profitability (owner only)

| Metric | Definition |
|---|---|
| Recognized revenue | Billing basis: non-void installments due in the period on non-cancelled schedules, less refunds and disputes in the period. Management figure, not tax accounting (OT-FIN-01) |
| Collected cash | As cash collected above |
| Expenses | Non-voided expenses incurred in the period (minor units) plus provider fees from the ledger. Agent cost from the ledger is shown for reference and not added; the model provider's invoice is recorded as an AI expense instead, so it is not counted twice |
| Client ad funds | Expenses marked as client ad funds; shown separately and excluded from operating expenses and margins |
| Operating profit before tax | Recognized revenue − expenses; also shown on a cash basis (collected cash − expenses) |
| Overhead allocation | Expenses allocated `overhead` are spread to clients by share of recognized revenue (largest-remainder rounding so parts sum to the total) |
| Contribution margin | Per client, service, channel or department: revenue − directly allocated expenses − allocated overhead. Service revenue split by accepted proposal lines; "Not attributed" when no catalog lines exist |

### Billing v2

| Metric | Definition |
|---|---|
| MRR | Sum over active service plans linked to a billing schedule of price × (weekly 52/12, monthly 1, quarterly 1/3). "Not available" with a reason when none is linked |
| Outstanding | Owed installments (not collected, not void) due now or earlier |
| Upcoming | Owed installments due in the next 30 days |
| Cash by month | Net collected cash for each of the last 6 local months |
| Expense totals | Sum of non-voided expenses by category (software, AI, infrastructure, team, contractor, advertising) and allocation |
| Estimated margin (pricing) | Approved minimum price − direct cost estimate, and that ÷ price. Price changes are new catalog versions (D-28) and apply to future proposals only; existing proposals and installments keep their own amounts |
| Forecast projected in | Open installments by due month (past 3, current, next 5 months) |
| Forecast actual in / out | Ledger collections and recorded expenses by month |
| Projected out | Recurring expenses (monthly, yearly) carried forward |
| Scenarios | All paid on time; historical (180-day collection rate applied, "Not available" without history); no overdue collected. Starting balance is "Not available" (no bank feed) |

## Change log

| Version | Change |
|---|---|
| 2026-12-01.1 | Initial definitions. |
| 2026-12-11.1 | Added Analytics v2 (Made by Marq calls funnel, growth score, AI workforce, profitability) and Billing v2 (MRR, outstanding, expenses, pricing margins, forecast) definitions. Older lifecycle metrics unchanged. |
| 2026-12-11.2 | Added speed to lead (median, 90th percentile and within-5-minutes share of time from lead creation to first recorded contact attempt, per channel). No earlier definition changed; the version moves for every v2 response. |
