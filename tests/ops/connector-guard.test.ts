import { describe, expect, it } from 'vitest';
import { ConnectorError, guardAdapter, type AuthorizationStore, type ConnectorAdapterBase, type GuardSpec } from '../../server/ops/connectors/base';

// Unit test of the guard's fail-closed release rule: a claimed single-use
// authorization is released for reuse only when the provider definitively
// refused before acting. An ambiguous failure (timeout, network, unknown)
// may already have spent money or published, so the token stays spent.

type Spend = ConnectorAdapterBase & { spend(i: Record<string, unknown>): Promise<string> };

function setup(fail: () => never) {
  const events: string[] = [];
  const adapter: Spend = {
    family: 'ads', connectorKey: 'synthetic_ads', mode: 'fixture',
    testConnection: async () => ({ ok: true, account: 'synthetic', detail: '' }),
    spend: async () => fail(),
  };
  const spec: GuardSpec<Spend> = { spend: { method: 'ads.spend', classes: ['spend'], budget: true, payload: () => ({}) as never } };
  const store: AuthorizationStore = {
    claim: async () => ({ complete: async () => { events.push('complete'); }, release: async () => { events.push('release'); } }),
  };
  const scope = { organizationId: 'o', clientId: 'c', installationId: 'i' };
  const guarded = guardAdapter(adapter, spec, scope, store);
  const auth = { authorization: { decisionId: 'd', token: 't' } };
  return { events, call: () => guarded.spend(auth) };
}

describe('connector guard release rule', () => {
  for (const code of ['rate_limited', 'provider_outage', 'auth_expired', 'permission_denied', 'not_configured', 'not_found', 'invalid'] as const) {
    it(`releases the token when the provider refused before acting (${code})`, async () => {
      const s = setup(() => { throw new ConnectorError('synthetic_ads', code, 'refused'); });
      await expect(s.call()).rejects.toBeInstanceOf(ConnectorError);
      expect(s.events).toEqual(['release']);
    });
  }
  it('keeps the token spent after an ambiguous failure (timeout or unknown error)', async () => {
    const s = setup(() => { throw new Error('socket timeout after request was sent'); });
    await expect(s.call()).rejects.toThrow('socket timeout');
    expect(s.events).toEqual([]);
  });
  it('keeps the token spent after a not_authorized error', async () => {
    const s = setup(() => { throw new ConnectorError('synthetic_ads', 'not_authorized', 'no'); });
    await expect(s.call()).rejects.toBeInstanceOf(ConnectorError);
    expect(s.events).toEqual([]);
  });
});
