-- Outreach workspace (master brief §4–§5, W1): custom neighborhoods over the
-- Lead Pool, queue leases so two callers never hold the same lead, and the
-- two outcomes the calling workspace records directly (Not interested,
-- Meeting booked). Everything else reuses the LIE tables from 0024.

alter table lie_call_attempts drop constraint lie_call_attempts_outcome_check;
alter table lie_call_attempts add constraint lie_call_attempts_outcome_check
  check (outcome in ('no_answer', 'voicemail', 'front_desk', 'wrong_number', 'declined', 'callback', 'interested', 'do_not_contact', 'not_interested', 'meeting_booked'));

-- Unlimited named groups of businesses (by state/county/city/industry or a
-- strategy). A business can sit in several; "move" removes it from the source.
create table lie_neighborhoods (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  name text not null check (length(name) between 1 and 120),
  state text check (state ~ '^[A-Z]{2}$'),
  county text,
  city text,
  industry text,
  strategy text check (strategy is null or length(strategy) <= 500),
  created_by uuid,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id)
);
create unique index lie_neighborhoods_name on lie_neighborhoods (organization_id, lower(name)) where archived_at is null;

create table lie_neighborhood_members (
  organization_id uuid not null,
  neighborhood_id uuid not null,
  business_id uuid not null,
  added_by uuid,
  added_at timestamptz not null default now(),
  primary key (neighborhood_id, business_id),
  foreign key (organization_id, neighborhood_id) references lie_neighborhoods (organization_id, id) on delete cascade,
  foreign key (organization_id, business_id) references lie_businesses (organization_id, id)
);
create index lie_neighborhood_members_business on lie_neighborhood_members (business_id);

-- One active holder per lead. A lease is taken when a call session starts,
-- renewed while the caller works the lead and released when the session
-- closes; an expired lease is free for anyone.
create table lie_leases (
  opportunity_id uuid primary key,
  organization_id uuid not null,
  membership_id uuid not null,
  session_id uuid,
  acquired_at timestamptz not null default now(),
  expires_at timestamptz not null,
  foreign key (organization_id, opportunity_id) references lie_opportunities (organization_id, id) on delete cascade
);
create index lie_leases_holder on lie_leases (organization_id, membership_id);

-- Open sessions from before this migration keep their leads.
insert into lie_leases (opportunity_id, organization_id, membership_id, session_id, expires_at)
select distinct on (x.id) x.id, s.organization_id, s.caller_membership_id, s.id, now() + interval '2 hours'
  from lie_call_sessions s cross join lateral unnest(s.opportunity_ids) as x(id)
 where s.status = 'open'
 order by x.id, s.updated_at desc
on conflict do nothing;
