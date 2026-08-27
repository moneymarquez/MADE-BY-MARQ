# Made by Marq

The public marketing and client-intake site for **Made by Marq** — Cristopher Marquez's marketing and business-scaling agency for local businesses in Sandy, Utah.

This is the front door to **Masterminds by MARQ**, not a standalone app.

## How it fits together

This repository is **frontend only**. It holds no secrets, no database connection, and no AI keys.

```
made-by-marq (this repo)            Mastermind-by-MARQ
┌──────────────────────┐            ┌────────────────────────────────┐
│ Marketing pages      │            │ worker/handlers/audit.ts       │
│ 23-question audit    │──HTTPS────▶│  /api/audit/*                  │
│ Results + booking    │            │  /api/booking/*                │
└──────────────────────┘            │                                │
                                    │ src/data/analysisEngine.ts     │
                                    │  public mode  → this site      │
                                    │  internal mode→ the CRM        │
                                    │                                │
                                    │ Supabase: crm_clients,         │
                                    │  client_audits, bookings       │
                                    └────────────────────────────────┘
```

Everything dynamic is an HTTPS call to the Masterminds Cloudflare Worker, which owns the Supabase connection, the Anthropic key, and the CRM. That split is deliberate: **this repository is public**, so keeping the data layer on the other side of an API call means there is nothing here worth leaking.

It also means a submitted audit lands in the *same* `crm_clients` / `client_audits` tables the internal CRM already uses — a public lead appears on the CRM board next to a hand-entered one, with `source='public'` the only difference. There is no sync step, because there is no second copy.

## Running it

```bash
npm install
npm run dev      # vite dev server on :5173
npm run build    # tsc -b && vite build
npm run lint     # oxlint
npm run preview  # serve the production build on :4173
```

`localhost:5173` is already in the Worker's CORS allowlist, so `npm run dev` talks to the deployed backend without a proxy.

## Configuration

| Where | What |
| --- | --- |
| `VITE_API_BASE` | The Masterminds Worker origin. Build-time only (Vite inlines it). Set in `wrangler.jsonc`. |
| `src/config.ts` | Contact email, contact phone, and the homepage proof section. |

**Before the first real deploy**, three things need attention — each is commented where it lives:

1. **`VITE_API_BASE`** — confirm the Masterminds hostname. It defaults to `https://mastermindsbymarq.com`, but the Worker is named `mastermind-by-marq` and previously proxied to `mastermindbymarq.netlify.app`. Whatever it is, this site's own origin must also be in that Worker's CORS allowlist (`worker/lib/http.ts` over there).
2. **`CONTACT_PHONE`** — empty. The design mocked up `(801) 555-0134`, which is a reserved fake-number range; the Contact page hides the phone card until a real number is set.
3. **`SHOW_PROOF`** — `false`. The only case study in the design is titled "Placeholder Taqueria" with a "Placeholder metric". Flip it on once `CASE_STUDIES` holds something real.

## Deploying

Cloudflare Workers with static assets (same model as Masterminds):

```bash
npm run build && npx wrangler deploy
```

The Worker (`worker/index.ts`) only serves `dist/`. The custom domain is wired through Cloudflare Registrar once purchased.

## Structure

```
src/
  config.ts          Contact details, API base, feature flags
  api.ts             Typed client for the Masterminds public API
  auditStore.ts      localStorage: session token, draft, submitted result
  hooks.ts           Hash routing + theme
  index.css          Design tokens (dark base, .mbm-light override)
  components/
    Chrome.tsx       Header, footer, wordmark
    Sweep.tsx        The angled light-sweep treatment
  pages/
    Home.tsx  HowItWorks.tsx  About.tsx  Contact.tsx
    Audit.tsx        The 23-question flow
    Results.tsx      Diagnosis + booking picker
worker/index.ts      Static asset server
```

## Notes on the design

Built from the supplied design spec. Three places where the implementation deliberately departs from it, each commented in the code:

- **Accent colour.** The spec defined gold in `:root` but set the component's accent prop to blue-grey, then hardcoded gold `rgba()` into every selected state. Blue-grey (`#8E9BB5`) is the chosen accent, so the hardcoded golds are gone and every accent-tinted surface derives from `--color-accent` via `color-mix`. Light mode uses a deeper blue (`#4E6488`) for contrast against the off-white background.
- **Theme default.** Dark, not the OS preference. The near-black palette is the brand identity; a first-time visitor on a light-mode laptop should still see the site as designed. An explicit choice (footer toggle, persisted) or `?theme=` overrides it.
- **Booking confirmation copy.** The spec promised "a confirmation by email and text". SMS needs a provider that isn't in this stack, so the copy says email only rather than over-promising.

## Audit flow

23 questions, one per screen, grouped into nine sections. Five question types: `text`, `long`, `number`, `choice`, `contact`. Numeric questions carry an optional **Tracked / Rough guess** tag which reaches the analysis prompt as `confirmed` / `estimated` — an untagged number is treated as estimated, the cautious default.

The question set is **served by the Worker**, not bundled here. It feeds the analysis prompt, so letting the browser supply it would let anyone rewrite that prompt.

Answers autosave per field (800ms debounce) against a server-side session keyed by an opaque token in `localStorage`, so closing the tab and coming back resumes rather than restarts. Nothing reaches the CRM until submit — an abandoned questionnaire is not a lead.
