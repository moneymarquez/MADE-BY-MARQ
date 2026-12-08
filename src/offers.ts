// The three ways to work together. One source for Home and Services so the
// two pages can't drift apart.
//
// Rule: no prices, starting prices, installment amounts or price
// placeholders. Every offer is inquiry-led and scoped before it is quoted.

export interface Offer {
  id: 'revamp' | 'build-scale' | 'full-scale';
  name: string;
  icon: string;
  /** One or two sentences, used on Home. */
  summary: string;
  /** Who it tends to suit, used on Services. */
  fit: string;
  /** What the work can cover. Final scope is set in the proposal. */
  covers: string[];
}

export const OFFERS: Offer[] = [
  {
    id: 'revamp',
    name: 'Revamp',
    icon: '/brand/icon-revamp.png',
    summary: 'Refresh your existing website and social profiles so they look sharper, read clearer, and work better.',
    fit: 'You already have a website and social presence. They need to look current, be easier to find, and take less of your time.',
    covers: [
      'A refresh of your existing website’s design and copy',
      'Updated social profiles that match it',
      'Basic SEO: page titles, descriptions, structure and local listings',
      'One lightweight automation for a task you repeat every week',
    ],
  },
  {
    id: 'build-scale',
    name: 'Build & Scale',
    icon: '/brand/icon-build-scale.png',
    summary: 'A new website built to bring in leads, or a starter storefront, with tracking and a first campaign.',
    fit: 'You need a site that does a job: bring in inquiries or start selling online, and show you what is working.',
    covers: [
      'A custom website built for lead generation, or a starter storefront',
      'Analytics and conversion tracking set up from day one',
      'An initial campaign to send the right people to it',
    ],
  },
  {
    id: 'full-scale',
    name: 'Full Scale',
    icon: '/brand/icon-full-scale.png',
    summary: 'One coordinated project across your website or store, your marketing, and the follow-up behind them.',
    fit: 'Several parts of the business need to work together, and you want one person accountable for how they connect.',
    covers: [
      'Website or commerce, planned as part of a larger system',
      'Marketing that is coordinated with it, not bolted on',
      'Follow-up or order workflows, so leads and orders don’t slip',
      'A scope agreed in stages, so the project stays manageable',
    ],
  },
];

/** The journey from first inquiry to launch, shown on Services and How it works. */
export const PROCESS: [title: string, body: string][] = [
  [
    'Inquiry',
    'Start a project with a short questionnaire about your business, your customers and what you want to change. Your answers save as you go.',
  ],
  [
    'Intro call',
    'We talk through what you wrote. I will have read it first, so the call is about your business, not a pitch.',
  ],
  [
    'Scope',
    'I write down what the project covers, what it doesn’t, and what I need from you. You can change it before anything is agreed.',
  ],
  [
    'Proposal',
    'You get a written proposal with the scope, timeline and cost for your project. Nothing starts until you have read and agreed to it.',
  ],
  ['Build and launch', 'I do the work, show it to you along the way, and launch when you are happy with it.'],
];
