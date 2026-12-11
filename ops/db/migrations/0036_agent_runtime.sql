-- 0036 Agent runtime and Academy loop (master brief §7, §8, §9, §14;
-- MB-8.5, MB-14.5, MB-14.6, runtime side of MB-6.4). Run 2, workstream A.
--
-- - agent_runs gains an execution lifecycle (`stage`): queued → running →
--   awaiting_review → accepted | rejected, or cancelled | failed | refused,
--   with timestamps, the triggering person, the reviewer, an append-only
--   step log (evidence entries), token usage, provider, the cost estimate,
--   the documents given to the model (references only) and a cancel request.
--   `status` keeps its meaning for existing readers (analytics, dashboard):
--   the outcome of the model call (proposed / completed / refused / failed),
--   plus `pending` while queued or running and `cancelled`. A trigger fills
--   `stage` from `status` for rows written by older code paths.
-- - agent_budget_caps: owner-set caps for one task or one project (the agent
--   cap stays agent_identities.budget_minor). Spent is never stored: it is
--   summed from agent_runs (practice projects excluded).
-- - agent_assignments.paused_at: the owner or a manager pauses an agent on
--   one project; the gate refuses runs there until resumed.
-- - academy_knowledge: the knowledge library. Each entry has a scope
--   (client / department / agency) and provenance (the takeover lesson, the
--   rejected run, the task and the author it came from). Only approved
--   entries are given to agents, and only those matching the task's client,
--   department or the agency.
-- - evaluations gain `kind` (sop / controlled / regression), the capability
--   and scenario-set hash of a controlled evaluation, and the result of the
--   comparison with the previous one (`regressed`).
-- - sop_versions.restored_from: a rollback restores an earlier approved
--   version as a NEW version.
-- - capability_revocations: automatic revocation when measured performance
--   degrades (or owner revocation), with the reason and the measurements;
--   reinstatement records the re-certification evidence.
set search_path = ops;

-- ── Run lifecycle ──────────────────────────────────────────────────────
alter table agent_runs drop constraint agent_runs_status_check;
alter table agent_runs add constraint agent_runs_status_check check (status in ('proposed', 'refused', 'failed', 'completed', 'pending', 'cancelled'));
alter table agent_runs
  add column stage text,
  add column triggered_by uuid,
  add column queued_at timestamptz,
  add column started_at timestamptz,
  add column finished_at timestamptz,
  add column estimate_minor bigint not null default 0 check (estimate_minor >= 0),
  add column provider text,
  add column input_tokens integer check (input_tokens is null or input_tokens >= 0),
  add column output_tokens integer check (output_tokens is null or output_tokens >= 0),
  add column price_verified boolean,
  add column context_refs jsonb not null default '[]' check (jsonb_typeof(context_refs) = 'array'),
  add column step_log jsonb not null default '[]' check (jsonb_typeof(step_log) = 'array'),
  add column cancel_requested_at timestamptz,
  add column cancel_requested_by uuid,
  add column cancel_reason text check (cancel_reason is null or length(cancel_reason) <= 2000),
  add column reviewed_by uuid,
  add column reviewed_at timestamptz,
  add column review_reason text check (review_reason is null or length(review_reason) <= 4000),
  add column version integer not null default 1 check (version >= 1);

update agent_runs set stage = case status when 'proposed' then 'awaiting_review' when 'completed' then 'accepted' when 'refused' then 'refused' else 'failed' end,
  queued_at = created_at, finished_at = created_at;

create function agent_runs_stage_default() returns trigger language plpgsql as $$
begin
  if new.stage is null then
    new.stage := case new.status when 'proposed' then 'awaiting_review' when 'completed' then 'accepted' when 'refused' then 'refused'
                                 when 'failed' then 'failed' when 'cancelled' then 'cancelled' else 'queued' end;
  end if;
  if new.queued_at is null then new.queued_at := coalesce(new.created_at, now()); end if;
  return new;
end $$;
create trigger agent_runs_stage_default before insert on agent_runs for each row execute function agent_runs_stage_default();

alter table agent_runs alter column stage set not null;
alter table agent_runs add constraint agent_runs_stage_check check (stage in ('queued', 'running', 'awaiting_review', 'accepted', 'rejected', 'cancelled', 'failed', 'refused'));
alter table agent_runs add constraint agent_runs_triggered_by_fk foreign key (organization_id, triggered_by) references memberships (organization_id, id);
alter table agent_runs add constraint agent_runs_reviewed_by_fk foreign key (organization_id, reviewed_by) references memberships (organization_id, id);
create index agent_runs_stage on agent_runs (organization_id, stage, created_at desc);
create index agent_runs_task on agent_runs (organization_id, task_id);
create index agent_runs_agent_reviewed on agent_runs (organization_id, agent_id, capability, reviewed_at desc) where reviewed_at is not null;

-- ── Budget caps (task and project; agent cap is agent_identities.budget_minor) ──
create table agent_budget_caps (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  scope_kind text not null check (scope_kind in ('task', 'project')),
  task_id uuid,
  project_id uuid not null,
  cap_minor bigint not null check (cap_minor >= 0 and cap_minor <= 100000000000),
  currency text not null default 'usd' check (currency ~ '^[a-z]{3}$'),
  version integer not null default 1 check (version >= 1),
  set_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  check ((scope_kind = 'task') = (task_id is not null)),
  foreign key (organization_id, project_id) references projects (organization_id, id),
  foreign key (organization_id, project_id, task_id) references tasks (organization_id, project_id, id),
  foreign key (organization_id, set_by) references memberships (organization_id, id)
);
create unique index agent_budget_caps_one on agent_budget_caps (organization_id, scope_kind, project_id, coalesce(task_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- ── Pause an agent on one project ──────────────────────────────────────
alter table agent_assignments add column paused_at timestamptz, add column paused_by uuid, add column pause_reason text check (pause_reason is null or length(pause_reason) <= 2000);

-- ── Knowledge library ──────────────────────────────────────────────────
create table academy_knowledge (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  scope text not null check (scope in ('client', 'department', 'agency')),
  client_id uuid,
  department text check (department is null or department in ('design', 'marketing', 'seo', 'backend', 'automation')),
  body text not null check (length(btrim(body)) between 5 and 4000),
  status text not null default 'candidate' check (status in ('candidate', 'approved', 'rejected', 'retired')),
  source_kind text not null check (source_kind in ('takeover_lesson', 'run_rejection')),
  source_lesson_id uuid,
  source_takeover_id uuid,
  source_run_id uuid,
  source_task_id uuid,
  author_membership_id uuid not null,
  content_hash text not null,
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_note text check (review_note is null or length(review_note) <= 2000),
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  check (scope <> 'client' or client_id is not null),
  check (scope <> 'department' or department is not null),
  check ((source_kind = 'takeover_lesson') = (source_lesson_id is not null)),
  check ((source_kind = 'run_rejection') = (source_run_id is not null)),
  foreign key (organization_id, client_id) references clients (organization_id, id),
  foreign key (organization_id, source_lesson_id) references studio_lessons (organization_id, id),
  foreign key (organization_id, source_takeover_id) references job_takeovers (organization_id, id),
  foreign key (organization_id, source_run_id) references agent_runs (organization_id, id),
  foreign key (organization_id, author_membership_id) references memberships (organization_id, id),
  foreign key (organization_id, reviewed_by) references memberships (organization_id, id)
);
create unique index academy_knowledge_one_per_lesson on academy_knowledge (organization_id, source_lesson_id) where source_lesson_id is not null;
create unique index academy_knowledge_one_per_run on academy_knowledge (organization_id, source_run_id) where source_run_id is not null;
create index academy_knowledge_scope on academy_knowledge (organization_id, status, scope);

-- ── Controlled evaluations and regression ──────────────────────────────
alter table evaluations
  add column kind text not null default 'sop' check (kind in ('sop', 'controlled', 'regression')),
  add column capability text,
  add column scenario_set_hash text,
  add column trigger text check (trigger is null or length(trigger) <= 200),
  add column previous_evaluation_id uuid,
  add column regressed boolean,
  add column cost_minor bigint not null default 0 check (cost_minor >= 0);
alter table evaluations add constraint evaluations_capability_kind check ((kind = 'sop') = (capability is null));
alter table evaluations add constraint evaluations_previous_fk foreign key (organization_id, previous_evaluation_id) references evaluations (organization_id, id);
create index evaluations_capability on evaluations (organization_id, capability, created_at desc) where capability is not null;

-- ── SOP rollback ───────────────────────────────────────────────────────
alter table sop_versions add column restored_from uuid;
alter table sop_versions add constraint sop_versions_restored_from_fk foreign key (organization_id, restored_from) references sop_versions (organization_id, id);

-- ── Revocations ────────────────────────────────────────────────────────
create table capability_revocations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  capability_id uuid not null,
  agent_id uuid not null,
  capability text not null,
  kind text not null check (kind in ('automatic', 'owner')),
  reason text not null check (length(btrim(reason)) between 5 and 2000),
  measurements jsonb not null default '{}' check (jsonb_typeof(measurements) = 'object'),
  revoked_by uuid,
  reinstated_at timestamptz,
  reinstated_by uuid,
  reinstate_evaluation_id uuid,
  reinstate_practical_attempt_id uuid,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  check ((reinstated_at is null) = (reinstated_by is null)),
  foreign key (organization_id, capability_id) references agent_capabilities (organization_id, id),
  foreign key (organization_id, agent_id) references agent_identities (organization_id, id),
  foreign key (organization_id, reinstate_evaluation_id) references evaluations (organization_id, id)
);
create unique index capability_revocations_open on capability_revocations (organization_id, capability_id) where reinstated_at is null;
