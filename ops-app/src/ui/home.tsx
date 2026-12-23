import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import '@fontsource-variable/inter/index.css';
import './home.css';
import './home-layout.css';
import { THEME_OPTIONS, useTheme, type ThemePref } from './theme';
import { HIcon, type HomeIconName } from './home-icons';
import { Icon } from './icons';
import { NAV_GROUPS } from './nav';
import { AiWorkspace } from './ai-workspace';
import { Dashboard, DashboardSkeleton, type DashboardData } from './dashboard';
import { CeoPanel } from '../growth/ceo';
import { Today } from './today';
import wordmarkUrl from './assets/wordmark-charcoal.png';
import { ApiError, put, useResource } from '../lib';

// The approved shell for the new design (Dec 11): one header (menu, centered
// Made by Marq logo, AI workspace, profile), every section inside the menu,
// no bottom bar, no floating buttons, one continuous scroll. Mounted only at
// /app/home until the owner approves the working preview; the rest of the CRM
// keeps its current shell.

export interface HomeUser { displayName: string | null; email: string; role: string; mode: string }

export function firstNameOf(u: HomeUser) {
  const base = (u.displayName ?? '').trim() || u.email.replace(/@.*/, '');
  const first = base.split(/[\s._-]+/).filter(Boolean)[0] ?? '';
  return first ? first.charAt(0).toUpperCase() + first.slice(1) : 'there';
}

function useModal(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const cancel = (e: Event) => { e.preventDefault(); onClose(); };
    const click = (e: MouseEvent) => { if (e.target === d) onClose(); }; // tap on the backdrop
    d.addEventListener('cancel', cancel);
    d.addEventListener('click', click);
    return () => { d.removeEventListener('cancel', cancel); d.removeEventListener('click', click); };
  }, [onClose]);
  return ref;
}

type Layout = 'mobile' | 'desktop';
type LayoutPref = 'auto' | Layout;
const LAYOUT_KEY = 'mbm.layout';
const WIDE = '(min-width: 1100px)';
const SIDEBAR_KEY = 'mbm.sidebar';
const read = (k: string) => { try { return window.localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string) => { try { window.localStorage.setItem(k, v); } catch { /* private mode: keep the session value */ } };

/** Automatic picks the desktop command center (floating glass rail) from
 *  1100px up and the phone layout, with the floating glass tab bar, below;
 *  iPad gets the centered phone column (issue #105, DESIGN-IOS26 §5). The
 *  person can force either one on this device from Settings. */
export function useLayout(): { layout: Layout; pref: LayoutPref; setPref: (p: LayoutPref) => void } {
  const [pref, setPrefState] = useState<LayoutPref>(() => { const v = read(LAYOUT_KEY); return v === 'mobile' || v === 'desktop' ? v : 'auto'; });
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches);
  useEffect(() => {
    const m = window.matchMedia(WIDE);
    const on = () => setWide(m.matches);
    m.addEventListener('change', on);
    const sync = (e: StorageEvent) => { if (e.key === LAYOUT_KEY) setPrefState(e.newValue === 'mobile' || e.newValue === 'desktop' ? e.newValue : 'auto'); };
    window.addEventListener('storage', sync);
    const local = () => { const v = read(LAYOUT_KEY); setPrefState(v === 'mobile' || v === 'desktop' ? v : 'auto'); };
    window.addEventListener('mbm:layout', local);
    return () => { m.removeEventListener('change', on); window.removeEventListener('storage', sync); window.removeEventListener('mbm:layout', local); };
  }, []);
  const setPref = (p: LayoutPref) => { write(LAYOUT_KEY, p); setPrefState(p); window.dispatchEvent(new Event('mbm:layout')); };
  return { layout: pref === 'auto' ? (wide ? 'desktop' : 'mobile') : pref, pref, setPref };
}

/** The four primary tabs (DESIGN-IOS26 §3): Home, Calls, Email, Leads. Every
 *  other section stays in the menu and the sidebar. */
export const TABS: Array<{ key: string; label: string; href: string; icon: HomeIconName; match: (p: string) => boolean }> = [
  { key: 'home', label: 'Home', href: '/app/overview', icon: 'home', match: (p) => p === '/app/overview' || p === '/app/home' || p === '/app' },
  { key: 'calls', label: 'Calls', href: '/app/outreach/calls', icon: 'phone', match: (p) => p.startsWith('/app/outreach/calls') },
  { key: 'email', label: 'Email', href: '/app/outreach/channel/business_prospecting', icon: 'mail', match: (p) => p.startsWith('/app/outreach/channel/business_prospecting') },
  { key: 'leads', label: 'Leads', href: '/app/outreach/pool', icon: 'leads', match: (p) => p.startsWith('/app/outreach/pool') || p.startsWith('/app/outreach/find') },
];

/** Detail screens (the Lead Card during a call) show the action dock instead of the tab bar. */
export const isDetailPath = (p: string) => /^\/app\/outreach\/call\//.test(p);

function TabBar({ path, className }: { path: string; className: string }) {
  return (
    <nav className={className} aria-label="Main">
      {TABS.map((t) => {
        const on = t.match(path);
        return (
          <a key={t.key} href={t.href} className="mbm-tab mbm-pressable" aria-current={on ? 'page' : undefined}>
            <HIcon name={t.icon} size={24} stroke={1.9} /><span>{t.label}</span>
          </a>
        );
      })}
    </nav>
  );
}

export function initialsOf(u: HomeUser) {
  const base = (u.displayName ?? '').trim() || u.email.replace(/@.*/, '');
  const parts = base.split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : parts[0]?.[1] ?? '')).toUpperCase() || 'Me';
}

/** Auto / Light / Dark (DESIGN-IOS26 §1.4): applies at once, saved on this device. */
export function AppearanceControl({ id }: { id: string }) {
  const { pref, setPref } = useTheme();
  return (
    <fieldset className="mbm-field mbm-seg-field mbm-appearance">
      <legend id={`${id}-l`}>Appearance</legend>
      <div className="mbm-theme-seg" role="radiogroup" aria-labelledby={`${id}-l`}>
        {THEME_OPTIONS.map(([p, t]) => (
          <label key={p} className={`mbm-filter${pref === p ? ' is-active' : ''}`}>
            <input type="radio" name={`${id}-theme`} value={p} checked={pref === p} onChange={() => setPref(p as ThemePref)} />
            <span>{t}</span>
          </label>
        ))}
      </div>
      <small className="mbm-muted">Auto follows your device’s light or dark setting. Saved on this device.</small>
    </fieldset>
  );
}

function NavList({ allowed, current, onPick, hide = [] }: { allowed: (key: string) => boolean; current: string; onPick?: () => void; hide?: string[] }) {
  const link = (key: string, label: string, icon: ReactNode, sub = false) => (
    <a href={`/app/${key}`} className={sub ? 'sub' : undefined} aria-current={key === current ? 'page' : undefined} onClick={onPick}>{icon}<span>{label}</span></a>
  );
  return (
    <>
      {NAV_GROUPS.map((g, gi) => {
        const items = g.items.filter((i) => !hide.includes(i.key) && (allowed(i.key) || (i.children ?? []).some((c) => allowed(c.key))));
        if (!items.length) return null;
        return (
          <div key={gi} className={g.title ? 'mbm-navgroup' : 'mbm-navgroup plain'}>
            {g.title ? <h2>{g.title}</h2> : null}
            <ul className="mbm-navlist">
              {items.map((i) => (
                <li key={i.key}>
                  {link(i.key, i.label, <Icon name={i.icon} />)}
                  {i.children?.length ? (
                    <ul className="mbm-navlist nested">
                      {i.children.filter((c) => allowed(c.key)).map((c) => <li key={c.key}>{link(c.key, c.label, <span className="dot" aria-hidden="true" />, true)}</li>)}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </>
  );
}

export function HomeShell({ user, allowed, signOut, children, initialAgentId = null, current = 'overview' }: {
  user: HomeUser; allowed: (key: string) => boolean; signOut: () => void; children: ReactNode; initialAgentId?: string | null; current?: string;
}) {
  const { layout, pref, setPref } = useLayout();
  const [panel, setPanel] = useState<null | 'menu' | 'ai' | 'profile' | 'settings'>(initialAgentId ? 'ai' : null);
  // The desktop sidebar stays open unless the person collapses it; on narrow
  // desktop windows (split screen) it starts closed and overlays the page.
  const [side, setSide] = useState<boolean>(() => { const v = read(SIDEBAR_KEY); return v ? v === 'open' : window.innerWidth >= 1024; });
  const opener = useRef<HTMLElement | null>(null);
  const open = (p: 'menu' | 'ai' | 'profile' | 'settings') => (e?: { currentTarget: HTMLElement }) => { opener.current = e?.currentTarget ?? null; setPanel(p); };
  const close = useCallback(() => { setPanel(null); requestAnimationFrame(() => opener.current?.focus()); }, []);
  const menu = useModal(panel === 'menu' && layout === 'mobile', close);
  const profile = useModal(panel === 'profile', close);
  const toggleSide = () => setSide((s) => { write(SIDEBAR_KEY, s ? 'closed' : 'open'); return !s; });
  const desktop = layout === 'desktop';
  useEffect(() => { if (desktop && panel === 'menu') setPanel(null); }, [desktop, panel]);
  const path = window.location.pathname;
  const detail = isDetailPath(path);
  return (
    <div className="mbm mbm-app" data-layout={layout} data-side={desktop && side ? 'open' : 'closed'} data-detail={detail ? 'true' : undefined}>
      <a className="mbm-skip" href="#mbm-main">Skip to content</a>
      <header className="mbm-header">
        <div className="mbm-header-in">
          {desktop
            ? <button type="button" className="mbm-icon-btn" aria-label={side ? 'Hide sidebar' : 'Show sidebar'} aria-expanded={side} aria-controls="mbm-side" onClick={toggleSide}><HIcon name="menu" size={26} stroke={1.9} /></button>
            : <button type="button" className="mbm-icon-btn" aria-label="Menu" aria-haspopup="dialog" aria-expanded={panel === 'menu'} onClick={open('menu')}><HIcon name="menu" size={26} stroke={1.9} /></button>}
          <a className="mbm-logo" href="/app/overview" aria-label="Made by Marq, Overview"><img src={wordmarkUrl} width={640} height={148} alt="" /></a>
          <span className="mbm-header-right">
            <button type="button" className="mbm-icon-btn" aria-label="AI workspace" aria-haspopup="dialog" aria-expanded={panel === 'ai'} onClick={open('ai')}><HIcon name="bot" size={31} stroke={1.6} /></button>
            <button type="button" className="mbm-icon-btn mbm-avatar" aria-label="Your profile" aria-haspopup="dialog" aria-expanded={panel === 'profile'} onClick={open('profile')}><span aria-hidden="true">{initialsOf(user)}</span></button>
          </span>
        </div>
      </header>

      <div className="mbm-body">
        {desktop && side ? (
          <aside id="mbm-side" className="mbm-side">
            <TabBar path={path} className="mbm-rail-tabs" />
            <nav aria-label="Sections"><NavList allowed={allowed} current={current} hide={['overview']} onPick={() => { if (window.innerWidth < 900) setSide(false); }} /></nav>
            <p className="mbm-side-foot mbm-muted">{user.mode === 'live' ? 'Live' : 'Test mode'} · {user.role.charAt(0).toUpperCase() + user.role.slice(1)}</p>
          </aside>
        ) : null}
        <main id="mbm-main" className="mbm-main" tabIndex={-1}>{children}</main>
      </div>
      {!desktop && !detail ? <TabBar path={path} className="mbm-tabbar" /> : null}

      <dialog ref={menu} className="mbm mbm-drawer" aria-label="Menu">
        <div className="mbm-drawer-head">
          <img src={wordmarkUrl} width={640} height={148} alt="Made by Marq" />
          <button type="button" className="mbm-icon-btn" aria-label="Close menu" onClick={close}><HIcon name="close" size={22} /></button>
        </div>
        <nav aria-label="Sections"><NavList allowed={allowed} current={current} onPick={() => setPanel(null)} /></nav>
      </dialog>

      <dialog ref={profile} className="mbm mbm-popover" aria-labelledby="mbm-prof-h">
        <h2 id="mbm-prof-h">{user.displayName ?? user.email}</h2>
        <p className="mbm-muted">{user.role.charAt(0).toUpperCase() + user.role.slice(1)} · {user.mode === 'live' ? 'Live' : 'Test mode'}</p>
        <AppearanceControl id="mbm-prof-theme" />
        <ul className="mbm-navlist">
          <li><button type="button" onClick={() => setPanel('settings')}><HIcon name="gear" size={22} /><span>Settings and layout</span></button></li>
          <li><a href="/app/team/integrations" onClick={() => setPanel(null)}><HIcon name="layers" size={22} /><span>Integrations</span></a></li>
          <li><a href="/app/team" onClick={() => setPanel(null)}><HIcon name="user" size={22} /><span>Profile and team</span></a></li>
          <li><a href="/app/overview/calendar" onClick={() => setPanel(null)}><HIcon name="calendar" size={22} /><span>Calendar</span></a></li>
          <li><a href="/app/overview/inbox" onClick={() => setPanel(null)}><Icon name="overview" /><span>Approvals and inbox</span></a></li>
          <li><button type="button" onClick={signOut}><Icon name="signout" /><span>Sign out</span></button></li>
        </ul>
        <button type="button" className="mbm-btn" onClick={close}>Close</button>
      </dialog>

      <SettingsDialog open={panel === 'settings'} onClose={close} pref={pref} setPref={setPref} />
      <AiWorkspace open={panel === 'ai'} onClose={close} initialAgentId={initialAgentId} />
    </div>
  );
}

function SettingsDialog({ open, onClose, pref, setPref }: { open: boolean; onClose: () => void; pref: LayoutPref; setPref: (p: LayoutPref) => void }) {
  const ref = useModal(open, onClose);
  const [goal, setGoal] = useState<string>('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [d] = useResource<DashboardData>(open ? '/api/dashboard' : null);
  // Fill in the saved goal once it loads, but never over what the person has already typed.
  const touched = useRef(false);
  useEffect(() => {
    if (!open) { touched.current = false; setMsg(null); setGoal(''); return; }
    if (d.state === 'ready' && !touched.current) setGoal(String(d.data.metrics.callsDue.goal));
  }, [open, d]);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await put('/api/dashboard/settings', { dailyCallGoal: Number(goal) });
      setMsg({ ok: true, text: 'Saved. Calls due now counts down from this goal.' });
      window.dispatchEvent(new Event('mbm:refresh'));
    } catch (err) {
      setMsg({ ok: false, text: err instanceof ApiError ? err.failure.message : 'Could not save.' });
    }
  };
  return (
    <dialog ref={ref} className="mbm mbm-popover" aria-labelledby="mbm-set-h">
      <form onSubmit={save}>
        <h2 id="mbm-set-h">Settings</h2>
        <div className="mbm-field">
          <label htmlFor="mbm-goal">Daily cold-call goal</label>
          <input id="mbm-goal" type="number" inputMode="numeric" min={1} max={200} required value={goal} aria-describedby="mbm-goal-hint" onChange={(e) => { touched.current = true; setGoal(e.target.value); }} />
          <small id="mbm-goal-hint" className="mbm-muted">Calls due counts down as you record call outcomes in Outreach → Call Queue.</small>
        </div>
        <fieldset className="mbm-field mbm-seg-field">
          <legend>Layout on this device</legend>
          <div className="mbm-seg" role="radiogroup" aria-label="Layout on this device">
            {(['auto', 'mobile', 'desktop'] as const).map((p) => (
              <label key={p} className={pref === p ? 'on' : undefined}>
                <input type="radio" name="mbm-layout" value={p} checked={pref === p} onChange={() => setPref(p)} />
                <span>{p === 'auto' ? 'Automatic' : p === 'mobile' ? 'Mobile' : 'Desktop'}</span>
              </label>
            ))}
          </div>
          <small className="mbm-muted">Automatic uses the desktop command center on laptops and larger screens, and the phone layout on iPhone and iPad. Saved on this device only.</small>
        </fieldset>
        {msg ? <p className={msg.ok ? 'mbm-note ok' : 'mbm-note err'} role="status">{msg.text}</p> : null}
        <div className="mbm-actions"><button type="button" className="mbm-btn" onClick={onClose}>Close</button><button type="submit" className="mbm-btn primary">Save</button></div>
      </form>
    </dialog>
  );
}

/** The dashboard fed by GET /api/dashboard, refreshed when the tab returns to view. */
export function DashboardLive({ firstName, ceo = false }: { firstName: string; ceo?: boolean }) {
  const [r, reload] = useResource<DashboardData>('/api/dashboard');
  useEffect(() => {
    const again = () => { if (document.visibilityState === 'visible') reload(); };
    document.addEventListener('visibilitychange', again);
    window.addEventListener('mbm:refresh', reload);
    return () => { document.removeEventListener('visibilitychange', again); window.removeEventListener('mbm:refresh', reload); };
  }, [reload]);
  if (r.state === 'loading') return <DashboardSkeleton firstName={firstName} />;
  if (r.state === 'error') {
    return (
      <div className="mbm-dash">
        <section className="mbm-hello"><h1 tabIndex={-1}>Hello, {firstName}.</h1><p>Here’s what’s happening in your business.</p></section>
        <div className="mbm-card mbm-error" role="alert">
          <p><strong>Your dashboard couldn’t load.</strong></p>
          <p className="mbm-muted">{r.failure.message}</p>
          {'reference' in r.failure && r.failure.reference ? <p className="mbm-muted">Reference: <code>{r.failure.reference}</code></p> : null}
          <button type="button" className="mbm-btn" onClick={reload}>Try again</button>
        </div>
      </div>
    );
  }
  return <Dashboard data={r.data} firstName={firstName} today={<Today data={r.data} />} ceo={ceo ? <CeoPanel /> : undefined} />;
}
