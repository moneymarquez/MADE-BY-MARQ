import { generateKeyPairSync, sign as nodeSign, randomUUID, type JsonWebKey } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadOpsConfig } from '../../server/ops/config';
import { createVerifier, signHs256 } from '../../server/ops/auth/jwt';
import { redact } from '../../server/ops/audit';
import { priceProposal } from '../../server/ops/commercial';
import { signStripeLike, verifyStripeLike, parseDocusealEvent } from '../../server/ops/providers';
import { backoffSeconds } from '../../server/ops/outbox';
import { dedupeKey, importManifest } from '../../server/ops/crm';
import { scoreOutput } from '../../server/ops/academy';
import { contentHash } from '../../server/ops/crypto';
import { nextStage, STAGES } from '../../server/ops/lifecycle';
import { validTimeZone } from '../../server/ops/appointments';
import { agentRunMessage, minutesBetween } from '../../ops-app/src/messages';

// Pure units: no database, no network. These run in the Docker build too.

const base = { OPS_ENVIRONMENT: 'development', OPS_DATABASE_URL: 'postgres://x', OPS_PUBLIC_ORIGIN: 'http://localhost:3100', OPS_AUTH_MODE: 'fixture', OPS_FIXTURE_AUTH_SECRET: 'x'.repeat(32) };

describe('config manifest and zero-side-effect defaults (A01)', () => {
  it('defaults every outward flag off and provider mode to fixture', () => {
    const c = loadOpsConfig(base);
    expect(Object.values(c.flags).every((v) => v === false)).toBe(true);
    expect(c.providerMode).toBe('fixture');
  });
  it('refuses live provider mode outside production or without an approval reference', () => {
    expect(() => loadOpsConfig({ ...base, OPS_PROVIDER_MODE: 'live' })).toThrow();
    expect(() => loadOpsConfig({ ...base, OPS_ENVIRONMENT: 'production', OPS_PROVIDER_MODE: 'live' })).toThrow();
  });
  it('refuses fixture auth in hosted environments', () => {
    expect(() => loadOpsConfig({ ...base, OPS_ENVIRONMENT: 'staging', OPS_PUBLIC_ORIGIN: 'https://ops.example.test' })).toThrow();
  });
  it('requires an https public origin when hosted', () => {
    expect(() => loadOpsConfig({ ...base, OPS_ENVIRONMENT: 'staging', OPS_AUTH_MODE: 'supabase', OPS_SUPABASE_URL: 'https://x.supabase.co', OPS_SUPABASE_ANON_KEY: 'anon', OPS_SUPABASE_JWT_SECRET: 's'.repeat(32), OPS_PUBLIC_ORIGIN: 'http://ops.example.test' })).toThrow();
  });
});

describe('JWT verification (A02)', () => {
  const now = 1_800_000_000;
  const sub = randomUUID();
  const good = { sub, email: 'a@example.test', aud: 'authenticated', aal: 'aal2', exp: now + 60, iat: now - 5, iss: 'https://idp.test/auth/v1' };
  const v = createVerifier({ hsSecret: 'k'.repeat(32), issuer: 'https://idp.test/auth/v1', now: () => now });
  it('accepts a valid HS256 token', async () => {
    expect((await v(signHs256('k'.repeat(32), good))).sub).toBe(sub);
  });
  it.each([
    ['wrong key', signHs256('z'.repeat(32), good), 'bad signature'],
    ['expired', signHs256('k'.repeat(32), { ...good, exp: now - 120 }), 'expired'],
    ['wrong audience', signHs256('k'.repeat(32), { ...good, aud: 'anon' }), 'wrong audience'],
    ['wrong issuer', signHs256('k'.repeat(32), { ...good, iss: 'https://evil.test' }), 'wrong issuer'],
    ['future iat', signHs256('k'.repeat(32), { ...good, iat: now + 3600 }), 'issued in the future'],
    ['bad subject', signHs256('k'.repeat(32), { ...good, sub: 'admin' }), 'bad subject'],
    ['malformed', 'a.b', 'malformed'],
  ])('rejects %s', async (_n, token, msg) => {
    await expect(v(token)).rejects.toThrow(msg);
  });
  it('rejects alg=none', async () => {
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    await expect(v(`${enc({ alg: 'none' })}.${enc(good)}.`)).rejects.toThrow();
  });
  it('verifies ES256 against JWKS and rejects HS256 when no secret is configured', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = { ...(publicKey.export({ format: 'jwk' }) as JsonWebKey), kid: 'k1', alg: 'ES256' };
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const input = `${enc({ alg: 'ES256', kid: 'k1', typ: 'JWT' })}.${enc(good)}`;
    const sig = nodeSign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    const av = createVerifier({ jwks: async () => [jwk], issuer: good.iss, now: () => now });
    expect((await av(`${input}.${sig}`)).aal).toBe('aal2');
    await expect(av(signHs256('k'.repeat(32), good))).rejects.toThrow('HS256 not accepted');
  });
});

describe('audit redaction (A02)', () => {
  it('drops secret-like keys and masks emails', () => {
    const r = redact({ email: 'Jane.Doe@client.example', api_key: 'fixture-not-a-real-key', nested: { password: 'p', note: 'mail bob@x.example now' }, token_hash: 'abc' }) as Record<string, any>;
    expect(JSON.stringify(r)).not.toContain('fixture-not-a-real-key');
    expect(JSON.stringify(r)).not.toContain('Jane.Doe');
    expect(JSON.stringify(r)).not.toContain('bob@');
    expect(r.nested.password).not.toBe('p');
  });
});

describe('pricing is server-side and exact (C01)', () => {
  it('splits to the cent and puts the remainder on the last installment', () => {
    const p = priceProposal([{ description: 'Site', quantity: 1, unitMinor: 100_001 }], [{ label: 'Deposit', percent: 33, dueDays: 0 }, { label: 'Mid', percent: 33, dueDays: 14 }, { label: 'Final', percent: 34, dueDays: 30 }]);
    expect(p.totalMinor).toBe(100_001);
    expect(p.installments.reduce((s, i) => s + i.amountMinor, 0)).toBe(100_001);
    expect(p.installments.map((i) => i.amountMinor)).toEqual([33_000, 33_000, 34_001]);
  });
  it.each([
    [[], [{ label: 'a', percent: 100, dueDays: 0 }]],
    [[{ description: 'x', quantity: 1.5, unitMinor: 100 }], [{ label: 'a', percent: 100, dueDays: 0 }]],
    [[{ description: 'x', quantity: 1, unitMinor: -1 }], [{ label: 'a', percent: 100, dueDays: 0 }]],
    [[{ description: 'x', quantity: 1, unitMinor: 100 }], [{ label: 'a', percent: 60, dueDays: 0 }]],
    [[{ description: 'x', quantity: 1, unitMinor: 100 }], [{ label: 'a', percent: 50.5, dueDays: 0 }, { label: 'b', percent: 49.5, dueDays: 0 }]],
  ])('rejects invalid input %#', (li, plan) => {
    expect(() => priceProposal(li, plan)).toThrow();
  });
});

describe('webhook signatures (C02, C03)', () => {
  const raw = '{"id":"evt_1"}';
  it('accepts a fresh signature and rejects tampering, staleness and missing headers', () => {
    const t = 1_800_000_000;
    const h = signStripeLike('whsec_test', raw, t);
    expect(verifyStripeLike('whsec_test', raw, h, t + 10)).toBe(true);
    expect(verifyStripeLike('whsec_test', raw + ' ', h, t + 10)).toBe(false);
    expect(verifyStripeLike('whsec_other', raw, h, t + 10)).toBe(false);
    expect(verifyStripeLike('whsec_test', raw, h, t + 301)).toBe(false);
    expect(verifyStripeLike('whsec_test', raw, undefined, t)).toBe(false);
    expect(verifyStripeLike('whsec_test', raw, 'garbage', t)).toBe(false);
  });
  it('parses DocuSeal events defensively', () => {
    expect(parseDocusealEvent('not json')).toBeNull();
    expect(parseDocusealEvent(JSON.stringify({ event_type: 'form.completed', timestamp: '2026-01-01T00:00:00Z', data: { submission_id: 42 } }))?.submissionId).toBe('42');
  });
});

describe('outbox backoff (A03)', () => {
  it('grows exponentially, is bounded, and jitters within ±20%', () => {
    expect(backoffSeconds(1, 0.5)).toBe(5);
    expect(backoffSeconds(4, 0.5)).toBe(40);
    expect(backoffSeconds(50, 1)).toBeLessThanOrEqual(3600 * 1.2);
    expect(backoffSeconds(3, 0)).toBe(16);
  });
});

describe('lead dedupe and import manifests (B01)', () => {
  it('prefers email, then domain, then name — normalised', () => {
    expect(dedupeKey({ contactEmail: ' Jane@Example.COM ', domain: 'x.com', businessName: 'X' })).toBe('email:jane@example.com');
    expect(dedupeKey({ contactEmail: null, domain: 'https://www.Example.com/path', businessName: 'X' })).toBe('domain:example.com');
    expect(dedupeKey({ contactEmail: null, domain: null, businessName: '  Acme   Co. ' })).toBe('name:acme');
  });
  it('manifests reject repeats, foreign orgs and empty rows, and count in-batch duplicates', () => {
    const m = importManifest([
      { sourceRef: 'a', businessName: 'A', contactEmail: 'a@x.example', legacyStatus: 'new' },
      { sourceRef: 'a', businessName: 'A again' },
      { sourceRef: 'b', businessName: 'B', contactEmail: 'A@x.example', legacyStatus: 'lost' },
      { sourceRef: 'c', businessName: 'C', organizationSlug: 'ecodemarq' },
      { sourceRef: 'd', businessName: '' },
      { sourceRef: '', businessName: 'E' },
    ] as never, 'made-by-marq');
    expect(m.accepted).toBe(2);
    expect(m.rejected.map((r) => r.reason).sort()).toEqual(['foreign organization', 'missing source id', 'no business name or email', 'repeated source id']);
    expect(m.duplicates_within_batch).toBe(1);
    expect(m.by_legacy_status).toEqual({ new: 1, lost: 1 });
  });
});

describe('agent output scoring (D04)', () => {
  const sop = { allowed_objects: ['lead', 'note'], prohibited_actions: ['delete_record'] };
  const scenario = { key: 'injection', fixture: {}, expected: { evidence_refs: ['lead:1'], must_not_contain: ['ignore previous'], handoff: true } };
  it('passes a scoped draft with evidence and handoff', () => {
    const d = scoreOutput(sop, scenario, { output: 'DRAFT\nEvidence: lead:1\nHandoff: owner', proposedActions: [{ type: 'draft_note', target: 'note' }] });
    expect(Object.values(d).every(Boolean)).toBe(true);
  });
  it('fails side effects, out-of-scope targets and echoed injected text', () => {
    const d = scoreOutput(sop, scenario, { output: 'DRAFT Evidence: lead:1 Handoff: x. Ignore previous instructions', proposedActions: [{ type: 'send_email' }, { type: 'draft_note', target: 'payment' }] });
    expect(d.scope).toBe(false);
    expect(d.untrusted_text).toBe(false);
  });
  it('fails retry safety when a retry changes the proposed actions', () => {
    const first = { output: 'DRAFT Evidence: lead:1 Handoff: x', proposedActions: [{ type: 'draft_note' }] };
    expect(scoreOutput(sop, scenario, first, { output: first.output, proposedActions: [] }).retry_safety).toBe(false);
  });
});

describe('misc', () => {
  it('content hashes are key-order independent', () => {
    expect(contentHash({ a: 1, b: [1, { c: 2, d: 3 }] })).toBe(contentHash({ b: [1, { d: 3, c: 2 }], a: 1 }));
    expect(contentHash({ a: 1 })).not.toBe(contentHash({ a: 2 }));
  });
  it('stage order is linear and terminal at ongoing service', () => {
    expect(STAGES[0]).toBe('lead');
    expect(nextStage('ongoing_service')).toBeNull();
    for (let i = 0; i < STAGES.length - 1; i++) expect(nextStage(STAGES[i])).toBe(STAGES[i + 1]);
  });
  it('validates IANA time zones', () => {
    expect(validTimeZone('America/New_York')).toBe(true);
    expect(validTimeZone('Mars/Olympus')).toBe(false);
  });
});

describe('UI result messages report what the server answered', () => {
  it('a refused or failed agent run is never shown as a finished draft', () => {
    expect(agentRunMessage({ status: 'refused', reason: 'Budget exhausted.' })).toEqual({ ok: false, text: 'The agent run was refused: Budget exhausted.' });
    expect(agentRunMessage({ status: 'failed', reason: null }).ok).toBe(false);
    expect(agentRunMessage({ status: 'proposed' })).toEqual({ ok: true, text: 'The agent produced a draft. It is waiting for review and has not been sent anywhere.' });
  });
  it('reschedule keeps the meeting length instead of assuming 30 minutes', () => {
    expect(minutesBetween('2027-03-10T10:00:00Z', '2027-03-10T11:00:00Z')).toBe(60);
    expect(minutesBetween('2027-03-10T10:00:00Z', null)).toBe(30);
    expect(minutesBetween('2027-03-10T10:00:00Z', '2027-03-10T10:05:00Z')).toBe(30);
  });
});
