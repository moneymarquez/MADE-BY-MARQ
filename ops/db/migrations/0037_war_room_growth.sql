-- 0037 War Room collaboration, team conversations and the Client Growth
-- Manager's Monitor & Improve (master brief §8, §14; run 2 workstream B).
--
-- War Room (one per project; the thread itself is the existing ai_threads
-- 'project' thread keyed `warroom:<project>` from 0025/0029):
-- - war_room_settings: mode (efficient | deep | manual), the owner's chosen
--   specialists for deep collaboration, the agent spend cap for runs started
--   from the War Room, and pause/resume of agent activity.
-- - war_room_events: a structured record of every event note (status
--   change, handoff, dependency unblocked, review requested, run
--   accepted/rejected, assignment, mode change ...). Each row points at the
--   system message it wrote. Written by code and by the task trigger below;
--   never by a model.
-- - war_room_mentions / war_room_assignments: @mentions in a message and the
--   tracked assignment (a real ops.tasks row) a request creates, with the
--   acceptance criteria taken from the message and a link back to it.
-- - war_room_attachments: references (never copies) to existing project
--   artifacts or tasks attached to a message.
-- - member_notifications: in-app notification rows for a person (mentions,
--   assignments). Nothing is sent outside the app.
--
-- Team conversations (people only; clients never see them):
-- - team_threads / team_thread_members / team_messages, with a per-member
--   read position for unread counts.
--
-- Client Growth Manager:
-- - growth_memory: scoped memory records (business, goals, approved
--   designs, performance, feedback, experiments, budget, agreement) as
--   references or notes WITH provenance (source + who + which record).
-- - growth_check_runs / growth_findings: deterministic scheduled checks
--   (real-time, hourly, daily, weekly, monthly) and what they found.
-- - growth_opportunities: improvement opportunities from rules or people;
--   spend, strategy and sensitive changes need the owner's decision.
--
-- The trigger `tasks_war_room_events` writes an event note into the
-- project's War Room when a task's status or assignee changes (no model).
-- Additive only, except the backfill of growth_memory from the existing
-- growth_managers.memory_refs (removed again by the down migration).
set search_path = ops;

create table war_room_settings (
  organization_id uuid not null,
  project_id uuid not null,
  thread_id uuid not null,
  mode text not null default 'efficient' check (mode in ('efficient', 'deep', 'manual')),
  specialists uuid[] not null default '{}',
  budget_cap_minor bigint check (budget_cap_minor is null or (budget_cap_minor >= 0 and budget_cap_minor <= 100000000)),
  paused boolean not null default false,
  paused_reason text check (paused_reason is null or length(paused_reason) <= 500),
  paused_by uuid,
  paused_at timestamptz,
  version integer not null default 1 check (version >= 1),
  updated_by uuid not null,
  updated_at timestamptz not null default now(),
  primary key (organization_id, project_id),
  foreign key (organization_id, project_id) references projects (organization_id, id),
  foreign key (organization_id, thread_id) references ai_threads (organization_id, id),
  foreign key (organization_id, updated_by) references memberships (organization_id, id),
  check (paused = (paused_at is not null))
);

create table war_room_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  project_id uuid not null,
  thread_id uuid not null,
  message_id uuid,
  kind text not null check (kind in ('status_changed', 'handoff', 'dependency_unblocked', 'review_requested', 'run_proposed', 'run_refused',
    'run_accepted', 'run_rejected', 'assignment_created', 'mention', 'mode_changed', 'paused', 'resumed', 'finding', 'opportunity')),
  task_id uuid,
  detail jsonb not null default '{}' check (jsonb_typeof(detail) = 'object'),
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, project_id) references projects (organization_id, id),
  foreign key (organization_id, thread_id) references ai_threads (organization_id, id) on delete cascade
);
create index war_room_events_period on war_room_events (organization_id, project_id, created_at desc);

create table war_room_assignments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  project_id uuid not null,
  thread_id uuid not null,
  message_id uuid not null,
  task_id uuid not null,
  target_kind text not null check (target_kind in ('agent', 'membership')),
  agent_id uuid,
  membership_id uuid,
  department text check (department is null or department in ('design', 'marketing', 'seo', 'backend', 'automation')),
  acceptance_criteria text[] not null default '{}' check (cardinality(acceptance_criteria) between 1 and 20),
  last_run_id uuid,
  last_run_status text check (last_run_status is null or last_run_status in ('proposed', 'refused', 'failed', 'completed')),
  last_run_reason text,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, project_id) references projects (organization_id, id),
  foreign key (organization_id, message_id) references ai_messages (organization_id, id) on delete cascade,
  foreign key (organization_id, task_id) references tasks (organization_id, id),
  foreign key (organization_id, agent_id) references agent_identities (organization_id, id),
  foreign key (organization_id, membership_id) references memberships (organization_id, id),
  foreign key (organization_id, last_run_id) references agent_runs (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  check ((target_kind = 'agent') = (agent_id is not null)),
  check ((target_kind = 'membership') = (membership_id is not null))
);
create unique index war_room_assignments_agent_once on war_room_assignments (organization_id, message_id, agent_id) where agent_id is not null;
create unique index war_room_assignments_member_once on war_room_assignments (organization_id, message_id, membership_id) where membership_id is not null;
create index war_room_assignments_project on war_room_assignments (organization_id, project_id, created_at desc);

create table member_notifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  membership_id uuid not null,
  kind text not null check (kind in ('mention', 'assignment')),
  title text not null check (length(title) between 1 and 300),
  body text check (body is null or length(body) <= 2000),
  href text check (href is null or href ~ '^/app/[A-Za-z0-9/_-]*$'),
  source_type text not null,
  source_id uuid not null,
  dedupe_key text not null,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, dedupe_key),
  foreign key (organization_id, membership_id) references memberships (organization_id, id)
);
create index member_notifications_unread on member_notifications (organization_id, membership_id, created_at desc) where read_at is null;

create table war_room_mentions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  thread_id uuid not null,
  message_id uuid not null,
  target_kind text not null check (target_kind in ('agent', 'membership')),
  target_id uuid not null,
  assignment_id uuid,
  notification_id uuid,
  created_at timestamptz not null default now(),
  unique (organization_id, message_id, target_kind, target_id),
  foreign key (organization_id, message_id) references ai_messages (organization_id, id) on delete cascade,
  foreign key (organization_id, assignment_id) references war_room_assignments (organization_id, id),
  foreign key (organization_id, notification_id) references member_notifications (organization_id, id)
);

create table war_room_attachments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  message_id uuid not null,
  ref_kind text not null check (ref_kind in ('artifact', 'task')),
  ref_id uuid not null,
  label text not null check (length(label) between 1 and 300),
  created_at timestamptz not null default now(),
  unique (organization_id, message_id, ref_kind, ref_id),
  foreign key (organization_id, message_id) references ai_messages (organization_id, id) on delete cascade
);

-- ── Team conversations ───────────────────────────────────────────────
create table team_threads (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  kind text not null check (kind in ('direct', 'group')),
  title text check (title is null or length(title) between 1 and 200),
  -- direct: "<smaller membership id>:<larger>", one thread per pair.
  direct_key text,
  idempotency_key text not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, idempotency_key),
  unique (organization_id, direct_key),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  check ((kind = 'direct') = (direct_key is not null)),
  check (kind = 'direct' or title is not null)
);
create index team_threads_recent on team_threads (organization_id, updated_at desc);

create table team_thread_members (
  organization_id uuid not null,
  thread_id uuid not null,
  membership_id uuid not null,
  last_read_seq bigint not null default 0,
  added_by uuid not null,
  added_at timestamptz not null default now(),
  primary key (thread_id, membership_id),
  foreign key (organization_id, thread_id) references team_threads (organization_id, id) on delete cascade,
  foreign key (organization_id, membership_id) references memberships (organization_id, id)
);
create index team_thread_members_by_member on team_thread_members (organization_id, membership_id);

create table team_messages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  thread_id uuid not null,
  author_id uuid not null,
  body text not null check (length(body) between 1 and 8000),
  idempotency_key text not null,
  seq bigint generated always as identity,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, idempotency_key),
  foreign key (organization_id, thread_id) references team_threads (organization_id, id) on delete cascade,
  foreign key (organization_id, author_id) references memberships (organization_id, id)
);
create index team_messages_thread on team_messages (thread_id, seq desc);

-- ── Client Growth Manager ────────────────────────────────────────────
create table growth_memory (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  growth_manager_id uuid not null,
  project_id uuid not null,
  category text not null check (category in ('business', 'goals', 'approved_designs', 'performance', 'feedback', 'experiments', 'budget', 'agreement')),
  title text not null check (length(title) between 1 and 200),
  note text check (note is null or length(note) <= 4000),
  ref_type text check (ref_type is null or ref_type ~ '^[a-z_]{2,40}$'),
  ref_id uuid,
  source text not null check (source in ('activation', 'person', 'check', 'event')),
  recorded_by uuid,
  dedupe_key text not null,
  superseded_at timestamptz,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, dedupe_key),
  foreign key (organization_id, growth_manager_id) references growth_managers (organization_id, id),
  foreign key (organization_id, project_id) references projects (organization_id, id),
  foreign key (organization_id, recorded_by) references memberships (organization_id, id),
  check (note is not null or ref_id is not null),
  check ((source = 'person') = (recorded_by is not null))
);
create index growth_memory_project on growth_memory (organization_id, project_id, category) where superseded_at is null;

create table growth_check_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  project_id uuid not null,
  cadence text not null check (cadence in ('realtime', 'hourly', 'daily', 'weekly', 'monthly')),
  period_key text not null check (length(period_key) between 4 and 40),
  findings integer not null default 0 check (findings >= 0),
  skipped jsonb not null default '[]' check (jsonb_typeof(skipped) = 'array'),
  summary jsonb not null default '{}' check (jsonb_typeof(summary) = 'object'),
  ran_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, project_id, cadence, period_key),
  foreign key (organization_id, project_id) references projects (organization_id, id)
);
create index growth_check_runs_latest on growth_check_runs (organization_id, project_id, cadence, ran_at desc);

create table growth_findings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  project_id uuid not null,
  check_run_id uuid not null,
  area text not null check (area in ('website', 'marketing', 'seo', 'automation', 'crm', 'leads', 'delivery', 'report')),
  check_key text not null check (check_key ~ '^[a-z][a-z0-9_.]{1,60}$'),
  severity text not null check (severity in ('info', 'warning', 'critical')),
  title text not null check (length(title) between 1 and 300),
  detail text check (detail is null or length(detail) <= 4000),
  evidence jsonb not null default '{}' check (jsonb_typeof(evidence) = 'object'),
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (check_run_id, check_key),
  foreign key (organization_id, project_id) references projects (organization_id, id),
  foreign key (organization_id, check_run_id) references growth_check_runs (organization_id, id) on delete cascade
);
create index growth_findings_project on growth_findings (organization_id, project_id, created_at desc);

create table growth_opportunities (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  project_id uuid not null,
  source text not null check (source in ('rule', 'person')),
  rule_key text check (rule_key is null or rule_key ~ '^[a-z][a-z0-9_.]{1,60}$'),
  finding_id uuid,
  area text not null check (area in ('website', 'marketing', 'seo', 'automation', 'crm', 'leads', 'delivery', 'other')),
  title text not null check (length(title) between 1 and 300),
  detail text check (detail is null or length(detail) <= 4000),
  change_kind text not null check (change_kind in ('routine', 'spend', 'strategy', 'sensitive')),
  status text not null default 'open' check (status in ('open', 'approved', 'rejected', 'dismissed', 'done')),
  task_id uuid,
  decided_by uuid,
  decided_at timestamptz,
  decision_note text check (decision_note is null or length(decision_note) <= 2000),
  created_by uuid,
  dedupe_key text not null,
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, dedupe_key),
  foreign key (organization_id, project_id) references projects (organization_id, id),
  foreign key (organization_id, finding_id) references growth_findings (organization_id, id) on delete set null (finding_id),
  foreign key (organization_id, task_id) references tasks (organization_id, id),
  foreign key (organization_id, decided_by) references memberships (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  check ((source = 'person') = (created_by is not null)),
  check ((source = 'rule') = (rule_key is not null)),
  check ((decided_by is null) = (decided_at is null))
);
create index growth_opportunities_project on growth_opportunities (organization_id, project_id, status);

-- Backfill: the references stored at activation become memory records
-- (provenance 'activation'); nothing is copied, only referenced.
insert into growth_memory (organization_id, growth_manager_id, project_id, category, title, ref_type, ref_id, source, dedupe_key)
select g.organization_id, g.id, g.project_id,
       case r.key when 'proposal' then 'agreement' when 'agreement' then 'agreement' when 'scaling_plan' then 'goals' else 'business' end,
       case r.key when 'proposal' then 'Accepted proposal' when 'agreement' then 'Signed agreement' when 'business_plan' then 'Business plan'
                  when 'scaling_plan' then 'Scaling plan' when 'questionnaire' then 'Questionnaire answers' else r.key end,
       case r.key when 'proposal' then 'proposal_version' when 'agreement' then 'agreement_version' when 'business_plan' then 'business_plan_version'
                  when 'scaling_plan' then 'plan_version' when 'questionnaire' then 'questionnaire_submission' else 'record' end,
       r.value::uuid, 'activation', 'gm:' || g.id || ':activation:' || r.key
  from growth_managers g, jsonb_each_text(g.memory_refs) r
 where r.value ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
on conflict do nothing;

-- ── Event notes from task changes (no model call) ────────────────────
create function war_room_event(p_org uuid, p_project uuid, p_task uuid, p_kind text, p_body text, p_detail jsonb) returns void
language plpgsql as $$
declare
  th uuid;
  msg uuid;
begin
  select id into th from ops.ai_threads where organization_id = p_org and idempotency_key = 'warroom:' || p_project;
  if th is null then return; end if;
  insert into ops.ai_messages (organization_id, thread_id, author_kind, kind, body, task_id, idempotency_key)
  values (p_org, th, 'system', 'system', left(p_body, 8000), null, 'warroom:' || p_project || ':evt:' || gen_random_uuid())
  returning id into msg;
  update ops.ai_threads set updated_at = now() where id = th;
  insert into ops.war_room_events (organization_id, project_id, thread_id, message_id, kind, task_id, detail)
  values (p_org, p_project, th, msg, p_kind, p_task, coalesce(p_detail, '{}'::jsonb));
end $$;

create function war_room_assignee_name(p_kind text, p_id uuid) returns text language sql stable as $$
  select case
    when p_kind is null then 'nobody'
    when p_kind = 'agent' then coalesce((select name from ops.agent_identities where id = p_id), 'an agent')
    else coalesce((select coalesce(display_name, email) from ops.memberships where id = p_id), 'a team member') end
$$;

create function war_room_task_trigger() returns trigger language plpgsql as $$
declare
  labels jsonb := '{"todo":"waiting","in_progress":"in progress","blocked":"blocked","in_review":"in review","done":"done","cancelled":"cancelled"}';
  dep record;
begin
  if new.status is distinct from old.status then
    if new.status = 'in_review' then
      perform ops.war_room_event(new.organization_id, new.project_id, new.id, 'review_requested',
        'Review requested: “' || new.title || '” is ready for review.', jsonb_build_object('from', old.status, 'to', new.status));
    else
      perform ops.war_room_event(new.organization_id, new.project_id, new.id, 'status_changed',
        '“' || new.title || '” moved from ' || (labels->>old.status) || ' to ' || (labels->>new.status) || '.', jsonb_build_object('from', old.status, 'to', new.status));
    end if;
    if new.status = 'done' then
      for dep in
        select t.id, t.title from ops.task_dependencies d join ops.tasks t on t.id = d.task_id
         where d.organization_id = new.organization_id and d.depends_on_task_id = new.id and t.status not in ('done', 'cancelled')
           and not exists (select 1 from ops.task_dependencies d2 join ops.tasks p on p.id = d2.depends_on_task_id
                            where d2.task_id = t.id and p.id <> new.id and p.status not in ('done', 'cancelled'))
      loop
        perform ops.war_room_event(new.organization_id, new.project_id, dep.id, 'dependency_unblocked',
          'Dependency unblocked: “' || dep.title || '” can start now that “' || new.title || '” is done.', jsonb_build_object('unblocked_by', new.id));
      end loop;
    end if;
  end if;
  if new.assignee_kind is distinct from old.assignee_kind or new.assignee_id is distinct from old.assignee_id then
    perform ops.war_room_event(new.organization_id, new.project_id, new.id, 'handoff',
      'Handoff: “' || new.title || '” moved from ' || ops.war_room_assignee_name(old.assignee_kind, old.assignee_id) || ' to '
        || ops.war_room_assignee_name(new.assignee_kind, new.assignee_id) || '.',
      jsonb_build_object('from_kind', old.assignee_kind, 'from_id', old.assignee_id, 'to_kind', new.assignee_kind, 'to_id', new.assignee_id));
  end if;
  return new;
end $$;

create trigger tasks_war_room_events after update of status, assignee_kind, assignee_id on tasks
  for each row execute function war_room_task_trigger();
