set search_path = ops;
-- Rolls back 0052. Leads autopilot approved stay approved (the approval
-- itself is kept, with its note); only the marker columns are dropped.
drop index if exists lie_opportunities_auto_approve;
alter table lie_opportunities
  drop column if exists approval_auto,
  drop column if exists auto_approve_checked_at;
alter table lie_campaigns
  drop column if exists autopilot_approve_min;
