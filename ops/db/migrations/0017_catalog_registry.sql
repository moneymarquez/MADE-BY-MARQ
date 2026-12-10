-- 0017 Service catalog, automation module registry, reusable integration
-- connectors, client module installations and the execution authorization
-- model (DEV-130 and DEV-160/161 schema parts; plan M-117 and M-121; the
-- autonomy foundation asked for on Dec 10). Numbered 0017 because 0016 is
-- reserved for question_modules (DEV-126) on a sibling branch.
--
-- Every table ships EMPTY. The owner supplies the real catalogs later; no
-- service, module, price, cost, hour or vendor capability is invented here.
--
-- - service_families: the catalog's families (owner-defined rows).
-- - catalog_items + catalog_item_versions: a stable code, and versioned,
--   owner-approvable content. Phase and complexity are separate columns
--   (D-27); proposal options are a third concept that does not live here.
--   Every version starts `draft` and is unusable in a proposal until the
--   owner approves that exact content hash (D-28).
-- - automation_modules + automation_module_versions: the same shape for
--   modules, plus capabilities, required connectors, setup checklist and an
--   (unapproved) run cost model.
-- - integration_connectors: ONE definition per provider/capability, reused
--   by every client. Secrets are never stored: only env-var NAMES.
-- - client_module_installations (+ installation_connectors, module_transitions):
--   per-client installs that reference a module version and connectors.
-- - execution_grants + execution_usage: what a trained agent (or a person)
--   may do, on which catalog items or modules, with which action classes,
--   within which budget and approval policy, until when.
-- Additive only, apart from the approvals kind check, which gains the new
-- kinds (and `question_module` from the sibling 0016).
set search_path = ops;

create table service_families (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  key text not null check (key ~ '^[a-z][a-z0-9_]{1,40}$'),
  title text not null check (length(btrim(title)) between 1 and 120),
  description text,
  sort integer not null default 0,
  active boolean not null default true,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, key),
  foreign key (organization_id, created_by) references memberships (organization_id, id)
);

-- A code is never deleted or reused: retiring sets active=false and
-- retired_at, and (organization_id, code) stays unique forever.
create table catalog_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  code text not null check (code ~ '^[A-Z][A-Z0-9]{0,15}(-[A-Z0-9]{1,16}){0,3}$'),
  name text not null check (length(btrim(name)) between 1 and 200),
  family_id uuid not null,
  -- The source catalog's service phase (free text until the owner's list
  -- arrives) and the complexity are two separate fields (D-27).
  phase text check (phase is null or length(btrim(phase)) between 1 and 80),
  complexity text check (complexity is null or complexity in ('basic', 'intermediate', 'advanced')),
  unit text check (unit is null or unit in ('flat', 'per_location', 'per_month', 'pct_ad_spend', 'hourly')),
  active boolean not null default true,
  retired_at timestamptz,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, code),
  foreign key (organization_id, family_id) references service_families (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  check (retired_at is null or not active)
);

create table catalog_item_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  item_id uuid not null,
  version integer not null check (version >= 1),
  status text not null default 'draft' check (status in ('draft', 'approved', 'retired')),
  description text,
  workflow jsonb not null default '[]' check (jsonb_typeof(workflow) = 'array'),
  tools text[] not null default '{}',
  inputs jsonb not null default '[]' check (jsonb_typeof(inputs) = 'array'),
  sop_refs text[] not null default '{}',
  agent_roles text[] not null default '{}',
  time_estimate_min_minutes integer check (time_estimate_min_minutes is null or time_estimate_min_minutes >= 0),
  time_estimate_max_minutes integer check (time_estimate_max_minutes is null or time_estimate_max_minutes >= 0),
  dependencies text[] not null default '{}',
  quality_standards jsonb not null default '[]' check (jsonb_typeof(quality_standards) = 'array'),
  acceptance_criteria jsonb not null default '[]' check (jsonb_typeof(acceptance_criteria) = 'array'),
  outcomes jsonb not null default '[]' check (jsonb_typeof(outcomes) = 'array'),
  price_min_minor bigint check (price_min_minor is null or price_min_minor >= 0),
  price_max_minor bigint check (price_max_minor is null or price_max_minor >= 0),
  currency text not null default 'usd' check (currency ~ '^[a-z]{3}$'),
  cost_estimate_minor bigint check (cost_estimate_minor is null or cost_estimate_minor >= 0),
  execution_modes text[] not null default '{owner_manual,human_delegate}' check (
    cardinality(execution_modes) >= 1
    and execution_modes <@ array['owner_manual', 'human_delegate', 'ai_agent']::text[]),
  content_hash text not null,
  approved_by uuid,
  approved_at timestamptz,
  source text not null default 'staff' check (source in ('owner_catalog', 'staff', 'import')),
  source_ref text check (source_ref is null or length(source_ref) between 1 and 300),
  import_batch_id uuid,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, item_id, version),
  foreign key (organization_id, item_id) references catalog_items (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  foreign key (organization_id, approved_by) references memberships (organization_id, id),
  foreign key (organization_id, import_batch_id) references import_batches (organization_id, id),
  check (time_estimate_min_minutes is null or time_estimate_max_minutes is null or time_estimate_min_minutes <= time_estimate_max_minutes),
  check (price_min_minor is null or price_max_minor is null or price_min_minor <= price_max_minor),
  check (status <> 'approved' or (approved_at is not null and approved_by is not null)),
  check (array_to_string(dependencies, ',') ~ '^([A-Z][A-Z0-9-]{0,63}(,|$))*$')
);
create unique index catalog_item_versions_one_approved on catalog_item_versions (organization_id, item_id) where status = 'approved';
create unique index catalog_item_versions_one_draft on catalog_item_versions (organization_id, item_id) where status = 'draft';

create table automation_modules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  code text not null check (code ~ '^[A-Z][A-Z0-9]{0,15}(-[A-Z0-9]{1,16}){0,3}$'),
  name text not null check (length(btrim(name)) between 1 and 200),
  -- Module families (spec 12 §4.1, the brief §6.1) are a separate list
  -- from service families; free key until the owner's list arrives.
  family_key text check (family_key is null or family_key ~ '^[a-z][a-z0-9_]{1,40}$'),
  -- `available` only with a reference to code that exists (DEV-160 Fail).
  implementation_status text not null default 'planned' check (implementation_status in ('planned', 'available')),
  code_ref text check (code_ref is null or length(code_ref) between 1 and 300),
  feature_flag text check (feature_flag is null or feature_flag ~ '^OPS_FLAG_[A-Z0-9_]{1,60}$'),
  active boolean not null default true,
  retired_at timestamptz,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, code),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  check (implementation_status <> 'available' or code_ref is not null),
  check (retired_at is null or not active)
);

create table automation_module_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  module_id uuid not null,
  version integer not null check (version >= 1),
  status text not null default 'draft' check (status in ('draft', 'approved', 'retired')),
  description text,
  capabilities text[] not null default '{}',
  required_connectors text[] not null default '{}',
  setup_checklist jsonb not null default '[]' check (jsonb_typeof(setup_checklist) = 'array'),
  workflow jsonb not null default '[]' check (jsonb_typeof(workflow) = 'array'),
  tools text[] not null default '{}',
  inputs jsonb not null default '[]' check (jsonb_typeof(inputs) = 'array'),
  sop_refs text[] not null default '{}',
  agent_roles text[] not null default '{}',
  time_estimate_min_minutes integer check (time_estimate_min_minutes is null or time_estimate_min_minutes >= 0),
  time_estimate_max_minutes integer check (time_estimate_max_minutes is null or time_estimate_max_minutes >= 0),
  dependencies text[] not null default '{}',
  quality_standards jsonb not null default '[]' check (jsonb_typeof(quality_standards) = 'array'),
  acceptance_criteria jsonb not null default '[]' check (jsonb_typeof(acceptance_criteria) = 'array'),
  outcomes jsonb not null default '[]' check (jsonb_typeof(outcomes) = 'array'),
  consent_requirements jsonb not null default '[]' check (jsonb_typeof(consent_requirements) = 'array'),
  test_scenarios jsonb not null default '[]' check (jsonb_typeof(test_scenarios) = 'array'),
  -- Setup/monthly/usage cost model. Unapproved until this version is approved.
  run_cost_model jsonb check (run_cost_model is null or jsonb_typeof(run_cost_model) = 'object'),
  currency text not null default 'usd' check (currency ~ '^[a-z]{3}$'),
  execution_modes text[] not null default '{owner_manual,human_delegate}' check (
    cardinality(execution_modes) >= 1
    and execution_modes <@ array['owner_manual', 'human_delegate', 'ai_agent']::text[]),
  content_hash text not null,
  approved_by uuid,
  approved_at timestamptz,
  source text not null default 'staff' check (source in ('owner_catalog', 'staff', 'import')),
  source_ref text check (source_ref is null or length(source_ref) between 1 and 300),
  import_batch_id uuid,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, module_id, version),
  foreign key (organization_id, module_id) references automation_modules (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  foreign key (organization_id, approved_by) references memberships (organization_id, id),
  foreign key (organization_id, import_batch_id) references import_batches (organization_id, id),
  check (time_estimate_min_minutes is null or time_estimate_max_minutes is null or time_estimate_min_minutes <= time_estimate_max_minutes),
  check (status <> 'approved' or (approved_at is not null and approved_by is not null)),
  check (array_to_string(dependencies, ',') ~ '^([A-Z][A-Z0-9-]{0,63}(,|$))*$'),
  check (array_to_string(required_connectors, ',') ~ '^([a-z][a-z0-9_]{1,62}(,|$))*$')
);
create unique index automation_module_versions_one_approved on automation_module_versions (organization_id, module_id) where status = 'approved';
create unique index automation_module_versions_one_draft on automation_module_versions (organization_id, module_id) where status = 'draft';

-- One definition per provider/capability, shared by every client. Rows hold
-- env-var NAMES only (credential_ref_names), never a value.
create table integration_connectors (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  key text not null check (key ~ '^[a-z][a-z0-9_]{1,62}$'),
  name text not null check (length(btrim(name)) between 1 and 120),
  provider_kind text not null check (provider_kind ~ '^[a-z][a-z0-9_]{1,40}$'),
  capabilities text[] not null default '{}',
  credential_ref_names text[] not null default '{}' check (array_to_string(credential_ref_names, ',') ~ '^([A-Z][A-Z0-9_]*(,|$))*$'),
  flag_name text check (flag_name is null or flag_name ~ '^OPS_FLAG_[A-Z0-9_]{1,60}$'),
  status text not null default 'planned' check (status in ('planned', 'fixture', 'live_ready')),
  notes text,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, key),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  check (status <> 'live_ready' or flag_name is not null)
);

-- The eight installation states (spec 12 §4.2-4.3): planned → configured →
-- tested → approved → live, plus paused and failed at any point, plus
-- retired (uninstalled; terminal). Transitions are enforced in modules.ts.
create table client_module_installations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid,
  module_version_id uuid not null,
  status text not null default 'planned' check (status in ('planned', 'configured', 'tested', 'approved', 'live', 'paused', 'failed', 'retired')),
  checklist_progress jsonb not null default '[]' check (jsonb_typeof(checklist_progress) = 'array'),
  -- Non-secret settings only; the server refuses anything that looks like a secret.
  config jsonb not null default '{}' check (jsonb_typeof(config) = 'object'),
  last_test jsonb check (last_test is null or jsonb_typeof(last_test) = 'object'),
  approved_by uuid,
  approved_at timestamptz,
  live_at timestamptz,
  paused_reason text,
  paused_from text check (paused_from is null or paused_from in ('planned', 'configured', 'tested', 'approved', 'live')),
  last_health_at timestamptz,
  last_error text,
  version integer not null default 1,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, client_id) references clients (organization_id, id),
  foreign key (organization_id, project_id) references projects (organization_id, id),
  foreign key (organization_id, module_version_id) references automation_module_versions (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  foreign key (organization_id, approved_by) references memberships (organization_id, id),
  check (status <> 'paused' or (paused_reason is not null and paused_from is not null))
);
create index client_module_installations_client on client_module_installations (organization_id, client_id);

create table installation_connectors (
  organization_id uuid not null,
  installation_id uuid not null,
  connector_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (organization_id, installation_id, connector_id),
  foreign key (organization_id, installation_id) references client_module_installations (organization_id, id) on delete cascade,
  foreign key (organization_id, connector_id) references integration_connectors (organization_id, id)
);

-- Append-only history of every installation state change.
create table module_transitions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  installation_id uuid not null,
  from_status text,
  to_status text not null,
  actor_id uuid,
  reason text,
  created_at timestamptz not null default now(),
  foreign key (organization_id, installation_id) references client_module_installations (organization_id, id)
);
create function module_transitions_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'module_transitions is append-only (% refused)', tg_op using errcode = 'insufficient_privilege';
end $$;
create trigger module_transitions_append_only before update or delete on module_transitions
  for each row execute function module_transitions_append_only();

-- Execution grants: the autonomy foundation. A grant authorizes a subject
-- (a certified agent, or a membership) to perform the listed action classes
-- on the listed catalog item or module codes, within a budget per period,
-- under an approval policy, until it expires or is revoked. A grant is
-- created as a request and becomes effective only when the owner approves
-- its exact content hash (approval kind `execution_grant`).
create table execution_grants (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  subject_kind text not null check (subject_kind in ('agent', 'membership')),
  agent_id uuid,
  membership_id uuid,
  scope_kind text not null check (scope_kind in ('catalog_item', 'automation_module')),
  scope_codes text[] not null check (cardinality(scope_codes) between 1 and 200 and array_to_string(scope_codes, ',') ~ '^([A-Z][A-Z0-9-]{0,63}(,|$))*$'),
  action_classes text[] not null check (
    cardinality(action_classes) >= 1
    and action_classes <@ array['read', 'draft', 'write_internal', 'external_send', 'spend', 'code_change', 'deploy']::text[]),
  budget_cap_minor bigint not null default 0 check (budget_cap_minor >= 0),
  currency text not null default 'usd' check (currency ~ '^[a-z]{3}$'),
  budget_period text not null default 'month' check (budget_period in ('day', 'week', 'month', 'total')),
  approval_policy text not null default 'every_action' check (approval_policy in ('every_action', 'above_threshold', 'post_review')),
  approval_threshold_minor bigint check (approval_threshold_minor is null or approval_threshold_minor >= 0),
  -- The certification this grant depends on: an agent capability (academy).
  required_capability_id uuid,
  status text not null default 'requested' check (status in ('requested', 'active', 'rejected', 'revoked')),
  content_hash text not null,
  reason text,
  expires_at timestamptz not null,
  created_by uuid not null,
  granted_by uuid,
  granted_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid,
  revoke_reason text,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, agent_id) references agent_identities (organization_id, id),
  foreign key (organization_id, membership_id) references memberships (organization_id, id),
  foreign key (organization_id, required_capability_id) references agent_capabilities (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  foreign key (organization_id, granted_by) references memberships (organization_id, id),
  foreign key (organization_id, revoked_by) references memberships (organization_id, id),
  check ((subject_kind = 'agent') = (agent_id is not null) and (subject_kind = 'membership') = (membership_id is not null)),
  check (subject_kind <> 'agent' or required_capability_id is not null),
  check ((approval_policy = 'above_threshold') = (approval_threshold_minor is not null)),
  check (status <> 'active' or (granted_by is not null and granted_at is not null)),
  check (status <> 'revoked' or revoked_at is not null)
);
create index execution_grants_agent on execution_grants (organization_id, agent_id) where agent_id is not null;
create index execution_grants_membership on execution_grants (organization_id, membership_id) where membership_id is not null;

-- Usage ledger per grant (budget remaining = cap - sum in the period).
-- ledger_entries is the money ledger (payments, agent_cost) and carries no
-- grant; this is the per-grant spend the gate reads.
create table execution_usage (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  grant_id uuid not null,
  code text not null,
  action_class text not null,
  amount_minor bigint not null check (amount_minor >= 0),
  currency text not null default 'usd' check (currency ~ '^[a-z]{3}$'),
  idempotency_key text not null check (length(idempotency_key) between 8 and 200),
  occurred_at timestamptz not null default now(),
  unique (organization_id, idempotency_key),
  foreign key (organization_id, grant_id) references execution_grants (organization_id, id)
);
create index execution_usage_grant on execution_usage (organization_id, grant_id, occurred_at);

-- Catalog and module imports reuse import_batches (dry run → owner apply).
alter table import_batches drop constraint import_batches_source_check;
alter table import_batches add constraint import_batches_source_check check (source in ('website_legacy', 'csv', 'manual', 'catalog_items', 'automation_modules'));

alter table approvals drop constraint approvals_kind_check;
alter table approvals add constraint approvals_kind_check check (kind in (
  'proposal', 'agreement_send', 'countersign', 'delivery_release', 'outreach_send', 'plan',
  'capability', 'import_apply', 'manual_onboarding', 'access_grant', 'questionnaire_send', 'document_send',
  'diagnostic', 'question_module', 'catalog_version', 'module_version', 'execution_grant'));
