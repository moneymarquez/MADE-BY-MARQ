import type { ReactNode, Ref } from 'react';
import { Icon } from './icons';
import { NAV_GROUPS, QUICK } from './nav';
import wordmarkUrl from './assets/wordmark-charcoal.png';
import markUrl from './assets/marq-mark-128.png';

// The ops shell from the approved DEV-020 previews (OT-DESIGN-01): a grouped
// sidebar on desktop (≥1100px), a 72px icon rail on tablet (700–1099px) and
// a bottom bar with a "More" sheet on phones (<700px). One <nav> holds every
// section at every size; the bottom bar only repeats the most used ones.

export function Wordmark({ className }: { className?: string }) {
  return <img className={className} src={wordmarkUrl} width={640} height={148} alt="Made by Marq" />;
}

export function ModePill({ mode }: { mode: string }) {
  return mode === 'live' ? null : <span className="mode">Test mode</span>;
}

const initials = (name: string) => {
  const parts = name.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? parts[0]?.[1] ?? '')).toUpperCase() || '?';
};

export function SideNav({ allowed, current, open, who, role, mode, signOut }: {
  allowed: (key: string) => boolean; current: string; open: boolean; who: string; role: string; mode: string; signOut: ReactNode;
}) {
  return (
    <aside className={open ? 'side open' : 'side'} id="side">
      <a className="side-brand" href="/app/overview" aria-label="Made by Marq ops, Overview">
        <img className="word" src={wordmarkUrl} width={640} height={148} alt="" />
        <img className="mark" src={markUrl} width={40} height={40} alt="" />
      </a>
      <nav id="nav" aria-label="Sections">
        {NAV_GROUPS.map((g) => {
          const items = g.items.filter((i) => allowed(i.key));
          return items.length ? (
            <div className="navgroup" key={g.title}>
              <h2>{g.title}</h2>
              <ul className="nav">
                {items.map((i) => (
                  <li key={i.key}>
                    <a href={`/app/${i.key}`} aria-current={i.key === current ? 'page' : undefined}><Icon name={i.icon} /><span className="t">{i.label}</span></a>
                  </li>
                ))}
              </ul>
            </div>
          ) : null;
        })}
      </nav>
      <div className="me">
        <span className="avatar" aria-hidden="true">{initials(who)}</span>
        <span className="who" title={who}>{who}<br /><span className="muted small">{role.charAt(0).toUpperCase() + role.slice(1)}</span></span>
        <ModePill mode={mode} />
        {signOut}
      </div>
    </aside>
  );
}

export function BottomBar({ allowed, current, moreOpen, onMore, moreRef }: {
  allowed: (key: string) => boolean; current: string; moreOpen: boolean; onMore: () => void; moreRef?: Ref<HTMLButtonElement>;
}) {
  const items = NAV_GROUPS.flatMap((g) => g.items).filter((i) => QUICK.includes(i.key) && allowed(i.key));
  return (
    <div className="bottombar">
      <nav aria-label="Quick links">
        {items.map((i) => (
          <a key={i.key} href={`/app/${i.key}`} aria-current={i.key === current && !moreOpen ? 'page' : undefined}><Icon name={i.icon} /><span>{i.label}</span></a>
        ))}
      </nav>
      <button type="button" ref={moreRef} className="more" aria-expanded={moreOpen} aria-controls="side" onClick={onMore}><Icon name="more" /><span>More</span></button>
    </div>
  );
}
