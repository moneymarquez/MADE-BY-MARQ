-- 0006 Audit events are append-only (ported in spirit from ecodemarq
-- audit_events_append_only). Update and delete are rejected for every role
-- that does not own the table; retention is an explicit, reviewed migration.
set search_path = ops;

create function audit_events_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'audit_events is append-only (% refused)', tg_op using errcode = 'insufficient_privilege';
end $$;

create trigger audit_events_append_only
  before update or delete on audit_events
  for each row execute function audit_events_append_only();

create trigger audit_events_no_truncate
  before truncate on audit_events
  for each statement execute function audit_events_append_only();
