-- Merged after 0018_task_desk: the kind list keeps 0018's workflow_run.
set search_path = ops;
-- Rolling back removes practicals, attempts, the certification columns and
-- the agent profile, every approval of kind `academy_practical`, and
-- restores 0017's approvals kind list.
delete from approvals where kind = 'academy_practical';
alter table approvals drop constraint approvals_kind_check;
alter table approvals add constraint approvals_kind_check check (kind in (
  'proposal', 'agreement_send', 'countersign', 'delivery_release', 'outreach_send', 'plan',
  'capability', 'import_apply', 'manual_onboarding', 'access_grant', 'questionnaire_send', 'document_send',
  'diagnostic', 'question_module', 'catalog_version', 'module_version', 'execution_grant', 'workflow_run'));
alter table organizations drop column if exists academy_self_verify;
alter table agent_identities drop column if exists profile;
alter table agent_capabilities drop column if exists practical_attempt_id;
alter table agent_capabilities drop column if exists certified_at;
alter table agent_capabilities drop column if exists expires_at;
drop table if exists academy_practical_attempts;
drop function if exists practical_attempt_demo_only();
drop table if exists academy_practicals;
