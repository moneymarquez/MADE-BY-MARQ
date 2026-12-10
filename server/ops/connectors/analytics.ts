import { FixtureBase, seedInt, seedOf, type ConnectorAdapterBase, type GuardSpec } from './base';

// Web-analytics capability (first vendor in mind: Google Analytics 4 Data
// API, runReport). Every vendor capability is UNVERIFIED here.

export const ANALYTICS_METRICS = ['sessions', 'activeUsers', 'conversions'] as const;
export const ANALYTICS_DIMENSIONS = ['date', 'channel'] as const;
export type AnalyticsMetric = (typeof ANALYTICS_METRICS)[number];
export type AnalyticsDimension = (typeof ANALYTICS_DIMENSIONS)[number];

export interface AnalyticsProperty { id: string; displayName: string; timezone: string; currency: string }
export interface ReportRequest { propertyId: string; startDate: string; endDate: string; metrics: AnalyticsMetric[]; dimensions?: AnalyticsDimension[] }
export interface ReportResult { propertyId: string; dimensions: AnalyticsDimension[]; metrics: AnalyticsMetric[]; rows: Array<{ dimensions: string[]; values: number[] }>; totals: number[] }

export interface AnalyticsConnector extends ConnectorAdapterBase {
  readonly family: 'analytics';
  listProperties(): Promise<AnalyticsProperty[]>;
  runReport(r: ReportRequest): Promise<ReportResult>;
}

export const ANALYTICS_GUARDS: GuardSpec<AnalyticsConnector> = {};

const DAY = 86_400_000;
const CHANNELS = ['organic_search', 'direct', 'paid_social', 'referral'];

export class FixtureAnalytics extends FixtureBase implements AnalyticsConnector {
  readonly family = 'analytics' as const;
  private get props(): AnalyticsProperty[] {
    return this.world.bucket(this.scope, 'analytics', () => {
      const s = this.seed();
      return [{ id: `properties/${100000 + seedInt(s, 0, 899999)}`, displayName: `Client ${this.short()} website`, timezone: 'America/Denver', currency: 'USD' }];
    });
  }

  async testConnection() {
    this.enter('analytics', 'testConnection');
    return { ok: true as const, account: `fixture-analytics-${this.short()}`, detail: `${this.props.length} property visible` };
  }
  async listProperties() {
    this.enter('analytics', 'listProperties');
    return this.props.map((p) => ({ ...p }));
  }
  async runReport(r: ReportRequest) {
    this.enter('analytics', 'runReport');
    const p = this.props.find((x) => x.id === r.propertyId) ?? this.notFound(`Analytics property ${r.propertyId}`);
    const dims = r.dimensions ?? [];
    if (!r.metrics.length || r.metrics.some((m) => !(ANALYTICS_METRICS as readonly string[]).includes(m))) this.invalid(`Metrics must be some of ${ANALYTICS_METRICS.join(', ')}.`);
    if (dims.some((d) => !(ANALYTICS_DIMENSIONS as readonly string[]).includes(d))) this.invalid(`Dimensions must be some of ${ANALYTICS_DIMENSIONS.join(', ')}.`);
    const start = Date.parse(`${r.startDate}T00:00:00Z`);
    const end = Date.parse(`${r.endDate}T00:00:00Z`);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > 92 * DAY) this.invalid('Use YYYY-MM-DD dates, start before end, at most 92 days.');
    const dates: string[] = [];
    for (let t = start; t <= end; t += DAY) dates.push(new Date(t).toISOString().slice(0, 10));
    const keys: string[][] = [];
    const wantDate = dims.includes('date');
    const wantChannel = dims.includes('channel');
    for (const d of wantDate ? dates : ['*']) for (const c of wantChannel ? CHANNELS : ['*']) keys.push([...(wantDate ? [d] : []), ...(wantChannel ? [c] : [])]);
    const value = (metric: string, d: string, c: string) => {
      const s = seedOf(p.id, metric, d, c);
      return metric === 'conversions' ? seedInt(s, 0, 5) : metric === 'activeUsers' ? 10 + seedInt(s, 0, 90) : 20 + seedInt(s, 0, 180);
    };
    const rows = keys.map((k) => {
      const ds = wantDate ? [k[0]] : dates;
      const cs = wantChannel ? [k[wantDate ? 1 : 0]] : CHANNELS;
      return { dimensions: k, values: r.metrics.map((m) => ds.reduce((a, d) => a + cs.reduce((b, c) => b + value(m, d, c), 0), 0)) };
    });
    const totals = r.metrics.map((_, i) => rows.reduce((a, row) => a + row.values[i], 0));
    return { propertyId: p.id, dimensions: dims, metrics: r.metrics, rows, totals };
  }
}
