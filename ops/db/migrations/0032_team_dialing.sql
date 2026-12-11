-- W4 (§13): dialing permissions per team member, the human onboarding
-- pipeline (paperwork, profile, adaptive role assessment, owner review,
-- role training, welcome walkthrough) and the offboarding checklist of
-- external actions the app cannot perform itself.
--
-- Deny by default: a dialing policy grants nothing that is not switched on.
-- Owners and managers are not limited by this table (server/ops/dialing.ts);
-- staff without a row get the documented "basic calling" preset.

create table dialing_policies (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  membership_id uuid not null,
  -- Lead access scopes.
  scope_assigned_leads boolean not null default true,
  scope_neighborhoods boolean not null default false,
  scope_shared_pool boolean not null default false,
  daily_call_goal integer not null default 20 check (daily_call_goal between 0 and 500),
  -- Capabilities.
  cap_business_intelligence boolean not null default true,
  cap_client_showcase boolean not null default true,
  cap_approved_pitches boolean not null default true,
  cap_book_appointments boolean not null default true,
  cap_log_follow_ups boolean not null default true,
  cap_create_lead_searches boolean not null default false,
  cap_assign_leads boolean not null default false,
  cap_send_proposals boolean not null default false,
  cap_offer_discounts boolean not null default false,
  -- Whole percent; required (and > 0) whenever discounts are on.
  discount_limit_percent integer check (discount_limit_percent between 0 and 50),
  -- Scope filters: territories ("UT/Salt Lake County"), industries,
  -- campaign ids and client ids. Empty arrays mean "not restricted by this
  -- dimension" only for owner-set policies; see dialing.ts.
  territories text[] not null default '{}',
  industries text[] not null default '{}',
  campaign_ids uuid[] not null default '{}',
  client_ids uuid[] not null default '{}',
  version integer not null default 1,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (organization_id, membership_id),
  foreign key (organization_id, membership_id) references memberships (organization_id, id),
  check (not cap_offer_discounts or coalesce(discount_limit_percent, 0) > 0),
  check (cardinality(territories) <= 50 and cardinality(industries) <= 50 and cardinality(campaign_ids) <= 50 and cardinality(client_ids) <= 50)
);

-- One row per person going through human onboarding. The membership row
-- stays the source of truth for access (review_requested → active); this
-- row tracks the steps before and after the owner's decision.
create table team_onboarding (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  membership_id uuid not null,
  stage text not null default 'paperwork' check (stage in (
    'paperwork', 'profile', 'assessment', 'submitted', 'corrections', 'training', 'active', 'declined', 'offboarded')),
  track text check (track in ('sales', 'design', 'development', 'marketing', 'operations')),
  -- {preferredName, timezone, availability: {mon:[..]...}, hoursPerWeek, startDate}
  profile jsonb not null default '{}',
  -- answers keyed by question key (server/ops/team-onboarding.ts ASSESSMENT)
  assessment jsonb not null default '{}',
  submitted_at timestamptz,
  review_note text,
  decided_by uuid,
  decided_at timestamptz,
  training jsonb not null default '{}',
  training_completed_at timestamptz,
  welcome jsonb not null default '{}',
  activated_by uuid,
  activated_at timestamptz,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, membership_id),
  foreign key (organization_id, membership_id) references memberships (organization_id, id)
);

-- Paperwork. The document itself lives in self-hosted DocuSeal; this row
-- holds only the template name, a non-secret submission reference and the
-- verified status. Nothing here sends anything.
create table team_documents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  membership_id uuid not null,
  kind text not null check (kind in ('nda', 'contractor_agreement', 'employee_agreement', 'tax_form', 'other')),
  title text not null check (length(title) between 1 and 200),
  status text not null default 'required' check (status in ('required', 'prepared', 'signed', 'waived')),
  provider_ref text check (provider_ref is null or length(provider_ref) <= 200),
  note text,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, membership_id, kind, title),
  foreign key (organization_id, membership_id) references memberships (organization_id, id)
);

-- External steps after an access removal that only the owner can do in
-- other services (Google Workspace, GitHub, Dokploy, Stripe, DocuSeal,
-- WhatsApp, Google Calendar, shared credentials in the vault).
create table team_external_actions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  membership_id uuid not null,
  key text not null,
  title text not null,
  steps text not null,
  status text not null default 'pending' check (status in ('pending', 'done', 'not_applicable')),
  done_by uuid,
  done_at timestamptz,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, membership_id, key),
  foreign key (organization_id, membership_id) references memberships (organization_id, id)
);

-- The owner chooses the role track and the applicable paperwork when
-- inviting; both are copied to team_onboarding when the link is claimed.
alter table invitations add column track text check (track in ('sales', 'design', 'development', 'marketing', 'operations'));
alter table invitations add column paperwork text[] not null default '{}';
