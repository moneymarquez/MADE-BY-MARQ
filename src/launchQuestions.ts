// The #/launch questionnaire: three questions in the visitor's own words and
// four multiple choice. Shared by the page (src/pages/Launch.tsx) and the
// server that checks a submission (worker/lib/launch.ts), so the two can
// never disagree about which answers exist.

export type Choice = { id: string; label: string; hint?: string };

export const OPEN = [
  { id: 'idea', q: 'What’s the idea or product?', help: 'Explain it in plain words, even if it’s rough.', rows: 4 },
  { id: 'buyer', q: 'Who would buy this, and what does it do for them?', help: 'The problem it solves or the want it meets.', rows: 3 },
  { id: 'look', q: 'What makes your version different?', help: 'Or name brands and sites you love the look of. It helps me design your mockup.', rows: 3 },
] as const;

export const CHOICES: { id: string; q: string; options: Choice[] }[] = [
  {
    id: 'selling',
    q: 'What are you selling?',
    options: [
      { id: 'physical', label: 'A physical product' },
      { id: 'local', label: 'A local service' },
      { id: 'digital', label: 'A digital product or course' },
      { id: 'booking', label: 'A booking-based service' },
      { id: 'unsure', label: 'Still figuring it out' },
    ],
  },
  {
    id: 'stage',
    q: 'Where are you right now?',
    options: [
      { id: 'idea', label: 'Just an idea in my head' },
      { id: 'no-brand', label: 'I have a product or skill, no brand or site yet' },
      { id: 'some-sales', label: 'Already making a few sales on social or word of mouth' },
    ],
  },
  {
    id: 'firstSale',
    q: 'How should customers buy or book first?',
    options: [
      { id: 'store', label: 'Online storefront' },
      { id: 'call', label: 'Book a call or appointment' },
      { id: 'quote', label: 'Request a quote' },
      { id: 'waitlist', label: 'Waitlist or pre-order' },
    ],
  },
  {
    id: 'timeline',
    q: 'When do you want to launch?',
    options: [
      { id: 'asap', label: 'As soon as possible', hint: 'Next 2–4 weeks' },
      { id: 'quarter', label: 'In 1–3 months' },
      { id: 'exploring', label: 'Just exploring what’s possible' },
    ],
  },
];
