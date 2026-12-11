-- 0044 Run 2 workstream I (master brief §4, §5, §8, §13; MB-4.6, 4.10,
-- 5.5, 8.9, 13.15).
--
-- - lie_campaigns.radius: an optional radius search ({lat, lng, miles,
--   label}) on a discovery campaign. Candidates outside the circle (or with
--   no coordinates) are out of scope; county/city scope still applies.
-- - lie_website_checks: dated evidence behind "Confirmed no website": a rep
--   confirmation, a dead-site check of the listed website, or a website
--   research observation. Append-only.
-- - lead_notifications: the in-app notification record created for each
--   active owner and manager when a new inquiry lands in the CRM (speed to
--   lead stage "notification sent"). A trigger on ops.leads creates them in
--   the same transaction; imports, practice and duplicate leads are skipped.
-- - recruitment_candidates / recruitment_stage_events /
--   recruitment_interviews: the recruitment pipeline (applied → screened →
--   interviewed → offered → hired / declined) and interview records. No
--   calendar invitation is sent. Minimal personal data (name, optional
--   email).
-- - referral_partners / referral_attributions / commission_rules /
--   commission_payouts / compensation_plans: partners and referrers,
--   attribution of leads or clients to a partner or a team member,
--   versioned commission rules and compensation plans (append-only), and
--   payout records (bookkeeping only: nothing is paid from the app).
--   Earned commissions are never stored: they are computed from ledger
--   payments.
-- Additive only: one new nullable column, new tables, one trigger.
set search_path = ops;

alter table lie_campaigns add column radius jsonb
  check (radius is null or (jsonb_typeof(radius) = 'object' and (radius->>'miles')::numeric > 0 and (radius->>'miles')::numeric <= 100
    and (radius->>'lat')::numeric between -90 and 90 and (radius->>'lng')::numeric between -180 and 180));

create table lie_website_checks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  business_id uuid not null,
  kind text not null check (kind in ('rep_confirmation', 'dead_site_check', 'provider_observation')),
  result text not null check (result in ('no_website', 'has_website', 'inconclusive')),
  source text not null check (length(source) between 1 and 300),
  url text check (url is null or length(url) <= 500),
  observed_at timestamptz not null,
  detail jsonb not null default '{}',
  note text check (note is null or length(note) <= 1000),
  recorded_by uuid not null,
  created_at timestamptz not null default now(),
  foreign key (organization_id, business_id) references lie_businesses (organization_id, id),
  foreign key (organization_id, recorded_by) references memberships (organization_id, id)
);
create index lie_website_checks_business on lie_website_checks (organization_id, business_id, observed_at desc);

create table lead_notifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  lead_id uuid not null,
  membership_id uuid not null,
  channel text not null default 'in_app' check (channel = 'in_app'),
  created_at timestamptz not null default now(),
  read_at timestamptz,
  unique (organization_id, lead_id, membership_id),
  foreign key (organization_id, lead_id) references leads (organization_id, id),
  foreign key (organization_id, membership_id) references memberships (organization_id, id)
);
create index lead_notifications_unread on lead_notifications (organization_id, membership_id) where read_at is null;

create function lead_notifications_on_insert() returns trigger language plpgsql as $$
begin
  if new.is_demo or new.status = 'duplicate' or new.source = 'import' then
    return new;
  end if;
  insert into ops.lead_notifications (organization_id, lead_id, membership_id)
    select new.organization_id, new.id, m.id from ops.memberships m
     where m.organization_id = new.organization_id and m.role in ('owner', 'manager') and m.status = 'active'
  on conflict do nothing;
  return new;
end $$;
create trigger lead_notifications_on_insert after insert on leads
  for each row execute function lead_notifications_on_insert();

create table recruitment_candidates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  full_name text not null check (length(full_name) between 1 and 200),
  email text check (email is null or length(email) <= 254),
  role text not null check (length(role) between 1 and 100),
  source text not null check (source in ('referral', 'job_board', 'social', 'website', 'outreach', 'agency', 'other')),
  stage text not null default 'applied' check (stage in ('applied', 'screened', 'interviewed', 'offered', 'hired', 'declined')),
  applied_at timestamptz not null,
  stage_changed_at timestamptz not null,
  decline_reason text check (decline_reason is null or length(decline_reason) <= 500),
  note text check (note is null or length(note) <= 2000),
  version integer not null default 1 check (version >= 1),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  unique (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id)
);
create index recruitment_candidates_stage on recruitment_candidates (organization_id, stage) where archived_at is null;

create table recruitment_stage_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  candidate_id uuid not null,
  from_stage text,
  to_stage text not null,
  at timestamptz not null,
  by_membership uuid not null,
  reason text check (reason is null or length(reason) <= 500),
  foreign key (organization_id, candidate_id) references recruitment_candidates (organization_id, id),
  foreign key (organization_id, by_membership) references memberships (organization_id, id)
);
create index recruitment_stage_events_candidate on recruitment_stage_events (organization_id, candidate_id, at);

create table recruitment_interviews (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  candidate_id uuid not null,
  scheduled_at timestamptz not null,
  minutes integer not null check (minutes between 10 and 240),
  format text not null check (format in ('phone', 'video', 'in_person')),
  interviewer_id uuid,
  status text not null default 'scheduled' check (status in ('scheduled', 'completed', 'cancelled', 'no_show')),
  note text check (note is null or length(note) <= 2000),
  version integer not null default 1 check (version >= 1),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, candidate_id) references recruitment_candidates (organization_id, id),
  foreign key (organization_id, interviewer_id) references memberships (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id)
);
create index recruitment_interviews_candidate on recruitment_interviews (organization_id, candidate_id, scheduled_at);

create table referral_partners (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  name text not null check (length(name) between 1 and 200),
  kind text not null check (kind in ('partner', 'client_referrer', 'affiliate')),
  email text check (email is null or length(email) <= 254),
  status text not null default 'active' check (status in ('active', 'inactive')),
  note text check (note is null or length(note) <= 2000),
  version integer not null default 1 check (version >= 1),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id)
);
create unique index referral_partners_name on referral_partners (organization_id, lower(name));

create table referral_attributions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  partner_id uuid,
  membership_id uuid,
  lead_id uuid,
  client_id uuid,
  attributed_at timestamptz not null,
  note text check (note is null or length(note) <= 1000),
  recorded_by uuid not null,
  created_at timestamptz not null default now(),
  voided_at timestamptz,
  void_reason text check (void_reason is null or length(void_reason) <= 500),
  check (num_nonnulls(partner_id, membership_id) = 1),
  check (num_nonnulls(lead_id, client_id) >= 1),
  check ((voided_at is null) = (void_reason is null)),
  foreign key (organization_id, partner_id) references referral_partners (organization_id, id),
  foreign key (organization_id, membership_id) references memberships (organization_id, id),
  foreign key (organization_id, lead_id) references leads (organization_id, id),
  foreign key (organization_id, client_id) references clients (organization_id, id),
  foreign key (organization_id, recorded_by) references memberships (organization_id, id)
);
create unique index referral_attributions_client on referral_attributions (organization_id, client_id) where voided_at is null and client_id is not null;
create unique index referral_attributions_lead on referral_attributions (organization_id, lead_id) where voided_at is null and lead_id is not null;

create table commission_rules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  partner_id uuid not null,
  version integer not null check (version >= 1),
  kind text not null check (kind in ('percentage', 'flat')),
  percent_bp integer check (percent_bp is null or percent_bp between 0 and 10000),
  flat_minor bigint check (flat_minor is null or flat_minor between 0 and 100000000),
  currency text not null default 'usd' check (currency = 'usd'),
  effective_from date not null,
  note text check (note is null or length(note) <= 1000),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, partner_id, version),
  check ((kind = 'percentage') = (percent_bp is not null)),
  check ((kind = 'flat') = (flat_minor is not null)),
  foreign key (organization_id, partner_id) references referral_partners (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id)
);

create table compensation_plans (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  membership_id uuid not null,
  version integer not null check (version >= 1),
  base_kind text not null check (base_kind in ('none', 'hourly', 'weekly', 'monthly', 'annual')),
  base_minor bigint check (base_minor is null or base_minor between 0 and 100000000000),
  commission_percent_bp integer not null default 0 check (commission_percent_bp between 0 and 10000),
  currency text not null default 'usd' check (currency = 'usd'),
  effective_from date not null,
  note text check (note is null or length(note) <= 1000),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, membership_id, version),
  check ((base_kind = 'none') = (base_minor is null)),
  foreign key (organization_id, membership_id) references memberships (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id)
);

create table commission_payouts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  partner_id uuid,
  membership_id uuid,
  amount_minor bigint not null check (amount_minor > 0 and amount_minor <= 100000000000),
  currency text not null default 'usd' check (currency = 'usd'),
  paid_on date not null,
  reference text check (reference is null or length(reference) <= 200),
  note text check (note is null or length(note) <= 1000),
  recorded_by uuid not null,
  created_at timestamptz not null default now(),
  voided_at timestamptz,
  void_reason text check (void_reason is null or length(void_reason) <= 500),
  check (num_nonnulls(partner_id, membership_id) = 1),
  check ((voided_at is null) = (void_reason is null)),
  foreign key (organization_id, partner_id) references referral_partners (organization_id, id),
  foreign key (organization_id, membership_id) references memberships (organization_id, id),
  foreign key (organization_id, recorded_by) references memberships (organization_id, id)
);

-- Versioned records are append-only: a change is a new version.
create function ws_i_append_only() returns trigger language plpgsql as $$
begin
  raise exception '% is append-only', tg_table_name;
end $$;
create trigger lie_website_checks_append_only before update or delete on lie_website_checks for each row execute function ws_i_append_only();
create trigger commission_rules_append_only before update or delete on commission_rules for each row execute function ws_i_append_only();
create trigger compensation_plans_append_only before update or delete on compensation_plans for each row execute function ws_i_append_only();
create trigger recruitment_stage_events_append_only before update or delete on recruitment_stage_events for each row execute function ws_i_append_only();
