// Everything that changes when the domain, contact details, or proof
// situation change — kept in one file so none of it is buried in a page.

/** The Masterminds Worker that serves this site's API.
 *
 *  Made by Marq's frontend is its own deploy, but its backend is the
 *  Masterminds Worker: same Supabase, same CRM tables, same analysis
 *  engine. That's what makes the intake form write into the real pipeline
 *  instead of a copy of it.
 *
 *  ⚠️ CONFIRM THIS HOSTNAME before the first real deploy. The Worker is
 *  named `mastermind-by-marq` and previously proxied to
 *  mastermindbymarq.netlify.app; the custom domain was described as
 *  mastermindsbymarq.com (note the "s"). Set VITE_API_BASE explicitly
 *  rather than relying on this default if there's any doubt — and whatever
 *  it ends up being, this site's own origin must be in the Worker's CORS
 *  allowlist (worker/lib/http.ts over there). */
export const API_BASE: string =
  import.meta.env.VITE_API_BASE || 'https://mastermindsbymarq.com';

export const CONTACT_EMAIL = 'cristopher@madebymarq.com';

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
