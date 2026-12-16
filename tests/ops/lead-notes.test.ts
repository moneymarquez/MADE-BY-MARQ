import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, harness, key, type Harness, type Session } from './harness';

// #87: one note per lead, written on the review card. Fixtures only: a local
// extract file and the fake page fetcher; no network.

type R = { status: number; body: any };
const ok = (r: R, what = '') => { if (r.status !== 200) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

describeDb('#87 lead notes', () => {
  let h: Harness; let dir = '';
  let owner: Session; let manager: Session; let staff: Session; let outsider: Session;
  let opp = ''; let other = '';

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'notes-'));
    process.env.LIE_EXTRACT_DIR = dir;
    const leads = [
      { name: 'House of Yards', phone: '+14808184516', site: 'https://yards.example/' },
      { name: 'Desert Fade Barbers', phone: '+14805552000', site: 'https://fade.example/' },
    ];
    writeFileSync(join(dir, 'az-notes-gmaps-202612140000.ndjson'), leads.map((l, i) => JSON.stringify({
      source: 'gmaps', release: '2026-12-14', source_id: `gmaps:${7000 + i}`, region: 'Chandler, AZ', name: l.name, industry: 'landscaping', categories: [],
      websites: [l.site], phones: [l.phone], socials: [], rating: 4.6, review_count: 20,
      address: { freeform: `${i + 1} Main St`, locality: 'Chandler', postcode: '85225', region: 'AZ', country: 'US' }, lat: 33.3, lon: -111.84,
      attribution: [{ dataset: 'Synthetic test listing', license: 'n/a', property: '', update_time: null }],
    })).join('\n'));
    h = await harness({ OPS_FLAG_LIE_OSM_PULL: 'true' });
    for (const l of leads) h.providers.state.lie.pages.set(l.site, { finalUrl: l.site, outcome: 'ok', status: 200, html: `<html><head><title>${l.name}</title></head><body><h1>${l.name}</h1></body></html>`, frameAllowed: true });
    owner = await h.user('owner@notes.test', 'owner');
    manager = await h.user('manager@notes.test', 'manager');
    staff = await h.user('staff@notes.test', 'staff');
    outsider = await h.user('owner@other-notes.test', 'owner', { orgId: h.org2Id });
    const c = ok(await owner.post('/api/lie/searches', { name: 'Notes', mode: 'quick_wins', territoryMode: 'user_selected', state: 'AZ', counties: ['Maricopa'], cities: [], industries: ['landscaping'], problemFilters: [] }), 'search').id;
    ok(await owner.post(`/api/lie/searches/${c}/runs`, { file: 'az-notes-gmaps-202612140000.ndjson', target: 10, idempotencyKey: key(), limits: { pages: 10, pages_per_business: 1 } }), 'run');
    for (let i = 0; i < 40; i++) { const r = await h.work(); if (!r.done && !r.retried) break; }
    const ids = async (name: string) => (await h.db.query(`select o.id from ops.lie_opportunities o join ops.lie_businesses b on b.id=o.business_id where b.name=$1`, [name])).rows[0]?.id as string;
    opp = await ids('House of Yards');
    other = await ids('Desert Fade Barbers');
    expect(opp && other).toBeTruthy();
  }, 120_000);
  afterAll(async () => { await h?.close(); rmSync(dir, { recursive: true, force: true }); });

  it('starts empty, saves, reads back and counts versions', async () => {
    expect(ok(await owner.get(`/api/lie/opportunities/${opp}/note`))).toEqual({ body: '', version: 0, updatedAt: null });
    const a = ok(await owner.put(`/api/lie/opportunities/${opp}/note`, { body: 'Called 12/15,\r\nask for owner after 3pm' }));
    expect(a).toMatchObject({ body: 'Called 12/15,\nask for owner after 3pm', version: 1 });
    expect(a.updatedAt).toBeTruthy();
    const b = ok(await manager.put(`/api/lie/opportunities/${opp}/note`, { body: 'Called 12/15, ask for owner after 3pm. Left a voicemail.' }));
    expect(b.version).toBe(2);
    expect(ok(await owner.get(`/api/lie/opportunities/${opp}/note`))).toMatchObject({ body: b.body, version: 2 });
    // A note belongs to its lead only.
    expect(ok(await owner.get(`/api/lie/opportunities/${other}/note`)).body).toBe('');
  });

  it('puts the note and the formatted phone on the approval cards', async () => {
    const cards = ok(await owner.get('/api/lie/approvals')).cards as any[];
    const card = cards.find((x) => x.id === opp);
    expect(card.phoneDisplay).toBe('(480) 818-4516');
    expect(card.note).toMatchObject({ body: 'Called 12/15, ask for owner after 3pm. Left a voicemail.', version: 2 });
    expect(cards.find((x) => x.id === other).note).toEqual({ body: '', version: 0, updatedAt: null });
  });

  it('puts the same note, the checks and the industry label on the Showcase (#88)', async () => {
    const d = ok(await owner.get(`/api/lie/opportunities/${opp}`));
    expect(d.note).toMatchObject({ body: 'Called 12/15, ask for owner after 3pm. Left a voicemail.', version: 2 });
    expect(d.checks.site_reachable).toMatchObject({ state: expect.any(String) });
    expect(d.industry_label).toBeTruthy();
    expect(ok(await owner.get(`/api/lie/opportunities/${other}`)).note).toEqual({ body: '', version: 0, updatedAt: null });
  });

  it('audits the save by length only, never the text', async () => {
    const rows = (await h.db.query(`select metadata from ops.audit_events where action='lie.lead_note_saved' and subject_id=$1 order by occurred_at`, [opp])).rows;
    expect(rows.length).toBe(2);
    expect(rows[1].metadata).toEqual({ length: 56, version: 2 });
    expect(JSON.stringify(rows)).not.toContain('voicemail');
  });

  it('refuses people without access, other organizations, unknown leads, extra fields and long notes', async () => {
    // Staff reach a note exactly when they may open the lead's Showcase:
    // an unassigned lead yes, a lead assigned to someone else no.
    expect((await staff.get(`/api/lie/opportunities/${other}`)).status).toBe(200);
    expect((await staff.get(`/api/lie/opportunities/${other}/note`)).status).toBe(200);
    const mgr = (await h.db.query(`select id from ops.memberships where organization_id=$1 and role='manager' limit 1`, [h.orgId])).rows[0].id;
    await h.db.query(`update ops.lie_opportunities set caller_membership_id=$2 where id=$1`, [opp, mgr]);
    try {
      expect((await staff.get(`/api/lie/opportunities/${opp}`)).status).toBe(404);
      expect((await staff.get(`/api/lie/opportunities/${opp}/note`)).status).toBe(404);
      expect((await staff.put(`/api/lie/opportunities/${opp}/note`, { body: 'x' })).status).toBe(404);
    } finally {
      await h.db.query(`update ops.lie_opportunities set caller_membership_id=null where id=$1`, [opp]);
    }
    expect((await outsider.get(`/api/lie/opportunities/${opp}/note`)).status).toBe(404);
    expect((await outsider.put(`/api/lie/opportunities/${opp}/note`, { body: 'x' })).status).toBe(404);
    expect((await owner.get('/api/lie/opportunities/00000000-0000-4000-8000-000000000000/note')).status).toBe(404);
    expect((await owner.put(`/api/lie/opportunities/${opp}/note`, { body: 'x', extra: 1 })).status).toBe(400);
    expect((await owner.put(`/api/lie/opportunities/${opp}/note`, { body: 'x'.repeat(4001) })).status).toBe(400);
    expect(ok(await owner.put(`/api/lie/opportunities/${opp}/note`, { body: 'y'.repeat(4000) })).body.length).toBe(4000);
    // Nothing above changed the note except the last, allowed save.
    expect(ok(await owner.get(`/api/lie/opportunities/${opp}/note`)).version).toBe(3);
  });

  it('migration 0050 refuses to roll back over written notes, and rolls back when they are empty', async () => {
    const down = readFileSync(join(process.cwd(), 'ops/db/migrations/0050_lead_notes.down.sql'), 'utf8');
    const c = await h.db.connect();
    try {
      await c.query('begin');
      await expect(c.query(down)).rejects.toThrow(/lie_lead_notes has notes/);
      await c.query('rollback');
      await c.query('begin');
      await c.query(`update ops.lie_lead_notes set body=''`);
      await c.query(down);
      expect((await c.query(`select to_regclass('ops.lie_lead_notes') t`)).rows[0].t).toBeNull();
    } finally {
      await c.query('rollback');
      c.release();
    }
    expect(ok(await owner.get(`/api/lie/opportunities/${opp}/note`)).version).toBe(3);
  });
});
