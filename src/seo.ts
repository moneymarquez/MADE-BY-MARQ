// Per-route titles and descriptions. The site is a hash-routed SPA, so these
// are applied in the browser on navigation; index.html carries the Home
// values for crawlers and link previews that don't run JavaScript.
//
// Rule: no prices, starting prices, installment amounts or price
// placeholders anywhere in here. The offers are inquiry-led.

import { findArticle } from './learn';

export interface PageMeta {
  title: string;
  description: string;
  /** Private or transactional screens stay out of search results. */
  noindex?: boolean;
}

const HOME: PageMeta = {
  title: 'Made by Marq — Good design. Better business.',
  description:
    'Websites, marketing, and automation for businesses ready to grow. An independent web design and business growth studio.',
};

export const PAGE_META: Record<string, PageMeta> = {
  '/': HOME,
  '/work': {
    title: 'Work — Made by Marq',
    description:
      'Selected work from Made by Marq, including the Canyon Supply storefront concept: coordinated desktop and mobile views for an outdoor goods shop.',
  },
  '/services': {
    title: 'Services — Made by Marq',
    description:
      'Three ways to work together: Revamp, Build & Scale, and Full Scale. Every project is scoped and proposed after a conversation about your business.',
  },
  '/how-it-works': {
    title: 'How it works — Made by Marq',
    description:
      'From your first inquiry to a signed proposal: a short questionnaire, an intro call, a written scope, and a clear proposal before any work begins.',
  },
  '/about': {
    title: 'About — Made by Marq',
    description:
      'Made by Marq is Cristopher Marquez, an independent designer and builder, working directly with each client from inquiry to launch.',
  },
  '/contact': {
    title: 'Contact — Made by Marq',
    description: 'Start a project with Made by Marq, or email Cristopher directly.',
  },
  '/audit': {
    title: 'Start a project — Made by Marq',
    description: 'Tell me about your business in a short questionnaire. Your answers save as you go.',
  },
  '/learn': {
    title: 'The Dispatch — Made by Marq',
    description: 'Notes on web design, local search and automation for businesses that want to grow: short news briefs and plain-English field notes.',
  },
  '/launch': {
    title: 'Launch your idea — Made by Marq',
    description: 'Have an idea or a product? Answer 8 quick questions and get a basic website mockup and game plan, walked through on a quick call.',
  },
  '/quiz': {
    title: 'Find your bottleneck — Made by Marq',
    description: 'Four quick questions about how new customers find you and what happens next. See what is most likely holding the business back.',
  },
  '/results': {
    title: 'Your next step — Made by Marq',
    description: 'Your questionnaire summary and a time to talk.',
    noindex: true,
  },
  '/partner-login': {
    title: 'Partner Login — Made by Marq',
    description: 'Sign-in for invited Made by Marq partners and team members.',
    noindex: true,
  },
};

/** The private payment page. Never indexed; never shows the agreement in
 *  the title. */
export const PAY_META: PageMeta = {
  title: 'Private payment — Made by Marq',
  description: 'A private payment page for a Made by Marq agreement.',
  noindex: true,
};

export function metaFor(route: string): PageMeta {
  if (route === '/pay' || route.startsWith('/pay/')) return PAY_META;
  if (route.startsWith('/learn/')) {
    const a = findArticle(route.slice('/learn/'.length).replace(/\/+$/, ''));
    if (a) return { title: a.title + ' — Made by Marq', description: a.deck };
  }
  return PAGE_META[route] ?? HOME;
}
