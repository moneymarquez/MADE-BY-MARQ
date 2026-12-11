#!/usr/bin/env node
// Census places import for Find leads (MB-4.10: city search and radius
// search). The owner runs this once per Census vintage; the app never
// downloads anything. It converts two public Census Bureau files into the
// NDJSON the ops server reads (OPS_PLACES_FILE, default
// ops/places/us-places.ndjson):
//
//   1. Gazetteer places file (coordinates), tab separated, e.g.
//      2023_Gaz_place_national.txt from
//      https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.html
//      Columns used: USPS, GEOID, NAME, INTPTLAT, INTPTLONG.
//   2. Optional "places by county" relationship file (county names), pipe
//      separated, e.g. national_place_by_county2020.txt from
//      https://www.census.gov/library/reference/code-lists/ansi.html
//      Columns used: STATE, STATEFP, PLACEFP, COUNTYNAME.
//      A place in several counties is listed with the first county.
//
// Usage (no network, no database):
//   node scripts/lie/census_places.mjs --gazetteer 2023_Gaz_place_national.txt \
//     [--by-county national_place_by_county2020.txt] [--states UT,FL] \
//     --vintage 2023 --out ops/places/us-places.ndjson
//
// Census files are public domain (US Government work). Keep the vintage so
// every search records which release it used.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Legal/statistical area suffixes the Gazetteer appends to NAME.
const LSAD = / (city and borough|consolidated government|unified government|metropolitan government|metro government|urban county|city|town|village|borough|CDP|municipality|comunidad|zona urbana)( \(balance\))?$/i;

export function placeName(raw) {
  return String(raw ?? '').trim().replace(LSAD, '').replace(/\s+/g, ' ').trim();
}

function rows(text, sep) {
  const lines = String(text).split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const head = lines[0].split(sep).map((h) => h.trim().toUpperCase());
  return lines.slice(1).map((l) => {
    const cells = l.split(sep);
    return Object.fromEntries(head.map((h, i) => [h, (cells[i] ?? '').trim()]));
  });
}

/** STATEFP+PLACEFP (the place GEOID) → county name without " County". */
export function parseByCounty(text) {
  const out = new Map();
  for (const r of rows(text, '|')) {
    const geoid = `${r.STATEFP ?? ''}${r.PLACEFP ?? ''}`;
    if (!/^\d{7}$/.test(geoid) || out.has(geoid)) continue;
    const county = (r.COUNTYNAME ?? '').replace(/ (County|Parish|Borough|Census Area|Municipality|city and borough)$/i, '').trim();
    if (county) out.set(geoid, county);
  }
  return out;
}

/** Gazetteer rows → place records. Rows without valid coordinates are dropped. */
export function parseGazetteer(text, opts = {}) {
  const states = opts.states ? new Set(opts.states) : null;
  const counties = opts.counties ?? new Map();
  const vintage = String(opts.vintage ?? 'unknown');
  const out = [];
  for (const r of rows(text, '\t')) {
    const state = (r.USPS ?? '').toUpperCase();
    const lat = Number(r.INTPTLAT), lng = Number(r.INTPTLONG);
    const name = placeName(r.NAME);
    if (!/^[A-Z]{2}$/.test(state) || !name || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
    if (states && !states.has(state)) continue;
    out.push({ state, county: counties.get(r.GEOID) ?? null, name, lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, geoid: r.GEOID || null, source: 'census_gazetteer', vintage });
  }
  return out.sort((a, b) => a.state.localeCompare(b.state) || a.name.localeCompare(b.name));
}

export function toNdjson(places) {
  return places.map((p) => JSON.stringify(p)).join('\n') + (places.length ? '\n' : '');
}

function main(argv) {
  const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const gaz = arg('--gazetteer'), out = arg('--out');
  if (!gaz || !out) {
    console.error('Usage: node scripts/lie/census_places.mjs --gazetteer FILE [--by-county FILE] [--states UT,FL] [--vintage 2023] --out ops/places/us-places.ndjson');
    process.exit(2);
  }
  const byCounty = arg('--by-county');
  const counties = byCounty ? parseByCounty(readFileSync(byCounty, 'utf8')) : new Map();
  const places = parseGazetteer(readFileSync(gaz, 'utf8'), { counties, vintage: arg('--vintage') ?? 'unknown', states: arg('--states')?.split(',').map((s) => s.trim().toUpperCase()) });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, toNdjson(places));
  const withCounty = places.filter((p) => p.county).length;
  console.log(`Wrote ${places.length} places (${withCounty} with a county) to ${out}.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main(process.argv.slice(2));
