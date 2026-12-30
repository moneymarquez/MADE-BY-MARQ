set search_path = ops;
-- Rolls back 0055. Refuses while an approved version carries terms or a
-- cost breakdown, so no approved package loses what the owner approved.
do $$
begin
  if exists (select 1 from catalog_item_versions where status = 'approved' and (terms is not null or cost_breakdown <> '[]'::jsonb)) then
    raise exception 'approved catalog versions carry package terms or a cost breakdown; retire them before rolling back 0055';
  end if;
end $$;
alter table catalog_item_versions drop column if exists terms, drop column if exists cost_breakdown;
