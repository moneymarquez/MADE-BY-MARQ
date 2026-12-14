set search_path = ops;
-- Rolls back 0049. Refuses while pasted owner numbers or DNC imports exist,
-- so nobody loses numbers they typed in or a registry import.
do $$
begin
  if exists (select 1 from lie_owner_phones where source = 'manual') then
    raise exception 'ops.lie_owner_phones has numbers people added; export or remove them before rolling back 0049';
  end if;
  if exists (select 1 from lie_dnc_imports) then
    raise exception 'ops.lie_dnc_imports has registry imports; remove them before rolling back 0049';
  end if;
end $$;
alter table lie_call_attempts drop column if exists owner_phone_id;
drop table if exists lie_dnc_numbers;
drop table if exists lie_dnc_imports;
drop table if exists lie_owner_phones;
