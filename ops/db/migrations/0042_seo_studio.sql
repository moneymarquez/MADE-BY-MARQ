-- 0042 SEO Studio tools (master brief §7 SEO Studio; MB-7.5 SEO; run 2 WS G).
--
-- - seo_sites: the client's own site(s) (role 'client') and recorded
--   competitors (role 'competitor') of one project.
-- - seo_profiles: the business facts the listings are checked against
--   (name, address, phone, categories), entered by a person with a source.
-- - seo_audit_runs: one site audit by a provider (fixture for reserved test
--   hosts; PageSpeed Insights only behind OPS_FLAG_SEO_PAGESPEED and a key).
--   `method_key` says how it was measured; before/after comparisons are made
--   only between runs with the same method_key. A run that could not
--   measure is stored as not_measured with the reason, never as a score.
-- - seo_issues: one row per (site, finding fingerprint). Resolved only when
--   a later audit of the same site no longer finds it (verified, never
--   ticked by hand). Reopened when it comes back.
-- - seo_keywords: tracked keywords with intent and page mapping. Volume and
--   rank are never stored here: they are seo_observations.
-- - seo_observations: append-only measured values (volume, rank, geo rank,
--   search/analytics/listing performance, index coverage) with source, date
--   and provider mode, or a person's entry with its source.
-- - seo_listings: recorded business listings (NAP, categories, photo and
--   review counts) with their source.
-- - seo_page_drafts: proposed title/meta edits; owner or manager approves.
--   Nothing is published from here.
-- - seo_monitors / seo_monitor_runs: deterministic monitoring jobs (one run
--   per monitor per due slot) and their outcomes.
-- - seo_attention: items created from regressions and monitor results.
-- Additive only. No existing table changes.
set search_path = ops;

create table seo_sites (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  role text not null check (role in ('client', 'competitor')),
  url text not null check (url ~ '^https?://[^\s/]+(/[^\s]*)?$' and length(url) <= 500),
  name text not null check (length(btrim(name)) between 1 and 200),
  note text check (note is null or length(note) <= 2000),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, project_id, id),
  unique (organization_id, project_id, role, url),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id)
);

create table seo_profiles (
  organization_id uuid not null,
  project_id uuid not null,
  client_id uuid not null,
  business_name text check (business_name is null or length(business_name) <= 200),
  address text check (address is null or length(address) <= 400),
  phone text check (phone is null or length(phone) <= 40),
  primary_category text check (primary_category is null or length(primary_category) <= 120),
  categories text[] not null default '{}' check (cardinality(categories) <= 20),
  source text not null check (length(btrim(source)) between 1 and 300),
  version integer not null default 1 check (version >= 1),
  updated_by uuid not null,
  updated_at timestamptz not null default now(),
  primary key (organization_id, project_id),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, updated_by) references memberships (organization_id, id)
);

create table seo_audit_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  provider text not null check (provider in ('fixture', 'pagespeed', 'none')),
  method_key text not null check (length(method_key) between 1 and 200),
  strategy text not null check (strategy in ('mobile', 'desktop')),
  status text not null check (status in ('completed', 'not_measured', 'failed')),
  reason text check (reason is null or length(reason) <= 2000),
  score integer check (score is null or score between 0 and 100),
  deductions jsonb not null default '[]' check (jsonb_typeof(deductions) = 'array'),
  findings jsonb not null default '[]' check (jsonb_typeof(findings) = 'array'),
  pages jsonb not null default '[]' check (jsonb_typeof(pages) = 'array'),
  trigger text not null check (trigger in ('manual', 'monitor')),
  monitor_id uuid,
  idempotency_key text not null check (length(idempotency_key) between 1 and 200),
  started_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, idempotency_key),
  check (status = 'completed' or score is null),
  foreign key (organization_id, project_id, site_id) references seo_sites (organization_id, project_id, id),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, started_by) references memberships (organization_id, id)
);
create index seo_audit_runs_site on seo_audit_runs (organization_id, site_id, created_at desc);

create table seo_issues (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  fingerprint text not null check (length(fingerprint) between 1 and 600),
  rule text not null check (rule ~ '^[a-z][a-z0-9_]{1,60}$'),
  category text not null check (category in ('performance', 'indexing', 'links', 'content', 'meta', 'security')),
  severity text not null check (severity in ('critical', 'high', 'medium', 'low')),
  title text not null check (length(title) between 1 and 300),
  url text not null check (length(url) <= 1000),
  evidence jsonb not null check (jsonb_typeof(evidence) = 'object'),
  fix text not null,
  success_metric text not null,
  guide jsonb not null default '[]' check (jsonb_typeof(guide) = 'array'),
  status text not null default 'open' check (status in ('open', 'resolved')),
  first_run_id uuid not null,
  last_run_id uuid not null,
  resolved_run_id uuid,
  resolved_at timestamptz,
  reopened_count integer not null default 0 check (reopened_count >= 0),
  task_id uuid,
  delegated_by uuid,
  delegated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, site_id, fingerprint),
  check ((status = 'resolved') = (resolved_run_id is not null)),
  foreign key (organization_id, project_id, site_id) references seo_sites (organization_id, project_id, id),
  foreign key (organization_id, first_run_id) references seo_audit_runs (organization_id, id),
  foreign key (organization_id, last_run_id) references seo_audit_runs (organization_id, id),
  foreign key (organization_id, resolved_run_id) references seo_audit_runs (organization_id, id),
  foreign key (organization_id, project_id, task_id) references tasks (organization_id, project_id, id),
  foreign key (organization_id, delegated_by) references memberships (organization_id, id)
);
create index seo_issues_project on seo_issues (organization_id, project_id, status);

create table seo_keywords (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  keyword text not null check (length(btrim(keyword)) between 1 and 200),
  intent text not null check (intent in ('informational', 'commercial', 'transactional', 'navigational', 'local')),
  location text check (location is null or length(location) between 1 and 200),
  target_url text check (target_url is null or (target_url ~ '^https?://' and length(target_url) <= 1000)),
  note text check (note is null or length(note) <= 2000),
  version integer not null default 1 check (version >= 1),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, project_id, id),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id)
);
create unique index seo_keywords_one on seo_keywords (organization_id, project_id, lower(keyword), coalesce(lower(location), ''));

create table seo_listings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  platform text not null check (length(btrim(platform)) between 1 and 80),
  url text check (url is null or (url ~ '^https?://' and length(url) <= 1000)),
  name text check (name is null or length(name) <= 200),
  address text check (address is null or length(address) <= 400),
  phone text check (phone is null or length(phone) <= 40),
  categories text[] not null default '{}' check (cardinality(categories) <= 20),
  photos_count integer check (photos_count is null or photos_count >= 0),
  reviews_count integer check (reviews_count is null or reviews_count >= 0),
  rating numeric(2,1) check (rating is null or (rating >= 1 and rating <= 5)),
  source_kind text not null check (source_kind in ('provider', 'owner_entry')),
  source text not null check (length(btrim(source)) between 1 and 300),
  provider_mode text check (provider_mode is null or provider_mode in ('fixture', 'live')),
  external_ref text check (external_ref is null or length(external_ref) <= 300),
  observed_on date not null,
  version integer not null default 1 check (version >= 1),
  recorded_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, project_id, id),
  check (source_kind = 'owner_entry' or provider_mode is not null),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, recorded_by) references memberships (organization_id, id)
);
create unique index seo_listings_external on seo_listings (organization_id, project_id, external_ref) where external_ref is not null;

create table seo_observations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  kind text not null check (kind in ('keyword_volume', 'keyword_rank', 'geo_rank', 'search_performance', 'analytics_organic', 'listing_performance', 'index_coverage')),
  keyword_id uuid,
  site_id uuid,
  listing_id uuid,
  location text check (location is null or length(location) <= 200),
  period_start date,
  period_end date,
  observed_on date not null,
  value jsonb not null check (jsonb_typeof(value) = 'object'),
  source_kind text not null check (source_kind in ('provider', 'owner_entry')),
  source text not null check (length(btrim(source)) between 1 and 300),
  provider_mode text check (provider_mode is null or provider_mode in ('fixture', 'live')),
  recorded_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  check (source_kind = 'owner_entry' or provider_mode is not null),
  check (period_start is null or period_end is null or period_end >= period_start),
  check (kind not in ('keyword_volume', 'keyword_rank', 'geo_rank') or keyword_id is not null),
  check (kind <> 'geo_rank' or location is not null),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, project_id, keyword_id) references seo_keywords (organization_id, project_id, id) on delete cascade,
  foreign key (organization_id, project_id, site_id) references seo_sites (organization_id, project_id, id),
  foreign key (organization_id, project_id, listing_id) references seo_listings (organization_id, project_id, id),
  foreign key (organization_id, recorded_by) references memberships (organization_id, id)
);
create index seo_observations_project on seo_observations (organization_id, project_id, kind, observed_on desc);

-- Observations are a record of what was measured: never edited.
create function seo_observations_append_only() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'seo_observations are append-only' using errcode = '23514', constraint = 'seo_observations_append_only';
  end if;
  return old;
end $$;
create trigger seo_observations_no_update before update on seo_observations for each row execute function seo_observations_append_only();

create table seo_page_drafts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  page_url text not null check (page_url ~ '^https?://' and length(page_url) <= 1000),
  current_title text check (current_title is null or length(current_title) <= 1000),
  current_meta text check (current_meta is null or length(current_meta) <= 2000),
  current_source text check (current_source is null or length(current_source) <= 300),
  proposed_title text not null check (length(btrim(proposed_title)) between 1 and 300),
  proposed_meta text not null check (length(btrim(proposed_meta)) between 1 and 600),
  rationale text check (rationale is null or length(rationale) <= 2000),
  status text not null default 'draft' check (status in ('draft', 'submitted', 'approved', 'rejected', 'withdrawn')),
  version integer not null default 1 check (version >= 1),
  created_by uuid not null,
  submitted_at timestamptz,
  decided_by uuid,
  decided_at timestamptz,
  decision_note text check (decision_note is null or length(decision_note) <= 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  check ((status in ('approved', 'rejected')) = (decided_by is not null)),
  foreign key (organization_id, project_id, site_id) references seo_sites (organization_id, project_id, id),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  foreign key (organization_id, decided_by) references memberships (organization_id, id)
);

create table seo_monitors (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  site_id uuid not null,
  kind text not null check (kind in ('broken_links', 'indexing', 'performance', 'content_changes', 'rank')),
  cadence_hours integer not null check (cadence_hours in (24, 168)),
  enabled boolean not null default true,
  next_run_at timestamptz not null,
  last_run_at timestamptz,
  last_outcome text check (last_outcome is null or last_outcome in ('ran', 'not_allowed', 'failed')),
  last_detail text check (last_detail is null or length(last_detail) <= 2000),
  version integer not null default 1 check (version >= 1),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, site_id, kind),
  foreign key (organization_id, project_id, site_id) references seo_sites (organization_id, project_id, id),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id)
);
create index seo_monitors_due on seo_monitors (organization_id, next_run_at) where enabled;

alter table seo_audit_runs add foreign key (organization_id, monitor_id) references seo_monitors (organization_id, id);

create table seo_monitor_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  monitor_id uuid not null,
  slot timestamptz not null,
  outcome text not null check (outcome in ('ran', 'not_allowed', 'failed')),
  detail text check (detail is null or length(detail) <= 2000),
  audit_run_id uuid,
  attention_created integer not null default 0 check (attention_created >= 0),
  started_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, monitor_id, slot),
  foreign key (organization_id, monitor_id) references seo_monitors (organization_id, id) on delete cascade,
  foreign key (organization_id, audit_run_id) references seo_audit_runs (organization_id, id),
  foreign key (organization_id, started_by) references memberships (organization_id, id)
);

create table seo_attention (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  site_id uuid,
  kind text not null check (kind in ('regression', 'reopened_issue', 'new_issue', 'rank_drop', 'content_changed', 'monitor_not_allowed')),
  severity text not null check (severity in ('critical', 'high', 'medium', 'low')),
  title text not null check (length(title) between 1 and 300),
  detail jsonb not null default '{}' check (jsonb_typeof(detail) = 'object'),
  run_id uuid,
  issue_id uuid,
  monitor_id uuid,
  dedupe_key text not null check (length(dedupe_key) between 1 and 400),
  status text not null default 'open' check (status in ('open', 'dismissed')),
  closed_by uuid,
  closed_at timestamptz,
  close_note text check (close_note is null or length(close_note) <= 2000),
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, dedupe_key),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, project_id, site_id) references seo_sites (organization_id, project_id, id),
  foreign key (organization_id, run_id) references seo_audit_runs (organization_id, id),
  foreign key (organization_id, issue_id) references seo_issues (organization_id, id),
  foreign key (organization_id, monitor_id) references seo_monitors (organization_id, id) on delete cascade,
  foreign key (organization_id, closed_by) references memberships (organization_id, id)
);
create index seo_attention_open on seo_attention (organization_id, status, created_at desc);
