import type { IconName } from './icons';

// Section groups for the ops navigation (DEV-020 previews, 03 §1).

export interface NavItem { key: string; label: string; icon: IconName }
export interface NavGroup { title: string; items: NavItem[] }

/** Section groups in display order. Billing (DEV-040) is owner and
 *  manager only (D-11, D-35 A). Agents joins its group when it ships. */
export const NAV_GROUPS: NavGroup[] = [
  { title: 'Today', items: [{ key: 'overview', label: 'Overview', icon: 'overview' }, { key: 'scaling-map', label: 'Scaling Map', icon: 'map' }] },
  { title: 'Sell', items: [{ key: 'outreach', label: 'Outreach', icon: 'outreach' }] },
  { title: 'Deliver', items: [{ key: 'onboarding', label: 'Onboarding', icon: 'onboarding' }, { key: 'projects', label: 'Projects', icon: 'projects' }, { key: 'taskdesk', label: 'Task Desk', icon: 'taskdesk' }] },
  { title: 'Business', items: [{ key: 'billing', label: 'Billing', icon: 'billing' }, { key: 'analytics', label: 'Analytics', icon: 'analytics' }, { key: 'team', label: 'Team', icon: 'team' }] },
];

/** Shown in the phone bottom bar, before "More". */
export const QUICK = ['overview', 'outreach', 'projects'];

export const groupOf = (key: string) => NAV_GROUPS.find((g) => g.items.some((i) => i.key === key))?.title ?? null;
