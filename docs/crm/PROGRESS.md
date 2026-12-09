# Operations CRM: progress log

Newest first. Each entry records what changed, what was verified and how, what is still open, and the next steps. Owner-only actions live in [`ops/owner-tasks/README.md`](../../ops/owner-tasks/README.md), never here. No password, secret or setup link is ever recorded in this file.

Evidence labels: **confirmed** (a test or command in this repository showed it), **inferred** (follows from code that was read, not executed end to end), **unverified** (needs a live service or the owner).

## 2026-12-09: Partner Login, owner authentication and `/app` CRM access

**Branch:** `claude/partner-login` (one PR; not merged, not deployed).

### Work completed

- **Website footer (`src/components/Chrome.tsx`):** a discreet **Partner Login** link on every page, in both footer variants. On the home page at full width it sits on its own line under Work, Services and About, so the approved layout row is unchanged. Below 900 px it joins the link row behind a divider. Its target is `VITE_PARTNER_LOGIN_URL`, set at build time and checked to be `https://`. If it is unset, the link opens `#/partner-login`, a `noindex` page that says partner sign-in isn't connected yet. Nothing else in the site changed.
- **Ops routes:**
  - The ops app moved from hash routes to real paths: `/login`, `/reset-password`, and `/app/overview|outreach|onboarding|projects|team|analytics`.
  - The server gates `/app/*` before any of the shell is sent: no session → `302 /login?next=…`; a client contact → `302 /portal.html`. A signed-in partner opening `/login` is sent to `/app/overview`.
  - Old `#/crm/…` style links redirect to the new paths.
  - "CRM & outreach" is now **Outreach** (pipeline, lead inbox, companies). It is the same module, not a copy.
- **Owner account and usernames:**
  - Migration `0007_login_usernames` adds an optional `username` to invitations and memberships, unique among live holders.
  - `bootstrap-owner … --username fluffyzebra` prints a one-time setup link at `/login#/claim/<token>`. The owner chooses the password on that page; it goes only to the IdP (Supabase Auth, which stores a hash).
  - The flow continues with authenticator enrolment and the owner-membership claim.
  - Sign-in accepts the username or the email. The username is mapped to the email on the server and grants nothing on its own.
- **No public self-registration:** `/api/auth/signup` now needs an open invitation token, and the email comes from the invitation, never from the browser. Before this change the endpoint accepted any email.
- **Rate limiting:** password attempts are limited per IP and identifier, per identifier across IPs, and per IP across identifiers.
- **Sign-in errors:** an unknown username gets exactly the same answer as a wrong password. Both outcomes are audited without the password.
- **Password recovery:**
  - `POST /api/auth/recover` always gives the same generic answer.
  - Supabase emails a link to `/reset-password`, which removes the token from the address bar.
  - `POST /api/auth/reset` requires a current authenticator code when the account has one, sets the new password through the IdP and revokes every ops session for that user.
- **Design:** the ops app and portal now use one dark black-and-gold theme, with the site's gold (#f4b63d), Fraunces headings and Inter body text, all self-hosted.
  - Sidebar on desktop, a top strip on tablet and a Menu button on phone.
  - The active section is marked (`aria-current`).
  - The loading, empty and error states already in the app are kept.
- **Docs:** OT-AUTH-01 rewritten as the private owner setup procedure; new OT-LOGIN-01 (link target and domain); `ops/README.md` routes; `docs/crm/permissions.md`.

### Verified (confirmed)

- `tests/ops/partner-login.test.ts` (API, 12 tests):
  - Bootstrap validates the username and refuses a taken one; sign-up refuses requests without an invitation.
  - The setup page receives only the username and a masked email.
  - The owner sets a password, enrolls TOTP and claims the owner role. The link then stops working.
  - Sign-in works by username in any case and by email; a wrong password and an unknown username get identical answers.
  - No session is issued without the authenticator code.
  - Staff and managers are refused owner-only actions.
  - `/app/*` returns 302 without a session; protected APIs return 401; a client is sent to the portal.
  - A session survives a reload, ends on logout and expires when idle.
  - The 11th rapid attempt gets 429.
  - Recovery gives the same generic answer whether or not the account exists, requires the authenticator code and revokes sessions.
  - Audit rows contain no password.
- `tests/ops/browser.test.ts` (Chromium, axe WCAG 2.1 AA):
  - On a phone, the owner opens the setup link, sets a private password, enrolls, lands on `/app/overview` and reaches all six sections through the menu, with the active section marked.
  - A reload keeps the session; signing out sends `/app/team` to `/login?next=…`.
  - A wrong password is refused, and signing in by username returns to `/app/team`.
  - Forgot password → reset page → new password works.
  - Website footer at phone, tablet and desktop: Partner Login is visible on the home and inner footers, every existing footer link is still there, and clicking it opens the ops `/login` page. The unconfigured build opens the honest fallback page.
  - All earlier browser tests pass with the new paths and names.
- Full suite: 17 files, 236 tests passed locally with Postgres 16 and Chromium. `npm run lint`, `tsc -b`, the server typecheck, `npm run build`, `npm run build:server` and `npm run build:ops` all pass.

### Outstanding (owner or live service needed)

- **Unverified against live Supabase:** the recovery email and redirect (implicit-flow fragment `#access_token=…&type=recovery`), the shape of `GET/PUT /auth/v1/user`, and the QR code rendering. These are covered with the fixture IdP only. Verify on staging (OT-AUTH-01 step 1a).
- **Decision needed (OT-LOGIN-01):** the ops domain (the site uses `madebymarq.com`; the ops examples use `ops.madebymarquez.com`). Until `VITE_PARTNER_LOGIN_URL` is set, the footer link opens the "not connected yet" page.
- **Supabase project settings:** sign-ups must stay enabled in Supabase for invited accounts to be created. A Supabase account with no claimed invitation has no ops access. Removing even that would need a server-side admin key, which this design avoids.
- **Not migrated or connected:** EcoDeMarq data is untouched. No shared database, credentials or calls.

### Next steps

1. The owner reviews the PR and approves or requests changes.
2. Complete OT-STAGING-01 (database and migrations, including `0007`), OT-AUTH-01 (Supabase, then `bootstrap-owner … --username fluffyzebra`, then private password setup) and OT-LOGIN-01 (domain and build variable).
3. Run the staging verification in OT-AUTH-01 and OT-LOGIN-01 and record evidence there.
