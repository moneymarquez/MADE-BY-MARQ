set search_path = ops;
-- Refuses to roll back while project updates exist: removing the kind would
-- otherwise have to delete the record of messages sent to clients.
do $$
begin
  if exists (select 1 from deliveries where kind = 'project_update') then
    raise exception 'ops.deliveries has project_update rows; export or remove them before rolling back 0047';
  end if;
end $$;
drop index if exists deliveries_project_idx;
alter table deliveries drop constraint if exists deliveries_project_update_project;
alter table deliveries drop column if exists sender_reply_to;
alter table deliveries drop column if exists sender_from;
alter table deliveries drop column if exists project_id;
alter table deliveries drop constraint deliveries_kind_check;
alter table deliveries add constraint deliveries_kind_check check (kind in (
  'document', 'calendar_link', 'questionnaire_link', 'outreach', 'release_notice', 'client_invite'));
