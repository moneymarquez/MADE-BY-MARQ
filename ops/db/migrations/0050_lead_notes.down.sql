set search_path = ops;
-- Rolls back 0050. Refuses while any lead note has text, so nobody loses
-- notes they wrote.
do $$
begin
  if exists (select 1 from lie_lead_notes where body <> '') then
    raise exception 'ops.lie_lead_notes has notes people wrote; export or clear them before rolling back 0050';
  end if;
end $$;
drop table if exists lie_lead_notes;
