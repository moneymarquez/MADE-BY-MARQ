import type { Db, Queryable, Tx } from './db';
import { one, many, tx } from './db';
import type { Ctx } from './context';
import type { OpsConfig } from './config';
import { audit } from './audit';
import { requireOwnerStepUp, requireRole } from './authz';
import { conflict, invalid, notFound, unavailable } from './errors';
import { enqueue } from './outbox';
import { ProviderError, type ProviderCharge, type ProviderDispute, type StripeLikeEvent } from './providers';

// DEV-013 (FG-079): disputes, partial refunds and reconciliation.
//
// Money rules (D-02: the ops CRM is the billing system of record; Stripe is
// the processor):
// - Every amount here comes from a signature-verified Stripe webhook or
//   from a read-only Stripe list call. Nothing reads an amount from a
//   browser, and nothing here can create a payment or a refund: refunds are
//   issued in the Stripe Dashboard and arrive by webhook. There is no
//   "mark paid".
// - The ledger is append-only (0023). Corrections are new entries; every
//   entry has a dedupe key, so a replayed event never writes twice.
// - A dispute writes a hold (negative) when it opens. When it closes the
//   hold is released (positive); a lost dispute adds the final debit
//   (`dispute`, negative). Closed-before-created writes the same entries,
//   and the late `created` is stale, so the order of delivery never changes
//   the sum.
// - Refund totals only move under the installment's row lock, from the
//   larger of Stripe's cumulative `amount_refunded` and the refunds known
//   one by one, so charge.refunded and refund.* for the same refund are
//   counted once.

export type EventOutcome = 'applied' | 'ignored_duplicate' | 'ignored_stale' | 'needs_reconciliation';
export interface LockedInstallment { id: string; status: string; amount_minor: string; refunded_minor: string; currency: string; livemode: boolean; schedule_id: string; sequence: number }

export const REFUND_EVENTS = ['charge.refunded', 'refund.created', 'refund.updated', 'refund.failed', 'charge.refund.updated'];
export const DISPUTE_EVENTS = ['charge.dispute.created', 'charge.dispute.closed'];
/** Event types that move money: an unmatched one opens a reconciliation item. */
export const MONEY_EVENTS = ['checkout.session.completed', 'checkout.session.async_payment_succeeded', ...REFUND_EVENTS, ...DISPUTE_EVENTS];

type ItemKind = 'unmatched_provider_charge' | 'missing_at_provider' | 'missing_ledger_payment' | 'amount_mismatch' | 'refund_mismatch' | 'unmatched_event' | 'event_conflict';

export async function openItem(q: Queryable, i: {
  organizationId: string; source: 'job' | 'webhook'; kind: ItemKind; dedupeKey: string; livemode: boolean;
  runId?: string | null; installmentId?: string | null; providerRef?: string | null; currency?: string | null;
  expected?: number | null; actual?: number | null; detail?: Record<string, unknown>;
}): Promise<boolean> {
  const r = await one<{ id: string }>(q,
    `insert into ops.reconciliation_items (organization_id, run_id, source, kind, dedupe_key, installment_id, provider_ref, currency, expected_minor, actual_minor, livemode, detail)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     on conflict (organization_id, dedupe_key) where status = 'open' do nothing returning id`,
    [i.organizationId, i.runId ?? null, i.source, i.kind, i.dedupeKey, i.installmentId ?? null, i.providerRef ?? null, i.currency ?? null,
      i.expected ?? null, i.actual ?? null, i.livemode, JSON.stringify(i.detail ?? {})]);
  return Boolean(r);
}

async function ledger(c: Tx, orgId: string, kind: 'refund' | 'dispute' | 'dispute_hold' | 'dispute_release', amount: number, inst: LockedInstallment, dedupeKey: string) {
  await c.query(
    `insert into ops.ledger_entries (organization_id, kind, amount_minor, currency, livemode, subject_type, subject_id, dedupe_key)
     values ($1,$2,$3,$4,$5,'billing_installment',$6,$7) on conflict do nothing`,
    [orgId, kind, amount, inst.currency, inst.livemode, inst.id, dedupeKey]);
}

const conflictItem = (c: Tx, orgId: string, ev: StripeLikeEvent, inst: LockedInstallment, why: string) =>
  openItem(c, { organizationId: orgId, source: 'webhook', kind: 'event_conflict', dedupeKey: `event:${ev.id}`, livemode: ev.livemode, installmentId: inst.id,
    providerRef: ev.data.object.id, currency: ev.data.object.currency ?? null, detail: { type: ev.type, reason: why } });

// ── Refunds (full and partial) ──────────────────────────────────────────
const COUNTED = ['succeeded', 'pending'];
const REFUND_STATUSES = ['pending', 'succeeded', 'failed', 'canceled', 'requires_action'];

export async function applyRefundEvent(c: Tx, orgId: string, ev: StripeLikeEvent, inst: LockedInstallment): Promise<{ outcome: EventOutcome; reason: string | null }> {
  const obj = ev.data.object;
  const amount = Number(inst.amount_minor);
  const prev = Number(inst.refunded_minor);
  if (!['paid', 'refunded', 'disputed'].includes(inst.status)) {
    await c.query(`update ops.billing_installments set status='needs_reconciliation', last_reason=$2 where id=$1`, [inst.id, 'refund for an installment not recorded as paid']);
    await conflictItem(c, orgId, ev, inst, `refund while installment was ${inst.status}`);
    return { outcome: 'needs_reconciliation', reason: 'refund for an installment not recorded as paid' };
  }
  if (obj.currency && obj.currency !== inst.currency) {
    await conflictItem(c, orgId, ev, inst, 'refund currency differs from the installment');
    return { outcome: 'needs_reconciliation', reason: 'currency mismatch' };
  }
  const countedSum = async () => Number((await one<{ n: string }>(c, `select coalesce(sum(amount_minor),0) n from ops.billing_refunds where installment_id=$1 and counted`, [inst.id]))!.n);
  let target: number;
  if (ev.type === 'charge.refunded') {
    // Charge: cumulative amount_refunded. An older event (smaller total)
    // never lowers what a newer one set. Without the field (legacy fixture
    // shape) charge.refunded means refunded in full.
    const cumulative = typeof obj.amount_refunded === 'number' ? obj.amount_refunded : amount;
    target = Math.max(prev, cumulative, await countedSum());
  } else {
    // One refund object (re_…): tracked by id so it is counted once.
    const status = ev.type === 'refund.failed' ? 'failed' : REFUND_STATUSES.includes(obj.status ?? '') ? obj.status! : 'pending';
    const counts = COUNTED.includes(status);
    const refundAmount = Number(obj.amount ?? 0);
    const existing = await one<{ id: string; counted: boolean; amount_minor: string }>(c,
      `select id, counted, amount_minor from ops.billing_refunds where organization_id=$1 and external_id=$2 for update`, [orgId, obj.id]);
    if (existing) {
      await c.query(`update ops.billing_refunds set status=$2, counted=$3, updated_at=now() where id=$1`, [existing.id, status, counts]);
      if (existing.counted && !counts) target = Math.max(0, prev - Number(existing.amount_minor)); // failed or canceled after it counted
      else target = counts ? Math.max(prev, await countedSum()) : prev;
    } else {
      await c.query(`insert into ops.billing_refunds (organization_id, installment_id, external_id, amount_minor, currency, livemode, status, counted) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [orgId, inst.id, obj.id, refundAmount, inst.currency, inst.livemode, status, counts]);
      target = counts ? Math.max(prev, await countedSum()) : prev;
    }
  }
  if (target > amount) {
    await conflictItem(c, orgId, ev, inst, `Stripe reports ${target} refunded on an installment of ${amount}`);
    target = amount;
  }
  if (target === prev) return { outcome: 'ignored_stale', reason: 'refund total unchanged' };
  // Negative for a refund, positive when a counted refund failed.
  await ledger(c, orgId, 'refund', prev - target, inst, `refund:${ev.id}`);
  const full = target >= amount;
  const status = inst.status === 'disputed' ? 'disputed' : full ? 'refunded' : 'paid';
  const reason = full ? 'refunded in full at provider' : target > 0 ? `partially refunded at provider (${target} of ${amount})` : 'refund reversed at provider';
  await c.query(`update ops.billing_installments set refunded_minor=$2, status=$3, last_reason=$4 where id=$1`, [inst.id, target, status, reason]);
  return { outcome: 'applied', reason: null };
}

// ── Disputes ────────────────────────────────────────────────────────────
export async function applyDisputeEvent(c: Tx, orgId: string, ev: StripeLikeEvent, inst: LockedInstallment): Promise<{ outcome: EventOutcome; reason: string | null }> {
  const obj = ev.data.object;
  if (obj.currency && obj.currency !== inst.currency) {
    await conflictItem(c, orgId, ev, inst, 'dispute currency differs from the installment');
    return { outcome: 'needs_reconciliation', reason: 'currency mismatch' };
  }
  const closed = ev.type === 'charge.dispute.closed';
  const providerStatus = obj.status ?? (closed ? 'lost' : 'needs_response');
  const existing = await one<{ id: string; status: string; inquiry: boolean; amount_minor: string }>(c,
    `select id, status, inquiry, amount_minor from ops.billing_disputes where organization_id=$1 and external_id=$2 for update`, [orgId, obj.id]);
  const inquiry = existing?.inquiry ?? providerStatus.startsWith('warning_');
  const amount = existing ? Number(existing.amount_minor) : Number(obj.amount ?? 0);
  const hold = () => ledger(c, orgId, 'dispute_hold', -amount, inst, `dispute_hold:${obj.id}`);

  if (!closed) {
    if (existing) return { outcome: existing.status === 'open' ? 'ignored_duplicate' : 'ignored_stale', reason: `dispute already ${existing.status}` };
    await c.query(`insert into ops.billing_disputes (organization_id, installment_id, external_id, amount_minor, currency, livemode, inquiry, status, provider_status, reason)
                   values ($1,$2,$3,$4,$5,$6,$7,'open',$8,$9)`, [orgId, inst.id, obj.id, amount, inst.currency, inst.livemode, inquiry, providerStatus, obj.reason ?? null]);
    // An inquiry (warning_*) moves no money: no hold.
    if (!inquiry) await hold();
    if (['paid', 'refunded'].includes(inst.status)) {
      await c.query(`update ops.billing_installments set status='disputed', last_reason=$2 where id=$1`, [inst.id, inquiry ? 'inquiry opened at provider' : 'dispute opened at provider']);
    } else if (inst.status !== 'disputed') {
      await conflictItem(c, orgId, ev, inst, `dispute while installment was ${inst.status}`);
    }
    return { outcome: 'applied', reason: null };
  }

  if (existing && existing.status !== 'open') return { outcome: 'ignored_duplicate', reason: `dispute already ${existing.status}` };
  const lost = providerStatus === 'lost';
  const outcome = lost ? 'lost' : 'won';
  if (existing) {
    await c.query(`update ops.billing_disputes set status=$2, provider_status=$3, closed_at=now() where id=$1`, [existing.id, outcome, providerStatus]);
  } else {
    // Closed before created (out of order): record the dispute as closed;
    // the late `created` is then stale.
    await c.query(`insert into ops.billing_disputes (organization_id, installment_id, external_id, amount_minor, currency, livemode, inquiry, status, provider_status, reason, closed_at)
                   values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())`, [orgId, inst.id, obj.id, amount, inst.currency, inst.livemode, inquiry, outcome, providerStatus, obj.reason ?? null]);
  }
  if (!inquiry) {
    await hold(); // no-op when the hold was written at `created`
    await ledger(c, orgId, 'dispute_release', amount, inst, `dispute_release:${obj.id}`);
    if (lost) await ledger(c, orgId, 'dispute', -amount, inst, `dispute_loss:${obj.id}`);
  }
  const otherOpen = await one(c, `select 1 from ops.billing_disputes where installment_id=$1 and status='open' and external_id<>$2`, [inst.id, obj.id]);
  if (lost && !inquiry) {
    await c.query(`update ops.billing_installments set status='disputed', last_reason='dispute lost at provider (final debit)' where id=$1 and status in ('paid','refunded','disputed')`, [inst.id]);
  } else if (inst.status === 'disputed' && !otherOpen) {
    const restored = Number(inst.refunded_minor) >= Number(inst.amount_minor) ? 'refunded' : 'paid';
    await c.query(`update ops.billing_installments set status=$2, last_reason=$3 where id=$1`, [inst.id, restored, inquiry ? 'inquiry closed at provider' : 'dispute won at provider (hold released)']);
  }
  return { outcome: 'applied', reason: null };
}

// ── Reconciliation run ──────────────────────────────────────────────────
const MAX_WINDOW_MS = 93 * 24 * 3600_000;
const MONEY_KINDS = ['payment', 'refund', 'dispute', 'dispute_hold', 'dispute_release'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What Stripe's numbers say this charge is worth to us now: the amount,
 *  less refunds, less disputes that are open or lost (a won dispute or an
 *  inquiry moves nothing). Dispute fees are not modelled. */
export function providerNet(ch: ProviderCharge, disputes: ProviderDispute[]): number {
  if (ch.status !== 'succeeded') return 0;
  const disputed = disputes.filter((d) => d.charge === ch.id && !d.status.startsWith('warning_') && d.status !== 'won').reduce((s, d) => s + d.amount, 0);
  return ch.amount - ch.amountRefunded - disputed;
}

const add = (m: Record<string, number>, cur: string, n: number) => { m[cur] = (m[cur] ?? 0) + n; };

export async function reconcile(ctx: Ctx, orgId: string, i: { from: Date; to: Date; trigger: 'owner' | 'job'; requestedBy: string | null }) {
  if (!(i.to.getTime() > i.from.getTime())) throw invalid('The period must end after it starts.');
  if (i.to.getTime() - i.from.getTime() > MAX_WINDOW_MS) throw invalid('Reconcile at most 93 days at a time.');
  const pay = ctx.providers.payments;
  const run = (await one<{ id: string }>(ctx.db,
    `insert into ops.reconciliation_runs (organization_id, trigger, requested_by, period_from, period_to, livemode) values ($1,$2,$3,$4,$5,$6) returning id`,
    [orgId, i.trigger, i.requestedBy, i.from, i.to, pay.livemode]))!;
  let charges: ProviderCharge[];
  let disputes: ProviderDispute[];
  try {
    charges = (await pay.listCharges({ from: i.from, to: i.to })).filter((ch) => ch.livemode === pay.livemode);
    // Disputes on these charges can open after the period ends.
    const until = new Date(Math.max(i.to.getTime(), ctx.now().getTime() + 1000));
    disputes = (await pay.listDisputes({ from: i.from, to: until })).filter((d) => d.livemode === pay.livemode);
  } catch (err) {
    await ctx.db.query(`update ops.reconciliation_runs set status='failed', error=$2, finished_at=now() where id=$1`, [run.id, (err as Error).message.slice(0, 300)]);
    if (err instanceof ProviderError && err.retryable) throw unavailable('payments_unavailable', 'Stripe could not be reached. Nothing was changed; try again later.');
    throw err;
  }
  return tx(ctx.db, async (c) => {
    let opened = 0;
    const open = async (x: Parameters<typeof openItem>[1]) => { if (await openItem(c, x)) opened++; };
    const providerTotals: Record<string, number> = {};
    const ledgerTotals: Record<string, number> = {};
    const paid = charges.filter((ch) => ch.status === 'succeeded');

    // Match charges to installments: metadata first, then the payment intent.
    const ids = paid.map((ch) => ch.installmentId).filter((x): x is string => Boolean(x && UUID.test(x)));
    const pis = paid.map((ch) => ch.paymentIntent).filter((x): x is string => Boolean(x));
    const insts = await many<{ id: string; currency: string; amount_minor: string; refunded_minor: string; receipt_ref: string | null }>(c,
      `select id, currency, amount_minor, refunded_minor, receipt_ref from ops.billing_installments
        where organization_id=$1 and livemode=$2 and (id = any($3::uuid[]) or receipt_ref = any($4::text[]))`, [orgId, pay.livemode, ids, pis]);
    const byId = new Map(insts.map((x) => [x.id, x]));
    const byPi = new Map(insts.filter((x) => x.receipt_ref).map((x) => [x.receipt_ref!, x]));

    // Ledger side: every installment matched to a charge, plus every
    // installment whose payment entry falls in the period.
    const inPeriod = await many<{ subject_id: string }>(c,
      `select distinct subject_id from ops.ledger_entries where organization_id=$1 and livemode=$2 and kind='payment' and subject_type='billing_installment' and occurred_at >= $3 and occurred_at < $4`,
      [orgId, pay.livemode, i.from, i.to]);
    const ledgerIds = [...new Set([...insts.map((x) => x.id), ...inPeriod.map((r) => r.subject_id)])];
    const sums = await many<{ subject_id: string; currency: string; net: string; payments: string }>(c,
      `select subject_id, currency, sum(amount_minor)::bigint net, count(*) filter (where kind='payment')::int payments
         from ops.ledger_entries where organization_id=$1 and livemode=$2 and subject_type='billing_installment' and subject_id = any($3::uuid[]) and kind = any($4::text[])
        group by subject_id, currency`, [orgId, pay.livemode, ledgerIds, MONEY_KINDS]);
    const ledgerOf = new Map(sums.map((s) => [s.subject_id, s]));

    const matched = new Set<string>();
    for (const ch of paid) {
      const net = providerNet(ch, disputes);
      add(providerTotals, ch.currency, net);
      const inst = (ch.installmentId && byId.get(ch.installmentId)) || (ch.paymentIntent && byPi.get(ch.paymentIntent)) || undefined;
      const base = { organizationId: orgId, source: 'job' as const, runId: run.id, livemode: pay.livemode, providerRef: ch.id, currency: ch.currency };
      if (!inst) {
        await open({ ...base, kind: 'unmatched_provider_charge', dedupeKey: `unmatched_charge:${ch.id}`, expected: net, actual: 0, detail: { payment_intent: ch.paymentIntent } });
        continue;
      }
      matched.add(inst.id);
      const l = ledgerOf.get(inst.id);
      const ledgerNet = l ? Number(l.net) : 0;
      if (!l || Number(l.payments) === 0) {
        await open({ ...base, kind: 'missing_ledger_payment', dedupeKey: `missing_payment:${inst.id}:${ch.id}`, installmentId: inst.id, expected: net, actual: ledgerNet });
      } else if (ledgerNet !== net || l.currency !== ch.currency) {
        await open({ ...base, kind: 'amount_mismatch', dedupeKey: `amount:${inst.id}:${net}:${ledgerNet}`, installmentId: inst.id, expected: net, actual: ledgerNet, detail: { ledger_currency: l.currency } });
      }
      if (Number(inst.refunded_minor) !== ch.amountRefunded) {
        await open({ ...base, kind: 'refund_mismatch', dedupeKey: `refund:${inst.id}:${ch.amountRefunded}:${inst.refunded_minor}`, installmentId: inst.id, expected: ch.amountRefunded, actual: Number(inst.refunded_minor) });
      }
    }
    for (const id of ledgerIds) {
      const l = ledgerOf.get(id);
      if (!l) continue;
      add(ledgerTotals, l.currency, Number(l.net));
      if (!matched.has(id) && inPeriod.some((r) => r.subject_id === id)) {
        await open({ organizationId: orgId, source: 'job', runId: run.id, livemode: pay.livemode, kind: 'missing_at_provider', dedupeKey: `missing_at_provider:${id}`, installmentId: id, currency: l.currency, expected: 0, actual: Number(l.net) });
      }
    }
    await c.query(`update ops.reconciliation_runs set status='succeeded', provider_totals=$2, ledger_totals=$3, charges_seen=$4, items_opened=$5, finished_at=now() where id=$1`,
      [run.id, JSON.stringify(providerTotals), JSON.stringify(ledgerTotals), charges.length, opened]);
    const sys = i.trigger === 'job' ? { ...ctx, principal: { kind: 'system' as const, organizationId: orgId, reason: 'billing.reconcile' } } : ctx;
    await audit(c, sys, { action: 'reconciliation.run', subjectType: 'reconciliation_run', subjectId: run.id, outcome: 'succeeded', organizationId: orgId,
      metadata: { trigger: i.trigger, charges: charges.length, items_opened: opened, from: i.from.toISOString(), to: i.to.toISOString() } });
    const currencies = new Set([...Object.keys(providerTotals), ...Object.keys(ledgerTotals)]);
    const balanced = [...currencies].every((k) => (providerTotals[k] ?? 0) === (ledgerTotals[k] ?? 0));
    return { runId: run.id, providerTotals, ledgerTotals, balanced, chargesSeen: charges.length, itemsOpened: opened };
  });
}

// ── Owner and manager API ───────────────────────────────────────────────
/** Owner: on demand. Read-only at Stripe; opens items for mismatches. */
export async function runNow(ctx: Ctx, i: { from: string; to: string }) {
  const m = await requireOwnerStepUp(ctx, ctx.db, 'reconciliation.run');
  if (ctx.providers.mode !== 'fixture' && !ctx.cfg.flags.payments) {
    throw conflict('payments_off', 'Reconciliation reads Stripe with the payments key. Turn on OPS_FLAG_PAYMENTS first.');
  }
  return reconcile(ctx, m.organizationId, { from: new Date(i.from), to: new Date(i.to), trigger: 'owner', requestedBy: m.id });
}

/** D-11: owner full, manager read-only, staff and clients none. */
export async function queue(ctx: Ctx, status: 'open' | 'resolved' | 'all' = 'open') {
  const m = requireRole(ctx, 'owner', 'manager');
  const items = await many(ctx.db,
    `select r.id, r.kind, r.source, r.status, r.installment_id, r.provider_ref, r.currency, r.expected_minor, r.actual_minor, r.livemode, r.detail,
            r.opened_at, r.resolved_at, r.resolved_by, r.resolution_note, r.run_id, i.sequence, s.engagement_id, s.client_id
       from ops.reconciliation_items r
       left join ops.billing_installments i on i.id = r.installment_id
       left join ops.billing_schedules s on s.id = i.schedule_id
      where r.organization_id=$1 and ($2 = 'all' or r.status = $2) order by r.opened_at desc limit 200`, [m.organizationId, status]);
  const runs = await many(ctx.db,
    `select id, trigger, period_from, period_to, livemode, status, provider_totals, ledger_totals, charges_seen, items_opened, error, started_at, finished_at
       from ops.reconciliation_runs where organization_id=$1 order by started_at desc limit 20`, [m.organizationId]);
  return { items, runs, canResolve: m.role === 'owner' };
}

/** Owner only (fresh step-up), with a note; audited. Changes no money. */
export async function resolveItem(ctx: Ctx, itemId: string, note: string) {
  if (note.trim().length < 5) throw invalid('Write a short note on how this was resolved.');
  return tx(ctx.db, async (c) => {
    const m = await requireOwnerStepUp(ctx, c, 'reconciliation.resolve');
    const it = await one<{ id: string; status: string; kind: string }>(c, `select id, status, kind from ops.reconciliation_items where id=$1 and organization_id=$2 for update`, [itemId, m.organizationId]);
    if (!it) throw notFound('reconciliation item');
    if (it.status === 'resolved') throw conflict('resolved', 'This item is already resolved.');
    await c.query(`update ops.reconciliation_items set status='resolved', resolved_at=now(), resolved_by=$2, resolution_note=$3 where id=$1`, [itemId, m.id, note.trim()]);
    await audit(c, ctx, { action: 'reconciliation.resolve', subjectType: 'reconciliation_item', subjectId: itemId, outcome: 'succeeded', metadata: { kind: it.kind, note: note.trim() } });
    return { ok: true };
  });
}

// ── Job runner (OPS_FLAG_RECONCILIATION only) ───────────────────────────
const JOB_WINDOW_MS = 30 * 24 * 3600_000;

/** Called from the existing worker tick. Does nothing unless the owner
 *  turned OPS_FLAG_RECONCILIATION on; then one job per organization with
 *  billing, per UTC day (the dedupe key stops repeats). */
export async function enqueueReconciliation(db: Db, cfg: OpsConfig, now = new Date()) {
  if (!cfg.flags.reconciliation) return;
  const day = now.toISOString().slice(0, 10);
  const orgs = await many<{ organization_id: string }>(db, `select distinct organization_id from ops.billing_schedules`);
  for (const o of orgs) {
    await enqueue(db, { organizationId: o.organization_id, kind: 'billing.reconcile', dedupeKey: `billing.reconcile:${day}`, correlationId: `periodic:${day}`, maxAttempts: 3 });
  }
}

export async function reconcileJob(ctx: Ctx, orgId: string) {
  if (!ctx.cfg.flags.reconciliation) return; // switched off after it was queued
  const to = ctx.now();
  await reconcile(ctx, orgId, { from: new Date(to.getTime() - JOB_WINDOW_MS), to, trigger: 'job', requestedBy: null });
}
