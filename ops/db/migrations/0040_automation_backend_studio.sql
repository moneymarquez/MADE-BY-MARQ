-- 0040 Automation Studio and Backend Studio production tools (master brief
-- §7, MB-7.5 Automation/Backend; run 2 workstream E).
--
-- Automation
-- - automation_workflows: one workflow document per client project
--   (category, state, pause/takeover, owner-entered time-saving assumptions).
--   The graph itself lives in automation_workflow_versions: every save is a
--   new immutable version (nodes + edges + content hash); the workflow points
--   at its current version and carries `version` for optimistic locking.
-- - automation_node_revisions: the revision queue on one node of a workflow.
-- - automation_runs: test runs of the deterministic simulator (nothing is
--   executed: side effects are recorded as "would do"). Durations are the
--   measured simulator time; cost is what was actually recorded (0 for the
--   fixture provider, with its label).
-- - automation_takeovers: owner takeover / return of a workflow, like
--   Studio job takeovers (snapshot of the state it was taken in).
-- - receptionist_configs / receptionist_tests: the receptionist
--   configuration (VoiceAgentConfig shape plus voice, personality,
--   knowledge, qualification questions, booking rules, escalation) and
--   scripted test conversations. A test transcript is stored only when the
--   configuration's recording policy allows it (default off, OT-LEGAL-02).
-- Backend
-- - backend_environments: staging / production records per project.
-- - backend_checks: infrastructure and testing checklist results with evidence.
-- - backend_integrations: integration setup checklists per project
--   (step states), added because the purchased scope matches or because an
--   owner/manager added it with a reason.
-- Additive only. No existing table changes; no existing data is migrated.
set search_path = ops;

create table automation_workflows (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  name text not null check (length(btrim(name)) between 1 and 120),
  category text not null check (category in ('receptionists', 'sales', 'support', 'ecommerce', 'reputation', 'internal_ops', 'finance', 'custom')),
  state text not null default 'draft' check (state in ('draft', 'testing', 'running', 'paused')),
  paused_from text check (paused_from is null or paused_from in ('draft', 'testing', 'running')),
  paused_reason text check (paused_reason is null or length(paused_reason) <= 500),
  blocked_reason text check (blocked_reason is null or length(blocked_reason) <= 500),
  running_note text check (running_note is null or length(running_note) <= 500),
  current_version integer not null default 1 check (current_version >= 1),
  -- Owner-entered assumptions for the time-saving estimate; never measured.
  assumptions jsonb check (assumptions is null or jsonb_typeof(assumptions) = 'object'),
  version integer not null default 1 check (version >= 1),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  check ((state = 'paused') = (paused_from is not null)),
  check (state <> 'paused' or paused_reason is not null)
);
create index automation_workflows_project on automation_workflows (organization_id, project_id);

create table automation_workflow_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  workflow_id uuid not null,
  version integer not null check (version >= 1),
  graph jsonb not null check (jsonb_typeof(graph) = 'object'),
  content_hash text not null,
  note text check (note is null or length(note) <= 500),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, workflow_id, version),
  foreign key (organization_id, workflow_id) references automation_workflows (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id)
);

create function automation_workflow_versions_immutable() returns trigger language plpgsql as $$
begin
  raise exception 'automation_workflow_versions are immutable';
end $$;
create trigger automation_workflow_versions_immutable before update or delete on automation_workflow_versions
  for each row execute function automation_workflow_versions_immutable();

create table automation_node_revisions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  workflow_id uuid not null,
  node_key text not null check (node_key ~ '^[a-z][a-z0-9_-]{0,39}$'),
  body text not null check (length(btrim(body)) between 1 and 2000),
  status text not null default 'open' check (status in ('open', 'done', 'dismissed')),
  resolution_note text check (resolution_note is null or length(resolution_note) <= 1000),
  requested_by uuid not null,
  resolved_by uuid,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, workflow_id) references automation_workflows (organization_id, id),
  foreign key (organization_id, requested_by) references memberships (organization_id, id),
  foreign key (organization_id, resolved_by) references memberships (organization_id, id),
  check ((status = 'open') = (resolved_at is null))
);
create index automation_node_revisions_wf on automation_node_revisions (organization_id, workflow_id, status);

create table automation_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  workflow_id uuid not null,
  workflow_version integer not null,
  kind text not null default 'test' check (kind in ('test')),
  status text not null check (status in ('passed', 'failed', 'stopped')),
  input jsonb not null check (jsonb_typeof(input) = 'object'),
  steps jsonb not null check (jsonb_typeof(steps) = 'array'),
  error text check (error is null or length(error) <= 2000),
  duration_ms integer not null check (duration_ms >= 0),
  cost_minor bigint not null default 0 check (cost_minor >= 0),
  cost_label text not null,
  idempotency_key text not null check (length(idempotency_key) between 8 and 200),
  started_by uuid not null,
  started_at timestamptz not null,
  finished_at timestamptz not null,
  unique (organization_id, id),
  unique (organization_id, idempotency_key),
  foreign key (organization_id, workflow_id, workflow_version) references automation_workflow_versions (organization_id, workflow_id, version),
  foreign key (organization_id, started_by) references memberships (organization_id, id)
);
create index automation_runs_wf on automation_runs (organization_id, workflow_id, started_at desc);

create table automation_takeovers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  workflow_id uuid not null,
  status text not null default 'active' check (status in ('active', 'returned')),
  reason text not null check (length(btrim(reason)) between 1 and 1000),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  return_note text check (return_note is null or length(return_note) <= 1000),
  taken_by uuid not null,
  returned_by uuid,
  taken_at timestamptz not null default now(),
  returned_at timestamptz,
  unique (organization_id, id),
  foreign key (organization_id, workflow_id) references automation_workflows (organization_id, id),
  foreign key (organization_id, taken_by) references memberships (organization_id, id),
  foreign key (organization_id, returned_by) references memberships (organization_id, id),
  check ((status = 'returned') = (returned_at is not null))
);
create unique index automation_takeovers_one_active on automation_takeovers (organization_id, workflow_id) where status = 'active';

create table receptionist_configs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  config jsonb not null check (jsonb_typeof(config) = 'object'),
  version integer not null default 1 check (version >= 1),
  updated_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, project_id),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, updated_by) references memberships (organization_id, id)
);

create table receptionist_tests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  config_id uuid not null,
  config_version integer not null,
  -- Null unless the recording policy allowed keeping the transcript.
  transcript jsonb check (transcript is null or jsonb_typeof(transcript) = 'array'),
  outcome jsonb not null check (jsonb_typeof(outcome) = 'object'),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, config_id) references receptionist_configs (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id)
);

create table backend_environments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  kind text not null check (kind in ('staging', 'production')),
  url text check (url is null or (length(url) <= 500 and url ~ '^https://[^\s]+$')),
  status text not null default 'not_set_up' check (status in ('not_set_up', 'building', 'live', 'down', 'paused')),
  last_deploy_at timestamptz,
  last_deploy_note text check (last_deploy_note is null or length(last_deploy_note) <= 500),
  last_health jsonb check (last_health is null or jsonb_typeof(last_health) = 'object'),
  version integer not null default 1 check (version >= 1),
  updated_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, project_id, kind),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, updated_by) references memberships (organization_id, id)
);

create table backend_checks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  area text not null check (area in ('infrastructure', 'testing')),
  item_key text not null check (item_key ~ '^[a-z][a-z0-9_-]{1,60}$'),
  category text not null check (category in ('hosting', 'domains', 'database', 'storage', 'security', 'functional', 'errors', 'readiness')),
  title text not null check (length(btrim(title)) between 1 and 200),
  custom boolean not null default false,
  status text not null check (status in ('not_checked', 'done', 'passed', 'failed', 'not_applicable')),
  evidence text check (evidence is null or length(evidence) <= 2000),
  evidence_url text check (evidence_url is null or (length(evidence_url) <= 500 and evidence_url ~ '^https://[^\s]+$')),
  version integer not null default 1 check (version >= 1),
  recorded_by uuid not null,
  recorded_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, project_id, area, item_key),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, recorded_by) references memberships (organization_id, id),
  check (area <> 'testing' or status in ('not_checked', 'passed', 'failed', 'not_applicable')),
  check (area <> 'infrastructure' or status in ('not_checked', 'done', 'failed', 'not_applicable')),
  check (status not in ('done', 'passed', 'failed') or evidence is not null)
);

create table backend_integrations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  integration_key text not null check (integration_key ~ '^[a-z][a-z0-9_]{1,40}$'),
  added_reason text not null check (length(btrim(added_reason)) between 1 and 500),
  step_states jsonb not null default '{}' check (jsonb_typeof(step_states) = 'object'),
  version integer not null default 1 check (version >= 1),
  added_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, project_id, integration_key),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, added_by) references memberships (organization_id, id)
);
