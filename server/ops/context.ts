import type { OpsConfig } from './config';
import type { Db } from './db';
import type { Providers } from './providers';

export type Role = 'owner' | 'manager' | 'staff' | 'client';

export interface MembershipRef {
  id: string;
  organizationId: string;
  role: Role;
  status: 'review_requested' | 'active' | 'suspended' | 'offboarded';
  clientId: string | null;
  email: string;
  displayName: string | null;
}

export type Principal =
  | {
      kind: 'user';
      userId: string;
      email: string;
      sessionId: string;
      aal: 'aal1' | 'aal2';
      steppedUpAt: Date | null;
      membership: MembershipRef | null;
    }
  | { kind: 'agent'; agentId: string; organizationId: string; runId: string }
  | { kind: 'system'; organizationId: string; reason: string }
  | { kind: 'provider'; organizationId: string; provider: string }
  | { kind: 'guest'; organizationId: string; scope: string };

export interface Ctx {
  db: Db;
  cfg: OpsConfig;
  providers: Providers;
  principal: Principal;
  correlationId: string;
  now: () => Date;
}

export function actorOf(p: Principal): { kind: 'user' | 'agent' | 'system' | 'provider' | 'guest'; id: string | null } {
  switch (p.kind) {
    case 'user':
      return { kind: 'user', id: p.membership?.id ?? null };
    case 'agent':
      return { kind: 'agent', id: p.agentId };
    default:
      return { kind: p.kind, id: null };
  }
}

export function orgOf(p: Principal): string | null {
  if (p.kind === 'user') return p.membership?.organizationId ?? null;
  return p.organizationId || null;
}
