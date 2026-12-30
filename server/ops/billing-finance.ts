import type { Ctx } from './context';
import { breakdownTotal, type CostPart } from './catalog';
import type { Queryable } from './db';
import { many, one, tx } from './db';
import { audit } from './audit';
import { requireRole } from './authz';
import { invalid, notFound, conflict } from './errors';
import { paymentsMode } from './billing';
import { localDay, periodView, requireRoleAudited, resolvePeriod, startOfDay, type Period, type PeriodQuery } from './analytics-period';
import { figure, monthKeys, mrr, projectExpenses, scenario } from './analytics-calc';

// Billing v2 (master brief §12): Overview, Client billing, Expenses,
// Services & pricing and Financial forecast, over the existing billing
// model (D-02: the ops CRM is the system of record; Stripe is only the
// processor). Read models plus one new owner-only write surface: expenses,
// which are internal bookkeeping entries and never a payment.
//
// Money rules: no amount here ever reaches Stripe. Cash figures are ledger
// sums (ops.ledger_entries). Scheduled figures are stored installment
// amounts. Only USD is reported (D-12); the reported mode is the
// providers' mode (test or fixture payments are never mixed into live).
//
// Permissions (D-11, docs/crm/permissions.md): owner everything; manager
// read-only balances (overview, client billing, services & pricing);
// expenses and the forecast (which contains expenses) are owner only.

export const MONEY_KINDS = ['payment', 'refund', 'dispute', 'dispute_hold', 'dispute_release'];
export const OWED = ['pending', 'open', 'failed', 'expired'];
export const COLLECTED_STATUSES = ['paid', 'refunded', 'disputed'];
export const EXPENSE_CATEGORIES = ['software', 'ai', 'infrastructure', 'team', 'contractor', 'advertising'] as const;
export const ALLOCATIONS = ['overhead', 'acquisition', 'client', 'service'] as const;

export const reportLivemode = (ctx: Ctx) => ctx.providers.mode === 'live' && paymentsMode(ctx) === 'live';
const n = (x: unknown) => Number(x ?? 0);

/** Net cash collected in [from, to): the sum of every money entry (payments
 *  are positive; refunds, dispute holds and losses are negative; releases
 *  positive). USD, the reported mode, demo rows excluded. */
export async function cashCollected(q: Queryable, orgId: string, from: Date, to: Date, livemode: boolean) {
  const r = (await one<{ net: string; gross: string; refunds: string; disputes: string; entries: number }>(q,
    `select coalesce(sum(amount_minor),0)::bigint net, coalesce(sum(amount_minor) filter (where kind='payment'),0)::bigint gross,
            coalesce(sum(amount_minor) filter (where kind='refund'),0)::bigint refunds,
            coalesce(sum(amount_minor) filter (where kind in ('dispute','dispute_hold','dispute_release')),0)::bigint disputes, count(*)::int entries
       from ops.ledger_entries where organization_id=$1 and kind = any($2::text[]) and currency='usd' and livemode=$3 and not is_demo
        and occurred_at >= $4 and occurred_at < $5`, [orgId, MONEY_KINDS, livemode, from, to]))!;
  return { net_minor: n(r.net), payments_minor: n(r.gross), refunds_minor: n(r.refunds), disputes_minor: n(r.disputes), entries: r.entries };
}

/** Recognized revenue per client (billing basis, v1): installments due in
 *  the period (not void, schedule not cancelled) less refunds and lost
 *  disputes recorded in the period. See the metric dictionary. */
export async function recognizedByClient(q: Queryable, orgId: string, from: Date, to: Date, livemode: boolean) {
  return many<{ client_id: string; client_name: string; billed_minor: string; reversals_minor: string }>(q,
    `with billed as (
       select s.client_id, sum(i.amount_minor) amt from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id
        where i.organization_id=$1 and i.status <> 'void' and s.status <> 'cancelled' and i.currency='usd' and i.livemode=$2 and i.due_at >= $3 and i.due_at < $4
        group by s.client_id),
     rev as (
       select s.client_id, sum(l.amount_minor) amt from ops.ledger_entries l join ops.billing_installments i on i.id=l.subject_id join ops.billing_schedules s on s.id=i.schedule_id
        where l.organization_id=$1 and l.subject_type='billing_installment' and l.kind in ('refund','dispute') and l.currency='usd' and l.livemode=$2 and not l.is_demo
          and l.occurred_at >= $3 and l.occurred_at < $4 group by s.client_id)
     select c.id client_id, c.name client_name, coalesce(b.amt,0)::bigint billed_minor, coalesce(r.amt,0)::bigint reversals_minor
       from ops.clients c left join billed b on b.client_id=c.id left join rev r on r.client_id=c.id
      where c.organization_id=$1 and not c.is_demo and (b.amt is not null or r.amt is not null)
      order by c.name`, [orgId, livemode, from, to]);
}

export interface ExpenseRow {
  id: string; category: string; description: string; vendor: string | null; amount_minor: string; currency: string; incurred_on: string; recurrence: 'none' | 'monthly' | 'yearly';
  allocation: string; client_id: string | null; client_name: string | null; service_code: string | null; channel: string | null; client_ad_funds: boolean; note: string | null;
  voided_at: Date | null; void_reason: string | null; version: number; created_at: Date; updated_at: Date;
}
export async function expensesIn(q: Queryable, orgId: string, fromDate: string | null, toExclusiveDate: string | null, includeVoided = false) {
  return many<ExpenseRow>(q,
    `select x.id, x.category, x.description, x.vendor, x.amount_minor, x.currency, to_char(x.incurred_on,'YYYY-MM-DD') incurred_on, x.recurrence, x.allocation, x.client_id, c.name client_name,
            x.service_code, x.channel, x.client_ad_funds, x.note, x.voided_at, x.void_reason, x.version, x.created_at, x.updated_at
       from ops.expenses x left join ops.clients c on c.id=x.client_id
      where x.organization_id=$1 and ($2::date is null or x.incurred_on >= $2::date) and ($3::date is null or x.incurred_on < $3::date) and ($4 or x.voided_at is null)
      order by x.incurred_on desc, x.created_at desc limit 2000`, [orgId, fromDate, toExclusiveDate, includeVoided]);
}

// ── Overview ────────────────────────────────────────────────────────────
export async function billingSummary(ctx: Ctx, pq: PeriodQuery) {
  const m = requireRole(ctx, 'owner', 'manager');
  const p = resolvePeriod(ctx, pq, 30);
  const live = reportLivemode(ctx);
  const now = ctx.now();
  const tz = p.timezone;
  const [cash, owed, plans, recon, byMonth] = await Promise.all([
    cashCollected(ctx.db, m.organizationId, p.from, p.to, live),
    many<{ id: string; sequence: number; amount_minor: string; due_at: Date; status: string; client_name: string; engagement_title: string }>(ctx.db,
      `select i.id, i.sequence, i.amount_minor, i.due_at, i.status, c.name client_name, e.title engagement_title
         from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id join ops.clients c on c.id=s.client_id join ops.engagements e on e.id=s.engagement_id
        where i.organization_id=$1 and i.status = any($2::text[]) and s.status <> 'cancelled' and i.currency='usd' and i.livemode=$3 and not c.is_demo
        order by i.due_at limit 500`, [m.organizationId, OWED, live]),
    many<{ cadence: string; avg_minor: string }>(ctx.db,
      `select sp.cadence, avg(i.amount_minor)::bigint avg_minor from ops.service_plans sp join ops.billing_schedules s on s.id=sp.billing_schedule_id
         join ops.billing_installments i on i.schedule_id=s.id and i.status <> 'void' join ops.clients c on c.id=sp.client_id
        where sp.organization_id=$1 and sp.status='active' and s.currency='usd' and s.livemode=$2 and not c.is_demo group by sp.id, sp.cadence`, [m.organizationId, live]),
    one<{ n: number }>(ctx.db, `select count(*)::int n from ops.reconciliation_items where organization_id=$1 and status='open'`, [m.organizationId]),
    many<{ month: string; net: string }>(ctx.db,
      `select to_char(occurred_at at time zone $4, 'YYYY-MM') as month, sum(amount_minor)::bigint net from ops.ledger_entries
        where organization_id=$1 and kind = any($2::text[]) and currency='usd' and livemode=$3 and not is_demo and occurred_at >= $5 group by 1`,
      [m.organizationId, MONEY_KINDS, live, tz, sixMonthsBack(now, tz)]),
  ]);
  const in30 = new Date(now.getTime() + 30 * 86_400_000);
  const outstanding = owed.filter((i) => new Date(i.due_at) <= now);
  const upcoming = owed.filter((i) => new Date(i.due_at) > now && new Date(i.due_at) <= in30);
  const months = monthKeys(localDay(sixMonthsBack(now, tz), tz).slice(0, 7), 6);
  return {
    period: periodView(p),
    mode: paymentsMode(ctx), reportedMode: live ? 'live' : 'test', paused: ctx.cfg.pay.paused, canExport: m.role === 'owner',
    cashCollected: cash,
    mrr: plans.length ? { ...figure(mrr(plans.map((x) => ({ cadence: x.cadence, installmentMinor: n(x.avg_minor) })))), plans: plans.length }
      : { ...figure(null, 'No active recurring service plan is linked to a billing schedule yet.'), plans: 0 },
    outstanding: { total_minor: outstanding.reduce((s, i) => s + n(i.amount_minor), 0), count: outstanding.length, rows: outstanding.slice(0, 50) },
    upcoming: { total_minor: upcoming.reduce((s, i) => s + n(i.amount_minor), 0), count: upcoming.length, days: 30, rows: upcoming.slice(0, 50) },
    openReconciliation: recon?.n ?? 0,
    collectedByMonth: months.map((k) => ({ month: k, net_minor: n(byMonth.find((r) => r.month === k)?.net) })),
  };
}
function sixMonthsBack(now: Date, tz: string): Date {
  const d = localDay(now, tz);
  let y = Number(d.slice(0, 4)), mo = Number(d.slice(5, 7)) - 5;
  while (mo < 1) { mo += 12; y--; }
  return startOfDay(`${y}-${String(mo).padStart(2, '0')}-01`, tz);
}

// ── Client billing ──────────────────────────────────────────────────────
/** Per client: contracts (agreement versions), recurring plans and billing
 *  schedules with their totals. Installments, actions and history come from
 *  the existing GET /api/billing (DEV-040). */
export async function clientBilling(ctx: Ctx) {
  const m = requireRole(ctx, 'owner', 'manager');
  const rows = await many(ctx.db,
    `select c.id, c.name, c.status,
            coalesce((select json_agg(json_build_object('id', a.id, 'engagement', e.title, 'version', a.version, 'status', a.status, 'environment', a.environment,
                        'client_signed_at', a.client_signed_at, 'countersigned_at', a.countersigned_at) order by a.created_at desc)
                        from ops.agreement_versions a join ops.engagements e on e.id=a.engagement_id where a.client_id=c.id), '[]') as contracts,
            coalesce((select json_agg(json_build_object('id', sp.id, 'cadence', sp.cadence, 'status', sp.status, 'anchor_date', sp.anchor_date, 'billed', sp.billing_schedule_id is not null) order by sp.created_at)
                        from ops.service_plans sp where sp.client_id=c.id), '[]') as plans,
            coalesce((select json_agg(json_build_object('id', s.id, 'engagement', e.title, 'currency', s.currency, 'total_minor', s.total_minor, 'status', s.status, 'livemode', s.livemode,
                        'installments', (select count(*) from ops.billing_installments i where i.schedule_id=s.id),
                        'paid_minor', (select coalesce(sum(l.amount_minor),0) from ops.ledger_entries l join ops.billing_installments i on i.id=l.subject_id
                                        where i.schedule_id=s.id and l.subject_type='billing_installment' and l.kind = any($2::text[])),
                        'owed_minor', (select coalesce(sum(i.amount_minor),0) from ops.billing_installments i where i.schedule_id=s.id and i.status = any($3::text[]))) order by s.created_at)
                        from ops.billing_schedules s join ops.engagements e on e.id=s.engagement_id where s.client_id=c.id), '[]') as schedules
       from ops.clients c
      where c.organization_id=$1 and not c.is_demo and c.archived_at is null
        and (exists (select 1 from ops.billing_schedules s where s.client_id=c.id) or exists (select 1 from ops.agreement_versions a where a.client_id=c.id)
             or exists (select 1 from ops.service_plans sp where sp.client_id=c.id))
      order by c.name limit 500`, [m.organizationId, MONEY_KINDS, OWED]);
  return { clients: rows, canAct: m.role === 'owner' };
}

// ── Expenses (owner only; internal bookkeeping, never a payment) ────────
export interface ExpenseInput {
  category: (typeof EXPENSE_CATEGORIES)[number]; description: string; vendor?: string | null; amountMinor: number; incurredOn: string;
  recurrence?: 'none' | 'monthly' | 'yearly'; allocation?: (typeof ALLOCATIONS)[number]; clientId?: string | null; serviceCode?: string | null; channel?: string | null;
  clientAdFunds?: boolean; note?: string | null;
}

export async function listExpenses(ctx: Ctx, pq: PeriodQuery & { includeVoided?: boolean }) {
  const m = await requireRoleAudited(ctx, 'expense.list', 'owner');
  const p = resolvePeriod(ctx, pq, 90);
  const rows = await expensesIn(ctx.db, m.organizationId, p.fromDate, p.toExclusiveDate, pq.includeVoided ?? false);
  const live = rows.filter((r) => !r.voided_at);
  const byCategory = EXPENSE_CATEGORIES.map((c) => ({ category: c, total_minor: live.filter((r) => r.category === c && !r.client_ad_funds).reduce((s, r) => s + n(r.amount_minor), 0) }));
  return {
    period: periodView(p), rows,
    totals: { operating_minor: live.filter((r) => !r.client_ad_funds).reduce((s, r) => s + n(r.amount_minor), 0), client_ad_funds_minor: live.filter((r) => r.client_ad_funds).reduce((s, r) => s + n(r.amount_minor), 0) },
    byCategory,
    clients: await many(ctx.db, `select id, name from ops.clients where organization_id=$1 and not is_demo and archived_at is null order by name limit 500`, [m.organizationId]),
  };
}

function checkExpense(i: ExpenseInput) {
  const allocation = i.allocation ?? 'overhead';
  if (allocation === 'client' && !i.clientId) throw invalid('Pick the client this cost belongs to.');
  if (allocation === 'service' && !i.serviceCode) throw invalid('Enter the service code this cost belongs to.');
  if (i.clientAdFunds && allocation !== 'client') throw invalid('Client ad funds belong to one client: choose the client allocation.');
  return {
    allocation,
    clientId: allocation === 'client' ? i.clientId! : null,
    serviceCode: allocation === 'service' ? i.serviceCode! : null,
  };
}
async function assertOrgClient(q: Queryable, orgId: string, clientId: string | null) {
  if (!clientId) return;
  if (!(await one(q, `select 1 from ops.clients where id=$1 and organization_id=$2`, [clientId, orgId]))) throw notFound('client');
}

export async function createExpense(ctx: Ctx, i: ExpenseInput) {
  const m = await requireRoleAudited(ctx, 'expense.create', 'owner');
  const a = checkExpense(i);
  return tx(ctx.db, async (c) => {
    await assertOrgClient(c, m.organizationId, a.clientId);
    const row = (await one<{ id: string }>(c,
      `insert into ops.expenses (organization_id, category, description, vendor, amount_minor, incurred_on, recurrence, allocation, client_id, service_code, channel, client_ad_funds, note, created_by, updated_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14) returning id`,
      [m.organizationId, i.category, i.description.trim(), i.vendor?.trim() || null, i.amountMinor, i.incurredOn, i.recurrence ?? 'none', a.allocation, a.clientId, a.serviceCode, i.channel ?? null,
        i.clientAdFunds ?? false, i.note?.trim() || null, m.id]))!;
    await audit(c, ctx, { action: 'expense.create', subjectType: 'expense', subjectId: row.id, outcome: 'succeeded', version: 1,
      metadata: { category: i.category, amount_minor: i.amountMinor, incurred_on: i.incurredOn, allocation: a.allocation, client_ad_funds: i.clientAdFunds ?? false } });
    return { id: row.id, version: 1 };
  });
}

export async function updateExpense(ctx: Ctx, id: string, i: ExpenseInput & { version: number }) {
  const m = await requireRoleAudited(ctx, 'expense.update', 'owner');
  const a = checkExpense(i);
  return tx(ctx.db, async (c) => {
    const cur = await one<{ version: number; voided_at: Date | null; amount_minor: string; category: string; incurred_on: string }>(c,
      `select version, voided_at, amount_minor, category, to_char(incurred_on,'YYYY-MM-DD') incurred_on from ops.expenses where id=$1 and organization_id=$2 for update`, [id, m.organizationId]);
    if (!cur) throw notFound('expense');
    if (cur.voided_at) throw conflict('voided', 'This expense was voided and can no longer be edited.');
    if (cur.version !== i.version) throw conflict('stale', 'This expense changed since you opened it. Reload and try again.');
    await assertOrgClient(c, m.organizationId, a.clientId);
    await c.query(
      `update ops.expenses set category=$3, description=$4, vendor=$5, amount_minor=$6, incurred_on=$7, recurrence=$8, allocation=$9, client_id=$10, service_code=$11, channel=$12,
              client_ad_funds=$13, note=$14, version=version+1, updated_by=$15, updated_at=now() where id=$1 and organization_id=$2`,
      [id, m.organizationId, i.category, i.description.trim(), i.vendor?.trim() || null, i.amountMinor, i.incurredOn, i.recurrence ?? 'none', a.allocation, a.clientId, a.serviceCode, i.channel ?? null,
        i.clientAdFunds ?? false, i.note?.trim() || null, m.id]);
    await audit(c, ctx, { action: 'expense.update', subjectType: 'expense', subjectId: id, outcome: 'succeeded', version: cur.version + 1,
      metadata: { before: { amount_minor: n(cur.amount_minor), category: cur.category, incurred_on: cur.incurred_on }, after: { amount_minor: i.amountMinor, category: i.category, incurred_on: i.incurredOn } } });
    return { id, version: cur.version + 1 };
  });
}

export async function voidExpense(ctx: Ctx, id: string, reason: string) {
  const m = await requireRoleAudited(ctx, 'expense.void', 'owner');
  return tx(ctx.db, async (c) => {
    const r = await c.query(`update ops.expenses set voided_at=now(), voided_by=$3, void_reason=$4, version=version+1, updated_by=$3, updated_at=now()
                              where id=$1 and organization_id=$2 and voided_at is null returning version`, [id, m.organizationId, m.id, reason.trim()]);
    if (!r.rowCount) {
      if (await one(c, `select 1 from ops.expenses where id=$1 and organization_id=$2`, [id, m.organizationId])) throw conflict('voided', 'This expense is already voided.');
      throw notFound('expense');
    }
    await audit(c, ctx, { action: 'expense.void', subjectType: 'expense', subjectId: id, outcome: 'succeeded', version: r.rows[0].version, metadata: { reason: reason.trim() } });
    return { id, voided: true };
  });
}

// ── Services & pricing ──────────────────────────────────────────────────
/** The catalog's client services with their price history. A price change
 *  is a new catalog version that the owner approves (D-28); it applies only
 *  to proposals priced after approval. Proposals, agreements and
 *  installments store their own amounts, so no edit is ever retroactive. */
export async function pricing(ctx: Ctx) {
  const m = requireRole(ctx, 'owner', 'manager');
  const [items, sold, costs] = await Promise.all([
    many<Record<string, unknown> & { id: string; code: string; versions: Array<Record<string, unknown>> }>(ctx.db,
      `select i.id, i.code, i.name, i.unit, i.audience, i.active, i.complexity, f.title as family,
              coalesce((select json_agg(json_build_object('id', v.id, 'version', v.version, 'status', v.status, 'currency', v.currency,
                          'price_min_minor', v.price_min_minor, 'price_max_minor', v.price_max_minor, 'cost_estimate_minor', v.cost_estimate_minor,
                          'time_min_minutes', v.time_estimate_min_minutes, 'time_max_minutes', v.time_estimate_max_minutes,
                          'terms', v.terms, 'cost_breakdown', v.cost_breakdown,
                          'pending_approval', exists (select 1 from ops.approvals a where a.subject_id=v.id and a.kind='catalog_version' and a.status='pending'),
                          'approved_at', v.approved_at, 'created_at', v.created_at) order by v.version desc)
                          from ops.catalog_item_versions v where v.item_id=i.id), '[]') as versions
         from ops.catalog_items i join ops.service_families f on f.id=i.family_id
        where i.organization_id=$1 order by f.sort, f.title, i.code limit 500`, [m.organizationId]),
    soldByService(ctx.db, m.organizationId),
    m.role === 'owner'
      ? many<{ code: string; total: string }>(ctx.db, `select service_code code, sum(amount_minor)::bigint total from ops.expenses where organization_id=$1 and allocation='service' and voided_at is null and not client_ad_funds group by 1`, [m.organizationId])
      : Promise.resolve(null),
  ]);
  return {
    canPropose: true, canApprove: m.role === 'owner', showsCosts: m.role === 'owner',
    items: items.map((full) => {
      // Managers see prices and delivery estimates but no costs or margins
      // (docs/crm/permissions.md); the cost never leaves the server for them.
      const owner = m.role === 'owner';
      const it = owner ? full : { ...full, versions: full.versions.map(({ cost_estimate_minor: _c, cost_breakdown: _b, ...v }) => v) };
      const approved = it.versions.find((v) => v.status === 'approved') ?? null;
      const draft = it.versions.find((v) => v.status === 'draft') ?? null;
      const price = approved ? n(approved.price_min_minor ?? approved.price_max_minor) : null;
      const cost = approved && approved.cost_estimate_minor != null ? n(approved.cost_estimate_minor) : null;
      const unknownCosts = owner && approved ? breakdownTotal((approved.cost_breakdown ?? []) as CostPart[]).unknown : [];
      const s = sold.find((x) => x.code === it.code);
      const direct = costs?.find((x) => x.code === it.code);
      return {
        ...it, approved, draft,
        estimated_margin: !owner ? figure(null, 'Owner only.') : price && cost !== null ? { ...figure(price - cost), percent: Math.round(((price - cost) / price) * 1000) / 10 }
          : figure(null, !approved ? 'No approved version yet.' : price === null || price === 0 ? 'The approved version has no price.'
            : unknownCosts.length ? `Incomplete: unknown cost for ${unknownCosts.join(', ')}.` : 'The approved version has no cost estimate.'),
        unknown_costs: unknownCosts,
        contracted: { minor: s ? n(s.total) : 0, proposals: s ? n(s.proposals) : 0 },
        direct_cost: costs ? { minor: direct ? n(direct.total) : 0 } : null,
      };
    }),
  };
}

/** Contracted revenue per catalog code: the accepted option's lines of
 *  accepted proposals built from the catalog (DEV-132). */
export async function soldByService(q: Queryable, orgId: string) {
  return many<{ code: string; name: string; total: string; proposals: string }>(q,
    `select l->>'code' code, max(l->>'name') name, sum((l->>'amountMinor')::bigint)::bigint total, count(distinct p.id) proposals
       from ops.proposal_versions p cross join lateral jsonb_array_elements(p.options) o cross join lateral jsonb_array_elements(o->'lines') l
       join ops.clients c on c.id=p.client_id
      where p.organization_id=$1 and p.status='accepted' and p.options is not null and o->>'key' = p.accepted_option and not c.is_demo and p.currency='usd'
      group by 1`, [orgId]);
}

// ── Financial forecast (owner only) ─────────────────────────────────────
export async function forecast(ctx: Ctx) {
  const m = await requireRoleAudited(ctx, 'billing.forecast', 'owner');
  const tz = ctx.cfg.scheduling.timezone;
  const now = ctx.now();
  const live = reportLivemode(ctx);
  const thisMonth = localDay(now, tz).slice(0, 7);
  const past = monthKeys(addMonths(thisMonth, -3), 3);
  const future = monthKeys(thisMonth, 6);
  const months = [...past, ...future];
  const start = startOfDay(`${months[0]}-01`, tz);
  const [due, collected, expenses, history] = await Promise.all([
    many<{ month: string; scheduled: string; owed: string; overdue: string }>(ctx.db,
      `select to_char(i.due_at at time zone $3, 'YYYY-MM') as month, sum(i.amount_minor)::bigint scheduled,
              coalesce(sum(i.amount_minor) filter (where i.status = any($5::text[])),0)::bigint owed,
              coalesce(sum(i.amount_minor) filter (where i.status = any($5::text[]) and i.due_at < $6),0)::bigint overdue
         from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id join ops.clients c on c.id=s.client_id
        where i.organization_id=$1 and i.status <> 'void' and s.status <> 'cancelled' and i.currency='usd' and i.livemode=$2 and not c.is_demo and (i.due_at >= $4 or i.status = any($5::text[]))
        group by 1`, [m.organizationId, live, tz, start, OWED, now]),
    many<{ month: string; net: string }>(ctx.db,
      `select to_char(occurred_at at time zone $4, 'YYYY-MM') as month, sum(amount_minor)::bigint net from ops.ledger_entries
        where organization_id=$1 and kind = any($2::text[]) and currency='usd' and livemode=$3 and not is_demo and occurred_at >= $5 group by 1`, [m.organizationId, MONEY_KINDS, live, tz, start]),
    expensesIn(ctx.db, m.organizationId, null, null, false),
    one<{ due: string; collected: string }>(ctx.db,
      `select coalesce(sum(i.amount_minor),0)::bigint due, coalesce(sum(i.amount_minor) filter (where i.status = any($4::text[])),0)::bigint collected
         from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id join ops.clients c on c.id=s.client_id
        where i.organization_id=$1 and i.status <> 'void' and i.currency='usd' and i.livemode=$2 and not c.is_demo and i.due_at < $3 and i.due_at >= $3::timestamptz - interval '180 days'`,
      [m.organizationId, live, now, COLLECTED_STATUSES]),
  ]);
  const operating = expenses.filter((x) => !x.client_ad_funds);
  const projectedOut = projectExpenses(operating.map((x) => ({ amount: n(x.amount_minor), incurredOn: x.incurred_on, recurrence: x.recurrence })), months);
  const actualOut: Record<string, number> = Object.fromEntries(months.map((k) => [k, operating.filter((x) => x.incurred_on.slice(0, 7) === k).reduce((s, x) => s + n(x.amount_minor), 0)]));
  const bars = months.map((k) => {
    const d = due.find((r) => r.month === k);
    return {
      month: k, past: k < thisMonth, current: k === thisMonth,
      projected_in_minor: n(d?.scheduled), actual_in_minor: k <= thisMonth ? n(collected.find((r) => r.month === k)?.net) : null,
      projected_out_minor: projectedOut[k], actual_out_minor: k <= thisMonth ? actualOut[k] : null,
    };
  });
  // Scenarios over the coming six months, from money still owed. Overdue
  // amounts (any month) are expected in the current month.
  const owedIn: Record<string, number> = Object.fromEntries(future.map((k) => [k, 0]));
  let overdue = 0;
  for (const r of due) {
    overdue += n(r.overdue);
    const upcoming = n(r.owed) - n(r.overdue);
    if (r.month in owedIn) owedIn[r.month] += upcoming;
  }
  const allPaid = { ...owedIn, [thisMonth]: owedIn[thisMonth] + overdue };
  const histDue = n(history?.due), histCollected = n(history?.collected);
  const histRate = histDue > 0 ? histCollected / histDue : null;
  return {
    months: bars, timezone: tz, reportedMode: live ? 'live' : 'test',
    startingBalance: figure(null, 'The bank balance is not recorded in the CRM, so the scenarios show net cash flow from zero.'),
    overdue_minor: overdue,
    scenarios: [
      { key: 'all_paid', label: 'Everything scheduled is paid on time (overdue paid this month)', rate: 1, rows: scenario(future, allPaid, projectedOut, 1) },
      histRate === null
        ? { key: 'historical', label: 'At the historical collection rate', rate: null, reason: 'No installments fell due in the last 180 days, so there is no collection history yet.', rows: null }
        : { key: 'historical', label: `At the historical collection rate (${Math.round(histRate * 1000) / 10}% of ${histDue / 100} USD due in the last 180 days)`, rate: histRate, rows: scenario(future, allPaid, projectedOut, histRate) },
      { key: 'no_overdue', label: 'Overdue amounts are never collected', rate: 1, rows: scenario(future, owedIn, projectedOut, 1) },
    ],
  };
}
function addMonths(ym: string, k: number): string {
  let y = Number(ym.slice(0, 4)), mo = Number(ym.slice(5, 7)) + k;
  while (mo < 1) { mo += 12; y--; }
  while (mo > 12) { mo -= 12; y++; }
  return `${y}-${String(mo).padStart(2, '0')}`;
}
export type { Period };
