set search_path = ops;
-- Growth engine and CEO operating system (master brief, Dec 21).
--
-- The control plane for Made by Marq's own lead generation: one pause
-- switch, per-channel pauses and goals, a registry of capabilities with an
-- owner-chosen mode (off / prepare / auto), bounded jobs, versioned
-- artifacts with independent reviews, and external actions that can only
-- leave through an owner approval (ops.approvals, kind 'growth_batch') or
-- an explicit, versioned owner policy. Nothing here sends, publishes or
-- spends by itself: dispatch also needs the provider's OPS_FLAG_* switch.
--
-- Tables are prefixed ge_ so they are not confused with the client Growth
-- Manager tables (growth_*, migration 0037). Not applied to staging or
-- production until the owner approves it after a backup.

create table ge_settings (
  organization_id uuid primary key references organizations(id),
  paused boolean not null default false,
  paused_reason text check (length(paused_reason) <= 300),
  paused_by uuid,
  paused_at timestamptz,
  -- Owner-approved objective, e.g. {"qualified_meetings_per_week": 10}. Empty until set.
  objective jsonb not null default '{}',
  -- Ceilings for model and provider spend on growth work, in cents. 0 = no paid model calls.
  daily_cap_minor bigint not null default 0 check (daily_cap_minor >= 0),
  monthly_cap_minor bigint not null default 0 check (monthly_cap_minor >= 0),
  -- Optional second reviewer (xAI Grok). Off by default; see growth-engine/reviewers.ts.
  second_review text not null default 'off' check (second_review in ('off', 'shadow', 'on')),
  -- Who outreach comes from (CAN-SPAM: truthful sender and a postal address):
  -- {"name","business","address","reply_to"}. Email drafts are held until it is set.
  sender jsonb not null default '{}',
  -- The daily orchestrator (worker tick) only runs for an organization whose
  -- owner switched it on. Off by default: no recurring work until then.
  autorun boolean not null default false,
  version integer not null default 1,
  updated_by uuid,
  updated_at timestamptz not null default now()
);

create table ge_channels (
  organization_id uuid not null references organizations(id),
  channel text not null check (channel in ('business_prospecting', 'paid_advertising', 'website_inquiries', 'recruitment', 'referrals', 'organic_marketing')),
  paused boolean not null default false,
  paused_reason text check (length(paused_reason) <= 300),
  -- Owner-set goal for the channel, e.g. {"metric":"qualified_bookings","per_week":3}.
  goal jsonb not null default '{}',
  version integer not null default 1,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  primary key (organization_id, channel)
);

-- One row per capability (a bounded kind of work in one channel).
create table ge_capabilities (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  channel text not null,
  key text not null check (key ~ '^[a-z][a-z_]{1,40}\.[a-z][a-z_]{1,40}$'),
  -- internal: research, drafts, reviews. external: leaves the building (send, publish, spend, hire).
  effect text not null check (effect in ('internal', 'external')),
  -- What the owner chose. Auto is only accepted after the promotion rule (growth-engine/model.ts).
  desired_mode text not null default 'off' check (desired_mode in ('off', 'prepare', 'auto')),
  -- Run limits the owner approved, e.g. {"per_run":20,"per_day":20}.
  limits jsonb not null default '{}',
  policy_version integer not null default 1,
  -- Independent audits of representative decisions: consecutive unchanged approvals.
  audit_streak integer not null default 0 check (audit_streak >= 0),
  -- Routine rejections (timestamps), for "two within 7 days lowers to prepare".
  rejections jsonb not null default '[]',
  -- Set when a critical violation paused this capability; cleared by the owner.
  critical_at timestamptz,
  critical_reason text,
  demoted_reason text,
  last_run_at timestamptz,
  version integer not null default 1,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, key),
  foreign key (organization_id, channel) references ge_channels (organization_id, channel)
);

-- Every policy change (global, channel, capability, settings): old and new state.
create table ge_policy_history (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  scope text not null check (scope in ('global', 'channel', 'capability', 'settings')),
  scope_key text not null,
  actor_kind text not null check (actor_kind in ('user', 'agent', 'system')),
  actor_id uuid,
  old_state jsonb not null,
  new_state jsonb not null,
  reason text check (length(reason) <= 500),
  occurred_at timestamptz not null default now()
);
create index ge_policy_history_scope on ge_policy_history (organization_id, scope, scope_key, occurred_at desc);

-- Bounded job DAG. Executed through the existing outbox (kind 'ge.job').
create table ge_jobs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  channel text not null,
  capability_key text not null,
  parent_id uuid,
  depth integer not null default 0 check (depth between 0 and 3),
  state text not null default 'queued' check (state in ('queued', 'running', 'waiting_dependencies', 'waiting_approval', 'paused', 'retry_scheduled', 'completed', 'failed', 'canceled')),
  trigger text not null check (trigger in ('manual', 'schedule', 'event', 'command')),
  input jsonb not null default '{}',
  result jsonb,
  blocker text,
  idempotency_key text not null,
  attempts integer not null default 0,
  created_by uuid,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, idempotency_key),
  foreign key (organization_id, parent_id) references ge_jobs (organization_id, id)
);
create index ge_jobs_state on ge_jobs (organization_id, state, created_at desc);

-- Versioned deliverables (drafts, call cards, plans). content_hash binds reviews and approvals.
create table ge_artifacts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  job_id uuid not null,
  channel text not null,
  kind text not null check (kind ~ '^[a-z][a-z_]{1,40}$'),
  subject_type text,
  subject_id uuid,
  version integer not null default 1 check (version >= 1),
  content jsonb not null,
  content_hash text not null,
  -- [{type, id?, url?, observed, checked_at}] — every claim points here.
  evidence jsonb not null default '[]',
  authored_by_kind text not null check (authored_by_kind in ('rules', 'agent')),
  authored_by text not null,
  status text not null default 'drafted' check (status in ('drafted', 'validated', 'revise', 'blocked', 'escalated', 'approved_internal', 'pending_owner', 'authorized', 'rejected', 'canceled', 'held')),
  revisions integer not null default 0 check (revisions between 0 and 2),
  validation jsonb not null default '{}',
  -- Marked when the record came from the sandbox walkthrough, never real work.
  synthetic boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, job_id) references ge_jobs (organization_id, id)
);
create index ge_artifacts_job on ge_artifacts (organization_id, job_id);
create index ge_artifacts_subject on ge_artifacts (organization_id, subject_type, subject_id);
create unique index ge_artifacts_one_open on ge_artifacts (organization_id, channel, kind, subject_id)
  where subject_id is not null and status in ('drafted', 'validated', 'revise', 'escalated', 'approved_internal', 'pending_owner');

-- Independent reviews. Short factual reasons only, never private model reasoning.
create table ge_reviews (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  artifact_id uuid not null,
  artifact_version integer not null,
  reviewer_role text not null,
  reviewer_identity text not null,
  provider text not null,
  model_version text,
  verdict text not null check (verdict in ('pass', 'revise', 'block', 'escalate')),
  evidence_ids text[] not null default '{}',
  reason_codes text[] not null default '{}',
  rationale text not null check (length(rationale) <= 600),
  corrections jsonb not null default '[]',
  uncertainty numeric check (uncertainty between 0 and 1),
  rubric_version text not null,
  estimated_cost_minor integer not null default 0,
  runtime_ms integer not null default 0,
  shadow boolean not null default false,
  created_at timestamptz not null default now(),
  foreign key (organization_id, artifact_id) references ge_artifacts (organization_id, id)
);
create index ge_reviews_artifact on ge_reviews (organization_id, artifact_id, created_at);

-- External actions. They only leave through dispatch after authorization.
create table ge_actions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  channel text not null,
  capability_key text not null,
  kind text not null check (kind in ('send_email', 'send_ack', 'send_referral_ask', 'publish_post', 'launch_ad', 'post_job', 'manual_call', 'manual_dm')),
  artifact_id uuid not null,
  artifact_version integer not null,
  recipient jsonb not null default '{}',
  payload jsonb not null,
  payload_hash text not null,
  state text not null default 'drafted' check (state in ('drafted', 'validated', 'pending_approval', 'approved', 'queued', 'executing', 'confirmed', 'rejected', 'blocked', 'uncertain', 'canceled')),
  blocked_reason text,
  batch_id uuid,
  policy_version integer not null,
  settings_version integer not null,
  authorized_by_kind text check (authorized_by_kind in ('owner', 'policy')),
  authorized_by uuid,
  authorized_at timestamptz,
  expires_at timestamptz,
  provider_ref text,
  sent_from text,                -- the mailbox a first email went out from (rotation)
  idempotency_key text not null,
  dispatched_at timestamptz,
  confirmed_at timestamptz,
  synthetic boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, idempotency_key),
  foreign key (organization_id, artifact_id) references ge_artifacts (organization_id, id)
);
create index ge_actions_state on ge_actions (organization_id, state, created_at desc);

-- A batch is the exact list of actions one owner approval covers (no future items).
create table ge_batches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  channel text not null,
  title text not null check (length(title) <= 200),
  action_ids uuid[] not null check (cardinality(action_ids) between 1 and 50),
  batch_hash text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'invalidated')),
  created_at timestamptz not null default now(),
  unique (organization_id, id)
);
alter table ge_actions add foreign key (organization_id, batch_id) references ge_batches (organization_id, id);

-- Reserve before a paid call, settle from the receipt, release what was not used.
create table ge_spend (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  job_id uuid,
  kind text not null check (kind in ('model', 'provider')),
  provider text not null,
  reserved_minor integer not null check (reserved_minor >= 0),
  settled_minor integer check (settled_minor >= 0),
  status text not null default 'reserved' check (status in ('reserved', 'settled', 'released')),
  created_at timestamptz not null default now(),
  settled_at timestamptz
);
create index ge_spend_time on ge_spend (organization_id, created_at);

-- Chief of Staff commands: the text, the typed intent and what happened. Never an approval.
create table ge_commands (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  membership_id uuid not null,
  text text not null check (length(text) <= 1000),
  intent text not null,
  params jsonb not null default '{}',
  status text not null check (status in ('answered', 'job_started', 'opened_review', 'clarify', 'refused', 'paused')),
  result jsonb not null default '{}',
  created_at timestamptz not null default now()
);

-- CEO inbox snoozes (the decision itself lives with its source record).
create table ge_decision_states (
  organization_id uuid not null references organizations(id),
  decision_key text not null check (length(decision_key) <= 120),
  snoozed_until timestamptz,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  primary key (organization_id, decision_key)
);

-- Replies to outreach, classified. A provider event id makes webhook replays harmless.
create table ge_replies (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  action_id uuid,
  business_id uuid,
  channel text not null,
  classification text not null check (classification in ('positive', 'question', 'objection', 'no_interest', 'opt_out', 'bounce', 'ambiguous')),
  excerpt text not null check (length(excerpt) <= 500),
  source text not null,
  provider_event_id text not null,
  received_at timestamptz not null default now(),
  handled_at timestamptz,
  handled_by uuid,
  handled_note text check (handled_note is null or length(handled_note) <= 500),
  unique (organization_id, provider_event_id)
);

-- approvals.kind += 'growth_batch' (in place; keeps every other kind).
do $$
declare def text;
begin
  select pg_get_constraintdef(oid) into def from pg_constraint where conname = 'approvals_kind_check' and conrelid = 'ops.approvals'::regclass;
  if def is null or position('''growth_batch''' in def) > 0 then return; end if;
  if position('::text])' in def) = 0 then raise exception 'unexpected approvals_kind_check definition: %', def; end if;
  def := replace(def, '::text])', '::text, ''growth_batch''::text])');
  execute 'alter table ops.approvals drop constraint approvals_kind_check';
  execute 'alter table ops.approvals add constraint approvals_kind_check ' || def;
end $$;
