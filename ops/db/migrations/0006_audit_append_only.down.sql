set search_path = ops;
drop trigger if exists audit_events_no_truncate on audit_events;
drop trigger if exists audit_events_append_only on audit_events;
drop function if exists audit_events_append_only();
