import { request } from 'node:https';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import type { OpsConfig } from '../../config';
import { namedFlagOn } from '../../config';
import { isPrivateAddress } from '../../lie-providers';

// Environment health checks behind an interface. The fixture checker sends
// nothing: its result is deterministic from the URL (a host containing
// "down" answers 503) and is always labelled as a fixture. The HTTP checker
// makes one GET with a 5 s timeout, no redirects followed, https only and
// never to an IP literal or an internal-looking host, port 443 only. The
// name is resolved at connect time and the connection refused if any
// address is private or loopback, so a public-looking name that points
// inside (DNS rebinding, nip.io) is never reached. Used only when
// OPS_FLAG_BACKEND_HTTP_HEALTH is on outside fixture/test mode.

export const HEALTH_FLAG = 'OPS_FLAG_BACKEND_HTTP_HEALTH';
export interface HealthResult { mode: 'fixture' | 'http'; ok: boolean; statusCode: number | null; ms: number | null; detail: string; checkedAt: string }
export interface HealthChecker { readonly mode: 'fixture' | 'http'; check(url: string, now: Date): Promise<HealthResult> }

const INTERNAL = /(^localhost$|\.localhost$|\.local$|\.internal$|\.lan$|^metadata)/i;
export function publicHttpsUrl(raw: string): URL | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return null;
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
      const status = await publicGet(u);
      return { mode: 'http', ok: status < 400, statusCode: status, ms: Date.now() - t0, detail: `HTTP ${status}`, checkedAt: now.toISOString() };
    } catch (e) {
      const blocked = e instanceof Error && e.message === 'private_address';
      return { mode: 'http', ok: false, statusCode: null, ms: Date.now() - t0, detail: blocked ? 'Not checked: the address resolves to a private network.' : `No answer: ${e instanceof Error ? e.name : 'error'}`, checkedAt: now.toISOString() };
    }
  },
};

/** Resolves like dns.lookup but fails when any address is private. */
export function publicOnlyLookup(hostname: string, options: object, cb: (err: Error | null, address: string | LookupAddress[], family?: number) => void) {
  dnsLookup(hostname, { all: true }, (err, addrs) => {
    if (err) return cb(err, '');
    if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) return cb(new Error('private_address'), '');
    if ((options as { all?: boolean }).all) return cb(null, addrs);
    cb(null, addrs[0]!.address, addrs[0]!.family);
  });
}

function publicGet(u: URL): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({ host: u.hostname, port: 443, path: `${u.pathname}${u.search}`, method: 'GET', lookup: publicOnlyLookup as never, timeout: 5000, headers: { 'user-agent': 'ops-health-check' } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { name: 'TimeoutError' })));
    req.on('error', reject);
    req.end();
  });
}

export function healthChecker(cfg: OpsConfig): { checker: HealthChecker; reason: string } {
  if (cfg.providerMode === 'fixture' || cfg.environment === 'test') return { checker: fixtureHealth, reason: 'providers are in fixture mode' };
  if (!namedFlagOn(cfg, HEALTH_FLAG)) return { checker: fixtureHealth, reason: `${HEALTH_FLAG} is off` };
  return { checker: httpHealth, reason: `${HEALTH_FLAG} is on` };
}
