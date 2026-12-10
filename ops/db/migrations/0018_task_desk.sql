-- 0018 Task Desk: the owner's Automation Field Guide (137 workflows) as a
-- native part of the Service Catalog, and workflow runs that always work
-- through a normal project task. Not a second system:
-- - catalog_items gains audience (client_service | internal_build),
--   department, group_name and source_id (traceability to FG-###).
--   Internal builds are never usable in a proposal (catalog.ts).
-- - catalog_item_versions gains the "how to perform it" fields. They are
--   optional and default empty, and the content hash leaves empty ones
--   out, so versions approved before this migration keep their hash.
-- - workflow_runs: one row per time someone performs a workflow (owner
--   manual, human delegate or AI agent). EVERY run creates or links exactly
--   one ops.tasks row; progress, evidence and audit live on that task.
-- - tasks.origin gains 'workflow'.
-- - The approvals kind check is 0017's list plus 'workflow_run' (the owner
--   approves an agent run when its grant says every_action).
-- Additive only. Ships EMPTY: the field guide is imported by the owner
-- through the existing catalog import (dry run → apply, drafts only).
set search_path = ops;

alter table catalog_items
  add column audience text not null default 'client_service' check (audience in ('client_service', 'internal_build')),
  add column department text check (department is null or length(btrim(department)) between 1 and 120),
  add column group_name text check (group_name is null or length(btrim(group_name)) between 1 and 120),
  add column source_id text check (source_id is null or source_id ~ '^[A-Z]{2,8}-[0-9]{1,6}$');
create unique index catalog_items_source_id on catalog_items (organization_id, source_id) where source_id is not null;

alter table catalog_item_versions
  add column applicability jsonb not null default '[]' check (jsonb_typeof(applicability) = 'array'),
  add column required_information jsonb not null default '[]' check (jsonb_typeof(required_information) = 'array'),
  add column prerequisites jsonb not null default '[]' check (jsonb_typeof(prerequisites) = 'array'),
  add column manual_instructions jsonb not null default '[]' check (jsonb_typeof(manual_instructions) = 'array'),
  add column ai_instructions jsonb not null default '[]' check (jsonb_typeof(ai_instructions) = 'array'),
  -- Provider options: name, URLs, API availability, auth, limitations and
  -- `verified` (false until someone checks the vendor). Never credentials.
  add column providers jsonb not null default '[]' check (jsonb_typeof(providers) = 'array'),
  add column approval_requirements jsonb not null default '[]' check (jsonb_typeof(approval_requirements) = 'array'),
  add column completion_evidence jsonb not null default '[]' check (jsonb_typeof(completion_evidence) = 'array'),
  add column training_requirements jsonb not null default '[]' check (jsonb_typeof(training_requirements) = 'array'),
  add column known_gaps jsonb not null default '[]' check (jsonb_typeof(known_gaps) = 'array'),
  add column implementation_status text check (implementation_status is null or implementation_status in
    ('description_only', 'fixture', 'implemented', 'verified_staging', 'verified_production')),
  add column verification_status text check (verification_status is null or verification_status in
    ('unverified', 'fixture_tested', 'verified_staging', 'verified_production')),
  add column source_classification text check (source_classification is null or length(btrim(source_classification)) between 1 and 200),
  -- The action class an AI agent run asks the execution gate for (null = draft).
  add column agent_action_class text check (agent_action_class is null or agent_action_class in ('draft', 'write_internal'));

alter table tasks drop constraint tasks_origin_check;
alter table tasks add constraint tasks_origin_check check (origin in ('manual', 'milestone', 'dispatch', 'revision', 'service', 'workflow'));

create table workflow_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  catalog_item_id uuid not null,
  catalog_item_version_id uuid not null,
  audience text not null check (audience in ('client_service', 'internal_build')),
  -- Null only for internal builds (Made by Marq's own work).
  client_id uuid,
  project_id uuid not null,
  task_id uuid not null,
  mode text not null check (mode in ('owner_manual', 'human_delegate', 'ai_agent')),
  assignee_kind text check (assignee_kind in ('membership', 'agent')),
  assignee_id uuid,
  status text not null default 'requested' check (status in ('requested', 'awaiting_approval', 'in_progress', 'needs_review', 'done', 'cancelled', 'blocked')),
  -- The execution gate's decision (authorizeExecution), for agent and delegate runs.
  authorization_result jsonb check (authorization_result is null or jsonb_typeof(authorization_result) = 'object'),
  approval_id uuid,
  evidence jsonb not null default '[]' check (jsonb_typeof(evidence) = 'array'),
  idempotency_key text not null check (length(idempotency_key) between 8 and 200),
  cancel_reason text,
  version integer not null default 1,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (organization_id, id),
  unique (organization_id, idempotency_key),
  foreign key (organization_id, catalog_item_id) references catalog_items (organization_id, id),
  foreign key (organization_id, catalog_item_version_id) references catalog_item_versions (organization_id, id),
  foreign key (organization_id, client_id) references clients (organization_id, id),
  foreign key (organization_id, project_id) references projects (organization_id, id),
  -- A client run's project belongs to that client (skipped when client_id is null).
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, project_id, task_id) references tasks (organization_id, project_id, id),
  foreign key (organization_id, approval_id) references approvals (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  check (audience = 'internal_build' or client_id is not null),
  check ((assignee_kind is null) = (assignee_id is null)),
  check (mode <> 'ai_agent' or (assignee_kind = 'agent' and authorization_result is not null)),
  check (status <> 'done' or completed_at is not null)
);
create index workflow_runs_project on workflow_runs (organization_id, project_id, created_at desc);
create index workflow_runs_item on workflow_runs (organization_id, catalog_item_id, created_at desc);
-- A task carries at most one open run.
create unique index workflow_runs_one_open_per_task on workflow_runs (organization_id, task_id) where status not in ('done', 'cancelled');

alter table approvals drop constraint approvals_kind_check;
alter table approvals add constraint approvals_kind_check check (kind in (
  'proposal', 'agreement_send', 'countersign', 'delivery_release', 'outreach_send', 'plan',
  'capability', 'import_apply', 'manual_onboarding', 'access_grant', 'questionnaire_send', 'document_send',
  'diagnostic', 'question_module', 'catalog_version', 'module_version', 'execution_grant', 'workflow_run'));
