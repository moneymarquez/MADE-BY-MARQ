-- 0035 G3 (master brief §6 MB-6.11, §8 MB-8.9).
--
-- - proposal_option_costs: the owner's internal estimated delivery cost for
--   one option of one proposal version (minor units). It is an internal
--   record next to the version, never part of it: it is not in
--   proposal_versions (whose rows are projected to managers, staff and the
--   client portal) and not in the version's content hash, so acceptance
--   and agreement hashes never change when a cost is edited. Only the owner
--   reads or writes it (server-enforced); each change bumps `version` and
--   is audited (`proposal.cost_set`, from/to).
-- - delivery_targets: a target day for a project (milestone_key null) or one
--   milestone of its approved plan, set by the owner or a manager (audited
--   `delivery_target.set` / `delivery_target.clear`). Status (on track, at
--   risk, late, done) is never stored: it is computed from tasks.
-- - lead_contact_attempts: a recorded attempt to reach a lead (phone, email,
--   text, WhatsApp, in person). Append-only. Speed to lead counts these
--   together with sent deliveries and LIE call attempts.
-- Additive only. No existing table changes; no existing data is migrated.
set search_path = ops;

create table proposal_option_costs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  proposal_version_id uuid not null,
  option_key text not null check (option_key ~ '^(all|option-[1-9][0-9]?)$'),
  cost_minor bigint not null check (cost_minor >= 0 and cost_minor <= 100000000000),
  currency text not null check (currency ~ '^[a-z]{3}$'),
  note text check (note is null or length(note) <= 2000),
  version integer not null default 1 check (version >= 1),
  set_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, proposal_version_id, option_key),
  foreign key (organization_id, proposal_version_id) references proposal_versions (organization_id, id),
  foreign key (organization_id, set_by) references memberships (organization_id, id)
);

create table delivery_targets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  project_id uuid not null,
  milestone_key text check (milestone_key is null or milestone_key ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  target_on date not null,
  note text check (note is null or length(note) <= 2000),
  version integer not null default 1 check (version >= 1),
  set_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, project_id) references projects (organization_id, id),
  foreign key (organization_id, set_by) references memberships (organization_id, id)
);
create unique index delivery_targets_one on delivery_targets (organization_id, project_id, coalesce(milestone_key, ''));

create table lead_contact_attempts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  lead_id uuid not null,
  channel text not null check (channel in ('phone', 'email', 'text', 'whatsapp', 'in_person', 'other')),
  attempted_at timestamptz not null,
  note text check (note is null or length(note) <= 2000),
  recorded_by uuid not null,
  created_at timestamptz not null default now(),
  check (attempted_at <= created_at + interval '5 minutes'),
  foreign key (organization_id, lead_id) references leads (organization_id, id),
  foreign key (organization_id, recorded_by) references memberships (organization_id, id)
);
create index lead_contact_attempts_lead on lead_contact_attempts (organization_id, lead_id, attempted_at);

create function lead_contact_attempts_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'lead_contact_attempts is append-only';
end $$;
create trigger lead_contact_attempts_append_only before update or delete on lead_contact_attempts
  for each row execute function lead_contact_attempts_append_only();
