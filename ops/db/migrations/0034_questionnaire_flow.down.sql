set search_path = ops;
drop table if exists questionnaire_files;
drop index if exists questionnaire_submissions_team_one;
alter table questionnaire_submissions
  drop constraint if exists questionnaire_submissions_entered_by,
  drop constraint if exists questionnaire_submissions_team_entry,
  drop column if exists resume_key,
  drop column if exists entered_by,
  drop column if exists entry_channel;
