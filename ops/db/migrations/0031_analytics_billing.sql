-- 0031 Analytics and Billing (master brief Dec 11, §11 and §12; workstream W3).
--
-- - expenses: the owner's own bookkeeping entries (software, AI,
--   infrastructure, team, contractor, advertising). Amounts are integer
--   minor units typed by the owner in the ops app. An expense is an internal
--   record, never a payment: nothing here reaches Stripe. Rows are never
--   deleted; a mistaken row is voided with a reason (audited). Client ad
--   funds (money held to spend on a client's own ads) are flagged and kept
--   out of revenue, expenses and profit.
-- - growth_scopes / growth_metrics / growth_readings: the evidence behind
--   each client's growth score (0-100). A metric has a baseline, a target
--   and a source; readings are dated values with evidence. Readings are
--   append-only. A dimension a client did not buy is switched off in its
--   scope and excluded from the score.
-- Additive only. No existing table changes; no existing data is migrated.
set search_path = ops;

create table expenses (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  category text not null check (category in ('software', 'ai', 'infrastructure', 'team', 'contractor', 'advertising')),
  description text not null check (length(btrim(description)) between 1 and 300),
  vendor text check (vendor is null or length(btrim(vendor)) between 1 and 200),
  amount_minor bigint not null check (amount_minor > 0 and amount_minor <= 100000000000),
  currency text not null default 'usd' check (currency = 'usd'),
  incurred_on date not null,
  -- Only used to project future months in the forecast. Actuals count each
  -- row once, on its own date (the owner records each bill).
  recurrence text not null default 'none' check (recurrence in ('none', 'monthly', 'yearly')),
  -- Where the cost belongs for contribution margins (overhead is allocated
  -- by revenue share; see docs/crm/metric-dictionary.md).
  allocation text not null default 'overhead' check (allocation in ('overhead', 'acquisition', 'client', 'service')),
  client_id uuid,
  service_code text check (service_code is null or service_code ~ '^[A-Z][A-Z0-9]{0,15}(-[A-Z0-9]{1,16}){0,3}$'),
  channel text check (channel is null or channel ~ '^[a-z][a-z0-9_]{0,40}$'),
  client_ad_funds boolean not null default false,
  note text check (note is null or length(note) <= 2000),
  voided_at timestamptz,
  voided_by uuid,
  void_reason text,
  version integer not null default 1,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_by uuid,
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, client_id) references clients (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  check ((allocation = 'client') = (client_id is not null)),
  check ((allocation = 'service') = (service_code is not null)),
  check (not client_ad_funds or allocation = 'client'),
  check ((voided_at is null) = (void_reason is null))
);
create index expenses_period on expenses (organization_id, incurred_on) where voided_at is null;

create table growth_scopes (
  organization_id uuid not null,
  client_id uuid not null,
  dimension text not null check (dimension in ('acquisition', 'revenue_conversion', 'website_ux', 'marketing_search', 'operations')),
  applicable boolean not null,
  reason text check (reason is null or length(reason) <= 500),
  updated_by uuid not null,
  updated_at timestamptz not null default now(),
  primary key (organization_id, client_id, dimension),
  foreign key (organization_id, client_id) references clients (organization_id, id)
);

create table growth_metrics (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  dimension text not null check (dimension in ('acquisition', 'revenue_conversion', 'website_ux', 'marketing_search', 'operations')),
  label text not null check (length(btrim(label)) between 1 and 120),
  unit text not null check (length(btrim(unit)) between 1 and 40),
  baseline_value numeric not null,
  baseline_on date not null,
  target_value numeric not null,
  target_on date,
  source text not null check (length(btrim(source)) between 1 and 300),
  archived_at timestamptz,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, client_id) references clients (organization_id, id),
  check (target_value <> baseline_value)
);
create index growth_metrics_client on growth_metrics (organization_id, client_id) where archived_at is null;

create table growth_readings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  metric_id uuid not null,
  value numeric not null,
  measured_on date not null,
  evidence text not null check (length(btrim(evidence)) between 1 and 1000),
  recorded_by uuid not null,
  created_at timestamptz not null default now(),
  unique (metric_id, measured_on),
  foreign key (organization_id, metric_id) references growth_metrics (organization_id, id)
);

create function growth_readings_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'growth_readings is append-only (% refused)', tg_op using errcode = 'insufficient_privilege';
end $$;
create trigger growth_readings_append_only before update or delete on growth_readings
  for each row execute function growth_readings_append_only();
