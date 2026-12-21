# Deploying Made by Marq to Dokploy (Hetzner)

This guide moves the site from Cloudflare Workers to a Docker container managed by Dokploy on a Hetzner server. The plan:

1. Build **one** image per commit.
2. Deploy that image to a **staging** Dokploy application and verify it.
3. Promote the **same image tag** to the **production** application.
4. Switch DNS only when production on Dokploy is verified. The Cloudflare Worker keeps serving until then, so it is the rollback path.

> Nothing in this repository deploys, changes DNS, or touches Supabase data on its own. Every step below is a manual action you choose to take.

> **Fresh start.** The Dokploy deployment does **not** reuse the Cloudflare deployment's Supabase, Anthropic or Resend credentials. Staging deploys with **no credentials at all**, and the backend switches itself off (see [Backend modes](#backend-modes)). The Cloudflare Worker and its secrets stay exactly as they are and keep serving the live site.

> These steps were written without access to the Dokploy docs. Field names follow recent Dokploy releases and may be worded a little differently in yours. The values (port, paths, JSON) are what matter.

---

## What runs in the container

```
┌──────────────────────────────── container :3000 ───────────────────────────────┐
│  node dist-server/server.js                                                    │
│                                                                                │
│  GET  /healthz            liveness (no external calls)                         │
│  GET  /readyz             readiness: build present + Supabase reachable        │
│  ANY  /api/*              worker/router.ts (same handlers the Worker runs)     │
│  GET  /*                  dist/ (Vite build), SPA fallback to index.html       │
└────────────────────────────────────────────────────────────────────────────────┘
        ▲ Traefik (Dokploy) terminates HTTPS and forwards to :3000
```

- **Same origin.** The frontend calls relative `/api/...` paths, exactly as on Cloudflare. No CORS settings are needed.
- **No secrets in the image.** Every credential is read from the environment when the container starts, on the server only. With no Supabase credentials the backend runs **disabled** (below). A half-configured backend (only one Supabase variable set), or `BACKEND_MODE=live` without credentials, makes the container exit at startup and name what's missing, so the deploy fails visibly.
- **Self-contained.** The server is bundled into one file. The runtime image has no `node_modules`, no source code and no build tools, and it runs as the unprivileged `node` user.
- **Tested at build time.** The Dockerfile runs the full test suite. If a test fails, no image is produced.
- **Compression and caching.** Brotli/gzip are handled in-process, because Traefik does not compress by default. `/assets/*` is cached as immutable and `index.html` is always revalidated, so a deploy takes effect on the next page load.
- **Graceful shutdown.** On `SIGTERM` the server stops accepting new connections and lets in-flight requests finish (an audit submit can wait several seconds on Claude) before it exits.

## Backend modes

`BACKEND_MODE` controls whether the API may talk to any outside service.

| Mode | When | What happens |
| --- | --- | --- |
| `auto` (default) | — | `live` if `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are both set, `disabled` if neither is. Setting only one is a startup error. |
| `disabled` | Fresh-start staging | No database, no AI diagnosis, no email, no booking. **All credentials are ignored even if present, and all outbound HTTP from the server is blocked.** |
| `live` | Production on Dokploy, once a backend exists | Supabase is required; the container refuses to start without it, so a lost variable can't quietly turn the audit off. |

**What visitors see with the backend disabled.** The frontend is the same build as production and is not modified.

| Feature | Disabled behaviour |
| --- | --- |
| All pages, design, deep links | ✅ Works normally |
| Audit questionnaire (all 23 questions) | ✅ Works. The question set is served from code. |
| Autosave | Saved in the visitor's browser only. The page shows "Saved on this device." Reloading resumes from the local draft. |
| Submit | The answers stay on the device and the page shows: *"Online audits aren't switched on for this site yet. Your answers are saved on this device — email business@madebymarquez.com and we'll take it from there."* |
| Results, AI diagnosis, booking slots, confirmation emails | Off. The API returns `503 {"code":"backend_disabled"}`. Nothing crashes. |

Two independent safeguards keep a disabled container away from production services:

1. The disabled API handler (`server/disabled.ts`) has no code path to Supabase, Anthropic or Resend.
2. The server replaces its global `fetch` with one that refuses every request (`server/outbound.ts`). Any attempt is logged as `blocked outbound request` with the host name only.

## Environment variables

Set these on **each** Dokploy application (Application → **Environment**). They are runtime variables. Nothing is needed at build time.

**Fresh-start staging needs none of them.** Leave the Environment tab empty, or set `BACKEND_MODE=disabled` to make the intent explicit and guarantee that a pasted credential is ignored.

| Name | Required | Notes |
| --- | --- | --- |
| `BACKEND_MODE` | no | `auto` (default), `disabled` or `live`. See above. |
| `SUPABASE_URL` | live only | `https://xxxx.supabase.co`. Use a **new** project, not the Cloudflare one. |
| `SUPABASE_SERVICE_ROLE_KEY` | live only | Secret. Bypasses RLS, so it must never be exposed to the browser. |
| `ANTHROPIC_API_KEY` | no | Without it, audits still save and show a holding message. |
| `RESEND_API_KEY` | no | Without it, no email is sent. Leads are still saved. |
| `RESEND_FROM_EMAIL` | no | A sender address verified in Resend. |
| `NOTIFY_EMAIL` | no | Where lead and booking alerts go. Defaults to `RESEND_FROM_EMAIL`. |
| `BOOKING_TIMEZONE` | no | Defaults to `America/Denver`. Must be an IANA zone name. |
| `ECODEMARQ_BILLING_URL` | payments only | EcoDeMarq origin for this environment. All four payment variables or none; see [docs/PAYMENTS.md](docs/PAYMENTS.md). |
| `ECODEMARQ_BROKER_SECRET` | payments only | Secret, 32+ characters. Same value as EcoDeMarq's `BILLING_EMBED_BROKER_SECRET` for the same environment. |
| `PAY_PUBLIC_ORIGIN` | payments only | This site's origin, e.g. `https://staging.madebymarq.com`. |
| `PAY_STRIPE_MODE` | payments only | `test` on staging. `live` only with explicit owner approval. |
| `PAY_UPSTREAM` | no | `ecodemarq` (default) or `ops`. With `ops`, set the two variables below instead of the two `ECODEMARQ_` ones. |
| `OPS_BILLING_URL` | `PAY_UPSTREAM=ops` only | The ops app's origin for this environment. |
| `OPS_BROKER_SECRET` | `PAY_UPSTREAM=ops` only | Secret, 32+ characters. Same value as the ops app's `OPS_PAY_BROKER_SECRET`. |
| `INTAKE_OPS_URL` | quiz intake only | The ops app's origin for this environment. All three intake variables or none (D-17). |
| `INTAKE_BROKER_SECRET` | quiz intake only | Secret, 32+ characters. Same value as the ops app's `OPS_INTAKE_BROKER_SECRET`; different from the pay secret. |
| `INTAKE_PUBLIC_ORIGIN` | quiz intake only | This site's origin; equal to the ops app's `OPS_SITE_ORIGIN`. |

`PORT` (3000), `HOST`, `STATIC_DIR` and `APP_VERSION` are set by the image. Leave them unset.

### Turning the backend on later (optional)

When you're ready for a working audit on Dokploy, create **new** services rather than copying the Cloudflare deployment's:

1. A new Supabase project. Run [`supabase/schema.sql`](supabase/schema.sql) in it to create an empty database. Ideally use one project for staging and another for production.
2. New Anthropic and Resend API keys for Dokploy (optional; each feature degrades gracefully without its key).
3. Set those on the Dokploy app, plus `BACKEND_MODE=live` on production, and redeploy the same image. `/readyz` will then report `"backend":"live"` and `"supabase":"ok"`.

**Never** paste the Cloudflare Worker's Supabase, Anthropic or Resend credentials into Dokploy.

---

## Step 1 — Build the image (once per commit)

### Recommended: CI builds and publishes, Dokploy pulls

`.github/workflows/ci.yml` runs on every pull request (lint, type-check, tests, Docker build). On each push to `main` it also publishes:

```
ghcr.io/moneymarquez/made-by-marq:sha-<7-char-commit>
ghcr.io/moneymarquez/made-by-marq:main
```

Always deploy the **`sha-…` tag**, never `main`. That tag is the build you tested, and it never changes.

The website footer's Partner Login link is built into the image. For CI-built images, set it once as a repository **variable** (not a secret): GitHub → this repository → **Settings → Secrets and variables → Actions → Variables → New repository variable**, name `VITE_PARTNER_LOGIN_URL`, value the ops app's login address (for example `https://ops.madebymarquez.com/login`). Images built before the variable was set don't have it. Staging and production share one image, so they share this link.

To let Dokploy pull from GHCR:

- Either make the package public (GitHub → your profile → Packages → `made-by-marq` → Package settings → Change visibility). The image holds no secrets.
- Or keep it private: create a GitHub personal access token (classic) with only `read:packages`, then add a registry in Dokploy (**Settings → Registry**) with server `ghcr.io`, your GitHub username, and that token.

### Alternative: Dokploy builds from Git

Provider **GitHub** (or Git) → this repository, Build Type **Dockerfile**, Dockerfile path `Dockerfile`, context `.`. This is simpler, but staging and production then each build their own image. Builds are reproducible (lockfile plus a digest-pinned base image), but the two images are not byte-identical. If you use this route, deploy both apps from the same commit, and turn off auto-deploy on production.

The build stage needs about **1.7 GB of free memory** (measured: peak 1.65 GB, about 80 seconds on 4 cores), on top of whatever already runs on the server (Dokploy, Traefik, Postgres, the running apps). If the server runs out of memory, the build is killed partway through and Dokploy shows the deploy as cancelled or failed, often with the log stopping at `npm run build:image` or `tsc` and no error line. Fixes, in order of preference:

1. Deploy the CI-built image instead (above). The server then only pulls the image and builds nothing.
2. Add swap on the server (for example 2–4 GB), or move to a server with at least 4 GB of RAM.
3. Stop deploying several apps at the same time; each build needs its own 1.7 GB.

### Building by hand (optional)

```bash
docker build --build-arg APP_VERSION=$(git rev-parse --short HEAD) -t made-by-marq .
docker run --rm -p 3000:3000 --env-file .env made-by-marq
curl localhost:3000/healthz
```

---

## Step 2 — Create the staging application

In Dokploy: **Create Project** (e.g. `made-by-marq`), then inside it **Create Service → Application**, named `made-by-marq-staging`.

1. **Provider:** Docker. Image `ghcr.io/moneymarquez/made-by-marq:sha-<commit>`. Pick the GHCR registry if the package is private.
2. **Environment:** leave it empty for the fresh start, or set just `BACKEND_MODE=disabled`.
3. **Domains:** add the staging host (e.g. `staging.madebymarq.com`).
   - Container port: **3000**
   - Path: `/`
   - HTTPS: on, certificate provider **Let's Encrypt**
   - You add the DNS record yourself: an `A` record for the staging host pointing to the Hetzner server's IP. If that DNS zone is on Cloudflare, set the record to **DNS only** (grey cloud) while Let's Encrypt issues the first certificate.
4. **Health check and zero-downtime updates** (Advanced → Swarm settings). The image already has a Docker `HEALTHCHECK`. Setting these makes Dokploy start the new container and wait for it to be healthy before it stops the old one:

   Health Check:
   ```json
   {
     "Test": ["CMD", "node", "-e", "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"],
     "Interval": 15000000000,
     "Timeout": 5000000000,
     "StartPeriod": 10000000000,
     "Retries": 3
   }
   ```

   Update Config:
   ```json
   {
     "Parallelism": 1,
     "Delay": 5000000000,
     "FailureAction": "rollback",
     "Order": "start-first"
   }
   ```

   Durations are in nanoseconds (15000000000 = 15 s).

   The health check uses `/healthz` on purpose. `/readyz` calls Supabase, and a brief Supabase outage should not cause Docker to restart a healthy container.

   If your Dokploy version exposes a stop grace period, set it to about 30 s so an in-flight audit submit can finish during a redeploy. Docker's default is 10 s.
5. **Deploy.**

## Step 3 — Verify staging

Replace `$STAGING` with your staging URL.

**Automated checks**

```bash
curl -s $STAGING/healthz   # {"status":"ok","version":"<commit>",...}  version must match the tag you deployed
curl -s $STAGING/readyz    # {"status":"ok","backend":"disabled","checks":{"static":"ok","supabase":"disabled"},"features":{"ai_diagnosis":false,"email":false}}
curl -sI $STAGING/ | grep -i -E 'content-type|cache-control'          # text/html, no-cache
curl -s  $STAGING/api/audit/questions | head -c 200                     # JSON question set
curl -s -o /dev/null -w '%{http_code}\n' $STAGING/api/booking/slots     # 503 (backend disabled)
curl -s -o /dev/null -w '%{http_code}\n' $STAGING/some/deep/link        # 200 (SPA fallback)
curl -s -o /dev/null -w '%{http_code}\n' $STAGING/assets/nope.js        # 404
```

`"backend":"disabled"` is the expected result for the fresh start. If it says `live`, Supabase credentials are set on the app. Remove them unless you meant to turn the backend on.

**Manual checks in a browser**

- [ ] Home matches `docs/revamp/fidelity/reference-approved.jpg` (cream hero, even for a browser that visited the old site), and How it works, About and Contact render as expected.
- [ ] Refreshing on any page (`#/about`, `#/audit` …) keeps you on that page.
- [ ] The audit shows all 23 questions. Answers show "Saved on this device." and survive a reload.
- [ ] "See what I found" shows the "Online audits aren't switched on…" message, with no crash and no blank page.
- [ ] Dokploy → Logs: the startup line says `backend disabled … outbound HTTP is blocked`. There are no `blocked outbound request` lines and no `unhandled error` lines. If the startup line also lists `ignored_credentials`, credentials were set on the app and are being ignored. Remove them.

If the backend is later turned on (`live`), also check: submit shows a diagnosis and an `MBM-XXXXX` reference, the lead email arrives, slots load, and a booking sends confirmation emails.

## Step 4 — Promote to production

1. Create a second application, `made-by-marq-production`, configured exactly as in Step 2 except:
   - the **same** image tag that passed staging,
   - its own environment: empty (disabled), or, once you've created a new backend, that backend's values plus `BACKEND_MODE=live`,
   - the production domain(s): `madebymarq.com` and, if you use it, `www.madebymarq.com`.
2. Deploy, then check `https://<prod>/healthz` (the version matches the staging-verified tag) and `/readyz` (all ok).

   **Before DNS moves**, you can test production on Dokploy by temporarily adding a spare hostname (e.g. `next.madebymarq.com`) as a domain, or with `curl --resolve madebymarq.com:443:<hetzner-ip> https://madebymarq.com/healthz` once the certificate is issued.
3. **Cutover (your call, in your DNS provider):** point the site's records at the Hetzner server. Lower the TTL a day ahead so the switch propagates quickly. The Cloudflare Worker keeps answering anyone still on the old records.
4. After cutover, run the Step 3 checks against production once more. Use a real booking flow only if you are happy to create (and then tidy up) a real lead.

> ⚠️ If production on Dokploy still runs with the backend **disabled** at cutover, the live site will stop accepting audits and bookings. They currently work on Cloudflare. Turn a backend on first, or accept that trade-off deliberately.

To promote a later release, change the production app's image tag to the newly verified `sha-…` tag and redeploy. Nothing is rebuilt.

## Rollback

- **Bad release on Dokploy:** set the image tag back to the previous `sha-…` tag and redeploy. With `"FailureAction": "rollback"`, a release whose container never becomes healthy is rolled back automatically.
- **Problem with Dokploy itself after cutover:** point DNS back at Cloudflare. The Worker is unchanged and still deployed. Its code shares `worker/router.ts` with the Node server, so both serve identical API behaviour.
- Once production has been stable on Dokploy for a while, you can retire the Worker (`wrangler.jsonc`, `worker/index.ts`, the `wrangler` dev dependency). Until then, leave it in place.

## Local development

```bash
npm install
npm run dev          # Vite on :5173, /api proxied to :8787 by default
npm run dev:node     # build everything, then run the Node server on :3000 (reads .env)
DEV_API_TARGET=http://localhost:3000 npm run dev   # Vite hot reload against the Node server
npm test             # unit + HTTP integration tests (no network, no real services)
```
