import { FixtureBase, seedInt, seedOf, type ConnectorAdapterBase, type ConnectorAuthorization, type GuardSpec } from './base';

// Paid-ads capability (vendors in mind: Meta Ads and Google Ads). Every
// vendor capability is UNVERIFIED here.
//
// Safety:
// - A campaign is only ever created PAUSED. There is no method to enable,
//   activate or raise the budget of a campaign; that is a later,
//   separately authorized feature.
// - Every spend-affecting method (create, pause) takes `budgetMinor` (the
//   most the action may commit; 0 for pause) and an `authorization` issued
//   after the owner approved this exact payload (approval kind ad_change:
//   account, audience, budget ceiling, settings) with action class `spend`.
//   guardAdapter enforces it before the adapter runs.

export interface AdAccount { id: string; name: string; currency: string; platform: string }
export interface Campaign { id: string; accountId: string; name: string; objective: string; audience?: string | null; status: 'paused' | 'active' | 'archived'; dailyBudgetMinor: number; createdBy: 'fixture' | 'connector'; idempotencyKey?: string }
export interface SpendReport { accountId: string; from: string; to: string; currency: string; spendMinor: number; byCampaign: Array<{ campaignId: string; spendMinor: number }> }

export interface SpendInput { budgetMinor: number; authorization: ConnectorAuthorization }

export interface AdsConnector extends ConnectorAdapterBase {
  readonly family: 'ads';
  listAdAccounts(): Promise<AdAccount[]>;
  listCampaigns(i: { accountId: string }): Promise<Campaign[]>;
  /** Always creates the campaign PAUSED. `dailyBudgetMinor` must be ≤ budgetMinor. */
  createPausedCampaign(i: SpendInput & { accountId: string; name: string; objective: string; dailyBudgetMinor: number; idempotencyKey: string; audience?: string | null }): Promise<Campaign>;
  readSpend(i: { accountId: string; from: string; to: string }): Promise<SpendReport>;
  pauseCampaign(i: SpendInput & { accountId: string; campaignId: string }): Promise<Campaign>;
}

const s = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
export const ADS_GUARDS: GuardSpec<AdsConnector> = {
  // The payload the owner approves: the ad account, the audience, the
  // budget ceiling and the campaign settings. Any change needs a new approval.
  createPausedCampaign: {
    method: 'ads.createPausedCampaign', classes: ['spend'], budget: true,
    payload: (i) => ({
      accountRef: s(i.accountId), target: i.audience == null ? null : s(i.audience), budgetMinor: i.budgetMinor as number,
      content: { name: i.name ?? null, objective: i.objective ?? null, daily_budget_minor: i.dailyBudgetMinor ?? null, idempotency_key: i.idempotencyKey ?? null },
    }),
  },
  pauseCampaign: {
    method: 'ads.pauseCampaign', classes: ['spend'], budget: true,
    payload: (i) => ({ accountRef: s(i.accountId), target: s(i.campaignId), budgetMinor: i.budgetMinor as number, content: null }),
  },
};

const OBJECTIVES = ['awareness', 'traffic', 'leads', 'sales'];

interface State { accounts: AdAccount[]; campaigns: Campaign[] }

export class FixtureAds extends FixtureBase implements AdsConnector {
  readonly family = 'ads' as const;
  private get st(): State {
    return this.world.bucket(this.scope, 'ads', () => {
      const s = this.seed();
      const acct: AdAccount = { id: `act_${100000 + seedInt(s, 0, 899999)}`, name: `Client ${this.short()} ads`, currency: 'usd', platform: this.connectorKey };
      return {
        accounts: [acct],
        campaigns: [{ id: `${acct.id}_c1`, accountId: acct.id, name: 'Synthetic existing campaign', objective: 'traffic', status: 'active', dailyBudgetMinor: 1000 + seedInt(s, 1, 4000), createdBy: 'fixture' }],
      } satisfies State;
    });
  }
  private acct(id: string) { return this.st.accounts.find((a) => a.id === id) ?? this.notFound(`Ad account ${id}`); }

  async testConnection() {
    this.enter('ads', 'testConnection');
    return { ok: true as const, account: `fixture-ads-${this.short()}`, detail: `${this.st.accounts.length} ad account visible` };
  }
  async listAdAccounts() {
    this.enter('ads', 'listAdAccounts');
    return this.st.accounts.map((a) => ({ ...a }));
  }
  async listCampaigns(i: { accountId: string }) {
    this.enter('ads', 'listCampaigns');
    const a = this.acct(i.accountId);
    return this.st.campaigns.filter((c) => c.accountId === a.id).map((c) => ({ ...c }));
  }
  async createPausedCampaign(i: SpendInput & { accountId: string; name: string; objective: string; dailyBudgetMinor: number; idempotencyKey: string; audience?: string | null }) {
    this.enter('ads', 'createPausedCampaign');
    const a = this.acct(i.accountId);
    if (!i.idempotencyKey) this.invalid('An idempotency key is required.');
    const prior = this.st.campaigns.find((c) => c.idempotencyKey === i.idempotencyKey);
    if (prior) return { ...prior };
    if (!i.name?.trim() || i.name.length > 200) this.invalid('A campaign name is 1–200 characters.');
    if (!OBJECTIVES.includes(i.objective)) this.invalid(`Objective must be one of ${OBJECTIVES.join(', ')} (fixture list).`);
    if (!Number.isInteger(i.dailyBudgetMinor) || i.dailyBudgetMinor <= 0 || i.dailyBudgetMinor > i.budgetMinor) this.invalid('The daily budget must be positive and within the authorized budgetMinor.');
    const c: Campaign = { id: this.world.nextId(`${a.id}_c`), accountId: a.id, name: i.name, objective: i.objective, audience: i.audience ?? null, status: 'paused', dailyBudgetMinor: i.dailyBudgetMinor, createdBy: 'connector', idempotencyKey: i.idempotencyKey };
    this.st.campaigns.push(c);
    return { ...c };
  }
  async readSpend(i: { accountId: string; from: string; to: string }) {
    this.enter('ads', 'readSpend');
    const a = this.acct(i.accountId);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(i.from) || !/^\d{4}-\d{2}-\d{2}$/.test(i.to) || i.to < i.from) this.invalid('Use YYYY-MM-DD dates with from ≤ to.');
    // Only campaigns that were active in the fixture have spend; paused drafts never spend.
    const byCampaign = this.st.campaigns.filter((c) => c.accountId === a.id && c.createdBy === 'fixture').map((c) => ({ campaignId: c.id, spendMinor: seedInt(seedOf(c.id, i.from, i.to), 0, c.dailyBudgetMinor * 7) }));
    return { accountId: a.id, from: i.from, to: i.to, currency: a.currency, spendMinor: byCampaign.reduce((s, c) => s + c.spendMinor, 0), byCampaign };
  }
  async pauseCampaign(i: SpendInput & { accountId: string; campaignId: string }) {
    this.enter('ads', 'pauseCampaign');
    const a = this.acct(i.accountId);
    const c = this.st.campaigns.find((x) => x.id === i.campaignId && x.accountId === a.id) ?? this.notFound(`Campaign ${i.campaignId}`);
    if (c.status === 'active') c.status = 'paused';
    return { ...c };
  }
}
