import { normalizePhone, type RawCandidate } from './lie-model';

// OpenStreetMap via the Overpass API (issue #75): one bounded query for the
// chosen industries in a state, a city or a radius, turned into the same
// RawCandidate lines every extract uses. Data © OpenStreetMap contributors,
// ODbL; the attribution travels on every record. Chains (a brand tag) are
// dropped and records are deduplicated by phone.

/** Industry → OSM tag filters ([key, value]). Only well-established tags. */
export const OSM_TAGS: Record<string, Array<[string, string]>> = {
  plumbing: [['craft', 'plumber']],
  hvac: [['craft', 'hvac']],
  roofing: [['craft', 'roofer']],
  auto_repair: [['shop', 'car_repair']],
  garage_door: [['craft', 'garage_door']],
  electrical: [['craft', 'electrician']],
  landscaping: [['craft', 'gardener'], ['shop', 'garden_centre']],
  hauling: [['office', 'moving_company']],
  upholstery: [['craft', 'upholsterer']],
  cleaning: [['shop', 'dry_cleaning'], ['craft', 'cleaning']],
  pest_control: [['craft', 'pest_control']],
  restoration: [['craft', 'restoration']],
  contractor: [['craft', 'builder'], ['office', 'construction_company']],
  home_services: [['craft', 'carpenter'], ['craft', 'tiler'], ['craft', 'floorer']],
  equipment_service: [['shop', 'equipment_rental'], ['craft', 'mechanic']],
  rental: [['shop', 'rental'], ['amenity', 'car_rental']],
  events: [['craft', 'caterer'], ['shop', 'party']],
  personal_care: [['shop', 'hairdresser'], ['shop', 'beauty'], ['shop', 'massage'], ['amenity', 'barber']],
  locksmith: [['shop', 'locksmith'], ['craft', 'locksmith']],
  auto_detailing: [['amenity', 'car_wash'], ['shop', 'car_detailing']],
  photography: [['craft', 'photographer'], ['shop', 'photo'], ['craft', 'photographic_studio']],
  tattoo: [['shop', 'tattoo']],
  painting: [['craft', 'painter']],
  pressure_washing: [['craft', 'pressure_washing']],
  handyman: [['craft', 'handyman']],
};

export interface PullScope { state: string; city?: string | null; radius?: { lat: number; lng: number; miles: number } | null; industries: string[] }

const q = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** Overpass QL for the scope: `out center tags` so ways and relations have a point. */
export function overpassQuery(s: PullScope, timeoutSec = 90): string {
  const filters = s.industries.flatMap((ind) => (OSM_TAGS[ind] ?? []).map(([k, v]) => ({ ind, k, v })));
  if (!filters.length) throw new Error('No OpenStreetMap tags are known for the chosen industries.');
  const head = `[out:json][timeout:${timeoutSec}];\narea["ISO3166-2"=${q(`US-${s.state}`)}]["admin_level"="4"]->.st;\n`;
  let scope: string, areaLine = '';
  if (s.radius) scope = `(around:${Math.round(s.radius.miles * 1609.344)},${s.radius.lat},${s.radius.lng})`;
  else if (s.city) { areaLine = `area["name"=${q(s.city)}]["boundary"="administrative"](area.st)->.a;\n`; scope = '(area.a)'; }
  else scope = '(area.st)';
  const body = filters.map((f) => `  nwr["${f.k}"=${q(f.v)}]["name"]${scope};`).join('\n');
  return `${head}${areaLine}(\n${body}\n);\nout center tags;`;
}

interface OsmElement { type: 'node' | 'way' | 'relation'; id: number; lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> }

/** Which chosen industry a tagged element belongs to (first match). */
function industryOf(tags: Record<string, string>, industries: string[]): string | null {
  for (const ind of industries) for (const [k, v] of OSM_TAGS[ind] ?? []) if (tags[k] === v) return ind;
  return null;
}

/** Overpass JSON → RawCandidate lines (brands dropped, deduped by phone). */
export function osmToCandidates(json: { elements?: OsmElement[]; osm3s?: { timestamp_osm_base?: string } }, s: PullScope, pulledAt: Date): { rows: RawCandidate[]; dropped: { brand: number; duplicate_phone: number; no_industry: number } } {
  const release = (json.osm3s?.timestamp_osm_base ?? pulledAt.toISOString()).slice(0, 10);
  const seenPhone = new Set<string>();
  const rows: RawCandidate[] = [];
  const dropped = { brand: 0, duplicate_phone: 0, no_industry: 0 };
  for (const e of json.elements ?? []) {
    const t = e.tags ?? {};
    if (!t.name) continue;
    const industry = industryOf(t, s.industries);
    if (!industry) { dropped.no_industry++; continue; }
    if (t.brand || t['brand:wikidata']) { dropped.brand++; continue; }
    const phones = [t.phone, t['contact:phone'], t['phone:mobile']].filter(Boolean).flatMap((p) => p!.split(';')).map((p) => p.trim()).filter(Boolean);
    const phone = normalizePhone(phones[0]);
    if (phone) {
      if (seenPhone.has(phone)) { dropped.duplicate_phone++; continue; }
      seenPhone.add(phone);
    }
    const websites = [t.website, t['contact:website'], t.url].filter((w): w is string => !!w && /^https?:\/\//i.test(w));
    const socials = [t['contact:facebook'], t['contact:instagram']].filter((w): w is string => !!w);
    const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
    rows.push({
      source: 'osm', release, source_id: `osm:${e.type}/${e.id}`, region: `${s.city ? `${s.city}, ` : ''}${s.state}`,
      name: t.name.trim().slice(0, 200), industry, categories: Object.entries(t).filter(([k]) => ['craft', 'shop', 'amenity', 'office'].includes(k)).map(([k, v]) => `${k}=${v}`),
      confidence: null, operating_status: t['disused:shop'] || t['abandoned'] ? 'permanently_closed' : null, brand: null,
      websites, phones: phone ? [phone] : [], socials,
      address: { freeform: [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ') || null, locality: t['addr:city'] ?? null, postcode: t['addr:postcode'] ?? null, region: s.state, country: 'US' },
      ...(typeof lat === 'number' && typeof lon === 'number' ? { lat, lon } : {}),
      attribution: [{ dataset: 'OpenStreetMap', license: 'ODbL-1.0', property: '© OpenStreetMap contributors', update_time: json.osm3s?.timestamp_osm_base ?? null }],
    });
  }
  return { rows, dropped };
}

export const DEFAULT_OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
export function overpassMirrors(env: Record<string, string | undefined> = process.env): string[] {
  const list = (env.OPS_OVERPASS_URLS ?? '').split(',').map((s) => s.trim()).filter((s) => /^https:\/\//.test(s));
  return list.length ? list : DEFAULT_OVERPASS;
}

/** POST the query to each mirror in turn, retrying a busy mirror (429,
 *  5xx, timeout) with backoff before moving on. */
export async function fetchOverpass(query: string, mirrors: string[], fetchImpl: typeof fetch, opts: { attempts?: number; backoffMs?: number; timeoutMs?: number; sleep?: (ms: number) => Promise<void> } = {}) {
  const attempts = opts.attempts ?? 2, backoff = opts.backoffMs ?? 4000, timeout = opts.timeoutMs ?? 120_000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const errors: string[] = [];
  for (const mirror of mirrors) {
    for (let a = 0; a < attempts; a++) {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), timeout);
      try {
        const r = await fetchImpl(mirror, { method: 'POST', signal: ac.signal, headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'MadeByMarqOps/1.0 (lead research; bounded queries)' }, body: `data=${encodeURIComponent(query)}` });
        if (r.ok) return { json: (await r.json()) as { elements?: OsmElement[]; osm3s?: { timestamp_osm_base?: string }; remark?: string }, mirror };
        errors.push(`${new URL(mirror).host}: HTTP ${r.status}`);
        if (r.status !== 429 && r.status < 500) break; // a bad query will not improve on retry
      } catch (e) {
        errors.push(`${new URL(mirror).host}: ${(e as Error).name === 'AbortError' ? 'timeout' : 'network error'}`);
      } finally { clearTimeout(t); }
      if (a < attempts - 1) await sleep(backoff * (a + 1));
    }
  }
  throw new Error(`Every Overpass mirror failed (${errors.join('; ')}).`);
}
