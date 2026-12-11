import type { Ctx } from './context';
import type { Db } from './db';
import { one, many, tx } from './db';
import { audit, emitEvent } from './audit';
import { invalid } from './errors';
import { safeEqual, sha256hex } from './crypto';
import { enqueue } from './outbox';
import { intakeLead } from './crm';
import type { Providers } from './providers';
import type { OpsConfig } from './config';
import { parseSubmission } from '../../worker/lib/intake';
import { CONSENT_TEXTS, QUIZ_VERSION, scoreQuiz, type QuizAnswers } from '../../worker/lib/quiz';

// Quiz intake (issue #19, DEV-051): the website's server brokers a finished
// quiz here. The lead lands in the one lead inbox (source website_quiz),
// matched to a live lead by email or phone and never merged into a client
// automatically. A WhatsApp consent is recorded only when the visitor
// ticked the separate box AND gave a phone number; no consent row means
// the number is never messaged (DEV-053 checks this before any send).

/** True only when intake is configured AND both broker headers match.
 *  Every mismatch gets the same bare 404 from the route. */
export function intakeAuthorized(ctx: Ctx, headers: Record<string, string | string[] | undefined>): boolean {
  const secret = ctx.cfg.intake.brokerSecret;
  if (!secret || !ctx.cfg.intake.orgSlug) return false;
  const auth = headers.authorization;
  const origin = headers['x-embed-origin'];
  if (typeof auth !== 'string' || typeof origin !== 'string') return false;
  const okSecret = safeEqual(auth, `Bearer ${secret}`);
  const okOrigin = safeEqual(origin, ctx.cfg.siteOrigin);
  return okSecret && okOrigin;
}

interface Evidence { ipHash: string | null; userAgent: string | null; page: string }

function parseEvidence(raw: unknown): Evidence {
  const e = (raw ?? {}) as Record<string, unknown>;
  const ipHash = typeof e.ipHash === 'string' && /^[0-9a-f]{64}$/.test(e.ipHash) ? e.ipHash : null;
  const userAgent = typeof e.userAgent === 'string' ? e.userAgent.slice(0, 300) : null;
  return { ipHash, userAgent, page: '/#/quiz' };
}

export interface QuizIntakeResult { leadId: string; duplicateOf: string | null; replayed: boolean; nextStep: string }

export async function quizIntake(ctx: Ctx, body: unknown): Promise<QuizIntakeResult> {
  const parsed = parseSubmission(body);
  if (parsed.ok !== true) throw invalid(`Quiz submission refused (${parsed.ok === false ? parsed.field : 'honeypot'}).`);
  const s = parsed.value;
  const evidence = parseEvidence((body as { evidence?: unknown }).evidence);
  // Recomputed here: the browser's own view of the result is never trusted.
  const result = scoreQuiz(s.answers as QuizAnswers);

  const org = await one<{ id: string }>(ctx.db, `select id from ops.organizations where slug=$1`, [ctx.cfg.intake.orgSlug]);
  if (!org) throw invalid('Quiz intake is not set up for an organization.');
  const orgId = org.id;
  const sys = { ...ctx, principal: { kind: 'system' as const, organizationId: orgId, reason: 'intake.quiz' } };

  return tx(ctx.db, async (c) => {
    const lead = await intakeLead(c, orgId, sys, {
      source: 'website_quiz',
      sourceRef: `quiz:${s.submissionId}`,
      businessName: s.contact.businessName,
      contactName: s.contact.name,
      contactEmail: s.contact.email,
      contactPhone: s.contact.phone,
      matchPhone: true,
      snapshot: {
        quiz_version: QUIZ_VERSION,
        answers: s.answers,
        segment: result.segment,
        bottleneck: result.bottleneck,
        next_step: result.nextStep,
        whatsapp_consent: s.whatsapp.consent,
      },
      attribution: {
        channel: 'website_quiz',
        campaign: s.utm.campaign,
        referrer: s.referrer ?? s.utm.source,
        landingPath: s.landingPath ?? '/#/quiz',
      },
    });
    // A retry of the same quiz run: the lead, consent and session exist.
    if (!lead.created) return { leadId: lead.id, duplicateOf: lead.duplicateOf, replayed: true, nextStep: result.nextStep };

    const session = (await one<{ id: string; completed_at: Date }>(c,
      `insert into ops.intake_sessions (organization_id, quiz_version, answers, segment, bottleneck, next_step, lead_id, utm, started_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8, case when $9::timestamptz <= now() then $9::timestamptz end) returning id, completed_at`,
      [orgId, QUIZ_VERSION, JSON.stringify(s.answers), result.segment, result.bottleneck, result.nextStep, lead.id, JSON.stringify(s.utm), s.startedAt]))!;

    if (s.whatsapp.consent && s.contact.phone && s.whatsapp.textVersion) {
      await recordWhatsappConsent(c, sys, orgId, {
        email: s.contact.email,
        phone: s.contact.phone,
        textVersion: s.whatsapp.textVersion,
        evidence,
      });
      // DEV-054: the WhatsApp script starts if the owner has enabled it
      // (the job checks the setting, consent and the quiz's next step).
      await enqueue(c, { organizationId: orgId, kind: 'qualification.start', dedupeKey: `qual.start:${lead.duplicateOf ?? lead.id}`, payload: { leadId: lead.duplicateOf ?? lead.id }, correlationId: ctx.correlationId, maxAttempts: 5 });
    }

    if (s.startedAt) {
      await emitEvent(c, { organizationId: orgId, name: 'quiz.started', dedupeKey: `quiz.started:${session.id}`, props: { quiz_version: QUIZ_VERSION }, occurredAt: new Date(Math.min(Date.parse(s.startedAt), Date.now())) });
    }
    await emitEvent(c, {
      organizationId: orgId, name: 'quiz.completed', dedupeKey: `quiz.completed:${session.id}`,
      props: { quiz_version: QUIZ_VERSION, segment: result.segment, next_step: result.nextStep, whatsapp_consent: s.whatsapp.consent },
    });
    await enqueue(c, { organizationId: orgId, kind: 'intake.notify_owner', dedupeKey: `intake:${session.id}:notify`, payload: { sessionId: session.id }, correlationId: ctx.correlationId, maxAttempts: 5 });
    return { leadId: lead.id, duplicateOf: lead.duplicateOf, replayed: false, nextStep: result.nextStep };
  });
}

/** One active WhatsApp consent per phone. A newer consent replaces the
 *  older one (the old row is kept, lifted). It does not lift a
 *  suppression: DEV-053's send gate treats the most recent of the two as
 *  the person's current choice. */
async function recordWhatsappConsent(
  c: Parameters<typeof intakeLead>[0],
  ctx: Pick<Ctx, 'principal' | 'correlationId'>,
  orgId: string,
  i: { email: string; phone: string; textVersion: string; evidence: Evidence },
) {
  const text = CONSENT_TEXTS[i.textVersion];
  await c.query(`update ops.consents set lifted_at=now() where organization_id=$1 and channel='whatsapp' and kind='consent' and phone_e164=$2 and lifted_at is null`, [orgId, i.phone]);
  const row = (await one<{ id: string }>(c,
    `insert into ops.consents (organization_id, email, phone_e164, channel, kind, reason, source, text_version, evidence)
     values ($1,$2,$3,'whatsapp','consent','Ticked the WhatsApp box on the quiz','website_quiz',$4,$5) returning id`,
    [orgId, i.email, i.phone, i.textVersion, JSON.stringify({ page: i.evidence.page, ip_hash: i.evidence.ipHash, user_agent: i.evidence.userAgent, text_sha256: sha256hex(text) })]))!;
  await audit(c, ctx, { action: 'consent.consent', subjectType: 'consent', subjectId: row.id, outcome: 'succeeded', organizationId: orgId, metadata: { channel: 'whatsapp', text_version: i.textVersion } });
}

// ── Owner notification (outbox) ─────────────────────────────────────────

const NEXT_STEP_LABEL: Record<string, string> = {
  book: 'wants it fixed this month: offer a call',
  book_or_whatsapp: 'wants it fixed in 1–3 months: offer a call or WhatsApp',
  email: 'just exploring: email the result, no call push',
};

/** Emails the organization's active owners that a quiz lead arrived. The
 *  message names the business and the bottleneck only; contact details stay
 *  in ops. With OPS_FLAG_EMAIL off nothing is sent: the lead is in the
 *  inbox either way, and the skip is audited. */
export async function notifyOwnerOfQuizLead(db: Db, cfg: OpsConfig, providers: Providers, orgId: string, sessionId: string, correlationId: string): Promise<'sent' | 'skipped' | 'noop'> {
  const s = await one<{ id: string; segment: string; bottleneck: string; next_step: string; business_name: string; status: string }>(db,
    `select s.id, s.segment, s.bottleneck, s.next_step, l.business_name, l.status
       from ops.intake_sessions s join ops.leads l on l.id=s.lead_id where s.id=$1 and s.organization_id=$2`, [sessionId, orgId]);
  if (!s) return 'noop';
  const ctx = { principal: { kind: 'system' as const, organizationId: orgId, reason: 'intake.notify_owner' }, correlationId };
  if (!cfg.flags.email) {
    await audit(db, ctx, { action: 'intake.notify_owner', subjectType: 'intake_session', subjectId: s.id, outcome: 'denied', organizationId: orgId, metadata: { reason: 'email_off' } });
    return 'skipped';
  }
  const owners = await many<{ id: string; email: string }>(db, `select id, email from ops.memberships where organization_id=$1 and role='owner' and status='active' order by created_at`, [orgId]);
  const duplicate = s.status === 'duplicate' ? ' (matches an existing lead)' : '';
  for (const o of owners) {
    await providers.email.send({
      to: o.email,
      subject: `New quiz lead: ${s.business_name}`,
      text: [
        `${s.business_name} finished the quiz${duplicate}.`,
        `Bottleneck: ${s.bottleneck}.`,
        `Next step: ${NEXT_STEP_LABEL[s.next_step] ?? s.next_step}.`,
        '',
        `Open the lead inbox: ${cfg.publicOrigin}/app/outreach/leads`,
      ].join('\n'),
      idempotencyKey: `intake:${s.id}:notify:${o.id}`,
    });
  }
  await audit(db, ctx, { action: 'intake.notify_owner', subjectType: 'intake_session', subjectId: s.id, outcome: 'succeeded', organizationId: orgId, metadata: { recipients: owners.length } });
  return 'sent';
}
