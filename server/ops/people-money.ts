import type { Ctx, MembershipRef } from './context';
import type { Queryable } from './db';
import { many, one, tx } from './db';
import { audit } from './audit';
import { internal, requireOwnerStepUp } from './authz';
import { conflict, invalid, notFound } from './errors';
import { normalizeEmail } from './crypto';
import { localDay, requireRoleAudited, type Period } from './analytics-period';
import { reportLivemode } from './billing-finance';
import { balance, commissionLines, describeRule, sumMinor, type PaymentRow, type RuleRow } from './commission-calc';

// Referral partners, commissions and compensation records (MB-4.6,
// MB-13.15). Bookkeeping only: nothing here pays anyone, moves money or
// calls a payment provider. Earned commission is computed from ledger
// payments (ops.ledger_entries) of clients attributed to a partner or a
// team member, under the commission rule or compensation plan in effect on
// the payment's local day. Payouts are records of money the owner paid
// outside the app.
//
// Permissions:
//   partners and attributions to partners      owner and manager
//   crediting a client to a team member         owner (step-up)
//   commission rules, payouts, voids            owner (step-up), audited
//   earned figures and balances                 owner only (finance, D-11)
//   compensation plans and statements           owner; a team member may
//                                               read their own (read only)

export const PARTNER_KINDS = ['partner', 'client_referrer', 'affiliate'] as const;
export const BASE_KINDS = ['none', 'hourly', 'weekly', 'monthly', 'annual'] as const;
const mgr = (ctx: Ctx, action: string) => requireRoleAudited(ctx, action, 'owner', 'manager');
const ownerRead = (ctx: Ctx, action: string) => requireRoleAudited(ctx, action, 'owner');
const n = (x: unknown) => Number(x ?? 0);

// ── Partners ────────────────────────────────────────────────────────────
export async function listPartners(ctx: Ctx) {
  const m = await mgr(ctx, 'referral.partners_view');
  const owner = m.role === 'owner';
  const rows = await many<{ id: string; name: string; kind: string; email: string | null; status: string; note: string | null; version: number; created_at: Date; leads: number; clients: number }>(ctx.db,
    `select p.id, p.name, p.kind, p.email, p.status, p.note, p.version, p.created_at,
            (select count(*)::int from ops.referral_attributions a where a.partner_id=p.id and a.voided_at is null and a.lead_id is not null) leads,
            (select count(distinct coalesce(a.client_id, l.client_id))::int from ops.referral_attributions a left join ops.leads l on l.id=a.lead_id
              where a.partner_id=p.id and a.voided_at is null and coalesce(a.client_id, l.client_id) is not null) clients
       from ops.referral_partners p where p.organization_id=$1 order by p.status, lower(p.name) limit 500`, [m.organizationId]);
  if (!owner) return { owner, partners: rows.map((r) => ({ ...r, rule: null, rules: null })) };
  const rules = await many<{ partner_id: string; version: number; kind: 'percentage' | 'flat'; percent_bp: number | null; flat_minor: string | null; effective_from: string; note: string | null; created_at: Date }>(ctx.db,
    `select partner_id, version, kind, percent_bp, flat_minor, to_char(effective_from,'YYYY-MM-DD') effective_from, note, created_at from ops.commission_rules where organization_id=$1 order by partner_id, version`, [m.organizationId]);
  return {
    owner,
    partners: rows.map((r) => {
      const rs = rules.filter((x) => x.partner_id === r.id).map((x) => ({ ...x, flat_minor: x.flat_minor === null ? null : n(x.flat_minor), describe: describeRule({ kind: x.kind, percentBp: x.percent_bp, flatMinor: x.flat_minor === null ? null : n(x.flat_minor) }) }));
      return { ...r, rules: rs, rule: rs[rs.length - 1] ?? null };
    }),
  };
}

export async function createPartner(ctx: Ctx, i: { name: string; kind: (typeof PARTNER_KINDS)[number]; email?: string | null; note?: string | null }) {
  const m = await mgr(ctx, 'referral.partner_create');
  const email = i.email ? normalizeEmail(i.email) : null;
  if (i.email && !email) throw invalid('That email address does not look right.');
  return tx(ctx.db, async (c) => {
    if (await one(c, `select 1 from ops.referral_partners where organization_id=$1 and lower(name)=lower($2)`, [m.organizationId, i.name.trim()])) throw conflict('duplicate', 'A partner with that name already exists.');
    const r = (await one<{ id: string }>(c, `insert into ops.referral_partners (organization_id, name, kind, email, note, created_by) values ($1,$2,$3,$4,$5,$6) returning id`,
      [m.organizationId, i.name.trim(), i.kind, email, i.note?.trim() || null, m.id]))!;
    await audit(c, ctx, { action: 'referral.partner_create', subjectType: 'referral_partner', subjectId: r.id, outcome: 'succeeded', metadata: { kind: i.kind } });
    return { id: r.id };
  });
}

export async function updatePartner(ctx: Ctx, id: string, i: { status?: 'active' | 'inactive'; note?: string | null; expectedVersion: number }) {
  const m = await mgr(ctx, 'referral.partner_update');
  return tx(ctx.db, async (c) => {
    const p = await one<{ version: number }>(c, `select version from ops.referral_partners where id=$1 and organization_id=$2 for update`, [id, m.organizationId]);
    if (!p) throw notFound('partner');
    if (p.version !== i.expectedVersion) throw conflict('stale', 'Someone else changed this partner. Reload and try again.');
    await c.query(`update ops.referral_partners set status=coalesce($2,status), note=case when $4 then $3 else note end, version=version+1, updated_at=now() where id=$1`,
      [id, i.status ?? null, i.note?.trim() || null, i.note !== undefined]);
    await audit(c, ctx, { action: 'referral.partner_update', subjectType: 'referral_partner', subjectId: id, outcome: 'succeeded', version: p.version + 1, metadata: { status: i.status ?? null } });
    return { version: p.version + 1 };
  });
}

/** A new rule version (owner, step-up). `expectedVersion` is the current
 *  latest version (0 for the first rule), so two owners cannot both add. */
export async function setCommissionRule(ctx: Ctx, partnerId: string, i: { kind: 'percentage' | 'flat'; percent?: number | null; flatMinor?: number | null; effectiveFrom: string; note?: string | null; expectedVersion: number }) {
  const m = await requireOwnerStepUp(ctx, ctx.db, 'referral.commission_rule_set');
  const percentBp = i.kind === 'percentage' ? Math.round((i.percent ?? NaN) * 100) : null;
  if (i.kind === 'percentage' && (!Number.isFinite(percentBp) || percentBp! < 0 || percentBp! > 10_000)) throw invalid('A percentage is 0 to 100.');
  if (i.kind === 'flat' && (i.flatMinor == null || i.flatMinor < 0)) throw invalid('A flat commission needs an amount.');
  return tx(ctx.db, async (c) => {
    const p = await one(c, `select 1 from ops.referral_partners where id=$1 and organization_id=$2 for update`, [partnerId, m.organizationId]);
    if (!p) throw notFound('partner');
    const cur = (await one<{ v: number }>(c, `select coalesce(max(version),0)::int v from ops.commission_rules where organization_id=$1 and partner_id=$2`, [m.organizationId, partnerId]))!.v;
    if (cur !== i.expectedVersion) throw conflict('stale', 'The commission rule changed since you opened it. Reload and try again.');
    const version = cur + 1;
    await c.query(`insert into ops.commission_rules (organization_id, partner_id, version, kind, percent_bp, flat_minor, effective_from, note, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [m.organizationId, partnerId, version, i.kind, percentBp, i.kind === 'flat' ? i.flatMinor : null, i.effectiveFrom, i.note?.trim() || null, m.id]);
    await audit(c, ctx, { action: 'referral.commission_rule_set', subjectType: 'referral_partner', subjectId: partnerId, outcome: 'succeeded', version,
      metadata: { kind: i.kind, percent_bp: percentBp, flat_minor: i.kind === 'flat' ? i.flatMinor : null, effective_from: i.effectiveFrom } });
    return { version };
  });
}

/** Live attributions of the organization resolved to clients, with the one
 *  that earns for each client. A client can end up with more than one live
 *  attribution (a lead credited before it was linked to an already credited
 *  client, or merged duplicate leads); only one payee ever earns on a
 *  client's payments: the earliest attributed_at, then the earliest
 *  recorded (created_at), then the lowest id. Deterministic, and a later
 *  credit can never take earnings from an earlier one. */
const CREDITED_CLIENTS = `
  select distinct on (coalesce(a.client_id, l.client_id)) coalesce(a.client_id, l.client_id) client_id, a.id attribution_id, a.partner_id, a.membership_id
    from ops.referral_attributions a left join ops.leads l on l.id=a.lead_id and l.organization_id=a.organization_id
   where a.organization_id=$1 and a.voided_at is null and coalesce(a.client_id, l.client_id) is not null
   order by coalesce(a.client_id, l.client_id), a.attributed_at, a.created_at, a.id`;

// ── Attribution ─────────────────────────────────────────────────────────
export async function listAttributions(ctx: Ctx) {
  const m = await mgr(ctx, 'referral.attributions_view');
  return many(ctx.db,
    `select a.id, a.partner_id, p.name partner, a.membership_id, coalesce(mm.display_name, mm.email) member, a.lead_id, l.business_name lead, coalesce(a.client_id, l.client_id) client_id, c.name client,
            a.attributed_at, a.note, a.voided_at, a.void_reason, a.id in (select attribution_id from (${CREDITED_CLIENTS}) w) earns
       from ops.referral_attributions a left join ops.referral_partners p on p.id=a.partner_id left join ops.memberships mm on mm.id=a.membership_id
       left join ops.leads l on l.id=a.lead_id left join ops.clients c on c.id=coalesce(a.client_id, l.client_id)
      where a.organization_id=$1 and ($2 or a.partner_id is not null) order by a.attributed_at desc limit 500`, [m.organizationId, m.role === 'owner']);
}

export async function attribute(ctx: Ctx, i: { partnerId?: string | null; membershipId?: string | null; leadId?: string | null; clientId?: string | null; note?: string | null }) {
  if (Boolean(i.partnerId) === Boolean(i.membershipId)) throw invalid('Credit either a partner or a team member.');
  if (!i.leadId && !i.clientId) throw invalid('Choose the lead or client that was referred.');
  // Crediting a team member feeds their compensation: owner only.
  const m = i.membershipId ? await requireOwnerStepUp(ctx, ctx.db, 'referral.attribute_member') : await mgr(ctx, 'referral.attribute');
  return tx(ctx.db, async (c) => {
    // One live attribution per client (directly or through its lead) and per
    // lead. Two partial unique indexes (0044) cannot see a lead attribution
    // and a client attribution as the same client, so every attribution in
    // the organization is serialized on one transaction lock, and the lead
    // row is share-locked so a conversion cannot link it mid-check. A lead
    // linked to an already credited client AFTER this check (conversion, a
    // merged duplicate) is resolved when commission is calculated: see
    // CREDITED_CLIENTS (one payee per client, the first credit wins).
    await c.query(`select pg_advisory_xact_lock(hashtext('referral_attribution:' || $1::text))`, [m.organizationId]);
    if (i.partnerId && !(await one(c, `select 1 from ops.referral_partners where id=$1 and organization_id=$2 and status='active'`, [i.partnerId, m.organizationId]))) throw notFound('partner');
    if (i.membershipId && !(await one(c, `select 1 from ops.memberships where id=$1 and organization_id=$2 and role in ('owner','manager','staff')`, [i.membershipId, m.organizationId]))) throw notFound('team member');
    const clientId = i.clientId ?? null;
    let leadClient: string | null = null;
    if (i.leadId) {
      const l = await one<{ client_id: string | null }>(c, `select client_id from ops.leads where id=$1 and organization_id=$2 for share`, [i.leadId, m.organizationId]);
      if (!l) throw notFound('lead');
      if (clientId && l.client_id && clientId !== l.client_id) throw invalid('That lead belongs to another client.');
      leadClient = l.client_id;
    }
    if (clientId && !(await one(c, `select 1 from ops.clients where id=$1 and organization_id=$2`, [clientId, m.organizationId]))) throw notFound('client');
    const effectiveClient = clientId ?? leadClient;
    const taken = await one(c, `select 1 from ops.referral_attributions a left join ops.leads l on l.id=a.lead_id and l.organization_id=a.organization_id
        where a.organization_id=$1 and a.voided_at is null and (($2::uuid is not null and a.lead_id=$2) or ($3::uuid is not null and coalesce(a.client_id, l.client_id)=$3))`, [m.organizationId, i.leadId ?? null, effectiveClient]);
    if (taken) throw conflict('already_attributed', 'This lead or client is already credited. Void that credit first.');
    const r = (await one<{ id: string }>(c,
      `insert into ops.referral_attributions (organization_id, partner_id, membership_id, lead_id, client_id, attributed_at, note, recorded_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [m.organizationId, i.partnerId ?? null, i.membershipId ?? null, i.leadId ?? null, clientId, ctx.now(), i.note?.trim() || null, m.id]))!;
    await audit(c, ctx, { action: i.membershipId ? 'referral.attribute_member' : 'referral.attribute', subjectType: 'referral_attribution', subjectId: r.id, outcome: 'succeeded',
      metadata: { partner_id: i.partnerId ?? null, membership_id: i.membershipId ?? null, lead_id: i.leadId ?? null, client_id: clientId } });
    return { id: r.id };
  });
}

export async function voidAttribution(ctx: Ctx, id: string, reason: string) {
  const m = await requireOwnerStepUp(ctx, ctx.db, 'referral.attribution_void');
  return tx(ctx.db, async (c) => {
    const r = await c.query(`update ops.referral_attributions set voided_at=now(), void_reason=$3 where id=$1 and organization_id=$2 and voided_at is null`, [id, m.organizationId, reason.trim()]);
    if (!r.rowCount) throw notFound('attribution');
    await audit(c, ctx, { action: 'referral.attribution_void', subjectType: 'referral_attribution', subjectId: id, outcome: 'succeeded', metadata: { reason: reason.trim() } });
    return { voided: true };
  });
}

// ── Earned commissions ──────────────────────────────────────────────────
export type Payee = { partnerId: string } | { membershipId: string };
const payeeCol = (p: Payee): ['partner_id' | 'membership_id', string] => ('partnerId' in p ? ['partner_id', p.partnerId] : ['membership_id', p.membershipId]);

async function paymentsFor(q: Queryable, orgId: string, payee: Payee, livemode: boolean, tz: string): Promise<PaymentRow[]> {
  const [col, val] = payeeCol(payee);
  // Money kinds: payments, refunds and `dispute` (the final debit of a lost
  // dispute). dispute_hold / dispute_release are left out: a won dispute is
  // a hold and an equal release, so it leaves commission untouched; an open
  // dispute leaves it earned until the dispute is lost.
  const rows = await many<{ id: string; client_id: string; installment_id: string; kind: 'payment' | 'refund' | 'dispute'; amount_minor: string; occurred_at: Date; first_payment_id: string | null }>(q,
    `with cl as (select client_id from (${CREDITED_CLIENTS}) w where w.${col}=$2),
     pay as (
       select le.id, s.client_id, le.subject_id installment_id, le.kind, le.amount_minor, le.occurred_at
         from ops.ledger_entries le join ops.billing_installments i on i.id=le.subject_id and i.organization_id=le.organization_id
         join ops.billing_schedules s on s.id=i.schedule_id and s.organization_id=le.organization_id
        where le.organization_id=$1 and le.subject_type='billing_installment' and le.kind in ('payment','refund','dispute') and le.currency='usd' and le.livemode=$3 and not le.is_demo
          and s.client_id in (select client_id from cl))
     select p.*, (select f.id from pay f where f.client_id=p.client_id and f.kind='payment' order by f.occurred_at, f.id limit 1) first_payment_id from pay p order by p.occurred_at, p.id`,
    [orgId, val, livemode]);
  return rows.map((r) => ({ id: r.id, clientId: r.client_id, installmentId: r.installment_id, kind: r.kind, amountMinor: n(r.amount_minor), occurredAt: new Date(r.occurred_at).toISOString(),
    day: localDay(new Date(r.occurred_at), tz), firstPaymentOfClient: r.first_payment_id === r.id }));
}

async function rulesFor(q: Queryable, orgId: string, payee: Payee): Promise<RuleRow[]> {
  if ('partnerId' in payee) {
    return (await many<{ version: number; kind: 'percentage' | 'flat'; percent_bp: number | null; flat_minor: string | null; effective_from: string }>(q,
      `select version, kind, percent_bp, flat_minor, to_char(effective_from,'YYYY-MM-DD') effective_from from ops.commission_rules where organization_id=$1 and partner_id=$2`, [orgId, payee.partnerId]))
      .map((r) => ({ version: r.version, kind: r.kind, percentBp: r.percent_bp, flatMinor: r.flat_minor === null ? null : n(r.flat_minor), effectiveFrom: r.effective_from }));
  }
  return (await many<{ version: number; commission_percent_bp: number; effective_from: string }>(q,
    `select version, commission_percent_bp, to_char(effective_from,'YYYY-MM-DD') effective_from from ops.compensation_plans where organization_id=$1 and membership_id=$2`, [orgId, payee.membershipId]))
    .map((r) => ({ version: r.version, kind: 'percentage' as const, percentBp: r.commission_percent_bp, flatMinor: null, effectiveFrom: r.effective_from }));
}

async function paidOut(q: Queryable, orgId: string, payee: Payee, until?: string) {
  const [col, val] = payeeCol(payee);
  return n((await one<{ s: string | null }>(q, `select sum(amount_minor)::bigint s from ops.commission_payouts where organization_id=$1 and ${col}=$2 and voided_at is null and ($3::date is null or paid_on < $3::date)`,
    [orgId, val, until ?? null]))?.s);
}

/** Earned lines (all time, or within the period) and the balance. */
export async function earnedFor(ctx: Ctx, orgId: string, payee: Payee, p?: Period) {
  const live = reportLivemode(ctx);
  const tz = ctx.cfg.scheduling.timezone;
  const [payments, rules] = await Promise.all([paymentsFor(ctx.db, orgId, payee, live, tz), rulesFor(ctx.db, orgId, payee)]);
  const all = commissionLines(payments, rules);
  const lines = p ? all.filter((l) => +new Date(l.occurredAt) >= +p.from && +new Date(l.occurredAt) < +p.to) : all;
  const paid = await paidOut(ctx.db, orgId, payee);
  return { reportedMode: live ? 'live' : 'test', rulesRecorded: rules.length, periodEarnedMinor: sumMinor(lines), lines, ...balance(sumMinor(all), paid) };
}

/** Commission earned in a period across every partner and team member
 *  (for CAC). Null when no commission rule or plan exists at all. */
export async function commissionsInPeriod(ctx: Ctx, orgId: string, p: Period): Promise<{ partnersMinor: number; teamMinor: number; totalMinor: number } | null> {
  const payees = await many<{ partner_id: string | null; membership_id: string | null }>(ctx.db,
    `select distinct partner_id, membership_id from ops.referral_attributions where organization_id=$1 and voided_at is null`, [orgId]);
  const anyRule = await one(ctx.db, `select 1 from ops.commission_rules where organization_id=$1 union all select 1 from ops.compensation_plans where organization_id=$1 and commission_percent_bp > 0 limit 1`, [orgId]);
  if (!anyRule) return null;
  let partnersMinor = 0, teamMinor = 0;
  for (const x of payees) {
    const e = await earnedFor(ctx, orgId, x.partner_id ? { partnerId: x.partner_id } : { membershipId: x.membership_id! }, p);
    if (x.partner_id) partnersMinor += e.periodEarnedMinor; else teamMinor += e.periodEarnedMinor;
  }
  return { partnersMinor, teamMinor, totalMinor: partnersMinor + teamMinor };
}

export async function partnerStatement(ctx: Ctx, partnerId: string, p: Period) {
  const m = await ownerRead(ctx, 'referral.commissions_view');
  const partner = await one<{ id: string; name: string }>(ctx.db, `select id, name from ops.referral_partners where id=$1 and organization_id=$2`, [partnerId, m.organizationId]);
  if (!partner) throw notFound('partner');
  const [earned, payouts] = await Promise.all([earnedFor(ctx, m.organizationId, { partnerId }, p), payoutsOf(ctx, m.organizationId, { partnerId })]);
  return { partner, ...earned, payouts, clients: await clientNames(ctx, m.organizationId, earned.lines.map((l) => l.clientId)) };
}

async function clientNames(ctx: Ctx, orgId: string, ids: string[]) {
  if (!ids.length) return {};
  return Object.fromEntries((await many<{ id: string; name: string }>(ctx.db, `select id, name from ops.clients where organization_id=$1 and id = any($2::uuid[])`, [orgId, [...new Set(ids)]])).map((r) => [r.id, r.name]));
}

// ── Payouts (records only) ──────────────────────────────────────────────
async function payoutsOf(ctx: Ctx, orgId: string, payee: Payee) {
  const [col, val] = payeeCol(payee);
  return many(ctx.db, `select id, amount_minor::bigint::text amount_minor, currency, to_char(paid_on,'YYYY-MM-DD') paid_on, reference, note, voided_at, void_reason, created_at
      from ops.commission_payouts where organization_id=$1 and ${col}=$2 order by paid_on desc, created_at desc limit 200`, [orgId, val]);
}

export async function recordPayout(ctx: Ctx, i: { partnerId?: string | null; membershipId?: string | null; amountMinor: number; paidOn: string; reference?: string | null; note?: string | null }) {
  const m = await requireOwnerStepUp(ctx, ctx.db, 'commission.payout_record');
  if (Boolean(i.partnerId) === Boolean(i.membershipId)) throw invalid('Choose a partner or a team member.');
  if (i.paidOn > localDay(ctx.now(), ctx.cfg.scheduling.timezone)) throw invalid('A payout record is for money already paid: the date cannot be in the future.');
  return tx(ctx.db, async (c) => {
    if (i.partnerId && !(await one(c, `select 1 from ops.referral_partners where id=$1 and organization_id=$2`, [i.partnerId, m.organizationId]))) throw notFound('partner');
    if (i.membershipId && !(await one(c, `select 1 from ops.memberships where id=$1 and organization_id=$2 and role <> 'client'`, [i.membershipId, m.organizationId]))) throw notFound('team member');
    const r = (await one<{ id: string }>(c,
      `insert into ops.commission_payouts (organization_id, partner_id, membership_id, amount_minor, paid_on, reference, note, recorded_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [m.organizationId, i.partnerId ?? null, i.membershipId ?? null, i.amountMinor, i.paidOn, i.reference?.trim() || null, i.note?.trim() || null, m.id]))!;
    await audit(c, ctx, { action: 'commission.payout_record', subjectType: 'commission_payout', subjectId: r.id, outcome: 'succeeded',
      metadata: { partner_id: i.partnerId ?? null, membership_id: i.membershipId ?? null, amount_minor: i.amountMinor, paid_on: i.paidOn, executed: false } });
    return { id: r.id, executed: false };
  });
}

export async function voidPayout(ctx: Ctx, id: string, reason: string) {
  const m = await requireOwnerStepUp(ctx, ctx.db, 'commission.payout_void');
  return tx(ctx.db, async (c) => {
    const r = await c.query(`update ops.commission_payouts set voided_at=now(), void_reason=$3 where id=$1 and organization_id=$2 and voided_at is null`, [id, m.organizationId, reason.trim()]);
    if (!r.rowCount) throw notFound('payout');
    await audit(c, ctx, { action: 'commission.payout_void', subjectType: 'commission_payout', subjectId: id, outcome: 'succeeded', metadata: { reason: reason.trim() } });
    return { voided: true };
  });
}

// ── Compensation plans ──────────────────────────────────────────────────
/** Owner reads anyone's; a team member reads only their own; others 404/403. */
async function compensationReader(ctx: Ctx, membershipId: string): Promise<MembershipRef> {
  const m = internal(ctx);
  if (m.id === membershipId) return m;
  return ownerRead(ctx, 'compensation.view');
}

async function personIn(q: Queryable, orgId: string, id: string) {
  const p = await one<{ id: string; name: string; role: string }>(q, `select id, coalesce(display_name, email) name, role from ops.memberships where id=$1 and organization_id=$2 and role <> 'client'`, [id, orgId]);
  if (!p) throw notFound('team member');
  return p;
}

export async function plans(ctx: Ctx, membershipId: string) {
  const m = await compensationReader(ctx, membershipId);
  const person = await personIn(ctx.db, m.organizationId, membershipId);
  const rows = await many<{ version: number; base_kind: string; base_minor: string | null; commission_percent_bp: number; effective_from: string; note: string | null; created_at: Date }>(ctx.db,
    `select version, base_kind, base_minor, commission_percent_bp, to_char(effective_from,'YYYY-MM-DD') effective_from, note, created_at
       from ops.compensation_plans where organization_id=$1 and membership_id=$2 order by version desc`, [m.organizationId, membershipId]);
  const today = localDay(ctx.now(), ctx.cfg.scheduling.timezone);
  const current = rows.filter((r) => r.effective_from <= today).sort((a, b) => b.effective_from.localeCompare(a.effective_from) || b.version - a.version)[0] ?? null;
  return { person, canEdit: m.role === 'owner', current, upcoming: rows.filter((r) => r.effective_from > today), history: rows, latestVersion: rows[0]?.version ?? 0 };
}

export async function setPlan(ctx: Ctx, membershipId: string, i: { baseKind: (typeof BASE_KINDS)[number]; baseMinor?: number | null; commissionPercent: number; effectiveFrom: string; note?: string | null; expectedVersion: number }) {
  const m = await requireOwnerStepUp(ctx, ctx.db, 'compensation.plan_set');
  if ((i.baseKind === 'none') !== (i.baseMinor == null)) throw invalid(i.baseKind === 'none' ? 'No base pay: leave the amount empty.' : 'Enter the base pay amount.');
  const bp = Math.round(i.commissionPercent * 100);
  if (!Number.isFinite(bp) || bp < 0 || bp > 10_000) throw invalid('Commission is 0 to 100 percent.');
  return tx(ctx.db, async (c) => {
    await c.query(`select id from ops.memberships where id=$1 and organization_id=$2 for update`, [membershipId, m.organizationId]);
    await personIn(c, m.organizationId, membershipId);
    const cur = (await one<{ v: number }>(c, `select coalesce(max(version),0)::int v from ops.compensation_plans where organization_id=$1 and membership_id=$2`, [m.organizationId, membershipId]))!.v;
    if (cur !== i.expectedVersion) throw conflict('stale', 'This plan changed since you opened it. Reload and try again.');
    await c.query(`insert into ops.compensation_plans (organization_id, membership_id, version, base_kind, base_minor, commission_percent_bp, effective_from, note, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [m.organizationId, membershipId, cur + 1, i.baseKind, i.baseKind === 'none' ? null : i.baseMinor, bp, i.effectiveFrom, i.note?.trim() || null, m.id]);
    await audit(c, ctx, { action: 'compensation.plan_set', subjectType: 'membership', subjectId: membershipId, outcome: 'succeeded', version: cur + 1,
      metadata: { base_kind: i.baseKind, base_minor: i.baseMinor ?? null, commission_percent_bp: bp, effective_from: i.effectiveFrom } });
    return { version: cur + 1 };
  });
}

/** Earned-commission statement for one team member and period. */
export async function statement(ctx: Ctx, membershipId: string, p: Period) {
  const m = await compensationReader(ctx, membershipId);
  const person = await personIn(ctx.db, m.organizationId, membershipId);
  const [earned, payouts, credits] = await Promise.all([
    earnedFor(ctx, m.organizationId, { membershipId }, p),
    payoutsOf(ctx, m.organizationId, { membershipId }),
    one<{ n: number }>(ctx.db, `select count(*)::int n from ops.referral_attributions where organization_id=$1 and membership_id=$2 and voided_at is null`, [m.organizationId, membershipId]),
  ]);
  return { person, period: { from: p.from, to: p.to, label: p.label }, creditedClients: credits!.n, ...earned, payouts, clients: await clientNames(ctx, m.organizationId, earned.lines.map((l) => l.clientId)),
    note: 'Commission is earned on payments recorded in the ledger from clients credited to this person, at the plan rate in effect on the payment day. Nothing is paid from the app.' };
}

/** Owner overview: every internal team member with their current plan. */
export async function compensationOverview(ctx: Ctx) {
  const m = await ownerRead(ctx, 'compensation.view');
  const today = localDay(ctx.now(), ctx.cfg.scheduling.timezone);
  return many(ctx.db,
    `select mm.id, coalesce(mm.display_name, mm.email) name, mm.role, mm.status, p.version, p.base_kind, p.base_minor, p.commission_percent_bp, to_char(p.effective_from,'YYYY-MM-DD') effective_from
       from ops.memberships mm left join lateral (
         select * from ops.compensation_plans cp where cp.organization_id=mm.organization_id and cp.membership_id=mm.id and cp.effective_from <= $2::date
          order by cp.effective_from desc, cp.version desc limit 1) p on true
      where mm.organization_id=$1 and mm.role <> 'client' and mm.status <> 'offboarded' order by mm.role, name`, [m.organizationId, today]);
}
