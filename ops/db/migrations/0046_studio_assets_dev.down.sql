set search_path = ops;
alter table projects drop constraint if exists projects_repository_recorded_by;
alter table projects drop column if exists repository_recorded_at;
alter table projects drop column if exists repository_recorded_by;
alter table projects drop column if exists repository_url;
drop table if exists design_assets;
