import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb, harness, type Harness } from './harness';
import { MENU, REP_MENU, activeIn, menuFor } from '../../ops-app/src/ui/nav';

// Interface v3, step A: the role menus and the first-login tours.
// Synthetic fixtures only.

describe('interface v3 menus', () => {
  const all = () => true;
  it('owners and managers get Home, Sales, Clients, Management, Workforce', () => {
    expect(menuFor(all, true, 'owner').map((t) => t.label)).toEqual(['Home', 'Sales', 'Clients', 'Management', 'Workforce']);
    expect(menuFor(all, true, 'manager').map((t) => t.label)).toEqual(['Home', 'Sales', 'Clients', 'Management', 'Workforce']);
  });
  it('reps get Today, Power Hour, Follow-ups, My pipeline, Training, without senior pages or marketing', () => {
    const staffAllowed = (s: string) => !['billing', 'analytics'].includes(s);
    const m = menuFor(staffAllowed, false, 'staff');
    expect(m.map((t) => t.label)).toEqual(['Today', 'Power Hour', 'Follow-ups', 'My pipeline', 'Training']);
    const pages = m.flatMap((t) => t.items.map((i) => i.label));
    for (const hidden of ['Billing & pricing', 'Analytics', 'Integrations', 'Agent settings', 'AI workforce', 'Social & content', 'Paid ads', 'Referrals']) expect(pages).not.toContain(hidden);
  });
  it('every page from the old five-tab menu still has a place, at the same address', () => {
    const hrefs = new Set(MENU.flatMap((t) => t.items.map((i) => i.href)));
    for (const old of ['/app/overview', '/app/overview/inbox', '/app/overview/calendar', '/app/outreach/calls', '/app/outreach/approve', '/app/outreach/follow-ups',
      '/app/outreach/channel/business_prospecting', '/app/outreach/find', '/app/outreach/pool', '/app/outreach/pipeline', '/app/outreach/pitches', '/app/onboarding',
      '/app/studio', '/app/projects', '/app/scaling-map', '/app/taskdesk', '/app/billing', '/app/outreach/channel/website_inquiries', '/app/outreach/channel/organic_marketing',
      '/app/outreach/channel/paid_advertising', '/app/outreach/channel/referrals', '/app/analytics', '/app/outreach/analytics', '/app/team', '/app/team/integrations',
      '/app/outreach/autonomy', '/app/outreach/channel/recruitment']) expect(hrefs, old).toContain(old);
    // Reps keep their selling and delivery pages.
    const rep = new Set(REP_MENU.flatMap((t) => t.items.map((i) => i.href)));
    for (const p of ['/app/outreach/calls', '/app/outreach/follow-ups', '/app/outreach/pipeline', '/app/outreach/pool', '/app/onboarding', '/app/projects', '/app/taskdesk']) expect(rep, p).toContain(p);
  });
  it('each address opens under the right area', () => {
    const m = menuFor(all, true, 'owner');
    const at = (p: string) => { const a = activeIn(m, p); return `${a.tab?.label} › ${a.link?.label}`; };
    expect(at('/app/outreach/call/abc')).toBe('Sales › Power Hour');
    expect(at('/app/outreach/client/abc')).toBe('Clients › Client profiles');
    expect(at('/app/team/integrations')).toBe('Management › Integrations');
    expect(at('/app/team/onboarding')).toBe('Workforce › People');
    expect(at('/app/outreach/channel/paid_advertising')).toBe('Management › Paid ads');
    expect(at('/app/home')).toBe('Home › Today');
  });
});

describeDb('first-login tours', () => {
  let h: Harness;
  let off: Harness;
  beforeAll(async () => {
    h = await harness({ OPS_FLAG_TOURS: 'on' });
    off = await harness({});
  });
  afterAll(async () => { await h?.close(); await off?.close(); });

  it('shows once per person, role and version; skip and finish are saved and audited', async () => {
    const owner = await h.user('owner@tour.test', 'owner');
    const first = (await owner.get('/api/me/tour')).body;
    expect(first).toMatchObject({ role: 'owner', version: 1, status: null, autoStart: true });
    const done = await owner.post('/api/me/tour', { version: 1, status: 'done' });
    expect(done.status).toBe(200);
    expect((await owner.get('/api/me/tour')).body).toMatchObject({ status: 'done', autoStart: false });
    // Replaying and skipping later is recorded too.
    expect((await owner.post('/api/me/tour', { version: 1, status: 'skipped' })).body.status).toBe('skipped');
    const audits = (await h.db.query(`select action from ops.audit_events where action like 'tour.%' order by occurred_at`)).rows.map((r: { action: string }) => r.action);
    expect(audits).toEqual(['tour.done', 'tour.skipped']);
    // A manager shares the owner tour; a rep has their own.
    const mgr = await h.user('mgr@tour.test', 'manager');
    expect((await mgr.get('/api/me/tour')).body).toMatchObject({ role: 'owner', status: null, autoStart: true });
    const rep = await h.user('rep@tour.test', 'staff');
    expect((await rep.get('/api/me/tour')).body).toMatchObject({ role: 'staff', status: null, autoStart: true });
    // The stored key names the role and version, beside the onboarding ticks.
    const ob = (await h.db.query(`select onboarding from ops.memberships where email=$1`, ['owner@tour.test'])).rows[0].onboarding;
    expect(ob.tour_owner_v1.status).toBe('skipped');
  });

  it('clients get the portal tour; bad input and an old version are refused', async () => {
    const owner = await h.user('owner2@tour.test', 'owner');
    const cid = (await owner.post('/api/clients', { name: 'Tour Synthetic Co' })).body.id;
    const client = await h.user('client@tour.test', 'client', { clientId: cid });
    expect((await client.get('/api/me/tour')).body).toMatchObject({ role: 'client', status: null, autoStart: true });
    expect((await client.post('/api/me/tour', { version: 1, status: 'done' })).status).toBe(200);
    expect((await client.get('/api/me/tour')).body.status).toBe('done');
    expect((await client.post('/api/me/tour', { version: 2, status: 'done' })).status).toBe(400);
    expect((await client.post('/api/me/tour', { version: 1, status: 'finished' })).status).toBe(400);
    expect((await client.post('/api/me/tour', { version: 1, status: 'done', extra: 1 })).status).toBe(400);
  });

  it('does not open by itself unless the owner switched tours on, but can be replayed', async () => {
    const owner = await off.user('owner@tour-off.test', 'owner');
    expect((await owner.get('/api/me/tour')).body).toMatchObject({ status: null, autoStart: false });
    expect((await owner.post('/api/me/tour', { version: 1, status: 'done' })).status).toBe(200);
  });
});
