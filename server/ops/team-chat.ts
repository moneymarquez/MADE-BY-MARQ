import { many, one, tx } from './db';
import type { Ctx } from './context';
import { internal } from './authz';
import { audit } from './audit';
import { conflict, invalid, notFound } from './errors';

// Human team conversations (master brief §14; run 2 WS-B): direct and group
// threads between people of the same organization (owner, managers, staff).
// Clients never reach these routes (internal() refuses the client role) and
// every member, the owner included, sees only the threads they belong to.
// History is persistent; unread counts come from each member's read
// position. Message text is never written to the audit log.

async function activePeople(ctx: Ctx, orgId: string, ids: string[]) {
  return many<{ id: string; name: string }>(ctx.db, `select id, coalesce(display_name, email) as name from ops.memberships
      where organization_id=$1 and id = any($2::uuid[]) and role in ('owner','manager','staff') and status not in ('suspended','offboarded')`, [orgId, ids]);
}

async function membership(ctx: Ctx, threadId: string) {
  const m = internal(ctx);
  const t = await one<{ id: string; kind: string; title: string | null; created_by: string }>(ctx.db,
    `select t.id, t.kind, t.title, t.created_by from ops.team_threads t join ops.team_thread_members tm on tm.thread_id=t.id and tm.membership_id=$3
      where t.id=$1 and t.organization_id=$2`, [threadId, m.organizationId, m.id]);
  if (!t) throw notFound('conversation');
  return { m, t };
}

export async function teamHome(ctx: Ctx) {
  const m = internal(ctx);
  const [threads, people, notes] = await Promise.all([
    many<{ id: string; kind: string; title: string | null; updated_at: Date; unread: number; last_body: string | null; last_author: string | null; last_at: Date | null; members: Array<{ id: string; name: string }> }>(ctx.db,
      `select t.id, t.kind, t.title, t.updated_at,
              (select count(*)::int from ops.team_messages x where x.thread_id=t.id and x.seq > me.last_read_seq and x.author_id <> $2) as unread,
              lm.body as last_body, lm.author as last_author, lm.created_at as last_at,
              (select coalesce(json_agg(json_build_object('id', mm.id, 'name', coalesce(mm.display_name, mm.email)) order by coalesce(mm.display_name, mm.email)), '[]')
                 from ops.team_thread_members o join ops.memberships mm on mm.id=o.membership_id where o.thread_id=t.id) as members
         from ops.team_threads t join ops.team_thread_members me on me.thread_id=t.id and me.membership_id=$2
         left join lateral (select x.body, x.created_at, coalesce(a.display_name, a.email) as author from ops.team_messages x join ops.memberships a on a.id=x.author_id
                             where x.thread_id=t.id order by x.seq desc limit 1) lm on true
        where t.organization_id=$1 order by t.updated_at desc limit 100`, [m.organizationId, m.id]),
    many<{ id: string; name: string; role: string }>(ctx.db, `select id, coalesce(display_name, email) as name, role from ops.memberships
        where organization_id=$1 and id <> $2 and role in ('owner','manager','staff') and status not in ('suspended','offboarded') order by name`, [m.organizationId, m.id]),
    notifications(ctx),
  ]);
  return {
    me: m.id,
    unreadTotal: threads.reduce((n, t) => n + t.unread, 0),
    threads: threads.map((t) => ({
      id: t.id, kind: t.kind, title: t.kind === 'direct' ? (t.members.find((x) => x.id !== m.id)?.name ?? 'Direct message') : t.title, updatedAt: t.updated_at, unread: t.unread,
      members: t.members, lastMessage: t.last_body ? { body: t.last_body.slice(0, 140), author: t.last_author, at: t.last_at } : null,
    })),
    people,
    notifications: notes,
  };
}

export async function createTeamThread(ctx: Ctx, i: { kind: 'direct' | 'group'; memberIds: string[]; title?: string | null; idempotencyKey: string }) {
  const m = internal(ctx);
  const others = [...new Set(i.memberIds)].filter((x) => x !== m.id);
  if (i.kind === 'direct' && others.length !== 1) throw invalid('A direct conversation is with exactly one other person.');
  if (i.kind === 'group' && others.length < 2) throw invalid('A group conversation needs at least two other people.');
  if (i.kind === 'group' && !i.title?.trim()) throw invalid('Name the group conversation.');
  const key = `${m.id}:${i.idempotencyKey}`;
  const prior = await one<{ id: string }>(ctx.db, `select id from ops.team_threads where organization_id=$1 and idempotency_key=$2`, [m.organizationId, key]);
  if (prior) return { id: prior.id, replayed: true };
  const found = await activePeople(ctx, m.organizationId, others);
  if (found.length !== others.length) throw notFound('team member');
  const directKey = i.kind === 'direct' ? [m.id, others[0]].sort().join(':') : null;
  if (directKey) {
    const existing = await one<{ id: string }>(ctx.db, `select id from ops.team_threads where organization_id=$1 and direct_key=$2`, [m.organizationId, directKey]);
    if (existing) return { id: existing.id, replayed: true };
  }
  return tx(ctx.db, async (c) => {
    const t = await one<{ id: string }>(c, `insert into ops.team_threads (organization_id, kind, title, direct_key, idempotency_key, created_by) values ($1,$2,$3,$4,$5,$6)
        on conflict do nothing returning id`, [m.organizationId, i.kind, i.kind === 'group' ? i.title!.trim().slice(0, 200) : null, directKey, key, m.id]);
    if (!t) {
      const again = await one<{ id: string }>(c, `select id from ops.team_threads where organization_id=$1 and (idempotency_key=$2 or direct_key=$3)`, [m.organizationId, key, directKey]);
      return { id: again!.id, replayed: true };
    }
    for (const id of [m.id, ...others]) {
      await c.query(`insert into ops.team_thread_members (organization_id, thread_id, membership_id, added_by) values ($1,$2,$3,$4)`, [m.organizationId, t.id, id, m.id]);
    }
    await audit(c, ctx, { action: 'team.thread_create', subjectType: 'team_thread', subjectId: t.id, outcome: 'succeeded', metadata: { kind: i.kind, members: others.length + 1 } });
    return { id: t.id, replayed: false };
  });
}

export async function teamThread(ctx: Ctx, threadId: string) {
  const { m, t } = await membership(ctx, threadId);
  const [members, messages] = await Promise.all([
    many<{ id: string; name: string; last_read_seq: string }>(ctx.db, `select mm.id, coalesce(mm.display_name, mm.email) as name, tm.last_read_seq::text from ops.team_thread_members tm join ops.memberships mm on mm.id=tm.membership_id
        where tm.thread_id=$1 order by name`, [t.id]),
    many<{ id: string; author_id: string; author: string; body: string; created_at: Date; seq: string }>(ctx.db,
      `select x.id, x.author_id, coalesce(a.display_name, a.email) as author, x.body, x.created_at, x.seq::text from ops.team_messages x join ops.memberships a on a.id=x.author_id
        where x.thread_id=$1 order by x.seq desc limit 200`, [t.id]),
  ]);
  const mine = members.find((x) => x.id === m.id)!;
  return {
    thread: { id: t.id, kind: t.kind, title: t.kind === 'direct' ? (members.find((x) => x.id !== m.id)?.name ?? 'Direct message') : t.title },
    members: members.map((x) => ({ id: x.id, name: x.name })),
    me: m.id,
    lastReadSeq: Number(mine.last_read_seq),
    messages: messages.reverse().map((x) => ({ id: x.id, authorId: x.author_id, author: x.author, body: x.body, createdAt: x.created_at, seq: Number(x.seq), mine: x.author_id === m.id })),
    canAddMembers: t.kind === 'group',
  };
}

export async function postTeamMessage(ctx: Ctx, threadId: string, i: { body: string; idempotencyKey: string }) {
  const { m, t } = await membership(ctx, threadId);
  const key = `${m.id}:${i.idempotencyKey}`;
  return tx(ctx.db, async (c) => {
    const row = await one<{ id: string; seq: string }>(c, `insert into ops.team_messages (organization_id, thread_id, author_id, body, idempotency_key) values ($1,$2,$3,$4,$5)
        on conflict (organization_id, idempotency_key) do nothing returning id, seq::text`, [m.organizationId, t.id, m.id, i.body, key]);
    if (!row) return { id: (await one<{ id: string }>(c, `select id from ops.team_messages where organization_id=$1 and idempotency_key=$2`, [m.organizationId, key]))!.id, replayed: true };
    await c.query(`update ops.team_threads set updated_at=now() where id=$1`, [t.id]);
    await c.query(`update ops.team_thread_members set last_read_seq=greatest(last_read_seq, $3) where thread_id=$1 and membership_id=$2`, [t.id, m.id, row.seq]);
    await audit(c, ctx, { action: 'team.message', subjectType: 'team_thread', subjectId: t.id, outcome: 'succeeded', metadata: { length: i.body.length } });
    return { id: row.id, replayed: false };
  });
}

export async function markTeamRead(ctx: Ctx, threadId: string) {
  const { m, t } = await membership(ctx, threadId);
  await ctx.db.query(`update ops.team_thread_members set last_read_seq=greatest(last_read_seq, coalesce((select max(seq) from ops.team_messages where thread_id=$1), 0))
      where thread_id=$1 and membership_id=$2`, [t.id, m.id]);
  return { ok: true };
}

export async function addTeamMembers(ctx: Ctx, threadId: string, i: { memberIds: string[] }) {
  const { m, t } = await membership(ctx, threadId);
  if (t.kind !== 'group') throw conflict('direct_thread', 'People are added to group conversations only. Start a group instead.');
  const ids = [...new Set(i.memberIds)];
  const found = await activePeople(ctx, m.organizationId, ids);
  if (found.length !== ids.length) throw notFound('team member');
  return tx(ctx.db, async (c) => {
    let added = 0;
    for (const id of ids) {
      const r = await c.query(`insert into ops.team_thread_members (organization_id, thread_id, membership_id, added_by) values ($1,$2,$3,$4) on conflict do nothing`, [m.organizationId, t.id, id, m.id]);
      added += r.rowCount ?? 0;
    }
    await audit(c, ctx, { action: 'team.thread_members', subjectType: 'team_thread', subjectId: t.id, outcome: 'succeeded', metadata: { added } });
    return { added };
  });
}

// ── In-app notifications (mentions and assignments) ─────────────────────
export async function notifications(ctx: Ctx) {
  const m = internal(ctx);
  const [rows, unread] = await Promise.all([
    many<{ id: string; kind: string; title: string; body: string | null; href: string | null; read_at: Date | null; created_at: Date }>(ctx.db,
      `select id, kind, title, body, href, read_at, created_at from ops.member_notifications where organization_id=$1 and membership_id=$2 order by created_at desc limit 30`, [m.organizationId, m.id]),
    one<{ n: number }>(ctx.db, `select count(*)::int n from ops.member_notifications where organization_id=$1 and membership_id=$2 and read_at is null`, [m.organizationId, m.id]),
  ]);
  return { unread: unread?.n ?? 0, items: rows.map((r) => ({ id: r.id, kind: r.kind, title: r.title, body: r.body ? r.body.slice(0, 280) : null, href: r.href, readAt: r.read_at, createdAt: r.created_at })) };
}

export async function readNotification(ctx: Ctx, id: string) {
  const m = internal(ctx);
  const r = await ctx.db.query(`update ops.member_notifications set read_at=coalesce(read_at, now()) where id=$1 and organization_id=$2 and membership_id=$3`, [id, m.organizationId, m.id]);
  if (!r.rowCount) throw notFound('notification');
  return { ok: true };
}

export async function readAllNotifications(ctx: Ctx) {
  const m = internal(ctx);
  const r = await ctx.db.query(`update ops.member_notifications set read_at=now() where organization_id=$1 and membership_id=$2 and read_at is null`, [m.organizationId, m.id]);
  return { ok: true, read: r.rowCount ?? 0 };
}
