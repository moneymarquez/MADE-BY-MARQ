-- 0013 WhatsApp messaging (issue #21, DEV-053; plan M-0013, ADR-07).
--
-- - message_threads: one conversation per (organization, phone). Linked to
--   the lead (and its company once converted). window_expires_at is the end
--   of Meta's 24-hour customer service window, opened by each inbound
--   message. timezone is the recipient's IANA zone when known; otherwise
--   the send gate uses every zone of the number's country code.
-- - inbound_messages: what the person sent, deduplicated on Meta's message
--   id. intent `opt_out` marks a STOP-style keyword.
-- - message_templates: the registry of WhatsApp templates. A template can
--   be sent only when Meta has approved it (provider_status) AND the owner
--   has approved its wording (approved_by_owner_at).
-- - deliveries: a WhatsApp send can target a lead that has no company yet,
--   so client_id / contact_id become optional for whatsapp rows only.
--   Quiet hours defer a send (deferred_until); status webhooks fill
--   read_at and provider_error.
-- - provider_receipts gains `whatsapp`.
set search_path = ops;

create table message_threads (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  channel text not null default 'whatsapp' check (channel in ('whatsapp')),
  provider text not null check (provider in ('meta', 'fixture')),
  phone_e164 text not null check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  lead_id uuid,
  client_id uuid,
  timezone text,
  last_inbound_at timestamptz,
  window_expires_at timestamptz,
  state text not null default 'open' check (state in ('open', 'opted_out', 'archived')),
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, channel, phone_e164),
  foreign key (organization_id, lead_id) references leads (organization_id, id),
  foreign key (organization_id, client_id) references clients (organization_id, id)
);
create index message_threads_lead on message_threads (organization_id, lead_id) where lead_id is not null;
create index message_threads_client on message_threads (organization_id, client_id) where client_id is not null;

create table inbound_messages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  thread_id uuid not null,
  provider_message_id text not null,
  message_type text not null,
  body text check (length(body) <= 4096),
  intent text not null default 'message' check (intent in ('message', 'opt_out')),
  sent_at timestamptz not null,
  received_at timestamptz not null default now(),
  unique (organization_id, provider_message_id),
  foreign key (organization_id, thread_id) references message_threads (organization_id, id)
);
create index inbound_messages_thread on inbound_messages (thread_id, sent_at);

create table message_templates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  name text not null check (name ~ '^[a-z0-9_]+$' and length(name) <= 512),
  language text not null check (language ~ '^[a-z]{2,3}(_[A-Z]{2})?$'),
  category text not null check (category in ('utility', 'marketing', 'authentication')),
  body_preview text not null check (length(body_preview) between 1 and 1024),
  param_count integer not null default 0 check (param_count between 0 and 10),
  provider_status text not null default 'unknown' check (provider_status in ('unknown', 'pending', 'approved', 'rejected', 'paused', 'disabled')),
  provider_checked_at timestamptz,
  approved_by_owner_at timestamptz,
  approved_by uuid,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, name, language)
);

alter table deliveries
  add column lead_id uuid,
  add column thread_id uuid,
  add column deferred_until timestamptz,
  add column read_at timestamptz,
  add column provider_error text,
  add constraint deliveries_lead_fk foreign key (organization_id, lead_id) references leads (organization_id, id),
  add constraint deliveries_thread_fk foreign key (organization_id, thread_id) references message_threads (organization_id, id);
alter table deliveries alter column client_id drop not null;
alter table deliveries alter column contact_id drop not null;
alter table deliveries add constraint deliveries_recipient check (
  (client_id is not null and contact_id is not null)
  or (channel = 'whatsapp' and thread_id is not null));
alter table deliveries add constraint deliveries_whatsapp_thread check (channel <> 'whatsapp' or thread_id is not null);
create index deliveries_thread on deliveries (thread_id, created_at) where thread_id is not null;
create index deliveries_provider_message on deliveries (provider_message_id) where provider_message_id is not null;

alter table provider_receipts drop constraint provider_receipts_provider_check;
alter table provider_receipts add constraint provider_receipts_provider_check
  check (provider in ('stripe', 'docuseal', 'calendar', 'email', 'storage', 'whatsapp', 'fixture'));
