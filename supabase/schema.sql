-- Made by Marq — database schema.
--
-- Run once, in the SQL editor of the Made by Marq Supabase project.
-- Safe to re-run in full.
--
-- This is a STANDALONE project. It shares nothing with Masterminds by MARQ:
-- its own Supabase project, its own tables, its own leads. Nothing here
-- references Masterminds' schema, and Masterminds does not reference this.
--
-- There are no Supabase Auth users in this project. The site is entirely
-- public — every visitor is anonymous — and the only thing that reads or
-- writes these tables is the Cloudflare Worker, using the service-role key.
-- So every table below enables RLS with NO policies at all: that denies the
-- anon and authenticated roles completely, while the service role bypasses
-- RLS by design. Enabling RLS without policies is the deny-by-default
-- posture, not an oversight — without it, the anon key (which is public by
-- definition) could read every lead.

-- ── leads — one row per finished audit ──────────────────────────────────
-- The pipeline record. Created only when someone completes and submits the
-- questionnaire; an abandoned one lives in audit_sessions and never
-- becomes a lead.
create table if not exists leads (
  id uuid primary key default gen_random_uuid(),
  business_name text not null,
  contact_name text,
  contact_email text,
  contact_phone text,
  -- 'new' is what the site's own copy calls "New Lead — Unreviewed".
  status text not null default 'new'
    check (status in ('new', 'contacted', 'booked', 'won', 'lost')),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table leads enable row level security;
create index if not exists leads_created_at_idx on leads(created_at desc);
create index if not exists leads_status_idx on leads(status);

-- ── audits — the submitted questionnaire and its diagnosis ──────────────
-- answers is keyed by the question keys in worker/lib/questions.ts.
-- answer_confidence is keyed identically but only carries the numeric
-- questions: { "avgTicket": "estimated" }. Absence means unspecified,
-- which the analysis treats the same as estimated — the cautious default,
-- since an untagged number is one nobody explicitly stood behind.
create table if not exists audits (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references leads(id) on delete cascade,
  answers jsonb not null default '{}',
  answer_confidence jsonb not null default '{}',
  -- The short paragraph shown on the results screen. This is the ONLY
  -- generated text in this database — the full internal proposal is a
  -- Masterminds concept and deliberately does not exist here.
  public_diagnosis text,
  -- Short, human-quotable reference ("MBM-K4T9P") shown on the results
  -- screen and readable aloud on the call.
  audit_ref text,
  created_at timestamptz not null default now()
);
alter table audits enable row level security;
create index if not exists audits_lead_id_idx on audits(lead_id);
create unique index if not exists audits_audit_ref_idx on audits(audit_ref) where audit_ref is not null;

-- ── audit_sessions — per-field autosave, before submission ──────────────
-- The questionnaire is 23 questions, one per screen, on a phone. People
-- abandon and come back. This holds in-progress answers keyed by an opaque
-- token the browser keeps in localStorage.
--
-- Deliberately NOT a `leads` row with status 'draft': an abandoned
-- questionnaire from an anonymous visitor is not a lead and should not
-- appear alongside real ones. It is promoted on submit, which is what
-- submitted_audit_id records.
create table if not exists audit_sessions (
  id uuid primary key default gen_random_uuid(),
  -- The credential the browser holds — opaque, unguessable, and the only
  -- thing standing between a visitor and their own draft.
  session_token uuid not null unique default gen_random_uuid(),
  answers jsonb not null default '{}',
  answer_confidence jsonb not null default '{}',
  contact jsonb not null default '{}',
  step int not null default 0,
  submitted_audit_id uuid references audits(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table audit_sessions enable row level security;
create index if not exists audit_sessions_token_idx on audit_sessions(session_token);
create index if not exists audit_sessions_updated_idx on audit_sessions(updated_at desc);

-- ── booking_availability — the recurring weekly slots offered ───────────
-- The results screen renders a native slot picker, not a third-party
-- embed, so availability lives here. These are RULES; concrete dates are
-- generated forward from them at request time and filtered against
-- `bookings`. Editing a row changes what future visitors see without
-- touching anything already booked.
create table if not exists booking_availability (
  id uuid primary key default gen_random_uuid(),
  -- 0 = Sunday .. 6 = Saturday, matching JS getDay().
  weekday int not null check (weekday between 0 and 6),
  -- LOCAL wall-clock time in BOOKING_TIMEZONE (America/Denver), not UTC.
  -- Stored as `time` so a DST shift moves the slot with the clock rather
  -- than sliding it an hour.
  start_time time not null,
  duration_minutes int not null default 20,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (weekday, start_time)
);
alter table booking_availability enable row level security;

-- ── bookings — a call a prospect actually claimed ───────────────────────
create table if not exists bookings (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid references leads(id) on delete cascade,
  audit_id uuid references audits(id) on delete set null,
  scheduled_at timestamptz not null,
  duration_minutes int not null default 20,
  status text not null default 'booked'
    check (status in ('booked', 'completed', 'cancelled', 'no_show')),
  -- Snapshotted at booking time. Denormalised on purpose: the confirmation
  -- email needs an address even if the lead record is later edited.
  contact_name text,
  contact_email text,
  contact_phone text,
  created_at timestamptz not null default now()
);
alter table bookings enable row level security;
create index if not exists bookings_lead_id_idx on bookings(lead_id);
create index if not exists bookings_scheduled_at_idx on bookings(scheduled_at);

-- Double-booking prevention in the DATABASE, not in handler logic — two
-- visitors confirming the same slot milliseconds apart is exactly the race
-- a UI check cannot win. Cancelled and no-show rows are excluded so a
-- freed slot becomes bookable again.
create unique index if not exists bookings_active_slot_idx
  on bookings(scheduled_at) where status in ('booked', 'completed');

-- ── launch_submissions — the #/launch idea questionnaire (#78) ──────────
-- answers is keyed by the question ids in src/launchQuestions.ts: the three
-- open answers as text, the four picks as option ids. submission_id is made
-- by the page per visit, so a retry never saves the same idea twice.
create table if not exists launch_submissions (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null unique,
  answers jsonb not null,
  contact_name text not null,
  contact_email text not null,
  contact_phone text not null,
  status text not null default 'new'
    check (status in ('new', 'contacted', 'booked', 'won', 'lost')),
  created_at timestamptz not null default now()
);
alter table launch_submissions enable row level security;
create index if not exists launch_submissions_created_at_idx on launch_submissions(created_at desc);

-- ── newsletter_signups — The Dispatch list on the Learn page (#78) ──────
-- One row per address; signing up again changes nothing. Nothing is sent
-- to these addresses automatically.
create table if not exists newsletter_signups (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  source text not null default 'learn',
  created_at timestamptz not null default now()
);
alter table newsletter_signups enable row level security;

-- ── Seed: weekday availability ──────────────────────────────────────────
-- Mon-Fri at 9:00, 10:30, 13:00 and 15:30 local, matching the design.
-- Edit or deactivate rows to change what the site offers.
insert into booking_availability (weekday, start_time, duration_minutes)
select d, t, 20
from generate_series(1, 5) as d,
     unnest(array['09:00'::time, '10:30'::time, '13:00'::time, '15:30'::time]) as t
on conflict (weekday, start_time) do nothing;

-- ── Reading your leads ──────────────────────────────────────────────────
-- Every submission emails you the full answers via Resend, so the inbox is
-- the primary view. For a table view, this is the query — run it in the
-- SQL editor:
--
--   select l.created_at, l.business_name, l.contact_name, l.contact_email,
--          l.contact_phone, l.status, a.audit_ref, a.public_diagnosis,
--          a.answers, b.scheduled_at
--   from leads l
--   left join audits a on a.lead_id = l.id
--   left join bookings b on b.lead_id = l.id and b.status = 'booked'
--   order by l.created_at desc;
