set search_path = ops;
alter table billing_installments drop column if exists checkout_attempt, drop column if exists checkout_expires_at;
drop table if exists pay_links;
