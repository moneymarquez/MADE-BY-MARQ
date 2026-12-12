import type { Ctx } from './context';
import { many, one, tx } from './db';
import { audit } from './audit';
import { conflict, denied, invalid, notFound } from './errors';
import { projectScope } from './delivery';
import { projectProgress } from './plan-generation';
import { approveDelivery, cancelDelivery, createDeliveryDraft } from './deliveries';
import { contentHash } from './crypto';

// Project status updates (issue #63): the owner writes an update for one
// project, previews exactly what will be sent (From, Reply-To, To, subject,
// body), and sends it with a separate click. Sent by email from the studio
// sender (OPS_EMAIL_STUDIO_FROM / OPS_EMAIL_STUDIO_REPLY_TO), or from
// OPS_EMAIL_FROM when the studio sender is not set; the preview says which.
//
// It reuses the delivery pipeline (kind 'project_update'): the approval is
// bound to the payload hash, sending goes through the outbox, and the
// suppression, archived-contact, retry and idempotency rules are the same
// as every other delivery. Nothing here runs on a schedule, on a status
// change or for an agent: only an owner's request creates or sends one.
// OPS_FLAG_EMAIL must be on to send; OPS_FLAG_OUTREACH does not apply
// (this is a message to an existing client contact, not outreach).

export type UpdatePayload = { subject: string; text: string; from: string | null; replyTo: string | null; to: string };

/** The sender a project update uses now. */
export function studioSender(cfg: Ctx['cfg']) {
  const studio = Boolean(cfg.email.studioFrom);
  return {
    from: cfg.email.studioFrom ?? cfg.email.from ?? null,
    replyTo: (studio ? cfg.email.studioReplyTo : cfg.email.replyTo) ?? null,
    studio,
    note: studio ? null : 'The studio sender (OPS_EMAIL_STUDIO_FROM) is not set, so this uses the default sender (OPS_EMAIL_FROM).',
  };
}

/** Owner only. Anyone else is refused, and the refusal is audited with the
 *  project and client in scope (written outside any transaction, so it is
 *  kept). */
async function ownerFor(ctx: Ctx, projectId: string, action: string) {
  const p = ctx.principal;
  const orgId = p.kind === 'user' ? p.membership?.organizationId ?? null : null;
  const proj = orgId ? await one<{ id: string; client_id: string; organization_id: string }>(ctx.db, `select id, client_id, organization_id from ops.projects where id=$1 and organization_id=$2`, [projectId, orgId]) : undefined;
  const role = p.kind === 'user' ? p.membership?.role ?? null : null;
  if (!proj || role !== 'owner') {
    await audit(ctx.db, ctx, { action: 'project_update.refused', subjectType: 'project', subjectId: proj ? projectId : null, outcome: 'denied',
      scope: proj ? { project_id: projectId, client_id: proj.client_id } : {}, metadata: { attempted: action, reason: proj ? 'owner_only' : 'no_project', role } });
    if (!proj) throw notFound('project');
    throw denied('Only the owner writes and sends project updates.', 'owner_only');
  }
  // The owner still goes through the normal project and client checks.
  return projectScope(ctx.db, ctx, projectId);
}

async function recipients(ctx: Ctx, clientId: string, engagementId: string) {
  return many<{ id: string; full_name: string; email: string; primary: boolean }>(ctx.db,
    `select k.id, k.full_name, k.email, (k.id = e.primary_contact_id) as primary
       from ops.contacts k left join ops.engagements e on e.id=$2
      where k.client_id=$1 and k.archived_at is null and k.email is not null and k.email <> ''
      order by (k.id = e.primary_contact_id) desc nulls last, k.full_name`, [clientId, engagementId]);
}

async function releasedDeliverables(ctx: Ctx, projectId: string, clientId: string) {
  return many<{ version_id: string; title: string; version: number; released_at: Date }>(ctx.db,
    `select v.id as version_id, a.title, v.version, r.released_at
       from ops.releases r join ops.artifact_versions v on v.id=r.artifact_version_id join ops.artifacts a on a.id=v.artifact_id
      where r.project_id=$1 and r.client_id=$2 and v.status='released'
      order by r.released_at desc`, [projectId, clientId]);
}

const STATUS_WORDS: Record<string, string> = { active: 'In progress', paused: 'Paused', completed: 'Completed', cancelled: 'Cancelled' };

/** "Status: In progress, 40% complete." plus one line per milestone. */
export async function progressSummary(ctx: Ctx, projectId: string, status: string) {
  const pr = await projectProgress(ctx, projectId);
  const lines = [`Status: ${STATUS_WORDS[status] ?? status}, ${pr.progress.percent}% complete (${pr.progress.done} of ${pr.progress.total} tasks done).`];
  for (const m of pr.milestones) lines.push(`- ${m.title}: ${m.total && m.done === m.total ? 'done' : `${m.done} of ${m.total} done`}`);
  return lines.join('\n');
}

const portalLink = (ctx: Ctx, versionId: string) => `${ctx.cfg.publicOrigin}/api/portal/files/${versionId}`;

/** What the composer needs: recipients, progress prefill, released
 *  deliverables, the sender in use and whether email sending is on. */
export async function composer(ctx: Ctx, projectId: string) {
  const { p } = await ownerFor(ctx, projectId, 'composer');
  const proj = (await one<{ name: string; status: string }>(ctx.db, `select name, status from ops.projects where id=$1`, [projectId]))!;
  return {
    project: { id: projectId, name: proj.name, status: proj.status },
    recipients: await recipients(ctx, p.client_id, p.engagement_id),
    progress: await progressSummary(ctx, projectId, proj.status),
    deliverables: (await releasedDeliverables(ctx, projectId, p.client_id)).map((d) => ({ ...d, link: portalLink(ctx, d.version_id) })),
    sender: studioSender(ctx.cfg),
    emailOn: ctx.cfg.flags.email,
  };
}

/** Builds the message and records it as a draft. The response is the
 *  preview: exactly what Send will send. */
export async function draftUpdate(ctx: Ctx, projectId: string, i: { contactId: string; subject: string; body: string; includeProgress: boolean; deliverableVersionIds: string[]; idempotencyKey: string; replaces?: string | null }) {
  const { p } = await ownerFor(ctx, projectId, 'draft');
  const contact = await one<{ id: string; client_id: string; email: string | null; archived_at: Date | null; full_name: string }>(ctx.db, `select id, client_id, email, archived_at, full_name from ops.contacts where id=$1`, [i.contactId]);
  if (!contact || contact.client_id !== p.client_id) {
    await audit(ctx.db, ctx, { action: 'project_update.refused', subjectType: 'project', subjectId: projectId, outcome: 'denied', scope: { project_id: projectId, client_id: p.client_id }, metadata: { attempted: 'draft', reason: 'recipient_not_this_client' } });
    throw invalid('Choose a contact of this project’s client.');
  }
  if (contact.archived_at || !contact.email) throw invalid('That contact is archived or has no email address.');
  const proj = (await one<{ status: string }>(ctx.db, `select status from ops.projects where id=$1`, [projectId]))!;
  const released = await releasedDeliverables(ctx, projectId, p.client_id);
  const chosen = [...new Set(i.deliverableVersionIds)];
  const picked = chosen.map((id) => released.find((d) => d.version_id === id));
  if (picked.some((d) => !d)) throw invalid('Only released deliverables of this project can be linked.');
  const parts = [i.body.trim()];
  if (i.includeProgress) parts.push(await progressSummary(ctx, projectId, proj.status));
  if (picked.length) parts.push(['Ready in your client portal (sign in to open):', ...picked.map((d) => `- ${d!.title} (version ${d!.version}): ${portalLink(ctx, d!.version_id)}`)].join('\n'));
  const sender = studioSender(ctx.cfg);
  const payload: UpdatePayload = { subject: i.subject.trim(), text: parts.join('\n\n'), from: sender.from, replyTo: sender.replyTo, to: contact.email.toLowerCase() };
  const d = await tx(ctx.db, async (c) => {
    // Editing replaces the earlier preview: the old draft is cancelled, so
    // only the message last previewed can be sent.
    if (i.replaces) {
      const old = await one<{ status: string; project_id: string | null }>(c, `select status, project_id from ops.deliveries where id=$1 and kind='project_update' for update`, [i.replaces]);
      if (old && old.project_id === projectId && old.status === 'draft') await c.query(`update ops.deliveries set status='cancelled' where id=$1`, [i.replaces]);
    }
    const r = await createDeliveryDraft(c, ctx, { organizationId: p.organization_id, clientId: p.client_id, engagementId: p.engagement_id, contactId: contact.id, kind: 'project_update',
      subjectType: 'project', subjectId: projectId, payload, idempotencyKey: i.idempotencyKey, projectId, senderFrom: payload.from, senderReplyTo: payload.replyTo });
    await audit(c, ctx, { action: 'project_update.draft', subjectType: 'delivery', subjectId: r.id, outcome: 'succeeded', scope: { project_id: projectId, client_id: p.client_id }, metadata: { studio_sender: sender.studio, progress: i.includeProgress, links: picked.length } });
    return r;
  });
  return { id: d.id, status: d.status, payloadHash: contentHash(payload), preview: { ...payload, toName: contact.full_name }, senderNote: sender.note, emailOn: ctx.cfg.flags.email };
}

/** Owner's Send click: approves the previewed draft (bound to its payload
 *  hash) and queues it. With email off it stays "approved, not sent". */
export async function sendUpdate(ctx: Ctx, projectId: string, deliveryId: string, payloadHash: string) {
  const { p } = await ownerFor(ctx, projectId, 'send');
  const d = await one<{ project_id: string | null; kind: string }>(ctx.db, `select project_id, kind from ops.deliveries where id=$1`, [deliveryId]);
  if (!d || d.kind !== 'project_update' || d.project_id !== projectId) throw notFound('update');
  const r = await approveDelivery(ctx, deliveryId, payloadHash);
  await audit(ctx.db, ctx, { action: 'project_update.approve', subjectType: 'delivery', subjectId: deliveryId, outcome: 'succeeded', scope: { project_id: projectId, client_id: p.client_id }, metadata: { status: r.status, replayed: r.replayed } });
  return r;
}

export async function discardUpdate(ctx: Ctx, projectId: string, deliveryId: string) {
  await ownerFor(ctx, projectId, 'discard');
  const d = await one<{ project_id: string | null; kind: string; status: string }>(ctx.db, `select project_id, kind, status from ops.deliveries where id=$1`, [deliveryId]);
  if (!d || d.kind !== 'project_update' || d.project_id !== projectId) throw notFound('update');
  if (d.status !== 'draft' && d.status !== 'approved') throw conflict('bad_state', `This update is ${d.status}.`);
  return cancelDelivery(ctx, deliveryId);
}

/** History for the project card, newest first. Drafts that were replaced
 *  by a newer preview (cancelled, never approved) are left out. */
export async function history(ctx: Ctx, projectId: string) {
  await ownerFor(ctx, projectId, 'history');
  return many(ctx.db, `select d.id, d.status, d.created_at, d.sent_at, d.confirmed_at, d.payload->>'subject' as subject, d.payload->>'to' as to_email, k.full_name as to_name,
                              d.sender_from, d.sender_reply_to, coalesce(d.provider_error, d.last_error) as last_error, d.payload_hash
                         from ops.deliveries d left join ops.contacts k on k.id=d.contact_id
                        where d.project_id=$1 and d.kind='project_update' and not (d.status='cancelled' and d.approval_id is null)
                        order by d.created_at desc`, [projectId]);
}
