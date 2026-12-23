import { ownerView } from './lie-owner';
import { many, one, tx } from './db';
import type { Ctx } from './context';
import { internal } from './authz';
import { audit } from './audit';
import { conflict, invalid, notFound } from './errors';
import { eligible, startSession, suppressTx } from './lie-calls';
import { LEAD_SCORE_SQL, formatPhone, lie, timezoneFor, type LeadScore } from './lie-model';
import { notesFor } from './lie-notes';
import { US_STATES } from './us-states';

// Lead approvals and the queue builder (issue #76 §1, §5).
//
// Find Leads → Pending Approval → Approved Leads (County folders × Industry
// groups) → Build Queue → Start Dialing. Approval is its own state on the
// opportunity, separate from calling status, queue membership, outcomes and
// suppression: approving never adds a lead to a dialing session, and a
// rejection needs a structured reason that feeds recommendations (and, for
// "do not contact", suppression).

export const REJECT_REASONS = ['has_good_website', 'not_independent', 'wrong_industry', 'outside_territory', 'closed_or_unreachable', 'duplicate', 'weak_evidence', 'do_not_contact', 'other'] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];
export const REJECT_LABEL: Record<RejectReason, string> = {
  has_good_website: 'Already has a good website', not_independent: 'Franchise or not independent', wrong_industry: 'Wrong industry', outside_territory: 'Outside the territory',
  closed_or_unreachable: 'Closed or unreachable', duplicate: 'Duplicate', weak_evidence: 'Evidence too weak', do_not_contact: 'Do not contact', other: 'Other',
};
type Status = 'pending_approval' | 'approved' | 'rejected';

interface CardRow {
  id: string; business_id: string; campaign_id: string; campaign: string; mode: string; status: string; approval_status: Status; approval_reason: string | null; approval_note: string | null; approval_at: Date | null;
  why_call: string | null; opening_offer: string | null; best_question: string | null; recommended_offer: string | null; qualification: { rule?: string; lead_score?: LeadScore } | null; created_at: Date;
  name: string; industry: string | null; hq_city: string | null; hq_county: string | null; state: string | null; phone_e164: string | null; website: string | null; timezone: string | null; owner_contact: Record<string, unknown> | null;
}

/** Approval cards: the business, why it was found, its top findings and
 *  the latest deterministic checks (with their evidence state). */
export async function listApprovals(ctx: Ctx, f: { status?: Status; limit?: number; offset?: number; county?: string; industry?: string }) {
  const m = internal(ctx);
  const status = f.status ?? 'pending_approval';
  const limit = Math.min(Math.max(f.limit ?? 60, 1), 200);
  const rows = await many<CardRow>(ctx.db,
    `select o.id, o.business_id, o.campaign_id, c.name as campaign, c.mode, o.status, o.approval_status, o.approval_reason, o.approval_note, o.approval_at,
            o.why_call, o.opening_offer, o.best_question, o.recommended_offer, o.qualification, o.created_at,
            b.name, b.industry, b.hq_city, b.hq_county, b.state, b.phone_e164, b.website, b.timezone, b.owner_contact
       from ops.lie_opportunities o
       join ops.lie_businesses b on b.organization_id=o.organization_id and b.id=o.business_id
       join ops.lie_campaigns c on c.organization_id=o.organization_id and c.id=o.campaign_id
      where o.organization_id=$1 and o.approval_status=$2 and ($2 <> 'pending_approval' or o.status='qualified')
        and ($5::text is null or coalesce(b.hq_county,'')=$5) and ($6::text is null or b.industry=$6)
      order by ${status === 'pending_approval' ? `${LEAD_SCORE_SQL} desc nulls last, o.created_at asc` : 'o.created_at desc'}, o.id limit $3 offset $4`,
    [m.organizationId, status, limit, f.offset ?? 0, f.county ?? null, f.industry ?? null]);
  const total = (await one<{ n: number }>(ctx.db, `select count(*)::int as n from ops.lie_opportunities o where o.organization_id=$1 and o.approval_status=$2 and ($2 <> 'pending_approval' or o.status='qualified')`, [m.organizationId, status]))!.n;
  const ids = rows.map((r) => r.business_id);
  const findings = ids.length ? await many<{ business_id: string; recipe: string; observed: string; strength: number; basis: string; source_url: string | null }>(ctx.db,
    `select business_id, recipe, observed, strength, basis, source_url from ops.lie_findings where business_id = any($1::uuid[]) and status <> 'dismissed' order by strength desc, checked_at desc`, [ids]) : [];
  const checks = ids.length ? await many<{ business_id: string; check_key: string; state: string; detail: Record<string, unknown>; checked_at: Date }>(ctx.db,
    `select distinct on (business_id, check_key) business_id, check_key, state, detail, checked_at from ops.lie_evidence
      where business_id = any($1::uuid[]) and kind='check' order by business_id, check_key, checked_at desc`, [ids]) : [];
  const audits = ids.length ? await many<{ business_id: string; kind: string; detail: Record<string, unknown>; checked_at: Date }>(ctx.db,
    `select distinct on (business_id, kind) business_id, kind, detail, checked_at from ops.lie_evidence where business_id = any($1::uuid[]) and kind in ('lighthouse','screenshot') order by business_id, kind, checked_at desc`, [ids]) : [];
  const leadNotes = await notesFor(ctx, ids);
  return {
    status, total, reasons: REJECT_REASONS.map((k) => ({ key: k, label: REJECT_LABEL[k] })),
    cards: rows.map((r) => ({
      id: r.id, businessId: r.business_id, name: r.name, industry: r.industry, industryLabel: r.industry ? lie().industries[r.industry]?.label ?? r.industry : null,
      city: r.hq_city, county: r.hq_county, state: r.state, phone: r.phone_e164, phoneDisplay: formatPhone(r.phone_e164) || null, website: r.website, timezone: r.timezone ?? timezoneFor(r.state),
      campaign: r.campaign, campaignId: r.campaign_id, mode: r.mode, rule: r.qualification?.rule ?? null, leadScore: r.qualification?.lead_score ?? null, status: r.status,
      whyCall: r.why_call, openingOffer: r.opening_offer, bestQuestion: r.best_question,
      approval: { status: r.approval_status, reason: r.approval_reason, note: r.approval_note, at: r.approval_at },
      findings: findings.filter((x) => x.business_id === r.business_id).slice(0, 3).map(({ business_id: _b, ...x }) => x),
      checks: Object.fromEntries(checks.filter((x) => x.business_id === r.business_id).map((x) => [x.check_key, { state: x.state, ...x.detail, checked_at: x.checked_at }])),
      audit: Object.fromEntries(audits.filter((x) => x.business_id === r.business_id).map((x) => [x.kind, { ...x.detail, checked_at: x.checked_at }])),
      owner: ownerView(r.owner_contact, r.hq_city, r.state),
      foundAt: r.created_at,
      note: leadNotes.get(r.business_id) ?? { body: '', version: 0, updatedAt: null },
    })),
  };
}

/** Approve or reject one lead. Rejecting needs a structured reason; "do not
 *  contact" also records a suppression. A decision can be changed (an
 *  approved lead moved back to rejected, or the reverse) but a lead that is
 *  already in a call or has an outcome keeps its calling history. */
export async function decide(ctx: Ctx, opportunityId: string, i: { decision: 'approve' | 'reject' | 'reset'; reason?: RejectReason | null; note?: string | null }) {
  const m = internal(ctx);
  if (i.decision === 'reject' && !i.reason) throw invalid('Choose a reason for the rejection.');
  if (i.reason && !REJECT_REASONS.includes(i.reason)) throw invalid('Unknown rejection reason.');
  return tx(ctx.db, async (c) => {
    const o = await one<{ id: string; business_id: string; status: string; approval_status: Status }>(c,
      `select id, business_id, status, approval_status from ops.lie_opportunities where organization_id=$1 and id=$2 for update`, [m.organizationId, opportunityId]);
    if (!o) throw notFound('opportunity');
    if (i.decision !== 'approve' && !['qualified', 'held', 'no_answer', 'voicemail', 'gatekeeper'].includes(o.status))
      throw conflict('has_outcome', 'This lead already has a call outcome; log changes on the call record instead.');
    const status: Status = i.decision === 'approve' ? 'approved' : i.decision === 'reject' ? 'rejected' : 'pending_approval';
    await c.query(`update ops.lie_opportunities set approval_status=$2, approval_reason=$3, approval_note=$4, approval_by=$5, approval_at=$6, updated_at=now(), version=version+1 where id=$1`,
      [o.id, status, status === 'rejected' ? i.reason : null, i.note?.trim() || null, status === 'pending_approval' ? null : m.id, status === 'pending_approval' ? null : ctx.now()]);
    if (status === 'rejected' && i.reason === 'do_not_contact') {
      const b = (await one<{ phone_e164: string | null; website_domain: string | null }>(c, `select phone_e164, website_domain from ops.lie_businesses where id=$1`, [o.business_id]))!;
      await suppressTx(c, ctx, m, { businessId: o.business_id, phone: b.phone_e164, domain: b.website_domain, reason: i.note?.trim() || 'Rejected in approvals: do not contact', source: 'approval' });
    }
    await audit(c, ctx, { action: `lie.lead_${i.decision}`, subjectType: 'lie_opportunity', subjectId: o.id, outcome: 'succeeded', metadata: { from: o.approval_status, to: status, reason: i.reason ?? null } });
    return { id: o.id, approval: status };
  });
}

/** Approved Leads organised into County folders × Industry groups, with how
 *  many of each can be called right now. */
export async function folders(ctx: Ctx) {
  const m = internal(ctx);
  const rows = await many<{ state: string | null; county: string | null; industry: string | null; approved: number }>(ctx.db,
    `select b.state, b.hq_county as county, b.industry, count(*)::int as approved
       from ops.lie_opportunities o join ops.lie_businesses b on b.organization_id=o.organization_id and b.id=o.business_id
      where o.organization_id=$1 and o.approval_status='approved' and o.status in ('qualified','no_answer','voicemail','gatekeeper')
      group by 1,2,3`, [m.organizationId]);
  const callable = (await eligible(ctx, { limit: 1000, ids: undefined })) as Array<{ hq_county: string | null; industry: string | null }>;
  const k = (county: string | null, industry: string | null) => `${county ?? ''}|${industry ?? ''}`;
  const callableBy = new Map<string, number>();
  for (const r of callable) callableBy.set(k(r.hq_county, r.industry), (callableBy.get(k(r.hq_county, r.industry)) ?? 0) + 1);
  const byCounty = new Map<string, { state: string | null; county: string | null; groups: Array<{ industry: string | null; label: string; approved: number; callable: number }> }>();
  for (const r of rows) {
    const key = `${r.state ?? ''}|${r.county ?? ''}`;
    const f = byCounty.get(key) ?? { state: r.state, county: r.county, groups: [] };
    f.groups.push({ industry: r.industry, label: r.industry ? lie().industries[r.industry]?.label ?? r.industry : 'Other', approved: r.approved, callable: callableBy.get(k(r.county, r.industry)) ?? 0 });
    byCounty.set(key, f);
  }
  const out = [...byCounty.values()].map((f) => ({
    ...f, label: f.county ? `${f.county} County${f.state ? `, ${f.state}` : ''}` : `County not known${f.state ? ` (${f.state})` : ''}`,
    approved: f.groups.reduce((n, g) => n + g.approved, 0), callable: f.groups.reduce((n, g) => n + g.callable, 0),
    groups: f.groups.sort((a, b) => b.callable - a.callable || a.label.localeCompare(b.label)),
  })).sort((a, b) => b.callable - a.callable || a.label.localeCompare(b.label));
  return { folders: out, totals: { approved: out.reduce((n, f) => n + f.approved, 0), callable: out.reduce((n, f) => n + f.callable, 0) }, sessionMax: 30 };
}

/** Build a dialing queue from chosen folder groups (or explicit leads) and
 *  start the session in one step. Leads are drawn only from approved,
 *  callable leads; the session takes its leases in one transaction
 *  (startSession), so two callers never get the same lead. */
export async function buildQueue(ctx: Ctx, i: { groups?: Array<{ county: string | null; industry: string | null; count: number }>; opportunityIds?: string[]; idempotencyKey: string }) {
  internal(ctx);
  let ids: string[];
  if (i.opportunityIds?.length) ids = [...new Set(i.opportunityIds)];
  else {
    if (!i.groups?.length) throw invalid('Choose at least one folder group or lead.');
    const pool = (await eligible(ctx, { limit: 1000 })) as Array<{ id: string; hq_county: string | null; industry: string | null }>;
    const taken = new Set<string>();
    ids = [];
    for (const g of i.groups) {
      if (!Number.isInteger(g.count) || g.count < 1) throw invalid('Each group needs a count of at least 1.');
      const pick = pool.filter((p) => !taken.has(p.id) && (p.hq_county ?? null) === (g.county ?? null) && (p.industry ?? null) === (g.industry ?? null)).slice(0, g.count);
      for (const p of pick) { taken.add(p.id); ids.push(p.id); }
    }
  }
  if (!ids.length) throw conflict('empty', 'None of the chosen leads can be called right now (in a session, a callback, or suppressed).');
  if (ids.length > 30) throw invalid(`A session is at most 30 leads; ${ids.length} were chosen.`);
  return { ...(await startSession(ctx, { opportunityIds: ids, idempotencyKey: i.idempotencyKey })), size: ids.length };
}

/** Rejection feedback per county and industry (last 120 days): fed into
 *  Find Leads recommendations so the same misses are not repeated. */
export async function feedback(ctx: Ctx) {
  const m = internal(ctx);
  const rows = await many<{ state: string | null; county: string | null; industry: string | null; decided: number; approved: number; rejected: number; reasons: Record<string, number> | null }>(ctx.db,
    `select b.state, b.hq_county as county, b.industry,
            count(*)::int as decided,
            count(*) filter (where o.approval_status='approved')::int as approved,
            count(*) filter (where o.approval_status='rejected')::int as rejected,
            (select jsonb_object_agg(r, n) from (select o2.approval_reason as r, count(*)::int as n from ops.lie_opportunities o2 join ops.lie_businesses b2 on b2.id=o2.business_id
              where o2.organization_id=$1 and o2.approval_status='rejected' and o2.approval_at > $2 and b2.state is not distinct from b.state and b2.hq_county is not distinct from b.hq_county and b2.industry is not distinct from b.industry group by 1) x) as reasons
       from ops.lie_opportunities o join ops.lie_businesses b on b.organization_id=o.organization_id and b.id=o.business_id
      where o.organization_id=$1 and o.approval_status in ('approved','rejected') and o.approval_at > $2
      group by 1,2,3`, [m.organizationId, new Date(ctx.now().getTime() - 120 * 86_400_000)]);
  return rows.map((r) => {
    const top = Object.entries(r.reasons ?? {}).sort((a, b) => b[1] - a[1])[0];
    return { ...r, approval_rate: r.decided ? Math.round((r.approved / r.decided) * 100) : null, top_reason: top ? { key: top[0], label: REJECT_LABEL[top[0] as RejectReason] ?? top[0], count: top[1] } : null };
  });
}

/** Find Leads recommendations (#76 §3): where (3–5 counties with reasons),
 *  who (up to 10 ranked industries) and how many. Every reason comes from
 *  this organization's own records or the loaded extracts; with too little
 *  data a county is marked exploratory rather than given an invented score. */
export async function recommend(ctx: Ctx, f: { mode: string; state: string; extractCounts?: Map<string, { county: string | null; industry: string; n: number }[]> }) {
  const m = internal(ctx);
  const p = lie();
  const st = US_STATES.find((s) => s.code === f.state);
  if (!st) throw invalid('Unknown state.');
  const hist = await many<{ county: string | null; industry: string | null; found: number; approved: number; rejected: number; calls: number; conversations: number; meetings: number; wins: number }>(ctx.db,
    `select b.hq_county as county, b.industry, count(distinct o.id)::int as found,
            count(distinct o.id) filter (where o.approval_status='approved')::int as approved,
            count(distinct o.id) filter (where o.approval_status='rejected')::int as rejected,
            count(a.id)::int as calls,
            count(a.id) filter (where a.reached='owner')::int as conversations,
            count(distinct o.id) filter (where o.status in ('booked','meeting_held','proposal','won'))::int as meetings,
            count(distinct o.id) filter (where o.status='won')::int as wins
       from ops.lie_opportunities o join ops.lie_businesses b on b.organization_id=o.organization_id and b.id=o.business_id
       left join ops.lie_call_attempts a on a.opportunity_id=o.id
      where o.organization_id=$1 and b.state=$2 group by 1,2`, [m.organizationId, f.state]);
  const supply = f.extractCounts?.get(f.state) ?? [];
  const seeded = Object.keys(p.places_seed[f.state]?.counties ?? {});
  const counties = new Map<string, { county: string; found: number; approved: number; rejected: number; calls: number; conversations: number; meetings: number; wins: number; supply: number }>();
  const get = (c: string) => counties.get(c) ?? (counties.set(c, { county: c, found: 0, approved: 0, rejected: 0, calls: 0, conversations: 0, meetings: 0, wins: 0, supply: 0 }), counties.get(c)!);
  for (const h of hist) if (h.county) { const x = get(h.county); x.found += h.found; x.approved += h.approved; x.rejected += h.rejected; x.calls += h.calls; x.conversations += h.conversations; x.meetings += h.meetings; x.wins += h.wins; }
  for (const s of supply) if (s.county && (!f.mode || f.mode !== 'quick_wins' || p.quick_wins.industries.includes(s.industry))) get(s.county).supply += s.n;
  for (const c of seeded) get(c);
  const scored = [...counties.values()].map((c) => {
    const decided = c.approved + c.rejected;
    const evidence = decided + c.calls;
    const score = (decided ? (c.approved / decided) * 40 : 0) + (c.calls ? (c.conversations / c.calls) * 30 : 0) + c.meetings * 8 + c.wins * 20 + Math.min(c.supply, 400) / 20;
    const reasons: string[] = [];
    if (c.supply) reasons.push(`${c.supply.toLocaleString('en-US')} businesses in the loaded extracts${f.mode === 'quick_wins' ? ' in Quick Wins industries' : ''}`);
    if (decided) reasons.push(`${c.approved} of ${decided} reviewed leads approved`);
    if (c.calls) reasons.push(`${c.conversations} owner conversations from ${c.calls} calls`);
    if (c.meetings) reasons.push(`${c.meetings} meeting${c.meetings === 1 ? '' : 's'} booked`);
    if (!reasons.length) reasons.push('No searches or calls here yet');
    return { county: c.county, score: Math.round(score * 10) / 10, exploratory: evidence < 10, reasons };
  }).sort((a, b) => b.score - a.score || a.county.localeCompare(b.county));
  const indHist = new Map<string, { approved: number; decided: number; meetings: number }>();
  for (const h of hist) if (h.industry) { const x = indHist.get(h.industry) ?? { approved: 0, decided: 0, meetings: 0 }; x.approved += h.approved; x.decided += h.approved + h.rejected; x.meetings += h.meetings; indHist.set(h.industry, x); }
  const base = f.mode === 'quick_wins' ? p.quick_wins.industries : Object.keys(p.industries);
  const industries = base.filter((k) => p.industries[k]).map((k, i) => {
    const h = indHist.get(k);
    const sup = supply.filter((s) => s.industry === k).reduce((n, s) => n + s.n, 0);
    const score = (h?.decided ? (h.approved / h.decided) * 50 : 0) + (h?.meetings ?? 0) * 10 + Math.min(sup, 300) / 15 + (base.length - i) * 0.5;
    const why = [sup ? `${sup.toLocaleString('en-US')} in extracts` : null, h?.decided ? `${h.approved} of ${h.decided} approved` : null, h?.meetings ? `${h.meetings} meetings` : null].filter(Boolean).join(' · ') || (f.mode === 'quick_wins' ? 'Quick Wins fit (visual or trade, often sole-proprietor)' : 'No history yet');
    return { key: k, label: p.industries[k].label, score: Math.round(score * 10) / 10, why, exploratory: !h?.decided };
  }).sort((a, b) => b.score - a.score).slice(0, 10);
  return { state: f.state, stateName: st.name, timezone: timezoneFor(f.state), counties: scored.slice(0, 5), industries, counts: [10, 20, 50, 100, 300], defaultCount: 20 };
}
