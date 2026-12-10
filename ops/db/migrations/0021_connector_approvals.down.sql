set search_path = ops;
-- Rolling back removes the authorization store, the sealed per-client
-- credentials and every approval of the N-02 kinds, then restores 0019's
-- approvals kind list (0017's list + 0018's `workflow_run` + 0019's
-- `academy_practical`).
drop table if exists connector_action_authorizations;
drop table if exists installation_credentials;
delete from approvals where kind in ('ad_change', 'publish', 'dns_change');
alter table approvals drop constraint approvals_kind_check;
alter table approvals add constraint approvals_kind_check check (kind in (
  'proposal', 'agreement_send', 'countersign', 'delivery_release', 'outreach_send', 'plan',
  'capability', 'import_apply', 'manual_onboarding', 'access_grant', 'questionnaire_send', 'document_send',
  'diagnostic', 'question_module', 'catalog_version', 'module_version', 'execution_grant', 'workflow_run', 'academy_practical'));
