import type { Ctx } from './context';
import { many, one, tx } from './db';
import { internal } from './authz';
import { audit } from './audit';
import { conflict, invalid, notFound } from './errors';
import type { LieProviders } from './lie-providers';
import { businessName, ownDomain } from './lie-model';

// "Confirmed no website" (MB-5.5). A missing website field in a listing is
// never proof. A business is shown as confirmed to have no (working)
// website only on dated evidence, each item with its source:
//   rep_confirmation      the rep heard it from the business on a call
//   dead_site_check       the listed website was fetched and is gone
//   provider_observation  website research looked for the business's site
//                         (domain candidates from its name) and found none
// The last two go through the LIE research provider: fixture in tests,
// live only when OPS_FLAG_LIE_WEB_RESEARCH is on, off otherwise (then the
// check is refused and nothing is recorded). Records are append-only; the
// newest decisive item wins.

export type WebsiteResult = 'no_website' | 'has_website' | 'inconclusive';
export interface WebsiteEvidence { kind: string; result: WebsiteResult; source: string; url: string | null; observed_at: Date | string }

/** The verdict from the evidence (newest decisive item first). */
export function websiteVerdict(listedWebsite: string | null, items: WebsiteEvidence[]) {
  const decisive = [...items].filter((i) => i.result !== 'inconclusive').sort((a, b) => +new Date(b.observed_at) - +new Date(a.observed_at));
  const top = decisive[0];
  if (top?.result === 'no_website') return { state: 'confirmed_none' as const, basis: top, listedSiteDead: Boolean(listedWebsite) };
  if (top?.result === 'has_website' || listedWebsite) return { state: 'has_site' as const, basis: top ?? null, listedSiteDead: false };
  return { state: 'none_found' as const, basis: null, listedSiteDead: false };
}

async function business(ctx: Ctx, id: string) {
  const m = internal(ctx);
  const b = await one<{ id: string; name: string; hq_city: string | null; state: string | null; website: string | null }>(ctx.db,
    `select id, name, hq_city, state, website from ops.lie_businesses where id=$1 and organization_id=$2`, [id, m.organizationId]);
  if (!b) throw notFound('business');
  return { m, b };
}

export async function websiteEvidence(ctx: Ctx, businessId: string) {
  const { m, b } = await business(ctx, businessId);
  const [checks, discovery] = await Promise.all([
    many<WebsiteEvidence & { id: string; detail: unknown; note: string | null; recorded_by: string | null }>(ctx.db,
      `select w.id, w.kind, w.result, w.source, w.url, w.observed_at, w.detail, w.note, coalesce(mm.display_name, mm.email) recorded_by
         from ops.lie_website_checks w left join ops.memberships mm on mm.id=w.recorded_by
        where w.organization_id=$1 and w.business_id=$2 order by w.observed_at desc limit 50`, [m.organizationId, businessId]),
    // Discovery runs already fetched the listed website: a not-found home page is a dead-site result.
    many<{ id: string; url: string; outcome: string; http_status: number | null; checked_at: Date }>(ctx.db,
      `select id, url, outcome, http_status, checked_at from ops.lie_evidence where organization_id=$1 and business_id=$2 and kind='website' and url is not null
         and outcome in ('ok','not_found') order by checked_at desc limit 10`, [m.organizationId, businessId]),
  ]);
  const fromRuns: Array<WebsiteEvidence & { id: string; detail: unknown; note: null; recorded_by: null }> = discovery
    .filter((e) => b.website && ownDomain(e.url) === ownDomain(b.website))
    .map((e) => ({ id: e.id, kind: 'dead_site_check', result: e.outcome === 'ok' ? 'has_website' : 'no_website', source: `Discovery run fetched ${e.url}${e.http_status ? ` (HTTP ${e.http_status})` : ''}`,
      url: e.url, observed_at: e.checked_at, detail: { from: 'discovery_run' }, note: null, recorded_by: null }));
  const items = [...checks, ...fromRuns].sort((x, y) => +new Date(y.observed_at) - +new Date(x.observed_at));
  return {
    business: { id: b.id, name: b.name, website: b.website },
    verdict: websiteVerdict(b.website, items),
    items,
    research: ctx.providers.lie.fetchMode,
    rule: 'Confirmed only on dated evidence: the business told a rep, the listed site is gone, or website research found no site. The newest decisive item wins. A listing with no website field is not proof.',
  };
}

export async function recordRepConfirmation(ctx: Ctx, businessId: string, i: { result: 'no_website' | 'has_website'; url?: string | null; note?: string | null }) {
  const { m } = await business(ctx, businessId);
  if (i.result === 'has_website' && i.url && !/^https?:\/\/[^\s]+$/i.test(i.url)) throw invalid('Give the website address starting with https://');
  return tx(ctx.db, async (c) => {
    const r = await one<{ id: string }>(c,
      `insert into ops.lie_website_checks (organization_id, business_id, kind, result, source, url, observed_at, note, recorded_by)
       values ($1,$2,'rep_confirmation',$3,'Told to the rep on a call',$4,$5,$6,$7) returning id`,
      [m.organizationId, businessId, i.result, i.result === 'has_website' ? i.url ?? null : null, ctx.now(), i.note?.trim() || null, m.id]);
    await audit(c, ctx, { action: 'lie.website_confirmation', subjectType: 'lie_business', subjectId: businessId, outcome: 'succeeded', metadata: { result: i.result } });
    return { id: r!.id, result: i.result };
  });
}

function requireResearch(ctx: Ctx) {
  if (ctx.providers.lie.fetchMode === 'off') {
    throw conflict('research_off', 'Website research is off (OPS_FLAG_LIE_WEB_RESEARCH). Nothing was checked. Ask the business on the call, or ask the owner to switch research on.');
  }
}

/** Fetch the listed website once and record what came back. */
export async function deadSiteCheck(ctx: Ctx, businessId: string) {
  const { m, b } = await business(ctx, businessId);
  if (!b.website) throw invalid('This business has no listed website to check. Use website research or ask on the call.');
  requireResearch(ctx);
  const page = await ctx.providers.lie.fetchPage(b.website, ctx.now());
  const result: WebsiteResult = page.outcome === 'ok' ? 'has_website' : page.outcome === 'not_found' || page.outcome === 'error' ? 'no_website' : 'inconclusive';
  return tx(ctx.db, async (c) => {
    const r = await one<{ id: string }>(c,
      `insert into ops.lie_website_checks (organization_id, business_id, kind, result, source, url, observed_at, detail, recorded_by)
       values ($1,$2,'dead_site_check',$3,$4,$5,$6,$7,$8) returning id`,
      [m.organizationId, businessId, result, `Listed website check (${ctx.providers.lie.fetchMode})`, b.website, page.checkedAt,
        JSON.stringify({ outcome: page.outcome, http_status: page.status ?? null, final_url: page.finalUrl ?? null }), m.id]);
    await audit(c, ctx, { action: 'lie.website_dead_check', subjectType: 'lie_business', subjectId: businessId, outcome: 'succeeded', metadata: { result, outcome: page.outcome } });
    return { id: r!.id, result, outcome: page.outcome };
  });
}

/** Domain candidates for a business name: name.com, name+city.com, name.net. */
export function domainCandidates(name: string, city: string | null): string[] {
  const slug = businessName(name).replace(/[^a-z0-9]+/g, '');
  if (slug.length < 3) return [];
  const town = (city ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  return [...new Set([`${slug}.com`, ...(town ? [`${slug}${town}.com`] : []), `${slug}.net`])].slice(0, 3);
}

/** Website research observation through the LIE research provider. Each
 *  candidate domain: registered? (registrar lookup when configured) and does
 *  its home page load with the business's name on it? */
export async function researchObservation(prov: LieProviders, b: { name: string; hq_city: string | null }, now: Date) {
  const domains = domainCandidates(b.name, b.hq_city);
  const words = businessName(b.name).split(' ').filter((w) => w.length > 2);
  const checked: Array<{ domain: string; registration: string; outcome: string; matches_name: boolean }> = [];
  let found: string | null = null;
  for (const d of domains) {
    const registration = await prov.checkDomain(d);
    if (registration === 'available') { checked.push({ domain: d, registration, outcome: 'not_registered', matches_name: false }); continue; }
    const page = await prov.fetchPage(`https://${d}/`, now);
    const text = (page.html ?? '').toLowerCase();
    const matches = page.outcome === 'ok' && words.length > 0 && words.every((w) => text.includes(w));
    checked.push({ domain: d, registration, outcome: page.outcome, matches_name: matches });
    if (matches && !found) found = page.finalUrl ?? `https://${d}/`;
  }
  const conclusive = checked.every((c) => c.outcome === 'not_registered' || c.outcome === 'not_found' || c.outcome === 'ok');
  const result: WebsiteResult = found ? 'has_website' : domains.length && conclusive ? 'no_website' : 'inconclusive';
  return { result, url: found, checked };
}

export async function providerResearch(ctx: Ctx, businessId: string) {
  const { m, b } = await business(ctx, businessId);
  requireResearch(ctx);
  const obs = await researchObservation(ctx.providers.lie, b, ctx.now());
  return tx(ctx.db, async (c) => {
    const r = await one<{ id: string }>(c,
      `insert into ops.lie_website_checks (organization_id, business_id, kind, result, source, url, observed_at, detail, recorded_by)
       values ($1,$2,'provider_observation',$3,$4,$5,$6,$7,$8) returning id`,
      [m.organizationId, businessId, obs.result, `Website research (${ctx.providers.lie.fetchMode}): ${obs.checked.map((x) => x.domain).join(', ') || 'no domain candidates'}`,
        obs.url, ctx.now(), JSON.stringify({ checked: obs.checked, registrar: ctx.providers.lie.domainProvider }), m.id]);
    await audit(c, ctx, { action: 'lie.website_research', subjectType: 'lie_business', subjectId: businessId, outcome: 'succeeded', metadata: { result: obs.result, domains: obs.checked.length } });
    return { id: r!.id, ...obs };
  });
}
