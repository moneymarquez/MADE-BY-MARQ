# 05. Data model and migration plan

**Baseline:** migrations `0001`–`0008` in `ops/db/migrations/` at `MADE-BY-MARQ@bbb60aa` (inventory: [01 §1](01-current-state-audit.md)).

The numbers below are **proposed**. The final number is assigned when the migration is built, in build order.

**Rules for every migration:**
- **Down file:** each migration ships with one.
- **Checksums:** the advisory-lock and checksum runner applies (`server/ops/db.ts`).
- **Additive first:** nullable columns or columns with defaults, then a backfill, then constraints.
- **Locking:** no destructive change and no long table locks. These tables are small, but we keep the habit.
- **Tests:**
  - `tests/ops/migrations.test.ts` runs up → down → up.
  - `backup.test.ts` still passes.
- **Isolation:** no data is copied from EcoDeMarq, and no shared database is used.

| ID | Purpose | Change (summary) | Backfill | Unblocks | Depends on |
|---|---|---|---|---|---|
| **M-0009 pay links** | Stable, revocable, per-installment pay links (#14) | `ops.pay_links`: `id`, `organization_id`, `installment_id`, `token_hash bytea unique`, `issued_at`, `expires_at`, `revoked_at`, `revoked_reason`, `last_opened_at`, `livemode`. Partial unique index: one active link per installment. `billing_installments.checkout_url_expires_at`. | none | DEV-010 | none |
| **M-0010 deal fields** | Pipedrive-style value and forecast | `engagements`: `value_minor bigint`, `value_currency char(3)`, `value_basis text check (proposal_accepted, proposal_latest_approved, manual_estimate)`, `expected_close_on date`, `lost_reason_code text`. New `stage_probabilities` table (version, stage, probability 0–100, approved_by, approved_at). | Set value from the accepted or latest approved proposal version | DEV-031, DEV-032 | D-14 for probabilities only |
| **M-0011 people and labels** | Avatars and labels | `memberships.avatar_path text`; `contacts.avatar_path text`; `labels` (org, name, color token) and `engagement_labels` | none | DEV-031 | none |
| **M-0012 intake** | Quiz, WhatsApp channel, phone consent | `leads.source` CHECK adds `website_quiz`. `consents.channel` CHECK adds `whatsapp`. `consents.phone_e164 text`, `consents.text_version text`, `consents.evidence jsonb` (page, IP hash, user agent). Unique on the active consent per (org, channel, phone or email). `intake_sessions` (id, started_at, completed_at, answers jsonb, quiz_version, segment, bottleneck, lead_id, utm jsonb). `deliveries.channel` CHECK adds `whatsapp`. | none | #19, #21 | D-16 for the quiz copy only |
| **M-0013 messaging** | WhatsApp threads and the 24-hour window | `message_threads` (lead_id/client_id, channel, provider, external_contact_hash, window_expires_at, state). `inbound_messages` (thread, provider_message_id unique, received_at, body_redacted, intent). `message_templates` (name, category, language, provider_status, approved_by_owner_at). | none | #21, #22 | D-10 |
| **M-0014 scheduling** | Holds and calendar sync | `slot_holds` (owner membership, start/end UTC, lead_id, expires_at, status held/booked/released/invalid; an exclusion constraint on overlapping held or booked rows). `calendar_sync` (calendar id, channel id, resource id, expiration, sync_token). `appointments.provider_event_id`, `conference_status`. Add `google` to `appointments.provider`. | none | #20 | D-09 |
| **M-0015 qualification** | The state machine | `lead_qualification` (lead_id, state: invited, qualifying, offering, booked, handed_off, stalled, opted_out; version; last_transition_at; mode approve/auto) | none | #22 | M-0012, M-0013, M-0014 |
| **M-0016 discovery and briefings** | Steps 8 and 10 of the intake journey | `discovery_drafts` (engagement, fields jsonb, source run, status draft/approved). `briefings` (appointment, body, status, sent_at). | none | DEV-055 | none |
| **M-0017 agent usage** | Budget enforcement | `agent_usage` (run_id, provider, model, input/cache/output tokens, cost_micros, price_table_version, created_at). `model_price_tables` (version, model, prices). `agent_identities.model_config jsonb`, `monthly_budget_micros`. | none | DEV-070 | D-13 |
| **M-0018 KPIs and reports** | The project scaling hub | `kpi_definitions` (key, label, unit, lower_is_better). `kpi_targets` (project, key, baseline, target, set_by). `kpi_snapshots` (project, key, value, captured_on, source, entered_by). `client_reports` (project, period, body jsonb, status, approved_by, released_at). | none | DEV-060, DEV-061 | none |
| **M-0019 onboarding requirements** | Owner-editable readiness | `onboarding_requirements` (org, key, label, required, sort, active) seeded with the five current items | Map the current items | DEV-050 | none |
| **M-0020 billing extensions** | Disputes, partial refunds, reconciliation | `ledger_entries`: allow `dispute_hold` and `dispute_reversal` kinds. `billing_installments.refunded_minor`. `reconciliation_items` (provider object, expected, observed, status, resolved_by). | none | DEV-013 | none |
| **M-0021 RLS (later)** | Defense in depth | Enable RLS on tenant tables with a per-request `app.organization_id` setting | none | Second organization | R-09 |

## Key invariants (each one gets a test)

1. **Engagement value** comes from the accepted proposal when one exists. A manual estimate is allowed only before then, and the basis is always shown.
2. **Pay links** never contain amounts. The server derives everything from the installment. Rotating a link revokes the previous one.
3. **Payment status** changes only from a verified webhook. `livemode` stays immutable (the existing trigger).
4. **WhatsApp consent** is phone-keyed, evidence-bearing and versioned. An opt-out always wins over an older consent.
5. **Slot holds** cannot overlap. The database rejects it; it is not only an application check.
6. **Agent usage** is written for every model call, including failures. The budget check reads month-to-date usage plus the worst-case cost of the call before sending it.
7. **KPI values** carry a source and a capture date. A missing baseline is shown as "No baseline yet", never as zero.

## Data migration from existing sources

- **Legacy website leads and audits:**
  - Brought in once through the existing `readLegacyWebsite` import with dry run, apply and rollback (OT-DATA-01).
  - Source stays `website_audit` or `website_booking`.
  - Nothing is discarded. Raw answers stay in `submitted_snapshot`.
- **EcoDeMarq:** nothing is copied. Concepts are ported in code with provenance noted in `docs/crm/PROVENANCE.md`.
- **Mastermind:** nothing is copied. It is a UX reference only.
