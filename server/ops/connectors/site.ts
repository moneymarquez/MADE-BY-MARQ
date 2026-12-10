import { FixtureBase, type ConnectorAdapterBase, type ConnectorAuthorization, type GuardSpec } from './base';

// Site infrastructure capability: DNS zones and static-site projects
// (first vendor in mind: Cloudflare DNS and Pages). Every vendor
// capability is UNVERIFIED here.
//
// Safety:
// - proposeDnsChange returns a diff and changes nothing.
// - applyDnsChange needs a `deploy` or `code_change` authorization
//   (guardAdapter) and, in fixture mode, NEVER applies: it reports what
//   would change and leaves the zone as it was.

export const DNS_TYPES = ['A', 'AAAA', 'CNAME', 'TXT', 'MX'] as const;
export type DnsType = (typeof DNS_TYPES)[number];
export interface Zone { id: string; name: string }
export interface DnsRecord { id: string; zoneId: string; type: DnsType; name: string; content: string; ttl: number; proxied: boolean }
export type DnsChange =
  | { op: 'create'; type: DnsType; name: string; content: string; ttl?: number; proxied?: boolean }
  | { op: 'update'; recordId: string; content?: string; ttl?: number; proxied?: boolean }
  | { op: 'delete'; recordId: string };
export interface DnsDiffLine { op: 'create' | 'update' | 'delete'; before: DnsRecord | null; after: Omit<DnsRecord, 'id'> | null }
export interface DnsProposal { proposalId: string; zoneId: string; diff: DnsDiffLine[]; applied: false; createdAt: string }
export interface PagesProject { id: string; name: string; productionBranch: string; domains: string[] }

export interface SiteConnector extends ConnectorAdapterBase {
  readonly family: 'site';
  listZones(): Promise<Zone[]>;
  readZoneRecords(i: { zoneId: string }): Promise<DnsRecord[]>;
  proposeDnsChange(i: { zoneId: string; changes: DnsChange[] }): Promise<DnsProposal>;
  /** Reads a proposal back (its zone and diff); changes nothing. */
  getDnsProposal(i: { proposalId: string }): Promise<DnsProposal>;
  applyDnsChange(i: { proposalId: string; authorization: ConnectorAuthorization }): Promise<{ proposalId: string; applied: boolean; simulated: boolean; diff: DnsDiffLine[]; note: string }>;
  listPagesProjects(): Promise<PagesProject[]>;
}

export const SITE_GUARDS: GuardSpec<SiteConnector> = {
  // The owner approves the zone, the proposal and its exact diff (approval
  // kind dns_change). The diff is read back from the provider at request
  // and at use, so a changed proposal no longer matches.
  applyDnsChange: {
    method: 'site.applyDnsChange', classes: ['deploy', 'code_change'], budget: false,
    payload: async (i, adapter) => {
      const p = await (adapter as SiteConnector).getDnsProposal({ proposalId: String(i.proposalId ?? '') });
      return { accountRef: p.zoneId, target: p.proposalId, budgetMinor: 0, content: { diff: p.diff } };
    },
  },
};

interface State { zones: Zone[]; records: DnsRecord[]; proposals: DnsProposal[]; projects: PagesProject[] }

export class FixtureSite extends FixtureBase implements SiteConnector {
  readonly family = 'site' as const;
  private get st(): State {
    return this.world.bucket(this.scope, 'site', () => {
      const h = this.short();
      const zone: Zone = { id: `zone_${h}`, name: `client-${h}.example` };
      return {
        zones: [zone],
        records: [
          { id: `rec_${h}_1`, zoneId: zone.id, type: 'A', name: zone.name, content: '192.0.2.10', ttl: 300, proxied: true },
          { id: `rec_${h}_2`, zoneId: zone.id, type: 'CNAME', name: `www.${zone.name}`, content: zone.name, ttl: 300, proxied: true },
          { id: `rec_${h}_3`, zoneId: zone.id, type: 'TXT', name: zone.name, content: 'v=spf1 -all', ttl: 3600, proxied: false },
        ],
        proposals: [],
        projects: [{ id: `pages_${h}`, name: `client-${h}-site`, productionBranch: 'main', domains: [`www.client-${h}.example`] }],
      } satisfies State;
    });
  }
  private zone(id: string) { return this.st.zones.find((z) => z.id === id) ?? this.notFound(`Zone ${id}`); }

  async testConnection() {
    this.enter('site', 'testConnection');
    return { ok: true as const, account: `fixture-site-${this.short()}`, detail: `${this.st.zones.length} zone visible` };
  }
  async listZones() {
    this.enter('site', 'listZones');
    return this.st.zones.map((z) => ({ ...z }));
  }
  async readZoneRecords(i: { zoneId: string }) {
    this.enter('site', 'readZoneRecords');
    const z = this.zone(i.zoneId);
    return this.st.records.filter((r) => r.zoneId === z.id).map((r) => ({ ...r }));
  }
  async proposeDnsChange(i: { zoneId: string; changes: DnsChange[] }) {
    this.enter('site', 'proposeDnsChange');
    const z = this.zone(i.zoneId);
    if (!Array.isArray(i.changes) || !i.changes.length || i.changes.length > 50) this.invalid('Give 1–50 changes.');
    const diff: DnsDiffLine[] = i.changes.map((c) => {
      if (c.op === 'create') {
        if (!(DNS_TYPES as readonly string[]).includes(c.type)) this.invalid(`Record type must be one of ${DNS_TYPES.join(', ')}.`);
        if (c.name !== z.name && !c.name.endsWith(`.${z.name}`)) this.invalid(`${c.name} is outside the zone ${z.name}.`);
        return { op: 'create', before: null, after: { zoneId: z.id, type: c.type, name: c.name, content: c.content, ttl: c.ttl ?? 300, proxied: c.proxied ?? false } };
      }
      const rec = this.st.records.find((r) => r.id === c.recordId && r.zoneId === z.id) ?? this.notFound(`Record ${c.recordId}`);
      const { id: _id, ...rest } = rec;
      if (c.op === 'delete') return { op: 'delete', before: { ...rec }, after: null };
      if (c.op === 'update') return { op: 'update', before: { ...rec }, after: { ...rest, content: c.content ?? rec.content, ttl: c.ttl ?? rec.ttl, proxied: c.proxied ?? rec.proxied } };
      return this.invalid('op is create, update or delete.');
    });
    const p: DnsProposal = { proposalId: this.world.nextId('dns_proposal'), zoneId: z.id, diff, applied: false, createdAt: this.now().toISOString() };
    this.st.proposals.push(p);
    return structuredClone(p);
  }
  async getDnsProposal(i: { proposalId: string }) {
    this.enter('site', 'getDnsProposal');
    const p = this.st.proposals.find((x) => x.proposalId === i.proposalId) ?? this.notFound(`DNS proposal ${i.proposalId}`);
    return structuredClone(p);
  }
  async applyDnsChange(i: { proposalId: string; authorization: ConnectorAuthorization }) {
    this.enter('site', 'applyDnsChange');
    const p = this.st.proposals.find((x) => x.proposalId === i.proposalId) ?? this.notFound(`DNS proposal ${i.proposalId}`);
    return { proposalId: p.proposalId, applied: false, simulated: true, diff: structuredClone(p.diff), note: 'Fixture mode never applies DNS changes; the zone is unchanged.' };
  }
  async listPagesProjects() {
    this.enter('site', 'listPagesProjects');
    return structuredClone(this.st.projects);
  }
}
