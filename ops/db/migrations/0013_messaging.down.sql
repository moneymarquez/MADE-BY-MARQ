set search_path = ops;
-- Rolling back removes WhatsApp conversations: threads, inbound messages,
-- templates and WhatsApp deliveries. Email deliveries are untouched.
delete from provider_receipts where provider = 'whatsapp';
alter table provider_receipts drop constraint provider_receipts_provider_check;
alter table provider_receipts add constraint provider_receipts_provider_check
  check (provider in ('stripe', 'docuseal', 'calendar', 'email', 'storage', 'fixture'));

delete from deliveries where channel = 'whatsapp';
drop index if exists deliveries_provider_message;
drop index if exists deliveries_thread;
alter table deliveries
  drop constraint if exists deliveries_whatsapp_thread,
  drop constraint if exists deliveries_recipient,
  drop constraint if exists deliveries_thread_fk,
  drop constraint if exists deliveries_lead_fk,
  drop column if exists provider_error,
  drop column if exists read_at,
  drop column if exists deferred_until,
  drop column if exists thread_id,
  drop column if exists lead_id;
alter table deliveries alter column contact_id set not null;
alter table deliveries alter column client_id set not null;

drop table if exists message_templates;
drop table if exists inbound_messages;
drop table if exists message_threads;
