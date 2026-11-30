import { buildSchedule, formatSlot, DEFAULT_BOOKING_TIMEZONE, type AvailabilityRule } from '../lib/scheduling';
import { json, pgGet, pgInsert, pgPatch, sendEmail, UUID_RE, type Env } from '../lib/supabase';

// The booking endpoints backing the results screen's native slot picker.

function tz(env: Env): string {
  return env.BOOKING_TIMEZONE || DEFAULT_BOOKING_TIMEZONE;
}

// ── GET /api/booking/slots ────────────────────────────────────────────────
export async function bookingSlots(env: Env): Promise<Response> {
  const rules = await pgGet<AvailabilityRule>(
    env,
    'booking_availability?active=eq.true&select=weekday,start_time,duration_minutes&order=weekday,start_time',
  );
  if (!rules) return json({ error: 'Could not load available times.' }, 500);

  // Only future bookings can collide with a slot we're about to offer.
  const booked = await pgGet<{ scheduled_at: string }>(
    env,
    `bookings?scheduled_at=gte.${new Date().toISOString()}&status=in.(booked,completed)&select=scheduled_at`,
  );
  const taken = new Set((booked ?? []).map((b) => new Date(b.scheduled_at).getTime()));

  return json({ timezone: tz(env), days: buildSchedule(rules, taken, tz(env), new Date()) });
}

// ── POST /api/booking/confirm ─────────────────────────────────────────────
export async function bookingConfirm(request: Request, env: Env): Promise<Response> {
  let body: { auditId?: string; at?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: 'Invalid request body.' }, 400);
  }
  if (!body.auditId || !UUID_RE.test(body.auditId)) return json({ error: 'Unknown audit.' }, 400);

  const at = body.at ? new Date(body.at) : null;
  if (!at || Number.isNaN(at.getTime())) return json({ error: 'Pick a time first.' }, 400);
  if (at.getTime() < Date.now()) return json({ error: 'That time has already passed — pick another.' }, 400);

  const audits = await pgGet<{
    id: string;
    lead_id: string;
    audit_ref: string;
    leads: { business_name: string; contact_name: string | null; contact_email: string | null; contact_phone: string | null } | null;
  }>(env, `audits?id=eq.${body.auditId}&select=id,lead_id,audit_ref,leads(business_name,contact_name,contact_email,contact_phone)`);
  if (!audits) return json({ error: 'Could not confirm that time.' }, 500);
  const audit = audits[0];
  if (!audit) return json({ error: 'Unknown audit.' }, 404);

  // Confirm the requested time is one we actually offer, rather than
  // trusting a timestamp posted by the browser — otherwise anyone could
  // book 3am on a Sunday, or a slot a year out.
  const rules = await pgGet<AvailabilityRule>(
    env,
    'booking_availability?active=eq.true&select=weekday,start_time,duration_minutes',
  );
  const offered = buildSchedule(rules ?? [], new Set(), tz(env), new Date())
    .flatMap((d) => d.slots)
    .find((s) => new Date(s.at).getTime() === at.getTime());
  if (!offered) return json({ error: 'That time is no longer available — pick another.' }, 409);

  const lead = audit.leads;
  const { rows, status } = await pgInsert(env, 'bookings', {
    lead_id: audit.lead_id,
    audit_id: audit.id,
    scheduled_at: at.toISOString(),
    duration_minutes: offered.duration_minutes,
    status: 'booked',
    contact_name: lead?.contact_name ?? null,
    contact_email: lead?.contact_email ?? null,
    contact_phone: lead?.contact_phone ?? null,
  });

  // 409 from Postgres means the partial unique index caught a race — two
  // people confirmed the same slot. Surfaced as "pick another", not as a
  // server error, because that's what it is to the visitor.
  if (status === 409) return json({ error: 'Someone just took that time — pick another.' }, 409);
  if (!rows) return json({ error: 'Could not confirm that time.' }, 500);

  const label = formatSlot(at, tz(env));

  await pgPatch(env, `leads?id=eq.${audit.lead_id}`, {
    status: 'booked',
    updated_at: new Date().toISOString(),
  });

  // Confirmation to the prospect. Email only — SMS would need a provider
  // that isn't part of this stack, and the results screen's copy promises
  // email alone to match.
  if (lead?.contact_email) {
    await sendEmail(
      env,
      lead.contact_email,
      `You're booked — ${label}`,
      `<p>Hi ${lead.contact_name || 'there'},</p>` +
        `<p>You're set for <strong>${label}</strong>. It's about twenty minutes, and I'll have read your ` +
        `answers before we talk.</p>` +
        `<p>Your audit reference is <strong>${audit.audit_ref}</strong>.</p>` +
        `<p>If something comes up, just reply to this email — it comes straight to me.</p>` +
        `<p>— Cristopher<br/>Made by Marq</p>`,
    );
  }

  // And a heads-up to Cristopher, so a booked call doesn't depend on him
  // refreshing anything.
  await sendEmail(
    env,
    env.NOTIFY_EMAIL || env.RESEND_FROM_EMAIL || '',
    `Call booked: ${lead?.business_name ?? 'New lead'} — ${label}`,
    `<p><strong>${lead?.business_name ?? 'New lead'}</strong> booked ${label}.</p>` +
      `<p>${lead?.contact_name || 'no name'} · ${lead?.contact_email || 'no email'} · ` +
      `${lead?.contact_phone || 'no phone'}</p><p>Audit ${audit.audit_ref}</p>`,
  );

  return json({ ok: true, scheduled_at: at.toISOString(), label });
}
