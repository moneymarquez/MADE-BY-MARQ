/** Menu icons: names from `home-icons.tsx` (kept as a plain union so this
 *  file stays free of JSX and can be unit tested on the server side). */
export type MenuIcon = 'home' | 'trend' | 'leads' | 'layers' | 'users' | 'phone' | 'calendar' | 'bars' | 'star';

/* Interface v3 (master brief v3, step A): one OS, a five-area menu per role.
   Owners and managers: Home, Sales, Clients, Management, Workforce. Reps
   (staff): Today, Power Hour, Follow-ups, My pipeline, Training. Every link is
   a page that already works; no URL moved, so bookmarks and old links still
   open the same screen. The same list feeds the desktop rail (the open area
   lists its pages; the others show them in a flyout on mouse hover), the
   phone tab bar, the in-section pills and the ☰ menu. `section` is the access
   key checked against the person's role; `senior` pages are for owners and
   managers. Client marketing and growth operations sit under Management. */
export interface MenuLink { key: string; label: string; href: string; section: string; senior?: boolean; also?: RegExp }
export interface MenuTab { key: string; label: string; icon: MenuIcon; href: string; items: MenuLink[]; also?: RegExp }

const ch = (k: string) => `/app/outreach/channel/${k}`;
const HOME = /^\/app(\/home)?\/?$/;
const L = {
  today: { key: 'today', label: 'Today', href: '/app/overview', section: 'overview', also: HOME },
  inbox: { key: 'inbox', label: 'Approvals & inbox', href: '/app/overview/inbox', section: 'overview' },
  calendar: { key: 'calendar', label: 'Calendar', href: '/app/overview/calendar', section: 'overview' },
  power: { key: 'power-hour', label: 'Power Hour', href: '/app/outreach/calls', section: 'outreach', also: /^\/app\/outreach\/call\// },
  followUps: { key: 'follow-ups', label: 'Follow-ups', href: '/app/outreach/follow-ups', section: 'outreach' },
  pipeline: { key: 'pipeline', label: 'Pipeline', href: '/app/outreach/pipeline', section: 'outreach', also: /^\/app\/outreach\/(leads|companies)(\/|$)/ },
  pool: { key: 'pool', label: 'Lead pool', href: '/app/outreach/pool', section: 'outreach' },
  approve: { key: 'approve', label: 'Approve new leads', href: '/app/outreach/approve', section: 'outreach' },
  find: { key: 'find', label: 'Find leads', href: '/app/outreach/find', section: 'outreach' },
  email: { key: 'email', label: 'Cold email', href: ch('business_prospecting'), section: 'outreach' },
  inquiries: { key: 'inquiries', label: 'Website inquiries', href: ch('website_inquiries'), section: 'outreach' },
  scorecard: { key: 'scorecard', label: 'Scorecard', href: '/app/outreach/analytics', section: 'outreach', also: /^\/app\/outreach\/scoreboard/ },
  pitches: { key: 'pitches', label: 'Pitches', href: '/app/outreach/pitches', section: 'outreach' },
  profiles: { key: 'profiles', label: 'Client profiles', href: '/app/onboarding', section: 'onboarding', also: /^\/app\/outreach\/client\// },
  projects: { key: 'projects', label: 'Projects', href: '/app/projects', section: 'projects' },
  studio: { key: 'studio', label: 'Studio', href: '/app/studio', section: 'studio' },
  taskdesk: { key: 'taskdesk', label: 'Task Desk', href: '/app/taskdesk', section: 'taskdesk' },
  growth: { key: 'growth-plans', label: 'Growth plans', href: '/app/scaling-map', section: 'scaling-map' },
  billing: { key: 'billing', label: 'Billing & pricing', href: '/app/billing', section: 'billing' },
  analytics: { key: 'analytics', label: 'Analytics', href: '/app/analytics', section: 'analytics' },
  integrations: { key: 'integrations', label: 'Integrations', href: '/app/team/integrations', section: 'team', senior: true },
  social: { key: 'social', label: 'Social & content', href: ch('organic_marketing'), section: 'outreach' },
  ads: { key: 'ads', label: 'Paid ads', href: ch('paid_advertising'), section: 'outreach' },
  referrals: { key: 'referrals', label: 'Referrals', href: ch('referrals'), section: 'outreach' },
  people: { key: 'people', label: 'People', href: '/app/team', section: 'team' },
  ai: { key: 'ai', label: 'AI workforce', href: '/app/team/ai', section: 'team', senior: true },
  autonomy: { key: 'autonomy', label: 'Agent settings', href: '/app/outreach/autonomy', section: 'outreach', senior: true },
  academy: { key: 'academy', label: 'Academy', href: '/app/team/academy', section: 'team' },
  recruiting: { key: 'recruiting', label: 'Recruiting', href: ch('recruitment'), section: 'outreach' },
} satisfies Record<string, MenuLink>;

/** Owners and managers. */
export const MENU: MenuTab[] = [
  { key: 'home', label: 'Home', icon: 'home', href: '/app/overview', also: HOME, items: [L.today, L.inbox, L.calendar] },
  { key: 'sales', label: 'Sales', icon: 'trend', href: '/app/outreach/calls', also: /^\/app\/outreach\/?$/,
    items: [L.power, L.followUps, L.pipeline, L.pool, L.approve, L.find, L.email, L.inquiries, L.scorecard, L.pitches] },
  { key: 'clients', label: 'Clients', icon: 'leads', href: '/app/onboarding', items: [L.profiles, L.projects, L.studio, L.taskdesk] },
  { key: 'management', label: 'Management', icon: 'layers', href: '/app/scaling-map',
    items: [L.growth, L.billing, L.analytics, L.integrations, L.social, L.ads, L.referrals] },
  { key: 'workforce', label: 'Workforce', icon: 'users', href: '/app/team', items: [L.people, L.ai, L.autonomy, L.academy, L.recruiting] },
];

/** Reps (staff): their own selling work. Every other page they could open
 *  before still opens at its address; it is just not in the menu. */
export const REP_MENU: MenuTab[] = [
  { key: 'home', label: 'Today', icon: 'home', href: '/app/overview', also: HOME, items: [L.today, L.inbox, L.calendar] },
  { key: 'power-hour', label: 'Power Hour', icon: 'phone', href: '/app/outreach/calls', also: /^\/app\/outreach\/?$/,
    items: [L.power, L.pool, L.approve, L.find, L.email, L.inquiries, L.pitches] },
  { key: 'follow-ups', label: 'Follow-ups', icon: 'calendar', href: '/app/outreach/follow-ups', items: [L.followUps] },
  { key: 'pipeline', label: 'My pipeline', icon: 'bars', href: '/app/outreach/pipeline', items: [{ ...L.pipeline, label: 'My pipeline' }, L.scorecard, L.profiles, L.projects, L.studio, L.taskdesk] },
  { key: 'training', label: 'Training', icon: 'star', href: '/app/team/academy', items: [L.academy, L.people] },
];

/** The menu for a role, before access filtering. */
export const menuOf = (role: string) => (role === 'staff' ? REP_MENU : MENU);

/** The tabs and pages this person may open. */
export function menuFor(allowed: (section: string) => boolean, senior: boolean, role = senior ? 'owner' : 'staff'): MenuTab[] {
  return menuOf(role).map((t) => ({ ...t, items: t.items.filter((i) => allowed(i.section) && (senior || !i.senior)) }))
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
