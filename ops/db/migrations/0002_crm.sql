-- 0002 CRM core: companies (clients), contacts, leads, imports, consent,
-- attribution, engagements and their stage transitions, notes, follow-ups,
-- staff company access. (Checkpoints A03, B01.)
set search_path = ops;

create table clients (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  name text not null check (length(name) between 1 and 200),
  normalized_name text not null,
  domain text,
  owner_membership_id uuid,
  status text not null default 'prospect' check (status in ('prospect', 'active', 'former')),
  is_demo boolean not null default false,
  archived_at timestamptz,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, owner_membership_id) references memberships (organization_id, id)
);
create unique index clients_domain on clients (organization_id, domain) where domain is not null and archived_at is null;
create index clients_name on clients (organization_id, normalized_name);

alter table memberships
  add foreign key (organization_id, client_id) references clients (organization_id, id);
alter table invitations
  add foreign key (organization_id, client_id) references clients (organization_id, id);

-- Explicit company access for staff (owner/manager see everything).
create table client_access (
  organization_id uuid not null,
  membership_id uuid not null,
  client_id uuid not null,
  granted_by uuid not null,
  granted_at timestamptz not null default now(),
  revoked_at timestamptz,
  primary key (organization_id, membership_id, client_id),
  foreign key (organization_id, membership_id) references memberships (organization_id, id),
  foreign key (organization_id, client_id) references clients (organization_id, id)
);

create table contacts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  full_name text not null check (length(full_name) between 1 and 200),
  email text check (email is null or (email = lower(email) and email like '%@%')),
  phone text,
  title text,
  is_primary boolean not null default false,
  archived_at timestamptz,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, client_id, id),
  foreign key (organization_id, client_id) references clients (organization_id, id)
);
create unique index contacts_email on contacts (organization_id, email) where email is not null and archived_at is null;

create table engagements (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  sequence integer not null check (sequence >= 1),
  title text not null,
  stage text not null default 'lead' check (stage in (
    'lead', 'questionnaire', 'meeting', 'proposal', 'agreement', 'payment', 'onboarding',
    'scaling_project', 'execution', 'owner_approval', 'delivery', 'ongoing_service', 'closed')),
  status text not null default 'open' check (status in ('open', 'paused', 'won', 'lost', 'completed')),
  owner_membership_id uuid,
  primary_contact_id uuid,
  next_action text,
  next_action_due timestamptz,
  payment_gate boolean not null default true,
  manual_onboarding_reason text,
  manual_onboarding_by uuid,
  is_demo boolean not null default false,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, client_id, id),
  unique (organization_id, client_id, sequence),
  foreign key (organization_id, client_id) references clients (organization_id, id),
  foreign key (organization_id, owner_membership_id) references memberships (organization_id, id),
  foreign key (organization_id, client_id, primary_contact_id) references contacts (organization_id, client_id, id)
);
-- At most one open engagement per company; repeat work opens a new one
-- after the previous one is won/lost/completed.
create unique index engagements_one_open on engagements (organization_id, client_id) where status in ('open', 'paused');
create index engagements_stage on engagements (organization_id, stage, status);

-- One row per transition. (engagement_id, from_version) is unique, so two
-- concurrent transitions from the same version produce exactly one row.
create table stage_transitions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  engagement_id uuid not null,
  from_stage text not null,
  to_stage text not null,
  from_version integer not null,
  actor_kind text not null check (actor_kind in ('user', 'agent', 'system', 'provider')),
  actor_id uuid,
  reason text,
  override boolean not null default false,
  evidence jsonb not null default '{}',
  idempotency_key text not null,
  created_at timestamptz not null default now(),
  unique (organization_id, engagement_id, from_version),
  unique (organization_id, engagement_id, idempotency_key),
  foreign key (organization_id, engagement_id) references engagements (organization_id, id)
);

create table import_batches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  source text not null check (source in ('website_legacy', 'csv', 'manual')),
  status text not null default 'dry_run' check (status in ('dry_run', 'approved', 'applied', 'rejected')),
  manifest jsonb not null default '{}',
  source_digest text not null,
  created_by uuid not null,
  approved_by uuid,
  approved_at timestamptz,
  applied_at timestamptz,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, source, source_digest)
);

create table leads (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  source text not null check (source in ('website_audit', 'website_booking', 'manual', 'import', 'referral')),
  source_ref text,                    -- legacy id (e.g. public.leads.id) or import row key
  import_batch_id uuid,
  dedupe_key text not null,           -- normalized email, else domain, else normalized name
  status text not null default 'new' check (status in ('new', 'reviewing', 'converted', 'disqualified', 'duplicate')),
  business_name text not null,
  contact_name text,
  contact_email text,
  contact_phone text,
  submitted_snapshot jsonb not null default '{}',
  client_id uuid,
  contact_id uuid,
  engagement_id uuid,
  duplicate_of uuid,
  is_demo boolean not null default false,
  received_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, import_batch_id) references import_batches (organization_id, id),
  foreign key (organization_id, client_id) references clients (organization_id, id),
  foreign key (organization_id, contact_id) references contacts (organization_id, id),
  foreign key (organization_id, engagement_id) references engagements (organization_id, id),
  foreign key (organization_id, duplicate_of) references leads (organization_id, id)
);
create unique index leads_source_ref on leads (organization_id, source, source_ref) where source_ref is not null;
create index leads_dedupe on leads (organization_id, dedupe_key);

-- Agency-owned external-ID map used by reconciliation and rollback.
create table external_id_map (
  organization_id uuid not null references organizations(id),
  source_system text not null,
  source_table text not null,
  source_id text not null,
  target_table text not null,
  target_id uuid not null,
  import_batch_id uuid,
  created_at timestamptz not null default now(),
  primary key (organization_id, source_system, source_table, source_id)
);

create table attributions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  lead_id uuid not null,
  channel text not null,
  campaign text,
  referrer text,
  landing_path text,
  first_touch boolean not null default false,
  occurred_at timestamptz not null default now(),
  foreign key (organization_id, lead_id) references leads (organization_id, id)
);
create unique index attributions_first on attributions (organization_id, lead_id) where first_touch;

create table consents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  email text not null check (email = lower(email)),
  channel text not null check (channel in ('email', 'sms', 'phone', 'all')),
  kind text not null check (kind in ('consent', 'suppression')),
  reason text not null,
  source text not null,
  recorded_by uuid,
  created_at timestamptz not null default now(),
  lifted_at timestamptz,
  lifted_by uuid
);
create index consents_lookup on consents (organization_id, email) where lifted_at is null;

create table notes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  engagement_id uuid,
  author_membership_id uuid not null,
  body text not null check (length(body) between 1 and 10000),
  created_at timestamptz not null default now(),
  foreign key (organization_id, client_id) references clients (organization_id, id),
  foreign key (organization_id, client_id, engagement_id) references engagements (organization_id, client_id, id),
  foreign key (organization_id, author_membership_id) references memberships (organization_id, id)
);

create table follow_ups (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  engagement_id uuid,
  title text not null,
  due_at timestamptz not null,
  assignee_membership_id uuid not null,
  created_by uuid not null,
  done_at timestamptz,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, client_id) references clients (organization_id, id),
  foreign key (organization_id, client_id, engagement_id) references engagements (organization_id, client_id, id),
  foreign key (organization_id, assignee_membership_id) references memberships (organization_id, id)
);
