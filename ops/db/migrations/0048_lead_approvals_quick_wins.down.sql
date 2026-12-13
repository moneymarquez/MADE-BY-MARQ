set search_path = ops;
-- Rolls back 0048. Refuses while data that needs the new values exists.
do $$
begin
  if exists (select 1 from lie_campaigns where mode = 'quick_wins') then
    raise exception 'ops.lie_campaigns has quick_wins campaigns; archive and remove them before rolling back 0048';
  end if;
  if exists (select 1 from lie_runs where source_kind = 'gmaps') then
    raise exception 'ops.lie_runs has gmaps runs; remove them before rolling back 0048';
  end if;
  if exists (select 1 from lie_evidence where kind in ('check', 'lighthouse', 'screenshot')) then
    raise exception 'ops.lie_evidence has check/lighthouse/screenshot rows; export or remove them before rolling back 0048';
  end if;
end $$;
drop table if exists lie_extract_pulls;
drop index if exists lie_opportunities_approval;
alter table lie_opportunities drop constraint if exists lie_opportunities_rejection_reason;
alter table lie_opportunities drop column approval_at, drop column approval_by, drop column approval_note, drop column approval_reason, drop column approval_status;
drop index if exists lie_evidence_checks;
alter table lie_evidence drop constraint if exists lie_evidence_check_state;
alter table lie_evidence drop column detail, drop column state, drop column check_key;
alter table lie_evidence drop constraint lie_evidence_kind_check;
alter table lie_evidence add constraint lie_evidence_kind_check check (kind in ('website', 'profile', 'listing', 'signal', 'owner'));
alter table lie_runs drop constraint lie_runs_source_kind_check;
alter table lie_runs add constraint lie_runs_source_kind_check check (source_kind in ('overture', 'osm', 'manual', 'fixture'));
alter table lie_campaigns drop constraint lie_campaigns_mode_check;
alter table lie_campaigns add constraint lie_campaigns_mode_check check (mode in ('free_scrape', 'high_demand', 'growth_signals'));
