set search_path = ops;
-- Rolls back 0056. Refuses while a sprint exists, so no sprint history is
-- lost by accident: turn OPS_FLAG_SPRINT off instead (the panel hides and
-- the rows stay). Delete the rows on purpose first if a rollback is wanted.
do $$
begin
  if exists (select 1 from owner_sprints) then
    raise exception 'ops.owner_sprints has rows; turn OPS_FLAG_SPRINT off instead, or remove the sprint rows on purpose before rolling back 0056';
  end if;
end $$;
drop table if exists owner_sprint_events;
drop table if exists owner_sprint_days;
drop table if exists owner_sprints;
