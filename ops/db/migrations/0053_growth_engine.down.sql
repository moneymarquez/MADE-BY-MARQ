set search_path = ops;
-- Rolls back 0053. Refuses while any growth approval is still pending, so a
-- decision the owner is looking at never disappears silently. Decided
-- approvals of kind growth_batch are removed with the kind.
do $$
begin
  if exists (select 1 from ops.approvals where kind = 'growth_batch' and status = 'pending') then
    raise exception 'pending growth approvals exist: decide or invalidate them before rolling back 0053';
  end if;
end $$;
delete from approvals where kind = 'growth_batch';
do $$
declare def text;
begin
  select pg_get_constraintdef(oid) into def from pg_constraint where conname = 'approvals_kind_check' and conrelid = 'ops.approvals'::regclass;
  if def is null or position('''growth_batch''' in def) = 0 then return; end if;
  def := replace(def, ', ''growth_batch''::text', '');
  execute 'alter table ops.approvals drop constraint approvals_kind_check';
  execute 'alter table ops.approvals add constraint approvals_kind_check ' || def;
end $$;
drop table if exists ge_replies;
drop table if exists ge_decision_states;
drop table if exists ge_commands;
drop table if exists ge_spend;
alter table if exists ge_actions drop constraint if exists ge_actions_organization_id_batch_id_fkey;
drop table if exists ge_batches;
drop table if exists ge_actions;
drop table if exists ge_reviews;
drop table if exists ge_artifacts;
drop table if exists ge_jobs;
drop table if exists ge_policy_history;
drop table if exists ge_capabilities;
drop table if exists ge_channels;
drop table if exists ge_settings;
