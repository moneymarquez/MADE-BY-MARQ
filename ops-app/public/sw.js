/* Made by Marq ops service worker (master brief §2: installable, secure).
 *
 * What it caches: only the hashed build files under /assets/ and the app
 * icons. Those are the same for every person and hold no business data.
 * What it never caches: /api/* (every record, every number), the HTML of
 * /app/* pages, the portal, uploads or downloads. Pages always come from
 * the network so the server's session check runs; offline, the person sees
 * a plain "You're offline" page with no data on it.
 *
 * Updates: a new worker waits until the page asks it to take over (the
 * "Update available" bar), so a deploy never swaps code under an open form.
 */
const VERSION = 'mbm-ops-v2'; // v2: the M icons (issue #73) replace the cached v1 icons
const OFFLINE = '/offline.html';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll([OFFLINE, '/icons/icon-192.png', '/apple-touch-icon.png'])));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== VERSION) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
  // Sign-out: drop everything this worker stored, even though none of it is private.
  if (event.data === 'CLEAR') event.waitUntil(caches.keys().then((ks) => Promise.all(ks.map((k) => caches.delete(k)))));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/webhooks/')) return; // never touched

  if (req.mode === 'navigate') {
    // Network only; the offline page is a static fallback with no data.
    event.respondWith(fetch(req).catch(() => caches.match(OFFLINE)));
    return;
  }
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) {
    event.respondWith((async () => {
      const cache = await caches.open(VERSION);
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok && res.type === 'basic') cache.put(req, res.clone());
      return res;
    })());
  }
});
