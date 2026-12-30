import { one } from './db';
import type { Ctx, MembershipRef, Role } from './context';
import { member } from './authz';
import { clientMember } from './portal';
import { audit } from './audit';
import { invalid } from './errors';

// First-login tours (interface brief v3, step A). Each role has its own
// five-step tour. Finishing or skipping it is stored on the person's
// membership (memberships.onboarding, one key per role and tour version), so
// it shows once per person, role and version, and can be replayed any time.
// A new tour version shows again. No migration: the column already exists.

export const TOUR_VERSION = 1;
export type TourStatus = 'done' | 'skipped';

const tourRole = (role: Role) => (role === 'manager' ? 'owner' : role) as 'owner' | 'staff' | 'client';
const keyOf = (role: Role) => `tour_${tourRole(role)}_v${TOUR_VERSION}`;

function who(ctx: Ctx): MembershipRef {
  const p = ctx.principal;
  return p.kind === 'user' && p.membership?.role === 'client' ? clientMember(ctx) : member(ctx);
}

export async function getTour(ctx: Ctx, autoStart: boolean) {
  const m = who(ctx);
  const r = await one<{ v: { status?: string; at?: string } | null }>(ctx.db, `select onboarding -> $2 as v from ops.memberships where id=$1`, [m.id, keyOf(m.role)]);
  const status = r?.v?.status === 'done' || r?.v?.status === 'skipped' ? r.v.status as TourStatus : null;
  return { role: tourRole(m.role), version: TOUR_VERSION, status, at: status ? r!.v!.at ?? null : null, autoStart: autoStart && !status };
}

export async function recordTour(ctx: Ctx, input: { version: number; status: TourStatus }) {
  const m = who(ctx);
  if (input.version !== TOUR_VERSION) throw invalid('That tour has been updated. Reload the page.');
  const at = ctx.now().toISOString();
  await ctx.db.query(`update ops.memberships set onboarding = onboarding || jsonb_build_object($2::text, jsonb_build_object('status', $3::text, 'at', $4::text)) where id=$1`,
    [m.id, keyOf(m.role), input.status, at]);
  await audit(ctx.db, ctx, { action: `tour.${input.status}`, subjectType: 'membership', subjectId: m.id, outcome: 'succeeded', metadata: { tour: keyOf(m.role) } });
  return { role: tourRole(m.role), version: TOUR_VERSION, status: input.status, at, autoStart: false };
}
