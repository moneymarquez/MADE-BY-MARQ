import type { Ctx } from './context';
import { many } from './db';
import { audit } from './audit';
import { requireOwnerStepUp, requireRole } from './authz';
import { issuePayLink, revokePayLink } from './pay';

// DEV-040: the Billing tab (v1). A read model over the billing tables, the
// append-only ledger and the reconciliation queue (DEV-013), plus three
// owner-only actions that reuse existing functions: rotate or revoke a pay
// link (pay.ts) and resolve a reconciliation item (reconciliation.ts, its
// own route).
//
// Money rules (D-02: the ops CRM is the billing system of record):
// - Nothing here reads an amount from a request. Every figure is a sum of
//   ledger entries or a stored installment amount.
// - There is no "mark paid" and no refund action: refunds are issued in the
//   Stripe Dashboard and arrive by signed webhook.
//
// Permissions (D-11): owner everything; manager read-only balances and
// installment states (no ledger history, no export, no actions); staff and
// clients none (403).

const MONEY_KINDS = ['payment', 'refund', 'dispute', 'dispute_hold', 'dispute_release'];
/** Installment statuses still owed by the client. */
const OWED = ['pending', 'open', 'failed', 'expired'];

export type PaymentsMode = 'live' | 'test' | 'fixture' | 'off';
export function paymentsMode(ctx: Ctx): PaymentsMode {
  if (!ctx.cfg.flags.payments) return 'off';
  if (ctx.providers.mode === 'fixture') return 'fixture';
  return ctx.providers.payments.livemode ? 'live' : 'test';
}

/** Balances by engagement (per currency and mode). Every figure but
 *  `scheduled_minor` and `outstanding_minor` is a ledger sum. */
async function balances(ctx: Ctx, orgId: string) {
  return many(ctx.db,
    `with led as (
       select subject_id,
              coalesce(sum(amount_minor) filter (where kind='payment'), 0) paid,
              coalesce(sum(amount_minor) filter (where kind='refund'), 0) refunded,
              coalesce(sum(amount_minor) filter (where kind in ('dispute','dispute_hold','dispute_release')), 0) disputed,
              coalesce(sum(amount_minor), 0) net
         from ops.ledger_entries
        where organization_id=$1 and subject_type='billing_installment' and kind = any($2::text[])
        group by subject_id)
     select s.engagement_id, e.title as engagement_title, c.id as client_id, c.name as client_name, s.currency, s.livemode,
            sum(i.amount_minor) filter (where i.status <> 'void')::bigint as scheduled_minor,
            coalesce(sum(l.paid), 0)::bigint as paid_minor,
            coalesce(sum(l.refunded), 0)::bigint as refunded_minor,
            coalesce(sum(l.disputed), 0)::bigint as disputed_minor,
            coalesce(sum(l.net), 0)::bigint as net_minor,
            coalesce(sum(i.amount_minor) filter (where i.status = any($3::text[])), 0)::bigint as outstanding_minor,
            count(*) filter (where i.status = 'needs_reconciliation')::int as needs_reconciliation,
            count(*) filter (where i.status = 'disputed')::int as disputed_count
       from ops.billing_schedules s
       join ops.billing_installments i on i.schedule_id = s.id
       join ops.engagements e on e.id = s.engagement_id
       join ops.clients c on c.id = s.client_id
       left join led l on l.subject_id = i.id
      where s.organization_id = $1
      group by s.engagement_id, e.title, c.id, c.name, s.currency, s.livemode
      order by c.name, e.title, s.currency, s.livemode`, [orgId, MONEY_KINDS, OWED]);
}

/** Installments with their state, refunds, disputes, latest pay link and
 *  checkout. Pay-link status: none, issued, opened, expired or revoked. */
interface InstallmentRow {
  id: string; sequence: number; amount_minor: string; refunded_minor: string; currency: string; livemode: boolean; due_at: Date; paid_at: Date | null; status: string;
  client_name: string; engagement_title: string; link_status: string; checkout_status: string; disputes: Array<{ status: string }>;
}
async function installments(ctx: Ctx, orgId: string) {
  return many<InstallmentRow>(ctx.db,
    `select i.id, i.sequence, i.amount_minor, i.refunded_minor, i.currency, i.livemode, i.due_at, i.status, i.paid_at, i.last_reason,
            i.checkout_ref is not null as has_checkout, i.checkout_expires_at, i.checkout_attempt,
            case when i.checkout_ref is null then 'none' when i.checkout_expires_at is not null and i.checkout_expires_at <= $2 then 'expired' else 'open' end as checkout_status,
            s.engagement_id, e.title as engagement_title, c.name as client_name,
            l.issued_at as link_issued_at, l.expires_at as link_expires_at, l.last_opened_at as link_opened_at, l.revoked_at as link_revoked_at, l.revoked_reason as link_revoked_reason, l.issued_via as link_via,
            case when l.id is null then 'none' when l.revoked_at is not null then 'revoked' when l.expires_at <= $2 then 'expired'
                 when l.last_opened_at is not null then 'opened' else 'issued' end as link_status,
            coalesce((select json_agg(json_build_object('id', d.external_id, 'status', d.status, 'amount_minor', d.amount_minor, 'inquiry', d.inquiry, 'opened_at', d.opened_at, 'closed_at', d.closed_at) order by d.opened_at)
                        from ops.billing_disputes d where d.installment_id = i.id), '[]') as disputes,
            coalesce((select json_agg(json_build_object('id', r.external_id, 'status', r.status, 'amount_minor', r.amount_minor, 'counted', r.counted, 'created_at', r.created_at) order by r.created_at)
                        from ops.billing_refunds r where r.installment_id = i.id), '[]') as refunds
       from ops.billing_installments i
       join ops.billing_schedules s on s.id = i.schedule_id
       join ops.engagements e on e.id = s.engagement_id
       join ops.clients c on c.id = s.client_id
       left join lateral (
         select * from ops.pay_links p
          where p.installment_id = i.id or (i.sequence = 1 and p.agreement_version_id = s.agreement_version_id)
          order by p.issued_at desc limit 1) l on true
      where i.organization_id = $1
      order by c.name, e.title, i.sequence
      limit 500`, [orgId, ctx.now()]);
}

/** Owner only: verified provider events applied to installments, newest
 *  first (the checkout, refund and dispute history). */
async function history(ctx: Ctx, orgId: string) {
  return many(ctx.db,
    `select r.id, r.kind, r.outcome, r.outcome_reason, r.received_at, r.subject_id as installment_id, r.environment,
            r.payload_redacted->>'amount' as amount_minor, r.payload_redacted->>'currency' as currency, i.sequence, e.title as engagement_title
       from ops.provider_receipts r
       left join ops.billing_installments i on i.id = r.subject_id
       left join ops.billing_schedules s on s.id = i.schedule_id
       left join ops.engagements e on e.id = s.engagement_id
      where r.organization_id = $1 and r.subject_type = 'billing_installment'
      order by r.received_at desc limit 200`, [orgId]);
}

export async function overview(ctx: Ctx) {
  const m = requireRole(ctx, 'owner', 'manager');
  const owner = m.role === 'owner';
  const [b, i, h] = await Promise.all([balances(ctx, m.organizationId), installments(ctx, m.organizationId), owner ? history(ctx, m.organizationId) : Promise.resolve(null)]);
  return { mode: paymentsMode(ctx), paused: ctx.cfg.pay.paused, canAct: owner, canExport: owner, balances: b, installments: i, history: h };
}

// ── Owner actions ───────────────────────────────────────────────────────
/** Rotate: issue a new pay link (the earlier one stops working). Owner with
 *  a fresh step-up; the existing function audits the issue. */
export async function rotateLink(ctx: Ctx, installmentId: string) {
  await requireOwnerStepUp(ctx, ctx.db, 'billing.pay_link.rotate');
  return issuePayLink(ctx, installmentId);
}

export async function revokeLink(ctx: Ctx, installmentId: string, reason: string) {
  await requireOwnerStepUp(ctx, ctx.db, 'billing.pay_link.revoke');
  return revokePayLink(ctx, installmentId, reason);
}

// ── CSV export (owner, step-up, audited) ────────────────────────────────
/** One CSV cell. Integers (minor units) are written as numbers. Text that a
 *  spreadsheet could run as a formula (starts with = + - @, tab or CR) gets
 *  a leading apostrophe; then RFC 4180 quoting. */
export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' || typeof v === 'bigint') {
    if (typeof v === 'number' && !Number.isSafeInteger(v)) throw new Error('csv: amounts must be integers');
    return String(v);
  }
  let s = v instanceof Date ? v.toISOString() : typeof v === 'boolean' ? String(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: string[], rows: unknown[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

const int = (x: unknown) => (x === null || x === undefined ? null : Number(x));

export async function exportCsv(ctx: Ctx, view: 'ledger' | 'installments') {
  const m = await requireOwnerStepUp(ctx, ctx.db, 'billing.export');
  let csv: string;
  let count: number;
  if (view === 'ledger') {
    const rows = await many<Record<string, unknown>>(ctx.db,
      `select l.occurred_at, l.kind, l.amount_minor, l.currency, l.livemode, c.name client, e.title engagement, i.sequence, i.status, l.subject_id, l.id
         from ops.ledger_entries l
         left join ops.billing_installments i on i.id = l.subject_id and l.subject_type = 'billing_installment'
         left join ops.billing_schedules s on s.id = i.schedule_id
         left join ops.engagements e on e.id = s.engagement_id
         left join ops.clients c on c.id = s.client_id
        where l.organization_id = $1 and l.kind = any($2::text[]) and l.subject_type = 'billing_installment'
        order by l.occurred_at, l.id`, [m.organizationId, MONEY_KINDS]);
    count = rows.length;
    csv = toCsv(['occurred_at', 'kind', 'amount_minor', 'currency', 'mode', 'client', 'engagement', 'installment', 'installment_status', 'installment_id', 'entry_id'],
      rows.map((r) => [r.occurred_at, r.kind, int(r.amount_minor), r.currency, r.livemode ? 'live' : 'test', r.client, r.engagement, int(r.sequence), r.status, r.subject_id, r.id]));
  } else {
    const rows = await installments(ctx, m.organizationId);
    count = rows.length;
    csv = toCsv(['client', 'engagement', 'installment', 'status', 'amount_minor', 'refunded_minor', 'currency', 'mode', 'due_at', 'paid_at', 'pay_link', 'checkout', 'open_disputes', 'installment_id'],
      rows.map((r) => [r.client_name, r.engagement_title, r.sequence, r.status, int(r.amount_minor), int(r.refunded_minor), r.currency, r.livemode ? 'live' : 'test', r.due_at, r.paid_at, r.link_status, r.checkout_status,
        (r.disputes as Array<{ status: string }>).filter((d) => d.status === 'open').length, r.id]));
  }
  await audit(ctx.db, ctx, { action: 'billing.export', outcome: 'succeeded', metadata: { view, rows: count } });
  return { filename: `billing-${view}-${ctx.now().toISOString().slice(0, 10)}.csv`, csv };
}
