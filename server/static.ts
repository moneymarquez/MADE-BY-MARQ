import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { brotliCompressSync, constants as zlib, gzipSync } from 'node:zlib';
import type { IncomingMessage, ServerResponse } from 'node:http';

// Serves the compiled Vite frontend (dist/) with SPA fallback.
//
// Replaces Cloudflare's static-asset binding, so it reproduces the parts of
// that behaviour the site depends on:
//
//   - Hashed build output under /assets/ is cached for a year (immutable);
//     index.html is always revalidated, so a deploy is picked up on the
//     next page load.
//   - A path that isn't a file falls back to index.html when it looks like
//     a page navigation ("single-page-application" mode). Routing is
//     hash-based today, so this is belt-and-braces, but it keeps deep links
//     working if the app ever moves to History API routes.
//   - A missing asset (an extension, not asking for HTML) is a real 404,
//     not index.html — otherwise a stale /assets/*.js after a deploy would
//     come back as HTML and fail with a confusing MIME error.
//   - Text assets are compressed (brotli or gzip). Cloudflare did that at
//     the edge; Dokploy's Traefik does not by default.
//
// The dist/ directory is immutable for the life of a container, so file
// contents and their compressed forms are cached in memory after first
// use. The whole build is a few hundred KB.

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.map', '.txt', '.xml', '.svg', '.webmanifest']);
const MIN_COMPRESS_BYTES = 1024;

interface CachedFile {
  body: Buffer;
  br?: Buffer;
  gzip?: Buffer;
  etag: string;
  lastModified: string;
  type: string;
  compressible: boolean;
}

export interface StaticHandler {
  /** Writes the response for a non-API request. */
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>;
  /** For readiness: whether index.html was found at startup. */
  ready: boolean;
}

export async function createStaticHandler(rootDir: string): Promise<StaticHandler> {
  const root = resolve(rootDir);
  const cache = new Map<string, CachedFile>();

  async function load(absPath: string): Promise<CachedFile | null> {
    const hit = cache.get(absPath);
    if (hit) return hit;
    let st;
    try {
      st = await stat(absPath);
    } catch {
      return null;
    }
    if (!st.isFile()) return null;
    const body = await readFile(absPath);
    const ext = extname(absPath).toLowerCase();
    const file: CachedFile = {
      body,
      etag: `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`,
      lastModified: st.mtime.toUTCString(),
      type: MIME[ext] ?? 'application/octet-stream',
      compressible: COMPRESSIBLE.has(ext) && body.length >= MIN_COMPRESS_BYTES,
    };
    cache.set(absPath, file);
    return file;
  }

  const indexPath = join(root, 'index.html');
  const index = await load(indexPath);

  /** Maps a URL path to a file inside root, or null if it escapes root or
   *  can't be decoded. Never touches the filesystem. */
  function toFsPath(urlPath: string): string | null {
    let decoded: string;
    try {
      decoded = decodeURIComponent(urlPath);
    } catch {
      return null;
    }
    if (decoded.includes('\0')) return null;
    const abs = resolve(root, '.' + (decoded.startsWith('/') ? decoded : `/${decoded}`));
    if (abs !== root && !abs.startsWith(root + sep)) return null;
    return abs;
  }

  function send(req: IncomingMessage, res: ServerResponse, file: CachedFile, cacheControl: string): void {
    res.setHeader('Content-Type', file.type);
    res.setHeader('Cache-Control', cacheControl);
    res.setHeader('ETag', file.etag);
    res.setHeader('Last-Modified', file.lastModified);
    if (file.compressible) res.setHeader('Vary', 'Accept-Encoding');

    if (req.headers['if-none-match'] === file.etag) {
      res.statusCode = 304;
      res.end();
      return;
    }

    let body = file.body;
    if (file.compressible) {
      const accept = String(req.headers['accept-encoding'] ?? '');
      if (/\bbr\b/.test(accept)) {
        file.br ??= brotliCompressSync(file.body, {
          params: { [zlib.BROTLI_PARAM_QUALITY]: 11, [zlib.BROTLI_PARAM_SIZE_HINT]: file.body.length },
        });
        body = file.br;
        res.setHeader('Content-Encoding', 'br');
      } else if (/\bgzip\b/.test(accept)) {
        file.gzip ??= gzipSync(file.body, { level: 9 });
        body = file.gzip;
        res.setHeader('Content-Encoding', 'gzip');
      }
    }

    res.statusCode = 200;
    res.setHeader('Content-Length', body.length);
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  function sendIndex(req: IncomingMessage, res: ServerResponse): void {
    if (!index) {
      res.statusCode = 503;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Site build is missing.');
      return;
    }
    // Always revalidate the HTML shell: it names the hashed bundles, so a
    // cached copy would pin visitors to the previous deploy.
    send(req, res, index, 'no-cache');
  }

  function notFound(res: ServerResponse): void {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end('Not found');
  }

  return {
    ready: index !== null,
    async handle(req, res) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.statusCode = 405;
        res.setHeader('Allow', 'GET, HEAD');
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end('Method not allowed');
        return;
      }

      const urlPath = (req.url ?? '/').split('?')[0].split('#')[0] || '/';
      const abs = toFsPath(urlPath);
      if (abs === null) return notFound(res);

      if (abs === root || abs === indexPath) return sendIndex(req, res);

      const file = await load(abs);
      if (file) {
        const immutable = urlPath.startsWith('/assets/');
        // The service worker and the manifest are revalidated on every load so an update is seen at once.
        const fresh = urlPath === '/sw.js' || urlPath.endsWith('.webmanifest');
        return send(req, res, file, immutable ? 'public, max-age=31536000, immutable' : fresh ? 'no-cache' : 'public, max-age=3600');
      }

      // SPA fallback: extensionless paths, or anything a browser is
      // navigating to, get the app shell.
      const accept = String(req.headers.accept ?? '');
      const looksLikePage = extname(urlPath) === '' || accept.includes('text/html');
      if (looksLikePage && !urlPath.startsWith('/assets/')) return sendIndex(req, res);

      return notFound(res);
    },
  };
}
