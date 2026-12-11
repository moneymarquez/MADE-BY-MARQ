-- LIE: Lead Intelligence Engine (prospecting → calls → booking → presales).
-- Chain: campaign → run → candidate → business/branch → evidence/finding →
-- opportunity → call attempt / follow-up → booking (ops.appointments) →
-- questionnaire → profile/artifact → handoff (ops.engagements/ops.projects).
-- Numbered 0024 so it can land before or after #62's 0023.

alter table leads drop constraint leads_source_check;
alter table leads add constraint leads_source_check
  check (source in ('website_audit', 'website_booking', 'website_quiz', 'manual', 'import', 'referral', 'prospecting'));

-- Standing preferences (versioned). Per-run overrides live on the run.
create table lie_preferences (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  membership_id uuid,
  version integer not null check (version >= 1),
  prefs jsonb not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (organization_id, membership_id, version)
);

create table lie_campaigns (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  name text not null check (length(name) between 1 and 200),
  -- Optional future client this campaign is run for (agency first, client later).
  for_client_id uuid,
  mode text not null check (mode in ('free_scrape', 'high_demand', 'growth_signals')),
  territory_mode text not null default 'user_selected' check (territory_mode in ('user_selected', 'agent_recommended')),
  state text not null,
  counties text[] not null default '{}',
  cities text[] not null default '{}',
  industries text[] not null default '{}',
  problem_filters text[] not null default '{}',
  signal jsonb,                 -- high_demand / growth_signals: dated event + source
  recommendation jsonb,         -- agent-recommended territory: ranked samples and why
  created_by uuid,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, for_client_id) references clients (organization_id, id)
);

create table lie_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  campaign_id uuid not null,
  status text not null default 'queued' check (status in ('queued', 'running', 'paused', 'completed', 'shortfall', 'failed', 'cancelled')),
  target integer not null check (target between 1 and 30000),
  source_kind text not null check (source_kind in ('overture', 'osm', 'manual', 'fixture')),
  source_release text not null,
  source_attribution jsonb not null default '[]',
  cursor jsonb not null default '{}',
  limits jsonb not null,        -- pages, browser_seconds, tokens, cash_cents, per_page
  usage jsonb not null default '{"pages":0,"browser_seconds":0,"tokens":0,"cash_cents":0}',
  stage_counts jsonb not null default '{}',
  failures jsonb not null default '[]',
  preferences_version integer,
  overrides jsonb not null default '{}',
  shortfall_reason text,
  last_error text,
  idempotency_key text not null,
  created_by uuid,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, idempotency_key),
  foreign key (organization_id, campaign_id) references lie_campaigns (organization_id, id)
);

-- Canonical business (the buyer). Branches hang off it.
create table lie_businesses (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  dedupe_key text not null,
  name text not null,
  normalized_name text not null,
  parent text,
  website text,
  website_domain text,
  phone_e164 text,
  hq_city text,
  hq_county text,
  state text,
  timezone text,
  industry text,
  independence text not null default 'unknown' check (independence in ('independent', 'regional', 'corporate', 'unknown')),
  activity text not null default 'unknown' check (activity in ('active', 'closed', 'unknown')),
  service_area jsonb not null default '{"verified":false,"towns":[]}',
  owner_contact jsonb,          -- {name, role, attribution: published|owner_confirmed, source_url}
  sources jsonb not null default '[]',
  client_id uuid,
  lead_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, dedupe_key)
);
create index lie_businesses_phone on lie_businesses (organization_id, phone_e164);
create index lie_businesses_domain on lie_businesses (organization_id, website_domain);

create table lie_branches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  business_id uuid not null,
  address_key text not null,
  address jsonb not null,
  city text,
  county text,
  phone_e164 text,
  lat double precision,
  lon double precision,
  source_ids text[] not null default '{}',
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, business_id, address_key),
  foreign key (organization_id, business_id) references lie_businesses (organization_id, id)
);

create table lie_candidates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  run_id uuid not null,
  source_id text not null,
  raw jsonb not null,
  stage text not null default 'raw' check (stage in ('raw', 'duplicate', 'held', 'suppressed', 'checked', 'qualified', 'rejected', 'retry')),
  reason text,
  business_id uuid,
  branch_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (run_id, source_id),
  foreign key (organization_id, run_id) references lie_runs (organization_id, id),
  foreign key (organization_id, business_id) references lie_businesses (organization_id, id)
);
create index lie_candidates_run_stage on lie_candidates (run_id, stage);

create table lie_evidence (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  business_id uuid not null,
  run_id uuid,
  kind text not null check (kind in ('website', 'profile', 'listing', 'signal', 'owner')),
  url text,
  final_url text,
  outcome text not null check (outcome in ('ok', 'blocked', 'robots_denied', 'error', 'timeout', 'not_found', 'skipped')),
  http_status integer,
  frame_allowed boolean,
  profile_match text check (profile_match in ('exact', 'candidate', 'absent', 'unknown')),
  capture jsonb,                -- {viewport, title, regions:[{n, finding_key, box}], text_excerpt}
  reviews jsonb,                -- {count|null, rating|null, provider, retrieved_at} — never generated
  checked_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, business_id) references lie_businesses (organization_id, id)
);
create index lie_evidence_business on lie_evidence (business_id, checked_at desc);

create table lie_findings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  business_id uuid not null,
  evidence_id uuid,
  recipe text not null,
  recipe_version integer not null,
  finding_key text not null,
  customer_task text not null,
  observed text not null,
  hypothesis text not null,
  alternative text,
  discovery_line text not null,
  simple_service text not null,
  technical_scope text not null,
  source_url text,
  path_inspected text,
  checked_at timestamptz not null,
  strength integer not null check (strength between 1 and 5),
  basis text not null default 'observed' check (basis in ('observed', 'hypothesis', 'owner_confirmed')),
  status text not null default 'open' check (status in ('open', 'confirmed', 'corrected', 'dismissed', 'recheck')),
  owner_correction text,
  history jsonb not null default '[]',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, business_id, finding_key),
  foreign key (organization_id, business_id) references lie_businesses (organization_id, id)
);

create table lie_opportunities (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  business_id uuid not null,
  campaign_id uuid not null,
  run_id uuid,
  status text not null default 'qualified' check (status in (
    'qualified', 'held', 'in_session', 'no_answer', 'voicemail', 'gatekeeper', 'wrong_number', 'callback',
    'declined', 'interested', 'booked', 'meeting_held', 'proposal', 'won', 'lost', 'do_not_contact')),
  qualification jsonb not null,   -- {rule:'three_issues'|'single_issue_exception', rationale, finding_ids, rubric_version}
  recommended_offer text,
  why_call text,
  opening_offer text,
  best_question text,
  caller_membership_id uuid,
  client_id uuid,
  contact_id uuid,
  engagement_id uuid,
  appointment_id uuid,
  last_attempt_at timestamptz,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, campaign_id, business_id),
  foreign key (organization_id, business_id) references lie_businesses (organization_id, id),
  foreign key (organization_id, campaign_id) references lie_campaigns (organization_id, id)
);

-- Explicit opt-outs. Matched by phone, domain or business across every
-- future run and session.
create table lie_suppressions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  business_id uuid,
  phone_e164 text,
  website_domain text,
  reason text not null,
  source text not null,
  recorded_by uuid,
  created_at timestamptz not null default now(),
  lifted_at timestamptz,
  lifted_by uuid,
  check (business_id is not null or phone_e164 is not null or website_domain is not null)
);
create index lie_suppressions_phone on lie_suppressions (organization_id, phone_e164) where lifted_at is null;

create table lie_pitch_templates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  key text not null,
  name text not null,
  kind text not null check (kind in ('base', 'variant')),
  opener text not null check (opener in ('permission_first', 'customer_path', 'demand_growth')),
  owner_membership_id uuid,
  current_version integer not null default 1,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, key)
);

create table lie_pitch_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  template_id uuid not null,
  version integer not null,
  body jsonb not null,            -- {opener_line, roadmap[6], offer_key, notes}
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (template_id, version),
  foreign key (organization_id, template_id) references lie_pitch_templates (organization_id, id)
);

create table lie_call_sessions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  caller_membership_id uuid not null,
  opportunity_ids uuid[] not null check (cardinality(opportunity_ids) between 1 and 30),
  position integer not null default 0,
  status text not null default 'open' check (status in ('open', 'completed', 'abandoned')),
  drafts jsonb not null default '{}',   -- per opportunity: {notes, pitch_version_id, panel}
  idempotency_key text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, idempotency_key)
);

create table lie_call_attempts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  session_id uuid,
  opportunity_id uuid not null,
  caller_membership_id uuid not null,
  dialed_phone text,
  outcome text not null check (outcome in ('no_answer', 'voicemail', 'front_desk', 'wrong_number', 'declined', 'callback', 'interested', 'do_not_contact')),
  reached text not null check (reached in ('nobody', 'gatekeeper', 'owner', 'other')),
  interest text not null check (interest in ('none', 'unknown', 'some', 'interested')),
  next_action text,
  declined_stage text check (declined_stage in ('before_opener', 'after_opener', 'after_finding', 'after_offer')),
  declined_reason text check (declined_reason in ('no_need', 'already_covered', 'timing', 'price', 'no_reason', 'other')),
  exact_words text,
  notes text,
  pitch_version_id uuid,
  offer_key text,
  price_quoted_usd integer,
  idempotency_key text not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, idempotency_key),
  foreign key (organization_id, opportunity_id) references lie_opportunities (organization_id, id)
);
create index lie_call_attempts_opp on lie_call_attempts (opportunity_id, created_at);

create table lie_follow_ups (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  opportunity_id uuid not null,
  attempt_id uuid,
  reason text not null,
  due_at timestamptz not null,
  timezone text not null,
  ask_for text,
  assigned_to uuid not null,
  status text not null default 'open' check (status in ('open', 'done', 'cancelled')),
  history jsonb not null default '[]',
  notification_status text not null default 'not_sent' check (notification_status in ('not_sent', 'sent', 'failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, opportunity_id) references lie_opportunities (organization_id, id)
);

create table lie_interest (
  opportunity_id uuid primary key,
  organization_id uuid not null,
  contact_name text,
  contact_role text,
  best_phone text,
  email text,
  calendar_pref text check (calendar_pref in ('google', 'apple', 'outlook', 'other')),
  recap text,
  problems_feedback text,
  services_pitched text[] not null default '{}',
  services_wanted text[] not null default '{}',
  meeting_value text,
  attendees text,
  tags text[] not null default '{}',
  vision_customer text,
  vision_jobs text,
  private_impressions text,
  version integer not null default 1,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  foreign key (organization_id, opportunity_id) references lie_opportunities (organization_id, id)
);

create table lie_bookings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  opportunity_id uuid not null,
  appointment_id uuid,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  organizer_timezone text not null,
  prospect_timezone text not null,
  save_status text not null default 'pending' check (save_status in ('pending', 'done', 'failed')),
  meet_status text not null default 'not_requested' check (meet_status in ('not_requested', 'pending', 'ready', 'failed', 'off')),
  invite_status text not null default 'not_requested' check (invite_status in ('not_requested', 'pending', 'sent', 'failed', 'rescheduled', 'cancelled', 'off')),
  invite_delivery_id uuid,
  ics text,
  history jsonb not null default '[]',
  idempotency_key text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, idempotency_key),
  foreign key (organization_id, opportunity_id) references lie_opportunities (organization_id, id)
);

create table lie_questionnaires (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  opportunity_id uuid not null,
  version integer not null,
  status text not null default 'draft' check (status in ('draft', 'approved', 'sent', 'submitted', 'superseded')),
  fields jsonb not null,
  intro jsonb not null,
  snapshot_hash text,
  approved_by uuid,
  approved_at timestamptz,
  token_hash text unique,
  expires_at timestamptz,
  delivery_id uuid,
  answers jsonb not null default '{}',
  opened_at timestamptz,
  started_at timestamptz,
  submitted_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (opportunity_id, version),
  foreign key (organization_id, opportunity_id) references lie_opportunities (organization_id, id)
);

create table lie_domain_checks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  questionnaire_id uuid not null,
  domain text not null,
  preference integer not null,
  result text not null check (result in ('available', 'unavailable', 'premium_or_restricted', 'unknown')),
  provider text not null,
  checked_at timestamptz not null default now()
);

create table lie_profiles (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  opportunity_id uuid not null,
  version integer not null,
  data jsonb not null,            -- field → {value, provenance, superseded:[...]}
  reason text not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (opportunity_id, version),
  foreign key (organization_id, opportunity_id) references lie_opportunities (organization_id, id)
);

create table lie_presales (
  opportunity_id uuid primary key,
  organization_id uuid not null,
  status text not null default 'preparing' check (status in ('preparing', 'ready', 'meeting_held', 'no_show', 'closed')),
  meeting_at timestamptz,
  missing jsonb not null default '[]',
  outcome jsonb,                  -- {held, decision, revised_scope, objections, next_owner, next_date}
  stale_reason text,
  updated_at timestamptz not null default now(),
  foreign key (organization_id, opportunity_id) references lie_opportunities (organization_id, id)
);

create table lie_artifacts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  opportunity_id uuid not null,
  kind text not null check (kind in ('mockup', 'plan')),
  version integer not null,
  profile_version integer not null,
  content jsonb not null,
  lineage jsonb not null,         -- element → {basis: research|owner_input|assumption, ref}
  visibility text not null default 'private' check (visibility in ('private', 'shared')),
  idempotency_key text not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (opportunity_id, kind, version),
  unique (organization_id, idempotency_key),
  foreign key (organization_id, opportunity_id) references lie_opportunities (organization_id, id)
);

-- One per engagement: retries resolve to the same row.
create table lie_handoffs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  opportunity_id uuid not null,
  engagement_id uuid not null,
  project_id uuid,
  offer_key text,
  quoted_usd integer,
  contracted_minor bigint,
  invoiced_minor bigint not null default 0,
  received_minor bigint not null default 0,
  promises jsonb not null default '[]',
  reporting_cadence text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, engagement_id),
  foreign key (organization_id, opportunity_id) references lie_opportunities (organization_id, id)
);
