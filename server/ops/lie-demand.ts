import type { Ctx } from './context';
import { many, tx } from './db';
import { internal, requireRole } from './authz';
import { audit } from './audit';
import { conflict } from './errors';

// Demand Opportunities (master brief §4): dated public events that create
// demand for trades in specific counties, shown as a separate overlay on
// the Find leads map. The provider is chosen by OPS_LIE_DEMAND:
//   off (default)  nothing is fetched; the overlay explains how to enable it
//   fixture        a fixed test event (tests and the labelled preview only)
//   noaa           National Weather Service active alerts (api.weather.gov),
//                  fetched only when an owner or manager presses Refresh.
// Production keeps it off until the owner approves (owner task in ws-1.md).

export interface DemandEvent {
  externalId: string; eventType: string; headline: string; description: string | null; sourceUrl: string; severity: string | null;
  startsAt: string | null; endsAt: string | null; countyFips: string[]; industries: string[];
}
export interface DemandProvider { key: 'fixture' | 'noaa'; alerts(state: string): Promise<DemandEvent[]> }

/** Which trades a weather event plausibly creates demand for. */
export function industriesFor(eventType: string): string[] {
  const e = eventType.toLowerCase();
  const out = new Set<string>();
  if (/hail|thunderstorm|tornado|hurricane|tropical|wind/.test(e)) ['roofing', 'restoration', 'contractor'].forEach((x) => out.add(x));
  if (/flood|rain/.test(e)) ['restoration', 'plumbing', 'cleaning'].forEach((x) => out.add(x));
  if (/winter|freeze|frost|cold|blizzard|ice|snow/.test(e)) ['hvac', 'plumbing', 'garage_door'].forEach((x) => out.add(x));
  if (/heat/.test(e)) ['hvac', 'electrical'].forEach((x) => out.add(x));
  if (/fire|smoke|red flag/.test(e)) ['restoration', 'cleaning', 'landscaping'].forEach((x) => out.add(x));
  if (/wind/.test(e)) out.add('landscaping');
  return [...out];
}

export function fixtureDemand(): DemandProvider {
  return {
    key: 'fixture',
    async alerts(state) {
      if (state !== 'UT') return [];
      // A storm that is always current (started yesterday, ends in two days,
      // on the hour), so the fixture never expires under a real clock.
      const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
      return [{
        externalId: 'fixture-ut-winter-1', eventType: 'Winter Storm Warning', headline: 'FIXTURE: Winter Storm Warning for Salt Lake and Utah counties',
        description: 'Test fixture event. Heavy snow and hard freeze expected.', sourceUrl: 'https://www.weather.gov/slc/', severity: 'Moderate',
        startsAt: new Date(hour - 24 * 3_600_000).toISOString(), endsAt: new Date(hour + 48 * 3_600_000).toISOString(), countyFips: ['49035', '49049'], industries: industriesFor('Winter Storm Warning'),
      }];
    },
  };
}

/** NWS active alerts for one state. Not called unless OPS_LIE_DEMAND=noaa
 *  and someone presses Refresh. Free, no key; NWS asks for a User-Agent. */
export function noaaDemand(fetchImpl: typeof fetch = globalThis.fetch): DemandProvider {
  return {
    key: 'noaa',
    async alerts(state) {
      const r = await fetchImpl(`https://api.weather.gov/alerts/active?area=${encodeURIComponent(state)}`, { headers: { accept: 'application/geo+json', 'user-agent': 'MadeByMarqOps/1.0 (demand overlay)' } });
      if (!r.ok) throw new Error(`NWS answered ${r.status}`);
      const j = (await r.json()) as { features?: Array<{ properties: Record<string, unknown> }> };
      return (j.features ?? []).map(({ properties: p }) => {
        const same = ((p.geocode as { SAME?: string[] } | undefined)?.SAME ?? []).map((s) => s.slice(-5)).filter((s) => /^\d{5}$/.test(s));
        const type = String(p.event ?? 'Alert');
        return {
          externalId: String(p.id ?? p['@id']), eventType: type, headline: String(p.headline ?? type), description: p.description ? String(p.description).slice(0, 2000) : null,
          sourceUrl: String(p['@id'] ?? 'https://alerts.weather.gov/'), severity: p.severity ? String(p.severity) : null,
          startsAt: (p.onset ?? p.effective ?? null) as string | null, endsAt: (p.ends ?? p.expires ?? null) as string | null, countyFips: same, industries: industriesFor(type),
        };
      });
    },
  };
}

let override: DemandProvider | null | undefined;
/** Tests swap the provider; production reads OPS_LIE_DEMAND. */
export function setDemandProvider(p: DemandProvider | null | undefined) { override = p; }
export function demandProvider(): DemandProvider | null {
  if (override !== undefined) return override;
  const mode = (process.env.OPS_LIE_DEMAND ?? 'off').toLowerCase();
  return mode === 'fixture' ? fixtureDemand() : mode === 'noaa' ? noaaDemand() : null;
}

const SETUP = [
  'The owner approves the National Weather Service alerts feed (api.weather.gov: free, public, no key) as a demand source.',
  'Set OPS_LIE_DEMAND=noaa on the ops server and restart it.',
  'Open Find leads, pick a state and press Refresh demand. Events are stored with their source link and dates; nothing contacts anyone.',
];

export async function demand(ctx: Ctx, state: string) {
  const m = internal(ctx);
  const p = demandProvider();
  const events = await many(ctx.db, `select id, provider, event_type, headline, description, source_url, severity, starts_at, ends_at, county_fips, industries, fetched_at
      from ops.lie_demand_events where organization_id=$1 and state=$2 and (ends_at is null or ends_at > $3) order by starts_at desc nulls last limit 50`, [m.organizationId, state, ctx.now()]);
  return { enabled: Boolean(p), provider: p?.key ?? 'off', fixture: p?.key === 'fixture', events: p ? events : [], setup: p ? [] : SETUP,
    reason: p ? null : 'The demand overlay is off. No outside source is checked until the owner turns it on.' };
}

export async function refreshDemand(ctx: Ctx, state: string) {
  const m = requireRole(ctx, 'owner', 'manager');
  const p = demandProvider();
  if (!p) throw conflict('demand_off', 'The demand overlay is off (OPS_LIE_DEMAND). See the setup steps.');
  const events = await p.alerts(state);
  return tx(ctx.db, async (c) => {
    for (const e of events) {
      await c.query(`insert into ops.lie_demand_events (organization_id, provider, external_id, event_type, headline, description, source_url, severity, starts_at, ends_at, state, county_fips, industries)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
        on conflict (organization_id, provider, external_id) do update set headline=excluded.headline, description=excluded.description, severity=excluded.severity,
          ends_at=excluded.ends_at, county_fips=excluded.county_fips, industries=excluded.industries, fetched_at=now()`,
      [m.organizationId, p.key, e.externalId, e.eventType, e.headline, e.description, e.sourceUrl, e.severity, e.startsAt, e.endsAt, state, e.countyFips, e.industries]);
    }
    await audit(c, ctx, { action: 'lie.demand_refresh', subjectType: 'organization', subjectId: m.organizationId, outcome: 'succeeded', metadata: { provider: p.key, state, events: events.length } });
    return { provider: p.key, events: events.length };
  });
}
