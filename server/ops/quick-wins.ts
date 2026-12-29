import type { Ctx } from './context';
import { requireRole } from './authz';
import { catalogImportDryRun, catalogImportRow } from './catalog';

// The Quick Wins packages (owner decision, 2026-12-29): three fixed-price
// starter offers for local businesses.
//
//   QW-STARTER   $500    starter website
//   QW-BOOKING   $750    website + online booking + foundational SEO
//   QW-SOCIAL    $1,000  website + booking + SEO + social profile setup
//
// The prices are the owner's. The deliverables, exclusions, turnaround,
// revisions, hours and cost parts below are a first draft for the owner to
// edit: they are loaded through the catalog import as DRAFT versions and
// cannot be used in a proposal until the owner approves each one. Labor and
// third-party amounts nobody has confirmed are null (unknown), so margins
// show as incomplete instead of pretending the cost is zero.

const FAMILY = { familyKey: 'quick_wins', familyTitle: 'Quick Wins' };
const SOURCE = 'Owner decision 2026-12-29: Quick Wins packages ($500 / $750 / $1,000)';

const CLIENT_PROVIDES = [
  'Logo, photos and a list of your services and service area',
  'Access to your domain registrar (or we help you buy a domain in your name)',
  'One person who can answer questions and approve each round',
];
const BASE_EXCLUSIONS = [
  'Writing new copy beyond light edits of what you provide',
  'Logo or brand design, photography or video',
  'Online payments or an online store',
  'Paid ads, ongoing SEO or ranking guarantees',
  'Domain, hosting and third-party subscription fees (paid by you, in your name)',
  'Changes after launch (quoted separately or covered by a care plan)',
];
const DOMAIN_FEE = { name: 'Domain name (yearly, in your name)', amountMinor: null, recurs: 'year', paidBy: 'client', note: 'Priced by the registrar at purchase.' } as const;
const HOSTING_FEE = { name: 'Website hosting', amountMinor: null, recurs: 'month', paidBy: 'client', note: 'Depends on the host you choose; confirmed before the build.' } as const;
const labor = (hours: string) => ({ label: `Build and launch (${hours} hours)`, kind: 'labor' as const, amountMinor: null, note: 'Unknown until the owner sets an hourly cost.' });
const workflow = (extra: string[]) => ['Kickoff call and content checklist', 'Build the pages from your content', ...extra, 'First review with you', 'Revisions', 'Launch on your domain and hand over logins'];

export const QUICK_WINS = [
  {
    code: 'QW-STARTER', name: 'Starter website', priceMinor: 50_000, hours: [8, 12],
    summary: 'A clean, mobile-friendly website so customers can find you, trust you and call you.',
    deliverables: [
      'Up to 3 mobile-friendly pages (Home, Services, Contact)',
      'Click-to-call button and a contact form sent to your email',
      'Your logo, photos and services laid out cleanly',
      'Map and link to your Google Business Profile',
      'Basic page titles and descriptions for search',
      'Launch on your domain with a secure (https) connection',
    ],
    exclusions: ['Online booking', 'Social media profile setup', ...BASE_EXCLUSIONS],
    turnaround: [5, 7], revisions: 2, extraSteps: [], fees: [DOMAIN_FEE, HOSTING_FEE],
  },
  {
    code: 'QW-BOOKING', name: 'Website + booking + foundational SEO', priceMinor: 75_000, hours: [12, 18],
    summary: 'Everything in the starter website, plus online booking and the search basics so local customers can find and book you.',
    deliverables: [
      'Everything in the Starter website',
      'Online booking connected to your calendar, on your site',
      'Google Business Profile reviewed and updated (hours, services, photos, links)',
      'Local search basics: page titles, descriptions and business details (schema) on every page',
      'Sitemap submitted to Google Search Console',
    ],
    exclusions: ['Social media profile setup', 'More than one business location', ...BASE_EXCLUSIONS],
    turnaround: [7, 10], revisions: 2, extraSteps: ['Set up and test booking', 'Search basics and Google Business Profile'],
    fees: [DOMAIN_FEE, HOSTING_FEE, { name: 'Booking tool subscription (if the tool you choose charges)', amountMinor: null, recurs: 'month', paidBy: 'client', note: 'Many tools have a free tier; confirmed before the build.' }],
  },
  {
    code: 'QW-SOCIAL', name: 'Website + booking + SEO + social profiles', priceMinor: 100_000, hours: [16, 24],
    summary: 'Everything in the booking package, plus your social profiles set up to match, so every place a customer finds you points to the same site and booking.',
    deliverables: [
      'Everything in Website + booking + foundational SEO',
      'Set up or tidy up to 2 social profiles (for example Facebook and Instagram)',
      'Profile and cover images, bio, hours and contact details matching your site',
      'Links from each profile to your website and booking',
    ],
    exclusions: ['Ongoing posting, content creation or social ads', 'Follower growth or engagement guarantees', 'More than one business location', ...BASE_EXCLUSIONS],
    turnaround: [10, 14], revisions: 2, extraSteps: ['Set up and test booking', 'Search basics and Google Business Profile', 'Social profiles'],
    fees: [DOMAIN_FEE, HOSTING_FEE, { name: 'Booking tool subscription (if the tool you choose charges)', amountMinor: null, recurs: 'month', paidBy: 'client', note: 'Many tools have a free tier; confirmed before the build.' }],
  },
] as const;

/** The packages as catalog import rows (validated by the import's own schema). */
export function quickWinRows() {
  return QUICK_WINS.map((q) => catalogImportRow.parse({
    code: q.code, name: q.name, ...FAMILY, phase: 'Quick Win', complexity: 'basic', unit: 'flat', sourceRef: SOURCE,
    content: {
      description: q.summary,
      workflow: workflow([...q.extraSteps]),
      timeEstimateMinMinutes: q.hours[0] * 60, timeEstimateMaxMinutes: q.hours[1] * 60,
      priceMinMinor: q.priceMinor, priceMaxMinor: q.priceMinor,
      acceptanceCriteria: ['Every page works on a phone and a computer', 'Call, form and (where included) booking tested end to end', 'The client approves the final review before launch'],
      outcomes: [...q.deliverables],
      terms: {
        summary: q.summary, deliverables: [...q.deliverables], exclusions: [...q.exclusions], clientProvides: [...CLIENT_PROVIDES],
        turnaroundMinDays: q.turnaround[0], turnaroundMaxDays: q.turnaround[1], revisionRounds: q.revisions,
        feeType: 'one_time', interval: null, thirdPartyFees: q.fees.map((f) => ({ ...f })),
      },
      costBreakdown: [labor(`${q.hours[0]}–${q.hours[1]}`)],
    },
  }));
}

/** Dry run of loading the packages (owner or manager). The owner applies
 *  the batch (step-up), which creates drafts; nothing is usable in a
 *  proposal until the owner approves each version. */
export async function quickWinsDryRun(ctx: Ctx) {
  requireRole(ctx, 'owner', 'manager');
  return catalogImportDryRun(ctx, { format: 'json', source: 'owner_catalog', rows: quickWinRows() });
}
