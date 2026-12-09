import { randomUUID } from 'node:crypto';
import type { Db } from './db';

// The `rollback` CLI undoes migrations, which can drop data. It needs a
// recorded owner approval (DEV-008): an approval reference, an explicit
// confirmation of the target, and in production the same reference set in
// OPS_ROLLBACK_APPROVAL_REF by whoever deploys. Each attempt is audited.

export class RollbackRefused extends Error {}

export interface RollbackRequest { target: string | null; approvalRef: string }

const USAGE = 'usage: rollback <migration-id-to-keep|none> --approval-ref <ref> --confirm <migration-id-to-keep|none>';
const REF = /^[\w.#:/-]{3,120}$/;

export function authorizeRollback(args: string[], env: { environment: string; approvalRefEnv?: string | null }): RollbackRequest {
  const flag = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const positional = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
  const raw = positional[0];
  if (!raw) throw new RollbackRefused(USAGE);
  const ref = flag('--approval-ref');
  if (!ref || !REF.test(ref)) throw new RollbackRefused(`Refused: an owner approval reference is required (--approval-ref, for example an issue or PR link or number). ${USAGE}`);
  const confirm = flag('--confirm');
  if (confirm !== raw) throw new RollbackRefused(`Refused: --confirm must repeat the target exactly (${raw}). ${USAGE}`);
  if (env.environment === 'production') {
    if (!env.approvalRefEnv) throw new RollbackRefused('Refused: in production, OPS_ROLLBACK_APPROVAL_REF must be set to the same approval reference.');
    if (env.approvalRefEnv !== ref) throw new RollbackRefused('Refused: --approval-ref does not match OPS_ROLLBACK_APPROVAL_REF.');
  }
  return { target: raw === 'none' ? null : raw, approvalRef: ref };
}

/** Best-effort platform audit row (no organization). Never throws: a
 *  rollback past 0001 removes the audit table itself. */
export async function auditRollback(db: Db, outcome: 'allowed' | 'succeeded' | 'error', metadata: Record<string, unknown>) {
  try {
    await db.query(
      `insert into ops.audit_events (organization_id, actor_kind, action, outcome, correlation_id, metadata) values (null, 'system', 'migration.rollback', $1, $2, $3)`,
      [outcome, `cli:${randomUUID()}`, JSON.stringify(metadata)]);
    return true;
  } catch {
    return false;
  }
}
