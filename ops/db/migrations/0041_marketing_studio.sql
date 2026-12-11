-- 0041 Marketing Studio (master brief §7 Marketing Studio, §4 MB-4.4 app side; run 2 WS-F).
--
-- Per client project: a versioned marketing strategy (owner/manager
-- approval), campaigns with owner-entered estimate assumptions and a
-- launch request that is an owner approval with a spend cap, creatives
-- with versions/rationale/approval, an organic content calendar (draft →
-- approved, never published) and the underperformance monitor's attention
-- items and proposed tests (drafts, never executed).
--
-- Nothing here launches, spends or publishes: an approved launch only
-- records the owner's authorization and spend cap. Readiness and metrics
-- are computed from rows, never stored.
--
-- approvals.kind gains 'marketing_launch'. The kind list is extended in
-- place (whatever kinds other migrations added are kept) so parallel
-- workstreams that add kinds the same way do not overwrite each other.
set search_path = ops;

create table marketing_strategies (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  version integer not null check (version >= 1),
  status text not null default 'draft' check (status in ('draft', 'submitted', 'approved', 'rejected', 'superseded')),
  objectives jsonb not null default '[]' check (jsonb_typeof(objectives) = 'array'),
  audiences jsonb not null default '[]' check (jsonb_typeof(audiences) = 'array'),
  motivations jsonb not null default '[]' check (jsonb_typeof(motivations) = 'array'),
  offers jsonb not null default '[]' check (jsonb_typeof(offers) = 'array'),
  destination_url text check (destination_url is null or (destination_url ~ '^https://' and length(destination_url) <= 500)),
  destination_note text check (destination_note is null or length(destination_note) <= 500),
  hypotheses jsonb not null default '[]' check (jsonb_typeof(hypotheses) = 'array'),
  target_cpl_minor bigint check (target_cpl_minor is null or (target_cpl_minor > 0 and target_cpl_minor <= 100000000)),
  change_summary text not null check (length(btrim(change_summary)) between 1 and 300),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  submitted_at timestamptz,
  decided_by uuid,
  decided_at timestamptz,
  decision_note text check (decision_note is null or length(decision_note) <= 2000),
  unique (organization_id, id),
  unique (organization_id, project_id, version),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  foreign key (organization_id, decided_by) references memberships (organization_id, id)
);
-- At most one approved strategy per project at a time.
create unique index marketing_strategies_one_approved on marketing_strategies (organization_id, project_id) where status = 'approved';

create table marketing_campaigns (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  name text not null check (length(btrim(name)) between 1 and 160),
  platform text not null check (platform in ('meta', 'google', 'tiktok', 'organic')),
  objective text not null check (objective in ('awareness', 'traffic', 'leads', 'sales', 'engagement')),
  formats text[] not null default '{}' check (formats <@ array['feed', 'stories', 'reels', 'landing', 'organic']::text[]),
  budget_type text check (budget_type is null or budget_type in ('daily', 'lifetime')),
  budget_minor bigint check (budget_minor is null or (budget_minor > 0 and budget_minor <= 10000000000)),
  start_on date,
  end_on date,
  -- Owner-entered estimate assumptions (never measured values).
  assumed_cpc_minor bigint check (assumed_cpc_minor is null or (assumed_cpc_minor > 0 and assumed_cpc_minor <= 1000000)),
  assumed_ctr_bp integer check (assumed_ctr_bp is null or (assumed_ctr_bp > 0 and assumed_ctr_bp <= 10000)),
  assumed_conv_bp integer check (assumed_conv_bp is null or (assumed_conv_bp > 0 and assumed_conv_bp <= 10000)),
  assumptions_note text check (assumptions_note is null or length(assumptions_note) <= 1000),
  status text not null default 'draft' check (status in ('draft', 'launch_requested', 'approved_not_launched', 'archived')),
  requested_cap_minor bigint check (requested_cap_minor is null or requested_cap_minor >= 0),
  -- The owner's authorization (set only by an approved marketing_launch).
  authorized_cap_minor bigint check (authorized_cap_minor is null or authorized_cap_minor >= 0),
  authorized_hash text,
  authorized_by uuid,
  authorized_at timestamptz,
  launch_approval_id uuid,
  last_decision text check (last_decision is null or length(last_decision) <= 2000),
  version integer not null default 1 check (version >= 1),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  check (end_on is null or start_on is null or end_on >= start_on),
  check ((budget_type is null) = (budget_minor is null)),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  foreign key (organization_id, authorized_by) references memberships (organization_id, id),
  foreign key (organization_id, launch_approval_id) references approvals (organization_id, id)
);
create index marketing_campaigns_project on marketing_campaigns (organization_id, project_id);

create table marketing_creatives (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  campaign_id uuid,
  title text not null check (length(btrim(title)) between 1 and 160),
  format text not null check (format in ('feed', 'stories', 'reels', 'landing', 'organic')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, campaign_id) references marketing_campaigns (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id)
);
create index marketing_creatives_project on marketing_creatives (organization_id, project_id);

create table marketing_creative_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  creative_id uuid not null,
  version integer not null check (version >= 1),
  headline text not null check (length(btrim(headline)) between 1 and 200),
  body text not null default '' check (length(body) <= 4000),
  call_to_action text check (call_to_action is null or length(call_to_action) <= 80),
  rationale text not null check (length(btrim(rationale)) between 1 and 2000),
  -- Optional link to a Design Studio document (no dependency on it).
  design_ref text check (design_ref is null or length(design_ref) <= 120),
  preview_url text check (preview_url is null or (preview_url ~ '^https://' and length(preview_url) <= 500)),
  status text not null default 'in_review' check (status in ('in_review', 'approved', 'changes_requested', 'superseded')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  decided_by uuid,
  decided_at timestamptz,
  decision_note text check (decision_note is null or length(decision_note) <= 2000),
  unique (organization_id, id),
  unique (creative_id, version),
  foreign key (organization_id, creative_id) references marketing_creatives (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  foreign key (organization_id, decided_by) references memberships (organization_id, id)
);

create table marketing_posts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  campaign_id uuid,
  channel text not null check (channel in ('instagram', 'facebook', 'linkedin', 'tiktok', 'google_business', 'other')),
  format text not null check (format in ('feed', 'stories', 'reels', 'organic')),
  scheduled_for timestamptz not null,
  caption text not null check (length(btrim(caption)) between 1 and 2200),
  status text not null default 'draft' check (status in ('draft', 'approved')),
  approved_by uuid,
  approved_at timestamptz,
  version integer not null default 1 check (version >= 1),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, campaign_id) references marketing_campaigns (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  foreign key (organization_id, approved_by) references memberships (organization_id, id)
);
create index marketing_posts_when on marketing_posts (organization_id, project_id, scheduled_for);

-- The underperformance monitor's findings (deterministic rules over
-- recorded data). One open item per rule, project and period.
create table marketing_attention (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  campaign_id uuid,
  rule text not null check (rule in ('cpl_over_target', 'spend_no_leads', 'spend_not_measured', 'no_target_cpl')),
  title text not null check (length(title) between 1 and 200),
  detail text not null check (length(detail) between 1 and 2000),
  evidence jsonb not null default '{}',
  dedupe_key text not null,
  status text not null default 'open' check (status in ('open', 'dismissed')),
  created_at timestamptz not null default now(),
  closed_by uuid,
  closed_at timestamptz,
  unique (organization_id, id),
  unique (organization_id, dedupe_key),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, campaign_id) references marketing_campaigns (organization_id, id),
  foreign key (organization_id, closed_by) references memberships (organization_id, id)
);

-- Proposed tests. Always drafts; a person accepts or discards one. Nothing
-- runs a test: running it is a new campaign/creative and its own approval.
create table marketing_tests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  campaign_id uuid,
  attention_id uuid,
  hypothesis text not null check (length(btrim(hypothesis)) between 1 and 1000),
  change text not null check (length(btrim(change)) between 1 and 1000),
  success_metric text not null check (length(btrim(success_metric)) between 1 and 300),
  status text not null default 'draft' check (status in ('draft', 'accepted', 'discarded')),
  proposed_by text not null check (proposed_by in ('monitor', 'person')),
  created_by uuid,
  created_at timestamptz not null default now(),
  decided_by uuid,
  decided_at timestamptz,
  unique (organization_id, id),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, campaign_id) references marketing_campaigns (organization_id, id),
  foreign key (organization_id, attention_id) references marketing_attention (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  foreign key (organization_id, decided_by) references memberships (organization_id, id)
);
create unique index marketing_tests_one_per_attention on marketing_tests (organization_id, attention_id) where attention_id is not null;

-- approvals.kind += 'marketing_launch' (in place; keeps every other kind).
do $$
declare def text;
begin
  select pg_get_constraintdef(oid) into def from pg_constraint where conname = 'approvals_kind_check' and conrelid = 'ops.approvals'::regclass;
  if def is null or position('''marketing_launch''' in def) > 0 then return; end if;
  if position('::text])' in def) = 0 then raise exception 'unexpected approvals_kind_check definition: %', def; end if;
  def := replace(def, '::text])', '::text, ''marketing_launch''::text])');
  execute 'alter table ops.approvals drop constraint approvals_kind_check';
  execute 'alter table ops.approvals add constraint approvals_kind_check ' || def;
end $$;
