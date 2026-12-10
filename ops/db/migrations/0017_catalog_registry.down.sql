set search_path = ops;
-- Rolling back removes the catalog, the module registry, connectors,
-- installations, execution grants and usage, every approval of the new
-- kinds and every catalog/module import batch, then restores the previous
-- kind and import-source lists (DEV-125's list plus the sibling 0016's
-- `question_module`).
delete from approvals where kind in ('catalog_version', 'module_version', 'execution_grant');
alter table approvals drop constraint approvals_kind_check;
alter table approvals add constraint approvals_kind_check check (kind in (
  'proposal', 'agreement_send', 'countersign', 'delivery_release', 'outreach_send', 'plan',
  'capability', 'import_apply', 'manual_onboarding', 'access_grant', 'questionnaire_send', 'document_send',
  'diagnostic', 'question_module'));
drop table if exists execution_usage;
drop table if exists execution_grants;
drop trigger if exists module_transitions_append_only on module_transitions;
drop table if exists module_transitions;
drop function if exists module_transitions_append_only();
drop table if exists installation_connectors;
drop table if exists client_module_installations;
drop table if exists integration_connectors;
drop table if exists automation_module_versions;
drop table if exists automation_modules;
drop table if exists catalog_item_versions;
drop table if exists catalog_items;
drop table if exists service_families;
delete from import_batches where source in ('catalog_items', 'automation_modules');
alter table import_batches drop constraint import_batches_source_check;
alter table import_batches add constraint import_batches_source_check check (source in ('website_legacy', 'csv', 'manual'));
