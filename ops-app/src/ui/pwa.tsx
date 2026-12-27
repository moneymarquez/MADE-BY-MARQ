import { useEffect, useState } from 'react';

// Installable app support (master brief §2). Registers /sw.js in production
// builds only; the worker caches hashed build files, never records (see the
// header of ops-app/public/sw.js). When a new version is ready the person
// sees a bar and chooses when to reload, so nothing swaps under an open form.

let waiting: ServiceWorker | null = null;
// Set only when the person presses Reload on the update bar. The worker also
// takes control on a first visit (clients.claim), which fires
// controllerchange too; reloading then would wipe a form being filled in,
// such as the sign-in page a few moments after it opens.
let reloadRequested = false;
const listeners = new Set<() => void>();
const announce = () => listeners.forEach((f) => f());

export function registerServiceWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).then((reg) => {
      if (!reg) return; // the browser refused a worker (private mode, policy)
      const track = (w: ServiceWorker | null) => {
        if (!w) return;
        w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) { waiting = w; announce(); } });
      };
      if (reg.waiting && navigator.serviceWorker.controller) { waiting = reg.waiting; announce(); }
      track(reg.installing);
      reg.addEventListener('updatefound', () => track(reg.installing));
      // Look for a new version when the app comes back to the foreground.
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void reg.update().catch(() => undefined); });
    }, () => undefined);
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (reloadRequested && !reloading) { reloading = true; window.location.reload(); } });
  });
}

/** Tells the worker to drop its caches (called on sign-out). */
export function clearOfflineCache() {
  navigator.serviceWorker?.controller?.postMessage('CLEAR');
}

export function UpdateBar() {
  const [ready, setReady] = useState(waiting !== null);
  useEffect(() => { const f = () => setReady(true); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  if (!ready) return null;
  return (
    <div className="mbm-update" role="status">
      <span>A new version of Made by Marq is ready.</span>
      <button type="button" className="mbm-btn primary" onClick={() => { reloadRequested = true; waiting?.postMessage('SKIP_WAITING'); }}>Reload</button>
    </div>
  );
}
