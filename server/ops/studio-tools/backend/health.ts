import type { OpsConfig } from '../../config';
import { namedFlagOn } from '../../config';

// Environment health checks behind an interface. The fixture checker sends
// nothing: its result is deterministic from the URL (a host containing
// "down" answers 503) and is always labelled as a fixture. The HTTP checker
// makes one GET with a 5 s timeout, no redirects followed, https only and
// never to an IP literal or an internal-looking host; it is used only when
// OPS_FLAG_BACKEND_HTTP_HEALTH is on outside fixture/test mode.

export const HEALTH_FLAG = 'OPS_FLAG_BACKEND_HTTP_HEALTH';
export interface HealthResult { mode: 'fixture' | 'http'; ok: boolean; statusCode: number | null; ms: number | null; detail: string; checkedAt: string }
export interface HealthChecker { readonly mode: 'fixture' | 'http'; check(url: string, now: Date): Promise<HealthResult> }

const INTERNAL = /(^localhost$|\.localhost$|\.local$|\.internal$|\.lan$|^metadata)/i;
export function publicHttpsUrl(raw: string): URL | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const h = u.hostname;
  if (!h.includes('.') || INTERNAL.test(h) || /^[\d.]+$/.test(h) || h.includes(':') || h.startsWith('[')) return null;
  return u;
}

export const fixtureHealth: HealthChecker = {
  mode: 'fixture',
  async check(url, now) {
    const u = publicHttpsUrl(url);
    const down = !u || u.hostname.includes('down');
    return { mode: 'fixture', ok: !down, statusCode: down ? 503 : 200, ms: null, detail: 'Fixture result: no request was sent.', checkedAt: now.toISOString() };
  },
};

export const httpHealth: HealthChecker = {
  mode: 'http',
  async check(url, now) {
    const u = publicHttpsUrl(url);
    if (!u) return { mode: 'http', ok: false, statusCode: null, ms: null, detail: 'Not checked: only public https addresses are checked.', checkedAt: now.toISOString() };
    const t0 = Date.now();
    try {
      const r = await fetch(u, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(5000), headers: { 'user-agent': 'ops-health-check' } });
      await r.body?.cancel();
      return { mode: 'http', ok: r.status < 400, statusCode: r.status, ms: Date.now() - t0, detail: `HTTP ${r.status}`, checkedAt: now.toISOString() };
    } catch (e) {
      return { mode: 'http', ok: false, statusCode: null, ms: Date.now() - t0, detail: `No answer: ${e instanceof Error ? e.name : 'error'}`, checkedAt: now.toISOString() };
    }
  },
};

export function healthChecker(cfg: OpsConfig): { checker: HealthChecker; reason: string } {
  if (cfg.providerMode === 'fixture' || cfg.environment === 'test') return { checker: fixtureHealth, reason: 'providers are in fixture mode' };
  if (!namedFlagOn(cfg, HEALTH_FLAG)) return { checker: fixtureHealth, reason: `${HEALTH_FLAG} is off` };
  return { checker: httpHealth, reason: `${HEALTH_FLAG} is on` };
}
