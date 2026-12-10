set search_path = ops;
alter table appointments drop column if exists conference_status;
-- Google appointments stay as records; they are relabelled `internal`.
update appointments set provider = 'internal' where provider = 'google';
alter table appointments drop constraint appointments_provider_check;
alter table appointments add constraint appointments_provider_check check (provider in ('fixture', 'internal', 'legacy_website'));
drop table if exists calendar_sync;
drop table if exists slot_holds;
drop function if exists slot_holds_no_overlap();
drop table if exists oauth_states;
drop table if exists calendar_connections;
