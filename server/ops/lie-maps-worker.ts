import { lie, normalizePhone, type RawCandidate } from './lie-model';
import type { PullScope } from './lie-osm';
import { stateCode } from './us-states';

// Client for the self-hosted google-maps-scraper worker (gosom, REST API;
// issue #75). The worker runs in its own container with its own memory cap;
// this app only creates a job, polls it and downloads the CSV, then turns
// rows into RawCandidate lines (source 'gmaps') with the listed rating and
// review count. Owner-only, behind OPS_FLAG_LIE_MAPS_PULL and
// OPS_MAPS_SCRAPER_URL. Reviews and ratings are copied as listed, never
// generated.

export interface MapsWorker { base: string; token?: string; fetchImpl: typeof fetch }
const headers = (w: MapsWorker) => ({ 'content-type': 'application/json', ...(w.token ? { authorization: `Bearer ${w.token}` } : {}) });

/** Search phrases: each industry's label and synonyms, in the city (or the
 *  state when no city), e.g. "barber in Mesa, AZ". Capped at 12. */
export function mapsKeywords(s: PullScope): string[] {
  const p = lie();
  const where = s.city ? `${s.city}, ${s.state}` : s.state;
  const out: string[] = [];
  for (const ind of s.industries) {
    const i = p.industries[ind];
    if (!i) continue;
    for (const term of [...new Set([...(i.synonyms ?? []).slice(0, 2), i.label.split('/')[0].trim().toLowerCase()])]) out.push(`${term} in ${where}`);
  }
  return [...new Set(out)].slice(0, 12);
}

export async function createMapsJob(w: MapsWorker, s: PullScope, name: string): Promise<string> {
  const body: Record<string, unknown> = { name, keywords: mapsKeywords(s), lang: 'en', depth: 1, zoom: 13, fast_mode: false, email: false, max_time: 1800 };
  if (s.radius) Object.assign(body, { lat: String(s.radius.lat), lon: String(s.radius.lng), radius: Math.round(s.radius.miles * 1609.344) });
  const r = await w.fetchImpl(new URL('/api/v1/jobs', w.base), { method: 'POST', headers: headers(w), body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`The maps scraper refused the job (HTTP ${r.status}).`);
  const j = (await r.json()) as { id?: string; ID?: string };
  const id = j.id ?? j.ID;
  if (!id || !/^[A-Za-z0-9-]{1,80}$/.test(id)) throw new Error('The maps scraper returned no job id.');
  return id;
}

/** 'done' | 'pending' | 'failed' from the worker's job record. */
export async function mapsJobStatus(w: MapsWorker, id: string): Promise<'done' | 'pending' | 'failed'> {
  const r = await w.fetchImpl(new URL(`/api/v1/jobs/${encodeURIComponent(id)}`, w.base), { headers: headers(w) });
  if (!r.ok) throw new Error(`The maps scraper job could not be read (HTTP ${r.status}).`);
  const j = (await r.json()) as { status?: string; Status?: string };
  const st = String(j.status ?? j.Status ?? '').toLowerCase();
  return st === 'ok' || st === 'done' || st === 'completed' ? 'done' : st === 'failed' || st === 'error' ? 'failed' : 'pending';
}

export async function downloadMapsCsv(w: MapsWorker, id: string): Promise<string> {
  const r = await w.fetchImpl(new URL(`/api/v1/jobs/${encodeURIComponent(id)}/download`, w.base), { headers: headers(w) });
  if (!r.ok) throw new Error(`The maps scraper results could not be downloaded (HTTP ${r.status}).`);
  const text = await r.text();
  if (text.length > 50_000_000) throw new Error('The maps scraper results are larger than 50 MB; narrow the search.');
  return text;
}

/** RFC 4180 CSV (quoted fields, doubled quotes, newlines inside quotes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], f = '', i = 0, quoted = false;
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i += 2; continue; } quoted = false; i++; continue; }
      f += ch; i++; continue;
    }
    if (ch === '"') { quoted = true; i++; continue; }
    if (ch === ',') { row.push(f); f = ''; i++; continue; }
    if (ch === '\n' || ch === '\r') { row.push(f); f = ''; if (row.some((x) => x !== '')) rows.push(row); row = []; if (ch === '\r' && text[i + 1] === '\n') i++; i++; continue; }
    f += ch; i++;
  }
  row.push(f);
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

/** Which chosen industry a listing belongs to, from its category and the
 *  industry synonyms; the first chosen industry when nothing matches (the
 *  keyword that found it named that industry). */
function industryFor(category: string, title: string, industries: string[]): string {
  const p = lie();
  const hay = `${category} ${title}`.toLowerCase();
  for (const ind of industries) {
    const i = p.industries[ind];
    if (!i) continue;
    if ([...(i.synonyms ?? []), i.label.toLowerCase()].some((t) => t && hay.includes(t.toLowerCase()))) return ind;
  }
  return industries[0];
}

/** Scraper CSV → RawCandidate lines (deduplicated by phone, then by place id). */
export function mapsCsvToCandidates(csv: string, s: PullScope, pulledAt: Date): RawCandidate[] {
  const [head, ...body] = parseCsv(csv);
  if (!head) return [];
  const col = (n: string) => head.findIndex((h) => h.trim().toLowerCase() === n);
  const c = { title: col('title'), category: col('category'), address: col('address'), website: col('website'), phone: col('phone'), reviews: col('review_count'), rating: col('review_rating'),
    lat: col('latitude'), lon: col('longitude'), cid: col('cid'), dataId: col('data_id'), link: col('link'), status: col('status'), complete: col('complete_address'), owner: col('owner') };
  const release = pulledAt.toISOString().slice(0, 10);
  const seen = new Set<string>();
  const out: RawCandidate[] = [];
  for (const r of body) {
    const get = (i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');
    const title = get(c.title);
    if (!title) continue;
    const id = get(c.cid) || get(c.dataId) || get(c.link);
    const phone = normalizePhone(get(c.phone));
    const key = phone ?? `id:${id}`;
    if (!id && !phone) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    let addr: { city?: string; postal_code?: string; state?: string; street?: string } = {};
    try { const j = get(c.complete) ? JSON.parse(get(c.complete)) : null; if (j && typeof j === 'object') addr = j; } catch { /* free-form only */ }
    const region = stateCode(addr.state) ?? s.state;
    if (region !== s.state) continue; // a result across the state line is out of scope
    const website = get(c.website);
    const rating = Number(get(c.rating)), reviews = Number(get(c.reviews));
    const lat = Number(get(c.lat)), lon = Number(get(c.lon));
    const closed = /permanently closed/i.test(get(c.status));
    // #79: the profile's "owner" field ({id, name, link}); stored as listed, unverified.
    let googleOwner: string | null = null;
    try { const o = get(c.owner) ? JSON.parse(get(c.owner)) : null; if (o && typeof o.name === 'string') googleOwner = o.name.trim().slice(0, 120) || null; } catch { /* not JSON: ignore */ }
    out.push({
      source: 'gmaps', release, source_id: `gmaps:${id || phone}`, region: `${s.city ? `${s.city}, ` : ''}${s.state}`,
      name: title.slice(0, 200), industry: industryFor(get(c.category), title, s.industries), categories: get(c.category) ? [get(c.category).slice(0, 80)] : [],
      confidence: null, operating_status: closed ? 'permanently_closed' : null, brand: null,
      websites: /^https?:\/\//i.test(website) ? [website] : [], phones: phone ? [phone] : [], socials: [],
      address: { freeform: addr.street ?? (get(c.address) || null), locality: addr.city ?? null, postcode: addr.postal_code ?? null, region, country: 'US' },
      rating: Number.isFinite(rating) && rating > 0 && rating <= 5 ? rating : null, review_count: Number.isInteger(reviews) && reviews >= 0 ? reviews : null,
      ...(Number.isFinite(lat) && Number.isFinite(lon) && (lat !== 0 || lon !== 0) ? { lat, lon } : {}),
      ...(googleOwner ? { google_owner: googleOwner, google_link: /^https:\/\//.test(get(c.link)) ? get(c.link).slice(0, 500) : null } : {}),
      attribution: [{ dataset: 'Google Maps listing (self-hosted scraper)', license: 'Listing data; display terms apply', property: 'Google Maps', update_time: pulledAt.toISOString() }],
    });
  }
  return out;
}
