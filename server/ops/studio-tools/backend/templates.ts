// Backend Studio templates (master brief §7 Backend Studio). These are
// checklists, not data: a step or check counts as done only when a person
// records it (with evidence for checks). Vendor links point at each
// vendor's own admin or documentation home; the exact menu wording is
// unverified until someone walks through it (no vendor page was opened).

export type StepMode = 'delegate' | 'assisted' | 'manual';
export type OwnerBlocker = 'identity' | 'bank' | 'legal' | 'access' | 'spend';
export interface IntegrationStep { key: string; text: string; link: string | null; mode: StepMode; ownerOnly: OwnerBlocker | null }
export interface IntegrationTemplate { key: string; group: 'commerce' | 'website' | 'business'; name: string; purpose: string; matchTerms: string[]; steps: IntegrationStep[] }

export const GROUPS = [
  { key: 'commerce', label: 'Commerce & payments' },
  { key: 'website', label: 'Website & infrastructure' },
  { key: 'business', label: 'Business systems' },
] as const;

export const MODE_TEXT: Record<StepMode, string> = {
  delegate: 'Delegate: the team does it with the access the client granted',
  assisted: 'Assisted: done with the client on a call',
  manual: 'Manual: the client or owner does it by hand',
};
export const BLOCKER_TEXT: Record<OwnerBlocker, string> = {
  identity: 'identity verification', bank: 'bank details', legal: 'legal agreement', access: 'account access', spend: 'spend approval',
};

const s = (key: string, text: string, link: string | null, mode: StepMode, ownerOnly: OwnerBlocker | null = null): IntegrationStep => ({ key, text, link, mode, ownerOnly });

export const INTEGRATIONS: readonly IntegrationTemplate[] = [
  { key: 'shopify_store', group: 'commerce', name: 'Shopify store', purpose: 'Store, products, inventory, shipping and checkout.', matchTerms: ['shopify', 'ecommerce', 'e-commerce', 'online store', 'store build', 'commerce'],
    steps: [
      s('account', 'The client creates or confirms the Shopify store and owns the account.', 'https://admin.shopify.com/', 'manual', 'access'),
      s('collab', 'The client accepts the collaborator request so the team can work in the store.', 'https://help.shopify.com/en/manual/your-account/users/collaborators', 'assisted', 'access'),
      s('products', 'Products, variants and inventory are entered and checked against the client’s list.', 'https://help.shopify.com/en/manual/products', 'delegate'),
      s('shipping', 'Shipping zones and rates are set and match the client’s rules.', 'https://help.shopify.com/en/manual/fulfillment/setup/shipping-rates', 'delegate'),
      s('checkout', 'Checkout settings, policies and a test order in test mode.', 'https://help.shopify.com/en/manual/checkout-settings', 'delegate'),
      s('plan', 'The client picks the Shopify plan and pays for it.', 'https://www.shopify.com/pricing', 'manual', 'spend'),
    ] },
  { key: 'shopify_payments', group: 'commerce', name: 'Shopify Payments', purpose: 'Card payments inside the Shopify checkout.', matchTerms: ['shopify'],
    steps: [
      s('kyc', 'The client completes business identity verification in Shopify Payments.', 'https://help.shopify.com/en/manual/payments/shopify-payments', 'manual', 'identity'),
      s('bank', 'The client adds the payout bank account.', 'https://help.shopify.com/en/manual/payments/shopify-payments', 'manual', 'bank'),
      s('test', 'A test-mode payment goes through and refunds.', 'https://help.shopify.com/en/manual/checkout-settings/test-orders', 'delegate'),
    ] },
  { key: 'stripe', group: 'commerce', name: 'Stripe', purpose: 'Subscriptions, invoices, payment links and webhooks.', matchTerms: ['stripe', 'subscription', 'invoice', 'payment link', 'billing', 'payments'],
    steps: [
      s('account', 'The client opens the Stripe account in their own business name.', 'https://dashboard.stripe.com/register', 'manual', 'legal'),
      s('kyc', 'The client completes identity and business verification.', 'https://dashboard.stripe.com/settings/account', 'manual', 'identity'),
      s('bank', 'The client adds the payout bank account.', 'https://dashboard.stripe.com/settings/payouts', 'manual', 'bank'),
      s('access', 'The client invites the team with a restricted role.', 'https://dashboard.stripe.com/settings/team', 'assisted', 'access'),
      s('products', 'Products, prices, subscriptions or payment links are created in test mode.', 'https://docs.stripe.com/products-prices/overview', 'delegate'),
      s('webhooks', 'Webhook endpoint added and its signing secret stored in the deployment environment (never in chat).', 'https://docs.stripe.com/webhooks', 'delegate'),
      s('test', 'Test-mode payments, a failed card and a refund behave as expected.', 'https://docs.stripe.com/testing', 'delegate'),
    ] },
  { key: 'hosting_domain', group: 'website', name: 'Hosting, domain and SSL', purpose: 'Where the site runs and how people reach it.', matchTerms: ['website', 'web site', 'landing', 'site build', 'hosting', 'domain', 'dns', 'web app'],
    steps: [
      s('registrar', 'The client confirms who owns the domain and grants DNS access.', null, 'assisted', 'access'),
      s('hosting', 'Hosting account in the client’s name (or Made by Marq’s, as the agreement says).', null, 'assisted', 'spend'),
      s('dns', 'DNS records point at the host; the change is reviewed before it is applied.', 'https://developers.cloudflare.com/dns/', 'delegate'),
      s('ssl', 'HTTPS certificate issued and HTTP redirects to HTTPS.', null, 'delegate'),
      s('staging', 'A staging environment exists and is not indexed by search engines.', null, 'delegate'),
    ] },
  { key: 'tracking', group: 'website', name: 'Analytics and ad tracking', purpose: 'Meta Pixel and Conversions API, Google Analytics and events.', matchTerms: ['analytics', 'pixel', 'tracking', 'conversion', 'ads', 'advertising', 'meta', 'google ads', 'marketing'],
    steps: [
      s('ga4', 'The client grants access to (or creates) the GA4 property.', 'https://analytics.google.com/', 'assisted', 'access'),
      s('pixel', 'The client grants partner access to the Meta business assets and dataset.', 'https://business.facebook.com/', 'assisted', 'access'),
      s('events', 'Key events (lead, booking, purchase) are defined and fire once each.', 'https://developers.google.com/analytics/devguides/collection/ga4/events', 'delegate'),
      s('capi', 'Conversions API set up server-side; its token stored in the deployment environment.', 'https://developers.facebook.com/docs/marketing-api/conversions-api/', 'delegate'),
      s('consent', 'Cookie consent matches the client’s markets.', null, 'assisted', 'legal'),
    ] },
  { key: 'ops_safety', group: 'website', name: 'Backups, monitoring and security', purpose: 'Backups, uptime monitoring and access hygiene.', matchTerms: ['website', 'web app', 'hosting', 'maintenance', 'care plan', 'security', 'backup', 'monitoring'],
    steps: [
      s('backups', 'Automatic backups are on and one restore was tested.', null, 'delegate'),
      s('uptime', 'Uptime monitoring alerts a named person.', null, 'delegate'),
      s('mfa', 'Every admin account on the client’s systems uses two-factor sign-in.', null, 'assisted', 'access'),
      s('offboard', 'Shared logins are replaced by named accounts.', null, 'assisted', 'access'),
    ] },
  { key: 'crm', group: 'business', name: 'CRM', purpose: 'Contacts, leads and pipeline.', matchTerms: ['crm', 'pipeline', 'lead management', 'sales', 'hubspot', 'gohighlevel', 'follow-up', 'follow up'],
    steps: [
      s('choose', 'The client confirms which CRM they use (or approves a new one and its cost).', null, 'assisted', 'spend'),
      s('access', 'The client invites the team as a user with the right permissions.', null, 'assisted', 'access'),
      s('fields', 'Pipeline stages and contact fields match the workflows that write to them.', null, 'delegate'),
      s('import', 'Existing contacts imported after the client approves the file.', null, 'assisted', 'legal'),
    ] },
  { key: 'email', group: 'business', name: 'Email sending', purpose: 'Transactional and marketing email from the client’s domain.', matchTerms: ['email', 'newsletter', 'nurture', 'follow-up', 'follow up', 'automation'],
    steps: [
      s('domain', 'The sending domain is verified (SPF, DKIM, DMARC records).', null, 'delegate'),
      s('access', 'The client grants access to the email platform.', null, 'assisted', 'access'),
      s('consent', 'Opt-in and unsubscribe handling match the law in the client’s markets.', null, 'assisted', 'legal'),
      s('test', 'A test send reaches inboxes the team controls.', null, 'delegate'),
    ] },
  { key: 'calendar', group: 'business', name: 'Calendar and booking', purpose: 'Availability and appointments.', matchTerms: ['calendar', 'booking', 'appointment', 'schedul', 'receptionist'],
    steps: [
      s('access', 'The client connects or shares the booking calendar.', 'https://calendar.google.com/', 'assisted', 'access'),
      s('rules', 'Booking rules (length, buffers, lead time, hours) match what the client wants.', null, 'delegate'),
      s('test', 'A test booking appears and cancels cleanly.', null, 'delegate'),
    ] },
  { key: 'accounting', group: 'business', name: 'Accounting', purpose: 'Invoices and books (read access first).', matchTerms: ['accounting', 'bookkeeping', 'quickbooks', 'xero', 'finance', 'invoice'],
    steps: [
      s('access', 'The client authorizes read access and names their bookkeeper.', 'https://qbo.intuit.com/', 'assisted', 'access'),
      s('map', 'Accounts and categories the automations use are agreed with the bookkeeper.', null, 'assisted'),
    ] },
  { key: 'automation_platform', group: 'business', name: 'Automation deployment', purpose: 'Where workflows run: API keys, triggers and scheduled jobs.', matchTerms: ['automation', 'workflow', 'zapier', 'make.com', 'n8n', 'integration', 'receptionist', 'chatbot'],
    steps: [
      s('platform', 'The owner approves where workflows run and its monthly cost.', null, 'manual', 'spend'),
      s('keys', 'API keys live in the deployment environment, named per client; never in chat or the database.', null, 'delegate'),
      s('triggers', 'Each trigger and scheduled job is listed with its owner and on/off switch.', null, 'delegate'),
      s('test', 'Each workflow passed its Automation Studio test before it is switched on.', null, 'delegate'),
    ] },
  { key: 'telephony', group: 'business', name: 'Phone number and voice receptionist', purpose: 'Number, call forwarding and the voice vendor (undecided, D-37).', matchTerms: ['receptionist', 'voice', 'phone', 'call answering', 'telephony'],
    steps: [
      s('vendor', 'The owner approves a voice vendor after verification (D-37, OT-NET-01).', null, 'manual', 'spend'),
      s('recording', 'Counsel reviews call recording and disclosure (OT-LEGAL-02).', null, 'manual', 'legal'),
      s('number', 'The client approves a new number or porting their existing one.', null, 'assisted', 'identity'),
      s('forward', 'Call forwarding and the human transfer number are tested.', null, 'assisted'),
    ] },
];

export interface CheckTemplate { key: string; category: string; title: string }
export const INFRA_CATEGORIES = ['hosting', 'domains', 'database', 'storage', 'security'] as const;
export const TEST_CATEGORIES = ['functional', 'security', 'errors', 'readiness'] as const;
export const INFRASTRUCTURE: readonly CheckTemplate[] = [
  { key: 'host-account', category: 'hosting', title: 'Hosting account and owner of record confirmed' },
  { key: 'deploy-pipeline', category: 'hosting', title: 'Deploys come from the repository, not by hand' },
  { key: 'domain-access', category: 'domains', title: 'Domain registrar and DNS access recorded' },
  { key: 'tls', category: 'domains', title: 'HTTPS certificate valid and auto-renewing' },
  { key: 'db-provisioned', category: 'database', title: 'Database provisioned with a least-privilege user' },
  { key: 'db-backups', category: 'database', title: 'Backups scheduled and one restore tested' },
  { key: 'storage-private', category: 'storage', title: 'File storage private by default' },
  { key: 'admin-mfa', category: 'security', title: 'Two-factor sign-in on every admin account' },
  { key: 'secrets-env', category: 'security', title: 'Secrets only in the deployment environment' },
];
export const TESTING: readonly CheckTemplate[] = [
  { key: 'journeys', category: 'functional', title: 'Core user journeys work end to end' },
  { key: 'forms', category: 'functional', title: 'Every form submits and lands where it should' },
  { key: 'payments-test', category: 'functional', title: 'Payments work in test mode (where sold)' },
  { key: 'authz', category: 'security', title: 'Sign-in and permission checks hold' },
  { key: 'headers', category: 'security', title: 'HTTPS, security headers and no exposed secrets' },
  { key: 'error-tracking', category: 'errors', title: 'Errors are captured and someone is alerted' },
  { key: 'error-pages', category: 'errors', title: 'Not-found and error pages are helpful' },
  { key: 'performance', category: 'readiness', title: 'Pages load fast on a phone' },
  { key: 'accessibility', category: 'readiness', title: 'Accessibility check passed' },
  { key: 'launch-signoff', category: 'readiness', title: 'Owner signed off the launch checklist' },
];
