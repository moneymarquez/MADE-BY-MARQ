set search_path = ops;
-- Rolls back 0051. Autopilot settings are switches, not records people
-- typed in, so they are dropped. Runs it started stay as ordinary runs.
drop index if exists lie_campaigns_autopilot;
alter table lie_campaigns
  drop constraint if exists lie_campaigns_autopilot_by,
  drop column if exists autopilot_last,
  drop column if exists autopilot_at,
  drop column if exists autopilot_by,
  drop column if exists autopilot_floor,
  drop column if exists autopilot_batch,
  drop column if exists autopilot_enabled;
