-- 0009 Stable, revocable pay links per installment (issue #14).
--
-- A pay link is a 32-byte random token (base64url, 43 characters) that the
-- client opens at <site>/#/pay/<token>. Only its SHA-256 is stored. Issuing a
-- new link for an installment revokes the previous one, so at most one link
-- per installment is active. The link never carries an amount: the server
-- derives everything from the installment it points to.
--
-- Checkout sessions are now minted on demand when the client opens the link,
-- for any payable installment. checkout_expires_at lets an open session be
-- reused until shortly before it expires; checkout_attempt makes the
-- provider idempotency key deterministic per attempt.
set search_path = ops;

create table pay_links (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  installment_id uuid not null,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  livemode boolean not null,
  issued_at timestamptz not null default now(),
  issued_by uuid,
  issued_via text not null check (issued_via in ('staff', 'portal')),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revoked_reason text,
  last_opened_at timestamptz,
  unique (organization_id, id),
  foreign key (organization_id, installment_id) references billing_installments (organization_id, id)
);
create unique index pay_links_one_active on pay_links (installment_id) where revoked_at is null;
create index pay_links_installment on pay_links (organization_id, installment_id);
create trigger pay_links_mode before update on pay_links
  for each row execute function forbid_livemode_change();

alter table billing_installments
  add column checkout_expires_at timestamptz,
  add column checkout_attempt integer not null default 0 check (checkout_attempt >= 0);
