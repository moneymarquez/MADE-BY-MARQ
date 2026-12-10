set search_path = ops;
-- Rolling back removes workflow runs and their approvals, turns tasks that
-- came from a run into ordinary manual tasks (the work and its evidence
-- stay), drops the Task Desk catalog fields and restores 0017's lists.
drop table if exists workflow_runs;
delete from approvals where kind = 'workflow_run';
alter table approvals drop constraint approvals_kind_check;
alter table approvals add constraint approvals_kind_check check (kind in (
  'proposal', 'agreement_send', 'countersign', 'delivery_release', 'outreach_send', 'plan',
  'capability', 'import_apply', 'manual_onboarding', 'access_grant', 'questionnaire_send', 'document_send',
  'diagnostic', 'question_module', 'catalog_version', 'module_version', 'execution_grant'));
update tasks set origin = 'manual' where origin = 'workflow';
alter table tasks drop constraint tasks_origin_check;
alter table tasks add constraint tasks_origin_check check (origin in ('manual', 'milestone', 'dispatch', 'revision', 'service'));
alter table catalog_item_versions
  drop column if exists applicability,
  drop column if exists required_information,
  drop column if exists prerequisites,
  drop column if exists manual_instructions,
  drop column if exists ai_instructions,
  drop column if exists providers,
  drop column if exists approval_requirements,
  drop column if exists completion_evidence,
  drop column if exists training_requirements,
  drop column if exists known_gaps,
  drop column if exists implementation_status,
  drop column if exists verification_status,
  drop column if exists source_classification,
  drop column if exists agent_action_class;
drop index if exists catalog_items_source_id;
alter table catalog_items
  drop column if exists audience,
  drop column if exists department,
  drop column if exists group_name,
  drop column if exists source_id;
