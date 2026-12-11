-- 0045 Scheduled SEO monitors (run 2, workstream K).
-- The worker now runs due SEO monitors on its periodic tick, with no person
-- behind the run. Such a run has no membership to record, so:
-- - seo_monitor_runs.started_by becomes nullable, with a `trigger` marker:
--   'manual' (a member pressed "Run due" / "Run now"; started_by required) or
--   'schedule' (the worker; started_by is null).
-- - seo_audit_runs.started_by becomes nullable for monitor-triggered audits
--   only (trigger = 'monitor'); manual audits still need a member.
-- - seo_observations.recorded_by becomes nullable for provider measurements
--   only; an owner entry still names who recorded it.
-- Existing rows are all member-started, so every check holds on upgrade.
set search_path = ops;

alter table seo_monitor_runs alter column started_by drop not null;
alter table seo_monitor_runs add column trigger text not null default 'manual' check (trigger in ('manual', 'schedule'));
alter table seo_monitor_runs add constraint seo_monitor_runs_started_by_trigger check ((trigger = 'manual') = (started_by is not null));

alter table seo_audit_runs alter column started_by drop not null;
alter table seo_audit_runs add constraint seo_audit_runs_started_by_required check (started_by is not null or trigger = 'monitor');

alter table seo_observations alter column recorded_by drop not null;
alter table seo_observations add constraint seo_observations_recorded_by_required check (recorded_by is not null or source_kind = 'provider');
