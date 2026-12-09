import { createHmac, createPublicKey, verify as cryptoVerify, type JsonWebKey, type KeyObject } from 'node:crypto';
import { safeEqual } from '../crypto';

// Verifies Supabase Auth access tokens without a dependency:
//   HS256 with the project's legacy JWT secret, or
//   ES256 / RS256 with the project's JWKS (asymmetric signing keys).
// Claims checked: exp, nbf, iat (not in the future), aud = authenticated,
// iss (when configured), sub (uuid), aal.

export interface AccessClaims {
  sub: string;
  email: string;
  aal: 'aal1' | 'aal2';
  iat: number;
  exp: number;
  emailVerified: boolean;
}

export class JwtError extends Error {}

const b64 = (s: string) => Buffer.from(s, 'base64url');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface VerifierOptions {
  hsSecret?: string;
  jwks?: () => Promise<JsonWebKey[]>;
  issuer?: string;
  audience?: string;
  now?: () => number;
  clockSkewSec?: number;
}

export function createVerifier(opts: VerifierOptions) {
  const keyCache = new Map<string, KeyObject>();
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  const skew = opts.clockSkewSec ?? 30;

  async function keyFor(kid: string | undefined): Promise<KeyObject> {
    if (!opts.jwks) throw new JwtError('asymmetric token but no JWKS configured');
    const k = kid ?? '';
    if (!keyCache.has(k)) {
      for (const jwk of await opts.jwks()) {
        keyCache.set((jwk as { kid?: string }).kid ?? '', createPublicKey({ key: jwk, format: 'jwk' }));
      }
    }
    const key = keyCache.get(k);
    if (!key) throw new JwtError('unknown signing key');
    return key;
  }

  return async function verifyAccessToken(token: string): Promise<AccessClaims> {
    const parts = token.split('.');
    if (parts.length !== 3) throw new JwtError('malformed');
    let header: { alg?: string; kid?: string };
    let payload: Record<string, unknown>;
    try {
      header = JSON.parse(b64(parts[0]).toString('utf8'));
      payload = JSON.parse(b64(parts[1]).toString('utf8'));
    } catch {
      throw new JwtError('malformed');
    }
    const signed = `${parts[0]}.${parts[1]}`;
    const sig = b64(parts[2]);
    if (header.alg === 'HS256') {
      if (!opts.hsSecret) throw new JwtError('HS256 not accepted');
      const expected = createHmac('sha256', opts.hsSecret).update(signed).digest('base64url');
      if (!safeEqual(expected, parts[2])) throw new JwtError('bad signature');
    } else if (header.alg === 'ES256' || header.alg === 'RS256') {
      const key = await keyFor(header.kid);
      const ok = cryptoVerify('sha256', Buffer.from(signed), header.alg === 'ES256' ? { key, dsaEncoding: 'ieee-p1363' } : key, sig);
      if (!ok) throw new JwtError('bad signature');
    } else {
      throw new JwtError('algorithm not accepted');
    }
    const t = now();
    const exp = Number(payload.exp);
    const iat = Number(payload.iat);
    if (!Number.isFinite(exp) || exp + skew < t) throw new JwtError('expired');
    if (payload.nbf !== undefined && Number(payload.nbf) - skew > t) throw new JwtError('not yet valid');
    if (!Number.isFinite(iat) || iat - skew > t) throw new JwtError('issued in the future');
    const aud = payload.aud;
    const audience = opts.audience ?? 'authenticated';
    if (!(aud === audience || (Array.isArray(aud) && aud.includes(audience)))) throw new JwtError('wrong audience');
    if (opts.issuer && payload.iss !== opts.issuer) throw new JwtError('wrong issuer');
    const sub = String(payload.sub ?? '');
    if (!UUID.test(sub)) throw new JwtError('bad subject');
    const email = String(payload.email ?? '').toLowerCase();
    if (!email.includes('@')) throw new JwtError('no email');
    const aal = payload.aal === 'aal2' ? 'aal2' : 'aal1';
    const meta = (payload.user_metadata ?? {}) as Record<string, unknown>;
    const emailVerified = meta.email_verified === true || payload.email_verified === true;
    return { sub, email, aal, iat, exp, emailVerified };
  };
}

export type VerifyAccessToken = ReturnType<typeof createVerifier>;

/** Signs an HS256 token. Used ONLY by the fixture identity provider. */
export function signHs256(secret: string, claims: Record<string, unknown>): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = enc({ alg: 'HS256', typ: 'JWT' });
  const body = enc(claims);
  const sig = createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}
