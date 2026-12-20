set search_path = ops;
-- Lead autopilot: a saved lead search can refill itself once a day. It
-- only finds and scores leads (the same bounded run a person starts by
-- hand); it never contacts anyone, and new leads still wait for approval.
alter table lie_campaigns
  add column autopilot_enabled boolean not null default false,
  -- Qualified leads to look for in one daily run.
  add column autopilot_batch integer not null default 25 check (autopilot_batch between 1 and 300),
  -- Refill only when fewer than this many leads are waiting (pending
  -- approval, or approved and not yet called).
  add column autopilot_floor integer not null default 30 check (autopilot_floor between 1 and 500),
  -- Who switched it on. Runs are created in this person's name and use
  -- their saved preferences. Required while enabled.
  add column autopilot_by uuid,
  add column autopilot_at timestamptz,
  -- The last daily check: {at, day, action, waiting, run_id?, file?, detail?}.
  add column autopilot_last jsonb,
  add constraint lie_campaigns_autopilot_by check (not autopilot_enabled or autopilot_by is not null);

create index lie_campaigns_autopilot on lie_campaigns (organization_id) where autopilot_enabled;
