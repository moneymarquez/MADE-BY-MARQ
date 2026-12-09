-- 0004 delivery: projects, versioned scaling plans, milestones, one shared
-- task queue for humans and agents, artifacts, releases, recurring service.
-- (Checkpoints D02, D03, E01.)
set search_path = ops;

-- A qualified engagement creates exactly one project.
create table projects (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  engagement_id uuid not null,
  name text not null,
  status text not null default 'active' check (status in ('active', 'paused', 'completed', 'cancelled')),
  paused_reason text,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, client_id, id),
  unique (organization_id, engagement_id),
  foreign key (organization_id, client_id, engagement_id) references engagements (organization_id, client_id, id)
);

-- Scaling plan revisions (Mastermind ScalingPlanner data model, adapted).
create table plan_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  version integer not null check (version >= 1),
  status text not null default 'draft' check (status in ('draft', 'submitted', 'approved', 'superseded', 'rejected')),
  based_on_version_id uuid,
  objectives jsonb not null default '[]',
  baseline jsonb not null default '{}',
  targets jsonb not null default '[]',      -- KPI targets
  strategy text not null default '',
  priorities jsonb not null default '[]',
  deliverables jsonb not null default '[]',
  budget_minor bigint check (budget_minor is null or budget_minor >= 0),
  currency text check (currency is null or currency ~ '^[a-z]{3}$'),
  provenance jsonb not null default '{}',   -- intake submission + accepted proposal ids
  content_hash text not null,
  change_summary text,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  approved_by uuid,
  approved_at timestamptz,
  unique (organization_id, id),
  unique (organization_id, project_id, version),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, based_on_version_id) references plan_versions (organization_id, id)
);
create unique index plan_one_approved on plan_versions (organization_id, project_id) where status = 'approved';

create table plan_milestones (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  plan_version_id uuid not null,
  key text not null check (key ~ '^[a-z0-9][a-z0-9-]{0,62}$'),  -- stable across revisions
  title text not null,
  due_at timestamptz,
  owner_membership_id uuid,
  budget_minor bigint,
  depends_on text[] not null default '{}',
  progress integer not null default 0 check (progress between 0 and 100),
  unique (organization_id, id),
  unique (organization_id, plan_version_id, key),
  foreign key (organization_id, plan_version_id) references plan_versions (organization_id, id),
  foreign key (organization_id, owner_membership_id) references memberships (organization_id, id)
);

create table tasks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  title text not null,
  description text not null default '',
  status text not null default 'todo' check (status in ('todo', 'in_progress', 'blocked', 'in_review', 'done', 'cancelled')),
  assignee_kind text check (assignee_kind in ('membership', 'agent')),
  assignee_id uuid,
  origin text not null check (origin in ('manual', 'milestone', 'dispatch', 'revision', 'service')),
  origin_ref text,
  evidence_required boolean not null default false,
  evidence jsonb not null default '[]',
  due_at timestamptz,
  created_by uuid not null,
  created_by_kind text not null default 'user' check (created_by_kind in ('user', 'agent', 'system')),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, project_id, id),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  check ((assignee_kind is null) = (assignee_id is null))
);
-- Approved milestones convert to project work exactly once.
create unique index tasks_from_milestone on tasks (organization_id, project_id, origin_ref) where origin = 'milestone';

create table task_dependencies (
  organization_id uuid not null,
  project_id uuid not null,
  task_id uuid not null,
  depends_on_task_id uuid not null,
  primary key (organization_id, task_id, depends_on_task_id),
  check (task_id <> depends_on_task_id),
  foreign key (organization_id, project_id, task_id) references tasks (organization_id, project_id, id),
  foreign key (organization_id, project_id, depends_on_task_id) references tasks (organization_id, project_id, id)
);

-- Dispatch capture inbox: raw captures become draft tasks after triage.
create table dispatch_captures (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  project_id uuid not null,
  body text not null check (length(body) between 1 and 5000),
  source text not null check (source in ('manual', 'simulated_agent', 'meeting_note')),
  status text not null default 'new' check (status in ('new', 'drafted', 'discarded')),
  draft_task_id uuid,
  captured_by uuid not null,
  captured_by_kind text not null default 'user' check (captured_by_kind in ('user', 'agent')),
  created_at timestamptz not null default now(),
  foreign key (organization_id, project_id) references projects (organization_id, id),
  foreign key (organization_id, project_id, draft_task_id) references tasks (organization_id, project_id, id)
);

create table artifacts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  title text not null,
  kind text not null check (kind in ('deliverable', 'document', 'report', 'asset')),
  task_id uuid,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, client_id, id),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, project_id, task_id) references tasks (organization_id, project_id, id)
);

create table artifact_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  artifact_id uuid not null,
  version integer not null check (version >= 1),
  status text not null default 'draft' check (status in ('draft', 'in_review', 'approved', 'released', 'rejected', 'superseded')),
  storage_key text not null,          -- private object storage
  content_hash text not null,
  byte_size bigint not null check (byte_size >= 0),
  mime_type text not null,
  summary text,
  created_by uuid not null,
  created_by_kind text not null check (created_by_kind in ('user', 'agent')),
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, client_id, id),
  unique (organization_id, artifact_id, version),
  foreign key (organization_id, client_id, artifact_id) references artifacts (organization_id, client_id, id)
);

-- Client-visible snapshot. Published once per (version, client).
create table releases (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  artifact_version_id uuid not null,
  approval_id uuid not null,
  released_by uuid not null,
  released_at timestamptz not null default now(),
  unique (organization_id, artifact_version_id, client_id),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, client_id, artifact_version_id) references artifact_versions (organization_id, client_id, id),
  foreign key (organization_id, approval_id) references approvals (organization_id, id)
);

create table service_plans (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  engagement_id uuid not null,
  project_id uuid not null,
  cadence text not null check (cadence in ('weekly', 'monthly', 'quarterly')),
  status text not null default 'pending' check (status in ('pending', 'active', 'paused', 'failed', 'cancelled')),
  checklist jsonb not null default '[]',
  billing_schedule_id uuid,           -- stays inside the agreed billing boundary
  timezone text not null,
  anchor_date date not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, client_id, engagement_id) references engagements (organization_id, client_id, id),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, billing_schedule_id) references billing_schedules (organization_id, id)
);

create table service_cycles (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  service_plan_id uuid not null,
  sequence integer not null check (sequence >= 1),
  period_start timestamptz not null,
  period_end timestamptz not null,
  status text not null default 'scheduled' check (status in ('scheduled', 'in_progress', 'review', 'completed', 'skipped', 'cancelled')),
  checklist_state jsonb not null default '{}',
  health_review text,
  invoice_ref text,
  artifact_version_ids uuid[] not null default '{}',
  completed_at timestamptz,
  unique (organization_id, service_plan_id, sequence),
  foreign key (organization_id, service_plan_id) references service_plans (organization_id, id),
  check (period_end > period_start)
);

create table service_issues (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  service_plan_id uuid not null,
  title text not null,
  severity text not null check (severity in ('low', 'medium', 'high')),
  status text not null default 'open' check (status in ('open', 'resolved')),
  opened_by uuid not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  foreign key (organization_id, service_plan_id) references service_plans (organization_id, id)
);
