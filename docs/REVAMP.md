# Made by Marq revamp — audit, inventory and decisions

PR 1 of 3 in the website and private checkout handoff. This file covers the brand, content and intake work. The private payment page (PR 3) and the EcoDeMarq checkout service it depends on (PR 2) are separate, and this redesign does not depend on them.

Claims are marked **confirmed** (checked directly), **inferred** (deduced from code or docs) or **unverified** (could not be checked from here).

## 1. Current state (recorded 2026-12-08)

| Item | Finding | Status |
| --- | --- | --- |
| `MADE-BY-MARQ` main | `a9fd9b0` (merge of PR #2, Dokploy staging without backend). No open PRs. | confirmed |
| `ecodemarq` main | `056c3cb` (CLAUDE.md, #49). Open PRs that touch nearby code: #47 (billing cross-mode refusals, overlaps PR 2), #48 (LIE lead funnel). | confirmed |
| `ecodemarq-workspace` main | `cc5d048`. Governance in `COLLAB.md`: Claude implements, only the owner merges or deploys, and EcoDeMarq app work normally starts from a `RUN BRIEF-###` issue labelled `claude-ready`. No RUN issue exists for this handoff. | confirmed |
| Production host | `madebymarq.com`, documented as the Cloudflare Worker until the Dokploy cutover (`DEPLOYMENT.md`). | documented; **unverified**: this session's network policy refused connections to `madebymarq.com` and `staging.madebymarq.com`. |
| Staging host | `staging.madebymarq.com` is given as an example in `DEPLOYMENT.md`. | **unverified** |
| Deployed commits | Not checked. `/healthz` reports the version, but it was unreachable from here. | **unverified** |
| Backend mode | The code supports `auto`, `disabled` and `live`. The docs say fresh-start staging runs `disabled` and production on Cloudflare has a working backend. | inferred from docs; live mode **unverified** |
| EcoDeMarq billing mode | Test mode by default. Live needs four variables plus an approval flag (`docs/LIVE-BILLING-READINESS.md`). Staging is documented as test-only. | documented; running mode **unverified** |
| Local build of this branch | `npm run build`, `npm run build:server`, `npm run lint` and `npm test` (77 tests) pass. The Node server was run locally with the backend disabled for every screenshot and check below. | confirmed |

Production behaviour was not inferred from `main`.

## 2. Content inventory (before → after)

| Route | Purpose | What worked | What changed |
| --- | --- | --- | --- |
| `#/` Home | Front door | Audit CTA, hero, "what we do", "why", closing CTA | Rebuilt to the approved mockup: one gold masthead and hero scene, Featured Work, Ways to work together, and a closing inquiry CTA. The old local-marketing hero ("Your product isn't the problem…") and the "Four jobs" grid were retired in favour of the approved headline and the three offers. |
| `#/work` | **New.** Project story | — | Canyon Supply storefront concept, labelled as fictional on the page, with no client claims or results. |
| `#/services` | **New.** Offers | — | Revamp, Build & Scale and Full Scale, the process from inquiry to proposal, and a CTA. No prices. |
| `#/how-it-works` | Process | Four steps, checklists, "visibility before ads" | Rewritten as inquiry → intro call → scope → proposal → build and launch. The useful idea from "visibility before ads" survives as "Foundations before amplification". Kept at the same URL and linked from Services and the footer. |
| `#/about` | Founder | Direct-relationship message | Tightened. The visible "Photo of Cristopher — drop a portrait here" placeholder is replaced with a brand panel. |
| `#/contact` | Contact | Email card, phone hidden until real | Restyled. Adds an explicit fallback: if online submissions are unavailable, answers stay on the device and email works. |
| `#/audit` | Intake (questionnaire) | Autosave, resume, submit, disabled-mode fallback | Logic untouched. Restyled through the shared tokens. The load-error screen now gives an email path. |
| `#/results` | Diagnosis and booking | Diagnosis, slot picker, booking | Logic untouched. Restyled through tokens. Marked `noindex`. |
| Header | Navigation | — | Work · Services · About · Contact. All four are real routes, and How it works highlights Services. |
| Footer | Links and theme | Contact, How it works, theme toggle | Charcoal footer with the cream wordmark, the tagline, all routes, location, email, and the theme toggle (now labelled "Use charcoal theme" / "Use cream theme", with `aria-pressed`). |

### Copy removed because it was unverified or conflicts with the brief

- "Priced for local businesses. Most agencies quote $2,500–$5,000 a month…". The brief allows no prices anywhere on public pages, and that includes competitor price ranges.
- "Every client gets a live dashboard" and "I also build Masterminds by MARQ, the platform this all runs on". This is an unverified service claim, and workspace decisions keep Masterminds separate from Made by Marq and EcoDeMarq. The footer line "A front door to Masterminds by MARQ" went for the same reason.
- "No long-term contracts". This is an unverified commercial term, so the owner should confirm it before it goes back on any page.
- "3–5 posts per week", "Month one: Google Business Profile built and verified…". These were specific deliverables from the old local-marketing offer and no longer match the three offers.

### Kept

- Contact email (`CONTACT_EMAIL`), the hidden phone (`CONTACT_PHONE` empty), `SHOW_PROOF = false`, and the placeholder case study, which stays off. A test now asserts that `SHOW_PROOF` stays off.
- All hash routes and deep links: `#/`, `#/how-it-works`, `#/about`, `#/contact`, `#/audit`, `#/results`. Unknown routes still fall back to Home.
- Audit drafts, the resume token, idempotent submit, booking, and the disabled-backend 503 path are unchanged. The server, worker and API code are untouched.
- The theme toggle and its stored preference. Cream is now the first-visit theme. A visitor who stored `dark` keeps it, and `?theme=dark` still works.

## 3. Design implementation

- **Palette:** cream `#FFF7E6`, gold `#F4B63D`, charcoal `#1B1B1B` (`src/index.css`). Gold is used for fills only. Text-level accents on cream use `#8A5A00` (about 5.4:1) so they pass AA.
- **Type:** Fraunces (variable, optical sizes) for display and Inter for body and navigation. Both are self-hosted through `@fontsource-variable`, so the site makes no third-party font requests.
- **Masthead and hero** are one composition. On desktop, the gold scene panel starts behind the right side of the navigation and continues into the hero on a diagonal. Below 900 px the copy stacks above the art. A gold tab behind the nav runs down the right edge and opens into the full-width scene, so the gold stays connected to the masthead.
- **Primary button** (`CtaButton`): a charcoal block with cream text and a separate cream arrow panel. It has a hover state (the arrow nudges, which `prefers-reduced-motion` disables) and a 3 px focus outline. **View the work** is a quieter underlined link.
- **Featured Work:** a full-width charcoal band with a visible "Storefront concept" label.
- **Ways to work together:** three cream columns with the supplied icons and 1 px separators. They stack on mobile with horizontal rules.
- **Accessibility:** a skip link, focus moved to the content on route change, real `<nav>` landmarks, `aria-current`, descriptive alt text, and no text baked into page-owned bitmaps. The mockup's navigation text was removed from the hero art so the real nav renders on top.
- **SEO:** per-route titles and descriptions (`src/seo.ts`, applied in `src/applyMeta.ts`), OG image, and `noindex` on results. `index.html` carries the Home values for non-JS crawlers. There is no structured data, and nothing anywhere carries prices.

## 4. Assets and attribution

| File | Source | Treatment |
| --- | --- | --- |
| `public/brand/wordmark-charcoal.png`, `wordmark-cream.png` | Supplied wordmark (`Made-by-Marq-Stripe.png`) | White background keyed to transparent, recoloured to charcoal and cream, 640 px wide |
| `public/brand/icon-revamp.png`, `icon-build-scale.png`, `icon-full-scale.png` | Supplied package icons | Cream background keyed to transparent, cropped and squared, 192 px |
| `public/work/canyon-supply-hero-{760,1200}.webp` | Approved homepage mockup, hero region | Baked-in nav text and rule inpainted out, resized and sharpened, WebP |
| `public/work/canyon-supply-feature-{800,1400}.webp` | Approved homepage mockup, Featured Work region | Cropped, resized, WebP |
| `public/og-image.jpg` | Hero art on gold | 1200×630 |
| Fraunces, Inter | Google Fonts via Fontsource | SIL Open Font License 1.1 |

**Resolution caveat:** the Canyon Supply images are crops of a 1024×1536 mockup. They read well at the sizes used, but the featured image is upscaled about 2× on wide screens. Replace both with the original high-resolution renders when available. Canyon Supply is fictional and is shown only as a concept.

## 5. Package copy (public)

| Offer | Home summary |
| --- | --- |
| Revamp | Refresh your existing website and social profiles so they look sharper, read clearer, and work better. |
| Build & Scale | A new website built to bring in leads, or a starter storefront, with tracking and a first campaign. |
| Full Scale | One coordinated project across your website or store, your marketing, and the follow-up behind them. |

The Services page adds "who it suits" and "what it can cover" for each offer (`src/offers.ts`): basic SEO and one lightweight automation for Revamp; tracking and an initial campaign for Build & Scale; follow-up or order workflows for Full Scale. Every offer is inquiry-led. `tests/content.test.ts` fails the build if any source file or `index.html` contains a dollar amount, a "starting at" or "per month" phrase, or a price placeholder.

## 6. Verification

| Check | Result |
| --- | --- |
| `npm run build` (tsc for app, worker and server, plus vite) | pass |
| `npm run build:server` | pass |
| `npm run lint` (oxlint) | pass, 0 warnings |
| `npm test` | 77/77 pass (51 existing + 26 new content guards) |
| Screenshots at 390, 768 and 1440 px for Home, Work, Services, How it works, About, Contact and Audit, plus Home in the charcoal theme | `docs/revamp/*.jpg`; no horizontal overflow, no console errors |
| Link crawl of every route | every `href` resolves to a known route or a valid `mailto:`; every eager image loads (200, correct MIME) |
| Keyboard order on Home | Skip link → wordmark → Work → Services → About → Contact → Start a project → View the work → See the concept; the focus ring is visible |
| Disabled-backend behaviour | unchanged; covered by the existing `tests/disabled.test.ts` |
| Live and staging | **not verified**: the hosts were unreachable from this environment |

## 7. Open content decisions for the owner

1. **Contact email and domain.** The site uses `cristopher@madebymarq.com`. Confirm that it is the address to publish and that the domain is `madebymarq.com`.
2. **Legal or billing display name.** The public name is "Made by Marq", matching the wordmark. Is a different legal name needed on agreements, receipts or the payment page?
3. **Portrait.** Supply an approved photo for About, or keep the brand panel.
4. **Featured project.** Keep the Canyon Supply concept, or approve Diamond Valley (or another client) with written asset permission.
5. **High-resolution art.** Supply the original renders behind the mockup for the hero and feature images.
6. **Phone number.** Still hidden. Add a real one to `CONTACT_PHONE` if wanted.
7. **Terms.** Confirm before any of these return to the site: "No long-term contracts", any reporting or dashboard promise, and any turnaround time.
8. **Location line.** "Sandy, Utah" is kept from the old site. Confirm it should stay public.
9. **Intake naming.** The questionnaire is still the business audit underneath, at the same URL and with the same questions. Public CTAs now say "Start a project". Should the question set itself be revised for website and commerce projects? That would be a separate change to `worker/lib/questions.ts`, which also feeds the diagnosis prompt.
