# syntax=docker/dockerfile:1

# Made by Marq — production image for Dokploy.
#
# One container serves the compiled Vite frontend and the /api/* routes
# from the same origin on port 3000 (see server/ and DEPLOYMENT.md).
#
# Stages:
#   deps     install the exact dependency tree from package-lock.json
#   build    type-check, build frontend + server, run the test suite —
#            a failing test fails the image build
#   runtime  Node + build output (site, server, ops UI + migrations). No node_modules, no source, no
#            compilers, no secrets. Runs as the unprivileged `node` user.
#
# Build:   docker build --build-arg APP_VERSION=$(git rev-parse --short HEAD) -t made-by-marq .
# Run:     docker run --rm -p 3000:3000 --env-file .env made-by-marq

# Pinned by tag AND digest so every build of a given commit uses the
# identical base image. Bump both together.
ARG NODE_IMAGE=node:24.22.3-alpine3.24@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5

# ── deps ──────────────────────────────────────────────────────────────────
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund

# ── build ─────────────────────────────────────────────────────────────────
FROM ${NODE_IMAGE} AS build
# Public, non-secret: the footer's Partner Login target (the ops app's
# /login URL). Empty → the link opens the site's "not connected yet" page.
ARG VITE_PARTNER_LOGIN_URL=
ENV VITE_PARTNER_LOGIN_URL=${VITE_PARTNER_LOGIN_URL}
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# `build:image` = the same checks as build + build:server + build:ops + test,
# but each TypeScript project is type-checked in its own process and the
# tests run on two workers, so the build peaks near 1.7 GB of memory
# instead of 2 GB+. A small Dokploy server that builds from Git can run
# out of memory on the combined `tsc -b` and cancel the deploy.
RUN npm run build:image

# ── runtime ───────────────────────────────────────────────────────────────
FROM ${NODE_IMAGE} AS runtime

ARG APP_VERSION=dev
ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    STATIC_DIR=/app/dist \
    APP_VERSION=${APP_VERSION}

LABEL org.opencontainers.image.title="made-by-marq" \
      org.opencontainers.image.source="https://github.com/moneymarquez/MADE-BY-MARQ" \
      org.opencontainers.image.revision="${APP_VERSION}"

# The server is one bundled file run by `node`; the package managers that
# ship in the base image are never used at runtime, so take them off the
# path. (This narrows what a compromised process could run; it does not
# shrink the image, since the files remain in the base layer.)
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg

WORKDIR /app
# Root-owned and read-only to the app user: the server only ever reads them.
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server
# Internal ops service (second Dokploy app, same image, different command:
#   node --enable-source-maps dist-server/ops.js serve   — see ops/README.md).
# It reads its UI from dist-ops and its migrations from ops/db/migrations.
COPY --from=build /app/dist-ops ./dist-ops
COPY --from=build /app/ops/db/migrations ./ops/db/migrations
# The Task Desk's field-guide import file (data only; it imports as drafts).
COPY --from=build /app/ops/catalog ./ops/catalog
COPY --from=build /app/ops/agents ./ops/agents

USER node
EXPOSE 3000

# Liveness only (no Supabase call), so a database blip never gets a healthy
# container restarted. Use /readyz to verify dependencies — see DEPLOYMENT.md.
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

STOPSIGNAL SIGTERM
CMD ["node", "--enable-source-maps", "dist-server/server.js"]
