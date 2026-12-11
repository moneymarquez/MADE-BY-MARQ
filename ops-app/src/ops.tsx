import { StrictMode, useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/fraunces/opsz.css';
import '@fontsource-variable/inter/index.css';
import './styles.css';
import './ui/ops.css';
import { AccountSetup, ResetPassword, SignIn } from './signin';
import { AuthBrand } from './ui/brand';
import { groupOf } from './ui/nav';
import { BottomBar, ModePill, SideNav, Wordmark } from './ui/shell';
import { Icon } from './ui/icons';
import {
  ApiError, Badge, Dialog, Empty, Failure, Table, Field, Loading, View, day, get, label, money, navigate, onSignedOut, onStepUp, patch, post, useAction, useAsk, useHashTarget, usePathRoute, useResource, when,
  type ApiFailure,
} from './lib';
import { DashboardLive, HomeShell, firstNameOf } from './ui/home';
import { AgentsPanel, CommercialPanel, MeetingsPanel, PlanRevision, ProjectWork, ServicePanel, StartProject } from './panels';
import { ConsentCard, ContactsCard, EditCompany, EngagementDetails, FollowUpsCard, NewCompany, OutboundPanel } from './record';
import { WhatsAppPanel, WhatsAppTemplates } from './whatsapp';
import { QualificationSettings } from './qualification';
import { DiagnosticNote, DiagnosticPanel } from './diagnostic';
import { QuestionModules } from './adaptive';
import { ProjectWorkflowRuns, RunWorkflowCard, TaskDesk, TaskDeskRunDialog, type LinkedTask } from './taskdesk';
import { ProjectProgress } from './progress';

import { PersonPage } from './person';

import { Billing } from './billing';

import { ScalingMap } from './scalingmap';
import { LIE_TABS, LieOrigin, LieTab, isLieTab } from './lie';

// Internal operations app. Seven sections; the nav and every screen are
// filtered by role here for clarity, and enforced again by the server on
// every request (a direct link to a forbidden screen shows "denied").

type Role = 'owner' | 'manager' | 'staff' | 'client';
interface Me {
  email: string;
  aal: string;
  membership: { id: string; role: Role; status: string; displayName: string | null; clientId: string | null } | null;
  organization: { name: string; slug: string } | null;
  steppedUpUntil: string | null;
  flags: Record<string, boolean>;
  providerMode: string;
}

const SECTIONS: Array<{ key: string; label: string; roles: Role[] }> = [
  { key: 'overview', label: 'Overview', roles: ['owner', 'manager', 'staff'] },
  { key: 'scaling-map', label: 'Scaling Map', roles: ['owner', 'manager', 'staff'] },
  { key: 'outreach', label: 'Outreach', roles: ['owner', 'manager', 'staff'] },
  { key: 'onboarding', label: 'Onboarding', roles: ['owner', 'manager', 'staff'] },
  { key: 'projects', label: 'Projects', roles: ['owner', 'manager', 'staff'] },
  { key: 'taskdesk', label: 'Task Desk', roles: ['owner', 'manager', 'staff'] },
  { key: 'team', label: 'Team', roles: ['owner', 'manager', 'staff'] },
  { key: 'billing', label: 'Billing', roles: ['owner', 'manager'] },
  { key: 'analytics', label: 'Analytics', roles: ['owner', 'manager'] },
];

const STAGES = ['lead', 'questionnaire', 'meeting', 'proposal', 'agreement', 'payment', 'onboarding', 'scaling_project', 'execution', 'owner_approval', 'delivery', 'ongoing_service'];

// ── Root: session, claim links and sign-in ──────────────────────────────
// Routes: /login (sign-in, and account setup from an invitation link at
// /login#/claim/<token>), /reset-password, and the signed-in shell at
// /app/<section>. The server gates /app/* before sending the page; this
// component handles the same cases for in-app navigation.

const LEGACY = /^#\/(overview|crm|onboarding|projects|team|analytics)(\/.*)?$/;
const safeNext = (n: string | null) => (n && /^\/app(\/[A-Za-z0-9/_-]*)?$/.test(n) ? n : '/app/overview');
const toApp = (r: string) => `/app${r.replace(/^\/crm(?=\/|$)/, '/outreach')}`;

function App() {
  const path = usePathRoute();
  const [me, setMe] = useState<Me | null | 'loading' | { failure: ApiFailure }>('loading');
  const refresh = useCallback(() => {
    get<Me>('/api/me').then(setMe, (e: unknown) => {
      if (e instanceof ApiError && e.failure.kind === 'unauthenticated') setMe(null);
      else setMe({ failure: e instanceof ApiError ? e.failure : { kind: 'unavailable', message: 'Could not reach the server.' } });
    });
  }, []);
  useEffect(refresh, [refresh]);
  useEffect(() => onSignedOut(() => setMe(null)), []);

  // Old #/section links keep working: they move to the /app/ paths.
  const legacy = LEGACY.test(window.location.hash) ? window.location.hash : null;
  useEffect(() => { if (legacy) navigate(toApp(legacy.slice(1)), true); }, [legacy]);
  const claim = /^#\/claim\/([A-Za-z0-9_-]{20,100})$/.exec(window.location.hash)?.[1];
  const next = safeNext(new URLSearchParams(window.location.search).get('next'));
  const go = useCallback((r: string) => navigate(toApp(r)), []);
  const signedIn = me !== 'loading' && me !== null && !('failure' in me);
  const internalActive = signedIn && (me as Me).membership?.status === 'active' && (me as Me).membership?.role !== 'client';

  // Where the URL should be for the current session state.
  useEffect(() => {
    if (me === 'loading' || (me && 'failure' in me) || claim || legacy || path === '/reset-password') return;
    if (!me && path.startsWith('/app')) navigate(`/login?next=${encodeURIComponent(path)}`, true);
    else if (!me && path !== '/login') navigate('/login', true);
    else if (internalActive && path === '/login') navigate(next, true);
    else if (internalActive && !/^\/app\/./.test(path)) navigate('/app/overview', true);
  }, [me, path, claim, legacy, internalActive, next]);

  if (path === '/reset-password') return <ResetPassword />;
  if (me === 'loading' || legacy) return <main id="main" className="center"><Loading label="Checking your session" /></main>;
  if (me && 'failure' in me) return <main id="main" className="center"><Failure failure={me.failure} retry={refresh} /><button type="button" onClick={refresh}>Try again</button></main>;
  if (!me) {
    if (claim) return <AccountSetup token={claim} onDone={refresh} />;
    return <SignIn onDone={refresh} />;
  }
  if (claim) return <Claim token={claim} onDone={() => { navigate('/app/overview', true); refresh(); }} />;
  if (!me.membership) return <Gate title="No team access yet" me={me}>Ask the owner for an invitation link, then open it while signed in as <strong>{me.email}</strong>.</Gate>;
  if (me.membership.role === 'client') {
    window.location.replace('/portal.html');
    return <main id="main" className="center"><Loading label="Opening your client portal" /></main>;
  }
  if (me.membership.status === 'review_requested') return <Gate title="Waiting for owner review" me={me}>Your account is set up. The owner will review and activate your access.</Gate>;
  if (me.membership.status !== 'active') return <Gate title="Access unavailable" me={me}>Your access is {label(me.membership.status)}. Contact the owner.</Gate>;
  if (!/^\/app\/./.test(path)) return <main id="main" className="center"><Loading label="Opening the Overview" /></main>;
  if (path === '/app/home' || path.startsWith('/app/home/')) return <Home me={me} />;
  return <Shell me={me} route={path.slice('/app'.length)} go={go} refresh={refresh} />;
}

// The owner-approved home design, mounted on its own route for review; the
// rest of the CRM keeps the current shell until the owner approves it.
function Home({ me }: { me: Me }) {
  const role = me.membership!.role;
  const allowed = (key: string) => SECTIONS.some((s) => s.key === key && s.roles.includes(role));
  const user = { displayName: me.membership!.displayName ?? null, email: me.email, role, mode: me.providerMode };
  const agent = new URLSearchParams(window.location.search).get('agent');
  return (
    <HomeShell user={user} allowed={allowed} initialAgentId={agent && /^[0-9a-f-]{36}$/i.test(agent) ? agent : null}
      signOut={() => void post('/api/auth/logout').finally(() => window.location.assign('/login'))}>
      <DashboardLive firstName={firstNameOf(user)} />
    </HomeShell>
  );
}

function Gate({ title, me, children }: { title: string; me: Me; children: ReactNode }) {
  return (
    <main id="main" className="center narrow">
      <h1>{title}</h1>
      <p>{children}</p>
      <SignOut /> <span className="muted small">Signed in as {me.email}</span>
    </main>
  );
}

function SignOut({ className = 'secondary' }: { className?: string }) {
  return (
    <button type="button" className={className} onClick={() => post('/api/auth/logout').finally(() => window.location.assign('/login'))}>
      {className.includes('signout') ? <Icon name="signout" /> : null}<span className="t">Sign out</span>
    </button>
  );
}

function Claim({ token, onDone }: { token: string; onDone: () => void }) {
  const a = useAction();
  return (
    <main id="main" className="center narrow">
      <p className="brand">Made by Marq · Partner Login</p>
      <h1>Accept invitation</h1>
      <p>This link joins your signed-in account to the team. It works once and expires.</p>
      <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { await post('/api/team/claim', { token }); onDone(); })}>Accept invitation</button>
      {a.node}
    </main>
  );
}

// ── Shell: navigation, step-up dialog, sections ─────────────────────────
function Shell({ me, route, go, refresh }: { me: Me; route: string; go: (r: string) => void; refresh: () => void }) {
  const role = me.membership!.role;
  const [, section = 'overview', ...rest] = route.split('/');
  const current = SECTIONS.find((s) => s.key === section);
  const [menuOpen, setMenuOpen] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const returnFocus = useRef(false);
  useEffect(() => { heading.current?.focus(); returnFocus.current = false; setMenuOpen(false); }, [section]);
  // The phone "More" sheet is modal: the page behind it is inert and does not scroll, focus moves into
  // the sheet, Escape or More closes it and focus goes back to More, and widening past phone size closes it.
  useEffect(() => {
    if (!menuOpen) {
      if (returnFocus.current) moreButton.current?.focus();
      returnFocus.current = false;
      return;
    }
    returnFocus.current = true;
    const main = mainRef.current;
    main?.setAttribute('inert', '');
    document.body.classList.add('sheet-open');
    document.querySelector<HTMLElement>('#side nav a')?.focus();
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false); };
    const wide = window.matchMedia('(min-width: 700px)');
    const onWide = () => { if (wide.matches) { returnFocus.current = false; setMenuOpen(false); } };
    window.addEventListener('keydown', close);
    wide.addEventListener('change', onWide);
    return () => {
      main?.removeAttribute('inert');
      document.body.classList.remove('sheet-open');
      window.removeEventListener('keydown', close);
      wide.removeEventListener('change', onWide);
    };
  }, [menuOpen]);

  const allowed = (key: string) => SECTIONS.some((s) => s.key === key && s.roles.includes(role));
  const who = me.membership!.displayName ?? me.email;
  const group = current ? groupOf(current.key) : null;

  return (
    <div className={menuOpen ? 'app-shell more-open' : 'app-shell'}>
      <a className="skip" href="#main">Skip to content</a>
      <SideNav allowed={allowed} current={section} open={menuOpen} who={who} role={role} mode={me.providerMode} signOut={<SignOut className="secondary sm signout" />} />
      <main id="main" className="main" tabIndex={-1} ref={mainRef}>
        <div className="mtop"><Wordmark /><span className="row"><ModePill mode={me.providerMode} /><SignOut className="secondary sm" /></span></div>
        <div className="top">
          <div>{group ? <p className="eyebrow">{group}</p> : null}<h1 ref={heading} tabIndex={-1}>{current?.label ?? 'Not found'}</h1></div>
        </div>
        {!current ? <Failure failure={{ kind: 'not_found', message: 'That page does not exist.' }} />
          : !current.roles.includes(role) ? <Failure failure={{ kind: 'denied', message: 'This section is for the owner and managers.' }} />
            : <Section name={section} rest={rest} me={me} go={go} refresh={refresh} />}
      </main>
      <BottomBar allowed={allowed} current={section} moreOpen={menuOpen} onMore={() => setMenuOpen((x) => !x)} moreRef={moreButton} />
      <StepUp email={me.email} />
    </div>
  );
}

function StepUp({ email }: { email: string }) {
  const [open, setOpen] = useState(false);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const a = useAction();
  useEffect(() => {
    onStepUp(() => new Promise<boolean>((resolve) => { resolver.current = resolve; setPassword(''); setCode(''); a.setMsg(null); setOpen(true); }));
    return () => onStepUp(null);
  }, [a]);
  const finish = (ok: boolean) => { setOpen(false); resolver.current?.(ok); resolver.current = null; };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => {
      const r = await post<{ pending: string; factors: Array<{ id: string }> }>('/api/auth/login', { email, password });
      await post('/api/auth/mfa/verify', { pending: r.pending, factorId: r.factors[0]?.id, code, purpose: 'step_up' });
      finish(true);
    });
  };
  return (
    <Dialog open={open} title="Confirm it’s you" onClose={() => finish(false)}>
      <p>This change needs a fresh confirmation (valid for a few minutes).</p>
      <form onSubmit={submit} className="stack">
        <Field label="Password"><input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        <Field label="Authenticator code"><input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></Field>
        <div className="row">
          <button type="submit" disabled={a.busy}>Confirm</button>
          <button type="button" className="secondary" onClick={() => finish(false)}>Cancel</button>
        </div>
      </form>
      {a.node}
    </Dialog>
  );
}

function Section({ name, rest, me, go, refresh }: { name: string; rest: string[]; me: Me; go: (r: string) => void; refresh: () => void }) {
  switch (name) {
    case 'overview': return <Overview me={me} />;
    case 'scaling-map': return <ScalingMap rest={rest} />;
    case 'outreach': return rest[0] === 'client' && rest[1] ? <ClientDetail id={rest[1]} me={me} go={go} /> : <Crm tab={rest[0] ?? 'pipeline'} me={me} go={go} />;
    case 'onboarding': return <Onboarding />;
    case 'projects': return rest[0] ? <ProjectDetail id={rest[0]} me={me} /> : <Projects go={go} role={me.membership!.role} />;
    case 'taskdesk': return <TaskDesk rest={rest} who={{ role: me.membership!.role as 'owner' | 'manager' | 'staff', membershipId: me.membership!.id }} />;
    case 'team': return rest[0] === 'person' && rest[1] ? <PersonPage key={rest[1]} id={rest[1]} /> : <Team me={me} refresh={refresh} />;
    case 'billing': return <Billing />;
    case 'analytics': return <Analytics owner={me.membership!.role === 'owner'} />;
    default: return null;
  }
}


// ── Overview ────────────────────────────────────────────────────────────
function Overview({ me }: { me: Me }) {
  const [r, reload] = useResource<any>('/api/overview');
  const owner = me.membership!.role === 'owner';
  const [cp] = useResource<any>(owner ? '/api/diagnostics/checkpoint' : null);
  return (
    <View r={r} retry={reload}>
      {(d) => (
        <div className="grid">
          {owner && cp.state === 'ready' && cp.data.reached ? <D29Notice cp={cp.data} /> : null}
          {me.membership!.role !== 'staff' ? (
            <section className="card wide" aria-labelledby="ov-appr">
              <h2 id="ov-appr">Waiting for approval</h2>
              <Approvals rows={d.approvals} owner={me.membership!.role === 'owner'} onDone={reload} />
            </section>
          ) : null}
          {d.outbound ? (
            <section className="card" aria-labelledby="ov-out">
              <h2 id="ov-out">Outbound messages</h2>
              <p>{d.outbound.drafts === 0 ? 'No drafts waiting for approval.' : `${d.outbound.drafts} ${d.outbound.drafts === 1 ? 'draft' : 'drafts'} waiting for approval`}{d.outbound.outreach ? `, ${d.outbound.outreach} of them outreach (the owner approves outreach).` : d.outbound.drafts ? '.' : ''}</p>
              {!me.flags.email ? <p className="muted small">Email sending is off, so approved messages are not sent.</p> : null}
              <p className="muted small">Open a company to review its drafts under Outbound.</p>
            </section>
          ) : null}
          <section className="card" aria-labelledby="ov-tasks">
            <h2 id="ov-tasks">My tasks</h2>
            <Table empty="No open tasks assigned to you." rows={d.myTasks} cols={[['Task', (t) => <a href={`/app/projects/${t.project_id}`}>{t.title}</a>], ['Company', (t) => t.client_name], ['Status', (t) => <Badge v={t.status} />], ['Due', (t) => day(t.due_at)]]} />
          </section>
          <section className="card" aria-labelledby="ov-fu">
            <h2 id="ov-fu">Follow-ups</h2>
            <Table empty="No follow-ups due." rows={d.followUps} cols={[['Follow-up', (f) => f.title], ['Company', (f) => <a href={`/app/outreach/client/${f.client_id}`}>{f.client_name}</a>], ['Due', (f) => day(f.due_at)]]} />
          </section>
          <section className="card" aria-labelledby="ov-meet">
            <h2 id="ov-meet">Upcoming meetings</h2>
            {d.busyDays?.length ? (
              <div className="note warn" role="note" aria-label="Busy days">
                <strong>Busy {d.busyDays.length === 1 ? 'day' : 'days'} ahead</strong>
                <ul>{d.busyDays.map((b: any) => <li key={`${b.organizerMembershipId}-${b.day}`}>{day(`${b.day}T12:00:00`)}: {b.calls} calls for {b.organizer}</li>)}</ul>
              </div>
            ) : null}
            <Table empty="No meetings scheduled." rows={d.meetings} cols={[['When', (m) => when(m.starts_at, m.timezone)], ['Company', (m) => m.client_name], ['Status', (m) => <Badge v={m.status} />]]} />
          </section>
          {d.blocked.length ? (
            <section className="card" aria-labelledby="ov-blk">
              <h2 id="ov-blk">Needs attention</h2>
              <Table empty="" rows={d.blocked} cols={[['Company', (e) => <a href={`/app/outreach/client/${e.client_id}`}>{e.client_name}</a>], ['Stage', (e) => label(e.stage)], ['Next action', (e) => e.next_action ?? '—'], ['Due', (e) => day(e.next_action_due)]]} />
            </section>
          ) : null}
          <section className="card" aria-labelledby="ov-conn">
            <h2 id="ov-conn">Connections</h2>
            <ul className="kv">
              {Object.entries(d.connectors).filter(([k]) => k !== 'degraded').map(([k, v]) => <li key={k}><span>{label(k)}</span><Badge v={String(v)} /></li>)}
            </ul>
            {d.connectors.degraded ? <p className="note err" role="alert">Some background work failed or needs reconciliation. Check Analytics → Operations.</p> : null}
          </section>
        </div>
      )}
    </View>
  );
}

/** D-29: diagnostics stay advisory. Once five real diagnostics are approved
 *  the owner is asked to review the evidence and decide. A notice only: the
 *  policy is never changed from here or automatically. */
function D29Notice({ cp }: { cp: any }) {
  return (
    <section className="card wide" aria-labelledby="ov-d29">
      <h2 id="ov-d29">Decision to review (D-29)</h2>
      <p className="note" role="note">Five diagnostics done: review the evidence and decide whether diagnostics should be required (D-29). <a href="#ov-d29-evidence">Review the evidence</a></p>
      <p className="small muted">{cp.count} approved diagnostics for real companies (practice companies are not counted). Diagnostics stay advisory until you decide otherwise; nothing changes on its own.</p>
      <div id="ov-d29-evidence" tabIndex={-1}>
        <h3>Evidence</h3>
        <Table empty="" rows={cp.evidence} cols={[
          ['Company', (x) => x.client],
          ['Approved', (x) => (x.approvedAt ? day(x.approvedAt) : '—')],
          ['Findings', (x) => x.findings],
          ['Proposal followed', (x) => (x.proposalFollowed ? 'Yes' : 'No')],
          ['Project followed', (x) => (x.projectFollowed ? 'Yes' : 'No')],
        ]} />
      </div>
    </section>
  );
}

function Approvals({ rows, owner, onDone }: { rows: any[]; owner: boolean; onDone: () => void }) {
  const a = useAction();
  const q = useAsk();
  if (!rows.length) return <Empty title="Nothing is waiting for a decision." why="Proposals, agreement sends, plans and releases that need the owner’s approval show up here." />;
  const decide = (x: any, approve: boolean) => void (async () => {
    let reason: string | null = null;
    if (!approve) {
      const v = await q.ask({ title: `Reject: ${label(x.kind)}`, fields: [{ name: 'reason', label: 'Reason (recorded with the decision)', type: 'textarea', required: true }], confirmLabel: 'Reject', danger: true });
      if (!v) return;
      reason = String(v.reason);
    }
    await a.run(async () => {
      const body = { approve, subjectHash: x.subject_hash, reason };
      let r: { status?: string; reason?: string | null };
      try {
        r = await post(`/api/approvals/${x.id}/decide`, body);
      } catch (err) {
        // DEV-132: a proposal line whose price the catalog no longer approves
        // needs the owner's explicit confirmation of that line.
        const f = err instanceof ApiError ? err.failure : null;
        if (!(f && f.kind === 'conflict' && f.code === 'unapproved_price')) throw err;
        const lines = ((f.details as { lines?: Array<{ key: string; reason: string | null }> } | undefined)?.lines ?? []);
        const v = await q.ask({
          title: 'Confirm unapproved prices',
          body: 'These proposal lines carry a price the service catalog no longer approves. Approve only if you confirm each price for this proposal; your confirmation is recorded.',
          fields: lines.map((l, i) => ({ name: `l${i}`, label: `Confirm the price on ${l.key}${l.reason ? ` (${l.reason})` : ''}`, type: 'checkbox' as const })),
          confirmLabel: 'Approve with these prices',
        });
        if (!v || lines.some((_, i) => !v[`l${i}`])) throw new ApiError({ kind: 'conflict', message: 'Not approved: every flagged price must be confirmed.' });
        r = await post(`/api/approvals/${x.id}/decide`, { ...body, confirmPriceLines: lines.map((l) => l.key) });
      }
      onDone();
      return r;
    }, (r) => r?.status === 'invalidated' ? { ok: false, text: `Not applied: ${r.reason ?? 'the request changed since it was made'}.` } : approve ? 'Approved.' : 'Rejected.');
  })();
  return (
    <>
      <Table empty="" rows={rows} cols={[
        ['Request', (x) => label(x.kind)],
        ['Requested by', (x) => x.requested_by_name],
        ['Since', (x) => when(x.requested_at)],
        ['Decision', (x) => owner ? (
          <div className="row">
            <button type="button" disabled={a.busy} onClick={() => decide(x, true)}>Approve</button>
            <button type="button" className="secondary" disabled={a.busy} onClick={() => decide(x, false)}>Reject</button>
          </div>
        ) : <span className="muted">Owner decides</span>],
      ]} />
      {a.node}
      {q.node}
    </>
  );
}

// ── Outreach: pipeline, lead inbox, companies ──────────────────────────────────────────────────────
function Crm({ tab, me, go }: { tab: string; me: Me; go: (r: string) => void }) {
  const tabs: Array<[string, string]> = [['pipeline', 'Pipeline'], ['leads', 'Lead inbox'], ['companies', 'Companies'], ...LIE_TABS];
  const visible = me.membership!.role === 'staff' ? tabs.filter(([k]) => k !== 'leads') : tabs;
  return (
    <>
      <div className="tabs" role="navigation" aria-label="Outreach views">
        {visible.map(([k, l]) => <a key={k} href={`/app/outreach/${k}`} aria-current={tab === k ? 'page' : undefined}>{l}</a>)}
      </div>
      {isLieTab(tab) ? <LieTab tab={tab} role={me.membership!.role} /> : tab === 'leads' ? <><Leads go={go} role={me.membership!.role} />{me.membership!.role === 'owner' ? <><WhatsAppTemplates /><QualificationSettings /><LegacyImport /></> : null}</> : tab === 'companies' ? <Companies /> : <Pipeline />}
    </>
  );
}

function Pipeline() {
  const [stage, setStage] = useState('');
  const [r, reload] = useResource<any[]>(`/api/pipeline${stage ? `?stage=${stage}` : ''}`);
  return (
    <>
      <div className="row filters">
        <Field label="Stage">
          <select value={stage} onChange={(e) => setStage(e.target.value)}>
            <option value="">All open</option>
            {STAGES.map((s) => <option key={s} value={s}>{label(s)}</option>)}
          </select>
        </Field>
      </div>
      <View r={r} retry={reload}>
        {(rows) => <Table empty="No open engagements match." rows={rows} cols={[
          ['Company', (e) => <a href={`/app/outreach/client/${e.client_id}`}>{e.client_name}</a>],
          ['Engagement', (e) => e.title],
          ['Stage', (e) => <Badge v={e.stage} />],
          ['Next action', (e) => e.next_action ?? <span className="muted">none</span>],
          ['Due', (e) => day(e.next_action_due)],
          ['Owner', (e) => e.owner_name ?? '—'],
        ]} />}
      </View>
    </>
  );
}

const SOURCE_LABEL: Record<string, string> = { website_quiz: 'Website quiz', website_audit: 'Website audit', website_booking: 'Website booking' };

function Leads({ go, role }: { go: (r: string) => void; role: string }) {
  const [r, reload] = useResource<any[]>('/api/leads');
  const a = useAction();
  const q = useAsk();
  const [chat, setChat] = useState<{ id: string; name: string } | null>(null);
  const canMessage = role === 'owner' || role === 'manager';
  const waButton = (l: any) => canMessage && l.contact_phone
    ? <button type="button" className="secondary" aria-pressed={chat?.id === l.id} onClick={() => setChat(chat?.id === l.id ? null : { id: l.id, name: l.business_name })}>WhatsApp</button>
    : null;
  const [f, setF] = useState({ businessName: '', contactName: '', contactEmail: '', channel: 'referral' });
  const add = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => {
      const res = await post('/api/leads', { businessName: f.businessName, contactName: f.contactName || null, contactEmail: f.contactEmail || null, attribution: { channel: f.channel } });
      setF({ ...f, businessName: '', contactName: '', contactEmail: '' });
      reload();
      return res;
    }, 'Lead added.');
  };
  return (
    <div className="grid">
      <section className="card wide" aria-labelledby="ld-in">
        <h2 id="ld-in">Inbox</h2>
        <View r={r} retry={reload}>
          {(rows) => <Table empty="No leads yet." emptyState={<Empty title="No leads yet." why="Leads arrive from the website’s intake form, or you can add one below." />} rows={rows} cols={[
            ['Business', (l) => l.quiz_bottleneck ? <>{l.business_name}<br /><span className="muted">Quiz: {l.quiz_bottleneck}</span></> : l.business_name],
            ['Contact', (l) => l.contact_name ?? l.contact_email ?? '—'],
            ['Source', (l) => SOURCE_LABEL[l.first_source ?? l.source] ?? l.first_source ?? l.source],
            ['Status', (l) => <><Badge v={l.status} />{l.suppressed ? <> <Badge v="suppressed" /></> : null}{l.whatsapp_consent ? <> <span className="badge" title="Ticked the WhatsApp consent box">WhatsApp OK</span></> : null}</>],
            ['Received', (l) => day(l.received_at)],
            ['Action', (l) => l.status === 'new' || l.status === 'reviewing' ? (
              <div className="row">
                <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { const c = await post(`/api/leads/${l.id}/convert`, {}); go(`/outreach/client/${c.clientId}`); })}>Convert</button>
                <button type="button" className="secondary" disabled={a.busy} onClick={() => void (async () => { const v = await q.ask({ title: 'Disqualify lead', fields: [{ name: 'reason', label: 'Why disqualify?', type: 'textarea', required: true }], confirmLabel: 'Disqualify', danger: true }); if (v) await a.run(async () => { await post(`/api/leads/${l.id}/disqualify`, { reason: v.reason }); reload(); }, 'Lead disqualified.'); })()}>Disqualify</button>
                {waButton(l)}
              </div>
            ) : l.client_id ? <div className="row"><a href={`/app/outreach/client/${l.client_id}`}>Open company</a>{waButton(l)}</div> : waButton(l) ?? '—'],
          ]} />}
        </View>
        {a.node}
        {q.node}
      </section>
      {chat ? <WhatsAppPanel key={chat.id} leadId={chat.id} name={chat.name} owner={role === 'owner'} onClose={() => setChat(null)} /> : null}
      <section className="card" aria-labelledby="ld-new">
        <h2 id="ld-new">Add a lead</h2>
        <form onSubmit={add} className="stack">
          <Field label="Business name"><input required value={f.businessName} onChange={(e) => setF({ ...f, businessName: e.target.value })} /></Field>
          <Field label="Contact name"><input value={f.contactName} onChange={(e) => setF({ ...f, contactName: e.target.value })} /></Field>
          <Field label="Contact email"><input type="email" value={f.contactEmail} onChange={(e) => setF({ ...f, contactEmail: e.target.value })} /></Field>
          <Field label="Source"><select value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}>{['referral', 'website', 'social', 'event', 'outbound', 'other'].map((c) => <option key={c}>{c}</option>)}</select></Field>
          <button type="submit" disabled={a.busy}>Add lead</button>
        </form>
      </section>
    </div>
  );
}

/** Owner-only additive import of the website's existing leads: dry run →
 *  review the manifest → apply (step-up) → optional rollback (step-up). */
function LegacyImport() {
  const a = useAction();
  const [batch, setBatch] = useState<{ batchId: string; status: string; manifest: any } | null>(null);
  const dry = () => void a.run(async () => { setBatch(await post('/api/imports/dry-run', { source: 'website_legacy' })); }, 'Dry run ready. Review the counts before applying.');
  const apply = () => batch && void a.run(async () => { await post(`/api/imports/${batch.batchId}/apply`, {}); setBatch({ ...batch, status: 'applied' }); }, 'Imported. The leads are in the inbox.');
  const undo = () => batch && void a.run(async () => { await post(`/api/imports/${batch.batchId}/rollback`, {}); setBatch({ ...batch, status: 'rejected' }); }, 'Import rolled back.');
  const m = batch?.manifest;
  return (
    <section className="card" aria-labelledby="ld-imp">
      <h2 id="ld-imp">Import website leads</h2>
      <p className="muted">Reads the website’s existing leads without changing them. Nothing is imported until you apply the dry run.</p>
      <div className="row">
        <button type="button" className="secondary" disabled={a.busy} onClick={dry}>Dry run</button>
        {batch && batch.status === 'dry_run' ? <button type="button" disabled={a.busy || !m?.accepted} onClick={apply}>Apply {m?.accepted ?? 0} leads</button> : null}
        {batch && batch.status === 'applied' ? <button type="button" className="secondary" disabled={a.busy} onClick={undo}>Roll back this import</button> : null}
      </div>
      {m ? (
        <dl className="facts">
          <dt>Rows read</dt><dd>{m.total}</dd>
          <dt>Accepted</dt><dd>{m.accepted}</dd>
          <dt>Rejected</dt><dd>{m.rejected?.length ?? 0}</dd>
          <dt>Already imported</dt><dd>{m.already_imported ?? 0}</dd>
          <dt>Duplicates in batch</dt><dd>{m.duplicates_within_batch}</dd>
          <dt>By website status</dt><dd>{Object.entries(m.by_legacy_status ?? {}).map(([k, v]) => `${k}: ${v}`).join(', ') || '—'}</dd>
          <dt>Batch status</dt><dd>{label(batch!.status)}</dd>
        </dl>
      ) : null}
      {a.node}
    </section>
  );
}

function Companies() {
  const [q, setQ] = useState('');
  const [r, reload] = useResource<any[]>(`/api/clients${q ? `?q=${encodeURIComponent(q)}` : ''}`);
  return (
    <>
      <div className="row filters"><Field label="Search companies"><input type="search" value={q} onChange={(e) => setQ(e.target.value)} /></Field><NewCompany /></div>
      <View r={r} retry={reload}>
        {(rows) => <Table empty="No companies you can see." rows={rows} cols={[
          ['Company', (c) => <a href={`/app/outreach/client/${c.id}`}>{c.name}</a>],
          ['Status', (c) => <Badge v={c.status ?? 'prospect'} />],
          ['Stage', (c) => c.stage ? label(c.stage) : '—'],
          ['Owner', (c) => c.owner_name ?? '—'],
        ]} />}
      </View>
    </>
  );
}

function ClientDetail({ id, me, go }: { id: string; me: Me; go: (r: string) => void }) {
  const [r, reload] = useResource<any>(`/api/clients/${id}`);
  const [tl, reloadTl] = useResource<any[]>(`/api/clients/${id}/timeline`);
  const a = useAction();
  const [note, setNote] = useState('');
  const both = () => { reload(); reloadTl(); };
  const role = me.membership!.role as 'owner' | 'manager' | 'staff';
  return (
    <View r={r} retry={reload}>
      {(d) => (
        <div className="grid">
          <section className="card wide" aria-labelledby="cd-h">
            <h2 id="cd-h">{d.client.name}</h2>
            <p className="muted">{d.client.domain ?? 'No website on file'} · <Badge v={d.client.status} /> · owner {d.client.owner_name ?? 'unassigned'} · <a href={`/app/scaling-map/client/${id}`}>Scaling Map</a></p>
            <EditCompany client={d.client} role={role} onSaved={both} />
            {d.engagements.map((e: any) => <Engagement key={e.id} e={e} contacts={d.contacts} me={me} onChange={both} go={go} />)}
          </section>
          <LieOrigin clientId={id} />
          <DiagnosticPanel clientId={id} engagements={d.engagements} />
          <RunWorkflowCard clientId={id} />
          <ContactsCard clientId={id} contacts={d.contacts} engagements={d.engagements} onChange={both} />
          <FollowUpsCard clientId={id} rows={d.followUps} onChange={both} />
          <OutboundPanel clientId={id} contacts={d.contacts} role={role} flags={me.flags} />
          <ConsentCard contacts={d.contacts} consents={d.consents} role={role} onChange={both} />
          <section className="card" aria-labelledby="cd-t">
            <h2 id="cd-t">History</h2>
            <form className="stack" onSubmit={(e) => { e.preventDefault(); void a.run(async () => { await post(`/api/clients/${id}/notes`, { body: note }); setNote(''); both(); }, 'Note added.'); }}>
              <Field label="Add a note"><textarea required rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
              <button type="submit" disabled={a.busy}>Save note</button>
            </form>
            {a.node}
            <View r={tl} retry={reloadTl}>
              {(rows) => rows.length ? (
                <ol className="timeline">{rows.map((t, i) => <li key={i}><span className="muted small">{when(t.at)} · {label(t.kind)}</span><br />{t.summary}</li>)}</ol>
              ) : <Empty title="No history yet." />}
            </View>
          </section>
        </div>
      )}
    </View>
  );
}

function Engagement({ e, contacts, me, onChange, go }: { e: any; contacts: any[]; me: Me; onChange: () => void; go: (r: string) => void }) {
  const open = e.status === 'open' || e.status === 'paused';
  const [b, reloadB] = useResource<{ next: string | null; reasons: string[] }>(open ? `/api/engagements/${e.id}/blockers?v=${e.version}` : null);
  const a = useAction();
  const q = useAsk();
  const next = b.state === 'ready' ? b.data.next : null;
  const move = (to: string, extra: Record<string, unknown> = {}) => void a.run(async () => {
    await post(`/api/engagements/${e.id}/transition`, { to, expectedVersion: e.version, idempotencyKey: `ui-${crypto.randomUUID()}`, ...extra });
    onChange(); reloadB();
  }, `Moved to ${label(to)}.`);
  const primary = contacts.find((c) => c.id === e.primary_contact_id);
  return (
    <article className="engagement" aria-label={`Engagement ${e.title}`}>
      <h3>{e.title} <Badge v={e.stage} /> {e.status !== 'open' ? <Badge v={e.status} /> : null}</h3>
      <ol className="stages" aria-label="Lifecycle">{STAGES.map((s) => <li key={s} className={s === e.stage ? 'now' : STAGES.indexOf(s) < STAGES.indexOf(e.stage) ? 'done' : ''}>{label(s)}</li>)}</ol>
      <p className="small">Primary contact: {primary ? `${primary.full_name} (${primary.email ?? 'no email'})` : 'none'}</p>
      {open ? <EngagementDetails e={e} contacts={contacts} role={me.membership!.role as 'owner' | 'manager' | 'staff'} onChange={() => { onChange(); reloadB(); }} /> : null}
      {open && next ? (
        b.state === 'ready' && b.data.reasons.length ? (
          <div className="note warn"><strong>Next: {label(next)} — blocked</strong><ul>{b.data.reasons.map((x) => <li key={x}>{x}</li>)}</ul></div>
        ) : <button type="button" disabled={a.busy} onClick={() => move(next)}>Move to {label(next)}</button>
      ) : null}
      {open && e.stage === 'questionnaire' && me.membership!.role !== 'staff' ? (
        <button type="button" className="secondary" disabled={a.busy} onClick={() => void (async () => { const v = await q.ask({ title: 'Skip the questionnaire', fields: [{ name: 'reason', label: 'Reason (recorded)', type: 'textarea', required: true }], confirmLabel: 'Skip and move on' }); if (v) move('meeting', { override: true, reason: String(v.reason) }); })()}>Skip questionnaire (override)</button>
      ) : null}
      {open && e.stage === 'questionnaire' && primary ? (
        <button type="button" className="secondary" disabled={a.busy} onClick={() => void (async () => { const l = await a.run(() => post(`/api/engagements/${e.id}/questionnaire-links`, { contactId: primary.id })); if (!l) return; onChange(); await q.ask({ title: 'Questionnaire link', body: <><p>Copy this link now; it is shown only once. A send draft was also created, and it is sent only after someone approves it.</p><label className="field"><span className="field-label">Link</span><input readOnly value={`${window.location.origin}${l.url}`} onFocus={(ev) => ev.currentTarget.select()} /></label></>, confirmLabel: 'Done' }); })()}>Create questionnaire link</button>
      ) : null}
      {a.node}
      {q.node}
      {e.status === 'open' || e.status === 'paused' || e.status === 'won' ? (
        <>
          <MeetingsPanel e={e} clientId={e.client_id} contacts={contacts} onChange={onChange} />
          {STAGES.indexOf(e.stage) <= STAGES.indexOf('proposal') ? <DiagnosticNote engagementId={e.id} /> : null}
          <CommercialPanel e={e} contacts={contacts} role={me.membership!.role as 'owner' | 'manager' | 'staff'} onChange={onChange} />
          {STAGES.indexOf(e.stage) >= STAGES.indexOf('onboarding') ? <StartProject e={e} go={go} /> : null}
        </>
      ) : null}
    </article>
  );
}

// ── Onboarding ──────────────────────────────────────────────────────────
function Onboarding() {
  const [r, reload] = useResource<any[]>('/api/pipeline?stage=onboarding');
  // New Project links to #onboarding-<engagement>.
  useHashTarget(r.state === 'ready' ? r.data.map((e) => `onboarding-${e.id}`) : [], r.state === 'ready');
  return (
    <View r={r} retry={reload}>
      {(rows) => rows.length ? rows.map((e) => <OnboardingCard key={e.id} e={e} />) : <Empty title="No clients are onboarding right now." why="A client moves here once payment is verified and the owner countersigns the agreement." action={<a className="button secondary" href="/app/outreach/pipeline">Open the pipeline</a>} />}
    </View>
  );
}

function OnboardingCard({ e }: { e: any }) {
  const [r, reload] = useResource<any>(`/api/engagements/${e.id}/commercial`);
  const a = useAction();
  const q = useAsk();
  return (
    <section className="card" id={`onboarding-${e.id}`} aria-label={`Onboarding ${e.client_name}`}>
      <h2><a href={`/app/outreach/client/${e.client_id}`}>{e.client_name}</a></h2>
      <View r={r} retry={reload}>
        {(d) => d.onboarding.length ? (
          <Table empty="" rows={d.onboarding} cols={[
            ['Item', (i) => <>{i.title}{i.storage_key ? <><br /><a href={`/api/onboarding-items/${i.id}/file`} download>Download the client’s file</a></> : null}</>],
            ['For', (i) => i.audience],
            ['Status', (i) => <Badge v={i.status} />],
            ['Action', (i) => i.status === 'accepted' || i.status === 'waived' ? '✓' : (
              <div className="row">
                <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/onboarding-items/${i.id}`, { status: 'accepted' }); reload(); })}>Accept</button>
                {i.audience === 'client' ? <button type="button" className="secondary" disabled={a.busy} onClick={() => void (async () => { const v = await q.ask({ title: `Return: ${i.title}`, fields: [{ name: 'note', label: 'What needs to change?', type: 'textarea', required: true }], confirmLabel: 'Return to client' }); if (v) await a.run(async () => { await post(`/api/onboarding-items/${i.id}`, { status: 'returned', note: v.note }); reload(); }, 'Returned to the client.'); })()}>Return</button> : null}
              </div>
            )],
          ]} />
        ) : (
          <div><p>The checklist starts once payment is verified and the owner countersigns.</p>
            <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/engagements/${e.id}/onboarding`, {}); reload(); })}>Start onboarding checklist</button></div>
        )}
      </View>
      {a.node}
      {q.node}
    </section>
  );
}

// ── Projects ──────────────────────────────────────────────────────────
/** The D-04 sequence a client goes through before a project can start. */
const PROJECT_STEPS = [
  'The client accepts a proposal.',
  'The client signs the agreement and pays the first installment (verified by Stripe).',
  'The owner countersigns the agreement.',
  'The client and team complete the onboarding checklist.',
  'Create the project.',
];

function Projects({ go, role }: { go: (r: string) => void; role: string }) {
  const [r, reload] = useResource<any[]>('/api/projects');
  const [picking, setPicking] = useState(false);
  // Owner and manager start projects; staff do not see the button (the
  // server still checks client access and prerequisites on create).
  const canCreate = role === 'owner' || role === 'manager';
  const newButton = canCreate ? <button type="button" onClick={() => setPicking(true)}>New project</button> : null;
  return (
    <>
      <View r={r} retry={reload}>
        {(rows) => rows.length ? (
          <>
            <div className="row between section-actions"><p className="muted">Each project belongs to one client engagement.</p>{newButton}</div>
            <Table empty="No projects you can see yet." rows={rows} cols={[
              ['Project', (p) => <a href={`/app/projects/${p.id}`}>{p.name}</a>],
              ['Company', (p) => p.client_name ?? '—'],
              ['Status', (p) => <Badge v={p.status} />],
              ['Open tasks', (p) => p.open_tasks ?? '—'],
            ]} />
          </>
        ) : (
          <Empty icon={<Icon name="projects" />} title={canCreate ? 'No projects yet.' : 'No projects you can see yet.'}
            why={canCreate ? 'Each project belongs to one client engagement.' : 'Projects for the clients you work with show up here.'} action={newButton}>
            <h2 className="state-sub">How projects work</h2>
            <ol className="state-steps">{PROJECT_STEPS.map((t) => <li key={t}>{t}</li>)}</ol>
          </Empty>
        )}
      </View>
      {picking ? <NewProject onClose={() => setPicking(false)} go={go} role={role} /> : null}
    </>
  );
}

/** New project from a client: engagements at onboarding or later with no
 *  project, and each step still missing, linked to where it is done. The
 *  server re-checks on create. */
function NewProject({ onClose, go, role }: { onClose: () => void; go: (r: string) => void; role: string }) {
  const [r, reload] = useResource<any[]>('/api/project-candidates');
  const a = useAction();
  const q = useAsk();
  const creating = useRef(false);
  const create = (c: any) => {
    if (creating.current) return;
    creating.current = true;
    void a.run(async () => {
      const p = await post<{ id: string }>(`/api/engagements/${c.engagement_id}/project`, {});
      onClose(); go(`/projects/${p.id}`);
    }).finally(() => { creating.current = false; });
  };
  const client = (c: any, section: string) => `/app/outreach/client/${c.client_id}#${section}-${c.engagement_id}`;
  // The server's readiness items (readiness.ts) drive this list: the same
  // policy decides `ready` here and on create.
  const REQS: Array<[string, string, (c: any) => string]> = [
    ['proposal_accepted', 'Accepted proposal', (c) => client(c, 'proposal')],
    ['payment_verified', 'First payment verified', (c) => client(c, 'payment')],
    ['countersigned', 'Agreement countersigned', (c) => client(c, 'agreement')],
    ['onboarding_complete', 'Onboarding complete', (c) => `/app/onboarding#onboarding-${c.engagement_id}`],
  ];
  const itemOf = (c: any, k: string) => (c.items as any[] | undefined)?.find((i) => i.key === k) ?? { key: k, met: Boolean(c[k]), waiver: null };
  const waive = async (c: any, k: string, text: string) => {
    const v = await q.ask({ title: `Waive: ${text}`, body: `A project for ${c.client_name} may then start without this step. The waiver is recorded in the audit log with your reason, and needs your authenticator code.`, fields: [{ name: 'reason', label: 'Reason (at least 5 characters)', type: 'textarea', required: true }], confirmLabel: 'Record waiver' });
    if (v) await a.run(async () => { await post(`/api/engagements/${c.engagement_id}/requirement-waivers`, { requirement: k, reason: v.reason }); reload(); }, 'Waiver recorded.');
  };
  return (
    <Dialog open title="New project from a client" onClose={onClose}>
      <p>Pick a client engagement. A project needs all four steps below; open a step that is not met to finish it. Only the owner can waive payment or countersign, and each waiver is recorded.</p>
      <View r={r} retry={reload}>
        {(rows) => rows.length ? (
          <ul className="candidates" aria-label="Client engagements">
            {rows.map((c) => (
              <li key={c.engagement_id}>
                <strong>{c.client_name}</strong> <span className="muted">· {c.title} · {label(c.stage)}</span>
                <ul className="reqs" aria-label={`Requirements for ${c.client_name}`}>
                  {REQS.map(([k, text, href]) => {
                    const it = itemOf(c, k);
                    return (
                      <li key={k}>{it.met
                        ? <><span className="badge b-ok">Met</span> {text}</>
                        : it.waiver
                          ? <><span className="badge b-waived">Waived by owner</span> {text} <span className="muted small">({it.waiver.reason}; {day(it.waiver.decidedAt)})</span></>
                          : <><span className="badge b-blocked">Not yet</span> <a href={href(c)}>{text}</a>{role === 'owner' && (k === 'payment_verified' || k === 'countersigned')
                            ? <> <button type="button" className="secondary" disabled={a.busy} aria-label={`Waive ${text} for ${c.client_name}`} onClick={() => void waive(c, k, text)}>Waive…</button></>
                            : null}</>}</li>
                    );
                  })}
                </ul>
                <button type="button" disabled={!c.ready || a.busy} onClick={() => create(c)}>Create project for {c.client_name}</button>
              </li>
            ))}
          </ul>
        ) : <Empty title="No client is ready for a project." why="Clients appear here once they reach onboarding. Move one forward from the pipeline." action={<a className="button secondary" href="/app/outreach/pipeline">Open the pipeline</a>} />}
      </View>
      {a.node}
      {q.node}
      <div className="row"><button type="button" className="secondary" onClick={onClose}>Close</button></div>
    </Dialog>
  );
}

function ProjectDetail({ id, me }: { id: string; me: Me }) {
  const [tasks, reloadT] = useResource<any[]>(`/api/tasks?projectId=${id}`);
  const [caps, reloadC] = useResource<any[]>(`/api/projects/${id}/captures`);
  const [arts, reloadA] = useResource<any[]>(`/api/projects/${id}/artifacts`);
  const [plan, reloadP] = useResource<any>(`/api/projects/${id}/plan`);
  const a = useAction();
  const q = useAsk();
  const [capture, setCapture] = useState('');
  const [linkRun, setLinkRun] = useState<{ code: string; task: LinkedTask } | null>(null);
  const [runsKey, setRunsKey] = useState(0);
  const canTriage = me.membership!.role !== 'staff';
  const who = { role: me.membership!.role as 'owner' | 'manager' | 'staff', membershipId: me.membership!.id };
  return (
    <div className="grid">
      <section className="card wide" aria-labelledby="pj-t">
        <h2 id="pj-t">Tasks</h2>
        <View r={tasks} retry={reloadT}>
          {(rows) => <Table empty="No tasks yet. Approve a plan or triage a capture." rows={rows} cols={[
            ['Task', (t) => (
              <>
                {t.title}
                {t.catalogCode ? <span className="small muted"> · <span className="mono">{t.catalogCode}</span></span> : null}
                {t.catalogCode && canTriage && t.status !== 'done' && t.status !== 'cancelled' ? (
                  <div><button type="button" className="secondary sm" onClick={() => setLinkRun({ code: t.catalogCode, task: { id: t.id, title: t.title, projectId: t.project_id, clientId: t.client_id, projectName: t.project_name } })}>Do this with Task Desk</button></div>
                ) : null}
              </>
            )],
            ['Assignee', (t) => t.assignee_name ?? (t.assignee_id ? label(t.assignee_kind) : <span className="muted">unassigned</span>)],
            ['Status', (t) => <Badge v={t.status} />],
            ['Move', (t) => (
              <select aria-label={`Move ${t.title}`} value={t.status} disabled={a.busy} onChange={(ev) => {
                const status = ev.target.value;
                void (async () => {
                  let evidence: Array<{ label: string; ref: string }> | undefined;
                  if (status === 'done' && t.evidence_required) {
                    const v = await q.ask({ title: `Finish: ${t.title}`, fields: [{ name: 'ref', label: 'Link or reference proving this is done', required: true }], confirmLabel: 'Mark done' });
                    if (!v) return;
                    evidence = [{ label: 'evidence', ref: String(v.ref) }];
                  }
                  await a.run(async () => { await post(`/api/tasks/${t.id}/move`, { status, expectedVersion: t.version, evidence }); reloadT(); }, `Moved to ${label(status)}.`);
                })();
              }}>
                {['todo', 'in_progress', 'blocked', 'in_review', 'done', 'cancelled'].map((s) => <option key={s} value={s}>{label(s)}</option>)}
              </select>
            )],
          ]} />}
        </View>
        {a.node}
        {q.node}
        {linkRun ? <TaskDeskRunDialog code={linkRun.code} task={linkRun.task} who={who} onClose={() => setLinkRun(null)} onDone={() => { reloadT(); setRunsKey((k) => k + 1); }} /> : null}
      </section>
      <ProjectProgress key={tasks.state === 'ready' ? tasks.data.map((t) => `${t.id}:${t.version}`).join() : 'loading'} projectId={id} onGenerated={() => { reloadP(); reloadT(); }} />
      <section className="card" aria-labelledby="pj-d">
        <h2 id="pj-d">Dispatch</h2>
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void a.run(async () => { await post(`/api/projects/${id}/captures`, { body: capture }); setCapture(''); reloadC(); }, 'Captured.'); }}>
          <Field label="Capture a request or note"><textarea required rows={3} value={capture} onChange={(e) => setCapture(e.target.value)} /></Field>
          <button type="submit" disabled={a.busy}>Capture</button>
        </form>
        <View r={caps} retry={reloadC}>
          {(rows) => <Table empty="Nothing captured." rows={rows} cols={[
            ['Capture', (c) => c.body.split('\n')[0]],
            ['Status', (c) => <Badge v={c.status} />],
            ['Triage', (c) => c.status === 'new' && canTriage ? (
              <div className="row">
                <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/captures/${c.id}/triage`, { decision: 'draft' }); reloadC(); reloadT(); })}>Make task</button>
                <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/captures/${c.id}/triage`, { decision: 'discard' }); reloadC(); })}>Discard</button>
              </div>
            ) : '—'],
          ]} />}
        </View>
      </section>
      <section className="card" aria-labelledby="pj-a">
        <h2 id="pj-a">Deliverables</h2>
        <View r={arts} retry={reloadA}>
          {(rows) => <Table empty="No deliverables yet." rows={rows} cols={[
            ['Title', (x) => x.title],
            ['Version', (x) => x.version ?? x.latest_version ?? '—'],
            ['Status', (x) => <Badge v={x.status ?? x.latest_status ?? 'draft'} />],
            ['Release', (x) => (x.status ?? x.latest_status) === 'draft' && x.version_id ? <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/artifact-versions/${x.version_id}/submit`, {}); reloadA(); }, 'Sent for owner approval.')}>Submit for approval</button> : '—'],
          ]} />}
        </View>
      </section>
      <section className="card" aria-labelledby="pj-p">
        <h2 id="pj-p">Scaling plan</h2>
        <View r={plan} retry={reloadP}>
          {(d) => (
            <>
              <Table empty="No plan yet." rows={d.versions ?? []} cols={[['Version', (v) => v.version], ['Status', (v) => <Badge v={v.status} />], ['Change', (v) => v.change_summary ?? '—'], ['Created', (v) => day(v.created_at)],
                ['Action', (v) => v.status === 'draft' && canTriage ? <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/plans/${v.id}/submit`, {}); reloadP(); }, 'Sent to the owner for approval.')}>Submit for approval</button> : '—']]} />
              {d.linkedTasks?.length ? <p className="small">Milestone tasks: {d.linkedTasks.map((t: any) => `${t.milestone_key} → ${label(t.status)}`).join(' · ')}</p> : null}
              {canTriage && d.versions?.length ? <PlanRevision key={d.versions[0].id} projectId={id} latest={d.versions[0]} onDone={reloadP} /> : null}
            </>
          )}
        </View>
      </section>
      <ProjectWork projectId={id} role={me.membership!.role as 'owner' | 'manager' | 'staff'} tasks={tasks.state === 'ready' ? tasks.data : []} onDone={reloadT} />
      <ServicePanel projectId={id} role={me.membership!.role as 'owner' | 'manager' | 'staff'} />
      <ProjectWorkflowRuns key={runsKey} projectId={id} who={who} />
    </div>
  );
}

// ── Team (and Academy) ──────────────────────────────────────────────────
function Team({ me, refresh }: { me: Me; refresh: () => void }) {
  const role = me.membership!.role;
  return (
    <div className="grid">
      <MyChecklist />
      <section className="card" aria-labelledby="tm-mine">
        <h2 id="tm-mine">Your person page</h2>
        <p>Your role, company access, open tasks and onboarding checklist.</p>
        <p><a href={`/app/team/person/${me.membership!.id}`}>Open your person page</a></p>
      </section>
      <MyCalendar />
      {role !== 'staff' ? <TeamAdmin owner={role === 'owner'} /> : null}
      {role !== 'staff' ? <Academy owner={role === 'owner'} /> : null}
      {role !== 'staff' ? <QuestionModules /> : null}
      {role === 'owner' ? <AuditLog /> : null}
      {role === 'owner' ? <SystemStatus /> : null}
      <Profile me={me} refresh={refresh} />
    </div>
  );
}

const CALENDAR_RETURN: Record<string, string> = {
  connected: 'Google Calendar connected.',
  denied: 'Google Calendar was not connected: the consent screen was closed or declined.',
  scopes: 'Google Calendar was not connected: tick both calendar permissions on the consent screen and try again.',
  expired: 'That connection link expired. Start again.',
  error: 'Google did not complete the connection. Try again in a minute.',
};

/** Each member connects their own Google Calendar (issue #20). */
function MyCalendar() {
  const [r, reload] = useResource<any>('/api/calendar/connection');
  const a = useAction();
  const [returned] = useState(() => new URLSearchParams(window.location.search).get('calendar'));
  const connect = () => void a.run(async () => { const res = await post<{ url: string }>('/api/calendar/connect', {}); window.location.assign(res.url); });
  return (
    <section className="card" aria-labelledby="tm-cal">
      <h2 id="tm-cal">Your Google Calendar</h2>
      {returned && CALENDAR_RETURN[returned] ? <p role="status">{CALENDAR_RETURN[returned]}</p> : null}
      <View r={r} retry={reload}>
        {(s) => {
          const c = s.connection;
          if (!s.available) return <p className="muted">Google Calendar isn't set up on this server yet (OT-CAL-01). Offered times use the CRM's own records.</p>;
          return (
            <div className="stack">
              {c && c.status === 'active' ? <p>Connected as <strong>{c.account_email ?? 'your Google account'}</strong>. Offered times are checked against it.</p>
                : c && c.status === 'needs_reconnect' ? <p>Google stopped accepting the saved access. Reconnect to keep booking.</p>
                  : <p>Not connected. Connect to offer times from your calendar and book calls with a Meet link.</p>}
              <p className="muted">{s.booking ? 'Booking is on: confirmed calls are added to your calendar and the client gets the Google invite.' : 'Booking is off (OPS_FLAG_CALENDAR): calls are recorded in the CRM only and no invite is sent.'}</p>
              <div className="row wrap">
                {c?.status === 'active'
                  ? <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => { await post('/api/calendar/disconnect', {}); reload(); }, 'Disconnected. The stored access was erased.')}>Disconnect</button>
                  : <button type="button" disabled={a.busy} onClick={connect}>{c ? 'Reconnect Google Calendar' : 'Connect Google Calendar'}</button>}
              </div>
            </div>
          );
        }}
      </View>
      {a.node}
    </section>
  );
}

const AUDIT_OUTCOMES = ['', 'denied', 'succeeded', 'error', 'allowed'] as const;

/** Owner-only audit log (DEV-006). Rows are shown as stored, already redacted. */
function AuditLog() {
  const [f, setF] = useState({ outcome: '' as (typeof AUDIT_OUTCOMES)[number], action: '' });
  const [before, setBefore] = useState<string | null>(null);
  const qs = new URLSearchParams({ limit: '50', ...(f.outcome ? { outcome: f.outcome } : {}), ...(f.action ? { action: f.action } : {}), ...(before ? { before } : {}) });
  const [r, reload] = useResource<any>(`/api/audit?${qs.toString()}`);
  return (
    <section className="card wide" aria-labelledby="tm-au">
      <h2 id="tm-au">Audit</h2>
      <div className="row wrap">
        <Field label="Outcome">
          <select value={f.outcome} onChange={(e) => { setBefore(null); setF({ ...f, outcome: e.target.value as (typeof AUDIT_OUTCOMES)[number] }); }}>
            {AUDIT_OUTCOMES.map((o) => <option key={o} value={o}>{o ? label(o) : 'All outcomes'}</option>)}
          </select>
        </Field>
        <Field label="Action starts with" hint="For example auth., team. or client.">
          <input value={f.action} onChange={(e) => { setBefore(null); setF({ ...f, action: e.target.value.toLowerCase().replace(/[^a-z0-9_.]/g, '') }); }} />
        </Field>
      </div>
      <View r={r} retry={reload}>
        {(d) => (
          <>
            <Table empty="No audit events match." rows={d.events} cols={[
              ['When', (x) => when(x.occurred_at)],
              ['Who', (x) => x.actor_name ?? label(x.actor_kind)],
              ['Action', (x) => x.action],
              ['Outcome', (x) => <Badge v={x.outcome} />],
              ['Subject', (x) => x.subject_type ? label(x.subject_type) : '—'],
              ['Details', (x) => { const m = x.metadata && Object.keys(x.metadata).length ? JSON.stringify(x.metadata) : ''; return m ? <code className="small break">{m.length > 120 ? `${m.slice(0, 120)}…` : m}</code> : '—'; }],
            ]} />
            <div className="row wrap">
              {before ? <button type="button" className="secondary" onClick={() => setBefore(null)}>Newest</button> : null}
              {d.nextBefore ? <button type="button" className="secondary" onClick={() => setBefore(new Date(d.nextBefore).toISOString())}>Older</button> : null}
            </div>
          </>
        )}
      </View>
    </section>
  );
}

/** Owner-only system status (DEV-006): names and states, never secret values. */
function SystemStatus() {
  const [r, reload] = useResource<any>('/api/system');
  return (
    <section className="card wide" aria-labelledby="tm-sys">
      <h2 id="tm-sys">System</h2>
      <View r={r} retry={reload}>
        {(d) => (
          <>
            <ul className="kv">
              <li><span>Environment</span><span>{d.environment} · version {d.version}</span></li>
              <li><span>Providers</span><span>{d.providerMode} · Stripe {d.stripeMode} · auth {d.authMode} · storage {d.storageMode}</span></li>
              <li><span>Migrations</span><span>{'error' in d.migrations ? 'Database unreachable' : `${d.migrations.applied} applied · ${d.migrations.pending.length} pending · ${d.migrations.drift.length} changed since applied`}</span></li>
              <li><span>Background queue</span><span>{d.queue.pending} waiting · {d.queue.dead} failed{d.queue.oldest_s ? ` · oldest ${Math.round(d.queue.oldest_s / 60)} min` : ''}</span></li>
            </ul>
            <h3>Switches</h3>
            <ul className="kv">{Object.entries(d.flags as Record<string, boolean>).map(([k, v]) => <li key={k}><span>{label(k)}</span><Badge v={v ? 'on' : 'off'} /></li>)}</ul>
            <h3>Provider webhooks</h3>
            <Table empty="No signed provider events received yet." rows={d.webhooks} cols={[
              ['Provider', (w) => w.provider],
              ['Environment', (w) => w.environment],
              ['Last received', (w) => when(w.last_received_at)],
              ['Rejected (30 days)', (w) => w.rejected_30d],
              ['Need reconciliation (30 days)', (w) => w.reconcile_30d],
            ]} />
          </>
        )}
      </View>
    </section>
  );
}

function MyChecklist() {
  const [r, reload] = useResource<any>('/api/me/checklist');
  const a = useAction();
  return (
    <section className="card" aria-labelledby="tm-me">
      <h2 id="tm-me">My onboarding</h2>
      <View r={r} retry={reload}>
        {(d) => (
          <ul className="checklist">
            {d.items.map((i: any) => (
              <li key={i.key}>
                <label><input type="checkbox" checked={Boolean(i.doneAt)} disabled={Boolean(i.doneAt) || a.busy} onChange={() => void a.run(async () => { await post('/api/me/checklist', { key: i.key }); reload(); })} /> {i.title}</label>
              </li>
            ))}
          </ul>
        )}
      </View>
      {a.node}
    </section>
  );
}

function TeamAdmin({ owner }: { owner: boolean }) {
  const [r, reload] = useResource<any>('/api/team');
  const a = useAction();
  const q = useAsk();
  const [inv, setInv] = useState({ email: '', role: 'staff' });
  const [link, setLink] = useState<string | null>(null);
  return (
    <section className="card wide" aria-labelledby="tm-t">
      <h2 id="tm-t">Team</h2>
      <View r={r} retry={reload}>
        {(d) => (
          <>
            <Table empty="No team members." rows={d.members} cols={[
              ['Person', (m) => <><a href={`/app/team/person/${m.id}`}>{m.display_name ?? m.email}</a><br /><span className="muted small">{m.email}</span></>],
              ['Role', (m) => m.role],
              ['Status', (m) => <Badge v={m.status} />],
              ['Readiness', (m) => `${m.readiness}%`],
              ['Open tasks', (m) => m.open_tasks],
              ['Access', (m) => owner && m.role !== 'owner' ? (
                <div className="row">
                  {m.status !== 'active' && m.status !== 'offboarded' ? <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/team/members/${m.id}/status`, { status: 'active', reason: 'owner review' }); reload(); }, 'Activated.')}>Activate</button> : null}
                  {m.status === 'active' ? <button type="button" className="secondary" disabled={a.busy} onClick={() => void (async () => { const v = await q.ask({ title: `Suspend ${m.display_name ?? m.email}`, fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true }], confirmLabel: 'Suspend', danger: true }); if (v) await a.run(async () => { await post(`/api/team/members/${m.id}/status`, { status: 'suspended', reason: v.reason }); reload(); }, 'Suspended; sessions ended.'); })()}>Suspend</button> : null}
                  {m.status !== 'offboarded' ? <button type="button" className="danger" disabled={a.busy} onClick={() => void (async () => { const v = await q.ask({ title: `Offboard ${m.display_name ?? m.email}`, body: 'This ends all of their access.', fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true }], confirmLabel: 'Offboard', danger: true }); if (v) await a.run(async () => { await post(`/api/team/members/${m.id}/status`, { status: 'offboarded', reason: v.reason }); reload(); }, 'Offboarded.'); })()}>Offboard</button> : null}
                </div>
              ) : '—'],
            ]} />
            {owner ? (
              <form className="row wrap" onSubmit={(e) => { e.preventDefault(); void a.run(async () => { const res = await post('/api/team/invitations', inv); setLink(res.claimUrl); setInv({ ...inv, email: '' }); reload(); }, 'Invitation created. Share the link privately.'); }}>
                <Field label="Invite by email"><input type="email" required value={inv.email} onChange={(e) => setInv({ ...inv, email: e.target.value })} /></Field>
                <Field label="Role"><select value={inv.role} onChange={(e) => setInv({ ...inv, role: e.target.value })}><option value="staff">staff</option><option value="manager">manager</option></select></Field>
                <button type="submit" disabled={a.busy}>Create invitation</button>
              </form>
            ) : null}
            {link ? <p className="mono small break">One-time link: {link}</p> : null}
            {d.flaggedTasks?.length ? (
              <>
                <h3>Tasks flagged after access removal</h3>
                <p className="muted small">Their assignee's access was removed and nobody has picked them up yet.</p>
                <Table empty="" rows={d.flaggedTasks} cols={[['Task', (t) => <a href={`/app/projects/${t.project_id}`}>{t.title}</a>], ['Company', (t) => t.client_name], ['Project', (t) => t.project_name]]} />
              </>
            ) : null}
            <h3>Invitations</h3>
            <Table empty="No invitations." rows={d.invitations} cols={[['Email', (i) => i.email], ['Role', (i) => i.role], ['State', (i) => <Badge v={i.state} />], ['Expires', (i) => when(i.expires_at)]]} />
          </>
        )}
      </View>
      {a.node}
      {q.node}
    </section>
  );
}

function Academy({ owner }: { owner: boolean }) {
  const [r, reload] = useResource<any>('/api/academy');
  const a = useAction();
  return (
    <section className="card wide" aria-labelledby="tm-ac">
      <h2 id="tm-ac">Academy</h2>
      <p className="muted small">Imported instructions are candidates until the owner approves a version and a human accepts a passing evaluation. Agent actions are {r.state === 'ready' && r.data.flags.agentActions ? 'on' : 'off'}.</p>
      <View r={r} retry={reload}>
        {(d) => (
          <>
            <Table empty="No role folders." rows={d.folders} cols={[
              ['Role', (f) => <>{f.title}<br /><span className="muted small">{f.role_key} · {label(f.disposition)}</span></>],
              ['SOP versions', (f) => f.sops.length ? f.sops.map((s: any) => (
                <div key={s.id} className="row">
                  <span>v{s.version} <Badge v={s.status} /></span>
                  <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => { const ev = await post(`/api/academy/sops/${s.id}/evaluate`, {}); reload(); return ev; }, 'Evaluation recorded.')}>Evaluate</button>
                  {owner && s.status === 'draft' ? <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/academy/sops/${s.id}/approve`, {}); reload(); }, 'Approved.')}>Approve</button> : null}
                </div>
              )) : <span className="muted">none</span>],
              ['Agents', (f) => f.agents.length ? f.agents.map((x: any) => <div key={x.id}>{x.name} <Badge v={x.status} /> <span className="muted small">{money(x.spent_minor)} / {money(x.budget_minor)}</span></div>) : '—'],
            ]} />
            <h3>Evaluations</h3>
            <Table empty="No evaluations yet." rows={d.evaluations} cols={[
              ['When', (e) => when(e.created_at)],
              ['Result', (e) => <Badge v={e.status} />],
              ['Score', (e) => Number(e.score).toFixed(2)],
              ['Review', (e) => e.review_decision ? <Badge v={e.review_decision} /> : (
                <div className="row">
                  <button type="button" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/academy/evaluations/${e.id}/review`, { decision: 'accepted' }); reload(); })}>Accept</button>
                  <button type="button" className="secondary" disabled={a.busy} onClick={() => void a.run(async () => { await post(`/api/academy/evaluations/${e.id}/review`, { decision: 'rejected' }); reload(); })}>Reject</button>
                </div>
              )],
            ]} />
            <AgentsPanel d={d} owner={owner} onDone={reload} />
          </>
        )}
      </View>
      {a.node}
    </section>
  );
}

function Profile({ me, refresh }: { me: Me; refresh: () => void }) {
  const [name, setName] = useState(me.membership!.displayName ?? '');
  const a = useAction();
  return (
    <section className="card" aria-labelledby="tm-p">
      <h2 id="tm-p">Profile</h2>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void a.run(async () => { await patch('/api/me/profile', { displayName: name }); refresh(); }, 'Saved.'); }}>
        <Field label="Display name"><input required value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <button type="submit" disabled={a.busy}>Save</button>
      </form>
      {a.node}
    </section>
  );
}

// ── Analytics ───────────────────────────────────────────────────────────
function Analytics({ owner }: { owner: boolean }) {
  const op = useAction();
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const [from, setFrom] = useState(() => iso(new Date(Date.now() - 90 * 86400_000)));
  const [to, setTo] = useState(() => iso(new Date(Date.now() + 86400_000)));
  const [demo, setDemo] = useState(false);
  const q = `from=${encodeURIComponent(new Date(from).toISOString())}&to=${encodeURIComponent(new Date(to).toISOString())}${demo ? '&includeDemo=true' : ''}`;
  const [r, reload] = useResource<any>(`/api/analytics?${q}`);
  return (
    <>
      <div className="row filters wrap">
        <Field label="From"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <label className="check"><input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} /> Include demo data</label>
      </div>
      <View r={r} retry={reload}>
        {(d) => (
          <div className="grid">
            <section className="card wide" aria-labelledby="an-f">
              <h2 id="an-f">Funnel</h2>
              <p className="muted small">{d.funnel.cohort} engagements opened in range · metrics {d.metricsVersion} · see the metric dictionary for definitions</p>
              <Table empty="" rows={d.funnel.stages} cols={[['Stage', (s) => label(s.stage)], ['Engagements', (s) => s.engagements], ['Of cohort', (s) => `${Math.round((s.rate ?? 0) * 100)}%`]]} />
            </section>
            <section className="card" aria-labelledby="an-s">
              <h2 id="an-s">Lead sources</h2>
              <Table empty="No leads in range." rows={d.sources} cols={[['Source', (s) => s.source], ['Leads', (s) => s.leads], ['Converted', (s) => s.converted]]} />
            </section>
            <section className="card" aria-labelledby="an-b">
              <h2 id="an-b">Billing</h2>
              <Table empty="No billing activity in range." rows={Array.isArray(d.billing) ? d.billing : d.billing.rows ?? []} cols={[['Kind', (b) => label(b.kind)], ['Currency', (b) => (b.currency ?? '').toUpperCase()], ['Total', (b) => money(b.total_minor ?? b.amount_minor ?? 0, b.currency ?? 'usd')]]} />
            </section>
            <section className="card" aria-labelledby="an-o">
              <h2 id="an-o">Operations</h2>
              <ul className="kv">
                <li><span>Queue pending</span><span>{d.operations.queue.pending}</span></li>
                <li><span>Dead-lettered</span><span>{d.operations.queue.dead}</span></li>
                <li><span>Needs reconciliation</span><span>{d.operations.receipts.reconcile}</span></li>
                <li><span>Retrying</span><span>{d.operations.queue.retrying}</span></li>
                <li><span>Oldest pending job</span><span>{d.operations.queue.oldest_s == null ? '—' : `${Math.round(d.operations.queue.oldest_s / 60)} min`}</span></li>
                <li><span>Webhooks unprocessed / rejected (30 days)</span><span>{d.operations.receipts.unprocessed} / {d.operations.receipts.rejected}</span></li>
              </ul>
              <h3>Dead-lettered jobs</h3>
              <Table empty="No failed jobs." rows={d.operations.deadJobs} cols={[
                ['Job', (j) => label(j.kind)], ['Attempts', (j) => j.attempts], ['Last error', (j) => j.last_error ?? '—'], ['Created', (j) => when(j.created_at)],
                ['Action', (j) => owner ? <button type="button" disabled={op.busy} onClick={() => void op.run(async () => { await post(`/api/outbox/${j.id}/replay`, {}); reload(); }, 'Job queued again.')}>Replay</button> : '—'],
              ]} />
              <h3>Needs reconciliation</h3>
              <Table empty="Nothing to reconcile." rows={d.operations.reconciliation} cols={[
                ['Provider', (x) => x.provider], ['Event', (x) => x.kind], ['Reason', (x) => x.outcome_reason ?? '—'], ['Received', (x) => when(x.received_at)],
              ]} />
              {op.node}
            </section>
          </div>
        )}
      </View>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><AuthBrand.Provider value={<Wordmark className="auth-brand" />}><App /></AuthBrand.Provider></StrictMode>);
