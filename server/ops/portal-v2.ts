import { many, one, tx } from './db';
import type { Ctx, MembershipRef } from './context';
import { assertClientAccess, member, requireOwnerStepUp } from './authz';
import { audit } from './audit';
import { ApiError, conflict, denied, invalid, notFound } from './errors';
import { clientMember } from './portal';

// Client portal v2 (§10), adapted from Mastermind's ClientPortal.tsx and
// schema_057 to Postgres with server authorization. Four tabs: Home,
// Progress, Numbers, Help.
//
// Isolation: every read and write is scoped to ONE client id, which comes
// from the signed-in client's membership, never from the request. The only
// exception is the owner's read-only "View as client" (?as=<clientId>),
// which is owner-only, audited, and refuses every write. The projection
// never includes internal notes, tasks, costs, margins, agent runs, War Room
// messages or another client's ids.

export interface Viewer { clientId: string; organizationId: string; membershipId: string; viewAs: boolean; displayName: string | null; email: string }

/** The client, or the owner viewing as a client (read-only). */
export async function portalViewer(ctx: Ctx, asClientId?: string | null): Promise<Viewer> {
  if (!asClientId) {
    const m = clientMember(ctx);
    return { clientId: m.clientId, organizationId: m.organizationId, membershipId: m.id, viewAs: false, displayName: m.displayName, email: m.email };
  }
  const m = member(ctx);
  if (m.role !== 'owner') {
    await audit(ctx.db, ctx, { action: 'portal.view_as', subjectType: 'client', subjectId: asClientId, outcome: 'denied', metadata: { role: m.role } });
    throw notFound('client');
  }
  const c = await one<{ id: string }>(ctx.db, `select id from ops.clients where id=$1 and organization_id=$2`, [asClientId, m.organizationId]);
  if (!c) throw notFound('client');
  await audit(ctx.db, ctx, { action: 'portal.view_as', subjectType: 'client', subjectId: asClientId, outcome: 'allowed' });
  return { clientId: c.id, organizationId: m.organizationId, membershipId: m.id, viewAs: true, displayName: m.displayName, email: m.email };
}

const PERIODS: Record<string, number> = { '7': 7, '30': 30, '90': 90, '365': 365 };

export async function portalSummary(ctx: Ctx, opts: { as?: string | null; period?: string }) {
  const v = await portalViewer(ctx, opts.as);
  const days = PERIODS[opts.period ?? '30'] ?? 30;
  const now = ctx.now();
  const since = new Date(now.getTime() - days * 86_400_000);
  const [client, projects, milestones, reviews, update, changelog, resources, releases, tickets, metrics, engagements] = await Promise.all([
    one<{ name: string }>(ctx.db, `select name from ops.clients where id=$1 and organization_id=$2`, [v.clientId, v.organizationId]),
    many<{ id: string; name: string; status: string; open: number; done_week: number }>(ctx.db,
      `select p.id, p.name, p.status,
              (select count(*)::int from ops.tasks t where t.project_id=p.id and t.status in ('todo','in_progress','blocked','in_review')) open,
              (select count(*)::int from ops.tasks t where t.project_id=p.id and t.status='done' and t.updated_at > now() - interval '7 days') done_week
         from ops.projects p where p.organization_id=$1 and p.client_id=$2 and p.status <> 'cancelled' order by p.created_at`, [v.organizationId, v.clientId]),
    // Milestones of each project's latest APPROVED plan: what the client bought.
    many<{ project_id: string; key: string; title: string; due_at: Date | null; progress: number }>(ctx.db,
      `select pv.project_id, ms.key, ms.title, ms.due_at, ms.progress from ops.plan_milestones ms
         join ops.plan_versions pv on pv.id=ms.plan_version_id
        where pv.organization_id=$1 and pv.client_id=$2 and pv.status='approved'
          and pv.version = (select max(x.version) from ops.plan_versions x where x.project_id=pv.project_id and x.status='approved')
        order by ms.due_at nulls last, ms.key`, [v.organizationId, v.clientId]),
    many<{ id: string; title: string; note: string | null; status: string; requested_at: Date; decided_at: Date | null; artifact_version_id: string; version: number; mime_type: string; byte_size: string; summary: string | null; artifact_title: string }>(ctx.db,
      `select r.id, r.title, r.note, r.status, r.requested_at, r.decided_at, r.artifact_version_id, av.version, av.mime_type, av.byte_size, av.summary, a.title as artifact_title
         from ops.portal_reviews r join ops.artifact_versions av on av.organization_id=r.organization_id and av.id=r.artifact_version_id
         join ops.artifacts a on a.organization_id=av.organization_id and a.id=av.artifact_id
        where r.organization_id=$1 and r.client_id=$2 and r.status in ('pending','approved','changes_requested') order by r.status='pending' desc, r.requested_at desc limit 50`, [v.organizationId, v.clientId]),
    one<{ week_of: string; body: string; created_at: Date }>(ctx.db, `select to_char(week_of,'YYYY-MM-DD') week_of, body, created_at from ops.portal_updates where organization_id=$1 and client_id=$2 order by week_of desc limit 1`, [v.organizationId, v.clientId]),
    many(ctx.db, `select id, what, why, to_char(happened_on,'YYYY-MM-DD') happened_on from ops.portal_changelog where organization_id=$1 and client_id=$2 and visible_to_client order by happened_on desc, created_at desc limit 100`, [v.organizationId, v.clientId]),
    many(ctx.db, `select id, kind, title, url from ops.portal_resources where organization_id=$1 and client_id=$2 order by created_at desc`, [v.organizationId, v.clientId]),
    many(ctx.db, `select r.id, r.released_at, a.title, v.version, v.mime_type, r.artifact_version_id from ops.releases r join ops.artifact_versions v on v.id=r.artifact_version_id
                    join ops.artifacts a on a.id=v.artifact_id where r.organization_id=$1 and r.client_id=$2 order by r.released_at desc`, [v.organizationId, v.clientId]),
    many<{ id: string; kind: string; title: string; status: string; escalated: boolean; created_at: Date; updated_at: Date }>(ctx.db,
      `select id, kind, title, status, escalated, created_at, updated_at from ops.portal_tickets where organization_id=$1 and client_id=$2 order by updated_at desc limit 50`, [v.organizationId, v.clientId]),
    many<{ metric: string; period_start: string; value: string; source: string }>(ctx.db,
      `select metric, to_char(period_start,'YYYY-MM-DD') period_start, value, source from ops.portal_metrics where organization_id=$1 and client_id=$2 and period_start >= $3::date order by period_start`, [v.organizationId, v.clientId, since]),
    many<{ stage: string; status: string }>(ctx.db, `select stage, status from ops.engagements where client_id=$1 and organization_id=$2`, [v.clientId, v.organizationId]),
  ]);
  const ids = tickets.map((t) => t.id);
  const messages = ids.length ? await many<{ id: string; ticket_id: string; author_kind: string; body: string; attachment_name: string | null; attachment_mime: string | null; created_at: Date }>(ctx.db,
    `select id, ticket_id, author_kind, body, attachment_name, attachment_mime, created_at from ops.portal_messages where organization_id=$1 and ticket_id = any($2) order by created_at`, [v.organizationId, ids]) : [];
  const overall = milestones.length ? Math.round(milestones.reduce((s, x) => s + x.progress, 0) / milestones.length) : null;
  const launched = projects.some((p) => p.status === 'completed') || engagements.some((e) => e.stage === 'ongoing_service');
  const series = (metric: string) => {
    const rows = metrics.filter((x) => x.metric === metric);
    if (!rows.length) return { total: null, points: [], source: null, reason: 'Not available: no verified numbers have been recorded for this period yet.' };
    return { total: rows.reduce((s, x) => s + Number(x.value), 0), points: rows.map((x) => ({ periodStart: x.period_start, value: Number(x.value) })), source: [...new Set(rows.map((x) => x.source))].join(', '), reason: null };
  };
  return {
    viewAs: v.viewAs,
    readOnly: v.viewAs,
    client: { name: client?.name ?? '' },
    greetingName: v.viewAs ? null : (v.displayName || null),
    phase: launched ? 'performance' : 'build',
    team: {
      projects: projects.map((p) => ({ name: p.name, status: p.status, workInProgress: p.open, finishedThisWeek: p.done_week })),
      growthManager: { kind: 'ai', active: false, note: 'Your Growth Manager is an AI assistant. It is not switched on for your account yet, so every message goes to a person at Made by Marq.' },
    },
    approvals: reviews.filter((r) => r.status === 'pending').map(reviewView),
    decided: reviews.filter((r) => r.status !== 'pending').map(reviewView),
    progress: { overall, milestones: milestones.map((x) => ({ key: x.key, title: x.title, dueAt: x.due_at, progress: x.progress, done: x.progress >= 100 })) },
    weeklyUpdate: update ? { weekOf: update.week_of, body: update.body } : null,
    changelog, resources,
    deliverables: releases,
    numbers: { periodDays: days, inquiries: series('inquiries'), appointments: series('appointments'), revenueMinor: series('revenue_minor') },
    tickets: tickets.map((t) => ({ ...t, messages: messages.filter((m) => m.ticket_id === t.id).map(({ ticket_id: _t, ...m }) => ({ ...m, author: m.author_kind === 'client' ? 'You' : 'Made by Marq' })) })),
  };
}

const reviewView = (r: { id: string; title: string; note: string | null; status: string; requested_at: Date; decided_at: Date | null; artifact_version_id: string; version: number; mime_type: string; byte_size: string; summary: string | null; artifact_title: string }) => ({
  id: r.id, title: r.title, note: r.note, status: r.status, requestedAt: r.requested_at, decidedAt: r.decided_at,
  artifactVersionId: r.artifact_version_id, version: r.version, mime: r.mime_type, bytes: Number(r.byte_size), summary: r.summary, deliverable: r.artifact_title,
  previewable: ['image/png', 'image/jpeg', 'application/pdf'].includes(r.mime_type),
});

function writer(v: Viewer) {
  if (v.viewAs) throw denied('View as client is read-only.', 'read_only');
}

/** Version-specific decision: the client sends the artifact version they
 *  looked at; if the team has since asked about a newer version, the stale
 *  decision is refused. Approve, or request changes (want / avoid / prefer,
 *  optionally pointing at a specific element), audited. */
export async function decideReview(ctx: Ctx, reviewId: string, i: { decision: 'approve' | 'changes'; artifactVersionId: string; note?: string | null; want?: string; avoid?: string; prefer?: string; element?: string | null }) {
  const v = await portalViewer(ctx, null);
  writer(v);
  return tx(ctx.db, async (c) => {
    const r = await one<{ id: string; client_id: string; status: string; artifact_version_id: string; title: string }>(c,
      `select id, client_id, status, artifact_version_id, title from ops.portal_reviews where id=$1 and organization_id=$2 for update`, [reviewId, v.organizationId]);
    if (!r || r.client_id !== v.clientId) {
      await audit(ctx.db, ctx, { action: 'portal.review_decide', subjectType: 'portal_review', subjectId: reviewId, outcome: 'denied' });
      throw notFound('approval');
    }
    if (r.artifact_version_id !== i.artifactVersionId) throw conflict('stale_version', 'A newer version is waiting for you. Reload to see it.');
    if (r.status !== 'pending') throw conflict('decided', 'You already answered this one.');
    let ticketId: string | null = null;
    if (i.decision === 'approve') {
      await c.query(`update ops.portal_reviews set status='approved', decided_by=$2, decided_at=now(), decision_note=$3 where id=$1`, [r.id, v.membershipId, i.note ?? null]);
    } else {
      const want = i.want?.trim(), avoid = i.avoid?.trim(), prefer = i.prefer?.trim();
      if (!want || !avoid || !prefer) throw invalid('Tell us what you want changed, what to avoid and what you would prefer.');
      await c.query(`update ops.portal_reviews set status='changes_requested', decided_by=$2, decided_at=now(), decision_note=$3 where id=$1`, [r.id, v.membershipId, want]);
      const t = await one<{ id: string }>(c,
        `insert into ops.portal_tickets (organization_id, client_id, kind, title, want, avoid, prefer, element, review_id, artifact_version_id, created_by)
         values ($1,$2,'change_request',$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
        [v.organizationId, v.clientId, `Changes to ${r.title}`.slice(0, 200), want, avoid, prefer, i.element?.trim() || null, r.id, r.artifact_version_id, v.membershipId]);
      ticketId = t!.id;
      await c.query(`insert into ops.portal_messages (organization_id, ticket_id, author_kind, author_membership_id, body) values ($1,$2,'client',$3,$4)`,
        [v.organizationId, ticketId, v.membershipId, `Want: ${want}\nAvoid: ${avoid}\nPrefer: ${prefer}${i.element?.trim() ? `\nElement: ${i.element.trim()}` : ''}`]);
    }
    await audit(c, ctx, { action: i.decision === 'approve' ? 'portal.review_approve' : 'portal.review_changes', subjectType: 'portal_review', subjectId: r.id, outcome: 'succeeded',
      scope: { client_id: v.clientId }, metadata: { artifact_version_id: r.artifact_version_id, ticket_id: ticketId } });
    return { ok: true, ticketId };
  });
}

/** The file behind an approval (client, or the owner viewing as client). */
export async function reviewFile(ctx: Ctx, reviewId: string, as?: string | null) {
  const v = await portalViewer(ctx, as);
  const r = await one<{ storage_key: string; mime_type: string }>(ctx.db,
    `select av.storage_key, av.mime_type from ops.portal_reviews r join ops.artifact_versions av on av.organization_id=r.organization_id and av.id=r.artifact_version_id
      where r.id=$1 and r.organization_id=$2 and r.client_id=$3 and r.status <> 'withdrawn'`, [reviewId, v.organizationId, v.clientId]);
  if (!r) throw notFound('file');
  const obj = await ctx.providers.storage.get(r.storage_key);
  if (!obj) throw new ApiError(503, 'storage_unavailable', 'The file is temporarily unavailable. Try again shortly.');
  return obj;
}

const MIMES = ['application/pdf', 'image/png', 'image/jpeg', 'text/plain'] as const;
export interface Attachment { filename: string; mime: (typeof MIMES)[number]; base64: string }

async function storeAttachment(ctx: Ctx, orgId: string, clientId: string, ticketId: string, a: Attachment) {
  const body = Buffer.from(a.base64, 'base64');
  if (body.length === 0 || body.length > 5_000_000) throw invalid('Files must be between 1 byte and 5 MB.');
  if (!/^[\w.-]{1,120}$/.test(a.filename)) throw invalid('Use a simple file name (letters, digits, dot, dash).');
  const key = `orgs/${orgId}/clients/${clientId}/portal/tickets/${ticketId}/${Date.now()}-${a.filename}`;
  await ctx.providers.storage.put(key, body, a.mime);
  return { key, size: body.length };
}

export async function createTicket(ctx: Ctx, i: { kind: 'help' | 'change_request' | 'bug'; title: string; body: string; want?: string | null; avoid?: string | null; prefer?: string | null; element?: string | null; escalate: boolean; attachment?: Attachment | null }) {
  const v = await portalViewer(ctx, null);
  writer(v);
  if (i.kind === 'change_request' && !(i.want?.trim() && i.avoid?.trim() && i.prefer?.trim())) throw invalid('Tell us what you want, what to avoid and what you would prefer.');
  return tx(ctx.db, async (c) => {
    const t = (await one<{ id: string }>(c,
      `insert into ops.portal_tickets (organization_id, client_id, kind, title, want, avoid, prefer, element, escalated, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
      [v.organizationId, v.clientId, i.kind, i.title.trim(), i.want?.trim() || null, i.avoid?.trim() || null, i.prefer?.trim() || null, i.element?.trim() || null, i.escalate || i.kind !== 'help', v.membershipId]))!;
    const file = i.attachment ? await storeAttachment(ctx, v.organizationId, v.clientId, t.id, i.attachment) : null;
    await c.query(`insert into ops.portal_messages (organization_id, ticket_id, author_kind, author_membership_id, body, attachment_key, attachment_name, attachment_mime, attachment_size)
                   values ($1,$2,'client',$3,$4,$5,$6,$7,$8)`, [v.organizationId, t.id, v.membershipId, i.body.trim(), file?.key ?? null, i.attachment?.filename ?? null, i.attachment?.mime ?? null, file?.size ?? null]);
    await audit(c, ctx, { action: 'portal.ticket_create', subjectType: 'portal_ticket', subjectId: t.id, outcome: 'succeeded', scope: { client_id: v.clientId }, metadata: { kind: i.kind, escalated: i.escalate, file: Boolean(file) } });
    return { id: t.id };
  });
}

/** A message on a ticket, from the client (their own tickets only) or from
 *  the team (anyone who may access that company). */
export async function postMessage(ctx: Ctx, ticketId: string, i: { body: string; attachment?: Attachment | null }) {
  const p = ctx.principal;
  const isClient = p.kind === 'user' && p.membership?.role === 'client';
  return tx(ctx.db, async (c) => {
    // Only the caller's organization is searched: another org's ticket reads
    // exactly like a missing one and is never locked.
    const org = p.kind === 'user' ? p.membership?.organizationId ?? null : null;
    const t = org ? await one<{ id: string; organization_id: string; client_id: string; status: string }>(c, `select id, organization_id, client_id, status from ops.portal_tickets where id=$1 and organization_id=$2 for update`, [ticketId, org]) : undefined;
    let author: MembershipRef;
    if (isClient) {
      const m = clientMember(ctx);
      if (!t || t.client_id !== m.clientId || t.organization_id !== m.organizationId) {
        await audit(ctx.db, ctx, { action: 'portal.message', subjectType: 'portal_ticket', subjectId: ticketId, outcome: 'denied' });
        throw notFound('conversation');
      }
      author = m;
    } else {
      if (!t) throw notFound('conversation');
      author = await assertClientAccess(ctx, c, t.client_id);
      if (author.organizationId !== t.organization_id) throw notFound('conversation');
    }
    const file = i.attachment ? await storeAttachment(ctx, t.organization_id, t.client_id, t.id, i.attachment) : null;
    await c.query(`insert into ops.portal_messages (organization_id, ticket_id, author_kind, author_membership_id, body, attachment_key, attachment_name, attachment_mime, attachment_size)
                   values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [t.organization_id, t.id, isClient ? 'client' : 'team', author.id, i.body.trim(), file?.key ?? null, i.attachment?.filename ?? null, i.attachment?.mime ?? null, file?.size ?? null]);
    await c.query(`update ops.portal_tickets set status=$2, updated_at=now() where id=$1`, [t.id, isClient ? (t.status === 'resolved' ? 'open' : t.status === 'answered' ? 'open' : t.status) : 'answered']);
    await audit(c, ctx, { action: 'portal.message', subjectType: 'portal_ticket', subjectId: t.id, outcome: 'succeeded', scope: { client_id: t.client_id }, metadata: { from: isClient ? 'client' : 'team', file: Boolean(file) } });
    return { ok: true };
  });
}

export async function resolveTicket(ctx: Ctx, ticketId: string) {
  const v = await portalViewer(ctx, null);
  writer(v);
  const r = await ctx.db.query(`update ops.portal_tickets set status='resolved', updated_at=now() where id=$1 and organization_id=$2 and client_id=$3 and status <> 'resolved'`, [ticketId, v.organizationId, v.clientId]);
  if (!r.rowCount) throw notFound('conversation');
  await audit(ctx.db, ctx, { action: 'portal.ticket_resolve', subjectType: 'portal_ticket', subjectId: ticketId, outcome: 'succeeded', scope: { client_id: v.clientId } });
  return { ok: true };
}

export async function messageAttachment(ctx: Ctx, messageId: string, as?: string | null) {
  const p = ctx.principal;
  const isClient = p.kind === 'user' && p.membership?.role === 'client';
  const r = await one<{ attachment_key: string | null; attachment_mime: string | null; client_id: string; organization_id: string }>(ctx.db,
    `select m.attachment_key, m.attachment_mime, t.client_id, t.organization_id from ops.portal_messages m join ops.portal_tickets t on t.organization_id=m.organization_id and t.id=m.ticket_id where m.id=$1 and m.organization_id=$2`, [messageId, p.kind === 'user' ? p.membership?.organizationId ?? null : null]);
  if (isClient || as) {
    const v = await portalViewer(ctx, as);
    if (!r || r.client_id !== v.clientId || r.organization_id !== v.organizationId) throw notFound('file');
  } else {
    if (!r) throw notFound('file');
    await assertClientAccess(ctx, ctx.db, r.client_id);
  }
  if (!r.attachment_key) throw notFound('file');
  const obj = await ctx.providers.storage.get(r.attachment_key);
  if (!obj) throw new ApiError(503, 'storage_unavailable', 'The file is temporarily unavailable. Try again shortly.');
  return { body: obj.body, mime: r.attachment_mime ?? obj.mime };
}

// ── Team side (authoring what the client sees) ───────────────────────────

async function teamWriter(ctx: Ctx, clientId: string) {
  const m = await assertClientAccess(ctx, ctx.db, clientId);
  if (m.role === 'staff') throw denied('Only the owner and managers publish to the client portal.');
  return m;
}

/** Ask the client to approve one specific artifact version. Earlier pending
 *  requests for other versions of the same deliverable are superseded. */
export async function requestReview(ctx: Ctx, clientId: string, i: { artifactVersionId: string; title: string; note: string | null }) {
  const m = await teamWriter(ctx, clientId);
  return tx(ctx.db, async (c) => {
    const av = await one<{ id: string; artifact_id: string; status: string }>(c, `select id, artifact_id, status from ops.artifact_versions where id=$1 and organization_id=$2 and client_id=$3`, [i.artifactVersionId, m.organizationId, clientId]);
    if (!av) throw notFound('deliverable version');
    if (av.status === 'rejected' || av.status === 'superseded') throw conflict('version_closed', 'That version was rejected or replaced.');
    await c.query(`update ops.portal_reviews r set status='superseded' from ops.artifact_versions x
                    where r.organization_id=$1 and r.client_id=$2 and r.status='pending' and x.id=r.artifact_version_id and x.artifact_id=$3 and r.artifact_version_id <> $4`, [m.organizationId, clientId, av.artifact_id, av.id]);
    const r = await one<{ id: string }>(c, `insert into ops.portal_reviews (organization_id, client_id, artifact_version_id, title, note, requested_by) values ($1,$2,$3,$4,$5,$6)
        on conflict (organization_id, artifact_version_id) where status='pending' do nothing returning id`, [m.organizationId, clientId, av.id, i.title.trim(), i.note?.trim() || null, m.id]);
    if (!r) throw conflict('exists', 'The client is already asked to approve this version.');
    await audit(c, ctx, { action: 'portal.review_request', subjectType: 'portal_review', subjectId: r.id, outcome: 'succeeded', scope: { client_id: clientId }, metadata: { artifact_version_id: av.id } });
    return { id: r.id };
  });
}

export async function addChangelog(ctx: Ctx, clientId: string, i: { what: string; why: string | null; happenedOn: string | null; visible: boolean }) {
  const m = await teamWriter(ctx, clientId);
  const r = await one<{ id: string }>(ctx.db, `insert into ops.portal_changelog (organization_id, client_id, what, why, happened_on, visible_to_client, created_by) values ($1,$2,$3,$4,coalesce($5::date, current_date),$6,$7) returning id`,
    [m.organizationId, clientId, i.what.trim(), i.why?.trim() || null, i.happenedOn, i.visible, m.id]);
  await audit(ctx.db, ctx, { action: 'portal.changelog_add', subjectType: 'client', subjectId: clientId, outcome: 'succeeded', metadata: { visible: i.visible } });
  return r;
}

export async function setWeeklyUpdate(ctx: Ctx, clientId: string, i: { weekOf: string; body: string }) {
  const m = await teamWriter(ctx, clientId);
  await ctx.db.query(`insert into ops.portal_updates (organization_id, client_id, week_of, body, created_by) values ($1,$2,$3::date,$4,$5)
      on conflict (organization_id, client_id, week_of) do update set body=excluded.body, created_by=excluded.created_by, created_at=now()`, [m.organizationId, clientId, i.weekOf, i.body.trim(), m.id]);
  await audit(ctx.db, ctx, { action: 'portal.weekly_update', subjectType: 'client', subjectId: clientId, outcome: 'succeeded', metadata: { week_of: i.weekOf } });
  return { ok: true };
}

export async function addResource(ctx: Ctx, clientId: string, i: { kind: 'guide' | 'video' | 'link'; title: string; url: string }) {
  const m = await teamWriter(ctx, clientId);
  const r = await one<{ id: string }>(ctx.db, `insert into ops.portal_resources (organization_id, client_id, kind, title, url, created_by) values ($1,$2,$3,$4,$5,$6) returning id`, [m.organizationId, clientId, i.kind, i.title.trim(), i.url.trim(), m.id]);
  await audit(ctx.db, ctx, { action: 'portal.resource_add', subjectType: 'client', subjectId: clientId, outcome: 'succeeded', metadata: { kind: i.kind } });
  return r;
}

/** A verified number for one period, with its source. Revenue is the owner's
 *  to record (step-up); inquiries and appointments the owner's or a manager's. */
export async function recordMetric(ctx: Ctx, clientId: string, i: { metric: 'inquiries' | 'appointments' | 'revenue_minor'; periodStart: string; value: number; source: string }) {
  const m = await teamWriter(ctx, clientId);
  return tx(ctx.db, async (c) => {
    if (i.metric === 'revenue_minor') await requireOwnerStepUp(ctx, c, 'portal.metric_revenue');
    await c.query(`insert into ops.portal_metrics (organization_id, client_id, metric, period_start, value, source, recorded_by) values ($1,$2,$3,$4::date,$5,$6,$7)
        on conflict (organization_id, client_id, metric, period_start) do update set value=excluded.value, source=excluded.source, recorded_by=excluded.recorded_by, recorded_at=now()`,
      [m.organizationId, clientId, i.metric, i.periodStart, i.value, i.source.trim(), m.id]);
    await audit(c, ctx, { action: 'portal.metric', subjectType: 'client', subjectId: clientId, outcome: 'succeeded', metadata: { metric: i.metric, period_start: i.periodStart, source: i.source } });
    return { ok: true };
  });
}

/** Team view of one client's portal activity (tickets with messages, reviews). */
export async function teamPortal(ctx: Ctx, clientId: string) {
  const m = await assertClientAccess(ctx, ctx.db, clientId);
  const [tickets, reviews, versions, updates, changelog, resources, metrics] = await Promise.all([
    many<{ id: string; kind: string; title: string; want: string | null; avoid: string | null; prefer: string | null; element: string | null; status: string; escalated: boolean; updated_at: Date }>(ctx.db,
      `select id, kind, title, want, avoid, prefer, element, status, escalated, updated_at from ops.portal_tickets where organization_id=$1 and client_id=$2 order by updated_at desc limit 100`, [m.organizationId, clientId]),
    many(ctx.db, `select r.id, r.title, r.status, r.requested_at, r.decided_at, r.decision_note, av.version, a.title as deliverable from ops.portal_reviews r
                    join ops.artifact_versions av on av.id=r.artifact_version_id join ops.artifacts a on a.id=av.artifact_id where r.organization_id=$1 and r.client_id=$2 order by r.requested_at desc limit 100`, [m.organizationId, clientId]),
    many(ctx.db, `select av.id, av.version, av.status, a.title from ops.artifact_versions av join ops.artifacts a on a.id=av.artifact_id where av.organization_id=$1 and av.client_id=$2 and av.status not in ('rejected','superseded') order by a.title, av.version desc`, [m.organizationId, clientId]),
    // What the team already published (G2 authoring card on the client record).
    many(ctx.db, `select to_char(week_of,'YYYY-MM-DD') week_of, body, created_at from ops.portal_updates where organization_id=$1 and client_id=$2 order by week_of desc limit 8`, [m.organizationId, clientId]),
    many(ctx.db, `select id, what, why, to_char(happened_on,'YYYY-MM-DD') happened_on, visible_to_client from ops.portal_changelog where organization_id=$1 and client_id=$2 order by happened_on desc, created_at desc limit 50`, [m.organizationId, clientId]),
    many(ctx.db, `select id, kind, title, url, created_at from ops.portal_resources where organization_id=$1 and client_id=$2 order by created_at desc limit 50`, [m.organizationId, clientId]),
    many(ctx.db, `select metric, to_char(period_start,'YYYY-MM-DD') period_start, value::text as value, source, recorded_at from ops.portal_metrics where organization_id=$1 and client_id=$2 order by period_start desc, metric limit 60`, [m.organizationId, clientId]),
  ]);
  const ids = tickets.map((t) => t.id);
  const messages = ids.length ? await many<{ id: string; ticket_id: string; author_kind: string; body: string; attachment_name: string | null; created_at: Date }>(ctx.db,
    `select id, ticket_id, author_kind, body, attachment_name, created_at from ops.portal_messages where ticket_id = any($1) order by created_at`, [ids]) : [];
  return { tickets: tickets.map((t) => ({ ...t, messages: messages.filter((x) => x.ticket_id === t.id) })), reviews, versions, updates, changelog, resources,
    // Verified numbers (revenue included) are for the owner and managers only.
    metrics: m.role === 'staff' ? null : metrics,
    canPublish: m.role !== 'staff', canRecordRevenue: m.role === 'owner', canViewAs: m.role === 'owner' };
}
