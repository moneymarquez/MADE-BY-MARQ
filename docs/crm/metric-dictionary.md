# Operations CRM — metric dictionary

**Version `2026-12-01.1`** (`METRICS_VERSION` in `server/ops/analytics.ts`; every Analytics response carries it). Change a definition only by bumping the version and noting the change below, so that reports from different versions are never compared silently.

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

## Change log

| Version | Change |
|---|---|
| 2026-12-01.1 | Initial definitions. |
