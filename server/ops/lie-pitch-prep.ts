// Truthful, county-aware pitch prep (#76 §6). Deterministic: the same
// business, evidence and template version always give the same lines, so
// dialing never waits on an AI provider. No AI personalization is wired in;
// when one is, it must cache by `evidenceKey` and fall back to these lines.
import { createHash } from 'node:crypto';
import { lie } from './lie-model';
import { invalid } from './errors';

/** Claims about existing local clients that the studio has not verified.
 *  A pitch that says these is fabricating social proof, so templates and
 *  prepared lines may not contain them. */
const LOCAL_CLIENT_CLAIMS: RegExp[] = [
  /\b(i|we)\s+(help|helped|work with|worked with|serve|served)\s+(a lot of|lots of|many|dozens of|hundreds of|most of the|tons of)\s+[\w\s-]{0,30}\b(in|around|across)\b/i,
  /\bour\s+(clients|customers)\s+(in|around|across)\b/i,
  /\b(everyone|everybody|all the \w+)\s+(in|around)\s+[\w\s]{0,30}\b(uses|use|works with|work with)\s+us\b/i,
];

export function localClaimFound(text: string): string | null {
  for (const re of LOCAL_CLIENT_CLAIMS) { const m = text.match(re); if (m) return m[0]; }
  return null;
}

/** Refuses pitch text with an unverified local-client claim. */
export function assertTruthfulPitch(parts: Array<string | null | undefined>) {
  for (const p of parts) {
    const hit = p ? localClaimFound(p) : null;
    if (hit) throw invalid(`The pitch claims local clients ("${hit.trim()}"). Only say that when it is verified. Try "I'm reaching out to independent businesses in …" instead.`);
  }
}

export interface PrepInput {
  name: string; industry: string | null; town: string | null; county: string | null; countyBasis: 'listed' | 'derived' | null;
  state: string | null; findings: Array<{ recipe?: string; observed?: string; status?: string; strength?: number }>; mode: string | null;
}

export function industryPhrase(industry: string | null) {
  const label = industry ? (lie().industries as Record<string, { label: string }>)[industry]?.label : null;
  return label ? `${label.split('/')[0].trim().toLowerCase()} businesses` : 'local businesses';
}

/** The prepared lines a caller sees above the template opener. */
export function pitchPrep(i: PrepInput) {
  const what = industryPhrase(i.industry);
  const live = i.findings.filter((f) => f.status !== 'dismissed' && f.observed);
  const top = live[0] ?? null;
  const county = i.county ? (/county$/i.test(i.county) ? i.county : `${i.county} County`) : null;
  const where = county ?? (i.town ? i.town : null);
  const intro = where
    ? `I'm reaching out to independent ${what} in ${where}.`
    : `I'm reaching out to independent ${what} nearby.`;
  let noticed = top ? `I was researching local ${what} and noticed ${lowerFirst(top.observed!.replace(/\.$/, ''))}.` : null;
  // Prep never blocks dialing: a line that would carry a local-client claim is dropped, not thrown.
  if (noticed && localClaimFound(noticed)) noticed = null;
  return {
    intro, noticed,
    county: county ? { name: county, basis: i.countyBasis ?? 'derived', note: i.countyBasis === 'listed' ? 'County as the listing gave it.' : 'County worked out from the town; confirm on the call if it matters.' } : null,
    evidenceKey: createHash('sha256').update(JSON.stringify([i.name, i.industry, i.county, i.town, live.map((f) => [f.recipe ?? null, f.observed])])).digest('hex').slice(0, 16),
    source: 'template' as const,
    rule: 'Never claim existing local clients unless verified.',
  };
}

const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);
