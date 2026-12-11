-- AI workspace: persistent conversations with agents (direct, orchestrator,
-- group, project). Messages are history only: agent output always comes from
-- the existing supervised runner (agent_runs), never from this table alone.
-- The provider on an agent message is copied from the agent's model_policy on
-- the server, never taken from a request.

create table ai_threads (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  kind text not null check (kind in ('direct', 'orchestrator', 'group', 'project')),
  title text not null check (length(title) between 1 and 200),
  project_id uuid,
  idempotency_key text not null,
  created_by uuid not null,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, idempotency_key),
  foreign key (organization_id, project_id) references projects (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  check ((kind = 'project') = (project_id is not null))
);
create index ai_threads_recent on ai_threads (organization_id, updated_at desc) where archived_at is null;

create table ai_thread_participants (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  thread_id uuid not null,
  participant_kind text not null check (participant_kind in ('membership', 'agent', 'orchestrator')),
  participant_id uuid,
  added_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, thread_id) references ai_threads (organization_id, id) on delete cascade,
  check ((participant_kind = 'orchestrator') = (participant_id is null))
);
create unique index ai_participant_once on ai_thread_participants (thread_id, participant_kind, coalesce(participant_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index ai_participant_lookup on ai_thread_participants (organization_id, participant_kind, participant_id);

create table ai_messages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  thread_id uuid not null,
  author_kind text not null check (author_kind in ('membership', 'agent', 'orchestrator', 'system')),
  author_id uuid,
  kind text not null check (kind in ('text', 'delegation_request', 'agent_output', 'review', 'system')),
  body text not null check (length(body) between 1 and 8000),
  provider text,
  model text,
  agent_run_id uuid,
  task_id uuid,
  approval_id uuid,
  reviews_message_id uuid,
  idempotency_key text not null,
  created_at timestamptz not null default now(),
  -- Messages written in one transaction share now(); seq keeps their order.
  seq bigint generated always as identity,
  unique (organization_id, id),
  unique (organization_id, idempotency_key),
  foreign key (organization_id, thread_id) references ai_threads (organization_id, id) on delete cascade,
  foreign key (organization_id, agent_run_id) references agent_runs (organization_id, id),
  check (author_kind not in ('membership', 'agent') or author_id is not null),
  check (kind <> 'agent_output' or (author_kind = 'agent' and agent_run_id is not null)),
  check (kind <> 'review' or reviews_message_id is not null)
);
create index ai_messages_thread on ai_messages (thread_id, seq desc);
create unique index ai_review_once on ai_messages (reviews_message_id) where kind = 'review';
