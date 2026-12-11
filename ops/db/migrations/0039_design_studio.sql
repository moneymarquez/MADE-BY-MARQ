-- 0039 Design Studio (master brief §6 mockups, §7 Design Studio; run 2 WS-D;
-- MB-6.10, MB-7.5 Design).
--
-- - design_documents: one editable design source (website pages, logo and
--   brand kit, social posts / profile grid, ad creatives) for a client
--   engagement (the onboarding profile; the Studio project when it exists).
--   status: draft → in_review → approved ("ready to send to the client").
--   Approval is by the owner or a manager, pinned to one saved version, and
--   audited; saving a newer version returns the document to draft. Nothing
--   is ever sent from here.
-- - design_versions: immutable saved versions of the structured JSON
--   document (never a flat image). Append-only (trigger). Restoring an old
--   version writes a NEW version (source 'restore').
-- - design_feedback: targeted comments attached to one element / layer id
--   of one version, with a revision queue (open / resolved, assignee) and an
--   optional AI revision task (ops.tasks, run only through the Task Desk
--   agent gate).
-- Additive only; no existing table changes.
set search_path = ops;

create table design_documents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  engagement_id uuid not null,
  kind text not null check (kind in ('website', 'logo', 'social', 'ad')),
  title text not null check (length(btrim(title)) between 1 and 160),
  template text not null check (template ~ '^[a-z][a-z0-9-]{0,40}$'),
  status text not null default 'draft' check (status in ('draft', 'in_review', 'approved')),
  head_version integer not null default 0 check (head_version >= 0),
  review_version integer,
  submitted_by uuid,
  submitted_at timestamptz,
  approved_version integer,
  approved_by uuid,
  approved_at timestamptz,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, client_id, id),
  foreign key (organization_id, client_id, engagement_id) references engagements (organization_id, client_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  foreign key (organization_id, submitted_by) references memberships (organization_id, id),
  foreign key (organization_id, approved_by) references memberships (organization_id, id),
  check ((status = 'approved') = (approved_version is not null and approved_by is not null and approved_at is not null)),
  check (status <> 'in_review' or review_version is not null)
);
create index design_documents_org_client on design_documents (organization_id, client_id, updated_at desc);
create index design_documents_engagement on design_documents (organization_id, engagement_id);

create table design_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  document_id uuid not null,
  version integer not null check (version >= 1),
  doc jsonb not null check (jsonb_typeof(doc) = 'object'),
  content_hash text not null,
  source text not null check (source in ('template', 'blank', 'manual', 'restore')),
  restored_from integer,
  note text check (note is null or length(note) <= 300),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, document_id, version),
  foreign key (organization_id, client_id, document_id) references design_documents (organization_id, client_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  check ((source = 'restore') = (restored_from is not null))
);

create function design_versions_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'design_versions is append-only';
end $$;
create trigger design_versions_append_only before update or delete on design_versions
  for each row execute function design_versions_append_only();

create table design_feedback (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  document_id uuid not null,
  version integer not null check (version >= 1),
  element_id text not null check (element_id ~ '^[a-z][a-z0-9-]{0,40}$'),
  element_label text not null check (length(element_label) between 1 and 120),
  body text not null check (length(btrim(body)) between 1 and 2000),
  status text not null default 'open' check (status in ('open', 'resolved')),
  assignee_membership_id uuid,
  resolution text check (resolution is null or length(resolution) <= 2000),
  resolved_by uuid,
  resolved_at timestamptz,
  task_id uuid,
  row_version integer not null default 1 check (row_version >= 1),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, client_id, document_id) references design_documents (organization_id, client_id, id),
  foreign key (organization_id, document_id, version) references design_versions (organization_id, document_id, version),
  foreign key (organization_id, assignee_membership_id) references memberships (organization_id, id),
  foreign key (organization_id, resolved_by) references memberships (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  foreign key (organization_id, task_id) references tasks (organization_id, id),
  check ((status = 'resolved') = (resolved_by is not null and resolved_at is not null))
);
create index design_feedback_doc on design_feedback (organization_id, document_id, status);
create index design_feedback_assignee on design_feedback (organization_id, assignee_membership_id) where status = 'open';
