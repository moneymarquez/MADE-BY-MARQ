// Line icons for the ops navigation (24px grid, 1.9 stroke), the same
// drawings as the DEV-020 previews. Decorative: every use sits next to a
// text label, so they are hidden from assistive technology.

export type IconName = 'overview' | 'outreach' | 'onboarding' | 'projects' | 'billing' | 'analytics' | 'agents' | 'team' | 'map' | 'taskdesk' | 'signout' | 'more';

const PATHS: Record<Exclude<IconName, 'more'>, string> = {
  overview: 'M4 13h6V4H4zM14 20h6v-9h-6zM4 20h6v-3H4zM14 4v3h6V4z',
  outreach: 'M4 5h4v14H4zM10 5h4v9h-4zM16 5h4v6h-4z',
  onboarding: 'M5 12l4 4 10-10',
  projects: 'M3 7h18v12H3zM8 7V4h8v3',
  billing: 'M3 10h18M7 15h4',
  analytics: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  agents: 'M12 4v4M9 13h.01M15 13h.01',
  team: 'M3 20c0-3 3-5 6-5s6 2 6 5M17 11a3 3 0 1 0 0-6M21 20c0-2-1-4-3-4.5',
  map: 'M9 4L3 6v14l6-2 6 2 6-2V4l-6 2-6-2zM9 4v14M15 6v14',
  signout: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10',
  taskdesk: 'M9 4h6v3H9zM6 6H5v15h14V6h-1M9 12h6M9 16h4',
};

export function Icon({ name }: { name: IconName }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {name === 'more' ? (
        <><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></>
      ) : name === 'onboarding' ? (
        <><path d={PATHS.onboarding} /><path d="M4 4h16v16H4z" opacity=".35" /></>
      ) : name === 'billing' ? (
        <><rect x="3" y="6" width="18" height="13" rx="2" /><path d={PATHS.billing} /></>
      ) : name === 'agents' ? (
        <><rect x="5" y="8" width="14" height="11" rx="3" /><path d={PATHS.agents} /></>
      ) : name === 'team' ? (
        <><circle cx="9" cy="8" r="3" /><path d={PATHS.team} /></>
      ) : <path d={PATHS[name]} />}
    </svg>
  );
}
