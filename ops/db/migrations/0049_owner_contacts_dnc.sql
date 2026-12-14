set search_path = ops;
-- #79: owner names from free sources, owner phone candidates and the
-- national Do Not Call list. Every number has a source or an "added by".

-- Phone numbers for a business beyond its listed line: extra numbers seen on
-- its own site, and owner cell numbers a person pasted after a manual lookup.
create table lie_owner_phones (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  business_id uuid not null references lie_businesses(id) on delete cascade,
  phone_e164 text not null check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  kind text not null check (kind in ('owner_cell', 'listed')),
  source text not null check (source in ('manual', 'website', 'facebook')),
  source_url text check (source_url is null or length(source_url) <= 2000),
  label text check (label is null or length(label) <= 120),
  status text not null default 'unconfirmed' check (status in ('unconfirmed', 'confirmed', 'bad')),
  bad_reason text check (bad_reason in ('wrong_person', 'disconnected')),
  status_by uuid,
  status_at timestamptz,
  dnc boolean not null default false,
  dnc_source text check (dnc_source in ('registry', 'manual')),
  dnc_override_reason text check (dnc_override_reason is null or length(dnc_override_reason) between 3 and 500),
  dnc_override_by uuid,
  dnc_override_at timestamptz,
  added_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, business_id, phone_e164),
  -- A pasted number always records who added it; a found one always has a source page.
  constraint lie_owner_phones_provenance check ((source = 'manual' and added_by is not null) or (source <> 'manual' and source_url is not null)),
  constraint lie_owner_phones_bad_reason check ((status = 'bad') = (bad_reason is not null))
);
create index lie_owner_phones_business on lie_owner_phones (business_id);
create index lie_owner_phones_phone on lie_owner_phones (organization_id, phone_e164);

-- Numbers from the National Do Not Call Registry area-code files the owner
-- downloads (free for up to five area codes) and imports.
create table lie_dnc_imports (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  file_name text check (file_name is null or length(file_name) <= 200),
  area_codes text[] not null default '{}',
  rows_read integer not null default 0,
  numbers integer not null default 0,
  rejected integer not null default 0,
  imported_by uuid,
  created_at timestamptz not null default now()
);
create table lie_dnc_numbers (
  organization_id uuid not null references organizations(id) on delete cascade,
  phone_e164 text not null,
  area_code text not null,
  import_id uuid not null references lie_dnc_imports(id) on delete cascade,
  primary key (organization_id, phone_e164)
);
create index lie_dnc_numbers_area on lie_dnc_numbers (organization_id, area_code);

-- Which owner number a call outcome was about.
alter table lie_call_attempts add column owner_phone_id uuid references lie_owner_phones(id) on delete set null;
