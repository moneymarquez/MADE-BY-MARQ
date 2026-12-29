import { randomUUID } from 'node:crypto';
import { namedFlagOn, type OpsConfig } from './config';
import { browserAuditClient, fixtureLie, liveLie, offLie, type LieFixtureState, type LieProviders } from './lie-providers';
import { hmacHex, safeEqual, sha256hex } from './crypto';
import { GOOGLE_SCOPES, googleCalendar, type CalendarCredentials } from './google';
import { liveGatewayFromEnv, routineGatewayFromEnv, type ModelGateway } from './model-gateway';
import { reviewerFromEnv, type ReviewerModel } from './growth-engine/reviewers';

// Provider adapters. Every external system sits behind one of these
// interfaces. `fixtureProviders()` is the default (OPS_PROVIDER_MODE=fixture):
// deterministic, in-memory, no network, with outage injection for tests.
// Real adapters are used only in sandbox/live mode AND when the matching
// OPS_FLAG_* is on; see ops/owner-tasks/README.md for the setup each needs.

export class ProviderError extends Error {
  provider: string;
  retryable: boolean;
  ambiguous: boolean;
  constructor(provider: string, retryable: boolean, message: string, ambiguous = false) {
    super(message);
    this.provider = provider;
    this.retryable = retryable;
    this.ambiguous = ambiguous;
  }
}

/** `from` overrides OPS_EMAIL_FROM for one message (project updates use the
 *  studio sender, issue #63); every other message leaves it unset. */
export interface EmailMessage { to: string; subject: string; text: string; idempotencyKey: string; replyTo?: string; from?: string }
export interface EmailProvider { readonly account: string; send(m: EmailMessage): Promise<{ messageId: string }> }

export interface ESignParty { role: string; name: string; email: string; /** Where DocuSeal sends this signer after they sign. */ completedRedirectUrl?: string }
/** A submission as the provider reports it now: each signer role's status
 *  (`completed`, `declined`, or anything else for not yet). */
export interface ESignSubmission { status: string; roles: Record<string, string> }
export interface ESignProvider {
  readonly account: string;
  createSubmission(i: { templateRef: string; parties: ESignParty[]; idempotencyKey: string }): Promise<{ externalId: string }>;
  /** Re-reads a submission from the provider, so a webhook is applied only
   *  when the provider itself confirms it (DEV-011). */
  getSubmission(externalId: string): Promise<ESignSubmission>;
  cancel(externalId: string): Promise<void>;
  /** Returns the parsed event if the webhook is authentic, else null. The
   *  shared secret arrives in the `x-mbm-webhook-secret` header or, when the
   *  provider plan can't add headers, as the last segment of the webhook URL
   *  (`pathSecret`). */
  verifyWebhook(rawBody: string, headers: Record<string, string | undefined>, pathSecret?: string): { id: string; type: string; submissionId: string; occurredAt: string } | null;
}

/** An embedded Checkout Session as the pay page needs it. The client secret
 *  is never stored: it is read from the provider each time it is needed. */
export interface CheckoutSession { checkoutRef: string; status: 'open' | 'complete' | 'expired'; clientSecret: string | null; expiresAt: Date }

export interface PaymentsProvider {
  readonly account: string;
  readonly livemode: boolean;
  /** Publishable key for the embedded checkout (pk_test_… / pk_live_…). */
  readonly publishableKey: string | null;
  /** Creates an embedded Checkout Session for one installment. Amount and
   *  currency always come from the stored schedule, never from a browser. */
  createCheckout(i: { installmentId: string; amountMinor: number; currency: string; description: string; idempotencyKey: string; returnUrl: string }): Promise<CheckoutSession>;
  getCheckout(checkoutRef: string): Promise<CheckoutSession>;
  /** Expires an open session so it can no longer be paid. */
  expireCheckout(checkoutRef: string): Promise<void>;
  verifyWebhook(rawBody: string, signatureHeader: string | undefined, nowSec?: number): StripeLikeEvent | null;
  /** Read-only list calls for reconciliation (DEV-013): charges and
   *  disputes created in [from, to). Never creates, refunds or changes. */
  listCharges(i: { from: Date; to: Date }): Promise<ProviderCharge[]>;
  listDisputes(i: { from: Date; to: Date }): Promise<ProviderDispute[]>;
}
/** A Stripe charge as reconciliation needs it (amounts in minor units). */
export interface ProviderCharge {
  id: string;
  paymentIntent: string | null;
  installmentId: string | null;
  amount: number;
  amountRefunded: number;
  currency: string;
  livemode: boolean;
  status: 'succeeded' | 'pending' | 'failed';
  created: number;
}
export interface ProviderDispute {
  id: string;
  charge: string;
  paymentIntent: string | null;
  amount: number;
  currency: string;
  livemode: boolean;
  /** Stripe dispute status: warning_* (inquiry), needs_response, under_review, won, lost. */
  status: string;
  created: number;
}
export interface StripeLikeEvent {
  id: string;
  type: string;
  livemode: boolean;
  account?: string;
  created: number;
  data: { object: {
    id: string; object?: string; amount_total?: number; amount?: number; currency?: string; metadata?: Record<string, string>; payment_intent?: string | null; status?: string;
    /** Checkout Session: `paid`, `unpaid` (async methods still processing) or `no_payment_required`. */
    payment_status?: string;
    /** Charge: cumulative refunded amount, and whether it is fully refunded. */
    amount_refunded?: number; refunded?: boolean;
    /** Refund and dispute: the charge they belong to. */
    charge?: string; reason?: string;
  } };
}

export type ConferenceStatus = 'none' | 'pending' | 'ready' | 'failed';

export interface CalendarEventChange {
  externalId: string;
  /** `cancelled` when the event was deleted or declined away. */
  status: 'confirmed' | 'tentative' | 'cancelled';
  startsAt: Date | null;
  endsAt: Date | null;
  conferenceUrl: string | null;
  conferenceStatus: ConferenceStatus;
}

/** Calendar authority (ADR-06). `organizer` is always the team member's
 *  membership id: each member's calendar is reached with that member's
 *  own consent. */
export interface CalendarProvider {
  readonly account: string;
  readonly kind: 'fixture' | 'google';
  /** Busy intervals on the organizer's calendar in [from, to). */
  busy(i: { organizer: string; from: Date; to: Date }): Promise<Array<{ start: Date; end: Date }>>;
  /** Creates the event (with a Meet link) under a deterministic id derived
   *  from idempotencyKey, so a retry can't create a second event. */
  reserve(i: { organizer: string; startsAt: Date; endsAt: Date; timezone: string; idempotencyKey: string; summary?: string; attendees?: string[] }): Promise<{ externalId: string; conferenceUrl: string | null; conferenceStatus: ConferenceStatus }>;
  /** True if any other busy event overlaps the given one (post-insert check). */
  overlaps(i: { organizer: string; externalId: string; startsAt: Date; endsAt: Date }): Promise<boolean>;
  get(i: { organizer: string; externalId: string }): Promise<CalendarEventChange | null>;
  cancel(externalId: string, organizer?: string): Promise<void>;
  /** Incremental changes since syncToken (null = start a full sync from
   *  now). `reset` means the token expired (410) and the caller must
   *  re-read from scratch. */
  changes(i: { organizer: string; syncToken: string | null }): Promise<{ events: CalendarEventChange[]; nextSyncToken: string | null; reset?: boolean }>;
  watch(i: { organizer: string; channelId: string; token: string; address: string }): Promise<{ resourceId: string; expiresAt: Date }>;
  stopWatch(i: { organizer: string; channelId: string; resourceId: string }): Promise<void>;
  /** OAuth consent for one team member. */
  authUrl(i: { state: string; codeChallenge: string; redirectUri: string; loginHint?: string }): string;
  exchangeCode(i: { code: string; codeVerifier: string; redirectUri: string }): Promise<{ refreshToken: string; email: string | null; scopes: string[] }>;
  revoke(refreshToken: string): Promise<void>;
}

/** One outbound WhatsApp message: an approved template, or free-form text
 *  (allowed only inside the 24-hour customer service window). */
export interface WhatsAppMessage {
  to: string;
  idempotencyKey: string;
  template?: { name: string; language: string; params: string[] };
  text?: string;
}
export interface WhatsAppTemplateInfo { name: string; language: string; status: string; category: string }

export interface MessagingProvider {
  readonly kind: 'meta' | 'fixture';
  /** The sending phone number id (webhooks for other numbers are ignored). */
  readonly account: string;
  send(m: WhatsAppMessage): Promise<{ messageId: string }>;
  /** True when X-Hub-Signature-256 is the app secret's HMAC of the raw body. */
  verifyWebhook(rawBody: string, signatureHeader: string | undefined): boolean;
  /** Template review status at Meta (needs the WhatsApp Business Account id). */
  templates(): Promise<WhatsAppTemplateInfo[]>;
}

export interface StorageProvider {
  put(key: string, body: Buffer, mime: string): Promise<{ key: string; sha256: string; size: number }>;
  get(key: string): Promise<{ body: Buffer; mime: string } | null>;
  /** Deletes an object. True when it is gone (already absent counts). */
  remove?(key: string): Promise<boolean>;
}

export interface Analyzer { analyze(answers: Record<string, string>): Promise<{ summary: string; signals: string[] }> }

export interface AgentModel {
  readonly model: string;
  complete(i: { sop: string; task: string; context: string }): Promise<{ output: string; costMinor: number; proposedActions: Array<{ type: string; target?: string }> }>;
}

export interface Providers {
  mode: 'fixture' | 'sandbox' | 'live';
  environment: 'fixture' | 'sandbox' | 'live';
  email: EmailProvider;
  esign: ESignProvider;
  payments: PaymentsProvider;
  calendar: CalendarProvider;
  whatsapp: MessagingProvider;
  storage: StorageProvider;
  analyzer: Analyzer;
  agentModel: AgentModel;
  /** Live model gateway (model-gateway.ts); set only when a live model is
   *  configured and switched on. Absent = the fixture agentModel. */
  modelGateway?: ModelGateway;
  /** Routine work's model (OPS_AGENT_MODEL_ROUTINE), else the main one. */
  routineModelGateway?: ModelGateway;
  /** Optional independent reviewer (xAI Grok, growth-engine/reviewers.ts). Absent unless its flag, key, model and prices are set. */
  secondReviewer?: ReviewerModel;
  /** LIE public-page research and domain lookups (lie-providers.ts). */
  lie: LieProviders;
}

// ── Stripe-compatible webhook signatures ────────────────────────────────
// Header: "t=<unix>,v1=<hex hmac_sha256(secret, `${t}.${raw}`)>"; 5 minute tolerance.
export function signStripeLike(secret: string, raw: string, t: number): string {
  return `t=${t},v1=${hmacHex(secret, `${t}.${raw}`)}`;
}

export function verifyStripeLike(secret: string, raw: string, header: string | undefined, nowSec = Math.floor(Date.now() / 1000), tolerance = 300): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=') as [string, string]));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || Math.abs(nowSec - t) > tolerance) return false;
  const sigs = header.split(',').filter((p) => p.startsWith('v1=')).map((p) => p.slice(3));
  const expected = hmacHex(secret, `${t}.${raw}`);
  return sigs.some((s) => safeEqual(s, expected));
}

// ── Fixtures ────────────────────────────────────────────────────────────
export interface FixtureState {
  outages: Set<string>;
  sentEmails: EmailMessage[];
  submissions: Map<string, { templateRef: string; parties: ESignParty[]; cancelled: boolean; roles: Record<string, string> }>;
  checkouts: Map<string, { installmentId: string; amountMinor: number; currency: string; returnUrl: string; status: 'open' | 'complete' | 'expired'; expiresAt: Date }>;
  reservations: Map<string, { organizer: string; startsAt: Date; endsAt: Date; cancelled: boolean; conferenceStatus: ConferenceStatus }>;
  /** Other events on each organizer's fixture calendar. */
  busy: Map<string, Array<{ start: Date; end: Date }>>;
  /** Next reserve() returns a pending Meet link (Google creates it asynchronously). */
  meetPending: boolean;
  /** Changes the next changes() call returns, per organizer. */
  calendarChanges: Map<string, CalendarEventChange[]>;
  watches: Map<string, { organizer: string; token: string; address: string; stopped: boolean }>;
  /** Refresh tokens revoked through revoke(). */
  revoked: string[];
  objects: Map<string, { body: Buffer; mime: string }>;
  whatsappSent: Array<WhatsAppMessage & { messageId: string }>;
  whatsappTemplates: WhatsAppTemplateInfo[];
  /** Stripe charges and disputes the fixture adapter lists (reconciliation). */
  charges: ProviderCharge[];
  disputes: ProviderDispute[];
  /** Next agent model outputs (FIFO); default is a deterministic draft. */
  agentScript: Array<{ output: string; costMinor: number; proposedActions?: Array<{ type: string; target?: string }> }>;
  /** Every request the fixture agent model received (tests inspect context). */
  agentRequests: Array<{ sop: string; task: string; context: string }>;
  /** When set, the next agent call waits for this promise (tests cancel mid-run). */
  agentHold: Promise<void> | null;
  lie: LieFixtureState;
}

export const FIXTURE_STRIPE_SECRET = 'whsec_fixture_only';
export const FIXTURE_DOCUSEAL_SECRET = 'docuseal_fixture_only';
export const FIXTURE_WHATSAPP_APP_SECRET = 'whatsapp_app_secret_fixture_only';
export const FIXTURE_WHATSAPP_PHONE_NUMBER_ID = 'fx_phone_number_id';

/** Meta's webhook signature: "sha256=" + hex HMAC-SHA256(app secret, raw body). */
export function signMetaWebhook(appSecret: string, raw: string): string {
  return `sha256=${hmacHex(appSecret, raw)}`;
}

export function verifyMetaSignature(appSecret: string | undefined, raw: string, header: string | undefined): boolean {
  if (!appSecret || !header || !header.startsWith('sha256=')) return false;
  return safeEqual(header.slice(7).toLowerCase(), hmacHex(appSecret, raw));
}
export const FIXTURE_STRIPE_ACCOUNT = 'acct_fixture_mbm';
export const FIXTURE_STRIPE_PUBLISHABLE_KEY = 'pk_test_fixture_mbm';

const inWindow = (createdSec: number, from: Date, to: Date) => createdSec * 1000 >= from.getTime() && createdSec * 1000 < to.getTime();

export function fixtureProviders(): Providers & { state: FixtureState } {
  const state: FixtureState = {
    outages: new Set(),
    sentEmails: [],
    submissions: new Map(),
    checkouts: new Map(),
    reservations: new Map(),
    busy: new Map(),
    meetPending: false,
    calendarChanges: new Map(),
    watches: new Map(),
    revoked: [],
    objects: new Map(),
    whatsappSent: [],
    whatsappTemplates: [],
    charges: [],
    disputes: [],
    agentScript: [],
    agentRequests: [],
    agentHold: null,
    lie: { pages: new Map(), domains: new Map(), fetched: [] },
  };
  const down = (p: string) => {
    if (state.outages.has(p)) throw new ProviderError(p, true, `${p} unavailable (fixture outage)`);
  };
  const fixtureSession = (ref: string): CheckoutSession => {
    const c = state.checkouts.get(ref)!;
    if (c.status === 'open' && c.expiresAt.getTime() <= Date.now()) c.status = 'expired';
    return { checkoutRef: ref, status: c.status, clientSecret: c.status === 'open' ? `${ref}_secret_fx` : null, expiresAt: c.expiresAt };
  };
  const idem = new Map<string, string>();
  const once = (key: string, make: () => string) => {
    if (!idem.has(key)) idem.set(key, make());
    return idem.get(key)!;
  };
  return {
    mode: 'fixture',
    environment: 'fixture',
    state,
    lie: fixtureLie(state.lie),
    email: {
      account: 'fixture-email',
      async send(m) {
        down('email');
        const id = once(`email:${m.idempotencyKey}`, () => {
          state.sentEmails.push(m);
          return `fx_msg_${randomUUID()}`;
        });
        return { messageId: id };
      },
    },
    esign: {
      account: 'fixture-docuseal',
      async createSubmission(i) {
        down('esign');
        const id = once(`esign:${i.idempotencyKey}`, () => {
          const ext = `fx_sub_${randomUUID()}`;
          state.submissions.set(ext, { templateRef: i.templateRef, parties: i.parties, cancelled: false, roles: Object.fromEntries(i.parties.map((p) => [p.role, 'pending'])) });
          return ext;
        });
        return { externalId: id };
      },
      async getSubmission(ext) {
        down('esign');
        const s = state.submissions.get(ext);
        if (!s) throw new ProviderError('esign', false, 'no such submission');
        return { status: s.cancelled ? 'archived' : Object.values(s.roles).every((r) => r === 'completed') ? 'completed' : 'pending', roles: { ...s.roles } };
      },
      async cancel(ext) {
        down('esign');
        const s = state.submissions.get(ext);
        if (s) s.cancelled = true;
      },
      verifyWebhook(raw, headers, pathSecret) {
        if (!webhookSecretMatches(FIXTURE_DOCUSEAL_SECRET, headers['x-mbm-webhook-secret'], pathSecret)) return null;
        return parseDocusealEvent(raw);
      },
    },
    payments: {
      account: FIXTURE_STRIPE_ACCOUNT,
      livemode: false,
      publishableKey: FIXTURE_STRIPE_PUBLISHABLE_KEY,
      async createCheckout(i) {
        down('payments');
        const ref = once(`pay:${i.idempotencyKey}`, () => {
          const r = `cs_test_fx_${randomUUID().replace(/-/g, '')}`;
          state.checkouts.set(r, { installmentId: i.installmentId, amountMinor: i.amountMinor, currency: i.currency, returnUrl: i.returnUrl, status: 'open', expiresAt: new Date(Date.now() + 24 * 3600_000) });
          return r;
        });
        return fixtureSession(ref);
      },
      async getCheckout(ref) {
        down('payments');
        if (!state.checkouts.has(ref)) throw new ProviderError('payments', false, 'no such checkout session');
        return fixtureSession(ref);
      },
      async expireCheckout(ref) {
        down('payments');
        const c = state.checkouts.get(ref);
        if (c && c.status === 'open') c.status = 'expired';
      },
      verifyWebhook(raw, header, nowSec) {
        if (!verifyStripeLike(FIXTURE_STRIPE_SECRET, raw, header, nowSec)) return null;
        try {
          return JSON.parse(raw) as StripeLikeEvent;
        } catch {
          return null;
        }
      },
      async listCharges({ from, to }) {
        down('payments');
        return state.charges.filter((c) => inWindow(c.created, from, to)).map((c) => ({ ...c }));
      },
      async listDisputes({ from, to }) {
        down('payments');
        return state.disputes.filter((d) => inWindow(d.created, from, to)).map((d) => ({ ...d }));
      },
    },
    calendar: {
      account: 'fixture-calendar',
      kind: 'fixture',
      async busy(i) {
        down('calendar');
        const own = [...state.reservations.values()].filter((r) => r.organizer === i.organizer && !r.cancelled).map((r) => ({ start: r.startsAt, end: r.endsAt }));
        return [...(state.busy.get(i.organizer) ?? []), ...own].filter((b) => b.end > i.from && b.start < i.to);
      },
      async reserve(i) {
        down('calendar');
        const id = once(`cal:${i.idempotencyKey}`, () => {
          const ext = `fx_evt_${randomUUID()}`;
          state.reservations.set(ext, { organizer: i.organizer, startsAt: i.startsAt, endsAt: i.endsAt, cancelled: false, conferenceStatus: state.meetPending ? 'pending' : 'ready' });
          return ext;
        });
        const r = state.reservations.get(id)!;
        return { externalId: id, conferenceUrl: r.conferenceStatus === 'ready' ? `https://meet.fixture.invalid/${id.slice(-8)}` : null, conferenceStatus: r.conferenceStatus };
      },
      async overlaps(i) {
        down('calendar');
        return (state.busy.get(i.organizer) ?? []).some((b) => b.start < i.endsAt && b.end > i.startsAt)
          || [...state.reservations.entries()].some(([id, r]) => id !== i.externalId && r.organizer === i.organizer && !r.cancelled && r.startsAt < i.endsAt && r.endsAt > i.startsAt);
      },
      async get(i) {
        down('calendar');
        const r = state.reservations.get(i.externalId);
        if (!r) return null;
        return { externalId: i.externalId, status: r.cancelled ? 'cancelled' : 'confirmed', startsAt: r.startsAt, endsAt: r.endsAt, conferenceStatus: r.conferenceStatus, conferenceUrl: r.conferenceStatus === 'ready' ? `https://meet.fixture.invalid/${i.externalId.slice(-8)}` : null };
      },
      async cancel(ext) {
        down('calendar');
        const r = state.reservations.get(ext);
        if (r) r.cancelled = true;
      },
      async changes(i) {
        down('calendar');
        const events = state.calendarChanges.get(i.organizer) ?? [];
        state.calendarChanges.delete(i.organizer);
        return { events, nextSyncToken: `fx_sync_${randomUUID()}` };
      },
      async watch(i) {
        down('calendar');
        state.watches.set(i.channelId, { organizer: i.organizer, token: i.token, address: i.address, stopped: false });
        return { resourceId: `fx_res_${i.channelId.slice(0, 8)}`, expiresAt: new Date(Date.now() + 7 * 86_400_000) };
      },
      async stopWatch(i) {
        const w = state.watches.get(i.channelId);
        if (w) w.stopped = true;
      },
      authUrl(i) {
        return `https://accounts.fixture.invalid/o/oauth2/auth?state=${encodeURIComponent(i.state)}&code_challenge=${i.codeChallenge}&redirect_uri=${encodeURIComponent(i.redirectUri)}`;
      },
      async exchangeCode(i) {
        down('calendar');
        if (i.code === 'denied-scopes') return { refreshToken: 'fx-refresh-limited', email: 'organizer@fixture.invalid', scopes: ['openid', 'email'] };
        return { refreshToken: `fx-refresh-${i.code}`, email: 'organizer@fixture.invalid', scopes: [...GOOGLE_SCOPES] };
      },
      async revoke(token) {
        state.revoked.push(token);
      },
    },
    whatsapp: {
      kind: 'fixture',
      account: FIXTURE_WHATSAPP_PHONE_NUMBER_ID,
      async send(m) {
        down('whatsapp');
        const id = once(`wa:${m.idempotencyKey}`, () => {
          const messageId = `wamid.fx_${randomUUID().replace(/-/g, '')}`;
          state.whatsappSent.push({ ...m, messageId });
          return messageId;
        });
        return { messageId: id };
      },
      verifyWebhook(raw, header) {
        return verifyMetaSignature(FIXTURE_WHATSAPP_APP_SECRET, raw, header);
      },
      async templates() {
        down('whatsapp');
        return state.whatsappTemplates.map((t) => ({ ...t }));
      },
    },
    storage: {
      async put(key, body, mime) {
        down('storage');
        state.objects.set(key, { body, mime });
        return { key, sha256: sha256hex(body), size: body.length };
      },
      async get(key) {
        down('storage');
        return state.objects.get(key) ?? null;
      },
      async remove(key) {
        down('storage');
        state.objects.delete(key);
        return true;
      },
    },
    analyzer: {
      async analyze(answers) {
        down('analyzer');
        const keys = Object.keys(answers).sort();
        return { summary: `Fixture analysis of ${keys.length} answers.`, signals: keys.slice(0, 3) };
      },
    },
    agentModel: {
      model: 'fixture-model-v1',
      async complete(i) {
        down('agent');
        state.agentRequests.push({ sop: i.sop, task: i.task, context: i.context });
        if (state.agentHold) { const hold = state.agentHold; state.agentHold = null; await hold; }
        const next = state.agentScript.shift();
        if (next) return { output: next.output, costMinor: next.costMinor, proposedActions: next.proposedActions ?? [] };
        return { output: `DRAFT\nTask: ${i.task.slice(0, 120)}\nEvidence: fixture`, costMinor: 5, proposedActions: [] };
      },
    },
  };
}

export function parseDocusealEvent(raw: string): { id: string; type: string; submissionId: string; occurredAt: string } | null {
  try {
    const o = JSON.parse(raw) as { event_type?: string; timestamp?: string; data?: { id?: number | string; submission_id?: number | string; submission?: { id?: number | string } } };
    const sub = o.data?.submission_id ?? o.data?.submission?.id ?? o.data?.id;
    if (!o.event_type || sub === undefined || !o.timestamp) return null;
    // DocuSeal has no event id; (type, submission, timestamp) identifies one delivery.
    return { id: `${o.event_type}:${sub}:${o.timestamp}`, type: o.event_type, submissionId: String(sub), occurredAt: o.timestamp };
  } catch {
    return null;
  }
}

/** The shared webhook secret, from the custom header or the URL's last
 *  segment. Compared in constant time; either one must match. */
function webhookSecretMatches(secret: string, header: string | undefined, pathSecret: string | undefined): boolean {
  return Boolean((header && safeEqual(header, secret)) || (pathSecret && safeEqual(pathSecret, secret)));
}

/** GET /submissions/{id}: the submission status and each submitter's status
 *  by role. A submitter with `completed_at` counts as completed. */
export function parseDocusealSubmission(body: unknown): ESignSubmission {
  const o = (body ?? {}) as { status?: string; submitters?: Array<{ role?: string; status?: string; completed_at?: string | null; declined_at?: string | null }> };
  const roles: Record<string, string> = {};
  for (const sub of o.submitters ?? []) {
    if (!sub.role) continue;
    roles[sub.role] = sub.completed_at ? 'completed' : sub.declined_at ? 'declined' : (sub.status ?? 'pending');
  }
  return { status: o.status ?? 'pending', roles };
}

// ── Real adapters (sandbox/live only) ───────────────────────────────────
// Evidence label: UNVERIFIED against live services in this PR. They are
// exercised only after the owner completes the matching owner task.

function resendEmail(cfg: OpsConfig, fetchImpl: typeof fetch): EmailProvider {
  return {
    account: `resend:${cfg.email.from ?? 'unset'}`,
    async send(m) {
      if (cfg.providerMode === 'sandbox' && !cfg.email.allowedRecipients.includes(m.to.toLowerCase())) {
        throw new ProviderError('email', false, 'recipient not in OPS_EMAIL_ALLOWED_RECIPIENTS (sandbox)');
      }
      let res: Response;
      try {
        res = await fetchImpl('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${cfg.email.resendApiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': m.idempotencyKey },
          body: JSON.stringify({ from: m.from ?? cfg.email.from, to: [m.to], subject: m.subject, text: m.text, reply_to: m.replyTo ?? cfg.email.replyTo }),
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        throw new ProviderError('email', true, 'email provider unreachable', true);
      }
      if (res.status >= 500 || res.status === 429) throw new ProviderError('email', true, `email provider ${res.status}`);
      if (!res.ok) throw new ProviderError('email', false, `email rejected ${res.status}`);
      const d = (await res.json()) as { id: string };
      return { messageId: d.id };
    },
  };
}

function docuseal(cfg: OpsConfig, fetchImpl: typeof fetch): ESignProvider {
  const base = (cfg.docuseal.apiUrl ?? 'https://api.docuseal.com').replace(/\/+$/, '');
  const headers = { 'X-Auth-Token': cfg.docuseal.apiKey ?? '', 'Content-Type': 'application/json' };
  return {
    account: cfg.docuseal.account ?? 'docuseal',
    async createSubmission(i) {
      let res: Response;
      try {
        res = await fetchImpl(`${base}/submissions`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            template_id: Number(i.templateRef),
            send_email: true,
            submitters: i.parties.map((p) => ({ role: p.role, name: p.name, email: p.email, external_id: i.idempotencyKey, ...(p.completedRedirectUrl ? { completed_redirect_url: p.completedRedirectUrl } : {}) })),
          }),
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        // The request may have reached DocuSeal: never auto-retry (ported
        // from ecodemarq agreements: timeout => ambiguous, owner reconciles).
        throw new ProviderError('esign', false, 'DocuSeal timed out — outcome unknown', true);
      }
      if (!res.ok) throw new ProviderError('esign', res.status >= 500, `DocuSeal ${res.status}`);
      const d = (await res.json()) as Array<{ submission_id: number }>;
      return { externalId: String(d[0]?.submission_id) };
    },
    async getSubmission(ext) {
      const res = await fetchImpl(`${base}/submissions/${encodeURIComponent(ext)}`, { headers, signal: AbortSignal.timeout(15_000) }).catch(() => null);
      if (!res) throw new ProviderError('esign', true, 'DocuSeal unreachable');
      if (!res.ok) throw new ProviderError('esign', res.status >= 500 || res.status === 429, `DocuSeal ${res.status}`);
      return parseDocusealSubmission(await res.json());
    },
    async cancel(ext) {
      const res = await fetchImpl(`${base}/submissions/${encodeURIComponent(ext)}`, { method: 'DELETE', headers }).catch(() => null);
      if (!res || !res.ok) throw new ProviderError('esign', true, 'DocuSeal cancel failed');
    },
    verifyWebhook(raw, h, pathSecret) {
      if (!cfg.docuseal.webhookSecret || !webhookSecretMatches(cfg.docuseal.webhookSecret, h['x-mbm-webhook-secret'], pathSecret)) return null;
      return parseDocusealEvent(raw);
    },
  };
}

function stripe(cfg: OpsConfig, fetchImpl: typeof fetch): PaymentsProvider {
  const headers = (extra: Record<string, string> = {}) => ({ Authorization: `Bearer ${cfg.stripe.secretKey}`, ...extra });
  const call = async (url: string, init: RequestInit): Promise<Response> => {
    try {
      return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new ProviderError('payments', true, 'Stripe unreachable (idempotent retry is safe)');
    }
  };
  type Raw = { id: string; status: string | null; client_secret?: string | null; expires_at: number };
  const toSession = (d: Raw): CheckoutSession => ({
    checkoutRef: d.id,
    status: d.status === 'complete' ? 'complete' : d.status === 'expired' ? 'expired' : 'open',
    clientSecret: d.status === 'open' ? d.client_secret ?? null : null,
    expiresAt: new Date(d.expires_at * 1000),
  });
  const base = 'https://api.stripe.com/v1/checkout/sessions';
  return {
    account: cfg.stripe.accountId ?? 'unset',
    livemode: cfg.stripe.mode === 'live',
    publishableKey: cfg.stripe.publishableKey ?? null,
    async createCheckout(i) {
      // Embedded checkout on the website's pay page. The return URL only
      // shows "confirming": the signed webhook is what marks a payment.
      const body = new URLSearchParams({
        mode: 'payment',
        ui_mode: 'embedded_page',
        return_url: i.returnUrl,
        'line_items[0][price_data][currency]': i.currency,
        'line_items[0][price_data][unit_amount]': String(i.amountMinor),
        'line_items[0][price_data][product_data][name]': i.description,
        'line_items[0][quantity]': '1',
        'metadata[installment_id]': i.installmentId,
        'payment_intent_data[metadata][installment_id]': i.installmentId,
        client_reference_id: i.installmentId,
      });
      const res = await call(base, { method: 'POST', headers: headers({ 'Idempotency-Key': i.idempotencyKey, 'Content-Type': 'application/x-www-form-urlencoded' }), body });
      if (!res.ok) throw new ProviderError('payments', res.status >= 500 || res.status === 429, `Stripe ${res.status}`);
      return toSession((await res.json()) as Raw);
    },
    async getCheckout(ref) {
      const res = await call(`${base}/${encodeURIComponent(ref)}`, { method: 'GET', headers: headers() });
      if (!res.ok) throw new ProviderError('payments', res.status >= 500 || res.status === 429, `Stripe ${res.status}`);
      return toSession((await res.json()) as Raw);
    },
    async expireCheckout(ref) {
      const res = await call(`${base}/${encodeURIComponent(ref)}/expire`, { method: 'POST', headers: headers({ 'Idempotency-Key': `expire:${ref}`, 'Content-Type': 'application/x-www-form-urlencoded' }), body: '' });
      // 400 here means the session is no longer open (already complete or expired).
      if (!res.ok && res.status !== 400) throw new ProviderError('payments', res.status >= 500 || res.status === 429, `Stripe ${res.status}`);
    },
    verifyWebhook(raw, header, nowSec) {
      if (!cfg.stripe.webhookSecret || !verifyStripeLike(cfg.stripe.webhookSecret, raw, header, nowSec)) return null;
      try {
        return JSON.parse(raw) as StripeLikeEvent;
      } catch {
        return null;
      }
    },
    async listCharges(w) {
      type RawCharge = { id: string; payment_intent: string | null; metadata?: Record<string, string>; amount: number; amount_refunded: number; currency: string; livemode: boolean; status: string; created: number };
      const rows = await listAll<RawCharge>('https://api.stripe.com/v1/charges', w);
      return rows.map((c) => ({ id: c.id, paymentIntent: c.payment_intent ?? null, installmentId: c.metadata?.installment_id ?? null, amount: c.amount, amountRefunded: c.amount_refunded, currency: c.currency, livemode: c.livemode,
        status: c.status === 'succeeded' ? 'succeeded' : c.status === 'pending' ? 'pending' : 'failed', created: c.created }));
    },
    async listDisputes(w) {
      type RawDispute = { id: string; charge: string; payment_intent: string | null; amount: number; currency: string; livemode: boolean; status: string; created: number };
      const rows = await listAll<RawDispute>('https://api.stripe.com/v1/disputes', w);
      return rows.map((d) => ({ id: d.id, charge: d.charge, paymentIntent: d.payment_intent ?? null, amount: d.amount, currency: d.currency, livemode: d.livemode, status: d.status, created: d.created }));
    },
  };
  /** GET-only pagination over a Stripe list endpoint (created in [from, to)). */
  async function listAll<T extends { id: string }>(url: string, w: { from: Date; to: Date }): Promise<T[]> {
    const out: T[] = [];
    let after: string | undefined;
    for (let page = 0; page < 100; page++) {
      const q = new URLSearchParams({ limit: '100', 'created[gte]': String(Math.floor(w.from.getTime() / 1000)), 'created[lt]': String(Math.floor(w.to.getTime() / 1000)) });
      if (after) q.set('starting_after', after);
      const res = await call(`${url}?${q}`, { method: 'GET', headers: headers() });
      if (!res.ok) throw new ProviderError('payments', res.status >= 500 || res.status === 429, `Stripe ${res.status}`);
      const body = (await res.json()) as { data: T[]; has_more: boolean };
      out.push(...body.data);
      if (!body.has_more || !body.data.length) return out;
      after = body.data[body.data.length - 1].id;
    }
    throw new ProviderError('payments', false, 'Stripe list too long for one reconciliation window; use a shorter period');
  }
}

/** WhatsApp through the Meta Cloud API (Graph API). Error handling:
 *  - a timeout or network error may have sent the message, and Meta takes
 *    no idempotency key, so it is never retried automatically (ambiguous);
 *    the owner checks the thread before retrying by hand;
 *  - 429 and Meta's throughput codes were refused before sending: retry;
 *  - everything else (including 5xx) is final, again so that a message is
 *    never sent twice. */
export function metaWhatsApp(cfg: OpsConfig, fetchImpl: typeof fetch): MessagingProvider {
  const wa = cfg.whatsapp;
  const graph = `https://graph.facebook.com/${wa.graphVersion}`;
  const auth = { Authorization: `Bearer ${wa.token ?? ''}` };
  const RATE_LIMIT_CODES = new Set([4, 80007, 130429, 131056]);
  return {
    kind: 'meta',
    account: wa.phoneNumberId ?? 'unset',
    async send(m) {
      if (cfg.providerMode === 'sandbox' && !wa.allowedRecipients.includes(m.to)) {
        throw new ProviderError('whatsapp', false, 'recipient not in OPS_WHATSAPP_ALLOWED_RECIPIENTS (sandbox)');
      }
      const body: Record<string, unknown> = { messaging_product: 'whatsapp', recipient_type: 'individual', to: m.to.replace(/^\+/, '') };
      if (m.template) {
        body.type = 'template';
        body.template = {
          name: m.template.name,
          language: { code: m.template.language },
          ...(m.template.params.length ? { components: [{ type: 'body', parameters: m.template.params.map((text) => ({ type: 'text', text })) }] } : {}),
        };
      } else if (m.text) {
        body.type = 'text';
        body.text = { preview_url: false, body: m.text };
      } else {
        throw new ProviderError('whatsapp', false, 'empty message');
      }
      let res: Response;
      try {
        res = await fetchImpl(`${graph}/${encodeURIComponent(wa.phoneNumberId ?? '')}/messages`, {
          method: 'POST',
          headers: { ...auth, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        throw new ProviderError('whatsapp', false, 'WhatsApp timed out: the message may have been sent. Check the thread before retrying.', true);
      }
      const d = (await res.json().catch(() => ({}))) as { messages?: Array<{ id?: string }>; error?: { code?: number; message?: string } };
      if (!res.ok) {
        const code = d.error?.code;
        const retryable = res.status === 429 || (code !== undefined && RATE_LIMIT_CODES.has(code));
        throw new ProviderError('whatsapp', retryable, `WhatsApp ${res.status}${code ? ` (code ${code})` : ''}`);
      }
      const id = d.messages?.[0]?.id;
      if (!id) throw new ProviderError('whatsapp', false, 'WhatsApp accepted the request but returned no message id', true);
      return { messageId: id };
    },
    verifyWebhook(raw, header) {
      return verifyMetaSignature(wa.appSecret, raw, header);
    },
    async templates() {
      if (!wa.businessAccountId) throw new ProviderError('whatsapp', false, 'OPS_WHATSAPP_BUSINESS_ACCOUNT_ID is not set');
      const out: WhatsAppTemplateInfo[] = [];
      let url: string | undefined = `${graph}/${encodeURIComponent(wa.businessAccountId)}/message_templates?fields=name,language,status,category&limit=100`;
      for (let page = 0; url && page < 20; page++) {
        let res: Response;
        try {
          res = await fetchImpl(url, { method: 'GET', headers: auth, signal: AbortSignal.timeout(15_000) });
        } catch {
          throw new ProviderError('whatsapp', true, 'WhatsApp unreachable');
        }
        if (!res.ok) throw new ProviderError('whatsapp', res.status >= 500 || res.status === 429, `WhatsApp templates ${res.status}`);
        const d = (await res.json()) as { data?: Array<{ name: string; language: string; status: string; category: string }>; paging?: { next?: string } };
        for (const t of d.data ?? []) out.push({ name: t.name, language: t.language, status: String(t.status).toLowerCase(), category: String(t.category).toLowerCase() });
        const next = d.paging?.next;
        // Only follow Meta's own pagination links.
        url = next && next.startsWith(`${graph}/`) ? next : undefined;
      }
      return out;
    },
  };
}

/** Private object storage in the ops Supabase project (UNVERIFIED against a
 *  live bucket; covered by tests/ops/storage.test.ts with a stubbed fetch).
 *  The bucket must be private: objects are only ever read server-side and
 *  streamed to an authorized principal, never exposed by public URL. */
export function supabaseStorage(cfg: OpsConfig, fetchImpl: typeof fetch): StorageProvider {
  const base = `${cfg.storage.supabaseUrl}/storage/v1/object/${encodeURIComponent(cfg.storage.bucket!)}`;
  const auth = { Authorization: `Bearer ${cfg.storage.serviceRoleKey}`, apikey: cfg.storage.serviceRoleKey! };
  const path = (key: string) => key.split('/').map(encodeURIComponent).join('/');
  const call = async (url: string, init: RequestInit) => {
    try {
      return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new ProviderError('storage', true, 'storage unreachable', true);
    }
  };
  return {
    async put(key, body, mime) {
      const res = await call(`${base}/${path(key)}`, { method: 'POST', headers: { ...auth, 'Content-Type': mime, 'x-upsert': 'false', 'cache-control': 'no-store' }, body: new Uint8Array(body) });
      // 409 = this exact key already exists: keys are content-addressed per version, so a retry is a success.
      if (res.status === 409 || res.ok) return { key, sha256: sha256hex(body), size: body.length };
      if (res.status >= 500 || res.status === 429) throw new ProviderError('storage', true, `storage ${res.status}`);
      throw new ProviderError('storage', false, `storage rejected ${res.status}`);
    },
    async get(key) {
      const res = await call(`${base}/${path(key)}`, { method: 'GET', headers: auth });
      if (res.status === 404 || res.status === 400) return null;
      if (!res.ok) throw new ProviderError('storage', true, `storage ${res.status}`);
      return { body: Buffer.from(await res.arrayBuffer()), mime: res.headers.get('content-type') ?? 'application/octet-stream' };
    },
    async remove(key) {
      // Supabase Storage: DELETE /object/{bucket} with the list of paths.
      const res = await call(base, { method: 'DELETE', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: [key] }) });
      if (res.ok || res.status === 404) return true;
      if (res.status >= 500 || res.status === 429) throw new ProviderError('storage', true, `storage ${res.status}`);
      throw new ProviderError('storage', false, `storage rejected ${res.status}`);
    },
  };
}

/** `calendarCreds` reads each member's sealed Google token (see
 *  scheduling.ts); without it Google Calendar stays on the fixture. */
export function buildProviders(cfg: OpsConfig, fetchImpl: typeof fetch = globalThis.fetch, calendarCreds?: CalendarCredentials): Providers {
  const fx = fixtureProviders();
  // Storage follows OPS_STORAGE_MODE in every provider mode: files must
  // survive restarts wherever real people use the app.
  if (cfg.storage.mode === 'supabase') fx.storage = supabaseStorage(cfg, fetchImpl);
  if (cfg.providerMode === 'fixture') {
    // The AI-only switch (OPS_AI_MODE=live): real model calls while every
    // other provider stays fixture. Never in the test environment.
    if (cfg.environment !== 'test') {
      fx.modelGateway = liveGatewayFromEnv(process.env, 'fixture', fetchImpl) ?? undefined;
      fx.routineModelGateway = routineGatewayFromEnv(process.env, 'fixture', fetchImpl) ?? undefined;
    }
    return fx;
  }
  const env = cfg.providerMode;
  return {
    ...fx,
    mode: env,
    environment: env,
    email: cfg.flags.email && cfg.email.resendApiKey ? resendEmail(cfg, fetchImpl) : fx.email,
    esign: cfg.docuseal.apiKey ? docuseal(cfg, fetchImpl) : fx.esign,
    payments: cfg.flags.payments && cfg.stripe.secretKey ? stripe(cfg, fetchImpl) : fx.payments,
    // Google is used once its OAuth client is configured, so members can
    // connect before OPS_FLAG_CALENDAR turns booking through it on.
    calendar: cfg.google.clientId && calendarCreds ? googleCalendar(cfg, calendarCreds, fetchImpl) : fx.calendar,
    // Always the real adapter outside fixture mode, even with the flag off:
    // the webhook must verify Meta's signature (never the fixture secret,
    // which is public) to record opt-outs, and the send gate checks the
    // flag before any send. Unconfigured, it verifies nothing and sends
    // nothing.
    whatsapp: metaWhatsApp(cfg, fetchImpl),
    // LIE: no request leaves unless OPS_FLAG_LIE_WEB_RESEARCH is on.
    lie: withBrowserAudit(cfg, namedFlagOn(cfg, 'OPS_FLAG_LIE_WEB_RESEARCH') ? liveLie(fetchImpl) : offLie(), fetchImpl),
    // Agent model: fixture unless OPS_FLAG_AGENT_LIVE_MODEL, a provider, a
    // model and its key are all configured (model-gateway.ts). Never in the
    // test environment, like every other live adapter.
    modelGateway: cfg.environment === 'test' ? undefined : liveGatewayFromEnv(process.env, env, fetchImpl) ?? undefined,
    // The cheaper model for routine work (lead research, outreach drafts).
    routineModelGateway: cfg.environment === 'test' ? undefined : routineGatewayFromEnv(process.env, env, fetchImpl) ?? undefined,
    secondReviewer: cfg.environment === 'test' ? undefined : reviewerFromEnv(process.env, env, fetchImpl),
  };
}

/** #76: the browser audit is offered only with OPS_FLAG_LIE_BROWSER_AUDIT on
 *  and OPS_BROWSER_AUDIT_URL set (a separate worker; never Chromium here). */
export function withBrowserAudit(cfg: Pick<OpsConfig, 'namedFlags'>, base: LieProviders, fetchImpl: typeof fetch, env: Record<string, string | undefined> = process.env): LieProviders {
  const url = env.OPS_BROWSER_AUDIT_URL?.trim();
  if (!namedFlagOn(cfg, 'OPS_FLAG_LIE_BROWSER_AUDIT') || !url) return base;
  return Object.assign(Object.create(base) as LieProviders, { browserAudit: browserAuditClient(url, env.OPS_BROWSER_AUDIT_TOKEN?.trim() || undefined, fetchImpl), browserAuditProvider: 'worker' });
}
