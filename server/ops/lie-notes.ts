import { one } from './db';
import type { Ctx } from './context';
import { internal } from './authz';
import { audit } from './audit';
import { ApiError, notFound } from './errors';
import { dialLead } from './lie-dialing';

// #87: one free note per lead (the business behind an opportunity), written
// on the review card and shown again on the Showcase / call screen. Anyone
// who may open the lead on either screen may read and write its note: the
// approvals check (create_lead_searches) or the Showcase check
// (business_intelligence on assigned leads). The text is never logged.

export interface LeadNote { body: string; version: number; updatedAt: string | null }

/** Approvals or Showcase access to this lead, whichever the person has. */
export async function canUseNote(ctx: Ctx, opportunityId: string): Promise<void> {
  try {
    await dialLead(ctx, 'create_lead_searches', opportunityId);
  } catch (e) {
    if (!(e instanceof ApiError) || e.status !== 403) throw e;
    await dialLead(ctx, 'business_intelligence', opportunityId, { scope: 'assigned_leads' });
  }
}

async function businessOf(ctx: Ctx, opportunityId: string): Promise<string> {
  const m = internal(ctx);
  const o = await one<{ business_id: string }>(ctx.db, `select business_id from ops.lie_opportunities where organization_id=$1 and id=$2`, [m.organizationId, opportunityId]);
  if (!o) throw notFound('opportunity');
  return o.business_id;
}

export async function getNote(ctx: Ctx, opportunityId: string): Promise<LeadNote> {
  const m = internal(ctx);
  const b = await businessOf(ctx, opportunityId);
  const n = await one<{ body: string; version: number; updated_at: Date }>(ctx.db,
    `select body, version, updated_at from ops.lie_lead_notes where organization_id=$1 and business_id=$2`, [m.organizationId, b]);
  return n ? { body: n.body, version: n.version, updatedAt: n.updated_at.toISOString() } : { body: '', version: 0, updatedAt: null };
}

/** Saves the whole note (autosave). Last write wins; the version only tells
 *  the screen which save it is looking at. */
export async function saveNote(ctx: Ctx, opportunityId: string, body: string): Promise<LeadNote> {
  const m = internal(ctx);
  const b = await businessOf(ctx, opportunityId);
  const text = body.replace(/\r\n/g, '\n');
  const n = (await one<{ body: string; version: number; updated_at: Date }>(ctx.db,
    `insert into ops.lie_lead_notes (organization_id, business_id, body, updated_by, created_at, updated_at)
     values ($1,$2,$3,$4,$5,$5)
     on conflict (organization_id, business_id) do update set body=excluded.body, updated_by=excluded.updated_by, updated_at=excluded.updated_at, version=ops.lie_lead_notes.version+1
     returning body, version, updated_at`, [m.organizationId, b, text, m.id, ctx.now()]))!;
  await audit(ctx.db, ctx, { action: 'lie.lead_note_saved', subjectType: 'lie_opportunity', subjectId: opportunityId, outcome: 'succeeded', metadata: { length: text.length, version: n.version } });
  return { body: n.body, version: n.version, updatedAt: n.updated_at.toISOString() };
}

/** Notes for many businesses at once (approval cards). */
export async function notesFor(ctx: Ctx, businessIds: string[]): Promise<Map<string, LeadNote>> {
  const m = internal(ctx);
  const out = new Map<string, LeadNote>();
  if (!businessIds.length) return out;
  const r = await ctx.db.query<{ business_id: string; body: string; version: number; updated_at: Date }>(
    `select business_id, body, version, updated_at from ops.lie_lead_notes where organization_id=$1 and business_id = any($2::uuid[])`, [m.organizationId, businessIds]);
  for (const n of r.rows) out.set(n.business_id, { body: n.body, version: n.version, updatedAt: n.updated_at.toISOString() });
  return out;
}
