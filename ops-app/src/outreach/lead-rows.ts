import type { IosIconName, Tone } from '../ui/ios';
import { label } from '../lib';

// #87 / #88: turns a lead's findings and checks into the review card's
// "Problems found", "What's working" and "Not checked" rows (DESIGN.md
// 3.8, 3.9). Nothing is dropped: every finding and every check lands in one
// of the three lists, with its evidence state when it isn't a plain
// observation. Titles, icons and one-line subtitles follow the mockup; the full
// observed text stays on each row as its tooltip. Red marks the severe problems (can't book,
// can't tap to call, no working website), orange the rest, as in the mockup.

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface LeadRow { key: string; title: string; subtitle?: string; icon: IosIconName; tone: Tone; source?: string | null; value?: string; full?: string; finding?: any }

/** One-line subtitles in the mockup's style, written from each recipe's
 *  observed text without the page names. The full observed sentence stays
 *  on the row (tooltip) and in full on the Showcase. Recipes whose text is
 *  already short and specific (profile, reviews, quoted wording) use it as is. */
const SHORT: Record<string, string> = {
  after_hours_route: 'No form or booking link on the site',
  booking_link_broken: 'A booking link on the site doesn’t work',
  tap_to_call: 'Phone number isn’t a call link on mobile',
  no_website: 'Listed with a phone number and no website',
  credible_site: 'The listed website didn’t load on two checks',
  mobile_viewport: 'Phones get the desktop layout',
  hours_conflict: 'Site and listing show different hours',
  emergency_not_explicit: 'No after-hours number or instructions',
  service_area: 'No list of towns they serve',
  phone_conflict: 'Site and listing show different numbers',
  form_setup_copy: 'The form shows setup text to customers',
  install_vs_repair: 'The request form only asks about repairs',
  photo_estimate: 'No way to send photos for a quote',
};

const FINDING: Record<string, { title: string; icon: IosIconName; tone: Tone; order: number }> = {
  after_hours_route: { title: 'No online booking', icon: 'cal', tone: 'red', order: 0 },
  booking_link_broken: { title: 'Booking link broken', icon: 'cal', tone: 'red', order: 0 },
  tap_to_call: { title: 'No tap-to-call', icon: 'tap', tone: 'red', order: 1 },
  no_website: { title: 'No website', icon: 'globe', tone: 'red', order: 2 },
  credible_site: { title: 'Website doesn’t load', icon: 'globe', tone: 'red', order: 2 },
  mobile_viewport: { title: 'No mobile layout', icon: 'mobile', tone: 'org', order: 5 },
  hours_conflict: { title: 'Hours don’t match', icon: 'clock', tone: 'org', order: 7 },
  emergency_not_explicit: { title: 'No after-hours help', icon: 'clock', tone: 'org', order: 7 },
  capacity_wording: { title: 'Availability wording', icon: 'clock', tone: 'org', order: 7 },
  service_area: { title: 'No service area listed', icon: 'pin', tone: 'org', order: 9 },
  phone_conflict: { title: 'Phone numbers don’t match', icon: 'tap', tone: 'org', order: 10 },
  form_setup_copy: { title: 'Form shows setup text', icon: 'globe', tone: 'org', order: 10 },
  install_vs_repair: { title: 'Form only asks about repairs', icon: 'globe', tone: 'org', order: 10 },
  photo_estimate: { title: 'No way to send photos', icon: 'globe', tone: 'org', order: 10 },
  profile_match: { title: 'Google profile', icon: 'star', tone: 'org', order: 11 },
  proof_cadence: { title: 'Review activity', icon: 'star', tone: 'org', order: 11 },
};

/** Checks: [problem title, problem subtitle (mockup wording), icon, tone, order, findings that already cover it]. */
const CHECK_PROBLEM: Record<string, [string, string, IosIconName, Tone, number, string[]]> = {
  online_booking: ['No online booking', 'No form or booking link on the site', 'cal', 'red', 0, ['after_hours_route', 'booking_link_broken']],
  tap_to_call: ['No tap-to-call', 'Phone number isn’t a call link on mobile', 'tap', 'red', 1, ['tap_to_call']],
  website_presence: ['No website', '', 'globe', 'red', 2, ['no_website']],
  mobile_viewport: ['No mobile layout', 'Phones get the desktop layout', 'mobile', 'org', 5, ['mobile_viewport']],
  https: ['No HTTPS', 'The site isn’t served over HTTPS', 'lock', 'org', 6, []],
  hours: ['No hours shown', 'Visitors can’t see when they’re open', 'clock', 'org', 7, ['hours_conflict']],
  socials: ['No social links', 'No profiles linked from the site', 'share', 'org', 8, []],
};
const CHECK_WORKING: Record<string, [string, IosIconName]> = {
  site_reachable: ['Site loads', 'globe'], mobile_viewport: ['Mobile layout', 'mobile'], https: ['HTTPS', 'lock'], online_booking: ['Online booking', 'cal'],
  tap_to_call: ['Tap-to-call', 'tap'], hours: ['Hours shown', 'clock'], socials: ['Social links', 'share'], website_presence: ['Website listed', 'globe'],
};
export const CHECK_LABEL: Record<string, string> = {
  website_presence: 'Website', online_booking: 'Online booking', mobile_viewport: 'Mobile layout', tap_to_call: 'Tap to call', https: 'HTTPS', socials: 'Social links', hours: 'Hours shown', site_reachable: 'Site loads', listed_rating: 'Listed rating',
};
const STATE_LABEL: Record<string, string> = { confirmed: 'confirmed', observed: 'observed', unknown: 'unknown', unavailable: 'unavailable', not_applicable: 'not applicable' };
const ORDER = ['website_presence', 'online_booking', 'site_reachable', 'mobile_viewport', 'tap_to_call', 'https', 'listed_rating', 'socials', 'hours'];

/** The plain line for a check that couldn't be judged (kept from the old card). */
function unknownLine(k: string, c: any): string {
  if (k === 'site_reachable') return c.state === 'unavailable' ? `Did not load (${c.outcome}) · not proof it is missing` : 'Not checked (research off)';
  return STATE_LABEL[c.state] ? STATE_LABEL[c.state][0].toUpperCase() + STATE_LABEL[c.state].slice(1) : c.state;
}

/** Problem vs working vs not checked for one check. */
function kind(k: string, c: any): 'problem' | 'working' | 'unknown' | 'skip' {
  if (k === 'listed_rating') return c.rating != null ? 'working' : 'unknown';
  if (c.state === 'unknown' || c.state === 'unavailable') return 'unknown';
  if (k === 'site_reachable') return 'working';
  if (k === 'website_presence') return c.state === 'not_applicable' ? 'working' : 'problem';
  if ('present' in c) return c.present ? 'working' : 'problem';
  if ('https' in c) return c.https ? 'working' : 'problem';
  return 'unknown';
}

export function leadRows(card: { findings?: any[]; checks?: Record<string, any> }) {
  const findings = card.findings ?? [];
  const checks = card.checks ?? {};
  const recipes = new Set(findings.map((f) => f.recipe));
  const problems: (LeadRow & { order: number })[] = findings.map((f, i) => {
    const m = FINDING[f.recipe] ?? { title: label(f.recipe), icon: 'globe' as IosIconName, tone: 'org' as Tone, order: 12 };
    return { key: f.id ?? `f${i}-${f.recipe}`, title: m.title, subtitle: SHORT[f.recipe] ?? f.observed, full: f.observed, icon: m.icon, tone: m.tone, source: f.source_url, order: m.order, finding: f };
  });
  const working: LeadRow[] = [];
  const unknown: LeadRow[] = [];
  for (const k of ORDER) {
    const c = checks[k];
    if (!c) continue;
    const t = kind(k, c);
    const extra = c.state === 'confirmed' ? ' · confirmed' : '';
    if (t === 'problem') {
      const p = CHECK_PROBLEM[k];
      if (!p || p[5].some((r) => recipes.has(r))) continue;
      const sub = k === 'website_presence'
        ? (c.state === 'confirmed' ? `No website · confirmed by ${(c.sources ?? []).length} sources` : 'No website listed · one source (unverified)')
        : `${p[1]}${extra}`;
      problems.push({ key: `c-${k}`, title: p[0], subtitle: sub, icon: p[2], tone: p[3], order: p[4] });
    } else if (t === 'working') {
      if (k === 'listed_rating') {
        working.push({ key: k, title: `${c.rating} ★ · ${c.review_count ?? 'unknown'} reviews`, icon: 'star', tone: 'grn', value: c.source === 'gmaps' ? 'Google Maps' : String(c.source ?? '') });
        continue;
      }
      // "Website listed" says nothing more once the site is known to load.
      if (k === 'website_presence' && checks.site_reachable && kind('site_reachable', checks.site_reachable) === 'working') continue;
      const w = CHECK_WORKING[k];
      if (!w) continue;
      const v = k === 'online_booking' && c.platforms?.length ? c.platforms.map(label).join(', ') : 'Yes';
      working.push({ key: k, title: w[0], icon: w[1], tone: 'grn', value: `${v}${extra}` });
    } else if (t === 'unknown') {
      unknown.push({ key: k, title: CHECK_LABEL[k] ?? label(k), icon: 'globe', tone: 'org', value: unknownLine(k, c) });
    }
  }
  problems.sort((a, b) => a.order - b.order);
  return { problems: problems.map(({ order: _o, ...r }) => r), working, unknown };
}

/** "Landscaping / irrigation / snow · Chandler, AZ" */
export function eyebrow(c: { industryLabel?: string | null; city?: string | null; state?: string | null }) {
  return [c.industryLabel, [c.city, c.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ');
}

/** "arizona.houseofyards.com" from a URL. */
export const host = (u: string | null | undefined) => (u ? u.replace(/^https?:\/\//, '').replace(/\/$/, '') : '');

const tz = (t?: string | null) => (t ? { timeZone: t } : {});
/** Mobile: "Found Dec 14"; desktop: "Found Dec 14, 2026 at 7:16 AM" (the two mockups). */
export function foundShort(iso: string, t?: string | null) { return `Found ${new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', ...tz(t) }).format(new Date(iso))}`; }
export function foundLong(iso: string, t?: string | null) {
  const d = new Date(iso);
  const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', ...tz(t) }).format(d);
  const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', ...tz(t) }).format(d);
  return `Found ${date} at ${time}`;
}

export const RULE_LABEL: Record<string, string> = { quick_win: 'Quick win', three_issues: 'Three issues', single_issue_exception: 'Single-issue exception', manual_entry: 'Manual entry' };

/** "Dec 14" (Showcase rows, as in the mockup). */
export function shortDate(iso: string | null | undefined, t?: string | null) {
  return iso ? new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', ...tz(t) }).format(new Date(iso)) : 'unknown';
}
