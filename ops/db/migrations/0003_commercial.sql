-- 0003 commercial path: questionnaires (versioned), appointments,
-- proposals, agreements, billing, approvals, deliveries, onboarding.
-- (Checkpoints B02, B03, B04, C01-C04.)
set search_path = ops;

create table questionnaire_templates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  key text not null check (key ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name text not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, key)
);

-- Lifecycle copied from Mastermind schema_188 (proposed -> approved):
-- draft -> published -> retired. A published version is immutable.
create table questionnaire_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  template_id uuid not null,
  version integer not null check (version >= 1),
  status text not null default 'draft' check (status in ('draft', 'published', 'retired')),
  questions jsonb not null,
  content_hash text not null,
  source_ref text,                    -- e.g. 'mbm-audit-v1@<commit>' for the legacy website set
  published_by uuid,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, template_id, version),
  foreign key (organization_id, template_id) references questionnaire_templates (organization_id, id)
);

-- Scoped public link: hashed token, expiry, rotation, sender review.
create table questionnaire_links (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  engagement_id uuid not null,
  contact_id uuid not null,
  version_id uuid not null,
  token_hash bytea not null unique,
  expires_at timestamptz not null,
  rotated_to uuid,
  revoked_at timestamptz,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, client_id, engagement_id) references engagements (organization_id, client_id, id),
  foreign key (organization_id, client_id, contact_id) references contacts (organization_id, client_id, id),
  foreign key (organization_id, version_id) references questionnaire_versions (organization_id, id)
);

create table questionnaire_submissions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid,
  engagement_id uuid,
  link_id uuid,
  version_id uuid not null,
  lead_id uuid,
  legacy_audit_id uuid,
  legacy_audit_ref text,
  answers jsonb not null default '{}',
  status text not null default 'draft' check (status in ('draft', 'submitted')),
  autosaved_at timestamptz,
  submitted_at timestamptz,
  analysis_status text not null default 'pending' check (analysis_status in ('pending', 'done', 'unavailable', 'not_requested')),
  analysis jsonb,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, link_id),
  foreign key (organization_id, client_id, engagement_id) references engagements (organization_id, client_id, id),
  foreign key (organization_id, link_id) references questionnaire_links (organization_id, id),
  foreign key (organization_id, version_id) references questionnaire_versions (organization_id, id),
  foreign key (organization_id, lead_id) references leads (organization_id, id)
);
create unique index submissions_legacy on questionnaire_submissions (organization_id, legacy_audit_id) where legacy_audit_id is not null;

create table appointments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  engagement_id uuid not null,
  contact_id uuid,
  provider text not null check (provider in ('fixture', 'internal', 'legacy_website')),
  provider_account text not null,
  environment text not null check (environment in ('fixture', 'sandbox', 'live')),
  external_id text,
  status text not null default 'requested' check (status in (
    'requested', 'reserved', 'confirmed', 'cancelled', 'completed', 'no_show', 'failed')),
  starts_at timestamptz,
  ends_at timestamptz,
  timezone text not null,
  organizer_membership_id uuid,
  conference_url text,
  rescheduled_from uuid,
  attended boolean,
  outcome text,
  next_action text,
  last_error text,
  legacy_booking_id uuid,
  idempotency_key text,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, idempotency_key),
  unique (provider, provider_account, environment, external_id),
  foreign key (organization_id, client_id, engagement_id) references engagements (organization_id, client_id, id),
  foreign key (organization_id, client_id, contact_id) references contacts (organization_id, client_id, id),
  foreign key (organization_id, organizer_membership_id) references memberships (organization_id, id),
  check (ends_at is null or starts_at is null or ends_at > starts_at)
);
create unique index appointments_legacy on appointments (organization_id, legacy_booking_id) where legacy_booking_id is not null;
-- An organizer cannot hold two live appointments at the same instant.
create unique index appointments_slot on appointments (organizer_membership_id, starts_at)
  where status in ('reserved', 'confirmed') and organizer_membership_id is not null;

create table proposal_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  engagement_id uuid not null,
  version integer not null check (version >= 1),
  status text not null default 'draft' check (status in (
    'draft', 'approved', 'sent', 'accepted', 'superseded', 'expired', 'rejected')),
  currency text not null check (currency ~ '^[a-z]{3}$'),
  line_items jsonb not null,
  total_minor bigint not null check (total_minor >= 0),
  scope text not null,
  internal_notes text,               -- never projected to clients
  content_hash text not null,
  expires_at timestamptz,
  approved_by uuid,
  approved_at timestamptz,
  approved_hash text,
  accepted_at timestamptz,
  accepted_by_contact_id uuid,
  accepted_hash text,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, client_id, id),
  unique (organization_id, engagement_id, version),
  foreign key (organization_id, client_id, engagement_id) references engagements (organization_id, client_id, id)
);
create unique index proposals_one_accepted on proposal_versions (organization_id, engagement_id) where status = 'accepted';

create table agreement_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  engagement_id uuid not null,
  proposal_version_id uuid not null,
  version integer not null check (version >= 1),
  status text not null default 'draft' check (status in (
    'draft', 'approved', 'sending', 'sent', 'ambiguous', 'client_signed', 'countersigned', 'cancelled', 'declined', 'expired')),
  template_ref text not null,
  template_version text not null,
  parties jsonb not null,
  content_hash text not null,
  provider text not null check (provider in ('fixture', 'docuseal')),
  provider_account text not null,
  environment text not null check (environment in ('fixture', 'sandbox', 'live')),
  external_id text,
  approved_by uuid,
  approved_at timestamptz,
  approved_hash text,
  sent_at timestamptz,
  client_signed_at timestamptz,
  countersigned_at timestamptz,
  countersigned_by uuid,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  version_lock integer not null default 1,
  unique (organization_id, id),
  unique (organization_id, client_id, id),
  unique (organization_id, engagement_id, version),
  unique (provider, provider_account, environment, external_id),
  foreign key (organization_id, client_id, engagement_id) references engagements (organization_id, client_id, id),
  foreign key (organization_id, client_id, proposal_version_id) references proposal_versions (organization_id, client_id, id)
);

create table billing_schedules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  engagement_id uuid not null,
  agreement_version_id uuid not null,
  currency text not null check (currency ~ '^[a-z]{3}$'),
  total_minor bigint not null check (total_minor >= 0),
  merchant_account text not null,
  livemode boolean not null,
  status text not null default 'active' check (status in ('active', 'completed', 'cancelled', 'in_reconciliation')),
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, agreement_version_id),
  foreign key (organization_id, client_id, engagement_id) references engagements (organization_id, client_id, id),
  foreign key (organization_id, client_id, agreement_version_id) references agreement_versions (organization_id, client_id, id)
);

create table billing_installments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  schedule_id uuid not null,
  sequence integer not null check (sequence >= 1),
  amount_minor bigint not null check (amount_minor > 0),
  currency text not null check (currency ~ '^[a-z]{3}$'),
  due_at timestamptz not null,
  status text not null default 'pending' check (status in (
    'pending', 'open', 'paid', 'failed', 'expired', 'refunded', 'disputed', 'void', 'needs_reconciliation')),
  checkout_ref text,                  -- provider checkout/invoice id
  receipt_ref text,                   -- provider payment id
  paid_at timestamptz,
  livemode boolean not null,
  last_reason text,
  unique (organization_id, id),
  unique (organization_id, schedule_id, sequence),
  foreign key (organization_id, schedule_id) references billing_schedules (organization_id, id)
);
-- A row's mode never changes (ported from ecodemarq billing livemode).
create function forbid_livemode_change() returns trigger language plpgsql as $$
begin
  if new.livemode is distinct from old.livemode then
    raise exception 'livemode is immutable' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger billing_installments_mode before update on billing_installments
  for each row execute function forbid_livemode_change();
create trigger billing_schedules_mode before update on billing_schedules
  for each row execute function forbid_livemode_change();

-- Generic approval record bound to an exact subject version (content hash).
create table approvals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  kind text not null check (kind in (
    'proposal', 'agreement_send', 'countersign', 'delivery_release', 'outreach_send', 'plan',
    'capability', 'import_apply', 'manual_onboarding', 'access_grant', 'questionnaire_send', 'document_send')),
  subject_type text not null,
  subject_id uuid not null,
  subject_hash text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'invalidated')),
  recipient_scope jsonb not null default '{}',
  requested_by uuid,
  requested_by_kind text not null default 'user' check (requested_by_kind in ('user', 'agent', 'system')),
  requested_at timestamptz not null default now(),
  decided_by uuid,
  decided_at timestamptz,
  reason text,
  unique (organization_id, id)
);
create unique index approvals_one_pending on approvals (organization_id, kind, subject_id) where status = 'pending';

-- Outbound sends from the client record (documents, calendar links,
-- questionnaire links, outreach, release notices). Idempotent by key.
create table deliveries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  engagement_id uuid,
  kind text not null check (kind in ('document', 'calendar_link', 'questionnaire_link', 'outreach', 'release_notice', 'client_invite')),
  channel text not null default 'email' check (channel in ('email')),
  contact_id uuid not null,
  subject_type text,
  subject_id uuid,
  payload jsonb not null,             -- rendered subject/body; immutable once approved
  payload_hash text not null,
  idempotency_key text not null,
  status text not null default 'draft' check (status in (
    'draft', 'approved', 'queued', 'sent', 'provider_confirmed', 'failed', 'cancelled', 'blocked')),
  approval_id uuid,
  provider_message_id text,
  attempts integer not null default 0,
  last_error text,
  created_by uuid not null,
  created_by_kind text not null default 'user' check (created_by_kind in ('user', 'agent', 'system')),
  created_at timestamptz not null default now(),
  queued_at timestamptz,
  sent_at timestamptz,
  confirmed_at timestamptz,
  version integer not null default 1,
  unique (organization_id, id),
  unique (organization_id, idempotency_key),
  foreign key (organization_id, client_id, engagement_id) references engagements (organization_id, client_id, id),
  foreign key (organization_id, client_id, contact_id) references contacts (organization_id, client_id, id),
  foreign key (organization_id, approval_id) references approvals (organization_id, id)
);

create table onboarding_checklists (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  engagement_id uuid not null,
  basis text not null check (basis in ('payment_verified', 'manual_authorized')),
  basis_ref jsonb not null default '{}',
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (organization_id, id),
  unique (organization_id, engagement_id),
  foreign key (organization_id, client_id, engagement_id) references engagements (organization_id, client_id, id)
);

create table onboarding_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  checklist_id uuid not null,
  key text not null,
  title text not null,
  audience text not null check (audience in ('client', 'staff')),
  required boolean not null default true,
  status text not null default 'requested' check (status in ('requested', 'submitted', 'accepted', 'waived', 'returned')),
  storage_key text,                   -- private object storage key, never a public URL
  note text,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, checklist_id, key),
  foreign key (organization_id, checklist_id) references onboarding_checklists (organization_id, id)
);
