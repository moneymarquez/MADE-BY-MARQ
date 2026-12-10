-- 0019 Academy practicals: certification requires DEMONSTRATED execution
-- with human-verified results in a safe practice environment (D-30, D-31,
-- D-39). Explaining a task (the scenario evaluation) is no longer enough.
--
-- - academy_practicals: a versioned practical exam per agent capability or
--   per catalog item code. Scenario, evidence checklist, pass criteria and
--   an attempt limit per window. Draft until the owner approves the exact
--   content hash (approval kind `academy_practical`).
-- - academy_practical_attempts: one sitting by one agent, executed as a
--   task in a PRACTICE project (the client must be is_demo; enforced by a
--   trigger as well as in code), with the evidence produced, automatic
--   checks, a human verifier's per-criterion verdicts, score and result.
-- - agent_capabilities gains the certification record: the passing attempt,
--   certified_at and expires_at (default 12 months).
-- - agent_identities gains a jsonb profile (responsibilities, approved tools,
--   knowledge, SOP refs, escalation rules, quality standards).
-- Numbered 0019: 0018 is reserved for the sibling task desk branch; this
-- migration does not depend on it. Additive, apart from the approvals kind
-- check, which gains `academy_practical` only.
set search_path = ops;

create table academy_practicals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  key text not null check (key ~ '^[a-z][a-z0-9-]{1,60}$'),
  version integer not null check (version >= 1),
  title text not null,
  -- Exactly one target: an agent capability, or a catalog item code.
  capability text check (capability in ('draft_task_output', 'draft_proposal', 'draft_outreach', 'capture_dispatch', 'summarize')),
  catalog_code text,
  scenario jsonb not null,               -- {brief, taskTitle, taskDescription}
  evidence_checklist jsonb not null,     -- [{key, description}]
  pass_criteria jsonb not null,          -- [{key, description}]
  max_attempts integer not null default 3 check (max_attempts between 1 and 20),
  window_days integer not null default 90 check (window_days between 1 and 730),
  certification_months integer not null default 12 check (certification_months between 1 and 36),
  status text not null default 'draft' check (status in ('draft', 'approved', 'retired', 'rejected')),
  content_hash text not null,
  created_by uuid not null,
  approved_by uuid,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, key, version),
  check ((capability is null) <> (catalog_code is null)),
  check (jsonb_typeof(evidence_checklist) = 'array' and jsonb_array_length(evidence_checklist) >= 1),
  check (jsonb_typeof(pass_criteria) = 'array' and jsonb_array_length(pass_criteria) >= 1)
);
create unique index academy_practicals_one_approved on academy_practicals (organization_id, key) where status = 'approved';

create table academy_practical_attempts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  practical_id uuid not null,
  agent_id uuid not null,
  sop_version_id uuid not null,          -- the approved SOP the agent sat under
  client_id uuid not null,               -- must be a practice (is_demo) client
  project_id uuid not null,
  task_id uuid not null,
  run_id uuid,                           -- the agent run that executed the task
  status text not null default 'in_progress' check (status in ('in_progress', 'submitted', 'passed', 'failed', 'abandoned')),
  evidence jsonb not null default '{}',  -- {checklistKey: {ref, note}}
  auto_checks jsonb not null default '[]',
  verdicts jsonb not null default '[]',  -- [{key, passed, note}] by a human
  score numeric check (score between 0 and 1),
  result text check (result in ('pass', 'fail')),
  started_by uuid not null,
  verified_by uuid,
  self_verified boolean not null default false,
  started_at timestamptz not null default now(),
  submitted_at timestamptz,
  verified_at timestamptz,
  unique (organization_id, id),
  foreign key (organization_id, practical_id) references academy_practicals (organization_id, id),
  foreign key (organization_id, agent_id) references agent_identities (organization_id, id),
  foreign key (organization_id, sop_version_id) references sop_versions (organization_id, id),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, project_id, task_id) references tasks (organization_id, project_id, id),
  foreign key (organization_id, run_id) references agent_runs (organization_id, id),
  check ((result is null) = (verified_at is null)),
  check (result is null or verified_by is not null)
);
create index academy_attempts_agent on academy_practical_attempts (organization_id, agent_id, practical_id, started_at desc);

-- Defence in depth: a practical can only ever run against a practice client.
create function practical_attempt_demo_only() returns trigger language plpgsql as $$
begin
  if not exists (select 1 from ops.clients c where c.id = new.client_id and c.is_demo) then
    raise exception 'practical attempts run only in practice (is_demo) clients' using errcode = '23514', constraint = 'practical_attempt_demo_only';
  end if;
  return new;
end $$;
create trigger practical_attempt_demo_only before insert or update of client_id on academy_practical_attempts
  for each row execute function practical_attempt_demo_only();

-- The certification record lives on the existing capability row.
alter table agent_capabilities
  add column practical_attempt_id uuid,
  add column certified_at timestamptz,
  add column expires_at timestamptz,
  add foreign key (organization_id, practical_attempt_id) references academy_practical_attempts (organization_id, id);

alter table agent_identities add column profile jsonb not null default '{}';

alter table approvals drop constraint approvals_kind_check;
alter table approvals add constraint approvals_kind_check check (kind in (
  'proposal', 'agreement_send', 'countersign', 'delivery_release', 'outreach_send', 'plan',
  'capability', 'import_apply', 'manual_onboarding', 'access_grant', 'questionnaire_send', 'document_send',
  'diagnostic', 'question_module', 'catalog_version', 'module_version', 'execution_grant', 'workflow_run', 'academy_practical'));

-- Owner decision (#47): while the owner is the only owner or manager, they may
-- verify their own practice runs (recorded as self-verified). The owner can
-- turn this off once staff exist; then someone else must always verify.
alter table organizations add column academy_self_verify boolean not null default true;
