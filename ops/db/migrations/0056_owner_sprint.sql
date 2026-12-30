set search_path = ops;
-- 0056 The owner's 90-day sprint (docs/sprint-90).
--
-- Sprint metadata only. Leads, calls, callbacks, bookings, tasks and
-- payments stay where they are and remain the source of truth; nothing here
-- copies customer data.
--
-- - owner_sprints: one per Start press, with the owner, the local start date,
--   the time zone (America/Denver), the versioned policy (targets, caps,
--   schedule) and a revision for stale-edit checks. At most one active sprint
--   per owner and organization. A retried Start returns the same sprint.
-- - owner_sprint_days: one row per sprint and local date, created on first
--   change: the mode (sales, delivery or commitments), why it was chosen,
--   the available minutes, a blocker, the next action and the close time.
-- - owner_sprint_events: the owner's handling of a queue item, keyed by
--   sprint, source type, source id and action (deferred), with a reason
--   and the date it returns. recent_keys on the sprint holds the last
--   idempotency keys, so a retried change is not applied twice.
-- Policy changes are written to the audit log with the old and new policy.
-- Additive and reversible. Ships empty: the owner presses Start.
-- Never applied to staging or production without the owner's approval and
-- a backup. Rollback: 0056_owner_sprint.down.sql.

create table owner_sprints (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  owner_membership_id uuid not null,
  timezone text not null default 'America/Denver',
  start_date date not null,
  state text not null default 'active' check (state in ('active', 'finished')),
  policy jsonb not null check (jsonb_typeof(policy) = 'object'),
  policy_version integer not null default 1,
  revision integer not null default 1,
  recent_keys jsonb not null default '[]' check (jsonb_typeof(recent_keys) = 'array'),
  idempotency_key text not null,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  -- The frozen results report, written once at finish or after day 90.
  report jsonb check (report is null or jsonb_typeof(report) = 'object'),
  report_at timestamptz,
  unique (organization_id, id),
  unique (organization_id, idempotency_key),
  foreign key (organization_id, owner_membership_id) references memberships (organization_id, id)
);
create unique index owner_sprints_one_active on owner_sprints (organization_id, owner_membership_id) where state = 'active';

create table owner_sprint_days (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  sprint_id uuid not null,
  local_date date not null,
  mode text not null check (mode in ('sales', 'delivery', 'commitments')),
  mode_reason text check (mode_reason is null or length(mode_reason) <= 500),
  minutes_available integer check (minutes_available is null or minutes_available between 0 and 1440),
  blocker text check (blocker is null or length(blocker) <= 500),
  next_action text check (next_action is null or length(next_action) <= 500),
  closed_at timestamptz,
  revision integer not null default 1,
  updated_at timestamptz not null default now(),
  unique (sprint_id, local_date),
  foreign key (organization_id, sprint_id) references owner_sprints (organization_id, id)
);

create table owner_sprint_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  sprint_id uuid not null,
  source_type text not null check (source_type ~ '^[a-z][a-z_]{1,40}$'),
  source_id text not null check (length(source_id) between 1 and 100),
  action text not null check (action in ('deferred')),
  reason text not null check (length(reason) between 1 and 500),
  defer_until date,
  actor_membership_id uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (sprint_id, source_type, source_id, action),
  check (action <> 'deferred' or defer_until is not null),
  foreign key (organization_id, sprint_id) references owner_sprints (organization_id, id)
);
create index owner_sprint_events_due on owner_sprint_events (organization_id, sprint_id, defer_until);
