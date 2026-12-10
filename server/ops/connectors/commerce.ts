import { FixtureBase, seedInt, type ConnectorAdapterBase, type GuardSpec } from './base';

// E-commerce capability, READ-ONLY (first vendor in mind: Shopify Admin
// API). Every vendor capability is UNVERIFIED here.

export interface Product { id: string; title: string; status: 'active' | 'draft' | 'archived'; priceMinor: number; currency: string; sku: string }
export interface InventoryLevel { productId: string; sku: string; available: number; locationId: string }
export interface Order { id: string; createdAt: string; totalMinor: number; currency: string; financialStatus: 'paid' | 'pending' | 'refunded'; lineCount: number }

export interface CommerceConnector extends ConnectorAdapterBase {
  readonly family: 'commerce';
  listProducts(): Promise<Product[]>;
  inventoryLevels(i?: { productId?: string }): Promise<InventoryLevel[]>;
  listOrders(i: { since: string }): Promise<Order[]>;
}

export const COMMERCE_GUARDS: GuardSpec<CommerceConnector> = {};

interface State { products: Product[]; inventory: InventoryLevel[]; orders: Order[] }

export class FixtureCommerce extends FixtureBase implements CommerceConnector {
  readonly family = 'commerce' as const;
  private get st(): Readonly<State> {
    return this.world.bucket(this.scope, 'commerce', () => {
      const s = this.seed();
      const h = this.short();
      const products: Product[] = [1, 2, 3].map((n) => ({ id: `gid://fixture/Product/${h}${n}`, title: `Synthetic product ${n}`, status: n === 3 ? 'draft' : 'active', priceMinor: 1000 + seedInt(s, n, 9000), currency: 'usd', sku: `SKU-${h}-${n}` }));
      return {
        products,
        inventory: products.map((p, i) => ({ productId: p.id, sku: p.sku, available: seedInt(s, i + 5, 50), locationId: `loc_${h}` })),
        orders: [1, 2, 3, 4].map((n) => ({ id: `gid://fixture/Order/${h}${n}`, createdAt: `2026-01-0${n}T12:00:00.000Z`, totalMinor: 2000 + seedInt(s, n + 9, 20000), currency: 'usd', financialStatus: n === 4 ? 'refunded' : 'paid', lineCount: 1 + (n % 3) })),
      } satisfies State;
    });
  }

  async testConnection() {
    this.enter('commerce', 'testConnection');
    return { ok: true as const, account: `fixture-commerce-${this.short()}`, detail: `${this.st.products.length} products visible` };
  }
  async listProducts() {
    this.enter('commerce', 'listProducts');
    return this.st.products.map((p) => ({ ...p }));
  }
  async inventoryLevels(i: { productId?: string } = {}) {
    this.enter('commerce', 'inventoryLevels');
    if (i.productId && !this.st.products.some((p) => p.id === i.productId)) this.notFound(`Product ${i.productId}`);
    return this.st.inventory.filter((l) => !i.productId || l.productId === i.productId).map((l) => ({ ...l }));
  }
  async listOrders(i: { since: string }) {
    this.enter('commerce', 'listOrders');
    const t = Date.parse(i.since);
    if (!Number.isFinite(t)) this.invalid('since must be an ISO time.');
    return this.st.orders.filter((o) => Date.parse(o.createdAt) >= t).map((o) => ({ ...o }));
  }
}
