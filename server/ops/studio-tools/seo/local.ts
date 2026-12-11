import type { Ctx } from '../../context';
import { many, one, tx } from '../../db';
import { audit } from '../../audit';
import { ApiError, conflict } from '../../errors';
import { ConnectorError, resolveConnector, type Family, type FamilyAdapters } from '../../connectors';
import { iso, leadOnly, projectOf, seoProject } from './access';
import { insertObservation, obsOut, observations } from './keywords';
import { napCheck } from './rules';

// Local SEO: business facts, recorded listings with NAP consistency,
// categories, photos and reviews (each with its source), geo rank
// observations, and a sync from the client's bound connectors (Business
// Profile, Analytics, Search Console).

export async function saveProfile(ctx: Ctx, projectId: string, i: { businessName: string | null; address: string | null; phone: string | null; primaryCategory: string | null; categories: string[]; source: string; expectedVersion: number }) {
  const { p, m } = await seoProject(ctx.db, ctx, projectId);
  return tx(ctx.db, async (c) => {
    const cur = await one<{ version: number }>(c, `select version from ops.seo_profiles where organization_id=$1 and project_id=$2 for update`, [m.organizationId, p.id]);
    if ((cur?.version ?? 0) !== i.expectedVersion) throw conflict('stale', 'The business facts changed. Reload and try again.');
    const v = (cur?.version ?? 0) + 1;
    await c.query(`insert into ops.seo_profiles (organization_id, project_id, client_id, business_name, address, phone, primary_category, categories, source, version, updated_by)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        on conflict (organization_id, project_id) do update set business_name=excluded.business_name, address=excluded.address, phone=excluded.phone, primary_category=excluded.primary_category,
          categories=excluded.categories, source=excluded.source, version=excluded.version, updated_by=excluded.updated_by, updated_at=now()`,
      [m.organizationId, p.id, p.client_id, i.businessName, i.address, i.phone, i.primaryCategory, i.categories, i.source.trim(), v, m.id]);
    await audit(c, ctx, { action: 'seo.profile_save', subjectType: 'project', subjectId: p.id, outcome: 'succeeded', version: v, metadata: { source: i.source } });
    return { version: v };
  });
}

export interface ListingInput { platform: string; url?: string | null; name?: string | null; address?: string | null; phone?: string | null; categories: string[]; photosCount?: number | null; reviewsCount?: number | null; rating?: number | null; source: string; observedOn: string }

export async function addListing(ctx: Ctx, projectId: string, i: ListingInput) {
  const { p, m } = await seoProject(ctx.db, ctx, projectId);
  const r = (await one<{ id: string }>(ctx.db, `insert into ops.seo_listings (organization_id, client_id, project_id, platform, url, name, address, phone, categories, photos_count, reviews_count, rating, source_kind, source, observed_on, recorded_by)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'owner_entry',$13,$14,$15) returning id`,
    [m.organizationId, p.client_id, p.id, i.platform.trim(), i.url || null, i.name ?? null, i.address ?? null, i.phone ?? null, i.categories, i.photosCount ?? null, i.reviewsCount ?? null, i.rating ?? null, i.source.trim(), i.observedOn, m.id]))!;
  await audit(ctx.db, ctx, { action: 'seo.listing_add', subjectType: 'seo_listing', subjectId: r.id, outcome: 'succeeded', scope: { project_id: p.id }, metadata: { platform: i.platform, source: i.source } });
  return r;
}

export async function editListing(ctx: Ctx, listingId: string, i: ListingInput & { expectedVersion: number }) {
  const projectId = await projectOf(ctx.db, ctx, 'seo_listings', listingId);
  const { m } = await seoProject(ctx.db, ctx, projectId);
  return tx(ctx.db, async (c) => {
    const l = (await one<{ version: number; source_kind: string }>(c, `select version, source_kind from ops.seo_listings where id=$1 and organization_id=$2 for update`, [listingId, m.organizationId]))!;
    if (l.version !== i.expectedVersion) throw conflict('stale', 'This listing changed. Reload and try again.');
    if (l.source_kind !== 'owner_entry') throw conflict('provider_record', 'This listing came from a provider; sync it again instead of editing it.');
    await c.query(`update ops.seo_listings set platform=$2, url=$3, name=$4, address=$5, phone=$6, categories=$7, photos_count=$8, reviews_count=$9, rating=$10, source=$11, observed_on=$12, version=version+1, updated_at=now(), recorded_by=$13 where id=$1`,
      [listingId, i.platform.trim(), i.url || null, i.name ?? null, i.address ?? null, i.phone ?? null, i.categories, i.photosCount ?? null, i.reviewsCount ?? null, i.rating ?? null, i.source.trim(), i.observedOn, m.id]);
    await audit(c, ctx, { action: 'seo.listing_edit', subjectType: 'seo_listing', subjectId: listingId, outcome: 'succeeded', version: l.version + 1, scope: { project_id: projectId } });
    return { version: l.version + 1 };
  });
}

type ListingRow = { id: string; platform: string; url: string | null; name: string | null; address: string | null; phone: string | null; categories: string[]; photos_count: number | null; reviews_count: number | null; rating: string | null; source_kind: string; source: string; provider_mode: string | null; observed_on: string; version: number };

export async function localView(ctx: Ctx, projectId: string) {
  const { p, m } = await seoProject(ctx.db, ctx, projectId);
  const [facts, listings, geo, kws] = await Promise.all([
    one<{ business_name: string | null; address: string | null; phone: string | null; primary_category: string | null; categories: string[]; source: string; version: number; updated_at: Date }>(ctx.db,
      `select business_name, address, phone, primary_category, categories, source, version, updated_at from ops.seo_profiles where organization_id=$1 and project_id=$2`, [m.organizationId, p.id]),
    many<ListingRow>(ctx.db, `select id, platform, url, name, address, phone, categories, photos_count, reviews_count, rating::text, source_kind, source, provider_mode, to_char(observed_on,'YYYY-MM-DD') observed_on, version
      from ops.seo_listings where organization_id=$1 and project_id=$2 order by platform, created_at`, [m.organizationId, p.id]),
    observations(ctx, m.organizationId, p.id, ['geo_rank']),
    many<{ id: string; keyword: string }>(ctx.db, `select id, keyword from ops.seo_keywords where organization_id=$1 and project_id=$2`, [m.organizationId, p.id]),
  ]);
  const checked = listings.map((l) => ({ ...l, rating: l.rating == null ? null : Number(l.rating), nap: napCheck(facts ?? null, l) }));
  const gbp = checked.find((l) => /google/i.test(l.platform));
  const mismatched = checked.filter((l) => l.nap.fields.some((f) => f.state === 'mismatch' || f.state === 'missing'));
  const item = (key: string, title: string, state: 'done' | 'attention' | 'not_recorded', detail: string) => ({ key, title, state, detail });
  const checklist = [
    facts ? item('facts', 'Business facts recorded', 'done', `Source: ${facts.source}`) : item('facts', 'Business facts recorded', 'not_recorded', 'Record the name, address, phone and categories the listings must match.'),
    gbp ? item('gbp', 'Google Business Profile recorded', 'done', `${gbp.source} · ${gbp.observed_on}`) : item('gbp', 'Google Business Profile recorded', 'not_recorded', 'Record the profile (or sync it from a connected Business Profile).'),
    !facts || !checked.length ? item('nap', 'Name, address and phone consistent', 'not_recorded', 'Needs business facts and at least one listing.')
      : mismatched.length ? item('nap', 'Name, address and phone consistent', 'attention', `${mismatched.length} of ${checked.length} listing(s) differ: ${mismatched.map((l) => l.platform).join(', ')}.`)
        : item('nap', 'Name, address and phone consistent', 'done', `All ${checked.length} listing(s) match.`),
    !facts?.primary_category ? item('category', 'Primary category matches', 'not_recorded', 'Record the primary category in the business facts.')
      : !gbp ? item('category', 'Primary category matches', 'not_recorded', 'No Business Profile recorded.')
        : gbp.nap.category.state === 'match' ? item('category', 'Primary category matches', 'done', `Business Profile lists “${facts.primary_category}”.`)
          : item('category', 'Primary category matches', 'attention', gbp.categories.length ? `Business Profile categories: ${gbp.categories.join(', ')}.` : 'The Business Profile record has no categories.'),
    gbp?.photos_count != null ? item('photos', 'Photos', 'done', `${gbp.photos_count} photo(s) · ${gbp.source} · ${gbp.observed_on}`) : item('photos', 'Photos', 'not_recorded', 'Photo count not recorded.'),
    gbp?.reviews_count != null ? item('reviews', 'Reviews', 'done', `${gbp.reviews_count} review(s)${gbp.rating != null ? `, average ${gbp.rating}` : ''} · ${gbp.source} · ${gbp.observed_on}`) : item('reviews', 'Reviews', 'not_recorded', 'Review count not recorded.'),
    geo.length ? item('geo', 'Local (geo) rank observed', 'done', `${geo.length} observation(s), latest ${geo[0].observed_on}`) : item('geo', 'Local (geo) rank observed', 'not_recorded', 'No geo rank observation recorded. Ranks are never estimated.'),
  ];
  return {
    facts, listings: checked, checklist,
    geo: geo.map((o) => ({ ...obsOut(o)!, keyword: kws.find((k) => k.id === o.keyword_id)?.keyword ?? '' })),
    keywords: kws,
    canSync: (m.role === 'owner' || m.role === 'manager'),
    syncNote: p.is_demo ? 'Practice client: connector fixtures may be synced and are labelled as test data.' : 'Connector data is recorded only from live, verified connectors. None is live yet, so record listings by hand with their source.',
  };
}

/** Pulls listing, analytics and coverage data from the client's bound
 *  connectors. Fixture connectors are synced only for practice (is_demo)
 *  clients, so a real business never shows test data. */
export async function syncConnectors(ctx: Ctx, projectId: string) {
  const { p, m } = await seoProject(ctx.db, ctx, projectId);
  await leadOnly(ctx, m, 'seo.connector_sync', p.id);
  const insts = await many<{ id: string }>(ctx.db, `select distinct i.id from ops.client_module_installations i join ops.installation_connectors ic on ic.installation_id=i.id
      where i.organization_id=$1 and i.client_id=$2 and i.status <> 'retired'`, [m.organizationId, p.client_id]);
  if (!insts.length) throw conflict('no_connector', 'No connector is installed for this client. Owner step: install a module bound to Google Business Profile, Analytics or Search Console in Automations, then connect the client’s account.');
  const results: Array<{ family: Family; connector: string; mode: string; outcome: string }> = [];
  const w = { orgId: m.organizationId, clientId: p.client_id, projectId: p.id, by: m.id };
  const end = new Date(ctx.now().getTime() - 86_400_000);
  const start = new Date(end.getTime() - 27 * 86_400_000);
  for (const inst of insts) {
    for (const family of ['listings', 'analytics', 'search'] as const) {
      let r;
      try { r = await resolveConnector(ctx, inst.id, family); } catch (e) { if (e instanceof ApiError && e.status === 404) continue; throw e; }
      if (r.mode === 'fixture' && !p.is_demo) { results.push({ family, connector: r.connectorKey, mode: r.mode, outcome: 'skipped: fixture data is not recorded for a real client' }); continue; }
      const src = { sourceKind: 'provider' as const, providerMode: r.mode, source: `${r.connectorKey} connector${r.mode === 'fixture' ? ' (test data)' : ''}`, observedOn: iso(ctx.now()) };
      try {
        if (family === 'listings') {
          const a = r.adapter as FamilyAdapters['listings'];
          for (const loc of await a.listLocations()) {
            const reviews = await a.listReviews({ locationId: loc.id });
            const rating = reviews.length ? Math.round((reviews.reduce((s, x) => s + x.rating, 0) / reviews.length) * 10) / 10 : null;
            await ctx.db.query(`insert into ops.seo_listings (organization_id, client_id, project_id, platform, name, address, categories, reviews_count, rating, source_kind, source, provider_mode, external_ref, observed_on, recorded_by)
                values ($1,$2,$3,'Google Business Profile',$4,$5,'{}',$6,$7,'provider',$8,$9,$10,$11,$12)
                on conflict (organization_id, project_id, external_ref) where external_ref is not null do update set name=excluded.name, address=excluded.address, reviews_count=excluded.reviews_count, rating=excluded.rating,
                  source=excluded.source, provider_mode=excluded.provider_mode, observed_on=excluded.observed_on, recorded_by=excluded.recorded_by, version=seo_listings.version+1, updated_at=now()`,
              [m.organizationId, p.client_id, p.id, loc.title, loc.address, reviews.length, rating, src.source, r.mode, `${r.connectorKey}:${loc.id}`, src.observedOn, m.id]);
          }
          results.push({ family, connector: r.connectorKey, mode: r.mode, outcome: 'recorded listings' });
        } else if (family === 'analytics') {
          const a = r.adapter as FamilyAdapters['analytics'];
          for (const prop of await a.listProperties()) {
            const rep = await a.runReport({ propertyId: prop.id, startDate: iso(start), endDate: iso(end), metrics: ['sessions', 'conversions'], dimensions: ['channel'] });
            const row = rep.rows.find((x) => x.dimensions[0] === 'organic_search');
            if (!row) continue;
            await insertObservation(ctx, w, { ...src, kind: 'analytics_organic', periodStart: iso(start), periodEnd: iso(end), value: { sessions: row.values[0], conversions: row.values[1] } });
          }
          results.push({ family, connector: r.connectorKey, mode: r.mode, outcome: 'recorded organic sessions and conversions' });
        } else {
          const a = r.adapter as FamilyAdapters['search'];
          for (const prop of (await a.listProperties()).filter((x) => x.kind === 'url_prefix')) {
            const cov = await a.coverageSummary({ propertyId: prop.id });
            await insertObservation(ctx, w, { ...src, kind: 'index_coverage', value: { indexed: cov.indexed, notIndexed: cov.notIndexed } });
          }
          results.push({ family, connector: r.connectorKey, mode: r.mode, outcome: 'recorded index coverage' });
        }
      } catch (e) {
        if (!(e instanceof ConnectorError)) throw e;
        results.push({ family, connector: r.connectorKey, mode: r.mode, outcome: `failed: ${e.message}` });
      }
    }
  }
  await audit(ctx.db, ctx, { action: 'seo.connector_sync', subjectType: 'project', subjectId: p.id, outcome: 'succeeded', metadata: { results: results.map((x) => `${x.connector}:${x.outcome}`) } });
  return { results };
}
