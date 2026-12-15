// The Services page catalogue: the three ways to work together from
// offers.ts, plus Create a Business for people starting from an idea or a
// product. Each entry is short on the page and opens a detail panel with
// what the work covers and the buyer psychology behind it.
//
// Same rule as offers.ts: no prices or price placeholders.

import { OFFERS, type Offer } from './offers';

export interface ServicePrinciple {
  /** The principle in plain words, e.g. "Fewer choices". */
  label: string;
  body: string;
}

export interface Service {
  id: Offer['id'] | 'create-business';
  name: string;
  /** One line for the card. */
  tag: string;
  /** Who it suits. */
  fit: string;
  /** What I do. Final scope is set in the proposal. */
  does: string[];
  psychology: ServicePrinciple[];
  /** Where "Start with this" goes. */
  start: string;
}

const offer = (id: Offer['id']) => OFFERS.find((o) => o.id === id)!;

export const SERVICES: Service[] = [
  {
    id: 'create-business',
    start: '#/launch',
    name: 'Create a Business',
    tag: 'Your idea or product, turned into a brand people buy.',
    fit: 'You have an idea, or a product you already make, and no business around it yet. You want it to look real and start selling.',
    does: [
      'Shape the offer: who it’s for, what it replaces and why someone picks it',
      'A name, look and voice that make it feel established from day one',
      'A storefront or launch site with product pages written to sell',
      'A pre-launch list so you open with people already waiting',
      'A first campaign and tracking, so you can see what sells',
    ],
    psychology: [
      { label: 'Clarity beats clever', body: 'If someone can’t say what you sell in five words, they won’t buy it. I write the headline first and design around it.' },
      { label: 'Borrowed trust', body: 'A new brand has no reviews yet. Consistent design, real photos, a clear guarantee and an easy way to reach you do the job reviews will do later.' },
      { label: 'Commitment before launch', body: 'Joining a waitlist is a small yes. People who say a small yes early are far more likely to say the bigger one on launch day.' },
      { label: 'Honest urgency', body: 'A first batch or a launch window gives people a reason to act now. I only use it when it’s true, because fake scarcity costs trust.' },
    ],
  },
  {
    id: 'revamp',
    start: '#/audit',
    name: offer('revamp').name,
    tag: 'Your current site, sharper and easier to find.',
    fit: offer('revamp').fit,
    does: offer('revamp').covers,
    psychology: [
      { label: 'The first glance', body: 'Visitors judge whether a business is credible in a few seconds, before they read a word. Clean hierarchy and current design pass that test.' },
      { label: 'Fewer choices', body: 'Every extra link and option is one more thing to think about. I cut each page down to one obvious next step.' },
      { label: 'Trust where doubt starts', body: 'Reviews, real photos and contact details go right beside the button, where people hesitate, not buried on another page.' },
    ],
  },
  {
    id: 'build-scale',
    start: '#/audit',
    name: offer('build-scale').name,
    tag: 'A custom site built to bring in leads or sales.',
    fit: offer('build-scale').fit,
    does: offer('build-scale').covers,
    psychology: [
      { label: 'Message match', body: 'The page says exactly what the ad or search result promised. When it matches, people stay. When it doesn’t, they leave.' },
      { label: 'Small first step', body: 'A short quiz or a two-field form feels easy. Once someone has started, finishing feels natural, so the big ask comes later.' },
      { label: 'Proof at the decision', body: 'Testimonials and results sit next to the call to action, answering “does this work for people like me?” at the moment it’s asked.' },
      { label: 'The cost of waiting', body: 'People act more to avoid a loss than to get a gain. Showing what a slow site or missed call is already costing makes the next step feel urgent.' },
    ],
  },
  {
    id: 'full-scale',
    start: '#/audit',
    name: offer('full-scale').name,
    tag: 'Website, marketing and follow-up, working as one.',
    fit: offer('full-scale').fit,
    does: offer('full-scale').covers,
    psychology: [
      { label: 'Familiar feels safe', body: 'Seeing the same look and message across your site, ads, email and social builds recognition, and people buy from brands they recognise.' },
      { label: 'Speed while it’s warm', body: 'Interest fades in minutes. Automatic follow-up replies while the customer is still thinking about you.' },
      { label: 'No dropped handoffs', body: 'Every step from first click to repeat order is mapped, so nobody falls into a gap between your site, inbox and calendar.' },
      { label: 'Habits for repeat business', body: 'Timely reminders and simple reorders turn one sale into a routine, which is cheaper than finding a new customer.' },
    ],
  },
];
