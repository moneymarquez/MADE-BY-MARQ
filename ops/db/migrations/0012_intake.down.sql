set search_path = ops;
-- Rolling back keeps every lead: quiz leads are relabelled `manual` (their
-- answers stay in submitted_snapshot). WhatsApp consents and phone-only
-- rows can't exist without the columns, so they are removed.
delete from deliveries where channel = 'whatsapp';
alter table deliveries drop constraint deliveries_channel_check;
alter table deliveries add constraint deliveries_channel_check check (channel in ('email'));

drop table if exists intake_sessions;

drop index if exists consents_phone_lookup;
drop index if exists consents_whatsapp_active;
delete from consents where channel = 'whatsapp' or email is null;
alter table consents
  drop constraint if exists consents_versioned,
  drop constraint if exists consents_whatsapp_phone,
  drop constraint if exists consents_keyed,
  drop column if exists evidence,
  drop column if exists text_version,
  drop column if exists phone_e164;
alter table consents alter column email set not null;
alter table consents drop constraint consents_channel_check;
alter table consents add constraint consents_channel_check check (channel in ('email', 'sms', 'phone', 'all'));

drop index if exists leads_contact_phone;
update leads set source = 'manual' where source = 'website_quiz';
alter table leads drop constraint leads_source_check;
alter table leads add constraint leads_source_check
  check (source in ('website_audit', 'website_booking', 'manual', 'import', 'referral'));
