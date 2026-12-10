import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const newToken = (bytes = 32): string => randomBytes(bytes).toString('base64url');
export const sha256 = (s: string | Buffer): Buffer => createHash('sha256').update(s).digest();
export const sha256hex = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex');

/** Stable hash of a JSON value (keys sorted) — used to bind approvals to
 *  an exact version of a subject. */
export function contentHash(value: unknown): string {
  return sha256hex(stableStringify(value));
}

export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(',')}}`;
}

export function hmacHex(secret: string, data: string | Buffer): string {
  return createHmac('sha256', secret).update(data).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const normalizeEmail = (e: string | null | undefined): string | null => {
  const v = (e ?? '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
};

export const normalizeName = (n: string): string =>
  n.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&/g, ' and ')
    .replace(/\b(llc|inc|co|ltd|the)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

export const normalizeDomain = (d: string | null | undefined): string | null => {
  const v = (d ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(v) ? v : null;
};

/** Seals a secret for storage (AES-256-GCM, random 96-bit nonce). The
 *  output is `v1.<nonce>.<ciphertext>.<tag>`, base64url. `aad` binds the
 *  ciphertext to its row, so a sealed value copied onto another row fails
 *  to open. */
export function sealSecret(key: Buffer, plaintext: string, aad: string): string {
  if (key.length !== 32) throw new Error('seal key must be 32 bytes');
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), body.toString('base64url'), c.getAuthTag().toString('base64url')].join('.');
}

/** Opens a value from sealSecret; null if it was tampered with, sealed
 *  under another key, or bound to another row. */
export function openSecret(key: Buffer, sealed: string, aad: string): string | null {
  const [v, iv, body, tag] = sealed.split('.');
  if (v !== 'v1' || !iv || !body || !tag) return null;
  try {
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(body, 'base64url')), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}
