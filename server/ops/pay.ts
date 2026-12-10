import { isPractice } from './practice';
import type { Ctx } from './context';
import { audit } from './audit';
import { one, many, tx, type Tx } from './db';
import { newToken, safeEqual, sha256hex } from './crypto';
import { conflict, notFound, unavailable } from './errors';
import { assertClientAccess, requireRole } from './authz';
import { ProviderError, type CheckoutSession } from './providers';
import { clientMember } from './portal';

// Pay links (issue #14).
//
// A pay link points at ONE installment. It is a 32-byte random token
// (base64url, 43 characters); only its SHA-256 is stored. The client opens
// <OPS_SITE_ORIGIN>/#/pay/<token>. The website's server brokers the page's
// two calls to POST /api/pay/summary and /api/pay/session here, server to
// server, with a bearer secret and its own origin. The browser never sends
// anything but the token, and nothing here accepts an amount.
//
// The Checkout Session is minted on demand when the client asks to pay, for
// any payable installment, and reused while it stays open. That replaces
// the old outbox job that only ever created a checkout for installment 1.
//
// Only the signed Stripe webhook marks an installment paid
// (commercial.handlePaymentEvent). The return page changes nothing.

export const PAY_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export type PayState = 'payable' | 'processing' | 'paid' | 'not_signed' | 'expired' | 'closed' | 'not_found' | 'unavailable';

/** Statuses a client can pay from. `expired` and `failed` get a new session. */
const PAYABLE = ['open', 'expired', 'failed'];
/** Agreement statuses before and after the client's signature. */
const UNSIGNED = ['draft', 'approved', 'sending', 'sent', 'ambiguous'];
const SIGNED = ['client_signed', 'countersigned'];
/** An open session is reused only if it stays open at least this long. */
const REUSE_MARGIN_MS = 60_000;

// ── Broker authentication ───────────────────────────────────────────────
/** True only when the pay API is configured AND both broker headers match.
 *  Every mismatch gets the same bare 404 from the route. */
export function brokerAuthorized(ctx: Ctx, headers: Record<string, string | string[] | undefined>): boolean {
  const secret = ctx.cfg.pay.brokerSecret;
  if (!secret) return false;
  const auth = headers.authorization;
  const origin = headers['x-embed-origin'];
  if (typeof auth !== 'string' || typeof origin !== 'string') return false;
  const okSecret = safeEqual(auth, `Bearer ${secret}`);
  const okOrigin = safeEqual(origin, ctx.cfg.siteOrigin);
  return okSecret && okOrigin;
}

// ── Issuing and revoking (staff and portal) ─────────────────────────────
interface InstRow { id: string; organization_id: string; schedule_id: string; sequence: number; status: string; livemode: boolean; client_id: string }

async function lockInstallment(c: Tx, id: string): Promise<InstRow | undefined> {
  return one<InstRow>(c,
    `select i.id, i.organization_id, i.schedule_id, i.sequence, i.status, i.livemode, s.client_id
       from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id where i.id=$1 for update of i`, [id]);
}

async function mint(c: Tx, ctx: Ctx, inst: InstRow, via: 'staff' | 'portal', by: string) {
  if (ctx.cfg.pay.paused) throw unavailable('payments_paused', 'Payments are paused by the owner. No pay link can be issued until they are resumed.');
  if (!PAYABLE.includes(inst.status)) throw conflict('not_payable', `Payment ${inst.sequence} is ${inst.status}; a pay link can be issued only for an open payment.`);
  if (inst.livemode !== ctx.providers.payments.livemode) throw conflict('mode_mismatch', 'This payment and the configured payment mode differ (test vs live).');
  const revoked = await c.query(`update ops.pay_links set revoked_at=now(), revoked_reason='replaced' where installment_id=$1 and revoked_at is null`, [inst.id]);
  const token = newToken(32);
  const expiresAt = new Date(ctx.now().getTime() + ctx.cfg.pay.linkTtlDays * 86_400_000);
  const row = (await one<{ id: string }>(c,
    `insert into ops.pay_links (organization_id, installment_id, token_hash, livemode, issued_by, issued_via, expires_at) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [inst.organization_id, inst.id, sha256hex(token), inst.livemode, by, via, expiresAt]))!;
  await audit(c, ctx, { action: 'pay_link.issued', subjectType: 'billing_installment', subjectId: inst.id, outcome: 'succeeded', organizationId: inst.organization_id, metadata: { link: row.id, via, rotated: (revoked.rowCount ?? 0) > 0 } });
  return { url: `${ctx.cfg.siteOrigin}/#/pay/${token}`, expiresAt: expiresAt.toISOString(), rotated: (revoked.rowCount ?? 0) > 0 };
}

/** Agreement send (DEV-011, D-03 option C): a link for the agreement itself,
 *  given to DocuSeal as the client's redirect after signing. It resolves to
 *  payment 1 once the signature is confirmed. Sending again revokes the
 *  previous agreement link. Runs inside the send's transaction. It is minted
 *  even while OPS_PAYMENTS_PAUSE is on, so the agreement can still go out;
 *  the link resolves to "unavailable" (no checkout) until payments resume. */
export async function mintAgreementLink(c: Tx, ctx: Ctx, agreement: { id: string; organization_id: string }) {
  const revoked = await c.query(`update ops.pay_links set revoked_at=now(), revoked_reason='replaced' where agreement_version_id=$1 and revoked_at is null`, [agreement.id]);
  const token = newToken(32);
  const expiresAt = new Date(ctx.now().getTime() + ctx.cfg.pay.linkTtlDays * 86_400_000);
  const row = (await one<{ id: string }>(c,
    `insert into ops.pay_links (organization_id, agreement_version_id, token_hash, livemode, issued_via, expires_at) values ($1,$2,$3,$4,'agreement_send',$5) returning id`,
    [agreement.organization_id, agreement.id, sha256hex(token), ctx.providers.payments.livemode, expiresAt]))!;
  await audit(c, ctx, { action: 'pay_link.issued', subjectType: 'agreement_version', subjectId: agreement.id, outcome: 'succeeded', organizationId: agreement.organization_id, metadata: { link: row.id, via: 'agreement_send', rotated: (revoked.rowCount ?? 0) > 0 } });
  return { url: `${ctx.cfg.siteOrigin}/#/pay/${token}`, rotated: (revoked.rowCount ?? 0) > 0 };
}

/** Owner or manager: issue (or rotate) the pay link for an installment. The
 *  URL is returned once; it can't be shown again because only its hash is
 *  kept. Issuing again revokes the previous link. */
export async function issuePayLink(ctx: Ctx, installmentId: string) {
  const m = requireRole(ctx, 'owner'); // D-42: owner only (same as the Billing tab)
  return tx(ctx.db, async (c) => {
    const inst = await lockInstallment(c, installmentId);
    if (!inst || inst.organization_id !== m.organizationId) throw notFound('payment');
    await assertClientAccess(ctx, c, inst.client_id);
    return mint(c, ctx, inst, 'staff', m.id);
  });
}

export async function revokePayLink(ctx: Ctx, installmentId: string, reason: string) {
  const m = requireRole(ctx, 'owner'); // D-42: owner only
  return tx(ctx.db, async (c) => {
    const inst = await lockInstallment(c, installmentId);
    if (!inst || inst.organization_id !== m.organizationId) throw notFound('payment');
    const r = await c.query(`update ops.pay_links set revoked_at=now(), revoked_reason=$2 where installment_id=$1 and revoked_at is null`, [inst.id, reason.slice(0, 200)]);
    await audit(c, ctx, { action: 'pay_link.revoked', subjectType: 'billing_installment', subjectId: inst.id, outcome: 'succeeded', metadata: { reason: reason.slice(0, 200), revoked: r.rowCount ?? 0 } });
    return { revoked: (r.rowCount ?? 0) > 0 };
  });
}

/** Client portal: the signed-in client asks to pay one of their own
 *  installments. This issues a fresh link (rotating any earlier one) and the
 *  portal sends the browser to it. */
export async function portalPayLink(ctx: Ctx, installmentId: string) {
  const m = clientMember(ctx);
  return tx(ctx.db, async (c) => {
    const inst = await lockInstallment(c, installmentId);
    if (!inst || inst.organization_id !== m.organizationId || inst.client_id !== m.clientId) {
      await audit(ctx.db, ctx, { action: 'pay_link.issued', subjectType: 'billing_installment', subjectId: installmentId, outcome: 'denied' });
      throw notFound('payment');
    }
    const signed = await one(c, `select 1 from ops.billing_schedules s join ops.agreement_versions a on a.id=s.agreement_version_id where s.id=$1 and a.status in ('client_signed','countersigned')`, [inst.schedule_id]);
    if (!signed) throw conflict('not_signed', 'Sign the agreement first.');
    return mint(c, ctx, inst, 'portal', m.id);
  });
}

// ── Resolving a token (broker calls) ────────────────────────────────────
interface Resolved {
  linkId: string;
  orgId: string;
  inst: { id: string; sequence: number; status: string; amount_minor: string; currency: string; livemode: boolean; checkout_ref: string | null; checkout_expires_at: Date | null; checkout_attempt: number; schedule_id: string };
  sched: { total_minor: string; livemode: boolean; status: string; engagement_id: string };
  title: string;
}

/** Maps a token to a pay state. Returns the rows only when the state is one
 *  that shows a summary (payable, processing or paid). */
async function resolve(ctx: Ctx, token: unknown): Promise<{ state: PayState; r?: Resolved }> {
  if (typeof token !== 'string' || !PAY_TOKEN.test(token)) return { state: 'not_found' };
  const link = await one<{ id: string; organization_id: string; installment_id: string | null; agreement_version_id: string | null; livemode: boolean; expires_at: Date; revoked_at: Date | null }>(ctx.db,
    `select id, organization_id, installment_id, agreement_version_id, livemode, expires_at, revoked_at from ops.pay_links where token_hash=$1`, [sha256hex(token)]);
  if (!link) return { state: 'not_found' };
  if (link.revoked_at) return { state: 'closed' };
  if (link.expires_at.getTime() <= ctx.now().getTime()) return { state: 'expired' };
  // Payments off, or a test link on a live server (or the reverse): show the
  // "temporarily unavailable, nothing charged" state, never a checkout.
  if (!ctx.cfg.flags.payments || link.livemode !== ctx.providers.payments.livemode) return { state: 'unavailable' };
  // An agreement link (the DocuSeal redirect) stands for payment 1 of that
  // agreement, which exists only once the client's signature is recorded.
  let installmentId = link.installment_id;
  if (!installmentId) {
    const ag = await one<{ status: string }>(ctx.db, `select status from ops.agreement_versions where id=$1`, [link.agreement_version_id]);
    if (!ag || UNSIGNED.includes(ag.status)) return { state: 'not_signed' };
    if (!SIGNED.includes(ag.status)) return { state: 'closed' };
    const first = await one<{ id: string }>(ctx.db,
      `select i.id from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id where s.agreement_version_id=$1 and i.sequence=1`, [link.agreement_version_id]);
    if (!first) return { state: 'unavailable' };
    installmentId = first.id;
  }
  const inst = (await one<Resolved['inst']>(ctx.db,
    `select id, sequence, status, amount_minor, currency, livemode, checkout_ref, checkout_expires_at, checkout_attempt, schedule_id from ops.billing_installments where id=$1`, [installmentId]))!;
  const sched = (await one<Resolved['sched'] & { agreement_version_id: string }>(ctx.db,
    `select total_minor, livemode, status, engagement_id, agreement_version_id from ops.billing_schedules where id=$1`, [inst.schedule_id]))!;
  if (inst.livemode !== link.livemode || sched.livemode !== link.livemode) return { state: 'unavailable' };
  // Practice (is_demo) clients can never be charged (D-30).
  if (await isPractice(ctx.db, { engagementId: sched.engagement_id })) return { state: 'unavailable' };
  const agreement = (await one<{ status: string }>(ctx.db, `select status from ops.agreement_versions where id=$1`, [sched.agreement_version_id]))!;
  if (UNSIGNED.includes(agreement.status)) return { state: 'not_signed' };
  if (!SIGNED.includes(agreement.status) || sched.status === 'cancelled') return { state: 'closed' };
  // The page shows US dollars only; anything else is a configuration problem.
  if (inst.currency !== 'usd') return { state: 'unavailable' };
  const title = (await one<{ title: string }>(ctx.db, `select title from ops.engagements where id=$1`, [sched.engagement_id]))?.title ?? 'Made by Marq project';
  const r: Resolved = { linkId: link.id, orgId: link.organization_id, inst, sched, title };
  if (inst.status === 'paid') return { state: 'paid', r };
  // Paused: nothing new can be paid (a payment already made still shows as
  // paid above, and its webhook is still applied).
  if (PAYABLE.includes(inst.status)) return ctx.cfg.pay.paused ? { state: 'unavailable' } : { state: 'payable', r };
  if (inst.status === 'pending') return { state: 'unavailable' };
  return { state: 'closed' }; // refunded, disputed, void, needs_reconciliation
}

async function summaryOf(ctx: Ctx, r: Resolved) {
  const later = await many<{ sequence: number; amount_minor: string; due_at: Date }>(ctx.db,
    `select sequence, amount_minor, due_at from ops.billing_installments where schedule_id=$1 and sequence > $2 order by sequence`, [r.inst.schedule_id, r.inst.sequence]);
  const count = (await one<{ n: number }>(ctx.db, `select count(*)::int n from ops.billing_installments where schedule_id=$1`, [r.inst.schedule_id]))!.n;
  return {
    projectLabel: r.title.slice(0, 120),
    currency: 'usd' as const,
    kind: count > 1 ? ('installment_plan' as const) : ('one_time' as const),
    dueTodayCents: Number(r.inst.amount_minor),
    totalCents: Number(r.sched.total_minor),
    schedule: later.map((l) => ({ label: `Payment ${l.sequence}`, amountCents: Number(l.amount_minor), due: new Date(l.due_at).toISOString().slice(0, 10) })),
    livemode: r.inst.livemode,
  };
}

export async function paySummary(ctx: Ctx, token: unknown) {
  const { state, r } = await resolve(ctx, token);
  if (!r || !['payable', 'processing', 'paid'].includes(state)) return { state };
  await ctx.db.query(`update ops.pay_links set last_opened_at=now() where id=$1`, [r.linkId]);
  return { state, summary: await summaryOf(ctx, r) };
}

/** Creates or reuses the one open embedded Checkout Session for the
 *  installment. The installment row is locked for the whole call, so two
 *  clicks never create two payable sessions. */
export async function paySession(ctx: Ctx, token: unknown) {
  const first = await resolve(ctx, token);
  if (first.state !== 'payable' || !first.r) return { state: first.state };
  const pay = ctx.providers.payments;
  if (!pay.publishableKey) return { state: 'unavailable' as const };
  const r = first.r;
  try {
    return await tx(ctx.db, async (c) => {
      const inst = (await one<Resolved['inst']>(c,
        `select id, sequence, status, amount_minor, currency, livemode, checkout_ref, checkout_expires_at, checkout_attempt, schedule_id from ops.billing_installments where id=$1 for update`, [r.inst.id]))!;
      if (inst.status === 'paid') return { state: 'paid' as const };
      if (!PAYABLE.includes(inst.status)) return { state: 'closed' as const };
      const ready = (s: CheckoutSession) => ({ state: 'payable' as const, clientSecret: s.clientSecret!, publishableKey: pay.publishableKey!, livemode: pay.livemode, expiresAt: s.expiresAt.toISOString() });
      if (inst.checkout_ref) {
        const cur = await pay.getCheckout(inst.checkout_ref);
        // Paid at Stripe, webhook not here yet: never offer a second payment.
        if (cur.status === 'complete') return { state: 'processing' as const };
        if (cur.status === 'open' && cur.clientSecret && cur.expiresAt.getTime() - ctx.now().getTime() > REUSE_MARGIN_MS) return ready(cur);
        // About to expire: close it at Stripe before opening a new one, so
        // only one session for this installment can ever be paid.
        if (cur.status === 'open') await pay.expireCheckout(inst.checkout_ref);
      }
      const attempt = inst.checkout_attempt + 1;
      const s = await pay.createCheckout({
        installmentId: inst.id,
        amountMinor: Number(inst.amount_minor),
        currency: inst.currency,
        description: `${r.title.slice(0, 80)} — payment ${inst.sequence}`,
        idempotencyKey: `checkout:${inst.id}:${attempt}`,
        returnUrl: `${ctx.cfg.siteOrigin}/#/pay/return?session_id={CHECKOUT_SESSION_ID}`,
      });
      if (s.status !== 'open' || !s.clientSecret) return { state: 'unavailable' as const };
      await c.query(`update ops.billing_installments set checkout_ref=$2, checkout_expires_at=$3, checkout_attempt=$4, status='open', last_reason=null where id=$1`, [inst.id, s.checkoutRef, s.expiresAt, attempt]);
      const sys = { ...ctx, principal: { kind: 'system' as const, organizationId: r.orgId, reason: 'pay_link' } };
      await audit(c, sys, { action: 'pay.session_created', subjectType: 'billing_installment', subjectId: inst.id, outcome: 'succeeded', organizationId: r.orgId, metadata: { attempt, link: r.linkId } });
      return ready(s);
    });
  } catch (err) {
    if (err instanceof ProviderError) return { state: 'unavailable' as const };
    throw err;
  }
}
