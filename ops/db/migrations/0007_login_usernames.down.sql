set search_path = ops;
drop index if exists invitations_username_open;
drop index if exists memberships_username_live;
alter table memberships drop column if exists username;
alter table invitations drop column if exists username;
