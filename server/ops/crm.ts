import type { Queryable, Tx } from './db';
import { one, many, tx } from './db';
import type { Ctx } from './context';
import { assertClientAccess, clientScope, internal, requireOwnerStepUp, requireRole } from './authz';
import { audit, emitEvent } from './audit';
import { conflict, fromPg, invalid, notFound } from './errors';
import { contentHash, normalizeDomain, normalizeEmail, normalizeName } from './crypto';

// Companies (clients), contacts, engagements, notes, follow-ups, the
// activity timeline, lead intake/reconciliation, consent and imports.
// Sources: Team Portal foundation behaviour (company create/rename/stage
// with owner/manager write policy) reproduced from the brief; lead dedupe,
// append-only stage events and hashed-free suppression list adapted from
// ecodemarq server/migrations/010_bpo_crm.sql (see docs/crm/PROVENANCE.md).

const wrap = async <T>(p: Promise<T>): Promise<T> => {
  try {
    return await p;
  } catch (err) {
    throw fromPg(err) ?? err;
  }
};

// ── Companies ───────────────────────────────────────────────────────────
export interface ClientInput { name: string; domain?: string | null; ownerMembershipId?: string | null; isDemo?: boolean }

export async function createClient(ctx: Ctx, i: ClientInput) {
  const m = internal(ctx);
  return wrap(tx(ctx.db, async (c) => {
    const owner = i.ownerMembershipId ?? m.id;
    // Staff may create companies but only for themselves as owner.
    if (m.role === 'staff' && owner !== m.id) throw invalid('Staff can only create companies they own.');
    const row = await one<{ id: string; version: number }>(
      c,
      `insert into ops.clients (organization_id, name, normalized_name, domain, owner_membership_id, is_demo)
       values ($1,$2,$3,$4,$5,$6) returning id, version`,
      [m.organizationId, i.name.trim(), normalizeName(i.name), normalizeDomain(i.domain), owner, i.isDemo ?? false],
    );
    await audit(c, ctx, { action: 'client.create', subjectType: 'client', subjectId: row!.id, outcome: 'succeeded', version: 1 });
    return row!;
  }));
}

export async function updateClient(ctx: Ctx, id: string, expectedVersion: number, patch: { name?: string; domain?: string | null; ownerMembershipId?: string; status?: 'prospect' | 'active' | 'former' }) {
  return wrap(tx(ctx.db, async (c) => {
    const m = await assertClientAccess(ctx, c, id);
    // Reassigning ownership is a manager/owner decision (Team Portal 0cf0f40 policy).
    if (patch.ownerMembershipId !== undefined && m.role === 'staff') throw invalid('Only an owner or manager can reassign a company.');
    const row = await one<{ id: string; version: number }>(
      c,
      `update ops.clients set name = coalesce($3, name), normalized_name = coalesce($4, normalized_name),
              domain = case when $5::boolean then $6 else domain end,
              owner_membership_id = coalesce($7, owner_membership_id), status = coalesce($8, status),
              version = version + 1, updated_at = now()
        where id = $1 and version = $2 and archived_at is null returning id, version`,
      [id, expectedVersion, patch.name?.trim() ?? null, patch.name ? normalizeName(patch.name) : null, patch.domain !== undefined, normalizeDomain(patch.domain ?? null), patch.ownerMembershipId ?? null, patch.status ?? null],
    );
    if (!row) throw conflict('stale', 'This company changed since you loaded it (or is archived) — reload and try again.');
    await audit(c, ctx, { action: 'client.update', subjectType: 'client', subjectId: id, outcome: 'succeeded', version: row.version, metadata: { fields: Object.keys(patch) } });
    return row;
  }));
}

export async function archiveClient(ctx: Ctx, id: string, archived: boolean) {
  return tx(ctx.db, async (c) => {
    const m = await assertClientAccess(ctx, c, id);
    if (m.role === 'staff') throw invalid('Only an owner or manager can archive a company.');
    await c.query(`update ops.clients set archived_at = case when $2 then now() end, version = version + 1, updated_at = now() where id = $1`, [id, archived]);
    await audit(c, ctx, { action: archived ? 'client.archive' : 'client.restore', subjectType: 'client', subjectId: id, outcome: 'succeeded' });
    return { ok: true };
  });
}

export async function listClients(ctx: Ctx, f: { q?: string; owner?: string; status?: string; stage?: string; archived?: boolean; limit?: number }) {
  const m = internal(ctx);
  const params: unknown[] = [m.organizationId];
  const where: string[] = ['c.organization_id = $1'];
  const scope = clientScope(m, 'c.id', params.length + 1);
  params.push(...scope.params);
  where.push(scope.sql);
  where.push(f.archived ? 'c.archived_at is not null' : 'c.archived_at is null');
  if (f.q) {
    params.push(`%${normalizeName(f.q)}%`, `%${f.q.toLowerCase()}%`);
    where.push(`(c.normalized_name like $${params.length - 1} or c.domain like $${params.length}
                 or exists (select 1 from ops.contacts k where k.client_id = c.id and (lower(k.full_name) like $${params.length} or k.email like $${params.length})))`);
  }
  if (f.owner) { params.push(f.owner); where.push(`c.owner_membership_id = $${params.length}`); }
  if (f.status) { params.push(f.status); where.push(`c.status = $${params.length}`); }
  if (f.stage) { params.push(f.stage); where.push(`e.stage = $${params.length}`); }
  params.push(Math.min(f.limit ?? 100, 500));
  return many(
    ctx.db,
    `select c.id, c.name, c.domain, c.status, c.version, c.owner_membership_id, om.display_name as owner_name, c.archived_at, c.is_demo,
            e.id as engagement_id, e.stage, e.status as engagement_status, e.next_action, e.next_action_due, e.version as engagement_version
       from ops.clients c
       left join ops.memberships om on om.id = c.owner_membership_id
       left join lateral (select * from ops.engagements e where e.client_id = c.id order by e.sequence desc limit 1) e on true
      where ${where.join(' and ')}
      order by c.updated_at desc limit $${params.length}`,
    params,
  );
}

export async function getClient(ctx: Ctx, id: string) {
  await assertClientAccess(ctx, ctx.db, id);
  const client = await one(ctx.db, `select c.*, om.display_name as owner_name from ops.clients c left join ops.memberships om on om.id=c.owner_membership_id where c.id=$1`, [id]);
  const [contacts, engagements, followUps, leads, consents] = await Promise.all([
    many(ctx.db, `select * from ops.contacts where client_id=$1 order by is_primary desc, archived_at nulls first, full_name`, [id]),
    many(ctx.db, `select * from ops.engagements where client_id=$1 order by sequence desc`, [id]),
    many(ctx.db, `select f.*, m.display_name as assignee_name from ops.follow_ups f join ops.memberships m on m.id=f.assignee_membership_id where f.client_id=$1 order by f.done_at nulls first, f.due_at`, [id]),
    many(ctx.db, `select id, source, source_ref, status, received_at, duplicate_of from ops.leads where client_id=$1 order by received_at`, [id]),
    // Consent and suppression records for this company's contact addresses
    // (DEV-005), newest first, so a suppression can be lifted from the record.
    many(ctx.db, `select s.id, s.email, s.channel, s.kind, s.reason, s.source, s.created_at, s.lifted_at from ops.consents s
                   where s.organization_id=(select organization_id from ops.clients where id=$1)
                     and s.email in (select k.email from ops.contacts k where k.client_id=$1 and k.email is not null)
                   order by s.lifted_at nulls first, s.created_at desc limit 100`, [id]),
  ]);
  return { client, contacts, engagements, followUps, leads, consents };
}

// ── Contacts ────────────────────────────────────────────────────────────
export async function upsertContact(ctx: Ctx, clientId: string, i: { id?: string; expectedVersion?: number; fullName: string; email?: string | null; phone?: string | null; title?: string | null; isPrimary?: boolean }) {
  return wrap(tx(ctx.db, async (c) => {
    const m = await assertClientAccess(ctx, c, clientId);
    const email = i.email ? normalizeEmail(i.email) : null;
    if (i.email && !email) throw invalid('That email address does not look right.');
    let row: { id: string; version: number } | undefined;
    if (i.isPrimary) await c.query(`update ops.contacts set is_primary = false where client_id = $1`, [clientId]);
    if (i.id) {
      row = await one(c, `update ops.contacts set full_name=$4, email=$5, phone=$6, title=$7, is_primary=coalesce($8,is_primary), version=version+1, updated_at=now()
                          where id=$1 and client_id=$2 and version=$3 returning id, version`,
        [i.id, clientId, i.expectedVersion ?? -1, i.fullName.trim(), email, i.phone ?? null, i.title ?? null, i.isPrimary ?? null]);
      if (!row) throw conflict('stale', 'This contact changed since you loaded it — reload and try again.');
    } else {
      row = await one(c, `insert into ops.contacts (organization_id, client_id, full_name, email, phone, title, is_primary) values ($1,$2,$3,$4,$5,$6,$7) returning id, version`,
        [m.organizationId, clientId, i.fullName.trim(), email, i.phone ?? null, i.title ?? null, i.isPrimary ?? false]);
    }
    await audit(c, ctx, { action: i.id ? 'contact.update' : 'contact.create', subjectType: 'contact', subjectId: row!.id, outcome: 'succeeded', scope: { client_id: clientId } });
    return row!;
  }));
}

export async function archiveContact(ctx: Ctx, clientId: string, contactId: string) {
  return tx(ctx.db, async (c) => {
    await assertClientAccess(ctx, c, clientId);
    const r = await c.query(`update ops.contacts set archived_at = now(), is_primary = false where id=$1 and client_id=$2 and archived_at is null`, [contactId, clientId]);
    if (!r.rowCount) throw notFound('contact');
    await audit(c, ctx, { action: 'contact.archive', subjectType: 'contact', subjectId: contactId, outcome: 'succeeded', scope: { client_id: clientId } });
    return { ok: true };
  });
}

// ── Engagements ─────────────────────────────────────────────────────────
export async function openEngagement(c: Tx, ctx: Ctx, clientId: string, i: { title: string; primaryContactId?: string | null; ownerMembershipId?: string | null }) {
  const cl = await one<{ organization_id: string; is_demo: boolean; owner_membership_id: string | null }>(c, `select organization_id, is_demo, owner_membership_id from ops.clients where id=$1`, [clientId]);
  if (!cl) throw notFound('company');
  const open = await one(c, `select id from ops.engagements where client_id=$1 and status in ('open','paused')`, [clientId]);
  if (open) throw conflict('engagement_open', 'This company already has an open engagement. Close or complete it before starting new work.');
  const seq = await one<{ n: number }>(c, `select coalesce(max(sequence),0)+1 as n from ops.engagements where client_id=$1`, [clientId]);
  const row = await one<{ id: string; version: number }>(
    c,
    `insert into ops.engagements (organization_id, client_id, sequence, title, primary_contact_id, owner_membership_id, is_demo)
     values ($1,$2,$3,$4,$5,$6,$7) returning id, version`,
    [cl.organization_id, clientId, seq!.n, i.title, i.primaryContactId ?? null, i.ownerMembershipId ?? cl.owner_membership_id, cl.is_demo],
  );
  await audit(c, ctx, { action: 'engagement.open', subjectType: 'engagement', subjectId: row!.id, outcome: 'succeeded', organizationId: cl.organization_id, scope: { client_id: clientId, sequence: seq!.n } });
  await emitEvent(c, { organizationId: cl.organization_id, name: 'engagement.opened', dedupeKey: `engagement.opened:${row!.id}`, engagementId: row!.id, clientId, isDemo: cl.is_demo });
  return row!;
}

export async function createEngagement(ctx: Ctx, clientId: string, i: { title: string; primaryContactId?: string | null }) {
  return wrap(tx(ctx.db, async (c) => {
    await assertClientAccess(ctx, c, clientId);
    return openEngagement(c, ctx, clientId, i);
  }));
}

export async function updateEngagement(ctx: Ctx, id: string, expectedVersion: number, p: { nextAction?: string | null; nextActionDue?: string | null; primaryContactId?: string | null; ownerMembershipId?: string | null; status?: 'open' | 'paused' | 'won' | 'completed' }) {
  return wrap(tx(ctx.db, async (c) => {
    const e = await one<{ client_id: string }>(c, `select client_id from ops.engagements where id=$1`, [id]);
    if (!e) throw notFound('engagement');
    const m = await assertClientAccess(ctx, c, e.client_id);
    if (p.ownerMembershipId !== undefined && m.role === 'staff') throw invalid('Only an owner or manager can reassign an engagement.');
    const row = await one<{ id: string; version: number }>(
      c,
      `update ops.engagements set next_action = case when $3 then $4 else next_action end,
              next_action_due = case when $5 then $6::timestamptz else next_action_due end,
              primary_contact_id = case when $7 then $8::uuid else primary_contact_id end,
              owner_membership_id = coalesce($9, owner_membership_id), status = coalesce($10, status),
              version = version + 1, updated_at = now()
        where id=$1 and version=$2 returning id, version`,
      [id, expectedVersion, p.nextAction !== undefined, p.nextAction ?? null, p.nextActionDue !== undefined, p.nextActionDue ?? null,
        p.primaryContactId !== undefined, p.primaryContactId ?? null, p.ownerMembershipId ?? null, p.status ?? null],
    );
    if (!row) throw conflict('stale', 'This engagement changed since you loaded it — reload and try again.');
    await audit(c, ctx, { action: 'engagement.update', subjectType: 'engagement', subjectId: id, outcome: 'succeeded', version: row.version, metadata: { fields: Object.keys(p) } });
    return row;
  }));
}

export async function pipeline(ctx: Ctx, f: { q?: string; owner?: string; stage?: string; status?: string; nextActionDue?: 'overdue' | 'week' | 'none'; limit?: number }) {
  const m = internal(ctx);
  const params: unknown[] = [m.organizationId];
  const where = ['e.organization_id = $1', 'c.archived_at is null'];
  const scope = clientScope(m, 'e.client_id', 2);
  params.push(...scope.params);
  where.push(scope.sql);
  if (f.q) { params.push(`%${normalizeName(f.q)}%`); where.push(`c.normalized_name like $${params.length}`); }
  if (f.owner) { params.push(f.owner); where.push(`e.owner_membership_id = $${params.length}`); }
  if (f.stage) { params.push(f.stage); where.push(`e.stage = $${params.length}`); }
  params.push(f.status ?? 'open');
  where.push(`e.status = $${params.length}`);
  if (f.nextActionDue === 'overdue') where.push('e.next_action_due < now()');
  if (f.nextActionDue === 'week') where.push(`e.next_action_due < now() + interval '7 days'`);
  if (f.nextActionDue === 'none') where.push('e.next_action is null');
  params.push(Math.min(f.limit ?? 200, 500));
  return many(
    ctx.db,
    `select e.id, e.client_id, c.name as client_name, e.title, e.stage, e.status, e.version, e.next_action, e.next_action_due,
            e.owner_membership_id, om.display_name as owner_name, e.updated_at, e.is_demo
       from ops.engagements e join ops.clients c on c.id = e.client_id
       left join ops.memberships om on om.id = e.owner_membership_id
      where ${where.join(' and ')} order by e.next_action_due nulls last, e.updated_at desc limit $${params.length}`,
    params,
  );
}

// ── Notes, follow-ups, timeline ─────────────────────────────────────────
export async function addNote(ctx: Ctx, clientId: string, body: string, engagementId?: string | null) {
  return wrap(tx(ctx.db, async (c) => {
    const m = await assertClientAccess(ctx, c, clientId);
    const r = await one<{ id: string }>(c, `insert into ops.notes (organization_id, client_id, engagement_id, author_membership_id, body) values ($1,$2,$3,$4,$5) returning id`,
      [m.organizationId, clientId, engagementId ?? null, m.id, body]);
    await audit(c, ctx, { action: 'note.create', subjectType: 'note', subjectId: r!.id, outcome: 'succeeded', scope: { client_id: clientId } });
    return r!;
  }));
}

export async function addFollowUp(ctx: Ctx, clientId: string, i: { title: string; dueAt: string; assigneeMembershipId?: string; engagementId?: string | null }) {
  return wrap(tx(ctx.db, async (c) => {
    const m = await assertClientAccess(ctx, c, clientId);
    const r = await one<{ id: string }>(c, `insert into ops.follow_ups (organization_id, client_id, engagement_id, title, due_at, assignee_membership_id, created_by) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
      [m.organizationId, clientId, i.engagementId ?? null, i.title, i.dueAt, i.assigneeMembershipId ?? m.id, m.id]);
    await audit(c, ctx, { action: 'follow_up.create', subjectType: 'follow_up', subjectId: r!.id, outcome: 'succeeded', scope: { client_id: clientId } });
    return r!;
  }));
}

export async function completeFollowUp(ctx: Ctx, clientId: string, id: string) {
  return tx(ctx.db, async (c) => {
    await assertClientAccess(ctx, c, clientId);
    const r = await c.query(`update ops.follow_ups set done_at = now() where id=$1 and client_id=$2 and done_at is null`, [id, clientId]);
    if (!r.rowCount) throw notFound('follow-up');
    await audit(c, ctx, { action: 'follow_up.complete', subjectType: 'follow_up', subjectId: id, outcome: 'succeeded', scope: { client_id: clientId } });
    return { ok: true };
  });
}

/** One dated activity timeline for a company. */
export async function timeline(ctx: Ctx, clientId: string, limit = 200) {
  await assertClientAccess(ctx, ctx.db, clientId);
  return many(
    ctx.db,
    `select * from (
       select n.created_at as at, 'note' as kind, n.body as summary, m.display_name as actor, n.engagement_id from ops.notes n join ops.memberships m on m.id=n.author_membership_id where n.client_id=$1
       union all select t.created_at, 'stage', t.from_stage || ' → ' || t.to_stage || coalesce(' (' || t.reason || ')', ''), t.actor_kind, t.engagement_id
         from ops.stage_transitions t join ops.engagements e on e.id=t.engagement_id where e.client_id=$1
       union all select coalesce(d.confirmed_at, d.sent_at, d.queued_at, d.created_at), 'delivery', d.kind || case when d.channel='whatsapp' then ' (WhatsApp)' else '' end || ': ' || d.status, d.created_by_kind, d.engagement_id
         from ops.deliveries d where d.client_id=$1
            or (d.client_id is null and d.thread_id in (select th.id from ops.message_threads th where th.client_id=$1 or th.lead_id in (select id from ops.leads where client_id=$1)))
       union all select i.sent_at, 'whatsapp', case when i.intent='opt_out' then 'Opted out on WhatsApp: ' else 'WhatsApp from them: ' end || coalesce(left(i.body, 300), '[' || i.message_type || ']'), 'contact', null
         from ops.inbound_messages i join ops.message_threads th on th.id=i.thread_id where th.client_id=$1 or th.lead_id in (select id from ops.leads where client_id=$1)
       union all select t.at, 'qualification', 'WhatsApp script: ' || case when t.from_state = t.to_state then t.to_state else t.from_state || ' → ' || t.to_state end || ' (' || t.reason || ')', t.cause, q.engagement_id
         from ops.qualification_transitions t join ops.lead_qualifications q on q.id=t.qualification_id where q.client_id=$1 or q.lead_id in (select id from ops.leads where client_id=$1)
       union all select a.created_at, 'appointment', a.status || coalesce(' ' || to_char(a.starts_at at time zone a.timezone, 'YYYY-MM-DD HH24:MI') || ' ' || a.timezone, ''), 'system', a.engagement_id from ops.appointments a where a.client_id=$1
       union all select f.created_at, 'follow_up', f.title || case when f.done_at is not null then ' (done)' else '' end, null, f.engagement_id from ops.follow_ups f where f.client_id=$1
       union all select l.received_at, 'lead', 'Lead from ' || l.source || case when l.status='duplicate' then ' (merged duplicate)' else '' end, 'system', l.engagement_id from ops.leads l where l.client_id=$1
       union all select s.submitted_at, 'questionnaire', 'Questionnaire submitted', 'client', s.engagement_id from ops.questionnaire_submissions s where s.client_id=$1 and s.status='submitted'
       union all select k.created_at, 'consent', k.kind || ' (' || k.channel || '): ' || k.reason, 'system', null from ops.consents k
         where k.email in (select email from ops.contacts where client_id=$1 and email is not null)
            or (k.email is null and k.phone_e164 in (select th.phone_e164 from ops.message_threads th where th.client_id=$1 or th.lead_id in (select id from ops.leads where client_id=$1)))
     ) t order by at desc limit $2`,
    [clientId, limit],
  );
}

// ── Consent / suppression ───────────────────────────────────────────────
export async function isSuppressed(q: Queryable, orgId: string, email: string, channel: 'email' | 'sms' | 'phone'): Promise<boolean> {
  const e = normalizeEmail(email);
  if (!e) return true; // unknown recipient: fail closed
  return Boolean(await one(q, `select 1 from ops.consents where organization_id=$1 and email=$2 and kind='suppression' and lifted_at is null and channel in ($3,'all')`, [orgId, e, channel]));
}

export async function recordConsent(ctx: Ctx, i: { email: string; channel: 'email' | 'sms' | 'phone' | 'all'; kind: 'consent' | 'suppression'; reason: string; source: string }) {
  const m = internal(ctx);
  const email = normalizeEmail(i.email);
  if (!email) throw invalid('That email address does not look right.');
  return tx(ctx.db, async (c) => {
    const r = await one<{ id: string }>(c, `insert into ops.consents (organization_id, email, channel, kind, reason, source, recorded_by) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
      [m.organizationId, email, i.channel, i.kind, i.reason, i.source, m.id]);
    if (i.kind === 'suppression') {
      // Suppression applies at execution: any queued sends to this address are blocked now.
      await c.query(`update ops.deliveries d set status='blocked', last_error='recipient suppressed'
                      from ops.contacts k where k.id=d.contact_id and k.email=$2 and d.organization_id=$1 and d.status in ('draft','approved','queued')`, [m.organizationId, email]);
    }
    await audit(c, ctx, { action: `consent.${i.kind}`, subjectType: 'consent', subjectId: r!.id, outcome: 'succeeded', metadata: { channel: i.channel, email } });
    return r!;
  });
}

export async function liftSuppression(ctx: Ctx, id: string) {
  const m = requireRole(ctx, 'owner', 'manager');
  return tx(ctx.db, async (c) => {
    const r = await c.query(`update ops.consents set lifted_at=now(), lifted_by=$3 where id=$1 and organization_id=$2 and lifted_at is null`, [id, m.organizationId, m.id]);
    if (!r.rowCount) throw notFound('suppression');
    await audit(c, ctx, { action: 'consent.lift', subjectType: 'consent', subjectId: id, outcome: 'succeeded' });
    return { ok: true };
  });
}

// ── Leads ───────────────────────────────────────────────────────────────
export interface LeadIntake {
  source: 'website_audit' | 'website_booking' | 'website_quiz' | 'manual' | 'import' | 'referral';
  sourceRef?: string | null;
  businessName: string;
  contactName?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  domain?: string | null;
  snapshot?: Record<string, unknown>;
  receivedAt?: string | Date;
  attribution?: { channel: string; campaign?: string; referrer?: string; landingPath?: string };
  importBatchId?: string | null;
  isDemo?: boolean;
  /** Also treat a live lead with the same E.164 contact phone as the
   *  original (quiz intake: "matched by email or phone"). */
  matchPhone?: boolean;
}

export function dedupeKey(i: Pick<LeadIntake, 'contactEmail' | 'domain' | 'businessName'>): string {
  const e = normalizeEmail(i.contactEmail);
  if (e) return `email:${e}`;
  const d = normalizeDomain(i.domain);
  if (d) return `domain:${d}`;
  return `name:${normalizeName(i.businessName)}`;
}

/** Idempotent intake into the one lead inbox. Same (source, sourceRef) →
 *  same lead. Same dedupe key as a live lead → recorded as a duplicate of
 *  it (source and snapshot preserved, no second engagement). */
export async function intakeLead(c: Tx, orgId: string, ctx: Pick<Ctx, 'principal' | 'correlationId'>, i: LeadIntake): Promise<{ id: string; status: string; created: boolean; duplicateOf: string | null }> {
  if (i.sourceRef) {
    const ex = await one<{ id: string; status: string; duplicate_of: string | null }>(c, `select id, status, duplicate_of from ops.leads where organization_id=$1 and source=$2 and source_ref=$3`, [orgId, i.source, i.sourceRef]);
    if (ex) return { id: ex.id, status: ex.status, created: false, duplicateOf: ex.duplicate_of };
  }
  const key = dedupeKey(i);
  // Serialize intakes for the same dedupe key.
  await c.query('select pg_advisory_xact_lock(hashtext($1))', [`${orgId}:${key}`]);
  const phone = i.matchPhone && i.contactPhone ? i.contactPhone : null;
  if (phone) await c.query('select pg_advisory_xact_lock(hashtext($1))', [`${orgId}:phone:${phone}`]);
  const primary = await one<{ id: string; client_id: string | null; engagement_id: string | null }>(
    c, `select id, client_id, engagement_id from ops.leads where organization_id=$1 and status <> 'duplicate'
          and (dedupe_key=$2 or ($3::text is not null and contact_phone=$3)) order by (dedupe_key=$2) desc, received_at limit 1`, [orgId, key, phone]);
  const row = await one<{ id: string; status: string }>(
    c,
    `insert into ops.leads (organization_id, source, source_ref, import_batch_id, dedupe_key, status, business_name, contact_name, contact_email, contact_phone,
                            submitted_snapshot, client_id, engagement_id, duplicate_of, is_demo, received_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,coalesce($16::timestamptz, now())) returning id, status`,
    [orgId, i.source, i.sourceRef ?? null, i.importBatchId ?? null, key, primary ? 'duplicate' : 'new', i.businessName.trim() || 'Unnamed business',
      i.contactName ?? null, normalizeEmail(i.contactEmail), i.contactPhone ?? null, JSON.stringify(i.snapshot ?? {}),
      primary?.client_id ?? null, primary?.engagement_id ?? null, primary?.id ?? null, i.isDemo ?? false, i.receivedAt ?? null],
  );
  if (i.attribution) {
    await c.query(`insert into ops.attributions (organization_id, lead_id, channel, campaign, referrer, landing_path, first_touch) values ($1,$2,$3,$4,$5,$6,$7)`,
      [orgId, primary?.id ?? row!.id, i.attribution.channel, i.attribution.campaign ?? null, i.attribution.referrer ?? null, i.attribution.landingPath ?? null,
        !(await one(c, `select 1 from ops.attributions where lead_id=$1 and first_touch`, [primary?.id ?? row!.id]))]);
  }
  await audit(c, ctx, { action: 'lead.intake', subjectType: 'lead', subjectId: row!.id, outcome: 'succeeded', organizationId: orgId, metadata: { source: i.source, duplicate: Boolean(primary) } });
  await emitEvent(c, { organizationId: orgId, name: primary ? 'lead.duplicate_received' : 'lead.received', dedupeKey: `lead:${row!.id}`, isDemo: i.isDemo, props: { source: i.source }, occurredAt: i.receivedAt ? new Date(i.receivedAt) : undefined });
  return { id: row!.id, status: row!.status, created: true, duplicateOf: primary?.id ?? null };
}

export async function createManualLead(ctx: Ctx, i: Omit<LeadIntake, 'source' | 'importBatchId'>) {
  const m = internal(ctx);
  return wrap(tx(ctx.db, (c) => intakeLead(c, m.organizationId, ctx, { ...i, source: 'manual' })));
}

export async function leadInbox(ctx: Ctx, f: { status?: string; source?: string; limit?: number }) {
  const m = internal(ctx);
  // Unconverted leads have no company yet; only owner/manager triage them,
  // staff see leads for companies they can access.
  const params: unknown[] = [m.organizationId];
  const where = ['l.organization_id=$1'];
  if (m.role === 'staff') {
    const s = clientScope(m, 'l.client_id', 2);
    params.push(...s.params);
    where.push(`l.client_id is not null and ${s.sql}`);
  }
  if (f.status) { params.push(f.status); where.push(`l.status=$${params.length}`); }
  if (f.source) { params.push(f.source); where.push(`l.source=$${params.length}`); }
  params.push(Math.min(f.limit ?? 200, 500));
  return many(ctx.db,
    `select l.id, l.source, l.source_ref, l.status, l.business_name, l.contact_name, l.contact_email, l.contact_phone, l.received_at, l.client_id, l.engagement_id, l.duplicate_of, l.is_demo,
            (select channel from ops.attributions a where a.lead_id = coalesce(l.duplicate_of, l.id) and a.first_touch) as first_source,
            exists (select 1 from ops.consents k where k.organization_id=l.organization_id and k.email=l.contact_email and k.kind='suppression' and k.lifted_at is null) as suppressed,
            (select s.bottleneck from ops.intake_sessions s where s.lead_id=l.id order by s.completed_at desc limit 1) as quiz_bottleneck,
            (l.contact_phone is not null and exists (select 1 from ops.consents k where k.organization_id=l.organization_id and k.channel='whatsapp' and k.kind='consent' and k.phone_e164=l.contact_phone and k.lifted_at is null)) as whatsapp_consent
       from ops.leads l where ${where.join(' and ')} order by l.received_at desc limit $${params.length}`, params);
}

/** Convert a lead: link to an existing company (matched by contact email
 *  or domain) or create one, then open an engagement unless one is open. */
export async function convertLead(ctx: Ctx, leadId: string, opts: { clientId?: string } = {}) {
  // Unconverted leads are owner/manager triage (staff cannot even list them).
  const m = requireRole(ctx, 'owner', 'manager');
  return wrap(tx(ctx.db, (c) => convertLeadTx(c, ctx, { organizationId: m.organizationId, actingMembershipId: m.id, checkAccess: true }, leadId, opts)));
}

/** The conversion itself, inside the caller's transaction. A team member
 *  converts through convertLead; the qualification script (DEV-054)
 *  converts for the organization once the lead has answered, with the
 *  organizer as the company's owner. */
export async function convertLeadTx(c: Tx, ctx: Ctx, who: { organizationId: string; actingMembershipId: string; checkAccess: boolean }, leadId: string, opts: { clientId?: string } = {}) {
  const orgId = who.organizationId;
  const l = await one<{ id: string; organization_id: string; status: string; business_name: string; contact_name: string | null; contact_email: string | null; contact_phone: string | null; client_id: string | null; is_demo: boolean; dedupe_key: string; source: string }>(
    c, `select * from ops.leads where id=$1 and organization_id=$2 for update`, [leadId, orgId]);
  if (!l) throw notFound('lead');
  if (l.status === 'duplicate') throw conflict('duplicate', 'This lead is a duplicate — open the original instead.');
  if (l.status === 'converted' && l.client_id) {
    const r = (await one<{ engagement_id: string; contact_id: string | null }>(c, 'select engagement_id, contact_id from ops.leads where id=$1', [l.id]))!;
    return { clientId: l.client_id, engagementId: r.engagement_id, contactId: r.contact_id, replayed: true };
  }
  let clientId = opts.clientId ?? null;
  let contactId: string | null = null;
  if (l.contact_email) {
    const k = await one<{ id: string; client_id: string }>(c, `select id, client_id from ops.contacts where organization_id=$1 and email=$2 and archived_at is null`, [orgId, l.contact_email]);
    if (k) { clientId = clientId ?? k.client_id; if (k.client_id === clientId) contactId = k.id; }
  }
  if (!clientId && l.dedupe_key.startsWith('domain:')) {
    clientId = (await one<{ id: string }>(c, `select id from ops.clients where organization_id=$1 and domain=$2 and archived_at is null`, [orgId, l.dedupe_key.slice(7)]))?.id ?? null;
  }
  if (clientId && who.checkAccess) await assertClientAccess(ctx, c, clientId);
  else if (!clientId) {
    clientId = (await one<{ id: string }>(c, `insert into ops.clients (organization_id, name, normalized_name, owner_membership_id, is_demo) values ($1,$2,$3,$4,$5) returning id`,
      [orgId, l.business_name, normalizeName(l.business_name), who.actingMembershipId, l.is_demo]))!.id;
    await audit(c, ctx, { action: 'client.create', subjectType: 'client', subjectId: clientId, outcome: 'succeeded', organizationId: orgId, metadata: { from_lead: l.id } });
  }
  if (!contactId && (l.contact_name || l.contact_email)) {
    contactId = (await one<{ id: string }>(c, `insert into ops.contacts (organization_id, client_id, full_name, email, phone, is_primary)
                  values ($1,$2,$3,$4,$5, not exists (select 1 from ops.contacts where client_id=$2 and is_primary)) returning id`,
      [orgId, clientId, l.contact_name || l.contact_email || 'Contact', l.contact_email, l.contact_phone]))!.id;
  }
  const open = await one<{ id: string }>(c, `select id from ops.engagements where client_id=$1 and status in ('open','paused')`, [clientId]);
  const engagementId = open?.id ?? (await openEngagement(c, ctx, clientId, { title: `${l.business_name} — ${l.source.replace('_', ' ')}`, primaryContactId: contactId, ownerMembershipId: who.actingMembershipId })).id;
  await c.query(`update ops.leads set status='converted', client_id=$2, contact_id=$3, engagement_id=$4 where id=$1`, [l.id, clientId, contactId, engagementId]);
  // Duplicates follow their primary so their history shows on the company.
  await c.query(`update ops.leads set client_id=$2, engagement_id=$3 where duplicate_of=$1`, [l.id, clientId, engagementId]);
  await audit(c, ctx, { action: 'lead.convert', subjectType: 'lead', subjectId: l.id, outcome: 'succeeded', organizationId: orgId, scope: { client_id: clientId, engagement_id: engagementId } });
  await emitEvent(c, { organizationId: orgId, name: 'lead.converted', dedupeKey: `lead.converted:${l.id}`, engagementId, clientId, isDemo: l.is_demo });
  return { clientId, engagementId, contactId, replayed: false };
}

export async function disqualifyLead(ctx: Ctx, leadId: string, reason: string) {
  const m = requireRole(ctx, 'owner', 'manager');
  return tx(ctx.db, async (c) => {
    const r = await c.query(`update ops.leads set status='disqualified' where id=$1 and organization_id=$2 and status in ('new','reviewing')`, [leadId, m.organizationId]);
    if (!r.rowCount) throw notFound('lead');
    await audit(c, ctx, { action: 'lead.disqualify', subjectType: 'lead', subjectId: leadId, outcome: 'succeeded', metadata: { reason } });
    return { ok: true };
  });
}

// ── Imports (dry-run manifest → owner approval → apply) ─────────────────
export interface ImportRow extends Omit<LeadIntake, 'source' | 'importBatchId'> { sourceRef: string; legacyStatus?: string; organizationSlug?: string }

export function importManifest(rows: ImportRow[], orgSlug: string) {
  const rejected: Array<{ sourceRef: string; reason: string }> = [];
  const accepted: ImportRow[] = [];
  const seenRefs = new Set<string>();
  const byStatus: Record<string, number> = {};
  for (const r of rows) {
    if (!r.sourceRef) { rejected.push({ sourceRef: '', reason: 'missing source id' }); continue; }
    if (seenRefs.has(r.sourceRef)) { rejected.push({ sourceRef: r.sourceRef, reason: 'repeated source id' }); continue; }
    if (r.organizationSlug && r.organizationSlug !== orgSlug) { rejected.push({ sourceRef: r.sourceRef, reason: 'foreign organization' }); continue; }
    if (!r.businessName?.trim() && !r.contactEmail) { rejected.push({ sourceRef: r.sourceRef, reason: 'no business name or email' }); continue; }
    seenRefs.add(r.sourceRef);
    accepted.push(r);
    const s = r.legacyStatus ?? 'unknown';
    byStatus[s] = (byStatus[s] ?? 0) + 1;
  }
  const dedupe = new Map<string, number>();
  for (const r of accepted) dedupe.set(dedupeKey(r), (dedupe.get(dedupeKey(r)) ?? 0) + 1);
  return {
    total: rows.length,
    accepted: accepted.length,
    rejected,
    by_legacy_status: byStatus,
    unique_people: dedupe.size,
    duplicates_within_batch: accepted.length - dedupe.size,
    accepted_rows: accepted,
  };
}

export async function importDryRun(ctx: Ctx, source: 'website_legacy' | 'csv', rows: ImportRow[]) {
  const m = requireRole(ctx, 'owner', 'manager');
  const org = await one<{ slug: string }>(ctx.db, 'select slug from ops.organizations where id=$1', [m.organizationId]);
  const manifest = importManifest(rows, org!.slug);
  const digest = contentHash(rows);
  return wrap(tx(ctx.db, async (c) => {
    const existing = await one<{ id: string; status: string }>(c, `select id, status from ops.import_batches where organization_id=$1 and source=$2 and source_digest=$3`, [m.organizationId, source, digest]);
    if (existing) return { batchId: existing.id, status: existing.status, manifest: { ...manifest, accepted_rows: undefined } };
    const already = await many<{ source_ref: string }>(c, `select source_ref from ops.leads where organization_id=$1 and source='import' and source_ref = any($2)`, [m.organizationId, manifest.accepted_rows.map((r) => r.sourceRef)]);
    const stored = { ...manifest, already_imported: already.length, rows: manifest.accepted_rows, accepted_rows: undefined };
    const b = await one<{ id: string }>(c, `insert into ops.import_batches (organization_id, source, manifest, source_digest, created_by) values ($1,$2,$3,$4,$5) returning id`,
      [m.organizationId, source, JSON.stringify(stored), digest, m.id]);
    await audit(c, ctx, { action: 'import.dry_run', subjectType: 'import_batch', subjectId: b!.id, outcome: 'succeeded', metadata: { total: manifest.total, accepted: manifest.accepted, rejected: manifest.rejected.length } });
    return { batchId: b!.id, status: 'dry_run', manifest: { ...stored, rows: undefined } };
  }));
}

const LEGACY_STATUS: Record<string, 'new' | 'reviewing' | 'disqualified'> = { new: 'new', contacted: 'reviewing', booked: 'reviewing', won: 'reviewing', lost: 'disqualified' };

/** Owner-approved, idempotent apply. Every created lead is mapped in
 *  external_id_map so the import can be compared and rolled back. */
export async function importApply(ctx: Ctx, batchId: string) {
  return wrap(tx(ctx.db, async (c) => {
    const m = await requireOwnerStepUp(ctx, c, 'import.apply');
    const b = await one<{ id: string; status: string; source: string; manifest: { rows: ImportRow[] } }>(c, `select * from ops.import_batches where id=$1 and organization_id=$2 for update`, [batchId, m.organizationId]);
    if (!b) throw notFound('import');
    if (b.status === 'applied') return { batchId, applied: 0, replayed: true };
    if (b.status !== 'dry_run') throw conflict('bad_state', `Import is ${b.status}.`);
    let applied = 0;
    for (const r of b.manifest.rows) {
      const res = await intakeLead(c, m.organizationId, ctx, { ...r, source: 'import', importBatchId: b.id });
      if (res.created) {
        applied++;
        const st = LEGACY_STATUS[r.legacyStatus ?? 'new'] ?? 'new';
        if (res.status !== 'duplicate' && st !== 'new') await c.query(`update ops.leads set status=$2 where id=$1`, [res.id, st]);
        await c.query(`insert into ops.external_id_map (organization_id, source_system, source_table, source_id, target_table, target_id, import_batch_id)
                       values ($1,$2,'leads',$3,'leads',$4,$5) on conflict do nothing`, [m.organizationId, b.source, r.sourceRef, res.id, b.id]);
      }
    }
    await c.query(`update ops.import_batches set status='applied', approved_by=$2, approved_at=now(), applied_at=now() where id=$1`, [b.id, m.id]);
    await audit(c, ctx, { action: 'import.apply', subjectType: 'import_batch', subjectId: b.id, outcome: 'succeeded', metadata: { applied } });
    return { batchId, applied, replayed: false };
  }));
}

/** Roll back an applied import: removes leads it created that nobody has
 *  touched since (still new/reviewing/duplicate, no company link). */
export async function importRollback(ctx: Ctx, batchId: string) {
  return tx(ctx.db, async (c) => {
    const m = await requireOwnerStepUp(ctx, c, 'import.rollback');
    const org = m.organizationId;
    // The batch must belong to the caller's organization; every statement below is scoped to it too.
    const batch = await one<{ id: string }>(c, `select id from ops.import_batches where id=$1 and organization_id=$2 for update`, [batchId, org]);
    if (!batch) throw notFound('import batch');
    // Lock the batch's leads so a contact attempt cannot be recorded between the checks and the delete.
    await c.query(`select id from ops.leads where import_batch_id=$1 and organization_id=$2 for update`, [batchId, org]);
    const touched = await one<{ n: number }>(c, `select count(*)::int as n from ops.leads where import_batch_id=$1 and organization_id=$2 and (client_id is not null or status='converted')`, [batchId, org]);
    if (touched!.n > 0) throw conflict('in_use', `${touched!.n} imported leads were already converted; roll those back by hand.`);
    const contacted = await one<{ n: number }>(c, `select count(distinct a.lead_id)::int as n from ops.lead_contact_attempts a join ops.leads l on l.id=a.lead_id and l.organization_id=a.organization_id where l.import_batch_id=$1 and l.organization_id=$2`, [batchId, org]);
    if (contacted!.n > 0) throw conflict('in_use', `${contacted!.n} imported leads already have recorded contact attempts, which are kept permanently; this import can no longer be rolled back.`);
    await c.query(`delete from ops.attributions where lead_id in (select id from ops.leads where import_batch_id=$1 and organization_id=$2)`, [batchId, org]);
    await c.query(`update ops.leads set duplicate_of = null where organization_id=$2 and duplicate_of in (select id from ops.leads where import_batch_id=$1 and organization_id=$2)`, [batchId, org]);
    await c.query(`delete from ops.domain_events where organization_id=$2 and dedupe_key in (select 'lead:' || id from ops.leads where import_batch_id=$1 and organization_id=$2)`, [batchId, org]);
    const r = await c.query(`delete from ops.leads where import_batch_id=$1 and organization_id=$2`, [batchId, org]);
    await c.query(`delete from ops.external_id_map where import_batch_id=$1 and organization_id=$2`, [batchId, org]);
    await c.query(`update ops.import_batches set status='rejected' where id=$1 and organization_id=$2`, [batchId, org]);
    await audit(c, ctx, { action: 'import.rollback', subjectType: 'import_batch', subjectId: batchId, outcome: 'succeeded', metadata: { removed: r.rowCount } });
    return { removed: r.rowCount };
  });
}

/** Reads the existing public website tables (same Made by Marq Supabase
 *  project) into import rows. Read-only; legacy ids become sourceRef. */
export async function readLegacyWebsite(q: Queryable): Promise<ImportRow[]> {
  const exists = await one<{ t: string | null }>(q, `select to_regclass('public.leads')::text as t`);
  if (!exists?.t) return [];
  const rows = await many<{ id: string; business_name: string; contact_name: string | null; contact_email: string | null; contact_phone: string | null; status: string; created_at: Date; audit_ref: string | null; booked: boolean }>(
    q,
    `select l.id, l.business_name, l.contact_name, l.contact_email, l.contact_phone, l.status, l.created_at,
            (select a.audit_ref from public.audits a where a.lead_id=l.id order by a.created_at limit 1) as audit_ref,
            exists (select 1 from public.bookings b where b.lead_id=l.id) as booked
       from public.leads l order by l.created_at`,
  );
  return rows.map((r) => ({
    sourceRef: r.id,
    businessName: r.business_name,
    contactName: r.contact_name,
    contactEmail: r.contact_email,
    contactPhone: r.contact_phone,
    legacyStatus: r.status,
    receivedAt: r.created_at,
    snapshot: { legacy_lead_id: r.id, audit_ref: r.audit_ref, booked: r.booked },
    attribution: { channel: r.audit_ref ? 'website_audit' : 'website' },
  }));
}
