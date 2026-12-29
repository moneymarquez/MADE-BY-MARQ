import type { Tx } from './db';
import { one, many, tx } from './db';
import type { Ctx, MembershipRef } from './context';
import { assertClientAccess, requireOwnerStepUp } from './authz';
import { audit, emitEvent } from './audit';
import { conflict, invalid, notFound, unavailable, unprocessable } from './errors';
import { contentHash } from './crypto';
import { enqueue, PermanentJobError } from './outbox';
import { advanceIfAt } from './lifecycle';
import { ProviderError, type StripeLikeEvent } from './providers';
import { mintAgreementLink } from './pay';
import { applyDisputeEvent, applyRefundEvent, openItem, DISPUTE_EVENTS, MONEY_EVENTS, REFUND_EVENTS, type LockedInstallment } from './reconciliation';

import { WAIVABLE, waiverHash, waiverSubjectType, type WaivableRequirement } from './readiness';

// Proposal → Agreement → Payment → Onboarding (C01–C04).
// Sources: ecodemarq billing transition/recovery (livemode isolation,
// assertMode, never double-charge after restart; agreements prepare →
// owner approve → send once, timeout = ambiguous). See PROVENANCE.md.
//
// Money rules: amounts and terms come only from the owner-approved
// proposal stored here. Browser input never sets an amount. A return URL
// never changes payment or countersign state — only signed provider
// receipts do.

export interface LineItem { description: string; quantity: number; unitMinor: number }
export interface PlanStep { label: string; percent: number; dueDays: number }

/** One server-priced line of a proposal option (DEV-132). Every field is
 *  resolved on the server from an approved catalog item version; nothing
 *  here comes from the browser except the quantity and the price point. */
export interface OptionLine {
  key: string;
  /** Absent on lines saved before custom lines existed: a catalog line. */
  kind?: 'catalog' | 'custom';
  /** Null for a custom line (no catalog version behind it). */
  catalogItemId: string;
  catalogVersionId: string;
  catalogVersion: number;
  catalogHash: string;
  code: string;
  name: string;
  unit: string;
  quantity: number;
  pricePoint: 'min' | 'max';
  unitMinor: number;
  amountMinor: number;
  requires: string[];
  recommendationId: string | null;
  /** The approved catalog price per unit (null for a custom line). */
  listUnitMinor?: number | null;
  /** An owner-authorized price instead of the catalog price, with why. */
  override?: { unitMinor: number; reason: string } | null;
  /** A discount on this line, with why; discountMinor is what it takes off. */
  discount?: { percent: number | null; amountMinor: number | null; reason: string } | null;
  discountMinor?: number;
  /** Why a custom line isn't a catalog service (custom lines only). */
  customReason?: string | null;
  /** One-time and setup fees are paid through the installments; a recurring
   *  fee is listed and billed separately (recurring billing is its own step). */
  feeType?: 'one_time' | 'setup' | 'recurring';
  interval?: 'month' | 'year' | null;
  /** What the client gets, copied from the approved package (or the custom line). */
  terms?: { summary: string | null; deliverables: string[]; exclusions: string[]; turnaroundMinDays: number | null; turnaroundMaxDays: number | null; revisionRounds: number | null } | null;
}
/** A line needs the owner's explicit confirmation at approval when it isn't
 *  plainly the approved catalog price. */
export const needsOwnerConfirmation = (l: OptionLine) => l.kind === 'custom' || !!l.override || !!l.discount;
export const isRecurring = (l: OptionLine) => l.feeType === 'recurring';
export interface ProposalOption {
  key: string;
  name: string;
  summary: string | null;
  lines: OptionLine[];
  /** One-time and setup fees: what the installments split. */
  totalMinor: number;
  installments: Array<{ sequence: number; label: string; amountMinor: number; dueDays: number }>;
  /** Recurring fees per interval (not part of totalMinor or the installments). */
  recurring?: Array<{ interval: 'month' | 'year'; amountMinor: number }>;
}

/** The accepted hash of an options version covers the whole version (its
 *  content hash) plus the picked option. */
export const optionAcceptedHash = (versionHash: string, option: ProposalOption) => contentHash({ proposal: versionHash, option });

/** The one-time lines the installments are built from. A discounted line is
 *  one line at its discounted amount; recurring lines are billed separately. */
export const optionLineItems = (o: ProposalOption): LineItem[] => o.lines.filter((l) => !isRecurring(l)).map((l) =>
  l.discountMinor ? { description: `${l.name} (${l.code}), ${l.quantity} after discount`, quantity: 1, unitMinor: l.amountMinor } : { description: `${l.name} (${l.code})`, quantity: l.quantity, unitMinor: l.unitMinor });

export function priceProposal(lineItems: LineItem[], plan: PlanStep[]) {
  if (!lineItems.length) throw invalid('Add at least one line item.');
  let total = 0;
  for (const li of lineItems) {
    if (!Number.isInteger(li.quantity) || li.quantity < 1 || !Number.isInteger(li.unitMinor) || li.unitMinor < 0) throw invalid('Quantities and prices must be whole, non-negative numbers (minor units).');
    total += li.quantity * li.unitMinor;
  }
  if (!Number.isSafeInteger(total)) throw invalid('Total is too large.');
  if (!plan.length || plan.reduce((s, p) => s + p.percent, 0) !== 100 || plan.some((p) => !Number.isInteger(p.percent) || p.percent <= 0)) {
    throw invalid('Payment plan percentages must be whole numbers that add up to 100.');
  }
  let allocated = 0;
  const installments = plan.map((p, i) => {
    const amount = i === plan.length - 1 ? total - allocated : Math.floor((total * p.percent) / 100);
    allocated += amount;
    return { sequence: i + 1, label: p.label, amountMinor: amount, dueDays: p.dueDays };
  });
  return { totalMinor: total, installments };
}

// ── Proposals ───────────────────────────────────────────────────────────
export async function createProposalVersion(ctx: Ctx, engagementId: string, i: { currency: string; lineItems: LineItem[]; paymentPlan: PlanStep[]; scope: string; internalNotes?: string; expiresAt?: string | null }) {
  const currency = i.currency.toLowerCase();
  if (!/^[a-z]{3}$/.test(currency)) throw invalid('Use a three-letter currency code.');
  const priced = priceProposal(i.lineItems, i.paymentPlan);
  return tx(ctx.db, async (c) => {
    const { e, m } = await lockEngagementForProposal(c, ctx, engagementId);
    const content = { currency, lineItems: i.lineItems, paymentPlan: i.paymentPlan, scope: i.scope, totalMinor: priced.totalMinor, expiresAt: i.expiresAt ?? null };
    const row = await storeProposalVersion(c, ctx, { organizationId: m.organizationId, clientId: e.client_id, engagementId, createdBy: m.id, currency, lineItems: { items: i.lineItems, plan: i.paymentPlan }, totalMinor: priced.totalMinor, scope: i.scope, internalNotes: i.internalNotes ?? null, contentHash: contentHash(content), expiresAt: i.expiresAt ?? null, options: null });
    return { id: row.id, version: row.version, totalMinor: priced.totalMinor, installments: priced.installments };
  });
}

/** Locks the engagement and checks access and that nothing was accepted yet. */
export async function lockEngagementForProposal(c: Tx, ctx: Ctx, engagementId: string) {
  const e = await one<{ client_id: string; organization_id: string; stage: string }>(c, `select client_id, organization_id, stage from ops.engagements where id=$1 for update`, [engagementId]);
  if (!e) throw notFound('engagement');
  const m = await assertClientAccess(ctx, c, e.client_id);
  if (await one(c, `select 1 from ops.proposal_versions where engagement_id=$1 and status='accepted'`, [engagementId])) throw conflict('accepted', 'A proposal was already accepted for this engagement. Start a new engagement for new work.');
  return { e, m };
}

/** Inserts the next version, superseding earlier open ones (shared by the
 *  line-item and the options builders; the caller holds the engagement lock). */
export async function storeProposalVersion(c: Tx, ctx: Ctx, i: { organizationId: string; clientId: string; engagementId: string; createdBy: string; currency: string; lineItems: { items: LineItem[]; plan: PlanStep[] }; totalMinor: number; scope: string; internalNotes: string | null; contentHash: string; expiresAt: string | null; options: ProposalOption[] | null }) {
  const n = (await one<{ n: number }>(c, `select coalesce(max(version),0)+1 n from ops.proposal_versions where engagement_id=$1`, [i.engagementId]))!.n;
  // Any earlier draft/approved/sent version is superseded: approval binds one exact version.
  await c.query(`update ops.proposal_versions set status='superseded' where engagement_id=$1 and status in ('draft','approved','sent')`, [i.engagementId]);
  await c.query(`update ops.approvals set status='invalidated', decided_at=now(), reason='superseded by a newer version' where subject_type='proposal_version' and status='pending'
                  and subject_id in (select id from ops.proposal_versions where engagement_id=$1)`, [i.engagementId]);
  const row = (await one<{ id: string }>(c,
    `insert into ops.proposal_versions (organization_id, client_id, engagement_id, version, currency, line_items, total_minor, scope, internal_notes, content_hash, expires_at, created_by, options)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
    [i.organizationId, i.clientId, i.engagementId, n, i.currency, JSON.stringify(i.lineItems), i.totalMinor, i.scope, i.internalNotes, i.contentHash, i.expiresAt, i.createdBy, i.options ? JSON.stringify(i.options) : null]))!;
  await audit(c, ctx, { action: 'proposal.version_create', subjectType: 'proposal_version', subjectId: row.id, outcome: 'succeeded', version: n,
    metadata: { total_minor: i.totalMinor, currency: i.currency, ...(i.options ? { options: i.options.map((o) => ({ key: o.key, total_minor: o.totalMinor, lines: o.lines.length })) } : {}) } });
  return { id: row.id, version: n };
}

export async function requestApproval(c: Tx, ctx: Ctx, i: { organizationId: string; kind: string; subjectType: string; subjectId: string; subjectHash: string; recipientScope?: Record<string, unknown> }) {
  const existing = await one<{ id: string; subject_hash: string }>(c, `select id, subject_hash from ops.approvals where organization_id=$1 and kind=$2 and subject_id=$3 and status='pending'`, [i.organizationId, i.kind, i.subjectId]);
  if (existing) {
    if (existing.subject_hash === i.subjectHash) return { id: existing.id, replayed: true };
    await c.query(`update ops.approvals set status='invalidated', decided_at=now(), reason='subject changed' where id=$1`, [existing.id]);
  }
  const actor = ctx.principal.kind === 'user' ? ctx.principal.membership?.id : ctx.principal.kind === 'agent' ? ctx.principal.agentId : null;
  const row = (await one<{ id: string }>(c,
    `insert into ops.approvals (organization_id, kind, subject_type, subject_id, subject_hash, recipient_scope, requested_by, requested_by_kind) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
    [i.organizationId, i.kind, i.subjectType, i.subjectId, i.subjectHash, JSON.stringify(i.recipientScope ?? {}), actor ?? null, ctx.principal.kind === 'agent' ? 'agent' : ctx.principal.kind === 'user' ? 'user' : 'system']))!;
  await emitEvent(c, { organizationId: i.organizationId, name: 'approval.requested', dedupeKey: `approval.requested:${row.id}`, props: { kind: i.kind } });
  return { id: row.id, replayed: false };
}

/** Submit gates for an options version (DEV-132). Installed by
 *  proposals.ts so this module needs no catalog or diagnostic imports. A
 *  version without options has no extra gates (unchanged behaviour). */
type OptionGate = (c: Tx, ctx: Ctx, p: { id: string; engagement_id: string; client_id: string; organization_id: string; options: ProposalOption[] }) => Promise<void>;
let optionSubmitGate: OptionGate | null = null;
export function setOptionSubmitGate(g: OptionGate) { optionSubmitGate = g; }

export async function submitProposal(ctx: Ctx, proposalId: string) {
  return tx(ctx.db, async (c) => {
    const p = await one<{ id: string; engagement_id: string; client_id: string; organization_id: string; status: string; content_hash: string; options: ProposalOption[] | null }>(c, `select id, engagement_id, client_id, organization_id, status, content_hash, options from ops.proposal_versions where id=$1`, [proposalId]);
    if (!p) throw notFound('proposal');
    await assertClientAccess(ctx, c, p.client_id);
    if (p.status !== 'draft') throw conflict('bad_state', `This proposal is ${p.status}.`);
    if (p.options) {
      if (!optionSubmitGate) throw new Error('option submit gate not installed');
      await optionSubmitGate(c, ctx, { ...p, options: p.options });
    }
    return requestApproval(c, ctx, { organizationId: p.organization_id, kind: 'proposal', subjectType: 'proposal_version', subjectId: proposalId, subjectHash: p.content_hash });
  });
}

/** Client acceptance of ONE approved version (portal or recorded by staff). */
/** With options, the client must pick exactly one option of this version
 *  (422 otherwise); without options, naming one is refused the same way. */
export async function acceptProposal(c: Tx, ctx: Ctx, proposalId: string, contentHashSeen: string, acceptedByContactId: string | null, optionKey: string | null = null) {
  const p = await one<{ id: string; organization_id: string; client_id: string; engagement_id: string; status: string; content_hash: string; approved_hash: string | null; expires_at: Date | null; options: ProposalOption[] | null; accepted_option: string | null }>(
    c, `select * from ops.proposal_versions where id=$1 for update`, [proposalId]);
  if (!p) throw notFound('proposal');
  let picked: ProposalOption | null = null;
  if (p.options) {
    if (!optionKey) throw unprocessable('option_required', 'Choose one of the options to accept.');
    picked = p.options.find((o) => o.key === optionKey) ?? null;
    if (!picked) throw unprocessable('unknown_option', 'That option is not part of this proposal.');
  } else if (optionKey) throw unprocessable('unknown_option', 'This proposal has no options to choose from.');
  if (p.status === 'accepted') {
    if (p.content_hash === contentHashSeen && (p.accepted_option ?? null) === (optionKey ?? null)) return { ok: true, replayed: true };
    throw conflict('changed', p.content_hash === contentHashSeen ? 'A different option was accepted.' : 'A different version was accepted.');
  }
  if (!['approved', 'sent'].includes(p.status) || p.approved_hash !== p.content_hash) throw conflict('not_approved', 'This proposal is not available for acceptance.');
  if (contentHashSeen !== p.content_hash) throw conflict('changed', 'This proposal changed — review the latest version.');
  if (p.expires_at && p.expires_at <= ctx.now()) throw conflict('expired', 'This proposal has expired. Ask us for an updated one.');
  if (picked) {
    // The accepted total is the picked option's server total (plans and
    // billing read it); the hash covers the version plus that option.
    await c.query(`update ops.proposal_versions set status='accepted', accepted_at=now(), accepted_hash=$3, accepted_by_contact_id=$2, accepted_option=$4, total_minor=$5 where id=$1`,
      [proposalId, acceptedByContactId, optionAcceptedHash(p.content_hash, picked), picked.key, picked.totalMinor]);
  } else {
    await c.query(`update ops.proposal_versions set status='accepted', accepted_at=now(), accepted_hash=content_hash, accepted_by_contact_id=$2 where id=$1`, [proposalId, acceptedByContactId]);
  }
  await c.query(`update ops.proposal_versions set status='superseded' where engagement_id=$1 and id<>$2 and status in ('draft','approved','sent')`, [p.engagement_id, proposalId]);
  await audit(c, ctx, { action: 'proposal.accept', subjectType: 'proposal_version', subjectId: proposalId, outcome: 'succeeded', organizationId: p.organization_id, ...(picked ? { metadata: { option: picked.key, total_minor: picked.totalMinor } } : {}) });
  await emitEvent(c, { organizationId: p.organization_id, name: 'proposal.accepted', dedupeKey: `proposal.accepted:${proposalId}`, engagementId: p.engagement_id, clientId: p.client_id, ...(picked ? { props: { option: picked.key } } : {}) });
  return { ok: true, replayed: false, ...(picked ? { option: picked.key, totalMinor: picked.totalMinor } : {}) };
}

export async function recordAcceptance(ctx: Ctx, proposalId: string, contentHashSeen: string, contactId: string, optionKey: string | null = null) {
  return tx(ctx.db, async (c) => {
    const p = await one<{ client_id: string }>(c, `select client_id from ops.proposal_versions where id=$1`, [proposalId]);
    if (!p) throw notFound('proposal');
    await assertClientAccess(ctx, c, p.client_id);
    return acceptProposal(c, ctx, proposalId, contentHashSeen, contactId, optionKey);
  });
}

// ── Agreements (DocuSeal adapter) ───────────────────────────────────────
export async function createAgreementDraft(ctx: Ctx, proposalId: string, i: { templateRef: string; templateVersion: string; agencySignerName: string; agencySignerEmail: string }) {
  return tx(ctx.db, async (c) => {
    const p = await one<{ id: string; organization_id: string; client_id: string; engagement_id: string; status: string; content_hash: string; accepted_hash: string | null }>(c, `select * from ops.proposal_versions where id=$1`, [proposalId]);
    if (!p) throw notFound('proposal');
    const m = await assertClientAccess(ctx, c, p.client_id);
    if (p.status !== 'accepted') throw conflict('not_accepted', 'An agreement is created from an accepted proposal only.');
    const contact = await one<{ full_name: string; email: string | null }>(c,
      `select k.full_name, k.email from ops.engagements e join ops.contacts k on k.id=e.primary_contact_id where e.id=$1`, [p.engagement_id]);
    if (!contact?.email) throw conflict('no_signer', 'Set a primary contact with an email address as the client signer.');
    const parties = [{ role: 'Client', name: contact.full_name, email: contact.email }, { role: 'Agency', name: i.agencySignerName, email: i.agencySignerEmail.toLowerCase() }];
    const live = await one(c, `select 1 from ops.agreement_versions where engagement_id=$1 and status not in ('cancelled','declined','expired')`, [p.engagement_id]);
    if (live) throw conflict('agreement_exists', 'This engagement already has an active agreement.');
    const n = (await one<{ n: number }>(c, `select coalesce(max(version),0)+1 n from ops.agreement_versions where engagement_id=$1`, [p.engagement_id]))!.n;
    // The accepted hash: the version itself, or the version plus the picked option.
    const hash = contentHash({ proposal: p.accepted_hash ?? p.content_hash, templateRef: i.templateRef, templateVersion: i.templateVersion, parties });
    const row = (await one<{ id: string }>(c,
      `insert into ops.agreement_versions (organization_id, client_id, engagement_id, proposal_version_id, version, template_ref, template_version, parties, content_hash, provider, provider_account, environment, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
      [m.organizationId, p.client_id, p.engagement_id, p.id, n, i.templateRef, i.templateVersion, JSON.stringify(parties), hash,
        ctx.providers.mode === 'fixture' ? 'fixture' : 'docuseal', ctx.providers.esign.account, ctx.providers.environment, m.id]))!;
    const appr = await requestApproval(c, ctx, { organizationId: m.organizationId, kind: 'agreement_send', subjectType: 'agreement_version', subjectId: row.id, subjectHash: hash, recipientScope: { signers: parties.map((x) => x.role) } });
    await audit(c, ctx, { action: 'agreement.draft', subjectType: 'agreement_version', subjectId: row.id, outcome: 'succeeded', version: n });
    return { id: row.id, version: n, approvalId: appr.id };
  });
}

/** Outbox handler: send once. Re-validates the approval when a retry
 *  resumes, so a changed or expired approval is rejected, never sent. */
export async function executeAgreementSend(ctx: Ctx, agreementId: string): Promise<void> {
  const a = await one<{ id: string; organization_id: string; status: string; content_hash: string; approved_hash: string | null; template_ref: string; parties: Array<{ role: string; name: string; email: string }>; proposal_version_id: string; external_id: string | null }>(
    ctx.db, `select * from ops.agreement_versions where id=$1`, [agreementId]);
  if (!a || a.status === 'sent' || a.external_id) return;
  const p = await one<{ status: string; expires_at: Date | null }>(ctx.db, `select status, expires_at from ops.proposal_versions where id=$1`, [a.proposal_version_id]);
  if (a.status !== 'approved' && a.status !== 'sending') throw new PermanentJobError(`agreement is ${a.status}`);
  if (a.approved_hash !== a.content_hash || p?.status !== 'accepted') {
    await ctx.db.query(`update ops.agreement_versions set status='cancelled' where id=$1`, [a.id]);
    throw new PermanentJobError('approval no longer matches the agreement or proposal');
  }
  if (ctx.cfg.docuseal.pauseSends) {
    await audit(ctx.db, ctx, { action: 'agreement.send', subjectType: 'agreement_version', subjectId: a.id, outcome: 'denied', organizationId: a.organization_id, metadata: { reason: 'sends_paused' } });
    throw new PermanentJobError('DocuSeal sends are paused (OPS_DOCUSEAL_PAUSE_SENDS). The agreement stays approved; replay this job after resuming.');
  }
  // D-03 option C: after signing, DocuSeal sends the client straight to the
  // pay page. The link names this agreement and resolves to payment 1 once
  // the signature is confirmed. Each send attempt issues a fresh link and
  // revokes the previous one.
  const link = await tx(ctx.db, async (c) => {
    await c.query(`update ops.agreement_versions set status='sending' where id=$1 and status='approved'`, [a.id]);
    return mintAgreementLink(c, ctx, a);
  });
  const parties = a.parties.map((p) => (p.role === 'Client' ? { ...p, completedRedirectUrl: link.url } : p));
  try {
    const res = await ctx.providers.esign.createSubmission({ templateRef: a.template_ref, parties, idempotencyKey: `agreement:${a.id}` });
    await tx(ctx.db, async (c) => {
      await c.query(`update ops.agreement_versions set status='sent', external_id=$2, sent_at=now() where id=$1`, [a.id, res.externalId]);
      await emitEvent(c, { organizationId: a.organization_id, name: 'agreement.sent', dedupeKey: `agreement.sent:${a.id}` });
    });
  } catch (err) {
    if (err instanceof ProviderError && err.ambiguous) {
      await ctx.db.query(`update ops.agreement_versions set status='ambiguous' where id=$1`, [a.id]);
      throw new PermanentJobError('send outcome unknown — owner must reconcile in DocuSeal before retrying');
    }
    await ctx.db.query(`update ops.agreement_versions set status='approved' where id=$1 and status='sending'`, [a.id]);
    throw err;
  }
}

export async function cancelAgreement(ctx: Ctx, agreementId: string, reason: string) {
  return tx(ctx.db, async (c) => {
    const m = await requireOwnerStepUp(ctx, c, 'agreement.cancel');
    const a = await one<{ status: string; external_id: string | null; organization_id: string }>(c, `select status, external_id, organization_id from ops.agreement_versions where id=$1 and organization_id=$2 for update`, [agreementId, m.organizationId]);
    if (!a) throw notFound('agreement');
    if (['client_signed', 'countersigned'].includes(a.status)) throw conflict('signed', 'A signed agreement cannot be cancelled here.');
    await c.query(`update ops.agreement_versions set status='cancelled' where id=$1`, [agreementId]);
    if (a.external_id) await enqueue(c, { organizationId: a.organization_id, kind: 'agreement.cancel', dedupeKey: `agreement:${agreementId}:cancel`, payload: { externalId: a.external_id }, correlationId: ctx.correlationId });
    await audit(c, ctx, { action: 'agreement.cancel', subjectType: 'agreement_version', subjectId: agreementId, outcome: 'succeeded', metadata: { reason } });
    return { ok: true };
  });
}

// ── Inbox: provider receipts ────────────────────────────────────────────
async function recordReceipt(c: Tx, r: { organizationId: string; provider: string; account: string; environment: string; externalId: string; kind: string; payload: Record<string, unknown> }): Promise<string | null> {
  const row = await one<{ id: string }>(c,
    `insert into ops.provider_receipts (organization_id, provider, provider_account, environment, external_id, kind, signature_verified, payload_redacted)
     values ($1,$2,$3,$4,$5,$6,true,$7) on conflict (provider, provider_account, environment, external_id) do nothing returning id`,
    [r.organizationId, r.provider, r.account, r.environment, r.externalId, r.kind, JSON.stringify(r.payload)]);
  return row?.id ?? null;
}

async function finishReceipt(c: Tx, id: string, outcome: string, reason: string | null, subject?: { type: string; id: string }) {
  await c.query(`update ops.provider_receipts set processed_at=now(), outcome=$2, outcome_reason=$3, subject_type=$4, subject_id=$5 where id=$1`, [id, outcome, reason, subject?.type ?? null, subject?.id ?? null]);
}

export type ReceiptOutcome = 'applied' | 'ignored_duplicate' | 'ignored_stale' | 'rejected' | 'needs_reconciliation';

const isClientSigned = (ev: { type: string; role?: string }) => (ev.type === 'form.completed' && (ev.role ?? 'Client') === 'Client') || ev.type === 'submission.completed';
const isEnded = (ev: { type: string }) => ev.type === 'form.declined' || ev.type === 'submission.declined' || ev.type === 'submission.expired';

/** Before a webhook changes an agreement, re-read the submission from
 *  DocuSeal: the change is applied only if DocuSeal itself reports it. A
 *  webhook that would change nothing (stale, duplicate) needs no check.
 *  Provider unreachable → 503, so DocuSeal delivers the webhook again. */
async function confirmedByProvider(ctx: Ctx, orgId: string, ev: { type: string; submissionId: string; role?: string }): Promise<boolean | null> {
  const signed = isClientSigned(ev);
  if (!signed && !isEnded(ev)) return null;
  const a = await one<{ status: string }>(ctx.db,
    `select status from ops.agreement_versions where organization_id=$1 and provider_account=$2 and environment=$3 and external_id=$4`,
    [orgId, ctx.providers.esign.account, ctx.providers.environment, ev.submissionId]);
  if (!a) return null;
  if (signed && a.status !== 'sent' && a.status !== 'ambiguous') return null;
  if (!signed && ['client_signed', 'countersigned', 'cancelled'].includes(a.status)) return null;
  let sub;
  try {
    sub = await ctx.providers.esign.getSubmission(ev.submissionId);
  } catch (err) {
    if (err instanceof ProviderError && err.retryable) throw unavailable('esign_unavailable', 'DocuSeal could not be reached to confirm this event. It will be delivered again.');
    return false;
  }
  if (signed) return sub.roles.Client === 'completed' || sub.status === 'completed';
  return ev.type === 'submission.expired' ? sub.status === 'expired' : sub.roles.Client === 'declined' || sub.status === 'declined';
}

/** DocuSeal webhook (already signature-verified by the route). */
export async function handleSignatureEvent(ctx: Ctx, orgId: string, ev: { id: string; type: string; submissionId: string; role?: string }): Promise<ReceiptOutcome> {
  const sys = { ...ctx, principal: { kind: 'provider' as const, organizationId: orgId, provider: 'docuseal' } };
  const confirmed = await confirmedByProvider(ctx, orgId, ev);
  return tx(ctx.db, async (c) => {
    const rid = await recordReceipt(c, { organizationId: orgId, provider: ctx.providers.mode === 'fixture' ? 'fixture' : 'docuseal', account: ctx.providers.esign.account, environment: ctx.providers.environment, externalId: ev.id, kind: ev.type, payload: { type: ev.type, submission: ev.submissionId, role: ev.role ?? null } });
    if (!rid) return 'ignored_duplicate';
    const a = await one<{ id: string; status: string; engagement_id: string; client_id: string }>(c,
      `select id, status, engagement_id, client_id from ops.agreement_versions where organization_id=$1 and provider_account=$2 and environment=$3 and external_id=$4 for update`,
      [orgId, ctx.providers.esign.account, ctx.providers.environment, ev.submissionId]);
    if (!a) { await finishReceipt(c, rid, 'needs_reconciliation', 'unknown submission'); return 'needs_reconciliation'; }
    const subject = { type: 'agreement_version', id: a.id };
    const clientSigned = isClientSigned(ev);
    const notConfirmed = async () => {
      await finishReceipt(c, rid, 'rejected', 'not confirmed by DocuSeal', subject);
      await audit(c, sys, { action: 'webhook.docuseal', subjectType: 'agreement_version', subjectId: a.id, outcome: 'denied', organizationId: orgId, metadata: { reason: 'not_confirmed_by_provider', type: ev.type } });
      return 'rejected' as const;
    };
    if (clientSigned) {
      if (a.status !== 'sent' && a.status !== 'ambiguous') { await finishReceipt(c, rid, 'ignored_stale', `agreement is ${a.status}`, subject); return 'ignored_stale'; }
      if (confirmed !== true) return notConfirmed();
      await c.query(`update ops.agreement_versions set status='client_signed', client_signed_at=now() where id=$1`, [a.id]);
      await emitEvent(c, { organizationId: orgId, name: 'agreement.client_signed', dedupeKey: `agreement.client_signed:${a.id}`, engagementId: a.engagement_id, clientId: a.client_id });
      await advanceIfAt(c, sys, a.engagement_id, 'agreement', 'payment', `auto:payment:${a.id}`);
      await createBillingSchedule(c, sys, a.id);
      await finishReceipt(c, rid, 'applied', null, subject);
      return 'applied';
    }
    if (isEnded(ev)) {
      if (['client_signed', 'countersigned', 'cancelled'].includes(a.status)) { await finishReceipt(c, rid, 'ignored_stale', `agreement is ${a.status}`, subject); return 'ignored_stale'; }
      if (confirmed !== true) return notConfirmed();
      await c.query(`update ops.agreement_versions set status=$2 where id=$1`, [a.id, ev.type === 'submission.expired' ? 'expired' : 'declined']);
      await finishReceipt(c, rid, 'applied', null, subject);
      return 'applied';
    }
    await finishReceipt(c, rid, 'ignored_stale', 'event type not used', subject);
    return 'ignored_stale';
  });
}

// ── Billing ─────────────────────────────────────────────────────────────
async function createBillingSchedule(c: Tx, ctx: Ctx, agreementId: string) {
  const a = (await one<{ organization_id: string; client_id: string; engagement_id: string; proposal_version_id: string }>(c, `select organization_id, client_id, engagement_id, proposal_version_id from ops.agreement_versions where id=$1`, [agreementId]))!;
  const p = (await one<{ currency: string; total_minor: string; line_items: { items: LineItem[]; plan: PlanStep[] }; options: ProposalOption[] | null; accepted_option: string | null; content_hash: string; accepted_hash: string | null }>(c,
    `select currency, total_minor, line_items, options, accepted_option, content_hash, accepted_hash from ops.proposal_versions where id=$1`, [a.proposal_version_id]))!;
  let items = p.line_items.items;
  if (p.options) {
    // Built from the picked option only, and only if it is still exactly
    // what the client accepted.
    const picked = p.options.find((o) => o.key === p.accepted_option);
    if (!picked || optionAcceptedHash(p.content_hash, picked) !== p.accepted_hash) throw new Error('accepted option does not match the accepted hash');
    items = optionLineItems(picked);
  }
  const priced = priceProposal(items, p.line_items.plan);
  const s = await one<{ id: string }>(c,
    `insert into ops.billing_schedules (organization_id, client_id, engagement_id, agreement_version_id, currency, total_minor, merchant_account, livemode)
     values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict (organization_id, agreement_version_id) do nothing returning id`,
    [a.organization_id, a.client_id, a.engagement_id, agreementId, p.currency, priced.totalMinor, ctx.providers.payments.account, ctx.providers.payments.livemode]);
  if (!s) return;
  for (const inst of priced.installments) {
    if (inst.amountMinor <= 0) continue;
    await c.query(`insert into ops.billing_installments (organization_id, schedule_id, sequence, amount_minor, currency, due_at, livemode, status)
                   values ($1,$2,$3,$4,$5, now() + make_interval(days => $6), $7, $8)`,
      [a.organization_id, s.id, inst.sequence, inst.amountMinor, p.currency, inst.dueDays, ctx.providers.payments.livemode, inst.sequence === 1 ? 'open' : 'pending']);
  }
  // No checkout is created here. The session is minted on demand when the
  // client opens a pay link (server/ops/pay.ts), for any open installment.
}

/** Outbox handler kept only so jobs queued before migration 0009 finish
 *  cleanly. Checkout sessions are now created on demand by the pay link. */
export async function executeCheckout(_ctx: Ctx, _installmentId: string): Promise<void> {}

/** Stores a verified Stripe event once (null when already stored). */
function recordPaymentReceipt(c: Tx, ctx: Ctx, orgId: string, ev: StripeLikeEvent) {
  const environment = ev.livemode ? 'live' : ctx.providers.environment === 'fixture' ? 'fixture' : 'sandbox';
  return recordReceipt(c, { organizationId: orgId, provider: ctx.providers.mode === 'fixture' ? 'fixture' : 'stripe', account: ctx.providers.payments.account, environment, externalId: ev.id, kind: ev.type,
    payload: { type: ev.type, object: ev.data.object.id, livemode: ev.livemode, amount: ev.data.object.amount_total ?? ev.data.object.amount ?? null, currency: ev.data.object.currency ?? null,
      amount_refunded: ev.data.object.amount_refunded ?? null, status: ev.data.object.status ?? ev.data.object.payment_status ?? null } });
}

/** A verified Stripe event that arrived while payments are switched off:
 *  stored (deduplicated) as `rejected` with the reason, nothing applied. */
export async function rejectPaymentEvent(ctx: Ctx, orgId: string, ev: StripeLikeEvent, reason: string): Promise<ReceiptOutcome> {
  return tx(ctx.db, async (c) => {
    const rid = await recordPaymentReceipt(c, ctx, orgId, ev);
    if (!rid) return 'ignored_duplicate';
    await finishReceipt(c, rid, 'rejected', reason);
    return 'rejected';
  });
}

/** Stripe webhook (signature verified by the route on the raw body). */
export async function handlePaymentEvent(ctx: Ctx, orgId: string, ev: StripeLikeEvent): Promise<ReceiptOutcome> {
  const pay = ctx.providers.payments;
  const sys = { ...ctx, principal: { kind: 'provider' as const, organizationId: orgId, provider: 'stripe' } };
  return tx(ctx.db, async (c) => {
    const rid = await recordPaymentReceipt(c, ctx, orgId, ev);
    if (!rid) return 'ignored_duplicate';
    // Wrong mode or wrong merchant account: reject without touching state.
    if (ev.livemode !== pay.livemode || (ev.account && ev.account !== pay.account)) {
      await finishReceipt(c, rid, 'rejected', ev.livemode !== pay.livemode ? 'mode_mismatch' : 'account_mismatch');
      return 'rejected';
    }
    const obj = ev.data.object;
    const instId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(obj.metadata?.installment_id ?? '') ? obj.metadata!.installment_id : undefined;
    const cols = `id, status, amount_minor, refunded_minor, currency, livemode, checkout_ref, schedule_id, sequence`;
    type Inst = LockedInstallment & { checkout_ref: string | null };
    const inst = instId
      ? await one<Inst>(c, `select ${cols} from ops.billing_installments where id=$1 and organization_id=$2 for update`, [instId, orgId])
      : await one<Inst>(c, `select ${cols} from ops.billing_installments where organization_id=$1 and (receipt_ref=$2 or checkout_ref=$2) for update`, [orgId, obj.payment_intent ?? obj.id]);
    if (!inst) {
      // Money moved at Stripe that matches nothing here: queue it for the owner.
      if (MONEY_EVENTS.includes(ev.type)) {
        await openItem(c, { organizationId: orgId, source: 'webhook', kind: 'unmatched_event', dedupeKey: `event:${ev.id}`, livemode: ev.livemode, providerRef: obj.id,
          currency: obj.currency ?? null, actual: obj.amount_total ?? obj.amount ?? null, detail: { type: ev.type, payment_intent: obj.payment_intent ?? null } });
      }
      await finishReceipt(c, rid, 'needs_reconciliation', 'no matching installment');
      return 'needs_reconciliation';
    }
    const subject = { type: 'billing_installment', id: inst.id };
    const sched = (await one<{ engagement_id: string; client_id: string; merchant_account: string; livemode: boolean }>(c, `select engagement_id, client_id, merchant_account, livemode from ops.billing_schedules where id=$1`, [inst.schedule_id]))!;
    const mark = async (status: string, reason: string) => {
      await c.query(`update ops.billing_installments set status=$2, last_reason=$3 where id=$1`, [inst.id, status, reason]);
      if (status === 'needs_reconciliation') {
        await openItem(c, { organizationId: orgId, source: 'webhook', kind: 'event_conflict', dedupeKey: `event:${ev.id}`, livemode: ev.livemode, installmentId: inst.id, providerRef: obj.id,
          currency: obj.currency ?? null, expected: Number(inst.amount_minor), actual: obj.amount_total ?? obj.amount ?? null, detail: { type: ev.type, reason } });
      }
      await finishReceipt(c, rid, status === 'needs_reconciliation' ? 'needs_reconciliation' : 'applied', reason, subject);
    };
    if (REFUND_EVENTS.includes(ev.type) || DISPUTE_EVENTS.includes(ev.type)) {
      const r = REFUND_EVENTS.includes(ev.type) ? await applyRefundEvent(c, orgId, ev, inst) : await applyDisputeEvent(c, orgId, ev, inst);
      await finishReceipt(c, rid, r.outcome, r.reason, subject);
      return r.outcome;
    }
    switch (ev.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded': {
        if (inst.status === 'paid') { await finishReceipt(c, rid, 'ignored_duplicate', 'already paid', subject); return 'ignored_duplicate'; }
        const amount = obj.amount_total;
        if (obj.id !== inst.checkout_ref || amount !== Number(inst.amount_minor) || obj.currency !== inst.currency || sched.merchant_account !== pay.account || sched.livemode !== ev.livemode) {
          await mark('needs_reconciliation', 'checkout does not match the expected installment (amount, currency, account, mode or reference)');
          return 'needs_reconciliation';
        }
        if (!['open', 'expired', 'failed'].includes(inst.status)) { await mark('needs_reconciliation', `payment arrived while installment was ${inst.status}`); return 'needs_reconciliation'; }
        // Async methods (bank debits): the session completes unpaid and the
        // money is confirmed later by async_payment_succeeded. The
        // installment stays open (the pay page shows "processing").
        if (ev.type === 'checkout.session.completed' && obj.payment_status === 'unpaid') {
          await c.query(`update ops.billing_installments set last_reason='payment processing (async method)' where id=$1`, [inst.id]);
          await finishReceipt(c, rid, 'applied', 'awaiting async payment', subject);
          return 'applied';
        }
        await c.query(`update ops.billing_installments set status='paid', paid_at=now(), receipt_ref=$2, last_reason=null where id=$1`, [inst.id, obj.payment_intent ?? obj.id]);
        await c.query(`insert into ops.ledger_entries (organization_id, kind, amount_minor, currency, livemode, subject_type, subject_id, dedupe_key) values ($1,'payment',$2,$3,$4,'billing_installment',$5,$6) on conflict do nothing`,
          [orgId, amount, inst.currency, ev.livemode, inst.id, `pay:${inst.id}`]);
        await emitEvent(c, { organizationId: orgId, name: 'payment.received', dedupeKey: `payment.received:${inst.id}`, engagementId: sched.engagement_id, clientId: sched.client_id, props: { sequence: inst.sequence, amount_minor: amount, currency: inst.currency } });
        await finishReceipt(c, rid, 'applied', null, subject);
        // The next installment opens; the client pays it from a pay link.
        // Onboarding waits for countersign.
        await c.query(`update ops.billing_installments set status='open' where schedule_id=$1 and sequence=$2 and status='pending'`, [inst.schedule_id, inst.sequence + 1]);
        await advanceIfAt(c, sys, sched.engagement_id, 'payment', 'onboarding', `auto:onboarding:${sched.engagement_id}`);
        return 'applied';
      }
      case 'checkout.session.async_payment_failed':
        if (inst.status === 'paid' || obj.id !== inst.checkout_ref) { await finishReceipt(c, rid, 'ignored_stale', `installment is ${inst.status}`, subject); return 'ignored_stale'; }
        // The client can pay again from the same link: a new session is minted.
        await c.query(`update ops.billing_installments set status='failed', checkout_ref=null, checkout_expires_at=null, last_reason='async payment failed' where id=$1`, [inst.id]);
        await finishReceipt(c, rid, 'applied', null, subject);
        return 'applied';
      case 'checkout.session.expired':
        if (inst.status !== 'open' || obj.id !== inst.checkout_ref) { await finishReceipt(c, rid, 'ignored_stale', `installment is ${inst.status}`, subject); return 'ignored_stale'; }
        await c.query(`update ops.billing_installments set status='expired', checkout_ref=null, checkout_expires_at=null, last_reason='checkout expired' where id=$1`, [inst.id]);
        await finishReceipt(c, rid, 'applied', null, subject);
        return 'applied';
      case 'payment_intent.payment_failed':
        if (inst.status === 'paid') { await finishReceipt(c, rid, 'ignored_stale', 'already paid', subject); return 'ignored_stale'; }
        await mark('failed', 'payment declined');
        return 'applied';
      default:
        await finishReceipt(c, rid, 'ignored_stale', 'event type not used', subject);
        return 'ignored_stale';
    }
  });
}

/** Owner countersign. Proposed sequence: client signature → first
 *  installment verified paid → owner countersign (owner task OT-STRIPE-02
 *  confirms this). Only stored, provider-verified state is consulted. */
export async function countersign(ctx: Ctx, agreementId: string) {
  return tx(ctx.db, async (c) => {
    const m = await requireOwnerStepUp(ctx, c, 'agreement.countersign');
    const a = await one<{ id: string; status: string; engagement_id: string; client_id: string; organization_id: string }>(c, `select * from ops.agreement_versions where id=$1 and organization_id=$2 for update`, [agreementId, m.organizationId]);
    if (!a) throw notFound('agreement');
    if (a.status === 'countersigned') return { ok: true, replayed: true };
    if (a.status !== 'client_signed') throw conflict('not_client_signed', 'The client has not signed yet.');
    const paid = await one(c, `select 1 from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id where s.agreement_version_id=$1 and i.sequence=1 and i.status='paid' and i.livemode = s.livemode`, [a.id]);
    if (!paid) {
      await audit(ctx.db, ctx, { action: 'agreement.countersign', subjectType: 'agreement_version', subjectId: a.id, outcome: 'denied', metadata: { reason: 'first_installment_unpaid' } });
      throw conflict('unpaid', 'The first installment is not verified as paid yet.');
    }
    await c.query(`update ops.agreement_versions set status='countersigned', countersigned_at=now(), countersigned_by=$2 where id=$1`, [a.id, m.id]);
    await c.query(`insert into ops.approvals (organization_id, kind, subject_type, subject_id, subject_hash, status, requested_by, decided_by, decided_at)
                   select organization_id, 'countersign', 'agreement_version', id, content_hash, 'approved', $2, $2, now() from ops.agreement_versions where id=$1`, [a.id, m.id]);
    await audit(c, ctx, { action: 'agreement.countersign', subjectType: 'agreement_version', subjectId: a.id, outcome: 'succeeded' });
    await emitEvent(c, { organizationId: a.organization_id, name: 'agreement.countersigned', dedupeKey: `agreement.countersigned:${a.id}`, engagementId: a.engagement_id, clientId: a.client_id });
    const sys = { ...ctx, principal: { kind: 'system' as const, organizationId: a.organization_id, reason: 'countersign' } };
    await advanceIfAt(c, sys, a.engagement_id, 'payment', 'onboarding', `auto:onboarding:${a.engagement_id}`);
    await ensureOnboarding(c, a.engagement_id, 'payment_verified', { agreement_id: a.id });
    return { ok: true, replayed: false };
  });
}

// ── Onboarding (C04) ────────────────────────────────────────────────────
export const CLIENT_ONBOARDING_ITEMS = [
  { key: 'brand-assets', title: 'Logo and brand assets', audience: 'client' },
  { key: 'access', title: 'Access to social accounts / website', audience: 'client' },
  { key: 'goals', title: 'Confirm goals and success measures', audience: 'client' },
  { key: 'kickoff', title: 'Kickoff call scheduled', audience: 'staff' },
  { key: 'workspace', title: 'Project workspace prepared', audience: 'staff' },
] as const;

/** Exactly one checklist per engagement (unique constraint). */
export async function ensureOnboarding(c: Tx, engagementId: string, basis: 'payment_verified' | 'manual_authorized', basisRef: Record<string, unknown>) {
  const e = (await one<{ organization_id: string; client_id: string }>(c, `select organization_id, client_id from ops.engagements where id=$1`, [engagementId]))!;
  const cl = await one<{ id: string }>(c,
    `insert into ops.onboarding_checklists (organization_id, client_id, engagement_id, basis, basis_ref) values ($1,$2,$3,$4,$5)
     on conflict (organization_id, engagement_id) do nothing returning id`, [e.organization_id, e.client_id, engagementId, basis, JSON.stringify(basisRef)]);
  if (!cl) return false;
  for (const it of CLIENT_ONBOARDING_ITEMS) {
    await c.query(`insert into ops.onboarding_items (organization_id, checklist_id, key, title, audience) values ($1,$2,$3,$4,$5)`, [e.organization_id, cl.id, it.key, it.title, it.audience]);
  }
  await emitEvent(c, { organizationId: e.organization_id, name: 'onboarding.started', dedupeKey: `onboarding.started:${engagementId}`, engagementId, clientId: e.client_id, props: { basis } });
  return true;
}

/** One explicit, owner-authorized, audited waiver of a waivable project
 *  requirement (DEV-101). Idempotent: an existing waiver for the same
 *  engagement + requirement is returned. Caller holds the engagement lock. */
async function recordWaiver(c: Tx, ctx: Ctx, m: MembershipRef, engagementId: string, requirement: WaivableRequirement, reason: string) {
  const hash = waiverHash(engagementId, requirement);
  const existing = await one<{ id: string }>(c, `select id from ops.approvals where organization_id=$1 and kind='manual_onboarding' and subject_type=$2 and subject_id=$3 and subject_hash=$4 and status='approved' order by decided_at limit 1`,
    [m.organizationId, waiverSubjectType(requirement), engagementId, hash]);
  if (existing) return { approvalId: existing.id, requirement, replayed: true };
  const row = (await one<{ id: string }>(c, `insert into ops.approvals (organization_id, kind, subject_type, subject_id, subject_hash, status, requested_by, decided_by, decided_at, reason)
                   values ($1,'manual_onboarding',$2,$3,$4,'approved',$5,$5,now(),$6) returning id`, [m.organizationId, waiverSubjectType(requirement), engagementId, hash, m.id, reason]))!;
  await audit(c, ctx, { action: 'project.requirement_waived', subjectType: 'engagement', subjectId: engagementId, outcome: 'succeeded', metadata: { requirement, reason, approval_id: row.id } });
  return { approvalId: row.id, requirement, replayed: false };
}

const checkWaiverReason = (reason: string) => {
  if (reason.trim().length < 5) throw invalid('Give the reason for the waiver (at least 5 characters).');
};
const checkWaive = (waive: string[]) => {
  if (!waive.length) throw invalid('Choose at least one requirement to waive.');
  if (new Set(waive).size !== waive.length) throw invalid('Each requirement can be waived once.');
  for (const w of waive) if (!(WAIVABLE as readonly string[]).includes(w)) throw invalid('Only the payment and countersign requirements can be waived.');
};

/** Owner + step-up waiver of one project requirement (payment_verified or
 *  countersigned), stored as its own approved manual_onboarding approval. */
export async function waiveProjectRequirement(ctx: Ctx, engagementId: string, requirement: WaivableRequirement, reason: string) {
  checkWaive([requirement]);
  checkWaiverReason(reason);
  return tx(ctx.db, async (c) => {
    const m = await requireOwnerStepUp(ctx, c, 'project.requirement_waived');
    const e = await one(c, `select id from ops.engagements where id=$1 and organization_id=$2 for update`, [engagementId, m.organizationId]);
    if (!e) throw notFound('engagement');
    return recordWaiver(c, ctx, m, engagementId, requirement, reason.trim());
  });
}

/** Authorized manual onboarding path (no payment gate): owner + step-up +
 *  reason, and an explicit waiver for each requirement it excuses. Onboarding
 *  entry and project creation both require every unmet payment/countersign
 *  requirement to carry its own waiver. */
export async function authorizeManualOnboarding(ctx: Ctx, engagementId: string, reason: string, waive: WaivableRequirement[]) {
  if (reason.trim().length < 5) throw invalid('Give the reason for skipping the payment gate.');
  checkWaive(waive);
  return tx(ctx.db, async (c) => {
    const m = await requireOwnerStepUp(ctx, c, 'onboarding.manual');
    const e = await one<{ stage: string; version: number; organization_id: string }>(c, `select stage, version, organization_id from ops.engagements where id=$1 and organization_id=$2 for update`, [engagementId, m.organizationId]);
    if (!e) throw notFound('engagement');
    await c.query(`update ops.engagements set payment_gate=false, manual_onboarding_reason=$2, manual_onboarding_by=$3 where id=$1`, [engagementId, reason, m.id]);
    // The engagement-level record of the decision (kept for history; NOT a
    // project-requirement waiver: see readiness.ts).
    await c.query(`insert into ops.approvals (organization_id, kind, subject_type, subject_id, subject_hash, status, requested_by, decided_by, decided_at, reason)
                   values ($1,'manual_onboarding','engagement',$2,$3,'approved',$4,$4,now(),$5)`, [m.organizationId, engagementId, String(e.version), m.id, reason]);
    const waivers = [];
    for (const r of waive) waivers.push(await recordWaiver(c, ctx, m, engagementId, r, reason.trim()));
    await audit(c, ctx, { action: 'onboarding.manual', subjectType: 'engagement', subjectId: engagementId, outcome: 'succeeded', metadata: { reason, waive } });
    return { ok: true, waivers };
  });
}

export async function startOnboarding(ctx: Ctx, engagementId: string) {
  return tx(ctx.db, async (c) => {
    const e = await one<{ client_id: string; stage: string; payment_gate: boolean; manual_onboarding_reason: string | null }>(c, `select client_id, stage, payment_gate, manual_onboarding_reason from ops.engagements where id=$1`, [engagementId]);
    if (!e) throw notFound('engagement');
    await assertClientAccess(ctx, c, e.client_id);
    if (e.stage !== 'onboarding') throw conflict('not_onboarding', 'Move the engagement to onboarding first.');
    const created = await ensureOnboarding(c, engagementId, e.payment_gate ? 'payment_verified' : 'manual_authorized', e.payment_gate ? {} : { reason: e.manual_onboarding_reason });
    return { created };
  });
}

export async function setOnboardingItem(ctx: Ctx, itemId: string, status: 'accepted' | 'waived' | 'returned' | 'submitted', note?: string) {
  return tx(ctx.db, async (c) => {
    const it = await one<{ checklist_id: string; client_id: string; engagement_id: string }>(c,
      `select i.checklist_id, ch.client_id, ch.engagement_id from ops.onboarding_items i join ops.onboarding_checklists ch on ch.id=i.checklist_id where i.id=$1`, [itemId]);
    if (!it) throw notFound('onboarding item');
    const m = await assertClientAccess(ctx, c, it.client_id);
    if (status === 'waived' && m.role === 'staff') throw invalid('Only an owner or manager can waive a requirement.');
    await c.query(`update ops.onboarding_items set status=$2, note=coalesce($3, note), updated_by=$4, updated_at=now() where id=$1`, [itemId, status, note ?? null, m.id]);
    const open = await one<{ n: number }>(c, `select count(*)::int n from ops.onboarding_items where checklist_id=$1 and required and status not in ('accepted','waived')`, [it.checklist_id]);
    await c.query(`update ops.onboarding_checklists set completed_at = case when $2 then coalesce(completed_at, now()) else null end where id=$1`, [it.checklist_id, open!.n === 0]);
    await audit(c, ctx, { action: 'onboarding.item', subjectType: 'onboarding_item', subjectId: itemId, outcome: 'succeeded', metadata: { status } });
    return { ok: true, checklistComplete: open!.n === 0 };
  });
}

export async function commercialFor(ctx: Ctx, engagementId: string) {
  const e = await one<{ client_id: string }>(ctx.db, `select client_id from ops.engagements where id=$1`, [engagementId]);
  if (!e) throw notFound('engagement');
  await assertClientAccess(ctx, ctx.db, e.client_id);
  const [proposals, agreements, installments, onboarding] = await Promise.all([
    many(ctx.db, `select * from ops.proposal_versions where engagement_id=$1 order by version desc`, [engagementId]),
    many(ctx.db, `select id, version, status, template_ref, template_version, parties, external_id, sent_at, client_signed_at, countersigned_at, content_hash, approved_hash from ops.agreement_versions where engagement_id=$1 order by version desc`, [engagementId]),
    many(ctx.db, `select i.*, s.merchant_account from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id where s.engagement_id=$1 order by i.sequence`, [engagementId]),
    many(ctx.db, `select i.*, ch.completed_at as checklist_completed_at, ch.basis from ops.onboarding_items i join ops.onboarding_checklists ch on ch.id=i.checklist_id where ch.engagement_id=$1 order by i.audience, i.key`, [engagementId]),
  ]);
  return { proposals, agreements, installments, onboarding, close: closeStatus(agreements as Array<{ status: string }>, installments as Array<{ sequence: number; status: string }>) };
}

/** Where the contract-to-cash handoff stands (D-03 option C: the client
 *  signs, is redirected to pay payment 1, then the owner countersigns). */
export type CloseStatus = 'not_sent' | 'awaiting_signature' | 'awaiting_payment' | 'paid' | 'countersigned';
export function closeStatus(agreements: Array<{ status: string }>, installments: Array<{ sequence: number; status: string }>): CloseStatus | null {
  const a = agreements.find((x) => !['cancelled', 'declined', 'expired'].includes(x.status));
  if (!a) return null;
  if (a.status === 'countersigned') return 'countersigned';
  if (a.status === 'client_signed') return installments.find((i) => i.sequence === 1)?.status === 'paid' ? 'paid' : 'awaiting_payment';
  if (a.status === 'sent' || a.status === 'ambiguous') return 'awaiting_signature';
  return 'not_sent';
}
