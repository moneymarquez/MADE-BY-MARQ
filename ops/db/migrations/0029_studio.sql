-- 0029 Onboarding lifecycle and Studio (master brief §6, §7, §8; W2).
-- Additive only. Ships EMPTY: no rows are seeded.
--
-- - tasks.department: an optional explicit department (Design, Marketing,
--   SEO, Backend, Automation). ops.task_department(task) returns it, or
--   derives it from the generated plan item's role, the task's catalog
--   item department, or the assigned agent's role folder. Null = unknown,
--   shown as "No department" (never guessed).
-- - onboarding_discovery: what the owner typed after a discovery chat.
-- - business_plan_versions: the §6 business plan as versioned documents
--   (every save is a new version based on a specific prior version).
-- - questionnaire_reviews: the owner reviewed a questionnaire version for
--   this profile. A private link can be created only after a review; the
--   link's message stays a delivery draft (nothing is sent from here).
-- - project_activations: the explicit owner start. One per engagement.
--   The gate (approved proposal, completed onboarding, signed agreement,
--   verified payment, or an owner waiver under readiness.ts) is enforced
--   in server/ops/onboarding-flow.ts.
-- - growth_managers: the persistent, scoped Client Growth Manager identity
--   created at activation (an agent identity with no running model).
-- - job_takeovers / studio_lessons / studio_task_notes: owner takeover of a
--   job (snapshot, pause, manual edits, return) and lessons that wait for
--   Academy review (never promoted automatically).
set search_path = ops;

alter table tasks add column department text check (department is null or department in ('design', 'marketing', 'seo', 'backend', 'automation'));

create or replace function ops.department_of_label(label text) returns text language sql immutable as $$
  select case
    when label is null then null
    when lower(label) in ('design', 'design studio') or lower(label) like 'design%' then 'design'
    when lower(label) in ('marketing') or lower(label) like 'marketing%' then 'marketing'
    when lower(label) in ('seo', 'seo & local presence') or lower(label) like 'seo%' then 'seo'
    when lower(label) like 'backend%' or lower(label) like 'commerce%' then 'backend'
    when lower(label) like 'automation%' then 'automation'
    else null end
$$;

create or replace function ops.task_department(t ops.tasks) returns text language sql stable as $$
  select coalesce(
    t.department,
    (select ops.department_of_label(pv.provenance->'generated'->'items'->t.origin_ref->>'role')
       from ops.plan_versions pv
      where t.origin = 'milestone' and t.origin_ref is not null and pv.project_id = t.project_id
        and pv.status in ('approved', 'superseded') and (pv.provenance->'generated'->'items') ? t.origin_ref
      order by pv.version desc limit 1),
    (select ops.department_of_label(ci.department)
       from ops.plan_versions pv join ops.catalog_items ci
         on ci.organization_id = pv.organization_id and ci.code = pv.provenance->'generated'->'items'->t.origin_ref->>'catalogCode'
      where t.origin = 'milestone' and t.origin_ref is not null and pv.project_id = t.project_id
        and pv.status in ('approved', 'superseded') and (pv.provenance->'generated'->'items') ? t.origin_ref
      order by pv.version desc limit 1),
    (select ops.department_of_label(ci.department)
       from ops.workflow_runs wr join ops.catalog_items ci on ci.id = wr.catalog_item_id
      where wr.task_id = t.id order by wr.created_at desc limit 1),
    (select ops.department_of_label(f.role_key)
       from ops.agent_identities a join ops.role_folders f on f.id = a.role_folder_id
      where t.assignee_kind = 'agent' and a.id = t.assignee_id)
  )
$$;

create table onboarding_discovery (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  engagement_id uuid not null,
  topic text not null check (topic in ('discussed', 'liked', 'goal', 'concern', 'other')),
  body text not null check (length(btrim(body)) between 1 and 8000),
  author_membership_id uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, client_id, engagement_id) references engagements (organization_id, client_id, id),
  foreign key (organization_id, author_membership_id) references memberships (organization_id, id)
);
create index onboarding_discovery_eng on onboarding_discovery (organization_id, engagement_id, created_at desc);

create table business_plan_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  engagement_id uuid not null,
  version integer not null check (version >= 1),
  based_on_version integer,
  sections jsonb not null check (jsonb_typeof(sections) = 'object'),
  status text not null default 'draft' check (status in ('draft', 'ready')),
  change_summary text not null check (length(btrim(change_summary)) between 1 and 300),
  content_hash text not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, engagement_id, version),
  foreign key (organization_id, client_id, engagement_id) references engagements (organization_id, client_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id)
);

create table questionnaire_reviews (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  engagement_id uuid not null,
  questionnaire_version_id uuid not null,
  note text,
  reviewed_by uuid not null,
  reviewed_at timestamptz not null default now(),
  link_id uuid,
  unique (organization_id, id),
  unique (organization_id, engagement_id, questionnaire_version_id),
  foreign key (organization_id, client_id, engagement_id) references engagements (organization_id, client_id, id),
  foreign key (organization_id, reviewed_by) references memberships (organization_id, id)
);

create table project_activations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  engagement_id uuid not null,
  project_id uuid not null,
  activated_by uuid not null,
  -- The readiness facts at the moment of activation (met / waived per requirement).
  readiness jsonb not null,
  override boolean not null default false,
  override_reason text,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, engagement_id),
  unique (organization_id, project_id),
  foreign key (organization_id, client_id, engagement_id) references engagements (organization_id, client_id, id),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, activated_by) references memberships (organization_id, id),
  check (not override or length(btrim(coalesce(override_reason, ''))) >= 10)
);

create table growth_managers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  agent_id uuid not null,
  war_room_thread_id uuid,
  -- References to the records the manager may read (never copies of them).
  memory_refs jsonb not null default '{}' check (jsonb_typeof(memory_refs) = 'object'),
  current_focus text,
  last_review_at timestamptz,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, project_id),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, agent_id) references agent_identities (organization_id, id),
  foreign key (organization_id, war_room_thread_id) references ai_threads (organization_id, id)
);

create table job_takeovers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  project_id uuid not null,
  task_id uuid not null,
  taken_by uuid not null,
  reason text not null check (length(btrim(reason)) between 5 and 2000),
  status text not null default 'active' check (status in ('active', 'returned')),
  -- The task as it was when the owner took over (the preserved version).
  snapshot jsonb not null,
  -- Agent workflow runs paused by the takeover: [{id, status}] to restore.
  paused_runs jsonb not null default '[]' check (jsonb_typeof(paused_runs) = 'array'),
  edits jsonb not null default '[]' check (jsonb_typeof(edits) = 'array'),
  return_note text,
  returned_by uuid,
  returned_at timestamptz,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, project_id, task_id) references tasks (organization_id, project_id, id),
  foreign key (organization_id, taken_by) references memberships (organization_id, id),
  check ((status = 'returned') = (returned_at is not null))
);
create unique index job_takeovers_one_active on job_takeovers (organization_id, task_id) where status = 'active';

create table studio_lessons (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  scope text not null check (scope in ('client', 'department', 'agency')),
  client_id uuid,
  department text check (department is null or department in ('design', 'marketing', 'seo', 'backend', 'automation')),
  takeover_id uuid,
  task_id uuid,
  body text not null check (length(btrim(body)) between 5 and 4000),
  -- Lessons wait for Academy review; nothing here promotes one.
  status text not null default 'in_review' check (status in ('in_review', 'accepted', 'rejected')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, takeover_id) references job_takeovers (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  check (scope <> 'client' or client_id is not null),
  check (scope <> 'department' or department is not null)
);

create table studio_task_notes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  project_id uuid not null,
  task_id uuid not null,
  body text not null check (length(btrim(body)) between 1 and 4000),
  author_membership_id uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, project_id, task_id) references tasks (organization_id, project_id, id),
  foreign key (organization_id, author_membership_id) references memberships (organization_id, id)
);
create index studio_task_notes_task on studio_task_notes (organization_id, task_id, created_at desc);
