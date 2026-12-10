-- 0021 Connector approvals and the durable authorization store (field-guide
-- gap N-02, FG-109). Numbered 0021: 0018 (task desk) and 0019 (academy
-- practicals) live on sibling branches and 0020 is reserved by another one;
-- the runner tolerates the gaps.
--
-- - connector_action_authorizations: one row per requested connector action
--   (ad change, publish, DNS change). It binds the organization, client,
--   installation, connector, action class and a sha-256 hash of the exact
--   action payload (provider account, audience or target, budget ceiling,
--   post content or DNS diff). An owner approval of kind ad_change, publish
--   or dns_change is bound to that hash and an approval expiry. The decision
--   token is issued only after approval, stored as a sha-256 hash (never the
--   raw value), and consumed atomically
--   (`update ... where consumed_at is null and expires_at > now()`), so it is
--   single-use across processes and workers.
-- - installation_credentials: per-client OAuth tokens, sealed with the
--   OPS_GOOGLE_TOKEN_KEY approach (AES-256-GCM, row-bound AAD). Prepared,
--   not used by any live adapter yet. Revoking erases the sealed value.
--
-- Additive, apart from the approvals kind check. Its list is the UNION of
-- 0017's list, 0018's `workflow_run`, 0019's `academy_practical` and the
-- three new kinds, so the stack merges in any order.
set search_path = ops;

create table connector_action_authorizations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  installation_id uuid not null,
  connector_key text not null check (connector_key ~ '^[a-z][a-z0-9_]{1,62}$'),
  family text not null check (family in ('ads', 'social', 'site')),
  method text not null check (method ~ '^[a-z]+\.[A-Za-z]{1,60}$'),
  approval_kind text not null check (approval_kind in ('ad_change', 'publish', 'dns_change')),
  action_class text not null check (action_class in ('read', 'draft', 'write_internal', 'external_send', 'spend', 'code_change', 'deploy')),
  subject_kind text not null check (subject_kind in ('agent', 'membership')),
  subject_id uuid not null,
  -- The reviewed payload (never a secret): provider account reference,
  -- audience or target, budget ceiling, and the content (post text, DNS diff,
  -- campaign settings). payload_hash binds all of it.
  provider_account_ref text not null check (length(provider_account_ref) between 1 and 200),
  target text check (target is null or length(target) <= 500),
  budget_minor bigint not null check (budget_minor >= 0),
  content jsonb,
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  status text not null check (status in ('awaiting_approval', 'approved', 'rejected', 'invalidated', 'issued')),
  approval_id uuid,
  approval_expires_at timestamptz not null,
  grant_id uuid,
  decision jsonb not null default '{}' check (jsonb_typeof(decision) = 'object'),
  -- sha-256 of the bearer token; the raw token is never stored.
  token_hash text unique check (token_hash is null or token_hash ~ '^[0-9a-f]{64}$'),
  issued_at timestamptz,
  expires_at timestamptz,
  consumed_at timestamptz,
  completed_at timestamptz,
  requested_by uuid,
  requested_by_kind text not null default 'user' check (requested_by_kind in ('user', 'agent', 'system')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, client_id) references clients (organization_id, id),
  foreign key (organization_id, installation_id) references client_module_installations (organization_id, id),
  foreign key (organization_id, approval_id) references approvals (organization_id, id),
  foreign key (organization_id, grant_id) references execution_grants (organization_id, id),
  check ((status = 'issued') = (token_hash is not null)),
  check (status <> 'issued' or (issued_at is not null and expires_at is not null)),
  check (expires_at is null or expires_at <= approval_expires_at),
  check (completed_at is null or consumed_at is not null)
);
create index connector_action_authorizations_installation on connector_action_authorizations (organization_id, installation_id, created_at);
create index connector_action_authorizations_approval on connector_action_authorizations (approval_id) where approval_id is not null;

create table installation_credentials (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  installation_id uuid not null,
  connector_key text not null check (connector_key ~ '^[a-z][a-z0-9_]{1,62}$'),
  -- `v1.<nonce>.<ciphertext>.<tag>` from sealSecret, bound to this row id.
  -- Null once revoked (the sealed value is erased, not kept).
  sealed_token text check (sealed_token is null or sealed_token ~ '^v1\.'),
  scopes text[] not null default '{}',
  token_expires_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid,
  revoke_reason text check (revoke_reason is null or length(revoke_reason) <= 500),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, client_id) references clients (organization_id, id),
  foreign key (organization_id, installation_id) references client_module_installations (organization_id, id),
  foreign key (organization_id, created_by) references memberships (organization_id, id),
  foreign key (organization_id, revoked_by) references memberships (organization_id, id),
  check ((revoked_at is null) = (sealed_token is not null))
);
create unique index installation_credentials_one_active on installation_credentials (organization_id, installation_id, connector_key) where revoked_at is null;

alter table approvals drop constraint approvals_kind_check;
alter table approvals add constraint approvals_kind_check check (kind in (
  'proposal', 'agreement_send', 'countersign', 'delivery_release', 'outreach_send', 'plan',
  'capability', 'import_apply', 'manual_onboarding', 'access_grant', 'questionnaire_send', 'document_send',
  'diagnostic', 'question_module', 'catalog_version', 'module_version', 'execution_grant', 'workflow_run', 'academy_practical',
  'ad_change', 'publish', 'dns_change'));
