import { FixtureBase, seedInt, type ConnectorAdapterBase, type GuardSpec } from './base';

// Search-console-like capability (first vendor in mind: Google Search
// Console and its Indexing API). Every vendor capability is UNVERIFIED
// here; the fixture models the shape of the work, not a vendor's API.

export interface SearchProperty { id: string; kind: 'domain' | 'url_prefix'; siteUrl: string; permission: 'owner' | 'full' | 'restricted'; indexingPermitted: boolean }
export interface CoverageSummary { propertyId: string; asOf: string; indexed: number; notIndexed: number; reasons: Array<{ reason: string; pages: number }> }

export interface SearchConnector extends ConnectorAdapterBase {
  readonly family: 'search';
  listProperties(): Promise<SearchProperty[]>;
  submitSitemap(i: { propertyId: string; sitemapUrl: string }): Promise<{ propertyId: string; sitemapUrl: string; status: 'submitted' }>;
  listSitemaps(i: { propertyId: string }): Promise<Array<{ sitemapUrl: string; submittedAt: string }>>;
  coverageSummary(i: { propertyId: string }): Promise<CoverageSummary>;
  /** Only where the provider permits it for that property and page type
   *  (the fixture models this with `indexingPermitted`). */
  requestIndexing(i: { propertyId: string; url: string }): Promise<{ url: string; status: 'requested' }>;
}

/** Nothing here spends or publishes. */
export const SEARCH_GUARDS: GuardSpec<SearchConnector> = {};

interface State { properties: SearchProperty[]; sitemaps: Map<string, Array<{ sitemapUrl: string; submittedAt: string }>>; indexing: string[] }

export class FixtureSearch extends FixtureBase implements SearchConnector {
  readonly family = 'search' as const;
  private get st(): State {
    return this.world.bucket(this.scope, 'search', () => {
      const h = this.short();
      return {
        properties: [
          { id: `sc-domain:client-${h}.example`, kind: 'domain', siteUrl: `sc-domain:client-${h}.example`, permission: 'owner', indexingPermitted: false },
          { id: `https://www.client-${h}.example/`, kind: 'url_prefix', siteUrl: `https://www.client-${h}.example/`, permission: 'full', indexingPermitted: true },
        ],
        sitemaps: new Map(),
        indexing: [],
      } satisfies State;
    });
  }
  private prop(id: string) { return this.st.properties.find((p) => p.id === id) ?? this.notFound(`Search property ${id}`); }

  async testConnection() {
    this.enter('search', 'testConnection');
    return { ok: true as const, account: `fixture-search-${this.short()}`, detail: `${this.st.properties.length} properties visible` };
  }
  async listProperties() {
    this.enter('search', 'listProperties');
    return this.st.properties.map((p) => ({ ...p }));
  }
  async submitSitemap(i: { propertyId: string; sitemapUrl: string }) {
    this.enter('search', 'submitSitemap');
    const p = this.prop(i.propertyId);
    if (p.permission === 'restricted') this.invalid('Restricted users cannot submit sitemaps.');
    if (!/^https:\/\//.test(i.sitemapUrl)) this.invalid('A sitemap URL must be an https URL.');
    const list = this.st.sitemaps.get(p.id) ?? [];
    if (!list.some((s) => s.sitemapUrl === i.sitemapUrl)) list.push({ sitemapUrl: i.sitemapUrl, submittedAt: this.now().toISOString() });
    this.st.sitemaps.set(p.id, list);
    return { propertyId: p.id, sitemapUrl: i.sitemapUrl, status: 'submitted' as const };
  }
  async listSitemaps(i: { propertyId: string }) {
    this.enter('search', 'listSitemaps');
    return [...(this.st.sitemaps.get(this.prop(i.propertyId).id) ?? [])];
  }
  async coverageSummary(i: { propertyId: string }) {
    this.enter('search', 'coverageSummary');
    const p = this.prop(i.propertyId);
    const s = this.seed(p.id);
    const crawled = seedInt(s, 1, 40);
    const dup = seedInt(s, 2, 10);
    return { propertyId: p.id, asOf: '2026-01-01', indexed: 50 + seedInt(s, 0, 200), notIndexed: crawled + dup, reasons: [{ reason: 'crawled_not_indexed', pages: crawled }, { reason: 'duplicate_without_canonical', pages: dup }] };
  }
  async requestIndexing(i: { propertyId: string; url: string }) {
    this.enter('search', 'requestIndexing');
    const p = this.prop(i.propertyId);
    if (!p.indexingPermitted) this.forbidden('Indexing requests are not permitted for this property (fixture).');
    if (p.kind === 'url_prefix' && !i.url.startsWith(p.siteUrl)) this.invalid('The URL is outside this property.');
    this.st.indexing.push(i.url);
    return { url: i.url, status: 'requested' as const };
  }
}
