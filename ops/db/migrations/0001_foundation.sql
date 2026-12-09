-- 0001 foundation: tenancy, identity, sessions, audit, transactional
-- inbox/outbox and the analytics event ledger. (Checkpoints A02, A03.)
--
-- Every row carries organization_id. Every parent exposes
-- unique (organization_id, id) so children reference it with a composite
-- foreign key: a pointer can never cross tenants, even by a bug in
-- application code.

create schema if not exists ops;
set search_path = ops;

create table organizations (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name text not null,
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);

-- Human identities only. Agents live in agent_identities (0005) so the
-- two can never be confused.
create table memberships (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  user_id uuid,                       -- IdP subject; null until claimed
  email text not null check (email = lower(email) and email like '%@%'),
  display_name text,
  role text not null check (role in ('owner', 'manager', 'staff', 'client')),
  client_id uuid,                     -- required for role=client (fk in 0002)
  status text not null default 'review_requested'
    check (status in ('review_requested', 'active', 'suspended', 'offboarded')),
  onboarding jsonb not null default '{}',
  status_changed_at timestamptz not null default now(),
  status_changed_by uuid,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, user_id),
  check ((role = 'client') = (client_id is not null))
);
create unique index memberships_live_email on memberships (organization_id, email) where status <> 'offboarded';

create table invitations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  email text not null check (email = lower(email) and email like '%@%'),
  role text not null check (role in ('owner', 'manager', 'staff', 'client')),
  client_id uuid,
  token_hash bytea not null unique,   -- sha256(token); the token itself is never stored
  expires_at timestamptz not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  claimed_user_id uuid,
  membership_id uuid,
  revoked_at timestamptz,
  revoked_by uuid,
  unique (organization_id, id),
  check ((role = 'client') = (client_id is not null)),
  foreign key (organization_id, membership_id) references memberships (organization_id, id)
);
create unique index invitations_one_open on invitations (organization_id, email)
  where claimed_at is null and revoked_at is null;

-- Server-side sessions. The browser holds only an opaque HttpOnly cookie;
-- IdP access/refresh tokens are verified once and never stored, so
-- deleting these rows ends access on the next request.
create table sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash bytea not null unique,
  user_id uuid not null,
  email text not null,
  aal text not null check (aal in ('aal1', 'aal2')),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  stepped_up_at timestamptz,
  revoked_at timestamptz,
  revoked_reason text
);
create index sessions_user on sessions (user_id) where revoked_at is null;

-- Redacted audit trail. metadata never holds secrets, tokens, questionnaire
-- answers or provider payloads (enforced in server/ops/audit.ts).
create table audit_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references organizations(id),
  actor_kind text not null check (actor_kind in ('user', 'agent', 'system', 'provider', 'guest')),
  actor_id uuid,
  action text not null,
  subject_type text,
  subject_id uuid,
  scope jsonb not null default '{}',
  subject_version integer,
  correlation_id text not null,
  outcome text not null check (outcome in ('allowed', 'denied', 'error', 'succeeded')),
  metadata jsonb not null default '{}',
  occurred_at timestamptz not null default now()
);
create index audit_events_subject on audit_events (organization_id, subject_type, subject_id, occurred_at desc);
create index audit_events_time on audit_events (organization_id, occurred_at desc);

-- Transactional outbox. Rows are inserted in the same transaction as the
-- business change that needs the side effect. dedupe_key makes the
-- semantic effect unique (e.g. "send delivery X").
create table outbox_jobs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  kind text not null,
  dedupe_key text not null,
  payload jsonb not null default '{}',
  status text not null default 'pending' check (status in ('pending', 'leased', 'done', 'dead', 'cancelled')),
  attempts integer not null default 0,
  max_attempts integer not null default 8 check (max_attempts between 1 and 50),
  run_after timestamptz not null default now(),
  lease_owner text,
  lease_expires_at timestamptz,
  last_error text,
  correlation_id text not null,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  replayed_from uuid,
  unique (organization_id, dedupe_key)
);
create index outbox_ready on outbox_jobs (run_after) where status in ('pending', 'leased');

-- Transactional inbox: every provider event, deduplicated by the event id
-- per provider account and environment. Payloads are stored redacted.
create table provider_receipts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  provider text not null check (provider in ('stripe', 'docuseal', 'calendar', 'email', 'storage', 'fixture')),
  provider_account text not null,
  environment text not null check (environment in ('fixture', 'sandbox', 'live')),
  external_id text not null,
  kind text not null,
  subject_type text,
  subject_id uuid,
  signature_verified boolean not null,
  payload_redacted jsonb not null default '{}',
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  outcome text check (outcome in ('applied', 'ignored_duplicate', 'ignored_stale', 'rejected', 'needs_reconciliation')),
  outcome_reason text,
  unique (provider, provider_account, environment, external_id),
  unique (organization_id, id)
);

-- Analytics ledger: stable event names, one row per semantic event.
create table domain_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  name text not null,
  engagement_id uuid,
  client_id uuid,
  dedupe_key text not null,
  is_demo boolean not null default false,
  props jsonb not null default '{}',
  occurred_at timestamptz not null default now(),
  unique (organization_id, dedupe_key)
);
create index domain_events_name on domain_events (organization_id, name, occurred_at);

-- Cost and money ledger (agent cost, payments, refunds). Integer minor units.
create table ledger_entries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  kind text not null check (kind in ('payment', 'refund', 'dispute', 'agent_cost', 'provider_fee')),
  amount_minor bigint not null,
  currency text not null check (currency ~ '^[a-z]{3}$'),
  livemode boolean not null default false,
  is_demo boolean not null default false,
  subject_type text,
  subject_id uuid,
  dedupe_key text not null,
  occurred_at timestamptz not null default now(),
  unique (organization_id, dedupe_key)
);
