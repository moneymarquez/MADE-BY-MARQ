-- 0015 Diagnostics: business profile and universal business diagnostic v1
-- (DEV-125; plan M-116, the DEV-125 part only; question_modules is DEV-126).
--
-- - business_profiles: one versioned profile per client. Industry is free
--   text with no enum (any lawful business can be entered); NAICS is an
--   optional 2-6 digit code.
-- - diagnostics: one versioned, owner-approvable assessment per engagement,
--   bound to the profile version it was drafted from. Approval is hash-bound
--   through the existing approvals table (new kind `diagnostic`).
-- - diagnostic_findings / _recommendations / _roadmap_items: rows under a
--   diagnostic. The report is a view over these rows, never stored prose.
-- Additive only. Approving a diagnostic never moves the engagement stage.
set search_path = ops;

create table business_profiles (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  version integer not null check (version >= 1),
  business_name text not null check (length(btrim(business_name)) between 1 and 200),
  industry_text text not null check (length(btrim(industry_text)) between 1 and 300),
  naics_code text check (naics_code is null or naics_code ~ '^[0-9]{2,6}$'),
  business_model text,
  tags text[] not null default '{}',
  stage_situations text[] not null check (
    cardinality(stage_situations) >= 1
    and stage_situations <@ array['idea', 'early_launch', 'struggling', 'healthy_growth', 'overwhelmed', 'expansion']::text[]),
  geographies jsonb not null default '[]',
  customer_types jsonb not null default '[]',
  goals jsonb not null default '[]',
  constraints jsonb not null default '[]',
  size_band text check (size_band is null or size_band in ('pre_revenue', 'solo', 'small', 'mid', 'large')),
  source text not null default 'staff' check (source in ('intake', 'staff', 'import')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, client_id, version),
  foreign key (organization_id, client_id) references clients (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id)
);

create table diagnostics (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  engagement_id uuid not null,
  profile_version integer not null,
  version integer not null check (version >= 1),
  based_on_id uuid,
  status text not null default 'draft' check (status in ('draft', 'in_review', 'approved', 'superseded')),
  content_hash text not null,
  approved_by uuid,
  approved_at timestamptz,
  generated_by text not null default 'human' check (generated_by = 'human' or generated_by ~ '^agent:[0-9a-zA-Z:_-]{1,120}$'),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, engagement_id, version),
  foreign key (organization_id, client_id, engagement_id) references engagements (organization_id, client_id, id),
  foreign key (organization_id, client_id, profile_version) references business_profiles (organization_id, client_id, version),
  foreign key (organization_id, based_on_id) references diagnostics (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  foreign key (organization_id, approved_by) references memberships (organization_id, id),
  check (status <> 'approved' or (approved_at is not null and approved_by is not null))
);
create unique index diagnostics_one_approved on diagnostics (organization_id, engagement_id) where status = 'approved';
create unique index diagnostics_one_open on diagnostics (organization_id, engagement_id) where status in ('draft', 'in_review');

create table diagnostic_findings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  diagnostic_id uuid not null,
  dimension text not null check (dimension in (
    'identity_ownership', 'products_services', 'target_customers', 'market_demand', 'competition', 'branding',
    'web_presence', 'search', 'social', 'advertising', 'lead_generation', 'sales_conversion', 'retention',
    'reputation', 'pricing_profitability', 'payments_billing', 'fulfillment_ops', 'staffing_training', 'software',
    'automation_readiness', 'legal_industry_constraints', 'capacity', 'goals_opportunities')),
  kind text not null check (kind in ('strength', 'problem', 'opportunity', 'blocker', 'unknown', 'specialist_needed')),
  statement text not null check (length(btrim(statement)) between 1 and 2000),
  evidence_label text not null check (evidence_label in ('verified', 'assumption', 'research', 'hypothesis')),
  evidence jsonb not null default '{}',
  severity smallint not null default 2 check (severity between 1 and 3),
  confidence text not null default 'medium' check (confidence in ('low', 'medium', 'high')),
  root_cause_hypothesis text,
  not_applicable boolean not null default false,
  not_applicable_reason text,
  resolved_at timestamptz,
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, diagnostic_id) references diagnostics (organization_id, id),
  check (not not_applicable or length(btrim(coalesce(not_applicable_reason, ''))) >= 1),
  check (resolved_at is null or kind = 'blocker')
);
create index diagnostic_findings_diag on diagnostic_findings (diagnostic_id);

create table diagnostic_recommendations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  diagnostic_id uuid not null,
  finding_ids uuid[] not null default '{}',
  item_kind text not null default 'service' check (item_kind in ('service', 'automation')),
  item_code text check (item_code is null or length(item_code) between 1 and 120),
  title text not null check (length(btrim(title)) between 1 and 300),
  decision text not null check (decision in ('recommended', 'optional', 'excluded')),
  rationale text not null check (length(btrim(rationale)) between 1 and 4000),
  expected_impact text,
  effort_estimate text,
  cost_estimate_minor bigint check (cost_estimate_minor is null or cost_estimate_minor >= 0),
  human_added boolean not null default false,
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, diagnostic_id) references diagnostics (organization_id, id),
  check (human_added or cardinality(finding_ids) >= 1)
);
create index diagnostic_recommendations_diag on diagnostic_recommendations (diagnostic_id);

-- `window` is a reserved word in Postgres, so the column is window_days.
create table diagnostic_roadmap_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  diagnostic_id uuid not null,
  window_days integer not null check (window_days in (30, 60, 90)),
  title text not null check (length(btrim(title)) between 1 and 300),
  depends_on uuid[] not null default '{}',
  recommendation_id uuid,
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, diagnostic_id) references diagnostics (organization_id, id),
  foreign key (organization_id, recommendation_id) references diagnostic_recommendations (organization_id, id)
);
create index diagnostic_roadmap_items_diag on diagnostic_roadmap_items (diagnostic_id);

alter table approvals drop constraint approvals_kind_check;
alter table approvals add constraint approvals_kind_check check (kind in (
  'proposal', 'agreement_send', 'countersign', 'delivery_release', 'outreach_send', 'plan',
  'capability', 'import_apply', 'manual_onboarding', 'access_grant', 'questionnaire_send', 'document_send',
  'diagnostic'));
