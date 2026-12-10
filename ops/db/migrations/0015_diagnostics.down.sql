set search_path = ops;
-- Rolling back removes business profiles, diagnostics and their rows, and
-- every approval of kind `diagnostic`, then restores the previous kind list.
delete from approvals where kind = 'diagnostic';
alter table approvals drop constraint approvals_kind_check;
alter table approvals add constraint approvals_kind_check check (kind in (
  'proposal', 'agreement_send', 'countersign', 'delivery_release', 'outreach_send', 'plan',
  'capability', 'import_apply', 'manual_onboarding', 'access_grant', 'questionnaire_send', 'document_send'));
drop table if exists diagnostic_roadmap_items;
drop table if exists diagnostic_recommendations;
drop table if exists diagnostic_findings;
drop table if exists diagnostics;
drop table if exists business_profiles;
