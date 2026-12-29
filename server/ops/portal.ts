import { one, many, tx } from './db';
import type { Ctx, MembershipRef } from './context';
import { audit } from './audit';
import { ApiError, conflict, denied, invalid, notFound } from './errors';
import { acceptProposal, type ProposalOption } from './commercial';

// Client portal projection (separate entry: portal.html). A client sees
// ONLY their own company's published engagement projection: approved
// proposals (never internal notes), agreement and payment state, the
// onboarding items requested from them, and released deliverables. Never
// tasks, scores, transcripts, other clients' ids or team paperwork.

export function clientMember(ctx: Ctx): MembershipRef & { clientId: string } {
  const p = ctx.principal;
  if (p.kind !== 'user') throw new ApiError(401, 'unauthenticated', 'Sign in to continue.');
  const m = p.membership;
  if (!m || m.role !== 'client' || !m.clientId) throw denied('This portal is for clients. Team members use the operations app.');
  if (m.status !== 'active') throw denied('Your portal access is not active. Contact Made by Marq.');
  return m as MembershipRef & { clientId: string };
}

export async function portalHome(ctx: Ctx) {
  const m = clientMember(ctx);
  const client = await one<{ name: string }>(ctx.db, `select name from ops.clients where id=$1 and organization_id=$2`, [m.clientId, m.organizationId]);
  const engagements = await many<{ id: string; title: string; stage: string; status: string }>(ctx.db, `select id, title, stage, status from ops.engagements where client_id=$1 order by sequence desc`, [m.clientId]);
  const ids = engagements.map((e) => e.id);
  const [proposals, agreements, installments, onboarding, releases] = await Promise.all([
    many(ctx.db, `select id, engagement_id, version, status, currency, line_items, total_minor, scope, expires_at, content_hash, options, accepted_option
                    from ops.proposal_versions where engagement_id = any($1) and status in ('approved','sent','accepted') and approved_hash = content_hash order by version desc`, [ids]),
    many(ctx.db, `select id, engagement_id, version, status, sent_at, client_signed_at, countersigned_at from ops.agreement_versions where engagement_id = any($1) and status <> 'draft' and status <> 'approved'`, [ids]),
    many<{ id: string; sequence: number; amount_minor: string; currency: string; due_at: Date; status: string; engagement_id: string }>(ctx.db,
      `select i.id, i.sequence, i.amount_minor, i.currency, i.due_at, i.status, s.engagement_id from ops.billing_installments i join ops.billing_schedules s on s.id=i.schedule_id where s.engagement_id = any($1) order by i.sequence`, [ids]),
    many(ctx.db, `select i.id, i.key, i.title, i.status, i.note, ch.completed_at from ops.onboarding_items i join ops.onboarding_checklists ch on ch.id=i.checklist_id
                    where ch.engagement_id = any($1) and i.audience='client' order by i.key`, [ids]),
    many(ctx.db, `select r.id, r.released_at, a.title, v.version, v.mime_type, v.byte_size, r.artifact_version_id from ops.releases r join ops.artifact_versions v on v.id=r.artifact_version_id
                    join ops.artifacts a on a.id=v.artifact_id where r.client_id=$1 order by r.released_at desc`, [m.clientId]),
  ]);
  // line_items is stored as { items, plan } (commercial.ts). The portal gets a typed, flat projection
  // so the browser never has to know the storage shape.
  const portalProposals = proposals.map((p: any) => {
    const stored = (p.line_items ?? {}) as { items?: unknown; plan?: unknown };
    const lineItems = Array.isArray(stored.items) ? (stored.items as { description: string; quantity: number; unitMinor: number }[]) : [];
    const paymentPlan = Array.isArray(stored.plan) ? (stored.plan as { label: string; percent: number; dueDays: number }[]) : [];
    const { line_items: _raw, options: rawOptions, ...rest } = p;
    // Options (DEV-132): names, lines, server totals and installments only;
    // never catalog ids, hashes or internal notes.
    const options = Array.isArray(rawOptions) ? (rawOptions as ProposalOption[]).map((o) => ({
      key: o.key, name: o.name, summary: o.summary, totalMinor: o.totalMinor,
      // Package terms, the discount and the fee type are client-facing; override
      // and custom-line reasons, list prices and catalog ids stay internal.
      lines: o.lines.map((l) => ({
        name: l.name, unit: l.unit, quantity: l.quantity, unitMinor: l.unitMinor, amountMinor: l.amountMinor,
        discountMinor: l.discountMinor ?? 0, feeType: l.feeType ?? 'one_time', interval: l.interval ?? null,
        terms: l.terms ? { summary: l.terms.summary, deliverables: l.terms.deliverables, exclusions: l.terms.exclusions, turnaroundMinDays: l.terms.turnaroundMinDays, turnaroundMaxDays: l.terms.turnaroundMaxDays, revisionRounds: l.terms.revisionRounds } : null,
      })),
      installments: o.installments.map((s) => ({ sequence: s.sequence, label: s.label, amountMinor: s.amountMinor, dueDays: s.dueDays })),
      recurring: o.recurring ?? [],
    })) : null;
    return { ...rest, options, lineItems: lineItems.map((li) => ({ description: li.description, quantity: li.quantity, unitMinor: li.unitMinor })), paymentPlan: paymentPlan.map((s) => ({ label: s.label, percent: s.percent, dueDays: s.dueDays })) };
  });
  // A payment can be started from the portal when it is open and the
  // agreement is signed; the button asks for a fresh pay link.
  const signed = new Set((agreements as Array<{ engagement_id: string; status: string }>).filter((a) => ['client_signed', 'countersigned'].includes(a.status)).map((a) => a.engagement_id));
  const withLinks = installments.map((i) => ({ ...i, payable: ['open', 'expired', 'failed'].includes(i.status) && signed.has(i.engagement_id) }));
  return { client: client?.name ?? '', engagements: engagements.map((e) => ({ id: e.id, title: e.title, stage: e.stage, status: e.status })), proposals: portalProposals, agreements, installments: withLinks, onboarding, releases };
}

export async function portalAcceptProposal(ctx: Ctx, proposalId: string, contentHashSeen: string, optionKey: string | null = null) {
  const m = clientMember(ctx);
  return tx(ctx.db, async (c) => {
    const p = await one<{ client_id: string }>(c, `select client_id from ops.proposal_versions where id=$1`, [proposalId]);
    if (!p || p.client_id !== m.clientId) {
      await audit(ctx.db, ctx, { action: 'portal.proposal_accept', subjectType: 'proposal_version', subjectId: proposalId, outcome: 'denied' });
      throw notFound('proposal');
    }
    return acceptProposal(c, ctx, proposalId, contentHashSeen, null, optionKey);
  });
}

export async function portalSubmitItem(ctx: Ctx, itemId: string, content: { filename: string; mime: string; base64: string } | null, note?: string) {
  const m = clientMember(ctx);
  return tx(ctx.db, async (c) => {
    const it = await one<{ id: string; audience: string; status: string; client_id: string; organization_id: string }>(c,
      `select i.id, i.audience, i.status, ch.client_id, ch.organization_id from ops.onboarding_items i join ops.onboarding_checklists ch on ch.id=i.checklist_id where i.id=$1`, [itemId]);
    if (!it || it.client_id !== m.clientId || it.audience !== 'client') {
      await audit(ctx.db, ctx, { action: 'portal.item_submit', subjectType: 'onboarding_item', subjectId: itemId, outcome: 'denied' });
      throw notFound('item');
    }
    if (it.status === 'accepted' || it.status === 'waived') throw conflict('closed', 'This item is already complete.');
    let key: string | null = null;
    if (content) {
      const body = Buffer.from(content.base64, 'base64');
      if (body.length === 0 || body.length > 5_000_000) throw invalid('Files must be between 1 byte and 5 MB.');
      if (!/^[\w.-]{1,120}$/.test(content.filename)) throw invalid('Use a simple file name.');
      key = `orgs/${it.organization_id}/clients/${m.clientId}/onboarding/${itemId}/${Date.now()}-${content.filename}`;
      await ctx.providers.storage.put(key, body, content.mime);
    }
    await c.query(`update ops.onboarding_items set status='submitted', storage_key=coalesce($2, storage_key), note=coalesce($3, note), updated_by=$4, updated_at=now() where id=$1`, [itemId, key, note ?? null, m.id]);
    await audit(c, ctx, { action: 'portal.item_submit', subjectType: 'onboarding_item', subjectId: itemId, outcome: 'succeeded', metadata: { file: Boolean(key) } });
    return { ok: true };
  });
}

export async function portalDownload(ctx: Ctx, artifactVersionId: string) {
  const m = clientMember(ctx);
  const r = await one<{ storage_key: string; mime_type: string }>(ctx.db,
    `select v.storage_key, v.mime_type from ops.releases r join ops.artifact_versions v on v.id=r.artifact_version_id where r.artifact_version_id=$1 and r.client_id=$2`, [artifactVersionId, m.clientId]);
  if (!r) throw notFound('file');
  const obj = await ctx.providers.storage.get(r.storage_key);
  if (!obj) throw new ApiError(503, 'storage_unavailable', 'The file is temporarily unavailable. Try again shortly.');
  return obj;
}
