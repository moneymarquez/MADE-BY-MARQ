// Cloudflare Worker entry point for the Made by Marq site.
//
// This Worker only serves the built static site. It has NO API routes and
// holds no secrets — the site's backend is the Masterminds Worker, which
// owns the Supabase connection, the analysis engine, and the CRM. That's
// deliberate: this repository is public, and keeping the data layer on the
// other side of an HTTPS call means there is nothing here worth leaking.
//
// not_found_handling is set to single-page-application in wrangler.jsonc so
// a deep link resolves to index.html; routing itself is hash-based, so
// even that is belt-and-braces.
interface Env {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return env.ASSETS.fetch(request);
  },
};
