set search_path = ops;
drop table if exists registry_facts;
drop table if exists task_authorization_links;
drop table if exists task_authorizations;
drop table if exists task_guide_progress;
alter table business_plan_versions
  drop constraint if exists business_plan_versions_approval_check,
  drop constraint if exists business_plan_versions_approved_by_fk,
  drop column if exists approved_hash,
  drop column if exists approved_at,
  drop column if exists approved_by,
  drop column if exists generation,
  drop column if exists provenance,
  drop column if exists departments,
  drop column if exists milestones,
  drop column if exists objectives;
drop table if exists questionnaire_generations;
