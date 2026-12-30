import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { many, one, tx, type Queryable } from './db';
import type { Ctx } from './context';
import { internal, requireRole } from './authz';
import { audit } from './audit';
import { conflict, invalid, notFound } from './errors';
import { enqueue } from './outbox';
import { namedFlagOn } from './config';
import { extractDir } from './lie-discovery';
import { lie, type RawCandidate } from './lie-model';
import { fetchOverpass, osmToCandidates, overpassMirrors, overpassQuery, OSM_TAGS, type PullScope } from './lie-osm';
import { createMapsJob, downloadMapsCsv, mapsCsvToCandidates, mapsJobStatus, type MapsWorker } from './lie-maps-worker';
import { usState } from './us-states';

// "Pull fresh leads" (issue #75, folded into #76): an owner or manager pulls
// a bounded extract from OpenStreetMap (Overpass) or — owner only — the
// self-hosted Google Maps scraper worker. Each pull is one outbox job; the
// NDJSON is written to LIE_EXTRACT_DIR through a temporary file and an
// atomic rename, and then appears in Find Leads like any other extract.
// Nothing is contacted: a pull only reads public listings.

export const OSM_FLAG = 'OPS_FLAG_LIE_OSM_PULL';
export const MAPS_FLAG = 'OPS_FLAG_LIE_MAPS_PULL';
const POLL_SECONDS = 60, MAX_POLLS = 45;

let fetchOverride: typeof fetch | undefined;
/** Tests: replace the network for pulls (recorded fixtures; no network in CI). */
export function setPullFetch(f: typeof fetch | undefined) { fetchOverride = f; }
const fetcher = (): typeof fetch => fetchOverride ?? globalThis.fetch;

export function mapsWorker(env: Record<string, string | undefined> = process.env): MapsWorker | null {
  const base = env.OPS_MAPS_SCRAPER_URL?.trim();
  if (!base || !/^https?:\/\//.test(base)) return null;
  return { base, token: env.OPS_MAPS_SCRAPER_TOKEN?.trim() || undefined, fetchImpl: fetcher() };
}

/** Whether each source can be pulled here, and why not. */
export function pullAvailability(ctx: Pick<Ctx, 'cfg'>, env: Record<string, string | undefined> = process.env) {
  return {
    osm: namedFlagOn(ctx.cfg, OSM_FLAG) ? { on: true, mirrors: overpassMirrors(env).map((u) => new URL(u).host) } : { on: false, why: `${OSM_FLAG} is off` },
    gmaps: !mapsWorker(env) ? { on: false, why: 'OPS_MAPS_SCRAPER_URL is not set' } : !namedFlagOn(ctx.cfg, MAPS_FLAG) ? { on: false, why: `${MAPS_FLAG} is off` } : { on: true, worker: new URL(mapsWorker(env)!.base).host },
  };
}

export interface PullInput { source: 'osm' | 'gmaps'; state: string; city?: string | null; radius?: { lat: number; lng: number; miles: number } | null; industries: string[] }

export async function createPull(ctx: Ctx, i: PullInput, env: Record<string, string | undefined> = process.env) {
  const m = internal(ctx);
  // OSM: owner or manager. Google Maps scraping: owner only (#76 §0).
  if (i.source === 'gmaps') requireRole(ctx, 'owner'); else requireRole(ctx, 'owner', 'manager');
  const av = pullAvailability(ctx, env)[i.source];
  if (!av.on) throw conflict('source_off', `This source is not switched on: ${'why' in av ? av.why : ''}.`);
  if (!usState(i.state)) throw invalid('Choose a US state.');
  if (!i.industries.length || i.industries.length > 10) throw invalid('Choose 1 to 10 industries.');
  for (const ind of i.industries) if (!lie().industries[ind]) throw invalid(`Unknown industry: ${ind}`);
  if (i.source === 'osm' && !i.industries.some((x) => OSM_TAGS[x])) throw invalid('None of these industries has an OpenStreetMap tag; try Google Maps or another industry.');
  if (i.radius && (i.radius.miles <= 0 || i.radius.miles > 50)) throw invalid('A pull radius is up to 50 miles.');
  const params: PullParams = { state: i.state, city: i.city?.trim() || null, radius: i.radius ?? null, industries: [...new Set(i.industries)] };
  return tx(ctx.db, async (c) => {
    const id = await queuePull(c, ctx, m.organizationId, m.id, i.source, params, env);
    await audit(c, ctx, { action: 'lie.extract_pull', subjectType: 'lie_extract_pull', subjectId: id, outcome: 'allowed', metadata: { source: i.source, ...params } });
    return { id, status: 'queued' };
  });
}

/** What a pull covers. `campaignId` is set only when lead autopilot asked
 *  for the pull, so the search is checked again as soon as it finishes. */
export interface PullParams { state: string; city: string | null; radius: PullInput['radius']; industries: string[]; campaignId?: string; auto?: true }

export const pullCooldownMinutes = (env: Record<string, string | undefined> = process.env) => Math.max(1, Number(env.OPS_LIE_PULL_COOLDOWN_MINUTES ?? 10) || 10);

/** Inserts the pull and its job, inside the caller's transaction. One pull
 *  per source at a time and one per cooldown, per organization, whoever
 *  (or whatever) asks. */
export async function queuePull(c: Queryable, ctx: Ctx, organizationId: string, requestedBy: string, source: 'osm' | 'gmaps', params: PullParams, env: Record<string, string | undefined> = process.env): Promise<string> {
  const cooldown = pullCooldownMinutes(env);
  await c.query('select pg_advisory_xact_lock(hashtext($1))', [`lie.pull:${organizationId}:${source}`]);
  const busy = await one<{ id: string; created_at: Date; status: string }>(c,
    `select id, created_at, status from ops.lie_extract_pulls where organization_id=$1 and source=$2 and (status in ('queued','running') or created_at > $3) order by created_at desc limit 1`,
    [organizationId, source, new Date(ctx.now().getTime() - cooldown * 60_000)]);
  if (busy) throw conflict('cooldown', busy.status === 'queued' || busy.status === 'running' ? 'A pull from this source is already running.' : `One pull per source every ${cooldown} minutes; try again shortly.`);
  const row = (await one<{ id: string }>(c, `insert into ops.lie_extract_pulls (organization_id, source, params, requested_by) values ($1,$2,$3,$4) returning id`,
    [organizationId, source, JSON.stringify(params), requestedBy]))!;
  await enqueue(c, { organizationId, kind: 'lie.extract_pull', dedupeKey: `lie.pull:${row.id}:0`, payload: { pullId: row.id, poll: 0 }, correlationId: ctx.correlationId, maxAttempts: 3 });
  return row.id;
}

export async function listPulls(ctx: Ctx) {
  const m = internal(ctx);
  return many(ctx.db, `select id, source, params, status, file, records, with_phone, with_website, mirror, error, created_at, finished_at from ops.lie_extract_pulls where organization_id=$1 order by created_at desc limit 20`, [m.organizationId]);
}
export async function getPull(ctx: Ctx, id: string) {
  const m = internal(ctx);
  const r = await one(ctx.db, `select id, source, params, status, file, records, with_phone, with_website, mirror, error, created_at, finished_at from ops.lie_extract_pulls where organization_id=$1 and id=$2`, [m.organizationId, id]);
  if (!r) throw notFound('pull');
  return r;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'area';
/** Write the extract atomically (temporary file, then rename). */
export function writeExtract(rows: RawCandidate[], name: string): string {
  const dir = extractDir();
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${name}.${process.pid}.tmp`);
  writeFileSync(tmp, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
  renameSync(tmp, join(dir, name));
  return name;
}

interface PullRow { id: string; organization_id: string; source: 'osm' | 'gmaps'; params: PullScope & PullParams; status: string; external_job_id: string | null; created_at: Date }

async function finish(ctx: Ctx, p: PullRow, rows: RawCandidate[], mirror: string | null) {
  const stamp = ctx.now().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  const name = `${p.params.state.toLowerCase()}-${slug(p.params.city ?? (p.params.radius ? `${p.params.radius.miles}mi` : 'state'))}-${p.source}-${stamp}.ndjson`;
  writeExtract(rows, name);
  const withPhone = rows.filter((r) => r.phones?.length).length, withWebsite = rows.filter((r) => r.websites?.length).length;
  await ctx.db.query(`update ops.lie_extract_pulls set status='completed', file=$2, records=$3, with_phone=$4, with_website=$5, mirror=$6, finished_at=now() where id=$1`,
    [p.id, name, rows.length, withPhone, withWebsite, mirror]);
  await audit(ctx.db, ctx, { action: 'lie.extract_pull_done', subjectType: 'lie_extract_pull', subjectId: p.id, outcome: 'succeeded', metadata: { file: name, records: rows.length, with_phone: withPhone, with_website: withWebsite } });
  // Autopilot asked for this pull: check its search again now, not tomorrow.
  if (p.params.campaignId) {
    const day = ctx.now().toISOString().slice(0, 10);
    await enqueue(ctx.db, { organizationId: p.organization_id, kind: 'lie.autopilot', dedupeKey: `lie.autopilot:${p.params.campaignId}:${day}:pull:${p.id}`, payload: { campaignId: p.params.campaignId, day }, correlationId: ctx.correlationId, maxAttempts: 3 });
  }
}
async function fail(ctx: Ctx, p: PullRow, message: string) {
  await ctx.db.query(`update ops.lie_extract_pulls set status='failed', error=$2, finished_at=now() where id=$1`, [p.id, message.slice(0, 500)]);
  await audit(ctx.db, ctx, { action: 'lie.extract_pull_done', subjectType: 'lie_extract_pull', subjectId: p.id, outcome: 'error', metadata: { error: message.slice(0, 200) } });
}

/** Outbox job `lie.extract_pull`. OSM runs in one go; Google Maps creates a
 *  scraper job, then polls it (one re-enqueued job per minute, capped). */
export async function runPull(ctx: Ctx, pullId: string, poll: number, lastAttempt: boolean, env: Record<string, string | undefined> = process.env) {
  const p = await one<PullRow>(ctx.db, `select * from ops.lie_extract_pulls where id=$1`, [pullId]);
  if (!p || p.status === 'completed' || p.status === 'failed') return;
  await ctx.db.query(`update ops.lie_extract_pulls set status='running' where id=$1 and status='queued'`, [p.id]);
  try {
    if (p.source === 'osm') {
      if (!namedFlagOn(ctx.cfg, OSM_FLAG)) return fail(ctx, p, `${OSM_FLAG} was switched off before the pull ran.`);
      const { json, mirror } = await fetchOverpass(overpassQuery(p.params), overpassMirrors(env), fetcher());
      const { rows } = osmToCandidates(json, p.params, ctx.now());
      return finish(ctx, p, rows, new URL(mirror).host);
    }
    const w = mapsWorker(env);
    if (!w || !namedFlagOn(ctx.cfg, MAPS_FLAG)) return fail(ctx, p, 'The maps scraper was switched off before the pull finished.');
    let jobId = p.external_job_id;
    if (!jobId) {
      jobId = await createMapsJob(w, p.params, `mbm-${p.id.slice(0, 8)}`);
      await ctx.db.query(`update ops.lie_extract_pulls set external_job_id=$2 where id=$1`, [p.id, jobId]);
    }
    const st = await mapsJobStatus(w, jobId);
    if (st === 'failed') return fail(ctx, p, 'The maps scraper reported the job failed.');
    if (st === 'pending') {
      if (poll >= MAX_POLLS) return fail(ctx, p, `The maps scraper did not finish within ${MAX_POLLS} minutes.`);
      await enqueue(ctx.db, { organizationId: p.organization_id, kind: 'lie.extract_pull', dedupeKey: `lie.pull:${p.id}:${poll + 1}`, payload: { pullId: p.id, poll: poll + 1 }, correlationId: ctx.correlationId, runAfter: new Date(ctx.now().getTime() + POLL_SECONDS * 1000), maxAttempts: 3 });
      return;
    }
    const rows = mapsCsvToCandidates(await downloadMapsCsv(w, jobId), p.params, ctx.now());
    return finish(ctx, p, rows, new URL(w.base).host);
  } catch (e) {
    if (lastAttempt) return fail(ctx, p, (e as Error).message);
    throw e;
  }
}
