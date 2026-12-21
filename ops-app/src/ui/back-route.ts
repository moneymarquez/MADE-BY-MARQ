// Back navigation for the ops app (issue #81). On iPhone, launched from the
// Home Screen, there is no browser back button, so every page below a
// top-level menu destination gets a "‹ Back" control. It goes to the
// previous in-app page when there is one, otherwise to the page's logical
// parent, and never leaves the app. Pure functions: tested in units.

/** Path segments that only group the segment after them (`/client/<id>`),
 *  so they are skipped when walking up to the parent page. */
const GROUPING = new Set(['client', 'call', 'lead', 'channel', 'person', 'project', 'takeover']);

/** Parents that are not simply "one level up". */
const PARENT_OVERRIDES: Array<[RegExp, string]> = [
  [/^\/app\/outreach\/client\/[^/]+$/, '/app/outreach/companies'],
  [/^\/app\/outreach\/call\/(lead\/)?[^/]+$/, '/app/outreach/calls'],
  [/^\/app\/outreach\/pool$/, '/app/outreach/find'],
];

/** The logical parent of an ops route, or null for top-level menu
 *  destinations (`/app/outreach`, `/app/projects`, …) and anything outside
 *  `/app`. Query and hash are ignored. */
export function parentRoute(path: string): string | null {
  const clean = path.split(/[?#]/)[0]!.replace(/\/+$/, '');
  if (!clean.startsWith('/app/')) return null;
  for (const [re, to] of PARENT_OVERRIDES) if (re.test(clean)) return to;
  const seg = clean.slice('/app/'.length).split('/').filter(Boolean);
  if (seg.length <= 1) return null;
  seg.pop();
  while (seg.length > 1 && GROUPING.has(seg[seg.length - 1]!)) seg.pop();
  const section = seg[0] === 'home' ? 'overview' : seg[0];
  return `/app/${[section, ...seg.slice(1)].join('/')}`;
}

/** How many in-app pages sit behind the current history entry. `navigate`
 *  stores it in history.state; entries it did not create count as 0. */
export function historyDepth(state: unknown): number {
  const d = state && typeof state === 'object' ? (state as { mbmDepth?: unknown }).mbmDepth : undefined;
  return typeof d === 'number' && Number.isFinite(d) && d > 0 ? Math.floor(d) : 0;
}

export type BackAction = { kind: 'history' } | { kind: 'route'; to: string };

/** What the Back control does: step back through in-app history when there
 *  is some, else open the parent route (deep link, fresh Home Screen launch). */
export function backAction(path: string, state: unknown): BackAction | null {
  const parent = parentRoute(path);
  if (!parent) return null;
  return historyDepth(state) > 0 ? { kind: 'history' } : { kind: 'route', to: parent };
}
