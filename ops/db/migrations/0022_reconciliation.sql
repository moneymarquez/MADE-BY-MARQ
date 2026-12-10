-- 0022 Reconciliation, disputes and partial refunds (DEV-013, FG-079).
--
-- - billing_installments.refunded_minor: the total refunded at Stripe as
--   the ledger reflects it. A partial refund keeps the installment `paid`;
--   a full refund makes it `refunded`. The status list is unchanged.
-- - billing_refunds: one row per Stripe refund (re_…), so refund.* and
--   charge.refunded events for the same refund are never counted twice.
-- - billing_disputes: one row per Stripe dispute (dp_…). A dispute writes a
--   ledger hold when it opens; when it closes the hold is released, and a
--   lost dispute adds the final debit. Inquiries (warning_*) move no money.
-- - ledger_entries gains the kinds `dispute_hold` and `dispute_release`
--   (`dispute` is the final debit of a lost dispute) and becomes
--   append-only, like audit_events (0006).
-- - reconciliation_runs / reconciliation_items: the owner-run (or
--   OPS_FLAG_RECONCILIATION job-run) comparison of Stripe objects with the
--   ledger, and the queue of mismatches the owner resolves with a note.
set search_path = ops;

alter table billing_installments
  add column refunded_minor bigint not null default 0 check (refunded_minor >= 0);

create table billing_refunds (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  installment_id uuid not null,
  external_id text not null,
  amount_minor bigint not null check (amount_minor >= 0),
  currency text not null check (currency ~ '^[a-z]{3}$'),
  livemode boolean not null,
  status text not null check (status in ('pending', 'succeeded', 'failed', 'canceled', 'requires_action')),
  counted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, external_id),
  foreign key (organization_id, installment_id) references billing_installments (organization_id, id)
);
create trigger billing_refunds_mode before update on billing_refunds
  for each row execute function forbid_livemode_change();

create table billing_disputes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  installment_id uuid not null,
  external_id text not null,
  amount_minor bigint not null check (amount_minor >= 0),
  currency text not null check (currency ~ '^[a-z]{3}$'),
  livemode boolean not null,
  inquiry boolean not null default false,
  status text not null check (status in ('open', 'won', 'lost')),
  provider_status text,
  reason text,
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  unique (organization_id, external_id),
  foreign key (organization_id, installment_id) references billing_installments (organization_id, id)
);
create trigger billing_disputes_mode before update on billing_disputes
  for each row execute function forbid_livemode_change();

alter table ledger_entries drop constraint ledger_entries_kind_check;
alter table ledger_entries add constraint ledger_entries_kind_check
  check (kind in ('payment', 'refund', 'dispute', 'dispute_hold', 'dispute_release', 'agent_cost', 'provider_fee'));

create function ledger_entries_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'ledger_entries is append-only (% refused)', tg_op using errcode = 'insufficient_privilege';
end $$;
create trigger ledger_entries_append_only
  before update or delete on ledger_entries
  for each row execute function ledger_entries_append_only();
create trigger ledger_entries_no_truncate
  before truncate on ledger_entries
  for each statement execute function ledger_entries_append_only();

create table reconciliation_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  trigger text not null check (trigger in ('owner', 'job')),
  requested_by uuid,
  period_from timestamptz not null,
  period_to timestamptz not null check (period_to > period_from),
  livemode boolean not null,
  status text not null default 'running' check (status in ('running', 'succeeded', 'failed')),
  provider_totals jsonb not null default '{}',
  ledger_totals jsonb not null default '{}',
  charges_seen integer not null default 0,
  items_opened integer not null default 0,
  error text,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (organization_id, id)
);
create index reconciliation_runs_recent on reconciliation_runs (organization_id, started_at desc);

create table reconciliation_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  run_id uuid,
  source text not null check (source in ('job', 'webhook')),
  kind text not null check (kind in (
    'unmatched_provider_charge', 'missing_at_provider', 'missing_ledger_payment', 'amount_mismatch',
    'refund_mismatch', 'unmatched_event', 'event_conflict')),
  dedupe_key text not null,
  installment_id uuid,
  provider_ref text,
  currency text check (currency is null or currency ~ '^[a-z]{3}$'),
  expected_minor bigint,
  actual_minor bigint,
  livemode boolean not null,
  detail jsonb not null default '{}',
  status text not null default 'open' check (status in ('open', 'resolved')),
  opened_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid,
  resolution_note text,
  unique (organization_id, id),
  foreign key (organization_id, run_id) references reconciliation_runs (organization_id, id),
  foreign key (organization_id, installment_id) references billing_installments (organization_id, id),
  check ((status = 'resolved') = (resolved_at is not null and resolved_by is not null and resolution_note is not null))
);
-- The same open mismatch is never queued twice; once resolved it can reopen.
create unique index reconciliation_items_one_open on reconciliation_items (organization_id, dedupe_key) where status = 'open';
create index reconciliation_items_queue on reconciliation_items (organization_id, status, opened_at desc);
