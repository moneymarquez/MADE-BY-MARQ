-- Demand Opportunities (master brief §4): dated public events (for example
-- NOAA/NWS alerts) with affected counties and the trades they create demand
-- for. Filled only by an explicit refresh through a provider that is off by
-- default (OPS_LIE_DEMAND); never by a background job in this release.
create table lie_demand_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  provider text not null check (provider in ('fixture', 'noaa')),
  external_id text not null,
  event_type text not null,
  headline text not null,
  description text,
  source_url text not null,
  severity text,
  starts_at timestamptz,
  ends_at timestamptz,
  state text not null check (state ~ '^[A-Z]{2}$'),
  county_fips text[] not null default '{}',
  industries text[] not null default '{}',
  fetched_at timestamptz not null default now(),
  unique (organization_id, provider, external_id)
);
create index lie_demand_events_state on lie_demand_events (organization_id, state, ends_at);
