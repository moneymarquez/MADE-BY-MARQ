-- 0038 Voice delegation (master brief §14, MB-14.4).
--
-- Speak instructions → transcribe → structure into proposed assignments →
-- a person reviews every item → delegate creates real tasks.
--
-- - voice_policies: one row per organization, set by the owner with a fresh
--   step-up. Recording is OFF until the owner turns it on.
-- - voice_permissions: which members may record and for how many days their
--   audio is kept (owner-set, step-up). The owner may record once the policy
--   is on; everyone else needs a row here with may_record.
-- - voice_consents: a member's own consent to the current consent text,
--   captured before their first recording; withdrawing stops recording.
-- - voice_recordings: private audio (storage key only, never a public URL)
--   with a retention deadline. A purge marks the row purged (the audio is
--   never served again), deletes the object where the storage provider can,
--   and then clears the key; storage_deleted records which happened.
-- - voice_transcripts: the provider's transcript of one recording, with cost
--   estimate and which structurer produced the proposed assignments.
-- - voice_assignments: proposed items. Nothing becomes a task until a
--   delegate call; delegated items point at the task they created.
-- Additive only. No existing table changes.
set search_path = ops;

create table voice_policies (
  organization_id uuid primary key references organizations(id),
  enabled boolean not null default false,
  default_retention_days integer not null default 30 check (default_retention_days between 1 and 365),
  managers_see_all boolean not null default false,
  model_structuring boolean not null default false,
  version integer not null default 1 check (version >= 1),
  updated_by uuid,
  updated_at timestamptz not null default now(),
  foreign key (organization_id, updated_by) references memberships (organization_id, id)
);

create table voice_permissions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  membership_id uuid not null,
  may_record boolean not null default false,
  retention_days integer check (retention_days is null or retention_days between 1 and 365),
  version integer not null default 1 check (version >= 1),
  granted_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, membership_id),
  foreign key (organization_id, membership_id) references memberships (organization_id, id),
  foreign key (organization_id, granted_by) references memberships (organization_id, id)
);

create table voice_consents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  membership_id uuid not null,
  consent_version text not null check (consent_version ~ '^[a-z0-9-]{1,40}$'),
  consented_at timestamptz not null default now(),
  withdrawn_at timestamptz,
  unique (organization_id, id),
  foreign key (organization_id, membership_id) references memberships (organization_id, id)
);
create unique index voice_consents_one_active on voice_consents (organization_id, membership_id) where withdrawn_at is null;

create table voice_recordings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  created_by uuid not null,
  mime_type text not null check (mime_type in ('audio/webm', 'audio/ogg', 'audio/mp4', 'audio/wav')),
  size_bytes integer not null check (size_bytes > 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key text,
  duration_sec numeric(10, 2) check (duration_sec is null or duration_sec >= 0),
  retention_until timestamptz not null,
  status text not null default 'stored' check (status in ('stored', 'purged')),
  purged_at timestamptz,
  purge_reason text check (purge_reason is null or purge_reason in ('retention', 'deleted')),
  storage_deleted boolean not null default false,
  idempotency_key text not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, created_by, idempotency_key),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  check (status <> 'stored' or storage_key is not null),
  check ((status = 'purged') = (purged_at is not null)),
  -- A purged recording keeps its key only until the storage object is gone.
  check (not storage_deleted or storage_key is null)
);
create index voice_recordings_due on voice_recordings (retention_until) where status = 'stored';
create index voice_recordings_pending_delete on voice_recordings (organization_id) where status = 'purged' and not storage_deleted;

create table voice_transcripts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  recording_id uuid not null,
  created_by uuid not null,
  provider text not null check (length(provider) between 1 and 60),
  model text,
  source text not null check (source in ('fixture_map', 'test_transcript', 'provider')),
  language text,
  confidence numeric(5, 4) check (confidence is null or (confidence >= 0 and confidence <= 1)),
  duration_sec numeric(10, 2) check (duration_sec is null or duration_sec >= 0),
  cost_estimate_minor integer check (cost_estimate_minor is null or cost_estimate_minor >= 0),
  cost_basis text not null,
  text text not null check (length(text) <= 20000),
  segments jsonb not null default '[]',
  structurer text check (structurer is null or structurer in ('rules', 'model')),
  structurer_note text,
  structurer_run_id uuid,
  status text not null default 'ready' check (status in ('ready', 'delegated', 'discarded')),
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, recording_id),
  foreign key (organization_id, recording_id) references voice_recordings (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  foreign key (organization_id, structurer_run_id) references agent_runs (organization_id, id)
);
create index voice_transcripts_creator on voice_transcripts (organization_id, created_by, created_at desc);

create table voice_assignments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  transcript_id uuid not null,
  position integer not null check (position >= 0),
  source_text text not null check (length(source_text) <= 2000),
  title text not null check (length(title) between 1 and 200),
  description text not null default '' check (length(description) <= 4000),
  assignee_hint text check (assignee_hint is null or length(assignee_hint) <= 120),
  client_hint text check (client_hint is null or length(client_hint) <= 200),
  due_hint text check (due_hint is null or length(due_hint) <= 120),
  department text not null default 'general' check (department in ('design', 'seo', 'marketing', 'backend', 'automation', 'sales', 'operations', 'general')),
  project_id uuid,
  assignee_kind text check (assignee_kind is null or assignee_kind in ('membership', 'agent')),
  assignee_id uuid,
  due_at timestamptz,
  status text not null default 'proposed' check (status in ('proposed', 'dropped', 'delegated')),
  task_id uuid,
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (transcript_id, position),
  foreign key (organization_id, transcript_id) references voice_transcripts (organization_id, id) on delete cascade,
  foreign key (organization_id, project_id) references projects (organization_id, id),
  foreign key (organization_id, task_id) references tasks (organization_id, id),
  check ((assignee_kind is null) = (assignee_id is null)),
  check ((status = 'delegated') = (task_id is not null))
);
