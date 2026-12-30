import type { Ctx } from './context';
import type { Tx } from './db';
import { many } from './db';
import { requireRole } from './authz';
import { catalogImportDryRun, catalogImportRow } from './catalog';

// The 90-day sprint offers (docs/sprint-90/MBM-Sprint-Implementation.md):
//
//   SB-BOOST    Booking Boost                  $300 once           (Quick Wins lane)
//   SB-CARE     Booking Boost care (optional)  $99 a month         only by the client's separate, explicit yes
//   SB-ACQ      Customer Acquisition System    $2,500 setup        (Growth lane)
//   SB-ACQ-MO   Acquisition System monthly     $750 a month        explicit monthly terms
//
// Loaded through the catalog import as DRAFT versions, beside the legacy
// Quick Wins $500/$750/$1,000 packages, which stay as they are. Nothing is
// usable in a proposal until the owner approves each version. Care is its
// own item so it is never added by default: a proposal includes it only if
// someone adds the line, and billing it is a separate recurring step.

const FAMILY = { familyKey: 'sprint_offers', familyTitle: 'Sprint offers' };
const SOURCE = 'docs/sprint-90 (handoff #121): Booking Boost $300 + optional $99/mo; Acquisition System $2,500 + $750/mo';
const BASE_EXCLUSIONS = [
  'Guaranteed bookings, customers or revenue',
  'Passwords sent in notes, texts or email (access is shared through the tool’s own invite)',
  'Third-party subscription fees (paid by you, in your name)',
];

interface Offer {
  code: string; name: string; priceMinor: number; feeType: 'one_time' | 'setup' | 'recurring'; interval: 'month' | null;
  unit: 'flat' | 'per_month'; hours: [number, number]; summary: string; deliverables: string[]; exclusions: string[];
  clientProvides: string[]; turnaround: [number, number] | null; revisions: number | null;
  /** The delivery checklist created once, when the project starts after a verified payment and a countersigned agreement. */
  checklist: string[];
}

export const SPRINT_OFFERS: Offer[] = [
  {
    code: 'SB-BOOST', name: 'Booking Boost', priceMinor: 30_000, feeType: 'one_time', interval: null, unit: 'flat', hours: [3, 5],
    summary: 'A shorter path from your posts and profiles to a booked appointment, using the booking tool you already have.',
    deliverables: [
      'One location',
      'One template booking page linked to your existing booking tool',
      'Instagram and Google Business Profile fixes so every link points to booking',
      'A review request message',
      'Rebooking copy for after each appointment',
      'One reactivation campaign to past customers you already have permission to contact',
      'A seven-day check after launch',
      'One revision',
    ],
    exclusions: ['Custom software or a new website', 'A new booking tool', 'Monthly care (only with the separate $99 a month agreement)', ...BASE_EXCLUSIONS],
    clientProvides: ['An invite to your booking tool, Instagram and Google Business Profile', 'Your services, prices and durations', 'A list of past customers who agreed to hear from you'],
    turnaround: [3, 7], revisions: 1,
    checklist: [
      'Confirm access: booking tool, Instagram, Google Business Profile (invites, never passwords)',
      'Build the booking page from the template',
      'Fix Instagram and Google profile links to booking',
      'Write the review request and rebooking copy',
      'Prepare the reactivation campaign for owner approval',
      'Client review and the one revision',
      'Launch and test a booking end to end',
      'Seven-day check: bookings, issues, next step',
    ],
  },
  {
    code: 'SB-CARE', name: 'Booking Boost care (optional)', priceMinor: 9_900, feeType: 'recurring', interval: 'month', unit: 'per_month', hours: [1, 2],
    summary: 'Optional monthly care after a Booking Boost. Added only with the client’s separate, explicit yes; never automatic.',
    deliverables: ['Keep booking links and profile details current', 'One small copy or availability update a month', 'A short monthly note of bookings from the booking tool'],
    exclusions: ['New pages or campaigns', 'Ad management', ...BASE_EXCLUSIONS],
    clientProvides: ['Continued access to the booking tool and profiles'], turnaround: null, revisions: null,
    checklist: [],
  },
  {
    code: 'SB-ACQ', name: 'Customer Acquisition System (setup)', priceMinor: 250_000, feeType: 'setup', interval: null, unit: 'flat', hours: [30, 45],
    summary: 'One acquisition channel, a lead page and a CRM so every inquiry gets an answer and every estimate gets a dated follow-up.',
    deliverables: [
      'One acquisition channel, agreed in writing',
      'A lead page (page limit agreed in writing)',
      'CRM set up for inquiries and estimates',
      'Tracking from inquiry to booking to completed job',
      'Estimate recovery: dated follow-ups on open quotes',
      'Review and referral flow',
      'The first monthly report',
    ],
    exclusions: ['Ad spend and vendor fees (separate, paid by you)', 'More pages or channels than agreed in writing', ...BASE_EXCLUSIONS],
    clientProvides: ['Your capacity, average job value and current response process', 'Access to your ad, profile and email accounts through invites', 'One person who approves each step'],
    turnaround: [14, 30], revisions: 2,
    checklist: [
      'Written scope signed: channel, page limit, CRM, tracking, reporting, costs, exclusions',
      'Confirm access through invites (never passwords)',
      'Set up the CRM and the inquiry form',
      'Build the lead page within the agreed page limit',
      'Tracking: inquiries, bookings, completed jobs',
      'Estimate recovery follow-ups',
      'Review and referral flow',
      'Client review and approval',
      'Launch and test an inquiry end to end',
      'First monthly report',
    ],
  },
  {
    code: 'SB-ACQ-MO', name: 'Customer Acquisition System (monthly)', priceMinor: 75_000, feeType: 'recurring', interval: 'month', unit: 'per_month', hours: [6, 10],
    summary: 'Running the agreed channel each month: follow-ups, reporting and improvements, on explicit monthly terms.',
    deliverables: ['Run the agreed channel and estimate recovery', 'Monthly report: inquiries, bookings, completed jobs (client results, separate from our sales)', 'One improvement a month, agreed with you'],
    exclusions: ['Ad spend and vendor fees (separate, paid by you)', 'New channels without a written change', ...BASE_EXCLUSIONS],
    clientProvides: ['Continued access and one monthly review'], turnaround: null, revisions: null,
    checklist: [],
  },
];

export function sprintOfferRows() {
  return SPRINT_OFFERS.map((o) => catalogImportRow.parse({
    code: o.code, name: o.name, ...FAMILY, phase: o.code.startsWith('SB-ACQ') ? 'Growth' : 'Quick Win', complexity: o.code.startsWith('SB-ACQ') ? 'intermediate' : 'basic', unit: o.unit, sourceRef: SOURCE,
    content: {
      description: o.summary,
      workflow: o.checklist.length ? o.checklist : ['Monthly check-in', 'Agreed update', 'Monthly note to the client'],
      timeEstimateMinMinutes: o.hours[0] * 60, timeEstimateMaxMinutes: o.hours[1] * 60,
      priceMinMinor: o.priceMinor, priceMaxMinor: o.priceMinor,
      acceptanceCriteria: ['Scope, price, costs and exclusions agreed in writing before work starts', 'Tested end to end before handover', 'No guaranteed outcomes promised'],
      outcomes: [...o.deliverables],
      terms: {
        summary: o.summary, deliverables: [...o.deliverables], exclusions: [...o.exclusions], clientProvides: [...o.clientProvides],
        turnaroundMinDays: o.turnaround?.[0] ?? null, turnaroundMaxDays: o.turnaround?.[1] ?? null, revisionRounds: o.revisions,
        feeType: o.feeType, interval: o.interval, thirdPartyFees: [],
      },
      costBreakdown: [{ label: `Delivery (${o.hours[0]}–${o.hours[1]} hours)`, kind: 'labor' as const, amountMinor: null, note: 'Unknown until the owner sets an hourly cost.' }],
    },
  }));
}

/** Dry run of loading the sprint offers (owner or manager). The owner
 *  applies the batch like any catalog import; drafts only. */
export async function sprintOffersDryRun(ctx: Ctx) {
  requireRole(ctx, 'owner', 'manager');
  return catalogImportDryRun(ctx, { format: 'json', source: 'owner_catalog', rows: sprintOfferRows() });
}

/** The package checklist for a project whose accepted option includes a
 *  sprint offer. Called inside createProject's transaction, which runs once
 *  per engagement and only after a verified payment and a countersigned
 *  agreement (readiness.ts), so the checklist exists exactly once. The
 *  unique milestone index makes a replay a no-op as well. */
export async function seedPackageChecklist(c: Tx, p: { organizationId: string; clientId: string; projectId: string; createdBy: string; codes: string[] }) {
  const offers = SPRINT_OFFERS.filter((o) => o.checklist.length && p.codes.includes(o.code));
  let n = 0;
  for (const o of offers) {
    for (const [i, title] of o.checklist.entries()) {
      const ref = `pkg-${o.code.toLowerCase()}-${String(i + 1).padStart(2, '0')}`;
      const r = await many(c, `insert into ops.tasks (organization_id, client_id, project_id, title, description, origin, origin_ref, created_by, created_by_kind)
                               values ($1,$2,$3,$4,$5,'milestone',$6,$7,'user')
                               on conflict (organization_id, project_id, origin_ref) where origin='milestone' do nothing returning id`,
        [p.organizationId, p.clientId, p.projectId, title, `${o.name} checklist, step ${i + 1} of ${o.checklist.length}.`, ref, p.createdBy]);
      n += r.length;
    }
  }
  return n;
}
