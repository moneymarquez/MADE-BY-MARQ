-- 0008 An invitation's setup link creates at most one account. The first
-- sign-up locks the invitation in the same statement that checks it is
-- open, so a second sign-up on the same link is refused. The lock is
-- released only if the identity provider did not create the account.
set search_path = ops;

alter table invitations add column signup_started_at timestamptz;
