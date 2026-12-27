# Made by Marq — Build SOPs: Amazing Websites, Web Apps & CRMs on the First Try

**Owner:** Cristopher Marquez · Made by Marq (madebymarquez.com)
**Version:** 1.0 · Dec 27, 2026
**Status:** Standing reference. Claude reads it before any client build (see CLAUDE.md).

---

## 0. How to use this file

**Purpose.** One playbook for building client websites, web apps, CRMs, dashboards, and internal systems that look and work amazing the first time the client sees them. It starts from the five Instagram reels Cristopher shared and expands to every angle a studio has to cover: intake, copy, design, the AI build loop, apps and CRMs, SEO, speed, accessibility, QA, launch, handoff, and retainer care.

**Who does what.**

| Role | Does |
| --- | --- |
| Cristopher | Sells, talks to the client, approves design direction, reviews screenshots, approves launches and sends. |
| ChatGPT | Thinking partner: intake analysis, copy drafts, design briefs, specs, review of plans. |
| Claude Code | All coding, branches, and pull requests. Builds from the brief/spec and the rules in this file. |
| Reviewer (Cristopher, ChatGPT, or a fresh Claude session) | Checks the PR against the spec and the checklists here before merge. |

**Tags used in this file.**

- **[Reel 1]** @charles.unemployed — "17 Design Polish Tips to Give Claude (Before you publish)"
- **[Reel 2]** @theecommguy — "AI builds it fast. These 10 transitions make it feel expensive."
- **[Reel 3]** @thedzianis — "11 micro-interactions AI won't add unless you ask"
- **[Reel 4]** @arshan.adili — "10 website effects AI won't add unless you ASK (Part 3)"
- **[Reel 5]** @pierredelcourr — "10 pricing designs you should steal"
- **[Research]** Added from the sources listed at the end.
- **[MBM]** Made by Marq's own offer, tools, or house rules.

**The one idea behind all five reels.** AI builds fast, but it leaves out polish, motion, and distinctive design unless you ask for it **by name**. Every reel is a list of named details. So the core method of this SOP is:

1. Decide the details up front (design system, polish list, named motion).
2. Put them in the brief by name.
3. Give Claude a way to check its own work (screenshots, tests, checklists).
4. Review against the same list before the client ever sees it.

---

## 1. The pipeline at a glance

| # | Stage | Output | Gate before moving on |
| --- | --- | --- | --- |
| 1 | Sale & scope | Signed scope, 50% deposit paid | Scope written down and agreed |
| 2 | Intake & discovery | Completed questionnaire, asset folder, content inventory | All "must-have" intake items received |
| 3 | Strategy & copy | Page list, sitemap, copy doc with real words | Copy approved (or approved placeholders marked) |
| 4 | Design direction | References, moodboard, design tokens, 1–2 key screens | Cristopher approves direction |
| 5 | Spec (ChatGPT) | Build spec with acceptance criteria | Spec reviewed against intake |
| 6 | Build (Claude Code) | One feature per PR, screenshots attached | CI green, screenshots match direction |
| 7 | Polish pass | Reel 1 polish list + named motion applied | Polish checklist passes |
| 8 | QA | QA checklist completed on real devices | No open blockers |
| 9 | Client review | Preview link, one consolidated feedback round | Client approves in writing |
| 10 | Launch | Live on client domain, SSL, redirects, analytics | Launch checklist passes |
| 11 | Handoff & payment | Handoff email, final 50% invoice, access transfer | Final payment received |
| 12 | Retainer ($99/mo) | Monthly care, updates, report | Ongoing |

**First-try rule:** the client should see a near-final site at review, not a rough draft. That only happens if stages 2–5 are done properly before any code is written.

---

## 2. Offers, scope, and project types

**Goal:** Know which track a project is on so the process fits the price and timeline.
**When:** At the sale, before the deposit link and scope go out, and again whenever the client asks for something new.

**Steps:** pick the track (2.1), write the scope using the rules (2.2), confirm it with the client, collect the deposit.

### 2.1 Tracks [MBM]

| Track | Price | Typical scope | Process depth |
| --- | --- | --- | --- |
| Quick-win website | $500 ($250 upfront / $250 on delivery) | 1–5 page marketing site, mobile-first, contact/lead form, basic SEO, launch | Full pipeline, but compressed: one design direction, one review round, fixed page count |
| Quick-win + extras | $500–$750 (as pitched) | Quick-win plus social media revamp, basic SEO, 1–2 small automations | Same, plus an automation mini-spec |
| Website management retainer | $99/month | Hosting/updates, small edits, backups, uptime, monthly check | Section 20 |
| Bigger build (web app, CRM, dashboard, client portal) | Quoted per project | Auth, data model, roles, integrations, admin | Full pipeline plus Section 12; milestones and change orders |

### 2.2 Scope rules

1. Write the scope down before building: pages, features, integrations, number of revision rounds, what the client must provide, and the delivery target.
2. Quick-win default scope (suggested): up to 5 pages (Home, Services, About, Reviews/Gallery, Contact), one contact/lead form, click-to-call, map/service area, basic on-page SEO, mobile-first, launch on the client's domain, **one** consolidated revision round.
3. Anything outside scope = change request. Log it, price it, get a yes before building it.
4. Never promise rankings, revenue, or timelines you can't control. Promise deliverables.
5. Payment rhythm [MBM]: 50% upfront, 50% on delivery. Sales/scope/deposit emails go from business@; onboarding and delivery emails go from studio@.

### 2.3 Scope control checklist

- [ ] Scope lists pages and features by name
- [ ] Revision rounds stated (default: 1 for quick-win)
- [ ] Client responsibilities listed (copy, photos, domain access, approvals)
- [ ] Out-of-scope items listed ("not included: online store, booking system, logo design…")
- [ ] Deposit paid before build starts

**Done when:** both sides can point to one written scope.

---

## 3. Intake & discovery

**Goal:** Collect everything needed to design and write before building, so the first version is right.
**When:** Right after the deposit is paid. In the ops app this is the onboarding → questionnaire step at ops.madebymarquez.com. [MBM]

### 3.1 Steps

1. Send the intake questionnaire (Template T1) from studio@.
2. Collect brand assets: logo files (SVG/PNG), colors, fonts, photos, existing site URL, social links, Google Business Profile link.
3. Build a **content inventory**: every page/section that exists today, what to keep, rewrite, or drop.
4. Interview or call for 15–20 minutes if answers are thin. Ask "what should a visitor do?" and "why do customers pick you?"
5. Define **success metrics**: calls, form leads, bookings, quote requests. Pick one primary action per page.
6. Identify the audience: who they are, what they worry about, what they search for, on what device (assume phone first).
7. Note competitors and 2–3 sites the client likes and dislikes, with reasons.
8. Record constraints: domain/DNS access, existing email, legal text, regulated claims, languages.
9. Summarize intake into a one-page **project brief** (part of Template T2).

### 3.2 Checklist: must-have before building

- [ ] Business name, what they sell, service area
- [ ] Primary goal / main call to action
- [ ] Target customer
- [ ] Services/products list with short descriptions
- [ ] Contact details the client wants public
- [ ] Logo (or approval to use a text wordmark)
- [ ] Photos (real photos preferred) or approval to use licensed stock
- [ ] 2–3 reference sites they like
- [ ] Domain situation (own it? where is DNS?)
- [ ] Who approves the work

### 3.3 Nice-to-have

- [ ] Reviews/testimonials (with permission)
- [ ] Certifications, awards, years in business
- [ ] Pricing or "starting at" ranges
- [ ] FAQs customers ask
- [ ] Brand guidelines

**Done when:** the brief answers goal, audience, offer, pages, CTA, assets, and constraints without guessing.

---

## 4. Content & copy first

**Goal:** Design around real words, not lorem ipsum, so layout, hierarchy, and length are right the first time.
**When:** After intake, before design direction and any layout work.

### 4.1 Steps [Research]

1. Write the copy doc before layout: for each page, the headline, subhead, sections, proof, and CTA.
2. Lead with the customer's outcome, not the company's history. Example: "Same-week AC repair, upfront pricing" beats "Welcome to our website."
3. One primary CTA per page, repeated at natural points (hero, after proof, end).
4. Use proof: reviews, photos of real work, numbers the client can back up, guarantees.
5. Keep sentences short. Write for a phone screen.
6. Button labels are short verbs ("Get a quote", "Book now", "Call now") so they stay on one line on small phones. [Reel 1: "Buttons on one line"]
7. Microcopy: form labels, error messages, success messages, empty states. Write them in the copy doc.
8. SEO basics in copy: page title and meta description per page, one H1 per page, service + area in natural language.
9. Get copy approved, or mark unapproved text clearly as draft.

### 4.2 Copy checklist

- [ ] Every page has a clear headline that says what/for whom/why
- [ ] Primary CTA visible without scrolling on mobile
- [ ] No placeholder text ("Lorem", "Your text here", "Generated by…") [Reel 1 shows a default preview title as a "before"]
- [ ] Claims are true and approved by the client
- [ ] Contact info consistent everywhere (name, phone, hours)
- [ ] Button labels fit on one line at 320–390 px wide

**Done when:** the copy doc covers every section of every page.

---

## 5. Design direction

**Goal:** Pick a clear visual direction before building so the AI isn't inventing one.
**When:** After copy is drafted, before the spec.

### 5.1 Steps

1. **Gather references.** 3–6 sites or screenshots: the client's likes, strong competitors, and curated galleries. Save screenshots, not just links.
2. **Moodboard.** Put references, brand colors, type samples, and photos on one page. Note *what* you like in each (layout, type, spacing, imagery, motion).
3. **Name the direction in words.** 3–5 adjectives (e.g., "warm, trustworthy, clean, local") and 3 "not this" words (e.g., "not corporate, not neon, not cluttered").
4. **Choose the layout pattern per page:** hero type, section order, card vs. list, image placement.
5. **Design key screens first:** mobile home page and one inner page. Approve those before building the rest.
6. **Plan motion** (Section 8): which named effects fit this brand. Most local-business sites need only a few.

### 5.2 Avoiding the generic "AI-looking" site [Research]

Common tells of AI-generated sites: the default sans font (Inter/Geist/system) used alone, purple-blue gradients, template dark mode with washed-out gray text, three identical icon cards, vague headlines, stock "team high-five" photos, missing share preview image, and everything centered.

Fixes:

- Pick a type pairing with character (e.g., a distinctive display face + a readable text face) and use it consistently.
- Use the client's real colors, photos, and words.
- Vary section layouts: alternate image/text, full-bleed photo, list, quote, stats.
- Use real details: specific services, neighborhoods served, real reviews.
- Give one memorable element per site (a signature hero, a custom illustration style, a designed pricing block [Reel 5]).
- Run the polish list in Section 7 before delivery. [Reel 1]

### 5.3 Made by Marq house style [MBM]

For Made by Marq's own products (ops app, madebymarquez.com): iOS 26 **Liquid Glass** style, light/dark auto. Apple's guidance: Liquid Glass is a functional layer for controls and navigation (tab bars, sidebars, toolbars) floating above content; use it sparingly and don't apply it to the content layer. Keep text contrast strong on glass, and provide a solid fallback when transparency is reduced.

For client sites, the client's brand leads. Borrow the craft (clean spacing, soft depth, clear hierarchy), not necessarily the glass look.

**Checklist:**

- [ ] 3–6 references saved as screenshots, each with "take / ignore" notes
- [ ] Moodboard made
- [ ] Direction words and "not this" words written
- [ ] Mobile home + one inner screen designed and approved
- [ ] Checked against the AI-looking tells in 5.2
- [ ] Motion picks named (Section 8)

**Done when:** Cristopher has approved one direction and the key mobile screen.

---

## 6. Design system & tokens

**Goal:** One source of truth for colors, type, spacing, radius, shadows, and motion so every page matches and Claude doesn't improvise.
**When:** After direction approval, before or as the first build PR.

### 6.1 What to define

| Token group | Define |
| --- | --- |
| Color | Background, surface, text, muted text, primary, accent, success, warning, error — for light and dark if dark mode exists |
| Type | Font families, scale (e.g., 12/14/16/18/20/24/32/40/56), weights, line heights |
| Spacing | A base unit (4 or 8 px) and a scale |
| Radius | Small / medium / large / pill |
| Shadows | Elevation levels; tinted on colored backgrounds [Reel 1] |
| Borders | Widths and colors |
| Motion | Durations (e.g., 120/200/320 ms), easing curves, spring settings |
| Breakpoints | Mobile first: 360, 390, 768, 1024, 1280 |
| Z-index | Header, overlay, modal, toast |

### 6.2 Steps & rules

1. Store tokens as CSS variables (or the framework's theme config). Components use tokens, never raw hex values.
2. **All shades of one color share the same hue.** Status colors keep their meaning (green = success, red = error) but are tuned to fit the palette. [Reel 1: "All shades the same hue", "Keep the meaning, change the shade"]
3. **Tint shadows** toward the background color instead of pure gray on colored surfaces. [Reel 1]
4. **No thin fonts on small text.** Small labels and badges use medium or semibold weights. [Reel 1: "Thin strokes vanish at small sizes"]
5. Text contrast at least 4.5:1 for normal text, 3:1 for large text. [Research: WCAG 1.4.3]
6. Put the tokens and component rules in the repo (e.g., `design/tokens.md` or the theme file) and point CLAUDE.md at it. [Reel 1: "Use my design system"]

### 6.3 Alignment & layout [Reel 1]

- **Fewer alignment lines.** Elements on a page should share a small number of left edges. "One stray edge is what looks off."
- Consistent gutters and section padding.
- Use a grid; align headings, body, cards, and buttons to it.
- **Hang quote marks** outside the text block so every line of a pull quote starts on the same edge. [Reel 1]

**Checklist:**

- [ ] All token groups in 6.1 defined, light and dark if needed
- [ ] Components use tokens only
- [ ] Shades share hues; shadows tinted on color [Reel 1]
- [ ] Contrast passes for text on every surface
- [ ] Tokens file referenced from CLAUDE.md

**Done when:** tokens exist in code, and a components page (or Storybook-style preview) shows buttons, inputs, cards, and type in all states.

---

## 7. The polish pass (pre-publish checklist)

**Goal:** Remove the small tells that make a site look "vibe coded."
**When:** After the main build, before QA. Also paste this list into Claude as a polish task. [Reel 1]

**Steps:** paste the polish prompt (7.2) into Claude Code as its own PR, review the before/after screenshots against the 17 items, and fix anything left.

### 7.1 The 17 polish tips [Reel 1]

| # | Tip (reel wording) | What to check |
| --- | --- | --- |
| 1 | Fewer alignment lines | Shared left edges; no stray offsets |
| 2 | Meta tags + preview image | Title, description, Open Graph image so Google and group chats show a branded preview |
| 3 | 24 fps or more | Animations stay smooth (aim 60 fps); animate transform/opacity, not layout |
| 4 | All shades the same hue | Palette harmony; status colors tuned to the palette |
| 5 | Buttons on one line | Button labels never wrap on small phones |
| 6 | Eased gradients | Gradient fades ease out instead of ending in a hard line |
| 7 | Slashed zeros in code | Monospace/code and IDs use slashed zeros so 0 ≠ O |
| 8 | Fade overlaps as a group | Overlapping items (avatar stacks) fade together, not one by one |
| 9 | Highlights stick out | Highlight/marker backgrounds extend slightly past the text |
| 10 | Use my design system | Components follow the tokens; no one-off styles |
| 11 | Keep the focus ring | Never remove focus outlines; style them instead |
| 12 | Nothing scrolls sideways | No horizontal scroll at any width |
| 13 | No thin small text | Small text is legible weight |
| 14 | Urgency in words | Don't rely on red alone; add words/icons ("Overdue", "Due Aug 9") |
| 15 | Full screens in svh | Use `svh`/`dvh` so mobile browser bars don't make full-height sections jump |
| 16 | Tint shadows on color | Shadows tinted to the surface color |
| 17 | Hang the quote marks | Opening quote hangs outside so lines align |

### 7.2 Polish prompt to give Claude [Reel 1, adapted]

```text
Polish pass before publish. Do not change content or layout structure. Go through every page and fix:
1. Alignment: minimize distinct left edges; align to the grid.
2. Meta: every page has a unique title, meta description, og:title, og:description, og:image (1200x630), favicon.
3. Motion: animations use transform/opacity and stay smooth; no jank.
4. Color: all shades of a color share one hue; status colors keep meaning but match the palette.
5. Buttons: labels never wrap at 320–430px widths.
6. Gradients: fades use eased stops, no hard edges.
7. Code/IDs: slashed zero in monospace.
8. Overlapping groups fade as one group.
9. Text highlights extend slightly past the text.
10. Use only design tokens from <tokens file>.
11. Keep visible focus rings on all interactive elements.
12. No horizontal scrolling at any width from 320px up.
13. No thin weights on text under 14px.
14. Never use color alone to show status or urgency; add words or icons.
15. Full-height sections use svh/dvh, not 100vh.
16. Shadows on colored backgrounds are tinted, not gray.
17. Pull quotes hang the opening quote mark.
Then take mobile (390px) and desktop (1440px) screenshots of every page, light and dark if supported, and list what you changed per item.
```

**Checklist:** the 17 items in 7.1 (copy-paste version: Template T8).

**Done when:** all 17 items pass on every page, confirmed by screenshots.

---

## 8. Motion, transitions & micro-interactions

**Goal:** Add the named motion details that make a site feel expensive, without hurting speed or accessibility.
**When:** During design direction (choose), during build (implement), during polish (tune).

**Steps:** choose motions from the menus during design direction, name them in the brief (8.6), have Claude implement them, then tune timing and check reduced motion and performance.

### 8.1 Principle [Reel 2] [Reel 3] [Reel 4]

AI skips these unless you **ask for them by name**. Keep a named menu (below), pick a few per project, and name them in the brief. When copying a reference, match its real springs and timings. [Reel 3 caption]

### 8.2 Menu A — UI transitions that feel expensive [Reel 2]

| Name | What it does | Good for |
| --- | --- | --- |
| Filter reflow | Filtered grid cards glide to new spots instead of snapping | Galleries, portfolios, product grids |
| Spotlight border | Light traces the card edge following the cursor | Feature cards (desktop hover) |
| Bottom sheet spring | Sheet overshoots slightly, then settles | Mobile menus, filters, checkout |
| Floating label | Label shrinks and floats up as you type | Forms (keep a real label; see 8.5) |
| Sticky header shrink | Header compacts smoothly on scroll | Marketing sites, dashboards |
| Accordion glide | Sections expand and content below slides, no jump | FAQs |
| Badge pop | Count springs in with a small overshoot | Notifications in apps/CRMs |
| Scroll reveal stagger | Items fade up one after another as they enter | Section entrances |
| OTP auto-advance | Each digit fills and focus moves to the next box | Login/verification codes |
| Underline sweep | Nav underline slides between tabs | Navigation, tabs |

### 8.3 Menu B — Micro-interactions [Reel 3]

| Name | What it does |
| --- | --- |
| Arrow relay | Arrow hands off to a new arrow on hover ("Notice the arrow handing off") |
| Letter roll | Each letter rolls up on hover |
| Square fill | A square grows to fill the button |
| Tracing outline | Outline traces around the button |
| Lift and tilt | Arrow lifts and tilts up |
| Closing brackets | Corner brackets close in around the button |
| To Sent | Button resizes and changes to "Sent" after submit |
| Selection hop | Icon (e.g., bag) hops up when selected |
| Plus to cross | Plus rotates/morphs into × (open/close) |
| Pen underline | Underline draws in, then leaves to the right |
| Cursor ring | A ring opens around the cursor/target |

### 8.4 Menu C — Premium website effects [Reel 4]

| # | Effect (on-screen name) | Notes |
| --- | --- | --- |
| 1 | Parallax layers | Depth on scroll; keep subtle |
| 2 | Scroll video | Video plays/scrubs as you scroll; heavy — compress and lazy-load |
| 3 | Link preview | Hovering a link shows a preview image |
| 4 | Rising lines | Headline lines rise in one by one |
| 5 | Hero zoom | Zoom through the hero on scroll |
| 6 | Circle reveal | Image revealed through a growing circle |
| 7 | Film grain | Grain texture over everything; keep opacity low |
| 8 | Curved text | Text bends along a curve (SVG textPath) |
| 9 | Logo menu | Logo turns into a menu |
| 10 | Sticky titles | Section titles stick while content scrolls |

### 8.5 Motion rules [Research + judgment]

1. **Budget:** quick-win local-business site = 2–4 subtle motions (e.g., sticky header shrink, scroll reveal stagger, one button hover). Portfolio/brand sites can use more from Menu C.
2. **Respect reduced motion:** honor `prefers-reduced-motion: reduce` by disabling or simplifying non-essential animation.
3. **Performance:** animate `transform` and `opacity`; avoid animating width/height/top/left. Keep motion at 24 fps minimum, aim for 60. [Reel 1]
4. **No layout shift:** reveals must not push content or cause CLS.
5. **Touch devices:** hover effects need a tap/focus equivalent or must be decorative only.
6. **Forms:** floating labels are fine visually, but every field still needs a programmatic label; don't rely on placeholder-only labels. [Research: NN/g]
7. **Speed of interaction:** UI transitions ~120–320 ms; nothing should make the user wait.
8. Use CSS transitions, the Web Animations API, or the View Transitions API where supported; add a library only if needed.

### 8.6 Motion spec line for briefs

```text
Motion: sticky header shrink on scroll; scroll reveal stagger on section entry (max 60ms stagger, 400ms duration); button hover = arrow relay on primary CTAs. Respect prefers-reduced-motion. Animate transform/opacity only. No layout shift.
```

**Checklist:**

- [ ] Motions chosen fit the brand and the motion budget
- [ ] Each motion named in the brief
- [ ] Smooth on a real phone; transform/opacity only
- [ ] `prefers-reduced-motion` handled
- [ ] Hover effects have a touch/focus equivalent or are decorative
- [ ] No layout shift

**Done when:** chosen motions are implemented by name, smooth on a real phone, and disabled/simplified with reduced motion.

---

## 9. Conversion sections: hero, proof, pricing, forms

**Goal:** Make the parts of the page that drive action clear and well designed.
**When:** During copy, design direction, and build of the home, services, pricing, and contact pages.

**Steps:** write the hero around the main CTA (9.1), place proof near CTAs (9.2), decide whether pricing gets a designed concept (9.3), build forms for completion and reliable delivery (9.4).

**Checklist:**

- [ ] Hero says what/for whom/where; CTA visible on mobile without scrolling
- [ ] Proof near CTAs
- [ ] Pricing (if shown) readable on mobile; prices approved
- [ ] Forms: visible labels, right mobile keyboards, clear errors, confirmation, spam protection
- [ ] Test lead arrives at every destination

### 9.1 Hero

- Says what the business does, for whom, and where, in one headline.
- Primary CTA + secondary CTA (e.g., "Get a quote" + "Call now").
- Real photo or strong visual; readable text over images (overlay or solid panel).
- Fits on a phone screen without scrolling past the CTA; use `svh` for full-screen heroes. [Reel 1]

### 9.2 Proof

- Reviews with names/initials as the client permits, star ratings, project photos, logos of partners, guarantees.
- Place proof near CTAs.

### 9.3 Pricing sections [Reel 5]

Pricing can be a designed, on-brand, interactive moment instead of three plain cards. Reel 5 concepts:

1. Liquid gradient cards
2. Tear-away tickets
3. Interactive file folders
4. Floating glass layers
5. Rotating floral patterns
6. Sliding vinyl records
7. Stacked credit cards
8. Interactive pricing staircase
9. Racing speedometer dial
10. Interactive audio waveform

Rules:

- Pick a concept that fits the client's brand (a music teacher → vinyl records; a creative studio → file folders). Don't use a novelty concept where clarity matters more (e.g., emergency services).
- Prices, what's included, and the CTA must stay readable on mobile; the concept is decoration around clear information.
- Highlight one recommended plan; keep plan comparison simple.
- Only show prices the client approved.

### 9.4 Forms & lead capture [Research]

- Ask only for what you need to respond (name, phone or email, what they need). Every extra field lowers completion.
- Visible labels on every field; placeholders are hints, not labels.
- Correct mobile keyboards: `type="tel"`, `type="email"`, `autocomplete` attributes.
- Tap targets at least 24×24 CSS px (WCAG 2.2 minimum), ideally ~44 px on mobile.
- Inline validation with clear messages in words, not just red. [Reel 1: "Urgency in words"]
- Submit button shows progress, prevents double submit, then confirms ("Sent" state). [Reel 3: "To Sent"]
- Success message says what happens next ("We'll call you within one business day").
- Spam protection: honeypot field and/or a privacy-friendly challenge; server-side validation always.
- Deliver leads somewhere reliable: email notification to the client + store in the ops CRM/database. Test both.
- Thank-you page or event for conversion tracking (Section 15).
- Click-to-call and click-to-text links on mobile.

**Done when:** a test submission arrives at every destination and the visitor sees a clear confirmation.

---

## 10. AI build workflow: ChatGPT specs → Claude Code builds

**Goal:** Get first-try quality from AI by giving it complete context, references, rules, and a way to check itself.
**When:** Every build. [MBM] ChatGPT = thinking/specs; Claude Code = all coding and PRs.

### 10.1 Steps: the loop

1. **ChatGPT writes the spec** from the intake brief, copy doc, and design direction (Template T3).
2. **Cristopher reviews the spec** (or has it checked against intake). Fix gaps before building.
3. **Claude Code plans first**: ask for a plan before code on anything non-trivial. Review the plan.
4. **Claude builds one feature per PR** on a branch.
5. **Claude checks its own work**: build, lint, typecheck, tests, and screenshots at mobile and desktop widths. [Research: Claude Code docs — give Claude a check it can run]
6. **Review the PR** against the spec and checklists; request fixes with screenshots.
7. **Merge**, then next feature.
8. **Polish pass** (Section 7), then **QA** (Section 16).

### 10.2 Giving AI references

- Attach screenshots of approved mockups and reference sites to the brief. Images beat descriptions. [Research: Claude Code docs — paste the screenshot]
- Say what to take from each reference ("use this hero layout and spacing; ignore its colors").
- Name effects from the menus in Section 8.
- Point to the design tokens file.
- Include the copy doc so it doesn't invent text.

### 10.3 Prompt patterns that help

- Describe the outcome and what "done" looks like, including edge cases. [Research]
- Say "be ambitious" when you want empty states, error states, and keyboard support, not just the layout. [Research: Claude Code docs]
- Ask for evidence: the commands run and their output, plus screenshots. "All tests pass" alone is not evidence. [Research]
- Ask for a review against the spec: "review the diff against SPEC.md; report gaps that affect correctness; skip style." [Research]
- One task per prompt/PR. Big vague prompts cause drift.

### 10.4 CLAUDE.md / project rules [Research]

Keep CLAUDE.md short: only what Claude can't learn by reading the code. Include:

```markdown
# Project
Client site for <business type>. Stack: <framework>. Deploy: <host>.

# Commands
- Install: <cmd>
- Dev: <cmd>
- Build: <cmd>
- Lint / typecheck / test: <cmds>

# Design
- Tokens: <path>. Use tokens only; no raw hex in components.
- Style: <direction words>. Mobile-first. Light/dark: <yes/no>.
- Polish checklist: docs/polish-checklist.md (run before any PR is marked ready).

# Rules
- One feature per PR. Include mobile (390px) and desktop (1440px) screenshots.
- Never commit secrets or .env files. Use env vars; document names in .env.example.
- Do not change applied migrations; add a new one.
- Do not deploy to production or change DNS.
- Ask before adding dependencies.

# Definition of done
- Build, lint, typecheck, tests pass (paste output).
- Screenshots attached; no horizontal scroll at 320px.
- Accessibility: labels, focus rings, contrast, alt text.
```

Put longer procedures (polish checklist, QA checklist, launch checklist) in separate files or skills and reference them, so CLAUDE.md stays short. [Research]

Rules that must never be broken (never read/commit `.env`, never touch applied migrations) are more reliable as tool settings/hooks or branch protection than as prose. [Research]

### 10.5 One feature per PR

- Examples: "Header + mobile menu", "Home hero + proof", "Contact form + email delivery", "SEO meta + sitemap".
- Each PR: description, screenshots (mobile + desktop, light + dark if applicable), test output, checklist.
- Small PRs are easier to review on an iPad and easier to revert.

### 10.6 Iteration loop for visual quality

1. Claude builds → screenshots.
2. Compare screenshots to the approved direction side by side.
3. Give feedback as specific, located notes: "Hero headline wraps to 4 lines at 390px; reduce size to token `text-4xl`" — not "make it nicer."
4. Batch feedback into one message per round.
5. Repeat until the screenshot passes the design and polish checklists.

### 10.7 Reviewing on iPad/iPhone [MBM]

- Open the preview link in Safari; check portrait and landscape.
- Use the PR screenshots for quick review; leave comments on the PR or pass notes to Claude.
- Check tap targets, sticky elements, and the keyboard overlapping form fields.

**Checklist:**

- [ ] Spec has acceptance criteria and PR breakdown
- [ ] References attached with "take / ignore" notes
- [ ] CLAUDE.md short and points to tokens, polish, and QA checklists
- [ ] Plan reviewed before code on non-trivial work
- [ ] Each PR: one feature, check output pasted, mobile + desktop screenshots
- [ ] PR reviewed against the spec

**Done when:** every PR is merged with screenshots and passing checks, and the polish pass is complete.

---

## 11. Building marketing websites (quick-win track)

**Goal:** Deliver a $500 quick-win site that looks custom and converts, fast.
**When:** For every quick-win website project, from deposit to launch.

### 11.1 Suggested page structure

| Page | Sections |
| --- | --- |
| Home | Hero + CTA, services overview, proof/reviews, why choose us, service area, FAQ, final CTA, footer |
| Services | One block per service: what, who it's for, what's included, CTA |
| About | Story, team/owner photo, values, credentials |
| Reviews / Gallery | Testimonials, before/after photos |
| Contact | Form, phone, email, hours, map or service area |

### 11.2 Steps

1. Intake → brief → copy doc → design direction (Sections 3–6).
2. Spec in ChatGPT (Template T4 for Claude).
3. Claude PR 1: project setup, tokens, layout shell (header, footer, nav), fonts.
4. PR 2: Home page.
5. PR 3: Inner pages.
6. PR 4: Contact form + lead delivery + spam protection.
7. PR 5: SEO (meta, sitemap, robots, structured data), analytics.
8. PR 6: Polish pass.
9. QA → client review → launch → handoff.

### 11.3 Quick-win time budget (suggested)

| Day | Work |
| --- | --- |
| 0 | Deposit, intake sent |
| 1 | Intake complete, copy draft, direction approved |
| 2 | Build pages |
| 3 | Forms, SEO, polish, QA |
| 4 | Client review, fixes |
| 5 | Launch, handoff, final payment, retainer offer |

Adjust to real client response times; the clock depends on the client providing assets.

**Checklist:**

- [ ] Every page in scope built with approved copy
- [ ] Contact/lead form delivers
- [ ] Click-to-call works on mobile
- [ ] SEO basics and share preview done
- [ ] Polish pass done
- [ ] QA checklist (T5) passed

**Done when:** QA and launch checklists pass and the client has approved.

---

## 12. Web apps, CRMs & dashboards

**Goal:** Build systems that handle real data safely: correct model, correct permissions, reliable integrations.
**When:** Any project with logins, stored records, roles, or workflows (including Made by Marq's own ops app).

### 12.1 Steps: data model first [Research]

1. List the **entities** (e.g., Lead, Client, Project, Invoice, Task, Note, User) and their fields.
2. Define **relationships** (a Client has many Projects; a Project has many Tasks).
3. Define **statuses and lifecycles** (Lead: new → contacted → qualified → proposal → won/lost).
4. Define **who can see/change what** per entity.
5. Write it down as a schema diagram or table list before UI work.
6. Design screens from the model and the user's daily workflow, not the other way around.

### 12.2 Roles & permissions

- List roles (e.g., owner, manager, staff, client) and a permission matrix: view / create / edit / delete / approve per area.
- Enforce permissions on the **server/database**, not only by hiding buttons.
- In Postgres/Supabase, use Row Level Security policies; test them as each role. [Research]
- Least privilege: client users see only their own records.

### 12.3 Auth

- Use a proven auth provider/library; don't roll your own password storage.
- Secure sessions (HTTP-only, secure cookies), password reset, optional MFA for admins.
- Rate-limit login and code entry; OTP inputs can use auto-advance. [Reel 2]
- Invite flows for staff/clients; deactivate instead of deleting users with history.

### 12.4 Migrations

- Every schema change is a numbered migration in version control.
- Never edit a migration that has already been applied; add a new one.
- Never change the remote database by hand once migrations are in use. [Research: Supabase]
- Test migrations on a local/staging database before production; take a backup before production migrations.
- When two features both add a migration, the second to merge renumbers. [MBM]
- Plan backward-compatible changes (add column → backfill → switch reads → remove later).

### 12.5 Integrations

| Integration | Rules |
| --- | --- |
| Payments (Stripe) | Use hosted Checkout/Payment Links where possible; verify webhook signatures; handle duplicate events idempotently (store processed event IDs); test in test mode before live; never store card numbers. [Research] |
| Email (e.g., Resend) | Verified sending domain (SPF/DKIM); templates; log sends; sending flags off until the owner turns them on. [MBM] |
| Calendars (Google) | OAuth with minimal scopes; store refresh tokens encrypted; handle revoked access. |
| Documents/e-sign | Track status (sent, viewed, signed); store signed copies. |
| Webhooks in general | Verify signatures, respond fast, process idempotently, log failures, retry safely. |

### 12.6 Audit logs & approvals

- Record who did what, when, on which record, with before/after for important changes.
- Sensitive actions (refunds, deletes, permission changes, sending to many people, overriding gates) require approval and are logged.
- Show history on the record page.

### 12.7 App UX

- Dashboards: show the few numbers that drive decisions first; clear labels; obvious primary actions.
- Lists: search, filters, sort, pagination; filter reflow for visual polish. [Reel 2]
- Every screen has loading, empty, error, and success states.
- Mobile: apps installed to the Home Screen have no browser back button, so include visible Back buttons. [MBM]
- Notifications/badges: badge pop for new counts. [Reel 2]
- Destructive actions: confirm, and allow undo where possible.

### 12.8 App checklist

- [ ] Schema documented; migrations numbered and tested
- [ ] Permission matrix written and enforced server-side
- [ ] RLS/policies tested per role
- [ ] Auth flows tested (sign up/invite, login, reset, logout, expired session)
- [ ] Integrations tested with test credentials; webhooks verified and idempotent
- [ ] Audit log records key actions
- [ ] Approvals in place for sensitive actions
- [ ] Loading/empty/error states on every screen
- [ ] Works on iPhone/iPad widths

**Done when:** each role can complete its core workflow end to end on staging with correct permissions.

---

## 13. SEO (technical + local)

**Goal:** Make the site easy for search engines to find, understand, and show well, and help local businesses appear for local searches.
**When:** Plan during copy and spec; implement before QA; verify after launch in Search Console.

**Steps:** write titles/descriptions per page, set up sitemap/robots/canonicals, add structured data, align local listings, submit to Search Console after launch.

### 13.1 Technical SEO checklist [Research]

- [ ] Unique, descriptive `<title>` on every page (not "Home")
- [ ] Meta description per page
- [ ] One H1 per page; logical H2/H3 structure
- [ ] Clean URLs; canonical tags
- [ ] `sitemap.xml` submitted in Google Search Console
- [ ] `robots.txt` allows indexing on production (and blocks staging)
- [ ] Open Graph + preview image (1200×630) and favicon [Reel 1: "Meta tags + preview image"]
- [ ] Images have descriptive alt text and are compressed
- [ ] Mobile-friendly; Core Web Vitals in the "good" range (Section 14)
- [ ] HTTPS everywhere; one preferred domain (www or non-www) with redirects
- [ ] Custom 404 page with links back
- [ ] Structured data where relevant (LocalBusiness, Organization, Breadcrumb)

### 13.2 Local SEO [Research]

- [ ] Google Business Profile claimed/updated by the client: categories, hours, services, photos, service areas. Service-area businesses that don't serve customers at their address should hide the address on the profile.
- [ ] Name, phone, and address/service area consistent across site, profile, and directories
- [ ] Service + area pages only where there's real, unique content
- [ ] `LocalBusiness` structured data with accurate details
- [ ] Reviews: ask happy customers; show reviews on the site with permission
- [ ] Embedded map or clear service-area list

### 13.3 Made by Marq note [MBM]

madebymarquez.com must not mention a specific home city anywhere. For Made by Marq's own pages, use service-area or remote wording instead of a street address or city.

**Done when:** Search Console shows the sitemap processed, pages indexable, and structured data valid in the Rich Results Test.

---

## 14. Performance & Core Web Vitals

**Goal:** Fast on a phone on mobile data.
**When:** During build (images, fonts, scripts), during the polish pass (motion), and in QA.

**Checklist:**

- [ ] LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1 (or Lighthouse mobile 90+)
- [ ] Images modern format, sized, lazy-loaded below the fold only
- [ ] Fonts limited and preloaded/swapped
- [ ] Third-party scripts deferred
- [ ] Heavy effects don't block first paint
- [ ] Tested on a real phone over cellular

### 14.1 Targets [Research: web.dev]

| Metric | Good |
| --- | --- |
| LCP (Largest Contentful Paint) | ≤ 2.5 s |
| INP (Interaction to Next Paint) | ≤ 200 ms |
| CLS (Cumulative Layout Shift) | ≤ 0.1 |

Measured at the 75th percentile of real visits. Lab tools (Lighthouse/PageSpeed Insights) are a guide.

### 14.2 Steps

1. Optimize images: modern formats (WebP/AVIF), correct sizes, `srcset`, lazy-load below the fold, but **don't** lazy-load the hero/LCP image.
2. Preload the hero image and critical fonts; use `font-display: swap`; limit font families/weights.
3. Set width/height or aspect-ratio on images, embeds, and ads to prevent layout shift.
4. Keep JavaScript small; remove unused libraries; defer non-critical scripts (chat widgets, analytics).
5. Heavy effects (scroll video, parallax, grain) must be compressed and must not block first paint. [Reel 4 effects — judgment]
6. Animations use transform/opacity and stay smooth. [Reel 1]
7. Cache static assets; use a CDN if the host supports it.
8. Test on a real phone over cellular, not just desktop.

**Done when:** Lighthouse mobile performance is strong (target 90+) and no layout shifts are visible while loading.

---

## 15. Accessibility, mobile-first, analytics

**Goal:** Usable by everyone, great on phones, and measurable.
**When:** Accessibility and mobile rules apply from design through QA; analytics is set up before launch and verified after.

**Steps:** apply the accessibility and mobile-first rules while designing and building, set up analytics and key events before launch, and verify all three in QA.

### 15.1 Accessibility checklist [Research: WCAG 2.2]

- [ ] Text contrast ≥ 4.5:1 (3:1 large text)
- [ ] Visible focus ring on every interactive element [Reel 1: "Keep the focus ring"]
- [ ] Full keyboard navigation; logical tab order; skip link
- [ ] Form fields have labels; errors described in text
- [ ] Alt text on meaningful images; empty alt on decorative ones
- [ ] Don't use color alone to convey meaning [Reel 1: "Urgency in words"]
- [ ] Tap targets ≥ 24×24 CSS px (bigger on mobile)
- [ ] Focused elements not hidden behind sticky headers/footers
- [ ] `prefers-reduced-motion` respected
- [ ] Page language set (`<html lang="en">`)
- [ ] Videos have captions if they carry speech

### 15.2 Mobile-first [MBM: Cristopher reviews on iPad/iPhone]

- Design at 390 px first, then scale up.
- No horizontal scrolling at 320 px and up. [Reel 1]
- Full-height sections use `svh`/`dvh`. [Reel 1]
- Sticky headers/CTAs must not cover content; respect safe areas (`env(safe-area-inset-*)`).
- Buttons and links easy to tap with a thumb; primary CTA reachable.
- Inputs at least 16 px font size to avoid iOS zoom on focus.
- Test in iOS Safari, including the keyboard open on forms.

### 15.3 Analytics & conversion tracking [Research]

- [ ] Analytics installed (e.g., GA4 or a privacy-friendly alternative)
- [ ] Key events: form submit success (`generate_lead`), click-to-call, click-to-email, booking click
- [ ] Fire lead events only on successful submission, once
- [ ] Google Search Console verified
- [ ] Privacy policy page if analytics/forms collect personal data; cookie notice if required
- [ ] Access to analytics owned by the client (or shared with them)

**Done when:** a test lead shows up as a conversion event and in the lead destination.

---

## 16. QA before delivery

**Goal:** Catch everything before the client does.
**When:** After the polish pass, before sending the preview.

### 16.1 Steps

1. Run the QA checklist (Template T5) on the preview/staging URL.
2. Test on real devices: iPhone Safari, Android Chrome, iPad, desktop Chrome/Safari.
3. Run Lighthouse (mobile) for performance, accessibility, best practices, SEO.
4. Submit every form with test data; confirm delivery.
5. Click every link and button.
6. Check light/dark if supported.
7. Log issues, fix in small PRs, re-test.

**Checklist:** Template T5 (QA checklist).

**Done when:** no blockers remain and the checklist is saved with the project.

---

## 17. Client review & revisions

**Goal:** Get one clear approval without endless rounds.
**When:** After QA passes.

**Checklist:**

- [ ] Preview link works on phone
- [ ] Review note explains what to check and the deadline
- [ ] Feedback collected as one list
- [ ] Out-of-scope requests logged as change requests (T10)
- [ ] Written approval saved

### 17.1 Steps

1. Send the preview link from studio@ with a short note: what's done, what to check, how to send feedback, and the deadline.
2. Ask for **one consolidated list** of changes.
3. Separate in-scope fixes from change requests.
4. Apply changes in small PRs; send updated screenshots.
5. Get written approval ("Approved to launch").

### 17.2 Review message outline

```text
Subject: Your website preview is ready

Hi <Name>,

Your new site is ready to preview: <preview link>

Please check it on your phone first. Look at:
- Your services and wording
- Photos
- Contact details and hours
- The contact form (send a test)

Reply with one list of any changes by <date>. Once you approve, we'll launch on <domain>.

Thanks,
Cristopher
Made by Marq
```

**Done when:** written approval received.

---

## 18. Launch

**Goal:** Go live safely with no downtime surprises, broken links, or lost email.
**When:** After written client approval (and, per the payment terms, as agreed for the final payment).

**Checklist:** Template T6 (launch checklist).

### 18.1 Steps

1. Run the launch checklist (Template T6).
2. Back up the current site (if replacing one) and export DNS records before changing anything.
3. Lower DNS TTL a day ahead if possible.
4. Point the domain to the new host; keep MX/email records untouched.
5. Confirm SSL certificate issued and HTTPS redirect works.
6. Add redirects from old URLs to new ones.
7. Remove staging noindex on production.
8. Submit sitemap in Search Console.
9. Re-run smoke tests on the live domain.

**Done when:** the live domain loads over HTTPS, forms deliver, analytics records visits, and email still works.

---

## 19. Handoff, payment & communication

**Goal:** Close the project cleanly, get paid, and set up the retainer.
**When:** Right after launch is verified.

**Checklist:**

- [ ] Handoff email sent from studio@
- [ ] Final 50% invoice/payment link sent
- [ ] Account ownership/access documented
- [ ] Retainer offered
- [ ] Review/testimonial and portfolio permission requested
- [ ] Project marked delivered in ops

### 19.1 Steps

1. Send the handoff email (Template T7) from studio@.
2. Include: live URL, what was delivered, how to request edits, where leads go, accounts/access list, invoice for the remaining 50%.
3. Transfer ownership of accounts that belong to the client (domain, analytics, Business Profile) or document shared access.
4. Offer the $99/month management retainer.
5. Ask for a review/testimonial and permission to show the site in the portfolio.
6. Log the project as delivered in the ops app.

### 19.2 Communication rhythm

- Kickoff: scope + intake.
- Direction: design approval.
- Preview: review request.
- Launch: live notice + invoice.
- 7 days after launch: check-in.
- Monthly (retainer): short report.

**Done when:** final payment received and handoff sent.

---

## 20. $99/month website management retainer

**Goal:** Keep client sites fast, secure, current, and producing leads, and build recurring income. [MBM]
**When:** Offer at handoff; run monthly for each retainer client.

**Checklist:**

- [ ] Uptime, SSL, domain expiry checked
- [ ] Backups verified
- [ ] Updates applied via staging
- [ ] Forms tested
- [ ] Analytics and Search Console reviewed
- [ ] Edits within the monthly limit done
- [ ] Monthly report sent

### 20.1 Suggested inclusions (decide and write into the retainer terms)

- Hosting monitoring and uptime checks
- SSL and domain renewal reminders
- Backups
- Software/dependency and security updates
- Small content edits (set a monthly limit, e.g., up to 30 minutes)
- Form/lead delivery checks
- Monthly summary: visits, leads, issues fixed, suggestions

### 20.2 Steps: monthly routine

1. Check uptime, SSL expiry, domain expiry.
2. Check backups exist and can be restored.
3. Apply updates on staging first, then production.
4. Test forms.
5. Review analytics and Search Console for errors.
6. Run Lighthouse; fix regressions.
7. Apply queued content edits.
8. Send the monthly report.

### 20.3 Monthly report outline

```text
<Month> website report — <Business>
- Uptime: <%>
- Visits: <n> (change vs last month)
- Leads: <forms> form submissions, <calls> call clicks
- Updates & fixes: <list>
- Content changes: <list>
- Recommendations: <1–3 items>
```

**Done when:** each retainer client gets a monthly check and report.

---

## 21. Security & privacy basics

**Goal:** Protect client and customer data and avoid leaked keys.
**When:** From project setup through launch and retainer care.

**Checklist:** the rules in 21.1.

### 21.1 Steps & rules [Research: OWASP]

- [ ] Never commit secrets, API keys, or `.env` files. Add `.env` to `.gitignore`; keep `.env.example` with names only.
- [ ] Secrets live in environment variables on the host (and a secrets manager where available).
- [ ] Separate keys for staging and production; test keys for testing.
- [ ] Rotate any key that was exposed (in a repo, screenshot, chat, or log).
- [ ] Least privilege: client access limited to what they need; scoped tokens per client/integration.
- [ ] Don't paste secrets into AI chats, issues, or public repos. (moneymarquez/MADE-BY-MARQ is public.) [MBM]
- [ ] Server-side validation on all inputs; sanitize output.
- [ ] HTTPS only; secure cookies.
- [ ] Backups for databases; test restores.
- [ ] Privacy policy for sites collecting personal data; collect only what's needed.
- [ ] Don't publish private client details (addresses, personal phones) without permission.

**Done when:** secret scan is clean and access list is documented.

---

## 22. Templates (copy-paste)

### T1. Client intake questionnaire

```text
MADE BY MARQ — WEBSITE INTAKE

BUSINESS
1. Business name (as it should appear on the site):
2. What do you do, in one sentence?
3. Where do you serve customers? (cities/areas; do customers visit you, or do you go to them?)
4. Years in business:
5. What makes customers choose you over competitors?

GOALS
6. What should the website do for you? (more calls, quote requests, bookings, look professional…)
7. What is the #1 action you want a visitor to take?
8. How will you know the site is working?

CUSTOMERS
9. Who is your ideal customer?
10. What do they usually ask or worry about before buying?
11. What do they search for online?

SERVICES / OFFER
12. List your services/products with a short description each:
13. Do you want prices shown? If yes, list them:
14. Any offers, guarantees, or financing?

CONTENT & ASSETS
15. Current website (if any):
16. Logo files (attach; SVG or PNG preferred):
17. Brand colors / fonts (if any):
18. Photos of your work, team, or location (attach):
19. Reviews/testimonials we can use:
20. Certifications, awards, licenses:
21. Social media links:
22. Google Business Profile link:

DESIGN
23. 2–3 websites you like, and why:
24. Any websites you don't like, and why:
25. 3 words that describe how your brand should feel:
26. Light, dark, or both?

CONTACT DETAILS TO SHOW
27. Phone:
28. Email:
29. Hours:
30. Address or service area to display:

TECHNICAL
31. Do you own a domain? Where is it registered?
32. Who manages your domain/DNS?
33. Do you use email on that domain? (We must not break it.)
34. Any tools to connect? (booking, payments, CRM, calendar)

PROJECT
35. Who approves the design and launch?
36. Target launch date:
37. Anything else we should know?
```

### T2. Design brief

```text
DESIGN BRIEF — <Business>

Project type: <quick-win site / web app / CRM / dashboard>
Primary goal: <e.g., more quote requests>
Primary CTA: <e.g., "Get a free quote">
Audience: <who, device, concerns>

Pages / screens:
- <Home>
- <Services>
- <About>
- <Contact>

Brand assets: <logo, colors, fonts, photos>
Direction words: <3–5 adjectives>
Not this: <3 words>
References:
1. <link/screenshot> — take: <layout/spacing/type>; ignore: <…>
2. <link/screenshot> — take: <…>
3. <link/screenshot> — take: <…>

Typography: <display font> + <text font>
Color: <palette, light/dark>
Layout notes: <hero type, section rhythm, imagery>
Signature element: <one memorable detail>
Motion (named): <e.g., sticky header shrink, scroll reveal stagger, arrow relay on primary CTA>
Pricing section concept (if any): <from Reel 5 list or "simple clear cards">
House constraints: mobile-first; polish checklist applies; accessibility AA.

Approval: <who> approved direction on <date>
```

### T3. ChatGPT spec prompt

```text
You are helping me write a build spec for Claude Code. I run Made by Marq, a web studio.

Inputs:
- Intake brief: <paste>
- Copy doc: <paste>
- Design brief: <paste>
- Scope: <paste>

Write a build spec with:
1. Summary and goals
2. Sitemap / screens
3. For each page or feature: sections, content (use the real copy), components, states (loading, empty, error, success), mobile behavior
4. Design system: tokens (colors, type scale, spacing, radius, shadows, motion), light/dark if needed
5. Motion: name each effect and where it goes
6. Forms and lead delivery
7. SEO: title + meta description per page, structured data, sitemap
8. Accessibility and performance requirements
9. For apps/CRMs: data model, roles and permission matrix, auth, migrations, integrations, audit log, approvals
10. Out of scope
11. PR breakdown: one feature per PR, in order
12. Acceptance criteria per PR (testable)
13. Open questions for the client

Ask me up to 5 questions first if anything important is missing. Do not invent business facts, prices, or reviews.
```

### T4. Claude Code brief prompt

```text
Read CLAUDE.md and the attached spec: <SPEC file>. Build PR <n>: <feature>.

Context:
- Design brief: <attach or paste>
- References: <attach screenshots> — match <what> from each
- Tokens: <path>
- Copy: use the copy in the spec exactly; no placeholder text

Requirements:
- Mobile-first (390px), then tablet and desktop
- Use design tokens only
- Motion: <named effects> — respect prefers-reduced-motion
- Accessibility: labels, visible focus rings, contrast AA, alt text
- No horizontal scroll at 320px+; full-height sections use svh/dvh

Before opening the PR:
- Run build, lint, typecheck, and tests; paste the output
- Take screenshots at 390px and 1440px (light and dark if supported)
- Run the polish checklist and list results

Do not deploy, change DNS, or touch secrets. If something in the spec is unclear or conflicts with the code, stop and list the questions.
```

### T5. QA checklist

```text
QA — <Project> — <preview URL> — <date>

CONTENT
[ ] All copy matches the approved copy doc; no placeholder text
[ ] Business name, phone, email, hours consistent everywhere
[ ] Images are correct, sharp, and have alt text
[ ] No spelling/grammar errors

LAYOUT & DESIGN
[ ] Matches approved design direction
[ ] Alignment: shared edges, consistent spacing
[ ] Buttons on one line on small phones
[ ] No horizontal scroll at 320, 360, 390, 768, 1024, 1440 px
[ ] Light/dark both correct (if supported)
[ ] Polish checklist (17 items) passes

DEVICES & BROWSERS
[ ] iPhone Safari (portrait + landscape)
[ ] Android Chrome
[ ] iPad Safari
[ ] Desktop Chrome, Safari, Firefox/Edge
[ ] Home Screen / installed mode (apps): Back buttons present

NAVIGATION & LINKS
[ ] All menu links work; mobile menu opens/closes
[ ] No broken internal or external links
[ ] 404 page works
[ ] Phone, email, map, social links work

FORMS & LEADS
[ ] Validation messages clear and in words
[ ] Test submission delivered to email and CRM/database
[ ] Confirmation shown; no double submits
[ ] Spam protection works
[ ] Click-to-call / click-to-text work on mobile

PAYMENTS (if any)
[ ] Tested in test mode: success, failure, cancel
[ ] Webhooks received and processed once
[ ] Receipts/confirmation emails sent

MOTION
[ ] Smooth on phone
[ ] Reduced motion respected
[ ] No layout shift from animations

PERFORMANCE (Lighthouse mobile)
[ ] Performance: <score>
[ ] Accessibility: <score>
[ ] Best Practices: <score>
[ ] SEO: <score>

ACCESSIBILITY
[ ] Keyboard navigation + visible focus
[ ] Contrast passes
[ ] Labels on all fields
[ ] Color not the only indicator

SEO & SHARING
[ ] Unique titles and meta descriptions
[ ] Share preview image shows correctly
[ ] Favicon present
[ ] Structured data valid

SECURITY
[ ] No secrets in repo or client-side code
[ ] HTTPS on preview
[ ] Staging blocked from indexing

APPS / CRMs (if applicable)
[ ] Each role sees only what it should
[ ] Auth flows work
[ ] Audit log records key actions
[ ] Loading/empty/error states present

ISSUES FOUND
- <issue> — <severity> — <fixed?>
```

### T6. Launch checklist

```text
LAUNCH — <Project> — <domain> — <date>

BEFORE
[ ] Client written approval received
[ ] Final QA passed
[ ] Backup of old site (if any)
[ ] DNS records exported/screenshotted (especially MX/email)
[ ] Domain/DNS access confirmed

DNS & SSL
[ ] Domain points to new host
[ ] www and non-www redirect to the preferred one
[ ] MX/TXT email records unchanged; test email send/receive
[ ] SSL certificate active; HTTP redirects to HTTPS

REDIRECTS & INDEXING
[ ] Old URLs redirect to new equivalents
[ ] Production is indexable (no noindex, robots allows)
[ ] sitemap.xml live and submitted to Search Console
[ ] Staging remains noindex

FINAL SMOKE TEST ON LIVE DOMAIN
[ ] Home + every page loads on phone and desktop
[ ] Forms deliver
[ ] Payments live (if any) — verified as agreed
[ ] Analytics recording; conversion events fire
[ ] Share preview correct
[ ] 404 works

AFTER
[ ] Monitor for 24–48 hours
[ ] Handoff email sent
[ ] Final invoice sent
```

### T7. Handoff email outline

```text
From: studio@madebymarquez.com
Subject: Your new website is live — <Business>

Hi <Name>,

Your new website is live: <https://domain>

WHAT'S INCLUDED
- <pages>
- <features: contact form, click-to-call, SEO setup…>
- <integrations>

WHERE YOUR LEADS GO
- Form submissions are sent to <email> <and/or dashboard>.

YOUR ACCOUNTS & ACCESS
- Domain: <registrar> — owned by <you>
- Analytics / Search Console: <access>
- Google Business Profile: <access>

REQUESTING CHANGES
- Email <studio@…> with what you'd like changed.

PAYMENT
- Remaining balance: <amount> — <payment link>

OPTIONAL: WEBSITE MANAGEMENT
- For $99/month we handle updates, backups, monitoring, and small edits, and send you a monthly report.

If you're happy with the site, a quick review would mean a lot: <review link>. May we feature your site in our portfolio?

Thanks for working with Made by Marq,
Cristopher
```

### T8. Polish checklist file (save as docs/polish-checklist.md) [Reel 1]

```text
[ ] 1. Fewer alignment lines
[ ] 2. Meta tags + preview image
[ ] 3. 24 fps or more
[ ] 4. All shades the same hue
[ ] 5. Buttons on one line
[ ] 6. Eased gradients
[ ] 7. Slashed zeros in code
[ ] 8. Fade overlaps as a group
[ ] 9. Highlights stick out
[ ] 10. Use my design system
[ ] 11. Keep the focus ring
[ ] 12. Nothing scrolls sideways
[ ] 13. No thin small text
[ ] 14. Urgency in words
[ ] 15. Full screens in svh
[ ] 16. Tint shadows on color
[ ] 17. Hang the quote marks
```

### T9. Motion menu (pick and name in briefs) [Reel 2] [Reel 3] [Reel 4]

```text
Transitions: filter reflow, spotlight border, bottom sheet spring, floating label, sticky header shrink, accordion glide, badge pop, scroll reveal stagger, OTP auto-advance, underline sweep
Micro-interactions: arrow relay, letter roll, square fill, tracing outline, lift and tilt, closing brackets, to Sent, selection hop, plus to cross, pen underline, cursor ring
Premium effects: parallax layers, scroll video, link preview, rising lines, hero zoom, circle reveal, film grain, curved text, logo menu, sticky titles
Pricing concepts: liquid gradient cards, tear-away tickets, interactive file folders, floating glass layers, rotating floral patterns, sliding vinyl records, stacked credit cards, interactive pricing staircase, racing speedometer dial, interactive audio waveform
```

### T10. Change request log

```text
| Date | Request | In scope? | Price / time | Client approved? | Status |
| --- | --- | --- | --- | --- | --- |
| | | | | | |
```

---

## 23. Master "first try" checklist

- [ ] Scope written, deposit paid
- [ ] Intake complete (must-haves)
- [ ] Copy written and approved before layout
- [ ] References gathered; direction approved on mobile key screen
- [ ] Design tokens in code
- [ ] Spec with acceptance criteria and PR breakdown
- [ ] Claude planned before coding; one feature per PR; screenshots attached
- [ ] Named motion chosen and implemented; reduced motion respected
- [ ] 17-item polish pass done
- [ ] SEO, performance, accessibility checks done
- [ ] Forms tested to every destination
- [ ] QA checklist passed on real devices
- [ ] One consolidated client review; written approval
- [ ] Launch checklist passed
- [ ] Handoff + final invoice sent; retainer offered

---

## 24. Reel takeaways (summary)

| Reel | Creator | Takeaway |
| --- | --- | --- |
| 1 | @charles.unemployed | Give Claude a 17-point polish list before publishing so the site doesn't look "vibe coded." |
| 2 | @theecommguy | "AI builds it fast." Ten named transitions (filter reflow, spotlight border, bottom sheet spring…) make it feel expensive. |
| 3 | @thedzianis | 11 micro-interactions AI won't add unless you ask; name them and match the reference's real springs and timings. |
| 4 | @arshan.adili | 10 premium scroll/hover effects (scroll video, hero zoom, film grain, sticky titles…) AI won't add unless asked. |
| 5 | @pierredelcourr | 10 creative pricing-section designs; pricing can be a designed, interactive moment. |

Per-reel extraction notes: `/workspace/mbm-sops/reel-notes.md`.

---

## 25. Sources

Research sources used for the added material:

- Core Web Vitals thresholds (LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1): https://web.dev/articles/defining-core-web-vitals-thresholds and https://web.dev/articles/vitals
- Claude Code best practices (specific prompts, screenshots as references, short CLAUDE.md, skills, give Claude a check, ask for evidence, review against spec): https://code.claude.com/docs/en/best-practices
- WCAG 2.2 overview and new criteria (target size minimum, focus not obscured): https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/
- WCAG contrast minimum 4.5:1: https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html
- prefers-reduced-motion: https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/prefers-reduced-motion
- Mobile viewport units svh/dvh: https://flipsite.io/blog/css-viewport-units/
- View Transitions API: https://developer.mozilla.org/en-US/docs/Web/API/View_Transition_API
- LocalBusiness structured data: https://developers.google.com/search/docs/appearance/structured-data/local-business
- Title links in Google Search: https://developers.google.com/search/docs/appearance/title-link
- Service-area businesses on Google Business Profile: https://support.google.com/business/answer/9157481 and guidelines: https://support.google.com/business/answer/3038177
- Signs of AI-generated websites: https://antiwebslop.com/en/guides/what-gives-away-ai-generated-websites
- Placeholders are not labels: https://www.nngroup.com/articles/form-design-placeholders/
- Stripe webhook duplicate events / idempotency: https://docs.stripe.com/webhooks
- GA4 recommended events (generate_lead): https://support.google.com/analytics/answer/9267735
- Supabase migrations ("never change the remote database directly"): https://supabase.com/docs/guides/deployment/database-migrations
- Supabase Row Level Security: https://supabase.com/docs/guides/database/postgres/row-level-security
- OWASP Secrets Management Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html
- Apple Human Interface Guidelines, Materials (Liquid Glass): https://developer.apple.com/design/human-interface-guidelines/materials
- Open Graph image size 1200×630: https://ogp.me/

Reel sources:

- Reel 1: https://www.instagram.com/reel/Dg2mDu4Rx75/
- Reel 2: https://www.instagram.com/reel/DhG1sPCC21S/
- Reel 3: https://www.instagram.com/reel/DhLe7ZJpwJT/
- Reel 4: https://www.instagram.com/reel/Dha1yV5uhTb/
- Reel 5: https://www.instagram.com/reel/DhG4UhyTmEw/
