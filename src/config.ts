// Everything that changes when the domain, contact details, or proof
// situation change — kept in one file so none of it is buried in a page.

export const CONTACT_EMAIL = 'business@madebymarquez.com';

/** Left empty on purpose. The design mocked up (801) 555-0134, which is a
 *  reserved fake-number range — publishing it on a live site is worse than
 *  showing no number at all, so the Contact page hides the phone card
 *  until this holds a real number. */
export const CONTACT_PHONE: string = '';

/** The homepage "Results" section. Defaults OFF because the only case
 *  study in the design is literally titled "Placeholder Taqueria" with a
 *  "Placeholder metric" — shipping that to a public marketing site reads
 *  as unfinished at best and invented at worst. Flip to true once
 *  CASE_STUDIES below holds something real. */
export const SHOW_PROOF = false;

export interface CaseStudy {
  business: string;
  detail: string;
  problem: string;
  work: string;
  result: string;
}

export const CASE_STUDIES: CaseStudy[] = [
  {
    business: 'Placeholder Taqueria',
    detail: 'Food truck · Salt Lake Valley',
    problem: 'Loyal regulars, almost no new customers finding them.',
    work: 'Google Business Profile built and verified, listings corrected, posting 4x a week.',
    result: 'Placeholder metric',
  },
];

/** The public name, matching the approved wordmark. Confirm with the owner
 *  whether a different legal or billing display name should appear anywhere
 *  (agreements, receipts, the payment page). */
export const SITE_NAME = 'Made by Marq';

/** The studio's Instagram profile URL (https://www.instagram.com/<handle>/).
 *  Empty until the owner confirms the handle; the footer then shows
 *  "Instagram · Soon" instead of linking anywhere. */
export const INSTAGRAM_URL: string = '';

/** The featured project on Home and Work. Canyon Supply is a fictional
 *  brand, so it is always labelled as a concept, never as client work. Swap
 *  this for an owner-approved client project (with asset permission) when
 *  one exists, and set `isConcept: false` only then. */
export const FEATURED_WORK = {
  name: 'Canyon Supply',
  label: 'Storefront concept',
  isConcept: true,
  summary: 'A modern e-commerce experience for an outdoor goods shop.',
} as const;

/** Where the footer's "Partner Login" link goes: the internal operations
 *  app's sign-in page, which runs on its own origin (for example
 *  https://ops.madebymarquez.com/login). Set at build time with VITE_PARTNER_LOGIN_URL
 *  (Cloudflare Workers Builds → Variables, or the Docker build arg). Only an
 *  https URL, or http on localhost for local testing, is accepted. When it is
 *  unset the link opens #/partner-login, which says plainly that partner
 *  sign-in is not connected yet instead of linking somewhere broken. No
 *  credential or secret belongs in this value: it is public. */
export const PARTNER_LOGIN_URL: string = (() => {
  // (Cast: this file is also compiled for the Worker, which has no vite/client types.)
  const raw = String((import.meta as { env?: Record<string, string | undefined> }).env?.VITE_PARTNER_LOGIN_URL ?? '').trim();
  return /^https:\/\/[^\s"'<>]+$/.test(raw) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[^\s"'<>]*$/.test(raw) ? raw : '';
})();
export const PARTNER_LOGIN_HREF = PARTNER_LOGIN_URL || '#/partner-login';
