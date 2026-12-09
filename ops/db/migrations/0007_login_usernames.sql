-- 0007 Sign-in usernames. A username is only a label that the server maps
-- to the account's email before the IdP checks the password; it carries no
-- privilege. Role and status still come from the membership on every
-- request. The username travels with the invitation and is copied to the
-- membership when the invitation is claimed.
set search_path = ops;

alter table invitations add column username text
  check (username is null or username ~ '^[a-z][a-z0-9_.-]{2,31}$');
alter table memberships add column username text
  check (username is null or username ~ '^[a-z][a-z0-9_.-]{2,31}$');

-- One live holder per username: a membership that is not offboarded, or an
-- open invitation (the bootstrap revokes older open ones before inserting).
create unique index memberships_username_live on memberships (username)
  where username is not null and status <> 'offboarded';
create unique index invitations_username_open on invitations (username)
  where username is not null and claimed_at is null and revoked_at is null;
