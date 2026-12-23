set search_path = ops;
-- #87 (ported as 0054): a free note per lead, written on the review card and shown again on
-- the Showcase / call screen. One note per business (the lead), so it stays
-- the same across searches and sessions. Separate from approval_note (the
-- note on an approve/reject decision), ops.notes (CRM clients) and call
-- outcome notes. Never applied to staging or production without the
-- owner's approval and a backup.
create table lie_lead_notes (
  organization_id uuid not null references organizations(id) on delete cascade,
  business_id uuid not null,
  body text not null check (length(body) <= 4000),
  version integer not null default 1,
  updated_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (organization_id, business_id),
  foreign key (organization_id, business_id) references lie_businesses (organization_id, id) on delete cascade
);
