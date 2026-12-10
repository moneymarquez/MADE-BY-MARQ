-- 0014 Scheduling: Google Calendar + Meet (issue #20, DEV-052; plan M-0014).
--
-- - calendar_connections: one Google account per team member, connected by
--   that member's own OAuth consent (works for Workspace and personal
--   Gmail alike). The refresh token is stored sealed (AES-256-GCM with
--   OPS_GOOGLE_TOKEN_KEY); the database never holds it in the clear.
-- - oauth_states: single-use, short-lived state for the consent round trip
--   (PKCE verifier included). Only the state's SHA-256 is stored.
-- - slot_holds: offered times. The database refuses two live holds that
--   overlap for the same organizer, so a slot can't be offered twice even
--   under concurrent offers. This is a trigger that serializes per
--   organizer (advisory lock) and raises exclusion_violation (23P01), not
--   a GiST exclusion constraint: that would need the btree_gist extension,
--   which the schema-only backup and restore (OT-STAGING-01) doesn't carry.
-- - calendar_sync: the push-notification channel and sync token per
--   connection (events.watch + incremental sync).
-- - appointments: provider `google` and conference_status (the Meet link is
--   created asynchronously). The Google event id is the existing
--   external_id; provider_event_id from the plan is not added twice.
set search_path = ops;

create table calendar_connections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  membership_id uuid not null,
  provider text not null default 'google' check (provider in ('google')),
  account_email text,
  calendar_id text not null default 'primary',
  refresh_token_sealed text,
  scopes text[] not null default '{}',
  status text not null default 'active' check (status in ('active', 'needs_reconnect', 'disconnected')),
  last_error text,
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, membership_id) references memberships (organization_id, id),
  check (status <> 'active' or refresh_token_sealed is not null)
);
create unique index calendar_connections_member on calendar_connections (organization_id, membership_id, provider);

create table oauth_states (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  membership_id uuid not null,
  state_hash text not null unique check (state_hash ~ '^[0-9a-f]{64}$'),
  code_verifier text not null,
  return_to text not null default '/app/team',
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (organization_id, membership_id) references memberships (organization_id, id)
);

create table slot_holds (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  organizer_membership_id uuid not null,
  engagement_id uuid,
  lead_id uuid references leads(id),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  timezone text not null,
  status text not null default 'held' check (status in ('held', 'booked', 'released', 'invalid')),
  expires_at timestamptz not null,
  appointment_id uuid,
  offer_id uuid not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, organizer_membership_id) references memberships (organization_id, id),
  check (ends_at > starts_at)
);
create index slot_holds_offer on slot_holds (organization_id, offer_id);
create index slot_holds_live on slot_holds (organizer_membership_id, starts_at) where status in ('held', 'booked');

create function slot_holds_no_overlap() returns trigger language plpgsql as $$
begin
  if new.status not in ('held', 'booked') then
    return new;
  end if;
  -- One organizer at a time, so two concurrent inserts can't both pass.
  perform pg_advisory_xact_lock(hashtext('slot_holds:' || new.organizer_membership_id::text));
  if exists (
    select 1 from ops.slot_holds h
     where h.organizer_membership_id = new.organizer_membership_id
       and h.id <> new.id
       and h.status in ('held', 'booked')
       and h.starts_at < new.ends_at and h.ends_at > new.starts_at
  ) then
    raise exception 'slot hold overlaps another live hold' using errcode = 'exclusion_violation';
  end if;
  return new;
end $$;
create trigger slot_holds_no_overlap before insert or update of starts_at, ends_at, status, organizer_membership_id on slot_holds
  for each row execute function slot_holds_no_overlap();

create table calendar_sync (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  connection_id uuid not null references calendar_connections(id) on delete cascade,
  channel_id text not null unique,
  channel_token_hash text not null check (channel_token_hash ~ '^[0-9a-f]{64}$'),
  resource_id text,
  expires_at timestamptz,
  sync_token text,
  status text not null default 'active' check (status in ('active', 'stopped')),
  last_synced_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index calendar_sync_active on calendar_sync (connection_id) where status = 'active';

alter table appointments drop constraint appointments_provider_check;
alter table appointments add constraint appointments_provider_check check (provider in ('fixture', 'internal', 'legacy_website', 'google'));
alter table appointments add column conference_status text check (conference_status in ('none', 'pending', 'ready', 'failed'));
