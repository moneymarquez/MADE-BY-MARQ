import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx } from './context';
import { internal } from './authz';
import { canonCity, lie } from './lie-model';

// Places for city and radius search on Find leads (MB-4.10). Two sources:
//   - the seed list in the LIE package (town names by county, no
//     coordinates), always present;
//   - an optional Census places file the owner imports once with
//     scripts/lie/census_places.mjs (NDJSON at OPS_PLACES_FILE, default
//     ops/places/us-places.ndjson). It adds coordinates, so a city can be
//     the centre of a radius search and drawn on the map.
// Nothing is downloaded by the app. Without the file, a radius search needs
// a typed or map-picked point, and city search uses the seed list.

export interface Place { state: string; county: string | null; name: string; lat: number | null; lng: number | null; source: 'census_gazetteer' | 'seed_list'; vintage: string | null }
export interface Radius { lat: number; lng: number; miles: number; label?: string | null }

export const placesFile = () => process.env.OPS_PLACES_FILE || join(process.cwd(), 'ops', 'places', 'us-places.ndjson');

let cache: { path: string; mtime: number; places: Place[] } | null = null;
function filePlaces(): Place[] {
  const p = placesFile();
  if (!existsSync(p)) return [];
  const mtime = statSync(p).mtimeMs;
  if (cache && cache.path === p && cache.mtime === mtime) return cache.places;
  const places: Place[] = [];
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as Partial<Place>;
      if (typeof r.state !== 'string' || typeof r.name !== 'string' || typeof r.lat !== 'number' || typeof r.lng !== 'number') continue;
      places.push({ state: r.state, county: typeof r.county === 'string' ? r.county : null, name: canonCity(r.name) ?? r.name, lat: r.lat, lng: r.lng, source: 'census_gazetteer', vintage: typeof r.vintage === 'string' ? r.vintage : null });
    } catch { /* a bad line is skipped, not fatal */ }
  }
  cache = { path: p, mtime, places };
  return places;
}

const key = (state: string, name: string) => `${state}|${(canonCity(name) ?? name).toLowerCase()}`;

/** Every known place: the Census file first, then seed towns it lacks. */
export function allPlaces(): { source: 'census_file' | 'seed_list'; vintage: string | null; places: Place[] } {
  const file = filePlaces();
  const seen = new Set(file.map((p) => key(p.state, p.name)));
  const seed: Place[] = [];
  for (const [state, v] of Object.entries(lie().places_seed)) {
    for (const [county, towns] of Object.entries(v.counties)) {
      for (const t of towns) {
        const k = key(state, t);
        if (seen.has(k)) continue;
        seen.add(k);
        seed.push({ state, county, name: canonCity(t) ?? t, lat: null, lng: null, source: 'seed_list', vintage: null });
      }
    }
  }
  // A seed town the file has without a county takes the seed county.
  const seedCounty = new Map<string, string>();
  for (const [state, v] of Object.entries(lie().places_seed)) for (const [county, towns] of Object.entries(v.counties)) for (const t of towns) seedCounty.set(key(state, t), county);
  const merged = file.map((p) => (p.county ? p : { ...p, county: seedCounty.get(key(p.state, p.name)) ?? null }));
  return { source: file.length ? 'census_file' : 'seed_list', vintage: file[0]?.vintage ?? null, places: [...merged, ...seed] };
}

/** Great-circle distance in miles (haversine, mean Earth radius). */
export function milesBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 3958.8, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function inRadius(r: Radius, p: { lat?: number | null; lon?: number | null; lng?: number | null }): boolean {
  const lng = p.lng ?? p.lon;
  if (typeof p.lat !== 'number' || typeof lng !== 'number') return false;
  return milesBetween(r, { lat: p.lat, lng }) <= r.miles;
}

/** Places with coordinates inside the circle, nearest first. */
export function placesWithin(state: string | null, r: Radius) {
  return allPlaces().places
    .filter((p) => p.lat !== null && p.lng !== null && (!state || p.state === state))
    .map((p) => ({ ...p, miles: Math.round(milesBetween(r, { lat: p.lat!, lng: p.lng! }) * 10) / 10 }))
    .filter((p) => p.miles <= r.miles)
    .sort((a, b) => a.miles - b.miles);
}

/** Counties a radius search touches, from places with coordinates (their
 *  centroids). Empty when no place data has coordinates. It may miss a
 *  county the circle only grazes; the search then stays narrower, never
 *  wider, than the circle. */
export function radiusCounties(state: string, r: Radius): string[] {
  return [...new Set(placesWithin(state, r).map((p) => p.county).filter((c): c is string => !!c))].sort();
}

/** Town names of the given counties from the Census file (the seed list is
 *  already covered by territoryCities). */
export function fileTownsOf(state: string, counties: string[]): string[] {
  if (!counties.length) return [];
  const want = new Set(counties.map((c) => c.toLowerCase()));
  return allPlaces().places.filter((p) => p.source === 'census_gazetteer' && p.state === state && p.county && want.has(p.county.toLowerCase())).map((p) => p.name);
}

export function searchPlaces(ctx: Ctx, f: { state?: string; q?: string; limit?: number }) {
  internal(ctx);
  const all = allPlaces();
  const q = f.q?.trim().toLowerCase() ?? '';
  const rows = all.places
    .filter((p) => (!f.state || p.state === f.state) && (!q || p.name.toLowerCase().startsWith(q) || p.name.toLowerCase().includes(` ${q}`)))
    .sort((a, b) => a.state.localeCompare(b.state) || a.name.localeCompare(b.name))
    .slice(0, Math.min(f.limit ?? 200, 2000));
  return {
    source: all.source, vintage: all.vintage, coordinates: all.places.some((p) => p.lat !== null),
    note: all.source === 'census_file'
      ? `Census places (${all.vintage ?? 'vintage not recorded'}) with the seed list for towns it lacks.`
      : 'Seed list only: town names by county, no coordinates. Import the Census places file (owner task: scripts/lie/census_places.mjs) to centre a radius on a city and see cities on the map.',
    places: rows,
  };
}

/** A radius search with no county chosen is scoped (and permission-checked)
 *  to the counties the circle touches, when place coordinates are known.
 *  The result is never wider than the circle. Without coordinates the
 *  search stays state-wide and is checked against the whole state. */
export function withRadiusCounties<T extends { state: string; counties: string[]; radius?: Radius | null }>(body: T): T {
  if (!body.radius || body.counties.length) return body;
  const counties = radiusCounties(body.state, body.radius);
  return counties.length ? { ...body, counties } : body;
}
