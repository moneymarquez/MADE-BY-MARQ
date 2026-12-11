-- 0043 Workstream H (run 2): evidence-based questionnaire generation,
-- business plan generation and approval, Explain and Guided Mode progress,
-- owner authorization verification with dependency resumption, and
-- registry facts for workflows and integrations (master brief §6, §7, §9).
-- Additive only. Ships EMPTY: no rows are seeded.
--
-- - questionnaire_generations: one rule-based (or agent-assisted) generation
--   of a tailored questionnaire for a profile. The questions themselves are
--   an ordinary DRAFT questionnaire version (owner/manager review, then
--   publish); the provenance (which evidence triggered which question) stays
--   HERE, internal, never in the client-facing version.
-- - business_plan_versions: structured objectives, milestones, departments
--   and per-section provenance; owner approval bound to the content hash.
-- - task_guide_progress: Guided Mode step progress per task, per person,
--   with per-step evidence (notes or file references, never secrets).
-- - task_authorizations / task_authorization_links: a task blocked on an
--   owner authorization (a connector credential or consent on a client's
--   installation). Verification runs the connector's check and records the
--   result; no credential value is ever stored here.
-- - registry_facts: official API docs, auth, scopes, setup, limits,
--   pricing, terms, owner-only steps, manual fallback, isolation, approval
--   and tests for a workflow (catalog item code) or an integration
--   (connector key), each with a source URL and verified_at (null =
--   unverified; classifications stay conditional until verified).
set search_path = ops;

create table questionnaire_generations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  engagement_id uuid not null,
  version_id uuid not null,
  path text not null check (path in ('rule_based', 'agent_assisted')),
  inputs_hash text not null,
  -- Selected modules in order: [{key, title, reason, questions:[keys]}].
  modules jsonb not null check (jsonb_typeof(modules) = 'array'),
  -- Question key -> [{source, ref, excerpt}] (internal only).
  provenance jsonb not null check (jsonb_typeof(provenance) = 'object'),
  signals jsonb not null default '[]' check (jsonb_typeof(signals) = 'array'),
  agent_result jsonb,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, version_id),
  foreign key (organization_id, client_id, engagement_id) references engagements (organization_id, client_id, id),
  foreign key (organization_id, version_id) references questionnaire_versions (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id)
);
create index questionnaire_generations_eng on questionnaire_generations (organization_id, engagement_id, created_at desc);

alter table business_plan_versions
  add column objectives jsonb not null default '[]' check (jsonb_typeof(objectives) = 'array'),
  add column milestones jsonb not null default '[]' check (jsonb_typeof(milestones) = 'array'),
  add column departments text[] not null default '{}' check (departments <@ array['design', 'marketing', 'seo', 'backend', 'automation']::text[]),
  add column provenance jsonb not null default '{}' check (jsonb_typeof(provenance) = 'object'),
  add column generation jsonb,
  add column approved_by uuid,
  add column approved_at timestamptz,
  add column approved_hash text,
  add constraint business_plan_versions_approved_by_fk foreign key (organization_id, approved_by) references memberships (organization_id, id),
  add constraint business_plan_versions_approval_check check ((approved_at is null) = (approved_hash is null) and (approved_at is null) = (approved_by is null));

create table task_guide_progress (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  task_id uuid not null,
  membership_id uuid not null,
  step_key text not null check (step_key ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  done boolean not null default false,
  evidence jsonb not null default '[]' check (jsonb_typeof(evidence) = 'array'),
  version integer not null default 1 check (version >= 1),
  updated_at timestamptz not null default now(),
  unique (organization_id, task_id, membership_id, step_key),
  foreign key (organization_id, task_id) references tasks (organization_id, id),
  foreign key (organization_id, membership_id) references memberships (organization_id, id)
);

create table task_authorizations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  installation_id uuid not null,
  connector_key text not null check (connector_key ~ '^[a-z][a-z0-9_]{1,62}$'),
  required_scopes text[] not null default '{}',
  status text not null default 'waiting' check (status in ('waiting', 'verified', 'failed', 'cancelled')),
  -- Verification attempts: [{at, by, passed, checks:[...], families:[...]}]. Never a value.
  checks jsonb not null default '[]' check (jsonb_typeof(checks) = 'array'),
  verified_at timestamptz,
  verified_by uuid,
  version integer not null default 1 check (version >= 1),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, client_id) references clients (organization_id, id),
  foreign key (organization_id, installation_id) references client_module_installations (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  foreign key (organization_id, verified_by) references memberships (organization_id, id),
  check ((status = 'verified') = (verified_at is not null))
);
create unique index task_authorizations_open on task_authorizations (organization_id, installation_id, connector_key) where status in ('waiting', 'failed');

create table task_authorization_links (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  authorization_id uuid not null,
  task_id uuid not null,
  -- The task's status when it was blocked on the authorization.
  blocked_from text not null,
  resumed_at timestamptz,
  resumed_to text,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, authorization_id, task_id),
  foreign key (organization_id, authorization_id) references task_authorizations (organization_id, id),
  foreign key (organization_id, task_id) references tasks (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id)
);
create index task_authorization_links_task on task_authorization_links (organization_id, task_id);

create table registry_facts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  subject_kind text not null check (subject_kind in ('workflow', 'connector')),
  subject_key text not null check (subject_key ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$'),
  fact text not null check (fact in ('api_docs', 'auth', 'scopes', 'setup', 'limits', 'pricing', 'terms', 'owner_only_steps', 'manual_fallback', 'isolation', 'approval', 'tests')),
  value text not null check (length(btrim(value)) between 1 and 4000),
  source_url text check (source_url is null or source_url ~ '^https://[^\s"''<>]+$'),
  verified_at timestamptz,
  verified_by uuid,
  version integer not null default 1 check (version >= 1),
  updated_by uuid not null,
  updated_at timestamptz not null default now(),
  unique (organization_id, subject_kind, subject_key, fact),
  foreign key (organization_id, updated_by) references memberships (organization_id, id),
  foreign key (organization_id, verified_by) references memberships (organization_id, id),
  check (verified_at is null or (source_url is not null and verified_by is not null))
);
