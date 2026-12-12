-- 0047 Project status updates from the studio sender (issue #63).
--
-- - deliveries.kind gains 'project_update': an owner-written status update
--   for one project, sent by email to a contact of that project's client.
--   Every existing kind is kept.
-- - deliveries.project_id links an update to its project (history on the
--   project page). Null for every other kind.
-- - deliveries.sender_from / sender_reply_to record the From and Reply-To
--   the update was previewed and sent with (the studio sender, or
--   OPS_EMAIL_FROM when the studio sender is not set). Null for kinds that
--   use the default sender.
-- Additive only. Nothing is sent by this migration.
set search_path = ops;

alter table deliveries drop constraint deliveries_kind_check;
alter table deliveries add constraint deliveries_kind_check check (kind in (
  'document', 'calendar_link', 'questionnaire_link', 'outreach', 'release_notice', 'client_invite', 'project_update'));

alter table deliveries
  add column project_id uuid references projects (id),
  add column sender_from text check (sender_from is null or length(sender_from) <= 320),
  add column sender_reply_to text check (sender_reply_to is null or length(sender_reply_to) <= 320);
alter table deliveries add constraint deliveries_project_update_project
  check (kind <> 'project_update' or project_id is not null);

create index deliveries_project_idx on deliveries (project_id, created_at desc) where project_id is not null;
