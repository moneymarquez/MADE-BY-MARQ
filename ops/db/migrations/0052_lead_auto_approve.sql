set search_path = ops;
-- Lead autopilot can approve the best leads by itself. Off unless an
-- owner or manager sets a minimum lead score on a search. A lead is
-- looked at once, when it is found: a later "back to pending" by a person
-- is never undone by autopilot.
alter table lie_campaigns
  -- Minimum lead score (1-100) for automatic approval. Null = off.
  add column autopilot_approve_min integer check (autopilot_approve_min between 1 and 100);

alter table lie_opportunities
  -- Set when autopilot has looked at this lead, approved or not.
  add column auto_approve_checked_at timestamptz,
  -- True when the standing approval came from autopilot, not a person.
  add column approval_auto boolean not null default false;

create index lie_opportunities_auto_approve on lie_opportunities (organization_id, campaign_id)
  where approval_status = 'pending_approval' and auto_approve_checked_at is null;
