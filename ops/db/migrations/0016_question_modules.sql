-- 0016 Question modules and adaptive questionnaires (DEV-126; plan M-116,
-- the question_modules part; spec 12 §2, §11; owner decision D-36).
--
-- - question_modules: versioned, owner-approvable packages of questions.
--   kind core / situation / business_model / playbook / custom. Which
--   modules apply to a business is declared in `applies_when` (conditions
--   over the business profile: situations, business-model tags, size band,
--   customer types, NAICS prefix, industry keywords). There is no industry
--   list anywhere: a business that matches no playbook still gets the core,
--   its situation modules and its business-model modules.
--   Questions are jsonb, validated in server/ops/adaptive.ts. A retired
--   question key is never asked again and never reused.
--   Only an `approved` version is ever used; approval is owner-only,
--   hash-bound, through the approvals table (new kind `question_module`).
-- - adaptive_questionnaires: one composed, pinned question set per
--   engagement, filled in by staff with the client. It records the profile
--   version and every module version it was composed from (provenance:
--   the jsonb snapshot plus adaptive_questionnaire_modules with foreign
--   keys). It is kept apart from questionnaire_submissions on purpose:
--   a submitted questionnaire_submission is the questionnaire stage gate
--   and feeds the analysis job, and this change must not move either.
-- Additive only.
set search_path = ops;

create table question_modules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  key text not null check (key ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  version integer not null check (version >= 1),
  status text not null default 'draft' check (status in ('draft', 'approved', 'retired')),
  kind text not null check (kind in ('core', 'situation', 'business_model', 'playbook', 'custom')),
  title text not null check (length(btrim(title)) between 1 and 200),
  applies_when jsonb not null default '{}' check (jsonb_typeof(applies_when) = 'object'),
  questions jsonb not null check (jsonb_typeof(questions) = 'array'),
  retired_keys text[] not null default '{}',
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  source text not null default 'staff' check (source in ('system', 'staff', 'agent')),
  created_by uuid,
  approved_by uuid,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, key, version),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  foreign key (organization_id, approved_by) references memberships (organization_id, id),
  check (source = 'system' or created_by is not null),
  check (status = 'draft' or (approved_by is not null and approved_at is not null))
);
create unique index question_modules_one_approved on question_modules (organization_id, key) where status = 'approved';

create table adaptive_questionnaires (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  engagement_id uuid not null,
  profile_version integer not null,
  mode text not null default 'staff' check (mode in ('staff')),
  questions jsonb not null check (jsonb_typeof(questions) = 'array'),
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  module_versions jsonb not null check (jsonb_typeof(module_versions) = 'array'),
  answers jsonb not null default '{}' check (jsonb_typeof(answers) = 'object'),
  status text not null default 'draft' check (status in ('draft', 'submitted')),
  submitted_by uuid,
  submitted_at timestamptz,
  prefilled_diagnostic_id uuid,
  prefilled_at timestamptz,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, client_id, engagement_id) references engagements (organization_id, client_id, id),
  foreign key (organization_id, client_id, profile_version) references business_profiles (organization_id, client_id, version),
  foreign key (organization_id, prefilled_diagnostic_id) references diagnostics (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  foreign key (organization_id, submitted_by) references memberships (organization_id, id),
  check (status <> 'submitted' or (submitted_at is not null and submitted_by is not null)),
  check (prefilled_diagnostic_id is null or status = 'submitted')
);
create unique index adaptive_questionnaires_one_open on adaptive_questionnaires (organization_id, engagement_id) where status = 'draft';
create index adaptive_questionnaires_engagement on adaptive_questionnaires (engagement_id);

create table adaptive_questionnaire_modules (
  organization_id uuid not null,
  questionnaire_id uuid not null,
  module_id uuid not null,
  primary key (questionnaire_id, module_id),
  foreign key (organization_id, questionnaire_id) references adaptive_questionnaires (organization_id, id) on delete cascade,
  foreign key (organization_id, module_id) references question_modules (organization_id, id)
);

alter table approvals drop constraint approvals_kind_check;
alter table approvals add constraint approvals_kind_check check (kind in (
  'proposal', 'agreement_send', 'countersign', 'delivery_release', 'outreach_send', 'plan',
  'capability', 'import_apply', 'manual_onboarding', 'access_grant', 'questionnaire_send', 'document_send',
  'diagnostic', 'question_module'));
