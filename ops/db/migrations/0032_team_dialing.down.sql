alter table invitations drop column if exists paperwork;
alter table invitations drop column if exists track;
drop table if exists team_external_actions;
drop table if exists team_documents;
drop table if exists team_onboarding;
drop table if exists dialing_policies;
