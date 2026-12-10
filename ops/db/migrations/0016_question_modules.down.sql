set search_path = ops;
-- Rolling back removes question modules, adaptive questionnaires and every
-- approval of kind `question_module`, then restores the 0015 kind list.
-- Diagnostic findings prefilled from a questionnaire stay (they are rows of
-- the diagnostic, labelled `assumption` or `unknown`).
delete from approvals where kind = 'question_module';
alter table approvals drop constraint approvals_kind_check;
alter table approvals add constraint approvals_kind_check check (kind in (
  'proposal', 'agreement_send', 'countersign', 'delivery_release', 'outreach_send', 'plan',
  'capability', 'import_apply', 'manual_onboarding', 'access_grant', 'questionnaire_send', 'document_send',
  'diagnostic'));
drop table if exists adaptive_questionnaire_modules;
drop table if exists adaptive_questionnaires;
drop table if exists question_modules;
