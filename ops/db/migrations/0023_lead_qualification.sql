-- 0023 lead qualification (issue #22, DEV-054; plan M-0015, D-15).
--
-- - qualification_settings: one row per organization. `enabled` lets a
--   quiz lead that ticked WhatsApp consent start the fixed script on its
--   own; off (the default) means only the owner starts it from the lead.
--   `mode` is D-15: approve (every message is drafted for the owner) or
--   auto (the FIXED script's messages queue without a click). The server
--   refuses auto on staging and before 20 real leads were handed off in
--   approve mode. Free-form replies are always approval-bound.
-- - lead_qualifications: the per-lead state machine
--   invited → qualifying (q1..q3) → offering → booked → handed_off,
--   plus stalled (no reply, or stopped by the owner) and opted_out.
--   needs_owner says why it waits for the owner (an unexpected reply, a
--   reschedule request, no usable template, ...). version guards every
--   transition against a concurrent one.
-- - qualification_transitions: the history of every transition, shown on
--   the company timeline.
set search_path = ops;

create table qualification_settings (
  organization_id uuid primary key references organizations(id),
  enabled boolean not null default false,
  mode text not null default 'approve' check (mode in ('approve', 'auto')),
  invite_template text check (invite_template ~ '^[a-z0-9_]+$'),
  nudge_template text check (nudge_template ~ '^[a-z0-9_]+$'),
  template_language text not null default 'en_US' check (template_language ~ '^[a-z]{2,3}(_[A-Z]{2})?$'),
  organizer_membership_id uuid,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  foreign key (organization_id, organizer_membership_id) references memberships (organization_id, id)
);

create table lead_qualifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  lead_id uuid not null,
  thread_id uuid not null,
  script_version text not null,
  state text not null default 'invited' check (state in ('invited', 'qualifying', 'offering', 'booked', 'handed_off', 'stalled', 'opted_out')),
  question_index integer not null default 0 check (question_index between 0 and 3),
  answers jsonb not null default '{}',
  mode text not null check (mode in ('approve', 'auto')),
  needs_owner text check (length(needs_owner) <= 300),
  stalled_from text check (stalled_from in ('invited', 'qualifying', 'offering')),
  client_id uuid,
  engagement_id uuid,
  project_draft jsonb,
  offer_id uuid,
  offers_made integer not null default 0,
  appointment_id uuid,
  nudged_at timestamptz,
  last_transition_at timestamptz not null default now(),
  version integer not null default 1,
  started_by uuid,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, lead_id),
  foreign key (organization_id, lead_id) references leads (organization_id, id),
  foreign key (organization_id, thread_id) references message_threads (organization_id, id),
  foreign key (organization_id, client_id) references clients (organization_id, id),
  foreign key (organization_id, engagement_id) references engagements (organization_id, id),
  check ((state = 'stalled') = (stalled_from is not null))
);
create index lead_qualifications_thread on lead_qualifications (thread_id);
create index lead_qualifications_open on lead_qualifications (organization_id, state) where state not in ('handed_off', 'opted_out');

create table qualification_transitions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  qualification_id uuid not null,
  from_state text not null,
  to_state text not null,
  question_index integer not null,
  cause text not null check (cause in ('reply', 'owner', 'timer', 'system', 'opt_out')),
  reason text not null check (length(reason) <= 300),
  inbound_message_id uuid,
  delivery_id uuid,
  actor uuid,
  at timestamptz not null default now(),
  foreign key (organization_id, qualification_id) references lead_qualifications (organization_id, id)
);
create index qualification_transitions_q on qualification_transitions (qualification_id, at);
