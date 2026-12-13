set search_path = ops;
-- Issue #76 (folds in #75): Outreach & Intelligent Lead Acquisition.
--
-- - lie_campaigns.mode gains 'quick_wins': sole-proprietor visual and trade
--   businesses with a confirmed missing or broken website, or no way to
--   book online.
-- - lie_runs.source_kind gains 'gmaps' (an extract pulled from the
--   self-hosted google-maps-scraper worker).
-- - lie_evidence records deterministic checks with an explicit state
--   (confirmed, observed, unknown, unavailable, not_applicable) and the gated
--   browser audit (lighthouse, screenshot). A failed fetch is never a
--   'confirmed' missing site.
-- - lie_opportunities gains an approval state that is separate from its
--   calling status, queue membership and outcomes: new leads from Find
--   Leads wait in Pending Approval; approving does not add a lead to a
--   dialing session. Rows that existed before this migration were already
--   callable, so they are backfilled as approved.
--
-- - lie_extract_pulls (#75): owner/manager pulls of a fresh extract from
--   OpenStreetMap (Overpass) or the self-hosted Google Maps scraper worker,
--   written as NDJSON into LIE_EXTRACT_DIR. Each pull is one outbox job.
--
-- Rollback: 0048_lead_approvals_quick_wins.down.sql. It refuses while a
-- quick_wins campaign, a gmaps run or a check/lighthouse/screenshot
-- evidence row exists (export or remove them first); approval columns are
-- dropped, which loses approval history (recorded in the audit log too).

alter table lie_campaigns drop constraint lie_campaigns_mode_check;
alter table lie_campaigns add constraint lie_campaigns_mode_check
  check (mode in ('free_scrape', 'high_demand', 'growth_signals', 'quick_wins'));

alter table lie_runs drop constraint lie_runs_source_kind_check;
alter table lie_runs add constraint lie_runs_source_kind_check
  check (source_kind in ('overture', 'osm', 'gmaps', 'manual', 'fixture'));

alter table lie_evidence drop constraint lie_evidence_kind_check;
alter table lie_evidence add constraint lie_evidence_kind_check
  check (kind in ('website', 'profile', 'listing', 'signal', 'owner', 'check', 'lighthouse', 'screenshot'));
alter table lie_evidence
  add column check_key text check (check_key is null or check_key ~ '^[a-z][a-z0-9_]{1,40}$'),
  add column state text check (state in ('confirmed', 'observed', 'unknown', 'unavailable', 'not_applicable')),
  add column detail jsonb not null default '{}'::jsonb;
alter table lie_evidence add constraint lie_evidence_check_state
  check (kind <> 'check' or (check_key is not null and state is not null));
create index lie_evidence_checks on lie_evidence (business_id, check_key, checked_at desc) where kind = 'check';

alter table lie_opportunities
  add column approval_status text not null default 'approved'
    check (approval_status in ('pending_approval', 'approved', 'rejected')),
  add column approval_reason text
    check (approval_reason in ('has_good_website', 'not_independent', 'wrong_industry', 'outside_territory', 'closed_or_unreachable', 'duplicate', 'weak_evidence', 'do_not_contact', 'other')),
  add column approval_note text check (length(approval_note) <= 500),
  add column approval_by uuid,
  add column approval_at timestamptz,
  add constraint lie_opportunities_rejection_reason check (approval_status <> 'rejected' or approval_reason is not null);
-- Existing rows keep 'approved' (they were already callable); new rows wait.
alter table lie_opportunities alter column approval_status set default 'pending_approval';
create index lie_opportunities_approval on lie_opportunities (organization_id, approval_status, created_at);

create table lie_extract_pulls (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  source text not null check (source in ('osm', 'gmaps')),
  params jsonb not null,           -- {state, city|null, radius|null, industries[]}
  status text not null default 'queued' check (status in ('queued', 'running', 'completed', 'failed')),
  external_job_id text,            -- the scraper worker's job id (gmaps)
  file text check (file ~ '^[a-z0-9][a-z0-9._-]{0,80}\.ndjson$'),
  records integer, with_phone integer, with_website integer,
  mirror text,                     -- the Overpass mirror that answered
  error text check (length(error) <= 500),
  requested_by uuid not null,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (organization_id, id)
);
create index lie_extract_pulls_org on lie_extract_pulls (organization_id, created_at desc);
