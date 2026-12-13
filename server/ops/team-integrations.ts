import type { Ctx } from './context';
import { requireRole } from './authz';
import { FLAG_ENV, type OpsConfig } from './config';

// Team → Integrations (/app/team/integrations): read-only. Which provider is
// connected, which OPS_FLAG_* switch is on, what each one does and the exact
// setup steps (from ops/owner-tasks/README.md). Only variable NAMES and
// set/unset are reported, never a value. Nothing here can change a flag:
// flags live in the deployment environment (Dokploy), on purpose.

interface Provider {
  key: string;
  name: string;
  does: string;
  ownerTask: string;
  variables: string[];
  configured: (cfg: OpsConfig) => boolean;
  mode: (cfg: OpsConfig) => string;
  flags: string[];
  steps: string[];
}

const set = (v: unknown) => typeof v === 'string' ? v.length > 0 : Boolean(v);

export const PROVIDERS: Provider[] = [
  { key: 'auth', name: 'Supabase Auth (sign-in and MFA)', does: 'Password plus authenticator sign-in for the team and clients.', ownerTask: 'OT-AUTH-01',
    variables: ['OPS_AUTH_MODE', 'OPS_SUPABASE_URL', 'OPS_SUPABASE_ANON_KEY', 'OPS_SUPABASE_JWT_SECRET', 'OPS_SUPABASE_JWKS_URL'],
    configured: (c) => c.auth.mode === 'supabase' && set(c.auth.supabaseUrl) && set(c.auth.supabaseAnonKey), mode: (c) => c.auth.mode, flags: [],
    steps: ['Supabase → the Made by Marq project for this environment → Authentication → Email provider on, Confirm email on.', 'Authentication → Multi-Factor → enable TOTP.', 'Authentication → URL Configuration → Site URL https://<ops origin>/login; add https://<ops origin>/reset-password to Redirect URLs.', 'Project Settings → API → copy the URL, anon key and JWT secret into the ops app environment in Dokploy.'] },
  { key: 'storage', name: 'Private file storage', does: 'Onboarding uploads, deliverables and portal attachments, private to the server.', ownerTask: 'OT-STORAGE-01',
    variables: ['OPS_STORAGE_MODE', 'OPS_STORAGE_BUCKET', 'OPS_STORAGE_SERVICE_ROLE_KEY'],
    configured: (c) => c.storage.mode === 'supabase' && set(c.storage.bucket) && set(c.storage.serviceRoleKey), mode: (c) => c.storage.mode, flags: [],
    steps: ['Supabase → Storage → New bucket (for example ops-private), Public bucket off.', 'Project Settings → API → service_role key → OPS_STORAGE_SERVICE_ROLE_KEY in Dokploy (secret).', 'Set OPS_STORAGE_MODE=supabase and OPS_STORAGE_BUCKET.'] },
  { key: 'stripe', name: 'Stripe (embedded checkout)', does: 'Installment checkout, refunds, disputes and daily reconciliation. Amounts come only from stored schedules.', ownerTask: 'OT-STRIPE-01',
    variables: ['OPS_STRIPE_MODE', 'OPS_STRIPE_SECRET_KEY', 'OPS_STRIPE_WEBHOOK_SECRET', 'OPS_STRIPE_ACCOUNT_ID', 'OPS_STRIPE_PUBLISHABLE_KEY', 'OPS_PAYMENTS_PAUSE'],
    configured: (c) => set(c.stripe.secretKey) && set(c.stripe.webhookSecret) && set(c.stripe.accountId) && set(c.stripe.publishableKey), mode: (c) => c.stripe.mode, flags: ['OPS_FLAG_PAYMENTS', 'OPS_FLAG_RECONCILIATION'],
    steps: ['Stripe → Settings → Business details: confirm the Made by Marq account; note acct_….', 'Test mode → Developers → API keys → restricted key with write access to Checkout Sessions only.', 'Developers → Webhooks → https://<ops origin>/api/webhooks/stripe/made-by-marq with checkout.session.completed, checkout.session.expired, payment_intent.payment_failed, charge.refunded, charge.dispute.created; copy the signing secret.', 'Put the values in Dokploy; turn OPS_FLAG_PAYMENTS on only when checkout should be created.'] },
  { key: 'docuseal', name: 'DocuSeal (self-hosted e-signature)', does: 'Client agreements and team paperwork. The app re-reads every submission before trusting a webhook.', ownerTask: 'OT-DOCUSEAL-01',
    variables: ['OPS_DOCUSEAL_API_URL', 'OPS_DOCUSEAL_API_KEY', 'OPS_DOCUSEAL_WEBHOOK_SECRET', 'OPS_DOCUSEAL_ACCOUNT', 'OPS_DOCUSEAL_PAUSE_SENDS'],
    configured: (c) => set(c.docuseal.apiUrl) && set(c.docuseal.apiKey) && set(c.docuseal.webhookSecret), mode: (c) => (c.docuseal.pauseSends ? 'sends paused' : c.providerMode), flags: [],
    steps: ['DocuSeal → the Made by Marq workspace → create the agreement template with signer roles Client and Agency.', 'Settings → API → create a key with read access to submissions.', 'Settings → Webhooks → https://<ops origin>/api/webhooks/docuseal/made-by-marq with header x-mbm-webhook-secret.', 'Team paperwork templates (NDA, contractor, tax form) are prepared and sent from DocuSeal by the owner; record the submission number on the person’s onboarding.'] },
  { key: 'google', name: 'Google Calendar and Meet', does: 'Each person connects their own calendar; booked calls get a Meet link and Google sends the invite.', ownerTask: 'OT-CAL-01',
    variables: ['OPS_GOOGLE_CLIENT_ID', 'OPS_GOOGLE_CLIENT_SECRET', 'OPS_GOOGLE_TOKEN_KEY'],
    configured: (c) => set(c.google.clientId) && set(c.google.clientSecret) && Boolean(c.google.tokenKey), mode: (c) => c.providerMode, flags: ['OPS_FLAG_CALENDAR'],
    steps: ['Google Cloud (Made by Marq project) → APIs & Services → Library → enable Google Calendar API.', 'OAuth consent screen → Internal; scopes openid, email, calendar.events, calendar.freebusy.', 'Credentials → OAuth client ID → Web application; redirect https://<ops origin>/api/calendar/google/callback.', 'OPS_GOOGLE_TOKEN_KEY = openssl rand -base64 32 (secret).'] },
  { key: 'email', name: 'Email (Resend)', does: 'Questionnaire links, invites and approved drafts leave the outbox only after a person approves the exact message.', ownerTask: 'OT-EMAIL-01',
    variables: ['OPS_EMAIL_FROM', 'OPS_EMAIL_REPLY_TO', 'OPS_RESEND_API_KEY', 'OPS_EMAIL_ALLOWED_RECIPIENTS'],
    configured: (c) => set(c.email.resendApiKey) && set(c.email.from), mode: (c) => c.providerMode, flags: ['OPS_FLAG_EMAIL', 'OPS_FLAG_OUTREACH', 'OPS_FLAG_REMINDERS', 'OPS_FLAG_REMINDERS_AUTO'],
    steps: ['Resend → Domains → add and verify the sending domain.', 'Resend → API Keys → sending-only key for that domain.', 'Staging: set OPS_EMAIL_ALLOWED_RECIPIENTS to synthetic inboxes you control.'] },
  { key: 'whatsapp', name: 'WhatsApp (Meta Cloud API)', does: 'Owner-approved WhatsApp messages with consent, 24-hour window and quiet-hours checks.', ownerTask: 'OT-WA-01',
    variables: ['OPS_WHATSAPP_TOKEN', 'OPS_WHATSAPP_PHONE_NUMBER_ID', 'OPS_WHATSAPP_BUSINESS_ACCOUNT_ID', 'OPS_WHATSAPP_APP_SECRET', 'OPS_WHATSAPP_VERIFY_TOKEN', 'OPS_WHATSAPP_ALLOWED_RECIPIENTS'],
    configured: (c) => set(c.whatsapp.token) && set(c.whatsapp.phoneNumberId) && set(c.whatsapp.appSecret) && set(c.whatsapp.verifyToken), mode: (c) => c.providerMode, flags: ['OPS_FLAG_WHATSAPP'],
    steps: ['Meta Business Manager → business verification, WhatsApp Business Account and a new dedicated number.', 'System user with a permanent token (whatsapp_business_messaging, whatsapp_business_management).', 'Webhook https://<ops origin>/api/webhooks/whatsapp/made-by-marq with the verify token; subscribe to messages and user_preferences.'] },
  { key: 'intake', name: 'Website quiz intake', does: 'Website quiz answers become leads in the lead inbox.', ownerTask: 'OT-INTAKE-01',
    variables: ['OPS_INTAKE_BROKER_SECRET', 'OPS_INTAKE_ORG'], configured: (c) => set(c.intake.brokerSecret) && set(c.intake.orgSlug), mode: () => 'broker', flags: [],
    steps: ['Generate a long random secret; set OPS_INTAKE_BROKER_SECRET on the ops app and the same value on the website.', 'Set OPS_INTAKE_ORG=made-by-marq.'] },
  { key: 'pay_broker', name: 'Website pay page broker', does: 'The public pay page asks the ops app for checkout through a server-to-server secret.', ownerTask: 'OT-STRIPE-01',
    variables: ['OPS_PAY_BROKER_SECRET', 'OPS_PAY_LINK_TTL_DAYS'], configured: (c) => set(c.pay.brokerSecret), mode: (c) => (c.pay.paused ? 'paused' : 'on'), flags: ['OPS_FLAG_PAYMENTS'],
    steps: ['Generate a long random secret; set OPS_PAY_BROKER_SECRET here and PAY_UPSTREAM=ops plus the same secret on the website.'] },
];

export const FLAG_INFO: Record<string, { does: string; ownerTask: string }> = {
  OPS_FLAG_OUTREACH: { does: 'Approved outreach drafts may be queued for sending.', ownerTask: 'OT-EMAIL-01' },
  OPS_FLAG_PAYMENTS: { does: 'Checkout sessions are created and payment webhooks are applied.', ownerTask: 'OT-STRIPE-01' },
  OPS_FLAG_EMAIL: { does: 'Email deliveries leave the outbox (each still approved by a person). Team invitations stay copy-a-link only.', ownerTask: 'OT-EMAIL-01' },
  OPS_FLAG_CALENDAR: { does: 'Calendar events, Meet links and Google invites are created at booking.', ownerTask: 'OT-CAL-01' },
  OPS_FLAG_AGENT_ACTIONS: { does: 'Agents may propose side-effecting actions (always approval-bound).', ownerTask: 'OT-AGENT-01' },
  OPS_FLAG_WHATSAPP: { does: 'Approved WhatsApp messages leave the outbox.', ownerTask: 'OT-WA-01' },
  OPS_FLAG_RECONCILIATION: { does: 'The worker runs the daily read-only Stripe reconciliation.', ownerTask: 'OT-STRIPE-03' },
  OPS_FLAG_REMINDERS: { does: 'Appointment reminders are drafted at send time (email flag also needed).', ownerTask: 'OT-EMAIL-01' },
  OPS_FLAG_REMINDERS_AUTO: { does: 'The fixed reminder script is queued without per-message approval (refused on staging).', ownerTask: 'OT-EMAIL-01' },
  OPS_FLAG_LIE_WEB_RESEARCH: { does: 'Lead research may fetch public web pages (bounded pilot).', ownerTask: 'OT-LIE-02' },
  OPS_FLAG_LIE_OSM_PULL: { does: 'Owners and managers may pull a bounded OpenStreetMap (Overpass) extract into Find Leads.', ownerTask: 'OT-LIE-07' },
  OPS_FLAG_LIE_MAPS_PULL: { does: 'The owner may pull listings from the self-hosted Google Maps scraper (OPS_MAPS_SCRAPER_URL).', ownerTask: 'OT-LIE-08' },
  OPS_FLAG_LIE_BROWSER_AUDIT: { does: 'Lead research may ask the separate browser-audit worker (OPS_BROWSER_AUDIT_URL) for Lighthouse and a screenshot, within each run\'s browser-seconds ceiling.', ownerTask: 'OT-LIE-09' },
};

/** Owner and manager only. */
export function integrationsStatus(ctx: Ctx) {
  requireRole(ctx, 'owner', 'manager');
  const cfg = ctx.cfg;
  const named = { ...cfg.namedFlags };
  for (const [k, env] of Object.entries(FLAG_ENV)) named[env] = cfg.flags[k as keyof typeof cfg.flags];
  for (const k of Object.keys(FLAG_INFO)) if (!(k in named)) named[k] = false;
  const flags = Object.keys(named).sort().map((name) => ({
    name, on: named[name] === true,
    does: FLAG_INFO[name]?.does ?? (name.startsWith('OPS_FLAG_CONNECTOR_') ? 'Allows live calls for this client connector (each action still needs an approved, single-use authorization).' : 'A named switch read by a module or connector.'),
    ownerTask: FLAG_INFO[name]?.ownerTask ?? (name.startsWith('OPS_FLAG_CONNECTOR_') ? 'OT-CONN-01' : null),
  }));
  return {
    environment: cfg.environment,
    providerMode: cfg.providerMode,
    readOnly: true,
    howToChange: 'Flags and keys are set in Dokploy → the ops application → Environment, then redeploy. This page never changes them.',
    providers: PROVIDERS.map((p) => ({ key: p.key, name: p.name, does: p.does, ownerTask: p.ownerTask, variables: p.variables, configured: p.configured(cfg), mode: p.mode(cfg), flags: p.flags.map((f) => ({ name: f, on: named[f] === true })), steps: p.steps })),
    flags,
  };
}
