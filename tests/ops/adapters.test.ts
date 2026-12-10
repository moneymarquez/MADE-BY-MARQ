import { describe, expect, it } from 'vitest';
import { loadOpsConfig } from '../../server/ops/config';
import { buildProviders, ProviderError, signStripeLike } from '../../server/ops/providers';

// The real Resend, DocuSeal and Stripe adapters against a stubbed fetch.
// No network: these check request shape, credentials placement,
// idempotency and how failures are classified. Live behavior is verified
// only in an owner-authorized sandbox (ops/owner-tasks: OT-EMAIL-01,
// OT-DOCUSEAL-01, OT-STRIPE-01).

const env = {
  OPS_ENVIRONMENT: 'development', OPS_DATABASE_URL: 'postgres://x', OPS_AUTH_MODE: 'fixture', OPS_FIXTURE_AUTH_SECRET: 'x'.repeat(32),
  OPS_PROVIDER_MODE: 'sandbox',
  OPS_FLAG_EMAIL: 'true', OPS_EMAIL_FROM: 'MBM Staging <team@mail.example>', OPS_EMAIL_REPLY_TO: 'reply@mail.example',
  OPS_RESEND_API_KEY: 're_fixture', OPS_EMAIL_ALLOWED_RECIPIENTS: 'synthetic@inbox.example',
  OPS_DOCUSEAL_API_URL: 'https://docuseal.example/api/', OPS_DOCUSEAL_API_KEY: 'ds_fixture', OPS_DOCUSEAL_WEBHOOK_SECRET: 'ds-hook-secret', OPS_DOCUSEAL_ACCOUNT: 'mbm-sandbox',
  OPS_FLAG_PAYMENTS: 'true', OPS_STRIPE_MODE: 'test', OPS_STRIPE_SECRET_KEY: 'rk_test_fixture', OPS_STRIPE_WEBHOOK_SECRET: 'whsec_fixture', OPS_STRIPE_ACCOUNT_ID: 'acct_fixture', OPS_STRIPE_PUBLISHABLE_KEY: 'pk_test_fixture',
  OPS_SITE_ORIGIN: 'https://site.example',
};
const cfg = loadOpsConfig(env);

type Call = { url: string; init: RequestInit };
function stub(responses: Array<() => Response | Promise<Response>>) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return responses.shift()!();
  }) as unknown as typeof fetch;
  return { f, calls };
}
const headers = (c: Call) => c.init.headers as Record<string, string>;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
async function err(p: Promise<unknown>): Promise<ProviderError> {
  try {
    await p;
  } catch (e) {
    return e as ProviderError;
  }
  throw new Error('expected a ProviderError');
}

describe('real provider adapters (stubbed HTTP)', () => {
  it('config is valid and selects the real adapters in sandbox mode', () => {
    expect(cfg.providerMode).toBe('sandbox');
    const p = buildProviders(cfg, stub([]).f);
    expect(p.email.account).toMatch(/^resend:/);
    expect(p.esign.account).toBe('mbm-sandbox');
    expect(p.payments.account).toBe('acct_fixture');
    expect(p.payments.livemode).toBe(false);
  });

  it('Resend: sends with bearer key and idempotency key; sandbox refuses unlisted recipients before any call', async () => {
    const { f, calls } = stub([() => json({ id: 'msg_1' }), () => json({}, 503), () => json({ message: 'bad' }, 422), () => Promise.reject(new Error('reset'))]);
    const email = buildProviders(cfg, f).email;
    const msg = { to: 'Synthetic@Inbox.example', subject: 'Your questionnaire', text: 'Link', idempotencyKey: 'delivery:1' };
    expect(await email.send(msg)).toEqual({ messageId: 'msg_1' });
    expect(calls[0].url).toBe('https://api.resend.com/emails');
    expect(headers(calls[0]).Authorization).toBe('Bearer re_fixture');
    expect(headers(calls[0])['Idempotency-Key']).toBe('delivery:1');
    expect(JSON.parse(String(calls[0].init.body))).toMatchObject({ from: env.OPS_EMAIL_FROM, to: ['Synthetic@Inbox.example'], reply_to: 'reply@mail.example' });

    const refused = await err(email.send({ ...msg, to: 'real.client@example.com' }));
    expect(refused.retryable).toBe(false);
    expect(calls).toHaveLength(1); // no request was made
    expect((await err(email.send(msg))).retryable).toBe(true); // 503
    expect((await err(email.send(msg))).retryable).toBe(false); // 422
    const net = await err(email.send(msg));
    expect([net.retryable, net.ambiguous]).toEqual([true, true]);
  });

  it('DocuSeal: creates one submission with Client/Agency roles; a timeout is ambiguous and never retried', async () => {
    const { f, calls } = stub([() => json([{ submission_id: 42 }]), () => Promise.reject(new Error('timeout')), () => json({}, 500), () => json({}, 422)]);
    const esign = buildProviders(cfg, f).esign;
    const input = { templateRef: '123', idempotencyKey: 'agreement:abc', parties: [{ role: 'Client', name: 'Ana', email: 'synthetic@inbox.example' }, { role: 'Agency', name: 'Owner', email: 'owner@mail.example' }] };
    expect(await esign.createSubmission(input)).toEqual({ externalId: '42' });
    expect(calls[0].url).toBe('https://docuseal.example/api/submissions');
    expect(headers(calls[0])['X-Auth-Token']).toBe('ds_fixture');
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.template_id).toBe(123);
    expect(body.submitters.map((s: { role: string }) => s.role)).toEqual(['Client', 'Agency']);
    const t = await err(esign.createSubmission(input));
    expect([t.retryable, t.ambiguous]).toEqual([false, true]);
    expect((await err(esign.createSubmission(input))).retryable).toBe(true);
    expect((await err(esign.createSubmission(input))).retryable).toBe(false);
  });

  it('DocuSeal webhook: only the configured shared header authenticates', () => {
    const esign = buildProviders(cfg, stub([]).f).esign;
    const raw = JSON.stringify({ event_type: 'form.completed', timestamp: '2026-12-08T10:00:00Z', data: { id: 7, submission_id: 42, submission: { id: 42 } } });
    expect(esign.verifyWebhook(raw, { 'x-mbm-webhook-secret': 'wrong' })).toBeNull();
    expect(esign.verifyWebhook(raw, {})).toBeNull();
    const ev = esign.verifyWebhook(raw, { 'x-mbm-webhook-secret': 'ds-hook-secret' });
    expect(ev?.submissionId).toBe('42');
  });

  it('Stripe: embedded Checkout with idempotency; the return URL goes to the website pay page and carries no status authority', async () => {
    const session = { id: 'cs_test_1', status: 'open', client_secret: 'cs_test_1_secret_abc', expires_at: 1_900_000_000 };
    const { f, calls } = stub([
      () => json(session), () => json({}, 429), () => json({}, 400), () => Promise.reject(new Error('reset')),
      () => json({ ...session, status: 'complete', client_secret: 'cs_test_1_secret_abc' }),
      () => json({}, 200), () => json({ error: 'not open' }, 400), () => json({}, 500),
    ]);
    const pay = buildProviders(cfg, f).payments;
    expect(pay.publishableKey).toBe('pk_test_fixture');
    const returnUrl = 'https://site.example/#/pay/return?session_id={CHECKOUT_SESSION_ID}';
    const i = { installmentId: 'inst-1', amountMinor: 150_000, currency: 'usd', description: 'Project — payment 1', idempotencyKey: 'checkout:inst-1:1', returnUrl };
    expect(await pay.createCheckout(i)).toEqual({ checkoutRef: 'cs_test_1', status: 'open', clientSecret: 'cs_test_1_secret_abc', expiresAt: new Date(1_900_000_000_000) });
    expect(calls[0].url).toBe('https://api.stripe.com/v1/checkout/sessions');
    expect(headers(calls[0]).Authorization).toBe('Bearer rk_test_fixture');
    expect(headers(calls[0])['Idempotency-Key']).toBe('checkout:inst-1:1');
    const form = new URLSearchParams(String(calls[0].init.body));
    expect(form.get('ui_mode')).toBe('embedded_page');
    expect(form.get('return_url')).toBe(returnUrl);
    expect(form.get('success_url')).toBeNull();
    expect(form.get('line_items[0][price_data][unit_amount]')).toBe('150000');
    expect(form.get('metadata[installment_id]')).toBe('inst-1');
    expect(form.get('payment_intent_data[metadata][installment_id]')).toBe('inst-1');
    expect((await err(pay.createCheckout(i))).retryable).toBe(true); // 429
    expect((await err(pay.createCheckout(i))).retryable).toBe(false); // 400
    expect((await err(pay.createCheckout(i))).retryable).toBe(true); // network: idempotent retry is safe
    // A completed session never hands out its client secret again.
    expect(await pay.getCheckout('cs_test_1')).toMatchObject({ status: 'complete', clientSecret: null });
    expect(calls[4].url).toBe('https://api.stripe.com/v1/checkout/sessions/cs_test_1');
    await pay.expireCheckout('cs_test_1');
    expect(calls[5].url).toBe('https://api.stripe.com/v1/checkout/sessions/cs_test_1/expire');
    await pay.expireCheckout('cs_test_1'); // 400: already closed, nothing to do
    expect((await err(pay.expireCheckout('cs_test_1'))).retryable).toBe(true);
  });

  it('Stripe webhook: verifies the signed raw body with the configured secret', () => {
    const pay = buildProviders(cfg, stub([]).f).payments;
    const raw = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed', livemode: false, data: { object: { id: 'cs_test_1' } } });
    const now = 1_800_000_000;
    expect(pay.verifyWebhook(raw, signStripeLike('whsec_fixture', raw, now), now)?.id).toBe('evt_1');
    expect(pay.verifyWebhook(raw, signStripeLike('whsec_other', raw, now), now)).toBeNull();
    expect(pay.verifyWebhook(raw + ' ', signStripeLike('whsec_fixture', raw, now), now)).toBeNull();
  });

  it('flags off keep the fixture adapters even with credentials present', () => {
    const off = loadOpsConfig({ ...env, OPS_FLAG_EMAIL: 'false', OPS_FLAG_PAYMENTS: 'false' });
    const p = buildProviders(off, stub([]).f);
    expect(p.email.account).not.toMatch(/^resend:/);
    expect(p.payments.account).not.toBe('acct_fixture');
  });
});
