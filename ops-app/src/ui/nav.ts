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

/* The five-tab menu (Dec 24, owner): Home, Leads, Clients, Marketing,
   Admin. The same list feeds the desktop rail (the open tab lists its pages,
   the others show them in a flyout on mouse hover), the phone tab bar, the
   in-section pills and the ☰ menu. `section` is the access key checked
   against the person's role; `senior` pages are for owners and managers. */
export interface MenuLink { key: string; label: string; href: string; section: string; senior?: boolean; also?: RegExp }
export interface MenuTab { key: string; label: string; icon: 'home' | 'leads' | 'users' | 'trend' | 'gear'; href: string; items: MenuLink[]; also?: RegExp }

const ch = (k: string) => `/app/outreach/channel/${k}`;
export const MENU: MenuTab[] = [
  { key: 'home', label: 'Home', icon: 'home', href: '/app/overview', also: /^\/app(\/home)?\/?$/, items: [
    { key: 'today', label: 'Today', href: '/app/overview', section: 'overview', also: /^\/app(\/home)?\/?$/ },
    { key: 'inbox', label: 'Approvals & inbox', href: '/app/overview/inbox', section: 'overview' },
    { key: 'calendar', label: 'Calendar', href: '/app/overview/calendar', section: 'overview' },
  ] },
  { key: 'leads', label: 'Leads', icon: 'leads', href: '/app/outreach/calls', also: /^\/app\/outreach\/?$/, items: [
    { key: 'calls', label: 'Call queue', href: '/app/outreach/calls', section: 'outreach', also: /^\/app\/outreach\/call\// },
    { key: 'approve', label: 'Approve new leads', href: '/app/outreach/approve', section: 'outreach' },
    { key: 'follow-ups', label: 'Follow-ups', href: '/app/outreach/follow-ups', section: 'outreach' },
    { key: 'email', label: 'Cold email', href: ch('business_prospecting'), section: 'outreach' },
    { key: 'find', label: 'Find leads', href: '/app/outreach/find', section: 'outreach' },
    { key: 'pool', label: 'Lead pool', href: '/app/outreach/pool', section: 'outreach' },
    { key: 'pipeline', label: 'Pipeline', href: '/app/outreach/pipeline', section: 'outreach', also: /^\/app\/outreach\/(leads|companies)(\/|$)/ },
    { key: 'pitches', label: 'Pitches', href: '/app/outreach/pitches', section: 'outreach' },
  ] },
  { key: 'clients', label: 'Clients', icon: 'users', href: '/app/onboarding', items: [
    { key: 'profiles', label: 'Client profiles', href: '/app/onboarding', section: 'onboarding', also: /^\/app\/outreach\/client\// },
    { key: 'studio', label: 'Studio', href: '/app/studio', section: 'studio' },
    { key: 'projects', label: 'Projects', href: '/app/projects', section: 'projects' },
    { key: 'scaling-map', label: 'Scaling Map', href: '/app/scaling-map', section: 'scaling-map' },
    { key: 'taskdesk', label: 'Task Desk', href: '/app/taskdesk', section: 'taskdesk' },
    { key: 'billing', label: 'Billing & plans', href: '/app/billing', section: 'billing' },
  ] },
  { key: 'marketing', label: 'Marketing', icon: 'trend', href: ch('website_inquiries'), items: [
    { key: 'inquiries', label: 'Website inquiries', href: ch('website_inquiries'), section: 'outreach' },
    { key: 'social', label: 'Social & content', href: ch('organic_marketing'), section: 'outreach' },
    { key: 'ads', label: 'Paid ads', href: ch('paid_advertising'), section: 'outreach' },
    { key: 'referrals', label: 'Referrals', href: ch('referrals'), section: 'outreach' },
  ] },
  { key: 'admin', label: 'Admin', icon: 'gear', href: '/app/analytics', items: [
    { key: 'analytics', label: 'Analytics', href: '/app/analytics', section: 'analytics' },
    { key: 'scoreboard', label: 'Call scoreboard', href: '/app/outreach/analytics', section: 'outreach', also: /^\/app\/outreach\/scoreboard/ },
    { key: 'team', label: 'Team', href: '/app/team', section: 'team' },
    { key: 'integrations', label: 'Integrations', href: '/app/team/integrations', section: 'team', senior: true },
    { key: 'autonomy', label: 'Agent settings', href: '/app/outreach/autonomy', section: 'outreach', senior: true },
    { key: 'recruiting', label: 'Recruiting', href: ch('recruitment'), section: 'outreach' },
  ] },
];

/** The tabs and pages this person may open. */
export function menuFor(allowed: (section: string) => boolean, senior: boolean): MenuTab[] {
  return MENU.map((t) => ({ ...t, items: t.items.filter((i) => allowed(i.section) && (senior || !i.senior)) }))
    .filter((t) => t.items.length)
    .map((t) => (t.items.some((i) => i.href === t.href) ? t : { ...t, href: t.items[0].href }));
}

/** The page the path belongs to: the longest matching link wins. */
export function activeIn(menu: MenuTab[], path: string): { tab: MenuTab | null; link: MenuLink | null } {
  const p = path.replace(/\/+$/, '') || '/';
  let best: { tab: MenuTab; link: MenuLink; n: number } | null = null;
  for (const tab of menu) {
    for (const link of tab.items) {
      const n = p === link.href || p.startsWith(`${link.href}/`) ? link.href.length : link.also?.test(p) ? 1 : 0;
      if (n && (!best || n > best.n)) best = { tab, link, n };
    }
  }
  if (best) return { tab: best.tab, link: best.link };
  return { tab: menu.find((t) => t.also?.test(p)) ?? null, link: null };
}
