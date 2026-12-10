-- 0012 Quiz intake and WhatsApp consent (issue #19, DEV-051; plan M-0012).
--
-- - leads.source gains `website_quiz` (the front-door quiz, D-16).
-- - consents gain the `whatsapp` channel, a phone key in E.164, the
--   version of the exact consent text the person saw, and evidence (page,
--   keyed IP hash, user agent). A WhatsApp consent or suppression is keyed
--   by phone; email becomes optional so an opt-out from a number with no
--   email on file can still be recorded (DEV-053).
-- - At most one active WhatsApp consent per phone. Scoped to WhatsApp so
--   existing email rows are untouched.
-- - intake_sessions keeps each completed quiz: the raw answers, the quiz
--   version, the server-computed segment and bottleneck, and UTM tags.
-- - deliveries.channel gains `whatsapp` for the sends DEV-053 adds.
set search_path = ops;

alter table leads drop constraint leads_source_check;
alter table leads add constraint leads_source_check
  check (source in ('website_audit', 'website_booking', 'website_quiz', 'manual', 'import', 'referral'));
create index leads_contact_phone on leads (organization_id, contact_phone) where contact_phone is not null and status <> 'duplicate';

alter table consents drop constraint consents_channel_check;
alter table consents add constraint consents_channel_check check (channel in ('email', 'sms', 'phone', 'whatsapp', 'all'));
alter table consents alter column email drop not null;
alter table consents
  add column phone_e164 text check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  add column text_version text,
  add column evidence jsonb not null default '{}',
  add constraint consents_keyed check (num_nonnulls(email, phone_e164) >= 1),
  add constraint consents_whatsapp_phone check (channel <> 'whatsapp' or phone_e164 is not null),
  add constraint consents_versioned check (kind <> 'consent' or channel <> 'whatsapp' or text_version is not null);
create unique index consents_whatsapp_active on consents (organization_id, phone_e164)
  where channel = 'whatsapp' and kind = 'consent' and lifted_at is null;
create index consents_phone_lookup on consents (organization_id, phone_e164) where phone_e164 is not null and lifted_at is null;

create table intake_sessions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  quiz_version text not null,
  answers jsonb not null,
  segment text not null check (segment in ('lead_gap', 'conversion_gap', 'capacity_gap', 'presence_gap')),
  bottleneck text not null,
  next_step text not null check (next_step in ('book', 'book_or_whatsapp', 'email')),
  lead_id uuid not null references leads(id),
  utm jsonb not null default '{}',
  started_at timestamptz,
  completed_at timestamptz not null default now(),
  check (started_at is null or started_at <= completed_at)
);
create index intake_sessions_lead on intake_sessions (organization_id, lead_id);

alter table deliveries drop constraint deliveries_channel_check;
alter table deliveries add constraint deliveries_channel_check check (channel in ('email', 'whatsapp'));
