import { createHash, randomUUID } from 'node:crypto';
import type { Ctx } from '../context';
import type { OpsConfig } from '../config';
import { one, many, tx } from '../db';
import { requireRole } from '../authz';
import { audit } from '../audit';
import { conflict, invalid, notFound, unavailable } from '../errors';
import { openSecret, sealSecret } from '../crypto';
import { connectorOrg, loadInstallation } from './authorizations';

// Per-client OAuth token storage for connectors (prepared; no live adapter
// reads it yet). The same approach as Google Calendar tokens
// (scheduling.ts / google.ts): AES-256-GCM via sealSecret with the key in
// OPS_GOOGLE_TOKEN_KEY, and AAD binding each sealed value to its row, so a
// value copied onto another row (another client) does not open.
//
// A value is NEVER returned by any endpoint, written to the audit log or
// logged: listings carry scopes, expiry and revocation only. Revoking
// erases the sealed value.

const aad = (id: string) => `installation_credential:${id}`;

function sealKey(cfg: OpsConfig): Buffer {
  if (cfg.google.tokenKey) return cfg.google.tokenKey;
  // Development/test only, like the calendar fixture key.
  if (cfg.environment !== 'test' && cfg.environment !== 'development') throw unavailable('credentials_off', 'Client credential storage needs OPS_GOOGLE_TOKEN_KEY on this server.');
  return createHash('sha256').update('fixture-installation-credential-key').digest();
}

const SCOPE_RE = /^[A-Za-z0-9._:/-]{1,200}$/;

/** Stores (or replaces) the sealed token for one connector on one
 *  installation. Server-side only until an OAuth callback exists. */
export async function storeInstallationCredential(ctx: Ctx, i: { installationId: string; connectorKey: string; secret: string; scopes: string[]; expiresAt?: string | null }) {
  const m = requireRole(ctx, 'owner', 'manager');
  if (typeof i.secret !== 'string' || i.secret.length < 8 || i.secret.length > 8192) throw invalid('The token must be 8 to 8192 characters.');
  if (!Array.isArray(i.scopes) || i.scopes.length > 50 || !i.scopes.every((s) => SCOPE_RE.test(s))) throw invalid('Scopes are up to 50 plain scope strings.');
  const expires = i.expiresAt ? new Date(i.expiresAt) : null;
  if (expires && Number.isNaN(expires.getTime())) throw invalid('expiresAt must be a date-time.');
  const key = sealKey(ctx.cfg);
  const inst = await loadInstallation(ctx.db, m.organizationId, i.installationId);
  const bound = await one(ctx.db, `select 1 from ops.installation_connectors ic join ops.integration_connectors c on c.id=ic.connector_id where ic.installation_id=$1 and ic.organization_id=$2 and c.key=$3`, [inst.id, m.organizationId, i.connectorKey]);
  if (!bound) throw notFound(`${i.connectorKey} connector on this installation`);
  return tx(ctx.db, async (c) => {
    const replaced = await c.query(`update ops.installation_credentials set sealed_token=null, revoked_at=now(), revoked_by=$4, revoke_reason='replaced', updated_at=now()
      where organization_id=$1 and installation_id=$2 and connector_key=$3 and revoked_at is null`, [m.organizationId, inst.id, i.connectorKey, m.id]);
    const id = randomUUID();
    await c.query(`insert into ops.installation_credentials (id, organization_id, client_id, installation_id, connector_key, sealed_token, scopes, token_expires_at, created_by)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, m.organizationId, inst.client_id, inst.id, i.connectorKey, sealSecret(key, i.secret, aad(id)), [...new Set(i.scopes)], expires?.toISOString() ?? null, m.id]);
    await audit(c, ctx, { action: 'connector.credential_store', subjectType: 'module_installation', subjectId: inst.id, outcome: 'succeeded', scope: { client_id: inst.client_id },
      metadata: { credential_id: id, connector: i.connectorKey, scopes: [...new Set(i.scopes)], replaced: replaced.rowCount ?? 0 } });
    return { id, connector_key: i.connectorKey, scopes: [...new Set(i.scopes)], token_expires_at: expires?.toISOString() ?? null };
  });
}

/** Opens the active token for a future live adapter. Server-side only; the
 *  value must never be returned, audited or logged. Null when none, expired,
 *  revoked or not openable (tampered, wrong row or key). */
export async function openInstallationCredential(ctx: Ctx, installationId: string, connectorKey: string): Promise<{ value: string; scopes: string[] } | null> {
  const orgId = connectorOrg(ctx);
  const r = await one<{ id: string; sealed_token: string | null; scopes: string[]; token_expires_at: Date | null }>(ctx.db,
    `select id, sealed_token, scopes, token_expires_at from ops.installation_credentials where organization_id=$1 and installation_id=$2 and connector_key=$3 and revoked_at is null`, [orgId, installationId, connectorKey]);
  if (!r || !r.sealed_token) return null;
  if (r.token_expires_at && new Date(r.token_expires_at).getTime() <= ctx.now().getTime()) return null;
  const value = openSecret(sealKey(ctx.cfg), r.sealed_token, aad(r.id));
  return value === null ? null : { value, scopes: r.scopes };
}

/** Metadata only: never the value (or the sealed blob). */
export async function listInstallationCredentials(ctx: Ctx, installationId: string) {
  const m = requireRole(ctx, 'owner', 'manager');
  const inst = await loadInstallation(ctx.db, m.organizationId, installationId);
  return many(ctx.db, `select id, connector_key, scopes, token_expires_at, revoked_at, revoke_reason, created_at, (sealed_token is not null) as has_value
    from ops.installation_credentials where organization_id=$1 and installation_id=$2 order by created_at desc`, [m.organizationId, inst.id]);
}

/** Owner/manager revoke at once (a safety action: no step-up). Erases the
 *  sealed values of one connector, or of every connector, on the installation. */
export async function revokeInstallationCredentials(ctx: Ctx, installationId: string, i: { connectorKey?: string | null; reason: string }) {
  const m = requireRole(ctx, 'owner', 'manager');
  const inst = await one<{ id: string; client_id: string }>(ctx.db, `select id, client_id from ops.client_module_installations where id=$1 and organization_id=$2`, [installationId, m.organizationId]);
  if (!inst) throw notFound('installation');
  return tx(ctx.db, async (c) => {
    const r = await c.query<{ id: string; connector_key: string }>(`update ops.installation_credentials set sealed_token=null, revoked_at=now(), revoked_by=$3, revoke_reason=$4, updated_at=now()
      where organization_id=$1 and installation_id=$2 and revoked_at is null and ($5::text is null or connector_key=$5) returning id, connector_key`, [m.organizationId, inst.id, m.id, i.reason, i.connectorKey ?? null]);
    if (!r.rowCount) throw conflict('nothing_to_revoke', 'There is no active credential to revoke.');
    const revoked = r.rows.map((x) => ({ id: x.id, connector_key: x.connector_key }));
    await audit(c, ctx, { action: 'connector.credential_revoke', subjectType: 'module_installation', subjectId: inst.id, outcome: 'succeeded', scope: { client_id: inst.client_id }, metadata: { revoked, reason: i.reason } });
    return { revoked };
  });
}
