-- G1 (master brief §6, MB-6.6 / MB-6.7): one-question-at-a-time client
-- questionnaire with server-side resume, brand palette and private file
-- uploads, and team (phone) entry of the SAME questionnaire.
--
--   questionnaire_submissions.entry_channel  'link' (the client's private
--       link, the only channel before 0034) or 'team' (a team member typed
--       the client's answers during a call). A team entry has no link and
--       always names the member who entered it.
--   questionnaire_submissions.entered_by     that member (audited as well)
--   questionnaire_submissions.resume_key     the question the person was on,
--       so a reload or a new device resumes in place
--   questionnaire_files                      logo / photo / PDF uploads for
--       an `upload` question, stored only in the private storage provider
--       (by key; never a public URL), scoped to one submission
set search_path = ops;

alter table questionnaire_submissions
  add column entry_channel text not null default 'link' check (entry_channel in ('link', 'team')),
  add column entered_by uuid,
  add column resume_key text check (resume_key is null or resume_key ~ '^[A-Za-z][A-Za-z0-9_]{0,40}$|^review$'),
  add constraint questionnaire_submissions_team_entry check (entry_channel <> 'team' or (link_id is null and entered_by is not null)),
  add constraint questionnaire_submissions_entered_by foreign key (organization_id, entered_by) references memberships (organization_id, id);

-- One team entry per profile and questionnaire version (resumable draft,
-- then submitted once).
create unique index questionnaire_submissions_team_one on questionnaire_submissions (organization_id, engagement_id, version_id) where entry_channel = 'team';

create table questionnaire_files (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  engagement_id uuid not null,
  submission_id uuid not null,
  question_key text not null check (question_key ~ '^[A-Za-z][A-Za-z0-9_]{0,40}$'),
  filename text not null check (filename ~ '^[A-Za-z0-9_.-]{1,120}$'),
  mime_type text not null check (mime_type in ('image/png', 'image/jpeg', 'image/webp', 'application/pdf')),
  size_bytes integer not null check (size_bytes > 0 and size_bytes <= 5000000),
  sha256 text not null,
  storage_key text not null,
  uploaded_by uuid,                  -- team member; null when the client uploaded through the link
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, submission_id) references questionnaire_submissions (organization_id, id) on delete cascade,
  foreign key (organization_id, client_id, engagement_id) references engagements (organization_id, client_id, id),
  foreign key (organization_id, uploaded_by) references memberships (organization_id, id)
);
create index questionnaire_files_submission on questionnaire_files (organization_id, submission_id, question_key);
