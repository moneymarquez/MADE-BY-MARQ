-- 0046 Studio gaps (run 2 WS-L).
--
-- - design_assets: images a designer uploads directly in the Design Studio
--   (PNG, JPEG, WebP; 1 byte to 5 MB; the same content sniffing as the
--   questionnaire uploads). Stored in private object storage, never a
--   public URL. Belongs to a client engagement (the design's onboarding
--   profile) and, when it exists, its Studio project. Placed in a design as
--   `asset:<id>` exactly like a questionnaire upload.
-- - projects.repository_url: the client's code repository as recorded by
--   the owner or a manager (https only). Nothing calls the repository host;
--   the Backend Studio "Client development" view only shows what is recorded.
-- Additive only.
set search_path = ops;

create table design_assets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  engagement_id uuid not null,
  project_id uuid,
  filename text not null check (filename ~ '^[A-Za-z0-9_.-]{1,120}$'),
  mime_type text not null check (mime_type in ('image/png', 'image/jpeg', 'image/webp')),
  size_bytes integer not null check (size_bytes > 0 and size_bytes <= 5000000),
  sha256 text not null,
  storage_key text not null,
  note text check (note is null or length(note) <= 300),
  uploaded_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, client_id, id),
  foreign key (organization_id, client_id, engagement_id) references engagements (organization_id, client_id, id),
  foreign key (organization_id, client_id, project_id) references projects (organization_id, client_id, id),
  foreign key (organization_id, uploaded_by) references memberships (organization_id, id)
);
create index design_assets_client on design_assets (organization_id, client_id, created_at desc);
create index design_assets_project on design_assets (organization_id, project_id) where project_id is not null;

alter table projects
  add column repository_url text check (repository_url is null or (repository_url ~ '^https://[^\s]+$' and length(repository_url) <= 500)),
  add column repository_recorded_by uuid,
  add column repository_recorded_at timestamptz,
  add constraint projects_repository_recorded_by foreign key (organization_id, repository_recorded_by) references memberships (organization_id, id);
