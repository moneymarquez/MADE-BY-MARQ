// The 90-day sprint playbook (docs/sprint-90/MBM-Sprint-Implementation.md
// and Playbook.md): the two openers, twenty industry presets and the
// objection replies. Guidance for the caller only: it is not a pitch
// version, never replaces the Mil pitch and sends nothing. Each row is a
// test hypothesis; personalise one verified fact, never invent a problem.

export type Lane = 'quick_wins' | 'growth';
export const laneOf = (campaignMode: string | null | undefined): Lane => (campaignMode === 'quick_wins' ? 'quick_wins' : 'growth');

export const OFFER: Record<Lane, { name: string; price: string; note: string }> = {
  quick_wins: { name: 'Booking Boost', price: '$300 once', note: 'Optional $99 a month care only with their separate, explicit yes. One location, one template page, one existing booking tool, Instagram and Google profile fixes, review request, rebooking copy, one reactivation campaign, a seven-day check and one revision. No custom software.' },
  growth: { name: 'Customer Acquisition System', price: '$2,500 setup + $750 a month', note: 'Agree in writing before closing: one acquisition channel, page limit, CRM, tracking, estimate recovery, review and referral flow, monthly report, costs and exclusions. Ad spend and vendor fees are separate. No guaranteed bookings.' },
};

export const OPENER: Record<Lane, string> = {
  quick_wins: 'Hey [name], I saw your [specific opening]. When I tried to book from [profile], [verified friction]. Want me to show you a shorter path from that post to an appointment?',
  growth: 'When a quote goes unanswered, who follows up, and how do you know which ones still need a call?',
};

export const DEMO: Record<Lane, string> = {
  quick_wins: 'Thirty seconds: the booking issue you saw, one proposed fix with sample availability, then ask “Would that save you time when someone asks for a slot?” Label it as proposed work.',
  growth: 'A sample inquiry, who answers it, a dated estimate follow-up and the outcome report. Ask about capacity, average job value and how they respond today. Show one gap you actually saw.',
};

export interface Preset { lane: Lane; industry: string; match: string[]; look: string; show: string; repeat: string }
export const PRESETS: Preset[] = [
  { lane: 'quick_wins', industry: 'Barber', match: ['barber'], look: 'Posted openings, DM only', show: 'Chair to time slot', repeat: 'Haircut rebook' },
  { lane: 'quick_wins', industry: 'Lashes', match: ['lash'], look: 'Available fill dates', show: 'Full set vs fill', repeat: 'Fill reminder' },
  { lane: 'quick_wins', industry: 'Mobile detailing', match: ['detail'], look: 'No coverage details', show: 'ZIP to service selection', repeat: 'Upkeep plan' },
  { lane: 'quick_wins', industry: 'Nails', match: ['nail'], look: 'Design inquiries', show: 'Design to duration', repeat: 'Next set' },
  { lane: 'quick_wins', industry: 'Esthetics', match: ['esthetic', 'aesthetic', 'skin', 'facial'], look: 'Unclear treatment options', show: 'Consult booking', repeat: 'Approved care reminder' },
  { lane: 'quick_wins', industry: 'Hair', match: ['hair', 'salon', 'stylist'], look: 'Confusing color menu', show: 'Consult vs service', repeat: 'Color refresh' },
  { lane: 'quick_wins', industry: 'Cleaning', match: ['house_clean', 'residential_clean', 'maid'], look: 'Unclear quote process', show: 'Rooms to callback', repeat: 'Recurring visit' },
  { lane: 'quick_wins', industry: 'Personal training', match: ['trainer', 'training', 'fitness'], look: 'Trial openings', show: 'Intro session', repeat: 'Package renewal' },
  { lane: 'quick_wins', industry: 'Tattoo', match: ['tattoo'], look: 'Flash availability', show: 'Design to consultation', repeat: 'New work alerts by request' },
  { lane: 'quick_wins', industry: 'Pet grooming', match: ['groom', 'pet'], look: 'Area or size ambiguity', show: 'Size and area to slot', repeat: 'Grooming reminder' },
  { lane: 'growth', industry: 'Concrete and epoxy', match: ['concrete', 'epoxy'], look: 'No project qualification', show: 'Surface and area to estimate', repeat: 'Builder introductions' },
  { lane: 'growth', industry: 'Landscaping', match: ['landscap', 'lawn'], look: 'Open installation season', show: 'Site visit request', repeat: 'Maintenance' },
  { lane: 'growth', industry: 'Remodeling', match: ['remodel', 'renovat', 'contractor'], look: 'Gallery without a consult action', show: 'Project to consultation', repeat: 'Next phase' },
  { lane: 'growth', industry: 'Fencing', match: ['fenc'], look: 'Unclear measurement process', show: 'Length to site visit', repeat: 'Neighbor referrals' },
  { lane: 'growth', industry: 'Roofing', match: ['roof'], look: 'Inspection request friction', show: 'Address and area to callback', repeat: 'Requested inspection reminders' },
  { lane: 'growth', industry: 'HVAC', match: ['hvac', 'heating', 'cooling', 'air_cond'], look: 'After-hours contact unclear', show: 'Service request routing', repeat: 'Service plan' },
  { lane: 'growth', industry: 'Painting', match: ['paint'], look: 'Quotes awaiting decisions', show: 'Estimate review', repeat: 'Additional rooms' },
  { lane: 'growth', industry: 'Windows and doors', match: ['window', 'door'], look: 'Unclear estimate intake', show: 'Opening count to consult', repeat: 'Phased replacement' },
  { lane: 'growth', industry: 'PPF and ceramic shops', match: ['ppf', 'ceramic', 'tint', 'wrap'], look: 'Package confusion', show: 'Vehicle to consult', repeat: 'Aftercare' },
  { lane: 'growth', industry: 'Commercial cleaning', match: ['commercial_clean', 'janitor', 'office_clean'], look: 'No walkthrough request', show: 'Facility to walkthrough', repeat: 'Renewal' },
];

/** The preset for an industry key, preferring the lead's own lane. */
export function presetFor(industry: string | null | undefined, lane: Lane): Preset | null {
  if (!industry) return null;
  const k = industry.toLowerCase().replace(/[\s-]+/g, '_');
  // The term that appears earliest in the key names the trade
  // ("roofing_contractor" is roofing); ties prefer the lead's lane.
  const at = (p: Preset) => Math.min(...p.match.map((m) => { const i = k.indexOf(m); return i < 0 ? Infinity : i; }));
  const hits = PRESETS.filter((p) => at(p) < Infinity).sort((a, b) => at(a) - at(b) || Number(b.lane === lane) - Number(a.lane === lane));
  return hits[0] ?? null;
}

export const OBJECTIONS: Array<[string, string]> = [
  ['Already have software', 'What happens after someone leaves without booking? If it’s covered, thank them and close it out.'],
  ['Too expensive', 'Which part would need to earn its keep? Compare the fee with their own number per completed job. If they don’t give one, don’t estimate returns.'],
  ['No time', 'Is there a better day, or should I close this out? Respect the answer.'],
  ['Want a guarantee', 'I can commit to the setup and testing. We’ll measure bookings together. Never promise customers.'],
  ['Send me info', 'Send only the approved scope, price and next step. Reminders at +3 and +7 business days, then close. No new sequence on another channel.'],
];
