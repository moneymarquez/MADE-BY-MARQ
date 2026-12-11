import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, key, type Harness, type Session } from './harness';
import { enqueue, lease, complete, runOnce, PermanentJobError } from '../../server/ops/outbox';

// A03 (durable outbox), B01 (leads, imports, suppression) and B04 (owner-
// reviewed drafts and the send job interface).

type R = { status: number; body: any };
const ok = (r: R, what = '') => {
  if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

describeDb('outbox, deliveries, consent, imports', () => {
  let h: Harness;
  let owner: Session;
  let manager: Session;
  beforeAll(async () => {
    h = await harness();
    owner = await h.user('owner@example.test', 'owner');
    manager = await h.user('manager@example.test', 'manager');
  });
  afterAll(async () => { await h?.close(); });

  const job = (kind: string, max = 3) => enqueue(h.db, { organizationId: h.orgId, kind, dedupeKey: key(), payload: {}, correlationId: 'test', maxAttempts: max });
  const status = async (id: string) => (await h.db.query(`select status, attempts, last_error from ops.outbox_jobs where id=$1`, [id])).rows[0];

  it('enqueue is idempotent by dedupe key', async () => {
    const k = key();
    const a = await enqueue(h.db, { organizationId: h.orgId, kind: 't', dedupeKey: k, correlationId: 'c' });
    const b = await enqueue(h.db, { organizationId: h.orgId, kind: 't', dedupeKey: k, correlationId: 'c' });
    expect(b).toEqual({ id: a.id, created: false });
    await h.db.query(`update ops.outbox_jobs set status='cancelled' where id=$1`, [a.id]);
  });

  it('a crashed worker’s lease expires and another worker finishes; the stale owner cannot complete', async () => {
    const j = await job('restart');
    const first = await lease(h.db, 'worker-a', 50);
    expect(first.map((x) => x.id)).toContain(j.id);
    // Worker A dies. Nothing else can take the job until the lease runs out.
    expect((await lease(h.db, 'worker-b', 50)).map((x) => x.id)).not.toContain(j.id);
    await h.db.query(`update ops.outbox_jobs set lease_expires_at = now() - interval '1 second' where id=$1`, [j.id]);
    const r = await runOnce(h.db, { restart: async () => {} }, 'worker-b', 50);
    expect(r.done).toBeGreaterThanOrEqual(1);
    expect(await complete(h.db, j.id, 'worker-a')).toBe(false);
    expect((await status(j.id)).status).toBe('done');
  });

  it('retries with backoff, then dead-letters; permanent errors dead-letter at once; replay makes a fresh job', async () => {
    const flaky = await job('flaky', 2);
    const perm = await job('perm', 5);
    const handlers = { flaky: async () => { throw new Error('timeout'); }, perm: async () => { throw new PermanentJobError('bad payload'); } };
    await runOnce(h.db, handlers, 'w', 50);
    expect((await status(flaky.id)).status).toBe('pending');
    expect((await status(perm.id)).status).toBe('dead');
    await h.db.query(`update ops.outbox_jobs set run_after = now() where id=$1`, [flaky.id]);
    await runOnce(h.db, handlers, 'w', 50);
    expect(await status(flaky.id)).toMatchObject({ status: 'dead', attempts: 2, last_error: 'timeout' });

    expect((await manager.post(`/api/outbox/${flaky.id}/replay`, {})).status).toBe(403);
    const rep = ok(await owner.post(`/api/outbox/${flaky.id}/replay`, {}));
    expect(rep.id).not.toBe(flaky.id);
    const row = (await h.db.query(`select replayed_from, status from ops.outbox_jobs where id=$1`, [rep.id])).rows[0];
    expect(row).toEqual({ replayed_from: flaky.id, status: 'pending' });
    expect((await status(flaky.id)).status).toBe('cancelled');
    expect((await owner.post(`/api/outbox/${perm.id}/replay`, {})).status).toBe(200);
    expect((await owner.post(`/api/outbox/${rep.id}/replay`, {})).status).toBe(409); // only dead jobs replay
    await h.db.query(`update ops.outbox_jobs set status='cancelled' where status='pending' and kind in ('flaky','perm')`);
  });

  let clientId: string;
  let contactId: string;
  const draft = async (text: string, kind = 'calendar_link') => ok(await manager.post(`/api/clients/${clientId}/deliveries`, { contactId, kind, subject: 'Hello', text, idempotencyKey: key() }), 'draft');
  const hashOf = async (id: string) => (await h.db.query(`select payload_hash from ops.deliveries where id=$1`, [id])).rows[0].payload_hash as string;
  const deliveryStatus = async (id: string) => (await h.db.query(`select status from ops.deliveries where id=$1`, [id])).rows[0].status as string;

  it('a provider outage retries the same message and sends it exactly once after recovery', async () => {
    clientId = ok(await manager.post('/api/clients', { name: 'Outage Co' })).id;
    contactId = ok(await manager.post(`/api/clients/${clientId}/contacts`, { fullName: 'Olga', email: 'olga@outage.example' })).id;
    const d = await draft('Your files are ready');
    ok(await manager.post(`/api/deliveries/${d.id}/approve`, { payloadHash: await hashOf(d.id) }));
    h.providers.state.outages.add('email');
    const r1 = await h.work();
    expect(r1.retried).toBe(1);
    expect(await deliveryStatus(d.id)).toBe('queued');
    h.providers.state.outages.delete('email');
    await h.db.query(`update ops.outbox_jobs set run_after = now() where dedupe_key=$1`, [`delivery:${d.id}`]);
    await h.work();
    await h.work();
    expect(await deliveryStatus(d.id)).toBe('sent');
    expect(h.providers.state.sentEmails.filter((m) => m.to === 'olga@outage.example').length).toBe(1);
  });

  it('approval binds the exact payload; outreach needs the owner; unapproved documents cannot be drafted', async () => {
    expect((await manager.post(`/api/clients/${clientId}/deliveries`, { contactId, kind: 'document', subject: 's', text: 't', idempotencyKey: key() })).body.code).toBe('not_approved');
    const d = await draft('v1');
    expect((await manager.post(`/api/deliveries/${d.id}/approve`, { payloadHash: 'f'.repeat(64) })).body.code).toBe('changed');
    const o = await draft('Special offer', 'outreach');
    expect((await manager.post(`/api/deliveries/${o.id}/approve`, { payloadHash: await hashOf(o.id) })).status).toBe(400);
    ok(await owner.post(`/api/deliveries/${o.id}/approve`, { payloadHash: await hashOf(o.id) }));
    ok(await manager.post(`/api/deliveries/${d.id}/cancel`, {}));
    await h.work();
  });

  it('suppression recorded after approval still blocks the send at execution time', async () => {
    const d = await draft('Checking in');
    ok(await manager.post(`/api/deliveries/${d.id}/approve`, { payloadHash: await hashOf(d.id) }));
    // Suppression arrives while the job is queued but before the worker runs.
    await h.db.query(`insert into ops.consents (organization_id, email, channel, kind, reason, source) values ($1,'olga@outage.example','email','suppression','unsubscribed','test')`, [h.orgId]);
    const before = h.providers.state.sentEmails.length;
    await h.work();
    expect(await deliveryStatus(d.id)).toBe('blocked');
    expect(h.providers.state.sentEmails.length).toBe(before);
    // Recording a suppression through the API also blocks drafts that were already queued.
    const d2 = await draft('Another');
    ok(await manager.post(`/api/deliveries/${d2.id}/approve`, { payloadHash: await hashOf(d2.id) }));
    ok(await manager.post('/api/consents', { email: 'OLGA@outage.example', channel: 'all', kind: 'suppression', reason: 'asked by phone', source: 'call' }));
    await h.work();
    expect(['blocked', 'cancelled']).toContain(await deliveryStatus(d2.id));
    expect(h.providers.state.sentEmails.length).toBe(before);
  });

  it('flags off: approval records intent but nothing is queued', async () => {
    const h2 = await harness({ OPS_FLAG_EMAIL: '0' });
    try {
      const m = await h2.user('m@example.test', 'manager');
      const c = ok(await m.post('/api/clients', { name: 'Quiet Co' })).id;
      const k = ok(await m.post(`/api/clients/${c}/contacts`, { fullName: 'Q', email: 'q@quiet.example' })).id;
      const d = ok(await m.post(`/api/clients/${c}/deliveries`, { contactId: k, kind: 'calendar_link', subject: 's', text: 't', idempotencyKey: key() }));
      const hash = (await h2.db.query(`select payload_hash from ops.deliveries where id=$1`, [d.id])).rows[0].payload_hash;
      const a = ok(await m.post(`/api/deliveries/${d.id}/approve`, { payloadHash: hash }));
      expect(a.status).toBe('approved');
      expect(a.note).toMatch(/OPS_FLAG_EMAIL/);
      expect((await h2.db.query(`select count(*)::int n from ops.outbox_jobs where kind='delivery.send'`)).rows[0].n).toBe(0);
    } finally {
      await h2.close();
    }
  });

  it('import: dry-run manifest → owner-approved apply (idempotent) → rollback', async () => {
    const rows = [
      { sourceRef: 'legacy-1', businessName: 'Bloom Florist', contactEmail: 'b@bloom.example', legacyStatus: 'new' },
      { sourceRef: 'legacy-2', businessName: 'Bloom Florist', contactEmail: 'B@bloom.example', legacyStatus: 'contacted' },
      { sourceRef: 'legacy-3', businessName: 'Other Agency Lead', organizationSlug: 'ecodemarq' },
    ];
    const dry = ok(await manager.post('/api/imports/dry-run', { source: 'csv', rows }));
    expect(dry.manifest.accepted).toBe(2);
    expect(dry.manifest.rejected[0].reason).toBe('foreign organization');
    const again = ok(await manager.post('/api/imports/dry-run', { source: 'csv', rows }));
    expect(again.batchId).toBe(dry.batchId);
    expect((await manager.post(`/api/imports/${dry.batchId}/apply`, {})).status).toBe(403);
    h.clock.advance(11 * 60_000);
    expect((await owner.post(`/api/imports/${dry.batchId}/apply`, {})).body.code).toBe('step_up_required');
    await owner.stepUp();
    ok(await owner.post(`/api/imports/${dry.batchId}/apply`, {}));
    expect(ok(await owner.post(`/api/imports/${dry.batchId}/apply`, {})).replayed).toBe(true);
    const leads = (await h.db.query(`select status, duplicate_of is not null dup from ops.leads where import_batch_id=$1 order by source_ref`, [dry.batchId])).rows;
    expect(leads).toEqual([{ status: 'new', dup: false }, { status: 'duplicate', dup: true }]);
    ok(await owner.post(`/api/imports/${dry.batchId}/rollback`, {}));
    expect((await h.db.query(`select count(*)::int n from ops.leads where import_batch_id=$1`, [dry.batchId])).rows[0].n).toBe(0);

    // A recorded contact attempt is permanent, so its batch can no longer be rolled back: a clear 409, not a database error.
    const dry2 = ok(await manager.post('/api/imports/dry-run', { source: 'csv', rows: [{ sourceRef: 'legacy-9', businessName: 'Contacted Cafe', contactEmail: 'c@cafe.example', legacyStatus: 'new' }] }));
    ok(await owner.post(`/api/imports/${dry2.batchId}/apply`, {}));
    const lead = (await h.db.query(`select id from ops.leads where import_batch_id=$1`, [dry2.batchId])).rows[0];
    ok(await manager.post(`/api/leads/${lead.id}/contact-attempts`, { channel: 'phone', attemptedAt: new Date().toISOString() }));
    // Another organization's owner, even with a fresh step-up, cannot touch this batch.
    const otherOwner = await h.user('owner@other-crm.test', 'owner', { orgId: h.org2Id });
    await otherOwner.stepUp();
    expect((await otherOwner.post(`/api/imports/${dry2.batchId}/rollback`, {})).status).toBe(404);
    expect((await h.db.query(`select status from ops.import_batches where id=$1`, [dry2.batchId])).rows[0].status).toBe('applied');
    const refused = await owner.post(`/api/imports/${dry2.batchId}/rollback`, {});
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/contact attempts/);
    expect((await h.db.query(`select count(*)::int n from ops.leads where import_batch_id=$1`, [dry2.batchId])).rows[0].n).toBe(1);
  });

  it('website legacy import reads public.leads read-only, keeps audit refs, and maps statuses', async () => {
    // Minimal copy of the website tables (supabase/schema.sql) in this file's throwaway DB.
    await h.db.query(`create table public.leads (id uuid primary key, business_name text not null, contact_name text, contact_email text, contact_phone text, status text not null default 'new', created_at timestamptz not null default now());
      create table public.audits (id uuid primary key default gen_random_uuid(), lead_id uuid references public.leads(id), audit_ref text, created_at timestamptz not null default now());
      create table public.bookings (id uuid primary key default gen_random_uuid(), lead_id uuid references public.leads(id), scheduled_at timestamptz, status text);`);
    const a = '00000000-0000-4000-8000-0000000000a1', b = '00000000-0000-4000-8000-0000000000b2';
    await h.db.query(`insert into public.leads (id, business_name, contact_email, status, created_at) values ($1,'Web Bakery','w@web.example','booked','2026-03-01T10:00:00Z'), ($2,'Lost Cafe','l@lost.example','lost','2026-02-01T10:00:00Z')`, [a, b]);
    await h.db.query(`insert into public.audits (lead_id, audit_ref) values ($1,'MBM-ABCDE')`, [a]);
    await h.db.query(`insert into public.bookings (lead_id, scheduled_at, status) values ($1, now(), 'booked')`, [a]);
    const before = (await h.db.query(`select md5(string_agg(t::text, ',' order by id)) d from public.leads t`)).rows[0].d;
    const dry = ok(await manager.post('/api/imports/dry-run', { source: 'website_legacy' }));
    expect(dry.manifest).toMatchObject({ total: 2, accepted: 2, by_legacy_status: { booked: 1, lost: 1 } });
    await owner.stepUp();
    ok(await owner.post(`/api/imports/${dry.batchId}/apply`, {}));
    const rows = (await h.db.query(`select l.business_name, l.status, l.submitted_snapshot->>'audit_ref' ref, m.source_id from ops.leads l join ops.external_id_map m on m.target_id=l.id where l.import_batch_id=$1 order by l.business_name`, [dry.batchId])).rows;
    expect(rows).toEqual([
      { business_name: 'Lost Cafe', status: 'disqualified', ref: null, source_id: b },
      { business_name: 'Web Bakery', status: 'reviewing', ref: 'MBM-ABCDE', source_id: a },
    ]);
    // The website's own rows are untouched.
    expect((await h.db.query(`select md5(string_agg(t::text, ',' order by id)) d from public.leads t`)).rows[0].d).toBe(before);
  });

  it('a closed engagement allows a repeat engagement for the same company, keeping history', async () => {
    const lead = ok(await manager.post('/api/leads', { businessName: 'Repeat Co', contactEmail: 'r@repeat.example' }));
    const conv = ok(await manager.post(`/api/leads/${lead.id}/convert`, {}));
    expect((await manager.post(`/api/clients/${conv.clientId}/engagements`, { title: 'Second' })).status).toBe(409);
    const v = (await h.db.query(`select version from ops.engagements where id=$1`, [conv.engagementId])).rows[0].version;
    ok(await manager.post(`/api/engagements/${conv.engagementId}/transition`, { to: 'closed', expectedVersion: v, idempotencyKey: key(), reason: 'lost to competitor' }));
    const second = ok(await manager.post(`/api/clients/${conv.clientId}/engagements`, { title: 'Second' }));
    expect(second.id).not.toBe(conv.engagementId);
    const seqs = (await h.db.query(`select sequence from ops.engagements where client_id=$1 order by sequence`, [conv.clientId])).rows.map((r: { sequence: number }) => r.sequence);
    expect(seqs).toEqual([1, 2]);
    const tl = ok(await manager.get(`/api/clients/${conv.clientId}/timeline`));
    expect(JSON.stringify(tl)).toMatch(/closed|lost to competitor/);
  });
});
