-- W4 (§10): client portal v2, adapted from Mastermind schema_057 to
-- Postgres with server-side authorization (no row policies, no broad row
-- updates: every write goes through server/ops/portal-v2.ts, scoped to the
-- client's own membership and audited).
--
--   portal_reviews       a specific artifact version the team asks the
--                        client to approve; decisions are version-bound
--   portal_changelog     what changed and why (visible rows only)
--   portal_updates       the weekly update
--   portal_resources     guides, video walkthroughs and links
--   portal_tickets       help requests, change requests (what you want /
--                        what to avoid / what you prefer) and bugs
--   portal_messages      the conversation on a ticket, attachments by
--                        private storage key
--   portal_metrics       verified numbers (inquiries, appointments,
--                        revenue) recorded per period with their source

create table portal_reviews (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  artifact_version_id uuid not null,
  title text not null check (length(title) between 1 and 200),
  note text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'changes_requested', 'withdrawn', 'superseded')),
  requested_by uuid not null,
  requested_at timestamptz not null default now(),
  decided_by uuid,
  decided_at timestamptz,
  decision_note text,
  unique (organization_id, id),
  foreign key (organization_id, client_id, artifact_version_id) references artifact_versions (organization_id, client_id, id)
);
create unique index portal_reviews_open on portal_reviews (organization_id, artifact_version_id) where status = 'pending';
create index portal_reviews_client on portal_reviews (organization_id, client_id, status, requested_at desc);

create table portal_changelog (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  what text not null check (length(btrim(what)) between 1 and 500),
  why text check (why is null or length(why) <= 2000),
  happened_on date not null default current_date,
  visible_to_client boolean not null default true,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  foreign key (organization_id, client_id) references clients (organization_id, id)
);
create index portal_changelog_client on portal_changelog (organization_id, client_id, happened_on desc);

create table portal_updates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  week_of date not null,
  body text not null check (length(btrim(body)) between 1 and 4000),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, client_id, week_of),
  foreign key (organization_id, client_id) references clients (organization_id, id)
);

create table portal_resources (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  kind text not null check (kind in ('guide', 'video', 'link')),
  title text not null check (length(title) between 1 and 200),
  url text not null check (url ~ '^https://' and length(url) <= 1000),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  foreign key (organization_id, client_id) references clients (organization_id, id)
);

create table portal_tickets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  kind text not null check (kind in ('help', 'change_request', 'bug')),
  title text not null check (length(btrim(title)) between 1 and 200),
  want text,
  avoid text,
  prefer text,
  element text check (element is null or length(element) <= 300),
  review_id uuid,
  artifact_version_id uuid,
  escalated boolean not null default false,
  status text not null default 'open' check (status in ('open', 'answered', 'resolved')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, client_id) references clients (organization_id, id),
  foreign key (organization_id, review_id) references portal_reviews (organization_id, id),
  -- A change request names what they want, what to avoid and what they prefer.
  check (kind <> 'change_request' or (length(btrim(coalesce(want, ''))) > 0 and length(btrim(coalesce(avoid, ''))) > 0 and length(btrim(coalesce(prefer, ''))) > 0))
);
create index portal_tickets_client on portal_tickets (organization_id, client_id, status, updated_at desc);

create table portal_messages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  ticket_id uuid not null,
  author_kind text not null check (author_kind in ('client', 'team')),
  author_membership_id uuid not null,
  body text not null check (length(btrim(body)) between 1 and 4000),
  attachment_key text,
  attachment_name text,
  attachment_mime text,
  attachment_size integer,
  created_at timestamptz not null default now(),
  foreign key (organization_id, ticket_id) references portal_tickets (organization_id, id)
);
create index portal_messages_ticket on portal_messages (ticket_id, created_at);

create table portal_metrics (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  metric text not null check (metric in ('inquiries', 'appointments', 'revenue_minor')),
  period_start date not null,
  value bigint not null check (value >= 0),
  source text not null check (length(source) between 1 and 200),
  recorded_by uuid not null,
  recorded_at timestamptz not null default now(),
  unique (organization_id, client_id, metric, period_start),
  foreign key (organization_id, client_id) references clients (organization_id, id)
);
