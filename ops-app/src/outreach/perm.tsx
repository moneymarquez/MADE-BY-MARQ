import { createContext, useContext, type ReactNode } from 'react';
import { Loading, useResource } from '../lib';

// MB-13.14: Outreach screens follow the signed-in member's own dialing
// permissions (GET /api/me/dialing, read fresh on each visit to Outreach).
// This only hides or explains; the server refuses every request on its
// own (lie-dialing.ts). Owners and managers are unchanged: only staff
// screens are shaped by the policy.

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Cap = 'business_intelligence' | 'client_showcase' | 'approved_pitches' | 'book_appointments' | 'log_follow_ups' | 'create_lead_searches' | 'assign_leads' | 'send_proposals' | 'offer_discounts';
export type Scope = 'assigned_leads' | 'neighborhoods' | 'shared_pool';

const FALLBACK: Record<string, string> = {
  business_intelligence: 'Business intelligence', client_showcase: 'Client showcase', approved_pitches: 'Approved pitches', book_appointments: 'Book appointments',
  log_follow_ups: 'Log follow-ups', create_lead_searches: 'Create lead searches', assign_leads: 'Assign leads to other representatives', send_proposals: 'Send approved proposals',
  offer_discounts: 'Offer authorized discounts', assigned_leads: 'Individually assigned leads', neighborhoods: 'Assigned neighborhoods', shared_pool: 'Authorized shared lead pool',
};

export interface Dialing {
  /** Whether the screens are limited by a policy at all (staff). */
  limited: boolean;
  can: (c: Cap) => boolean;
  scope: (s: Scope) => boolean;
  /** Plain explanation for something missing. */
  why: (k: Cap | Scope) => string;
  /** The member's role, for owner-only controls (the server checks again). */
  role: string;
}
const ALL: Dialing = { limited: false, can: () => true, scope: () => true, why: () => '', role: 'owner' };
const Ctx = createContext<Dialing>(ALL);
export const useDialing = () => useContext(Ctx);

export function DialingProvider({ role, children }: { role: string; children: ReactNode }) {
  const staff = role === 'staff';
  const [r] = useResource<any>(staff ? '/api/me/dialing' : null);
  if (!staff) return <Ctx.Provider value={{ ...ALL, role }}>{children}</Ctx.Provider>;
  if (r.state === 'loading') return <Loading label="Checking your dialing permissions" />;
  // If the policy cannot be read, show the screens; the server still refuses.
  if (r.state === 'error') return <Ctx.Provider value={{ ...ALL, role }}>{children}</Ctx.Provider>;
  const p = r.data.policy;
  const names: Record<string, string> = { ...FALLBACK };
  for (const c of r.data.catalog?.capabilities ?? []) names[c.key] = c.label;
  for (const s of r.data.catalog?.scopes ?? []) names[s.key] = s.label;
  const value: Dialing = {
    limited: true, role,
    can: (c) => Boolean(p.capabilities?.[c]),
    scope: (s) => Boolean(p.scopes?.[s]),
    why: (k) => (p.source === 'inactive' ? `Dialing is not available: ${p.inactiveReason ?? 'your access is not active.'}` : `Ask the owner to switch on ${names[k] ?? k}.`),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The plain explanation shown instead of a screen or control the member cannot use. */
export function Locked({ need, what, children }: { need: Cap | Scope; what: string; children?: ReactNode }) {
  const d = useDialing();
  return (
    <div className="note or-locked" role="note">
      <p><strong>{what} is not part of your dialing permissions.</strong></p>
      <p>{d.why(need)}</p>
      {children}
    </div>
  );
}
