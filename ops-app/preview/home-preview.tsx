// Interactive preview of the approved home design for owner review. It runs
// the real HomeShell, Dashboard and AI workspace components against an
// in-browser mock of the API filled with SYNTHETIC data (the names from the
// owner's reference). It is never part of the ops build or the live CRM.
//   ?hour=9    fixes the greeting time    ?shot   hides the preview label
//   ?state=empty|error|loading (or #empty, #error, #loading) shows those states
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DashboardLive, HomeShell } from '../src/ui/home';
import type { DashboardData } from '../src/ui/dashboard';

const q = new URLSearchParams(location.search);
const hour = q.get('hour');
if (hour) {
  const RealDate = Date;
  const fixed = new RealDate(); fixed.setHours(Number(hour), 12, 0, 0);
  const offset = fixed.getTime() - RealDate.now();
  // Shift the clock so greeting and "x minutes ago" read as at that hour.
  globalThis.Date = class extends RealDate {
    constructor(...a: unknown[]) { if (a.length) super(...(a as [number])); else super(RealDate.now() + offset); }
    static now() { return RealDate.now() + offset; }
  } as DateConstructor;
}
// In the hosted preview only #empty, #error and #loading pass through the URL.
const state = q.get('state') ?? (/^#(empty|error|loading)$/.test(location.hash) ? location.hash.slice(1) : null);
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const today = (h: number, m: number) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.toISOString(); };
const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

const AGENTS = [
  { id: '00000000-0000-4000-8000-000000000001', name: 'Sales Agent', status: 'active', role: 'sales', provider: 'fixture', model: null },
  { id: '00000000-0000-4000-8000-000000000002', name: 'Support Agent', status: 'active', role: 'support', provider: 'fixture', model: null },
  { id: '00000000-0000-4000-8000-000000000003', name: 'Operations Agent', status: 'drafting', role: 'operations', provider: 'fixture', model: null },
  { id: '00000000-0000-4000-8000-000000000004', name: 'Analytics Agent', status: 'paused', role: 'analytics', provider: 'fixture', model: null },
];
let goal = 20;
const dashboard = (): DashboardData => state === 'empty' ? {
  asOf: new Date().toISOString(), timezone: tz, mode: 'test',
  metrics: { activeClients: { value: 0, href: '/app/clients' }, newLeads: { value: 0, today: 0, href: '/app/outreach' }, callsDue: { value: goal, made: 0, goal, href: '/app/outreach' }, revenueMtd: { valueMinor: 0, currency: 'USD', livemode: false, changePct: null, href: '/app/billing' } },
  attention: [], workforce: [], activity: [], schedule: [], projects: [],
} : {
  asOf: new Date().toISOString(), timezone: tz, mode: 'live',
  metrics: {
    activeClients: { value: 12, href: '/app/clients' },
    newLeads: { value: 18, today: 6, href: '/app/outreach' },
    callsDue: { value: goal, made: 0, goal, href: '/app/outreach' },
    revenueMtd: { valueMinor: 2_480_000, currency: 'USD', livemode: true, changePct: 12.4, href: '/app/billing' },
  },
  attention: [
    { kind: 'approval', icon: 'document', title: 'Review proposal', subject: 'Brightside Wellness', href: '/app/overview#approvals' },
    { kind: 'approval', icon: 'layers', title: 'Approve diagnostic', subject: 'Rivermere Co.', href: '/app/overview#approvals' },
    { kind: 'onboarding', icon: 'calendar', title: 'Complete onboarding', subject: 'Atlas Logistics', href: '/app/onboarding' },
  ],
  workforce: AGENTS.map(({ id, name, status }) => ({ id, name, status })),
  activity: [
    { kind: 'agent_run', title: 'SEO audit completed', subject: null, at: at(5), href: '/app/team' },
    { kind: 'proposal', title: 'Proposal ready for review', subject: null, at: at(20), href: '/app/overview#approvals' },
    { kind: 'payment', title: 'Client payment received', subject: null, at: at(60), href: '/app/billing' },
    { kind: 'lead', title: 'New lead added', subject: null, at: at(120), href: '/app/outreach' },
  ],
  schedule: [
    { id: 's1', startsAt: today(10, 0), timezone: tz, title: 'Discovery call', clientName: 'Brightside Wellness', href: '/app/team#calendar' },
    { id: 's2', startsAt: today(13, 30), timezone: tz, title: 'Website review', clientName: 'Rivermere Co.', href: '/app/team#calendar' },
    { id: 's3', startsAt: today(15, 0), timezone: tz, title: 'Strategy session', clientName: 'Atlas Logistics', href: '/app/team#calendar' },
  ],
  projects: [
    { id: 'p1', name: 'Website development', clientName: 'Brightside Wellness', percent: 65, total: 20, done: 13, href: '/app/projects/p1' },
    { id: 'p2', name: 'Business strategy', clientName: 'Rivermere Co.', percent: 35, total: 20, done: 7, href: '/app/projects/p2' },
    { id: 'p3', name: 'Client onboarding', clientName: 'Atlas Logistics', percent: 85, total: 20, done: 17, href: '/app/projects/p3' },
  ],
};

// ── Mock API (in memory; resets on reload) ──────────────────────────────
type Msg = { id: string; author_kind: string; author_name: string; kind: string; body: string; provider: string | null; created_at: string; review: string | null };
const threads = new Map<string, { thread: any; participants: any[]; messages: Msg[] }>();
let n = 0;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const sys = (body: string): Msg => ({ id: `m${++n}`, author_kind: 'system', author_name: 'System', kind: 'system', body, provider: null, created_at: new Date().toISOString(), review: null });
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.href);
  const method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  const p = url.pathname;
  await new Promise((r) => setTimeout(r, state === 'loading' ? 600_000 : 120));
  if (state === 'error' && p === '/api/dashboard') return json({ error: 'The database is unavailable.' }, 503);
  if (p === '/api/dashboard') return json(dashboard());
  if (p === '/api/dashboard/settings' && method === 'PUT') { goal = body.dailyCallGoal; return json({ dailyCallGoal: goal }); }
  if (p === '/api/projects') return json(dashboard().projects.map((x) => ({ id: x.id, name: x.name, client_name: x.clientName })));
  if (p === '/api/ai/workspace') return json({
    agents: AGENTS.map((x) => ({ ...x, status: x.status === 'drafting' ? 'active' : x.status })), canDelegate: true, flags: { agentActions: false },
    orchestrator: { available: false, reason: 'Agent actions are switched off (OPS_FLAG_AGENT_ACTIONS).' },
    threads: [...threads.values()].map((t) => ({ ...t.thread, participants: t.participants, lastMessage: t.messages.length ? { body: t.messages.at(-1)!.body } : null })),
  });
  if (p === '/api/ai/threads' && method === 'POST') {
    const ags = AGENTS.filter((a) => (body.agentIds ?? []).includes(a.id));
    if (body.kind === 'direct') { const ex = [...threads.values()].find((t) => t.thread.kind === 'direct' && t.participants.some((x) => x.id === ags[0]?.id)); if (ex) return json({ id: ex.thread.id }); }
    const id = `t${++n}`;
    const title = body.kind === 'orchestrator' ? 'Orchestrator' : body.title || ags.map((a) => a.name).join(', ') || 'Conversation';
    threads.set(id, { thread: { id, kind: body.kind, title, projectId: body.projectId ?? null, projectName: null }, participants: [{ kind: 'membership', id: 'me', name: 'You' }, ...ags.map((a) => ({ kind: 'agent', id: a.id, name: a.name }))], messages: [] });
    return json({ id });
  }
  const tm = /^\/api\/ai\/threads\/([^/]+)(\/messages|\/delegate)?$/.exec(p);
  if (tm && threads.has(tm[1])) {
    const t = threads.get(tm[1])!;
    if (!tm[2]) return json({ ...t, canDelegate: true });
    if (tm[2] === '/messages') {
      t.messages.push({ id: `m${++n}`, author_kind: 'membership', author_name: 'You', kind: 'human', body: body.body, provider: null, created_at: new Date().toISOString(), review: null });
      t.messages.push(sys('No reply: agent actions are switched off (OPS_FLAG_AGENT_ACTIONS). This preview never calls a model.'));
      return json({ ok: true });
    }
    t.messages.push(sys('Delegation refused: agent actions are switched off (OPS_FLAG_AGENT_ACTIONS).'));
    return json({ error: 'Agent actions are switched off.' }, 409);
  }
  return json({ error: 'Not available in the preview.' }, 404);
};

// ── Page ────────────────────────────────────────────────────────────────
function Preview() {
  const [agent, setAgent] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    // Links go to CRM screens that are not part of this preview.
    const onClick = (e: MouseEvent) => {
      const a = (e.target as HTMLElement).closest('a');
      const href = a?.getAttribute('href');
      if (!a || !href || href.startsWith('#')) return;
      e.preventDefault();
      const ag = /[?&]agent=([^&]+)/.exec(href)?.[1];
      if (ag) { setAgent(null); requestAnimationFrame(() => setAgent(ag)); return; }
      setToast(`In the CRM this opens ${href}`);
      setTimeout(() => setToast(null), 2200);
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);
  return (
    <>
      <HomeShell key={agent ?? 'none'} user={{ displayName: 'Cristopher', email: 'owner@example.com', role: 'owner', mode: 'test' }}
        allowed={() => true} initialAgentId={agent} signOut={() => setToast('Sign out is disabled in the preview.')}>
        <DashboardLive firstName="Cristopher" />
      </HomeShell>
      {q.has('shot') ? null : <p style={{ position: 'fixed', left: 12, bottom: 'calc(10px + env(safe-area-inset-bottom))', margin: 0, padding: '5px 10px', borderRadius: 999, background: 'rgba(0,0,0,.72)', color: '#fff', font: '500 12px/1.2 -apple-system, system-ui, sans-serif', zIndex: 5 }}>Preview · synthetic data</p>}
      {toast ? <p role="status" style={{ position: 'fixed', left: '50%', transform: 'translateX(-50%)', bottom: 'calc(44px + env(safe-area-inset-bottom))', margin: 0, padding: '10px 14px', borderRadius: 12, background: '#111', color: '#fff', font: '500 14px/1.3 -apple-system, system-ui, sans-serif', zIndex: 50, maxWidth: '90vw' }}>{toast}</p> : null}
    </>
  );
}
createRoot(document.getElementById('root')!).render(<StrictMode><Preview /></StrictMode>);
