import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import '@fontsource-variable/inter/index.css';
import './home.css';
import './home-layout.css';
import { HIcon } from './home-icons';
import { Icon } from './icons';
import { NAV_GROUPS } from './nav';
import { AiWorkspace } from './ai-workspace';
import { Dashboard, DashboardSkeleton, type DashboardData } from './dashboard';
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

export function HomeShell({ user, allowed, signOut, children, initialAgentId = null }: {
  user: HomeUser; allowed: (key: string) => boolean; signOut: () => void; children: ReactNode; initialAgentId?: string | null;
}) {
  const [panel, setPanel] = useState<null | 'menu' | 'ai' | 'profile' | 'settings'>(initialAgentId ? 'ai' : null);
  const opener = useRef<HTMLElement | null>(null);
  const open = (p: 'menu' | 'ai' | 'profile' | 'settings') => (e?: { currentTarget: HTMLElement }) => { opener.current = e?.currentTarget ?? null; setPanel(p); };
  const close = useCallback(() => { setPanel(null); requestAnimationFrame(() => opener.current?.focus()); }, []);
  const menu = useModal(panel === 'menu', close);
  const profile = useModal(panel === 'profile', close);
  return (
    <div className="mbm mbm-app">
      <a className="mbm-skip" href="#mbm-main">Skip to content</a>
      <header className="mbm-header">
        <div className="mbm-header-in">
          <button type="button" className="mbm-icon-btn" aria-label="Menu" aria-haspopup="dialog" aria-expanded={panel === 'menu'} onClick={open('menu')}><HIcon name="menu" size={26} stroke={1.9} /></button>
          <a className="mbm-logo" href="/app/home" aria-label="Made by Marq, home"><img src={wordmarkUrl} width={640} height={148} alt="" /></a>
          <span className="mbm-header-right">
            <button type="button" className="mbm-icon-btn" aria-label="AI workspace" aria-haspopup="dialog" aria-expanded={panel === 'ai'} onClick={open('ai')}><HIcon name="bot" size={31} stroke={1.6} /></button>
            <button type="button" className="mbm-icon-btn mbm-avatar" aria-label="Your profile" aria-haspopup="dialog" aria-expanded={panel === 'profile'} onClick={open('profile')}><HIcon name="user" size={30} stroke={1.5} /></button>
          </span>
        </div>
      </header>

      <main id="mbm-main" className="mbm-main" tabIndex={-1}>{children}</main>

      <dialog ref={menu} className="mbm mbm-drawer" aria-label="Menu">
        <div className="mbm-drawer-head">
          <img src={wordmarkUrl} width={640} height={148} alt="Made by Marq" />
          <button type="button" className="mbm-icon-btn" aria-label="Close menu" onClick={close}><HIcon name="close" size={22} /></button>
        </div>
        <nav aria-label="Sections">
          <ul className="mbm-navlist">
            <li><a href="/app/home" aria-current="page"><HIcon name="home" size={22} /><span>Home</span></a></li>
          </ul>
          {NAV_GROUPS.map((g) => {
            const items = g.items.filter((i) => allowed(i.key));
            return items.length ? (
              <div key={g.title} className="mbm-navgroup">
                <h2>{g.title}</h2>
                <ul className="mbm-navlist">
                  {items.map((i) => <li key={i.key}><a href={`/app/${i.key}`}><Icon name={i.icon} /><span>{i.label}</span></a></li>)}
                </ul>
              </div>
            ) : null;
          })}
        </nav>
      </dialog>

      <dialog ref={profile} className="mbm mbm-popover" aria-labelledby="mbm-prof-h">
        <h2 id="mbm-prof-h">{user.displayName ?? user.email}</h2>
        <p className="mbm-muted">{user.role.charAt(0).toUpperCase() + user.role.slice(1)} · {user.mode === 'live' ? 'Live' : 'Test mode'}</p>
        <ul className="mbm-navlist">
          <li><button type="button" onClick={() => setPanel('settings')}><HIcon name="gear" size={22} /><span>Settings</span></button></li>
          <li><a href="/app/team"><HIcon name="user" size={22} /><span>Profile and team</span></a></li>
          <li><a href="/app/overview"><Icon name="overview" /><span>Classic overview</span></a></li>
          <li><button type="button" onClick={signOut}><Icon name="signout" /><span>Sign out</span></button></li>
        </ul>
        <button type="button" className="mbm-btn" onClick={close}>Close</button>
      </dialog>

      <SettingsDialog open={panel === 'settings'} onClose={close} />
      <AiWorkspace open={panel === 'ai'} onClose={close} initialAgentId={initialAgentId} />
    </div>
  );
}

function SettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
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
        <label className="mbm-field">
          <span>Daily cold-call goal</span>
          <input type="number" inputMode="numeric" min={1} max={200} required value={goal} onChange={(e) => { touched.current = true; setGoal(e.target.value); }} />
          <small className="mbm-muted">Calls due counts down as you record call outcomes in Outreach → Call Queue.</small>
        </label>
        {msg ? <p className={msg.ok ? 'mbm-note ok' : 'mbm-note err'} role="status">{msg.text}</p> : null}
        <div className="mbm-actions"><button type="button" className="mbm-btn" onClick={onClose}>Close</button><button type="submit" className="mbm-btn primary">Save</button></div>
      </form>
    </dialog>
  );
}

/** The dashboard fed by GET /api/dashboard, refreshed when the tab returns to view. */
export function DashboardLive({ firstName }: { firstName: string }) {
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
  return <Dashboard data={r.data} firstName={firstName} />;
}
