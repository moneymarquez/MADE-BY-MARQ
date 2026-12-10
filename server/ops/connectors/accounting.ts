import { FixtureBase, seedInt, type ConnectorAdapterBase, type GuardSpec } from './base';

// Accounting capability, READ-ONLY (first vendor in mind: QuickBooks
// Online). Every vendor capability is UNVERIFIED here.

export interface LedgerAccount { id: string; name: string; type: 'income' | 'expense' | 'asset' | 'liability' | 'equity'; balanceMinor: number }
export interface Invoice { id: string; number: string; customer: string; issuedOn: string; dueOn: string; totalMinor: number; balanceMinor: number; status: 'paid' | 'open' | 'overdue' }
export interface ProfitAndLoss { from: string; to: string; currency: string; incomeMinor: number; expenseMinor: number; netMinor: number }

export interface AccountingConnector extends ConnectorAdapterBase {
  readonly family: 'accounting';
  listAccounts(): Promise<LedgerAccount[]>;
  listInvoices(i?: { status?: Invoice['status'] }): Promise<Invoice[]>;
  profitAndLoss(i: { from: string; to: string }): Promise<ProfitAndLoss>;
}

export const ACCOUNTING_GUARDS: GuardSpec<AccountingConnector> = {};

interface State { accounts: LedgerAccount[]; invoices: Invoice[] }

export class FixtureAccounting extends FixtureBase implements AccountingConnector {
  readonly family = 'accounting' as const;
  private get st(): Readonly<State> {
    return this.world.bucket(this.scope, 'accounting', () => {
      const s = this.seed();
      const h = this.short();
      return {
        accounts: [
          { id: `acct_${h}_1`, name: 'Sales', type: 'income', balanceMinor: 100_000 + seedInt(s, 0, 900_000) },
          { id: `acct_${h}_2`, name: 'Advertising', type: 'expense', balanceMinor: 10_000 + seedInt(s, 1, 90_000) },
          { id: `acct_${h}_3`, name: 'Checking', type: 'asset', balanceMinor: 50_000 + seedInt(s, 2, 500_000) },
        ],
        invoices: [1, 2, 3].map((n) => {
          const total = 5000 + seedInt(s, n + 3, 50_000);
          const status = (['paid', 'open', 'overdue'] as const)[n - 1];
          return { id: `inv_${h}_${n}`, number: `${1000 + n}`, customer: `Synthetic customer ${n}`, issuedOn: `2026-01-0${n}`, dueOn: `2026-02-0${n}`, totalMinor: total, balanceMinor: status === 'paid' ? 0 : total, status };
        }),
      } satisfies State;
    });
  }

  async testConnection() {
    this.enter('accounting', 'testConnection');
    return { ok: true as const, account: `fixture-accounting-${this.short()}`, detail: `${this.st.accounts.length} ledger accounts visible` };
  }
  async listAccounts() {
    this.enter('accounting', 'listAccounts');
    return this.st.accounts.map((a) => ({ ...a }));
  }
  async listInvoices(i: { status?: Invoice['status'] } = {}) {
    this.enter('accounting', 'listInvoices');
    return this.st.invoices.filter((x) => !i.status || x.status === i.status).map((x) => ({ ...x }));
  }
  async profitAndLoss(i: { from: string; to: string }) {
    this.enter('accounting', 'profitAndLoss');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(i.from) || !/^\d{4}-\d{2}-\d{2}$/.test(i.to) || i.to < i.from) this.invalid('Use YYYY-MM-DD dates with from ≤ to.');
    const income = this.st.accounts.filter((a) => a.type === 'income').reduce((s, a) => s + a.balanceMinor, 0);
    const expense = this.st.accounts.filter((a) => a.type === 'expense').reduce((s, a) => s + a.balanceMinor, 0);
    return { from: i.from, to: i.to, currency: 'usd', incomeMinor: income, expenseMinor: expense, netMinor: income - expense };
  }
}
