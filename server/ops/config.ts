// Configuration for the operations surface (the internal CRM).
//
// The ops surface is a SEPARATE process from the public website
// (server/main.ts). It is deployed as its own Dokploy application from the
// same image (`node dist-server/ops.js`) on its own origin, e.g.
// https://ops.madebymarquez.com. The public container never receives any
// OPS_* value, so a compromise of the public site cannot reach the CRM
// database or provider credentials.
//
// Zero-side-effect defaults (checkpoint A01): with no flags set, the ops
// process
//   - uses fixture providers for e-signature, payments, calendar, email,
//     storage and agent models (no network calls),
//   - has every outbound-capable feature flag OFF (outreach, payments,
//     email, calendar, agent actions, WhatsApp, appointment reminders), and
//   - refuses `live` provider mode unless the environment is production AND
//     an owner approval reference is configured.
// Every exact variable name below is listed in ops/owner-tasks/README.md.

export type OpsEnvironment = 'development' | 'test' | 'staging' | 'production';
export type ProviderMode = 'fixture' | 'sandbox' | 'live';
export type AuthMode = 'fixture' | 'supabase';

export interface OpsFlags {
  /** Outreach drafts may be queued for sending (still owner-approved). */
  outreach: boolean;
  /** Payment links / checkout creation and payment webhooks are processed. */
  payments: boolean;
  /** Email deliveries leave the outbox (otherwise they stay queued). */
  email: boolean;
  /** Calendar provider calls (booking links, reconciliation). */
  calendar: boolean;
  /** Agents may produce side-effecting actions (always approval-bound). */
  agentActions: boolean;
  /** WhatsApp sends leave the outbox (still owner-approved and gated by
   *  consent, the 24-hour window and recipient quiet hours). */
  whatsapp: boolean;
  /** The worker enqueues the daily Stripe ↔ ledger reconciliation job
   *  (read-only Stripe list calls). Off: reconciliation runs only when the
   *  owner starts it. */
  reconciliation: boolean;

  /** Appointment reminders (FG-065) are drafted from the fixed script at
   *  send time. Off: every due reminder is recorded skipped_flag_off. The
   *  channel's own flag (OPS_FLAG_EMAIL) must also be on. */
  reminders: boolean;
  /** D-15: the fixed reminder script is queued without a per-message owner
   *  approval. Off (the default): each reminder is a draft the owner
   *  approves, as in staging and for the first 20 real leads. */
  remindersAuto: boolean;
}

export interface OpsConfig {
  environment: OpsEnvironment;
  port: number;
  host: string;
  staticDir: string;
  databaseUrl: string;
  /** Exact origin the ops SPA is served from; state-changing requests must
   *  carry this Origin. */
  publicOrigin: string;
  /** Public website origin, used only to build links to public routes. */
  siteOrigin: string;
  auth: {
    mode: AuthMode;
    supabaseUrl?: string;
    supabaseAnonKey?: string;
    jwtSecret?: string;
    jwksUrl?: string;
    /** Fixture IdP signing secret (test/development only). */
    fixtureSecret?: string;
  };
  session: { idleMinutes: number; maxHours: number; stepUpMinutes: number };
  inviteTtlHours: number;
  questionnaireLinkTtlHours: number;
  providerMode: ProviderMode;
  liveApprovalRef?: string;
  flags: OpsFlags;
  /** Every OPS_FLAG_* variable by name, default off (the same `flag()`
   *  parsing). Module and connector rows name their switch here
   *  (automation_modules.feature_flag, integration_connectors.flag_name). */
  namedFlags: Record<string, boolean>;
  email: { from?: string; replyTo?: string; allowedRecipients: string[]; resendApiKey?: string;
    /** Sender for project status updates (issue #63); falls back to `from`. */
    studioFrom?: string; studioReplyTo?: string };
  stripe: { secretKey?: string; webhookSecret?: string; accountId?: string; publishableKey?: string; mode: 'test' | 'live' };
  /** Pay links (issue #14): the website's server brokers /api/pay/* here
   *  with this bearer secret and its own origin (siteOrigin) as
   *  X-Embed-Origin. Unset = the pay API answers 404. */
  pay: {
    brokerSecret?: string;
    linkTtlDays: number;
    /** OPS_PAYMENTS_PAUSE: the owner's stop switch. No new pay links and no
     *  checkout is handed out, but Stripe webhooks are still verified and
     *  applied, so payments already made are never lost or backed up. */
    paused: boolean;
  };
  /** Google Calendar + Meet (issue #20, D-09). Each team member connects
   *  their own Google account by OAuth consent. All three or none. */
  google: { clientId?: string; clientSecret?: string; tokenKey?: Buffer };
  /** Availability rules for offered times (ADR-06). */
  scheduling: SchedulingRules;
  /** Quiz intake (issue #19, D-17): the website's server brokers its
   *  /api/intake here with this bearer secret and siteOrigin as
   *  X-Embed-Origin. Leads land in the organization with this slug.
   *  Unset = POST /api/intake/quiz answers 404. */
  intake: { brokerSecret?: string; orgSlug?: string };
  /** pauseSends (OPS_DOCUSEAL_PAUSE_SENDS): approved agreements are not
   *  sent; the send job stops and can be replayed after resuming. */
  docuseal: { apiUrl?: string; apiKey?: string; webhookSecret?: string; account?: string; pauseSends: boolean };
  /** WhatsApp through the Meta Cloud API (issue #21, ADR-07). The webhook
   *  (signed with the app secret) is live whenever appSecret is set, so an
   *  opt-out is recorded even while sending is off. */
  whatsapp: {
    token?: string;
    phoneNumberId?: string;
    businessAccountId?: string;
    appSecret?: string;
    verifyToken?: string;
    graphVersion: string;
    /** Sandbox only: the synthetic numbers (E.164) a send may go to. */
    allowedRecipients: string[];
  };
  storage: { mode: 'fixture' | 'supabase'; bucket?: string; serviceRoleKey?: string; supabaseUrl?: string };
  /** Run the outbox worker inside the API process (small deployments). */
  embeddedWorker: boolean;
  version: string;
}

export class OpsConfigError extends Error {}

type RawEnv = Record<string, string | undefined>;

/** Longest bookable call (owner decision on #35: up to 2 hours). */
export const MAX_MEETING_MINUTES = 120;

export interface SchedulingRules {
  /** IANA zone the working hours are in. */
  timezone: string;
  /** Minutes after midnight, local. */
  dayStart: number;
  dayEnd: number;
  /** ISO weekdays, 1 = Monday … 7 = Sunday. */
  days: number[];
  noticeHours: number;
  bufferMinutes: number;
  /** Default call length; an offer can ask for 15–120 minutes. */
  meetingMinutes: number;
  /** Booked calls on one day (per host) that make it a "busy day". */
  busyDayCalls: number;
  horizonDays: number;
  holdHours: number;
}

function hhmm(v: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(v);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

function parseScheduling(raw: RawEnv, problems: string[]): SchedulingRules {
  const timezone = opt(raw, 'OPS_SCHEDULE_TIMEZONE') ?? 'America/Denver';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
  } catch {
    problems.push('OPS_SCHEDULE_TIMEZONE must be an IANA zone, e.g. America/Denver');
  }
  const [from, to] = (opt(raw, 'OPS_SCHEDULE_HOURS') ?? '09:00-17:00').split('-');
  const dayStart = hhmm(from ?? '');
  const dayEnd = hhmm(to ?? '');
  if (dayStart === null || dayEnd === null || dayEnd <= dayStart) problems.push('OPS_SCHEDULE_HOURS must look like 09:00-17:00');
  const daysRaw = opt(raw, 'OPS_SCHEDULE_DAYS') ?? '1-5';
  const days = new Set<number>();
  for (const part of daysRaw.split(',')) {
    const [a, b] = part.split('-').map((x) => Number(x.trim()));
    if (!Number.isInteger(a) || a < 1 || a > 7 || (b !== undefined && (!Number.isInteger(b) || b < a || b > 7))) {
      problems.push('OPS_SCHEDULE_DAYS must look like 1-5 or 1,3,5 (1 = Monday)');
      break;
    }
    for (let d = a; d <= (b ?? a); d++) days.add(d);
  }
  return {
    timezone,
    dayStart: dayStart ?? 540,
    dayEnd: dayEnd ?? 1020,
    days: [...days].sort(),
    noticeHours: int(raw, 'OPS_SCHEDULE_NOTICE_HOURS', 24, problems, 0, 24 * 14),
    bufferMinutes: int(raw, 'OPS_SCHEDULE_BUFFER_MINUTES', 15, problems, 0, 240),
    meetingMinutes: int(raw, 'OPS_SCHEDULE_MEETING_MINUTES', 60, problems, 15, MAX_MEETING_MINUTES),
    busyDayCalls: int(raw, 'OPS_SCHEDULE_BUSY_DAY_CALLS', 3, problems, 1, 20),
    horizonDays: int(raw, 'OPS_SCHEDULE_HORIZON_DAYS', 14, problems, 1, 60),
    holdHours: int(raw, 'OPS_SCHEDULE_HOLD_HOURS', 24, problems, 1, 24 * 7),
  };
}

function opt(raw: RawEnv, name: string): string | undefined {
  const v = raw[name]?.trim();
  return v ? v : undefined;
}

/** Is a named OPS_FLAG_* switch on? Unknown or unset names are off. */
export function namedFlagOn(cfg: Pick<OpsConfig, 'namedFlags'>, name: string | null | undefined): boolean {
  return !!name && cfg.namedFlags?.[name] === true;
}

function flag(raw: RawEnv, name: string): boolean {
  return ['1', 'true', 'on', 'yes'].includes((opt(raw, name) ?? '').toLowerCase());
}

function int(raw: RawEnv, name: string, def: number, problems: string[], min = 1, max = 1_000_000): number {
  const v = opt(raw, name);
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) {
    problems.push(`${name} must be an integer between ${min} and ${max}`);
    return def;
  }
  return n;
}

function origin(raw: RawEnv, name: string, problems: string[], def?: string): string {
  const v = opt(raw, name) ?? def;
  if (!v) {
    problems.push(`${name} is required (e.g. https://ops.madebymarquez.com)`);
    return '';
  }
  try {
    const u = new URL(v);
    if (u.origin !== v.replace(/\/+$/, '')) throw new Error('not an origin');
    return u.origin;
  } catch {
    problems.push(`${name} must be a bare origin like https://ops.madebymarquez.com`);
    return '';
  }
}

export const FLAG_ENV = {
  outreach: 'OPS_FLAG_OUTREACH',
  payments: 'OPS_FLAG_PAYMENTS',
  email: 'OPS_FLAG_EMAIL',
  calendar: 'OPS_FLAG_CALENDAR',
  agentActions: 'OPS_FLAG_AGENT_ACTIONS',
  whatsapp: 'OPS_FLAG_WHATSAPP',
  reconciliation: 'OPS_FLAG_RECONCILIATION',
  reminders: 'OPS_FLAG_REMINDERS',
  remindersAuto: 'OPS_FLAG_REMINDERS_AUTO',
} as const satisfies Record<keyof OpsFlags, string>;

export function loadOpsConfig(raw: RawEnv = process.env): OpsConfig {
  const problems: string[] = [];

  const environment = (opt(raw, 'OPS_ENVIRONMENT') ?? '') as OpsEnvironment;
  if (!['development', 'test', 'staging', 'production'].includes(environment)) {
    problems.push('OPS_ENVIRONMENT must be development, test, staging or production');
  }
  const hosted = environment === 'staging' || environment === 'production';

  const databaseUrl = opt(raw, 'OPS_DATABASE_URL') ?? '';
  if (!databaseUrl) problems.push('OPS_DATABASE_URL is required (a dedicated Postgres database for this environment)');

  const authMode = (opt(raw, 'OPS_AUTH_MODE') ?? (hosted ? 'supabase' : 'fixture')) as AuthMode;
  if (authMode !== 'fixture' && authMode !== 'supabase') problems.push('OPS_AUTH_MODE must be fixture or supabase');
  if (authMode === 'fixture' && hosted) problems.push('OPS_AUTH_MODE=fixture is refused on staging and production');
  const auth: OpsConfig['auth'] = { mode: authMode };
  if (authMode === 'supabase') {
    auth.supabaseUrl = opt(raw, 'OPS_SUPABASE_URL')?.replace(/\/+$/, '');
    auth.supabaseAnonKey = opt(raw, 'OPS_SUPABASE_ANON_KEY');
    auth.jwtSecret = opt(raw, 'OPS_SUPABASE_JWT_SECRET');
    auth.jwksUrl = opt(raw, 'OPS_SUPABASE_JWKS_URL');
    if (!auth.supabaseUrl) problems.push('OPS_SUPABASE_URL is required when OPS_AUTH_MODE=supabase');
    if (!auth.supabaseAnonKey) problems.push('OPS_SUPABASE_ANON_KEY is required when OPS_AUTH_MODE=supabase');
    if (!auth.jwtSecret && !auth.jwksUrl) {
      problems.push('Set OPS_SUPABASE_JWKS_URL (asymmetric signing keys) or OPS_SUPABASE_JWT_SECRET (legacy HS256)');
    }
  } else {
    auth.fixtureSecret = opt(raw, 'OPS_FIXTURE_AUTH_SECRET') ?? 'fixture-only-secret-not-for-hosted-use';
  }

  const providerMode = (opt(raw, 'OPS_PROVIDER_MODE') ?? 'fixture') as ProviderMode;
  if (!['fixture', 'sandbox', 'live'].includes(providerMode)) problems.push('OPS_PROVIDER_MODE must be fixture, sandbox or live');
  const liveApprovalRef = opt(raw, 'OPS_LIVE_APPROVAL_REF');
  if (providerMode === 'live' && (environment !== 'production' || !liveApprovalRef)) {
    problems.push('OPS_PROVIDER_MODE=live requires OPS_ENVIRONMENT=production and OPS_LIVE_APPROVAL_REF (the owner approval record)');
  }
  if (providerMode === 'sandbox' && !hosted && environment !== 'development') {
    problems.push('OPS_PROVIDER_MODE=sandbox is only for development or an authorized staging environment');
  }

  // The AI-only switch: real model calls without making any other provider live.
  const aiMode = (opt(raw, 'OPS_AI_MODE') ?? 'off').toLowerCase();
  if (!['off', 'live'].includes(aiMode)) problems.push('OPS_AI_MODE must be off or live');

  const stripeMode = (opt(raw, 'OPS_STRIPE_MODE') ?? 'test') as 'test' | 'live';
  if (stripeMode !== 'test' && stripeMode !== 'live') problems.push('OPS_STRIPE_MODE must be test or live');
  if (stripeMode === 'live' && providerMode !== 'live') problems.push('OPS_STRIPE_MODE=live requires OPS_PROVIDER_MODE=live');
  const stripeKey = opt(raw, 'OPS_STRIPE_SECRET_KEY');
  if (stripeKey && stripeMode === 'test' && !/^(sk|rk)_test_/.test(stripeKey)) {
    problems.push('OPS_STRIPE_SECRET_KEY is not a test-mode key but OPS_STRIPE_MODE=test');
  }
  if (stripeKey && stripeMode === 'live' && !/^(sk|rk)_live_/.test(stripeKey)) {
    problems.push('OPS_STRIPE_SECRET_KEY is not a live-mode key but OPS_STRIPE_MODE=live');
  }

  const publishableKey = opt(raw, 'OPS_STRIPE_PUBLISHABLE_KEY');
  if (publishableKey && !publishableKey.startsWith(stripeMode === 'live' ? 'pk_live_' : 'pk_test_')) {
    problems.push(`OPS_STRIPE_PUBLISHABLE_KEY must be a ${stripeMode}-mode publishable key (${stripeMode === 'live' ? 'pk_live_' : 'pk_test_'}…)`);
  }
  const brokerSecret = opt(raw, 'OPS_PAY_BROKER_SECRET');
  const intakeSecret = opt(raw, 'OPS_INTAKE_BROKER_SECRET');
  const intakeOrg = opt(raw, 'OPS_INTAKE_ORG');
  if (intakeSecret && intakeSecret.length < 32) problems.push('OPS_INTAKE_BROKER_SECRET must be at least 32 characters');
  if (Boolean(intakeSecret) !== Boolean(intakeOrg)) problems.push('quiz intake needs both OPS_INTAKE_BROKER_SECRET and OPS_INTAKE_ORG (or neither)');
  if (intakeSecret && brokerSecret && intakeSecret === brokerSecret) problems.push('OPS_INTAKE_BROKER_SECRET must differ from OPS_PAY_BROKER_SECRET');
  if (brokerSecret && brokerSecret.length < 32) problems.push('OPS_PAY_BROKER_SECRET must be at least 32 characters');

  const googleVars = ['OPS_GOOGLE_CLIENT_ID', 'OPS_GOOGLE_CLIENT_SECRET', 'OPS_GOOGLE_TOKEN_KEY'];
  const googleSet = googleVars.filter((n) => opt(raw, n));
  if (googleSet.length && googleSet.length < googleVars.length) problems.push(`Google Calendar needs all of ${googleVars.join(', ')} (missing: ${googleVars.filter((n) => !googleSet.includes(n)).join(', ')})`);
  let googleTokenKey: Buffer | undefined;
  if (opt(raw, 'OPS_GOOGLE_TOKEN_KEY')) {
    googleTokenKey = Buffer.from(opt(raw, 'OPS_GOOGLE_TOKEN_KEY')!, 'base64');
    if (googleTokenKey.length !== 32) problems.push('OPS_GOOGLE_TOKEN_KEY must be 32 random bytes, base64-encoded (openssl rand -base64 32)');
  }
  const scheduling = parseScheduling(raw, problems);

  const storageMode = (opt(raw, 'OPS_STORAGE_MODE') ?? 'fixture') as 'fixture' | 'supabase';
  if (storageMode !== 'fixture' && storageMode !== 'supabase') problems.push('OPS_STORAGE_MODE must be fixture or supabase');
  if (storageMode === 'fixture' && environment === 'production') problems.push('OPS_STORAGE_MODE=fixture is refused on production');

  const flags: OpsFlags = {
    outreach: flag(raw, FLAG_ENV.outreach),
    payments: flag(raw, FLAG_ENV.payments),
    email: flag(raw, FLAG_ENV.email),
    calendar: flag(raw, FLAG_ENV.calendar),
    agentActions: flag(raw, FLAG_ENV.agentActions),
    whatsapp: flag(raw, FLAG_ENV.whatsapp),
    reconciliation: flag(raw, FLAG_ENV.reconciliation),
    reminders: flag(raw, FLAG_ENV.reminders),
    remindersAuto: flag(raw, FLAG_ENV.remindersAuto),
  };
  // D-15: in staging the owner approves every message, reminders included.
  if (flags.remindersAuto && environment === 'staging') problems.push('OPS_FLAG_REMINDERS_AUTO is refused on staging (D-15: the owner approves each message there)');
  const graphVersion = opt(raw, 'OPS_WHATSAPP_GRAPH_VERSION') ?? 'v23.0';
  if (!/^v\d{1,3}\.\d$/.test(graphVersion)) problems.push('OPS_WHATSAPP_GRAPH_VERSION must look like v23.0');
  const waRecipients = (opt(raw, 'OPS_WHATSAPP_ALLOWED_RECIPIENTS') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  if (waRecipients.some((x) => !/^\+[1-9][0-9]{7,14}$/.test(x))) problems.push('OPS_WHATSAPP_ALLOWED_RECIPIENTS must be E.164 numbers like +15555550100, comma separated');

  // Hosted sessions use the __Host- cookie prefix, which browsers only
  // accept over https; an http origin there would silently break sign-in.
  const pubRaw = opt(raw, 'OPS_PUBLIC_ORIGIN');
  if (hosted && pubRaw && !pubRaw.startsWith('https://')) problems.push('OPS_PUBLIC_ORIGIN must use https in staging and production');

  const cfg: OpsConfig = {
    environment,
    port: int(raw, 'OPS_PORT', 3100, problems, 0, 65535),
    host: opt(raw, 'OPS_HOST') ?? '0.0.0.0',
    staticDir: opt(raw, 'OPS_STATIC_DIR') ?? 'dist-ops',
    databaseUrl,
    publicOrigin: origin(raw, 'OPS_PUBLIC_ORIGIN', problems, hosted ? undefined : 'http://localhost:3100'),
    siteOrigin: origin(raw, 'OPS_SITE_ORIGIN', problems, 'https://madebymarquez.com'),
    auth,
    session: {
      // Sliding window (default 7 days) and absolute cap (default 30 days).
      // Both have a 24-hour floor so an active owner is never signed out
      // sooner than a day after signing in (#84).
      idleMinutes: int(raw, 'OPS_SESSION_IDLE_MINUTES', 7 * 24 * 60, problems, 24 * 60, 30 * 24 * 60),
      maxHours: int(raw, 'OPS_SESSION_MAX_HOURS', 30 * 24, problems, 24, 90 * 24),
      stepUpMinutes: int(raw, 'OPS_STEP_UP_MINUTES', 10, problems, 1, 60),
    },
    inviteTtlHours: int(raw, 'OPS_INVITE_TTL_HOURS', 72, problems, 1, 24 * 14),
    questionnaireLinkTtlHours: int(raw, 'OPS_QUESTIONNAIRE_LINK_TTL_HOURS', 24 * 7, problems, 1, 24 * 60),
    providerMode,
    liveApprovalRef,
    flags,
    namedFlags: Object.fromEntries(Object.keys(raw).filter((k) => /^OPS_FLAG_[A-Z0-9_]{1,60}$/.test(k)).map((k) => [k, flag(raw, k)])),
    email: {
      from: opt(raw, 'OPS_EMAIL_FROM'),
      replyTo: opt(raw, 'OPS_EMAIL_REPLY_TO'),
      studioFrom: opt(raw, 'OPS_EMAIL_STUDIO_FROM'),
      studioReplyTo: opt(raw, 'OPS_EMAIL_STUDIO_REPLY_TO'),
      resendApiKey: opt(raw, 'OPS_RESEND_API_KEY'),
      allowedRecipients: (opt(raw, 'OPS_EMAIL_ALLOWED_RECIPIENTS') ?? '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    },
    stripe: {
      secretKey: stripeKey,
      webhookSecret: opt(raw, 'OPS_STRIPE_WEBHOOK_SECRET'),
      accountId: opt(raw, 'OPS_STRIPE_ACCOUNT_ID'),
      publishableKey,
      mode: stripeMode,
    },
    intake: { brokerSecret: intakeSecret, orgSlug: intakeOrg },
    pay: { brokerSecret, linkTtlDays: int(raw, 'OPS_PAY_LINK_TTL_DAYS', 30, problems, 1, 120), paused: flag(raw, 'OPS_PAYMENTS_PAUSE') },
    google: googleSet.length === googleVars.length ? { clientId: opt(raw, 'OPS_GOOGLE_CLIENT_ID'), clientSecret: opt(raw, 'OPS_GOOGLE_CLIENT_SECRET'), tokenKey: googleTokenKey } : {},
    scheduling,
    docuseal: {
      apiUrl: opt(raw, 'OPS_DOCUSEAL_API_URL'),
      apiKey: opt(raw, 'OPS_DOCUSEAL_API_KEY'),
      webhookSecret: opt(raw, 'OPS_DOCUSEAL_WEBHOOK_SECRET'),
      account: opt(raw, 'OPS_DOCUSEAL_ACCOUNT'),
      pauseSends: flag(raw, 'OPS_DOCUSEAL_PAUSE_SENDS'),
    },
    whatsapp: {
      token: opt(raw, 'OPS_WHATSAPP_TOKEN'),
      phoneNumberId: opt(raw, 'OPS_WHATSAPP_PHONE_NUMBER_ID'),
      businessAccountId: opt(raw, 'OPS_WHATSAPP_BUSINESS_ACCOUNT_ID'),
      appSecret: opt(raw, 'OPS_WHATSAPP_APP_SECRET'),
      verifyToken: opt(raw, 'OPS_WHATSAPP_VERIFY_TOKEN'),
      graphVersion,
      allowedRecipients: waRecipients,
    },
    storage: {
      mode: storageMode,
      bucket: opt(raw, 'OPS_STORAGE_BUCKET'),
      serviceRoleKey: opt(raw, 'OPS_STORAGE_SERVICE_ROLE_KEY'),
      supabaseUrl: opt(raw, 'OPS_SUPABASE_URL')?.replace(/\/+$/, ''),
    },
    embeddedWorker: flag(raw, 'OPS_EMBEDDED_WORKER'),
    version: opt(raw, 'APP_VERSION') ?? 'dev',
  };

  // The studio sender is optional everywhere (project updates fall back to
  // OPS_EMAIL_FROM); when set, each must be one mailbox, `addr` or `Name <addr>`.
  for (const [name, v] of [['OPS_EMAIL_STUDIO_FROM', cfg.email.studioFrom], ['OPS_EMAIL_STUDIO_REPLY_TO', cfg.email.studioReplyTo]] as const) {
    if (v !== undefined && !isMailbox(v)) problems.push(`${name} must be one email address, as name@example.com or Name <name@example.com>`);
  }
  // Sandbox/live providers need their credentials; fixture mode needs none.
  if (providerMode !== 'fixture') {
    if (flags.payments && (!cfg.stripe.secretKey || !cfg.stripe.webhookSecret || !cfg.stripe.accountId || !cfg.stripe.publishableKey)) {
      problems.push('OPS_FLAG_PAYMENTS with a non-fixture provider needs OPS_STRIPE_SECRET_KEY, OPS_STRIPE_WEBHOOK_SECRET, OPS_STRIPE_ACCOUNT_ID and OPS_STRIPE_PUBLISHABLE_KEY');
    }
    // Reconciliation reads Stripe through the payments adapter; without it
    // the fixture would be compared with the real ledger.
    if (flags.reconciliation && !flags.payments) {
      problems.push('OPS_FLAG_RECONCILIATION with a non-fixture provider needs OPS_FLAG_PAYMENTS (it reads Stripe with the payments key)');
    }
    if (flags.email && (!cfg.email.resendApiKey || !cfg.email.from)) {
      problems.push('OPS_FLAG_EMAIL with a non-fixture provider needs OPS_RESEND_API_KEY and OPS_EMAIL_FROM');
    }
    if (providerMode === 'sandbox' && flags.email && cfg.email.allowedRecipients.length === 0) {
      problems.push('Sandbox email needs OPS_EMAIL_ALLOWED_RECIPIENTS (synthetic inbox addresses only)');
    }
    const wa = cfg.whatsapp;
    if (flags.whatsapp && (!wa.token || !wa.phoneNumberId || !wa.appSecret || !wa.verifyToken)) {
      problems.push('OPS_FLAG_WHATSAPP with a non-fixture provider needs OPS_WHATSAPP_TOKEN, OPS_WHATSAPP_PHONE_NUMBER_ID, OPS_WHATSAPP_APP_SECRET and OPS_WHATSAPP_VERIFY_TOKEN');
    }
    if (providerMode === 'sandbox' && flags.whatsapp && wa.allowedRecipients.length === 0) {
      problems.push('Sandbox WhatsApp needs OPS_WHATSAPP_ALLOWED_RECIPIENTS (synthetic test numbers only)');
    }
  }
  if (cfg.whatsapp.appSecret && !cfg.whatsapp.verifyToken) problems.push('OPS_WHATSAPP_APP_SECRET needs OPS_WHATSAPP_VERIFY_TOKEN for the webhook handshake');
  if (cfg.whatsapp.verifyToken && cfg.whatsapp.verifyToken.length < 16) problems.push('OPS_WHATSAPP_VERIFY_TOKEN must be at least 16 characters');
  if (storageMode === 'supabase' && (!cfg.storage.bucket || !cfg.storage.serviceRoleKey || !cfg.storage.supabaseUrl)) {
    problems.push('OPS_STORAGE_MODE=supabase needs OPS_STORAGE_BUCKET, OPS_STORAGE_SERVICE_ROLE_KEY and OPS_SUPABASE_URL');
  }
  // The idle window can't outlast the absolute cap; together with the
  // 24-hour floors above, an active session always lasts at least a day.
  // A shorter cap with the default idle window just shortens the window.
  if (cfg.session.idleMinutes > cfg.session.maxHours * 60) {
    if (opt(raw, 'OPS_SESSION_IDLE_MINUTES') === undefined) cfg.session.idleMinutes = cfg.session.maxHours * 60;
    else problems.push('OPS_SESSION_IDLE_MINUTES must not be longer than OPS_SESSION_MAX_HOURS');
  }

  if (problems.length) throw new OpsConfigError(`Invalid ops configuration:\n  - ${problems.join('\n  - ')}`);
  return cfg;
}

/** The A01 run manifest: what this process is, where its state lives and
 *  what it may do. Contains no secret values — only names and booleans. */
export function runManifest(cfg: OpsConfig): Record<string, unknown> {
  let dbHost = 'unparseable';
  try {
    const u = new URL(cfg.databaseUrl);
    dbHost = `${u.hostname}/${u.pathname.replace(/^\//, '')}`;
  } catch {
    // keep 'unparseable'
  }
  return {
    service: 'made-by-marq-ops',
    repo: 'moneymarquez/MADE-BY-MARQ',
    version: cfg.version,
    environment: cfg.environment,
    data_store: { kind: 'postgres', target: dbHost, schema: 'ops' },
    origin: cfg.publicOrigin,
    auth_mode: cfg.auth.mode,
    provider_mode: cfg.providerMode,
    storage_mode: cfg.storage.mode,
    stripe_mode: cfg.stripe.mode,
    pay_broker: cfg.pay.brokerSecret ? 'configured' : 'off',
    google_calendar: cfg.google.clientId ? 'configured' : 'off',
    intake_broker: cfg.intake.brokerSecret ? 'configured' : 'off',
    whatsapp: cfg.providerMode === 'fixture' ? 'fixture' : cfg.whatsapp.token && cfg.whatsapp.phoneNumberId ? 'meta' : 'off',
    payments_paused: cfg.pay.paused,
    flags: cfg.flags,
    embedded_worker: cfg.embeddedWorker,
    allowable_tools: {
      outbound_http: cfg.providerMode === 'fixture' ? 'none (fixture providers)' : 'configured providers only',
      agent_side_effects: cfg.flags.agentActions ? 'approval-bound' : 'disabled',
    },
  };
}

/** One mailbox: `name@domain.tld` or `Display Name <name@domain.tld>`. No
 *  lists, no line breaks. */
export function isMailbox(v: string): boolean {
  if (v.length > 320 || /[\r\n,;]/.test(v)) return false;
  const addr = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
  const m = /^([^<>"]{1,100}) <([^<>]+)>$/.exec(v);
  return m ? addr.test(m[2]) : addr.test(v);
}

/** The address part of a mailbox, lower-cased. */
export function mailboxAddress(v: string): string {
  const m = /<([^<>]+)>$/.exec(v);
  return (m ? m[1] : v).trim().toLowerCase();
}
