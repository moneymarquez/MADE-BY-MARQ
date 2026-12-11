-- Reverses 0041_marketing_studio.
set search_path = ops;

update marketing_campaigns set launch_approval_id = null;
delete from approvals where kind = 'marketing_launch';
do $$
declare def text;
begin
  select pg_get_constraintdef(oid) into def from pg_constraint where conname = 'approvals_kind_check' and conrelid = 'ops.approvals'::regclass;
  if def is null or position('''marketing_launch''' in def) = 0 then return; end if;
  def := replace(def, ', ''marketing_launch''::text', '');
  execute 'alter table ops.approvals drop constraint approvals_kind_check';
  execute 'alter table ops.approvals add constraint approvals_kind_check ' || def;
end $$;

drop table marketing_tests;
drop table marketing_attention;
drop table marketing_posts;
drop table marketing_creative_versions;
drop table marketing_creatives;
drop table marketing_campaigns;
drop table marketing_strategies;
