import type { IconName } from './icons';

// Global internal navigation (master brief §2, Dec 11): Overview, Outreach,
// Clients (Onboarding, Studio, Billing), Analytics, Team. Studio holds
// Projects, Scaling Map and Task Desk. The AI workspace is the bot icon in
// the header; settings and integrations sit behind the profile icon. There is
// no bottom bar. The same list feeds the phone menu and the desktop sidebar.

export interface NavItem { key: string; label: string; icon: IconName; children?: NavItem[] }
export interface NavGroup { title: string | null; items: NavItem[] }

export const NAV_GROUPS: NavGroup[] = [
  { title: null, items: [{ key: 'overview', label: 'Overview', icon: 'overview' }, { key: 'outreach', label: 'Outreach', icon: 'outreach' }] },
  { title: 'Clients', items: [
    { key: 'onboarding', label: 'Onboarding', icon: 'onboarding' },
    { key: 'studio', label: 'Studio', icon: 'projects', children: [
      { key: 'projects', label: 'Projects', icon: 'projects' },
      { key: 'scaling-map', label: 'Scaling Map', icon: 'map' },
      { key: 'taskdesk', label: 'Task Desk', icon: 'taskdesk' },
    ] },
    { key: 'billing', label: 'Billing', icon: 'billing' },
  ] },
  { title: null, items: [{ key: 'analytics', label: 'Analytics', icon: 'analytics' }, { key: 'team', label: 'Team', icon: 'team' }] },
];

/** Every route key with its label and the menu group it belongs to. */
export const NAV_INDEX: Record<string, { label: string; group: string | null; parent: string | null }> = {};
for (const g of NAV_GROUPS) {
  for (const i of g.items) {
    NAV_INDEX[i.key] = { label: i.label, group: g.title, parent: null };
    for (const c of i.children ?? []) NAV_INDEX[c.key] = { label: c.label, group: g.title, parent: i.key };
  }
}

/** The group or parent shown above a page title ("Clients", "Studio"). */
export const groupOf = (key: string) => {
  const n = NAV_INDEX[key];
  if (!n) return null;
  return n.parent ? NAV_INDEX[n.parent].label : n.group;
};
