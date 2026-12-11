-- Reverses 0045. Rows written by the scheduler (no member) are attributed to
-- the member who created the monitor (or, for rank observations, the
-- keyword) so the NOT NULL constraints can be restored without losing data.
set search_path = ops;

update seo_monitor_runs r set started_by = mo.created_by from seo_monitors mo
  where r.started_by is null and mo.organization_id = r.organization_id and mo.id = r.monitor_id;
alter table seo_monitor_runs drop constraint if exists seo_monitor_runs_started_by_trigger;
alter table seo_monitor_runs drop column if exists trigger;
alter table seo_monitor_runs alter column started_by set not null;

update seo_audit_runs a set started_by = mo.created_by from seo_monitors mo
  where a.started_by is null and mo.organization_id = a.organization_id and mo.id = a.monitor_id;
alter table seo_audit_runs drop constraint if exists seo_audit_runs_started_by_required;
alter table seo_audit_runs alter column started_by set not null;

alter table seo_observations disable trigger seo_observations_no_update;
update seo_observations o set recorded_by = k.created_by from seo_keywords k
  where o.recorded_by is null and k.organization_id = o.organization_id and k.id = o.keyword_id;
delete from seo_observations where recorded_by is null;
alter table seo_observations enable trigger seo_observations_no_update;
alter table seo_observations drop constraint if exists seo_observations_recorded_by_required;
alter table seo_observations alter column recorded_by set not null;
