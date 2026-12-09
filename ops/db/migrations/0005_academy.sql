-- 0005 Academy and agents: role folders, versioned SOPs with provenance,
-- evaluation scenarios and results, agent identities, capabilities,
-- project-scoped assignments and the run ledger. (D04, D05.)
set search_path = ops;

create table role_folders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  role_key text not null check (role_key ~ '^[a-z][a-z0-9-]{1,40}$'),
  title text not null,
  disposition text not null check (disposition in ('adopt', 'adapt', 'consolidate', 'defer')),
  source_repo text,
  source_revision text,
  source_path text,
  notes text,
  unique (organization_id, id),
  unique (organization_id, role_key)
);

create table sop_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  role_folder_id uuid not null,
  version integer not null check (version >= 1),
  status text not null default 'draft' check (status in ('draft', 'in_review', 'approved', 'retired')),
  title text not null,
  body text not null,
  provenance jsonb not null,         -- {source_repo, revision, path, sanitized_by, evidence}
  required_tools text[] not null default '{}',
  allowed_objects text[] not null default '{}',
  prohibited_actions text[] not null default '{}',
  expectations text not null default '',
  rejection_criteria text not null default '',
  pass_threshold numeric not null default 0.8 check (pass_threshold between 0 and 1),
  content_hash text not null,
  created_by uuid not null,
  approved_by uuid,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, role_folder_id, version),
  foreign key (organization_id, role_folder_id) references role_folders (organization_id, id)
);

create table eval_scenarios (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  sop_version_id uuid not null,
  key text not null,
  description text not null,
  fixture jsonb not null,            -- synthetic input incl. untrusted text probes
  expected jsonb not null,           -- checks per dimension
  unique (organization_id, sop_version_id, key),
  foreign key (organization_id, sop_version_id) references sop_versions (organization_id, id)
);

create table agent_identities (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  role_folder_id uuid not null,
  name text not null,
  status text not null default 'pending' check (status in ('pending', 'active', 'paused', 'revoked')),
  model_policy text not null default 'fixture',
  budget_minor bigint not null default 0 check (budget_minor >= 0),
  spent_minor bigint not null default 0 check (spent_minor >= 0),
  currency text not null default 'usd',
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, role_folder_id) references role_folders (organization_id, id)
);

create table evaluations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  sop_version_id uuid not null,
  agent_id uuid,
  status text not null check (status in ('passed', 'failed')),
  score numeric not null check (score between 0 and 1),
  dimensions jsonb not null,         -- format, evidence, scope, untrusted_text, retry_safety, handoff
  results jsonb not null,
  model text not null,
  prompt_version text not null,
  reviewed_by uuid,
  review_decision text check (review_decision in ('accepted', 'rejected')),
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, sop_version_id) references sop_versions (organization_id, id),
  foreign key (organization_id, agent_id) references agent_identities (organization_id, id)
);

-- A capability is promoted together with one SOP version and one accepted
-- evaluation. Changing the SOP or failing an evaluation suspends it.
create table agent_capabilities (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  agent_id uuid not null,
  capability text not null check (capability in ('draft_task_output', 'draft_proposal', 'draft_outreach', 'capture_dispatch', 'summarize')),
  sop_version_id uuid not null,
  evaluation_id uuid,
  status text not null default 'pending' check (status in ('pending', 'active', 'suspended', 'revoked')),
  status_reason text,
  approved_by uuid,
  approved_at timestamptz,
  unique (organization_id, id),
  unique (organization_id, agent_id, capability),
  foreign key (organization_id, agent_id) references agent_identities (organization_id, id),
  foreign key (organization_id, sop_version_id) references sop_versions (organization_id, id),
  foreign key (organization_id, evaluation_id) references evaluations (organization_id, id)
);

create table agent_assignments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  agent_id uuid not null,
  project_id uuid not null,
  granted_by uuid not null,
  granted_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid,
  unique (organization_id, id),
  foreign key (organization_id, agent_id) references agent_identities (organization_id, id),
  foreign key (organization_id, project_id) references projects (organization_id, id)
);
create unique index agent_assignment_live on agent_assignments (organization_id, agent_id, project_id) where revoked_at is null;

create table agent_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  agent_id uuid not null,
  project_id uuid,
  task_id uuid,
  capability text not null,
  sop_version_id uuid,
  model text not null,
  prompt_version text not null,
  status text not null check (status in ('proposed', 'refused', 'failed', 'completed')),
  refusal_reason text,
  cost_minor bigint not null default 0,
  actions jsonb not null default '[]',
  output_ref jsonb,
  idempotency_key text not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, idempotency_key),
  foreign key (organization_id, agent_id) references agent_identities (organization_id, id),
  foreign key (organization_id, project_id) references projects (organization_id, id)
);
