import type { Db } from './db';
import { one } from './db';
import type { OpsConfig } from './config';
import type { Providers } from './providers';
import { ProviderError } from './providers';
import type { Ctx } from './context';
import { PermanentJobError, type JobHandler, type OutboxJob } from './outbox';
import { executeDelivery, markDeliveryFailed } from './deliveries';
import { executeReserve, markReserveFailed } from './appointments';
import { alertBusyDay } from './busyday';
import { executeAgreementSend, executeCheckout } from './commercial';
import { ensureWatch, maintain, pollConference, reconcileUpcoming, syncConnection } from './scheduling';
import { notifyOwnerOfQuizLead } from './intake';
import { PRACTICE_REASON, auditPracticeRefusal, practiceJob } from './practice';
import { reconcileJob } from './reconciliation';
import { afterBooking, autoStart, giveUp, notifyOwner, onInbound, onTimer } from './qualification';
import { executeReminder, REMINDER_JOB } from './reminders';
import { runStep as lieRunStep } from './lie-discovery';
import { runPull as lieRunPull } from './lie-pulls';
import { autoApprove, autopilotTick } from './lie-autopilot';
import { runGrowthChecks, CADENCES, type Cadence } from './growth';
import { dispatch as geDispatch, runJob as geRunJob } from './growth-engine/pipeline';
import { orchestrate as geOrchestrate } from './growth-engine/orchestrator';
import './growth-engine/channels';

// Outbox job handlers. Each handler is idempotent: it re-reads state, does
// nothing if the effect already happened, and passes a stable idempotency
// key to the provider so a retried or resumed job cannot double-send,
// double-book or double-charge.

export function systemCtx(db: Db, cfg: OpsConfig, providers: Providers, job: OutboxJob): Ctx {
  return { db, cfg, providers, correlationId: job.correlation_id, now: () => new Date(), principal: { kind: 'system', organizationId: job.organization_id, reason: job.kind } };
}

const lastAttempt = (job: OutboxJob) => job.attempts >= job.max_attempts;

export function handlers(cfg: OpsConfig, providers: Providers): Record<string, JobHandler> {
  const wrapProvider = async (job: OutboxJob, fn: () => Promise<void>, onFinalFailure?: (err: unknown) => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      if (err instanceof ProviderError && !err.retryable) {
        await onFinalFailure?.(err);
        throw new PermanentJobError(err.message);
      }
      if (lastAttempt(job) || err instanceof PermanentJobError) await onFinalFailure?.(err);
      throw err;
    }
  };
  const all: Record<string, JobHandler> = {
    // Growth Manager scheduled checks (deterministic, no model call).
    'growth.check': async (job, { db }) => { const c = String(job.payload.cadence) as Cadence; if (CADENCES.includes(c)) await runGrowthChecks(db, job.organization_id, c, String(job.payload.period)); },
    // LIE discovery: one bounded page of a run; the next step is enqueued
    // in the same transaction that advances the cursor.
    'lie.run_step': async (job, { db }) => {
      await lieRunStep(systemCtx(db, cfg, providers, job), String(job.payload.runId));
    },
    // Growth engine: one bounded job, one authorized dispatch, the hourly orchestrator.
    'ge.job': async (job, { db }) => { await geRunJob(systemCtx(db, cfg, providers, job), String(job.payload.jobId)); },
    'ge.dispatch': async (job, { db }) => { await geDispatch(systemCtx(db, cfg, providers, job), String(job.payload.actionId)); },
    'ge.orchestrate': async (job, { db }) => { await geOrchestrate(systemCtx(db, cfg, providers, job), job.organization_id, new Date(String(job.payload.at))); },
    // Lead autopilot: the daily refill check for one saved search.
    'lie.autopilot': async (job, { db }) => {
      await autopilotTick(systemCtx(db, cfg, providers, job), String(job.payload.campaignId), String(job.payload.day));
    },
    // Lead autopilot: approve new leads at or above the search's minimum score.
    'lie.autopilot_approve': async (job, { db }) => {
      await autoApprove(systemCtx(db, cfg, providers, job), String(job.payload.campaignId));
    },
    // #75/#76: pull a fresh extract (OSM or the maps scraper worker).
    'lie.extract_pull': async (job, { db }) => {
      await lieRunPull(systemCtx(db, cfg, providers, job), String(job.payload.pullId), Number(job.payload.poll ?? 0), lastAttempt(job));
    },
    'delivery.send': async (job, { db }) => {
      const ctx = systemCtx(db, cfg, providers, job);
      const id = String(job.payload.deliveryId);
      await wrapProvider(job, async () => {
        await executeDelivery(ctx, id);
      }, (err) => markDeliveryFailed(db, id, (err as Error).message));
    },
    'calendar.reserve': async (job, { db }) => {
      const ctx = systemCtx(db, cfg, providers, job);
      const id = String(job.payload.appointmentId);
      await wrapProvider(job, () => executeReserve(ctx, id), (err) => markReserveFailed(ctx, id, err));
    },
    'calendar.cancel': async (job) => {
      const organizer = typeof job.payload.organizer === 'string' ? job.payload.organizer : undefined;
      await wrapProvider(job, () => providers.calendar.cancel(String(job.payload.externalId), organizer));
    },
    'calendar.meet_poll': async (job, { db }) => {
      await wrapProvider(job, () => pollConference(systemCtx(db, cfg, providers, job), String(job.payload.appointmentId), lastAttempt(job)));
    },
    'calendar.watch': async (job, { db }) => {
      await wrapProvider(job, async () => { await ensureWatch(systemCtx(db, cfg, providers, job), String(job.payload.connectionId)); });
    },
    'calendar.sync': async (job, { db }) => {
      await wrapProvider(job, async () => { await syncConnection(systemCtx(db, cfg, providers, job), String(job.payload.connectionId)); });
    },
    'calendar.maintain': async (job, { db }) => {
      await maintain(systemCtx(db, cfg, providers, job), job.organization_id);
    },
    'calendar.reconcile': async (job, { db }) => {
      await wrapProvider(job, async () => { await reconcileUpcoming(systemCtx(db, cfg, providers, job), job.organization_id); });
    },
    'scheduling.busy_day': async (job, { db }) => {
      await wrapProvider(job, async () => {
        await alertBusyDay(systemCtx(db, cfg, providers, job), job.organization_id, String(job.payload.organizer), String(job.payload.day));
      });
    },
    [REMINDER_JOB]: async (job, { db }) => {
      await executeReminder(systemCtx(db, cfg, providers, job), job);
    },
    'agreement.send': async (job, { db }) => {
      await wrapProvider(job, () => executeAgreementSend(systemCtx(db, cfg, providers, job), String(job.payload.agreementId)));
    },
    'agreement.cancel': async (job) => {
      await wrapProvider(job, () => providers.esign.cancel(String(job.payload.externalId)));
    },
    'billing.checkout': async (job, { db }) => {
      await wrapProvider(job, () => executeCheckout(systemCtx(db, cfg, providers, job), String(job.payload.installmentId)));
    },
    // Queued only while OPS_FLAG_RECONCILIATION is on (reconciliation.ts).
    // Read-only at Stripe.
    'billing.reconcile': async (job, { db }) => {
      await wrapProvider(job, () => reconcileJob(systemCtx(db, cfg, providers, job), job.organization_id));
    },
    'intake.notify_owner': async (job, { db }) => {
      await wrapProvider(job, async () => {
        await notifyOwnerOfQuizLead(db, cfg, providers, job.organization_id, String(job.payload.sessionId), job.correlation_id);
      });
    },
    // Lead qualification (DEV-054). Replies and timers re-read the
    // conversation and act only if it is still where the job expects.
    'qualification.start': async (job, { db }) => {
      await autoStart(systemCtx(db, cfg, providers, job), job.organization_id, String(job.payload.leadId));
    },
    'qualification.inbound': async (job, { db }) => {
      const ctx = systemCtx(db, cfg, providers, job);
      try {
        await onInbound(ctx, job.organization_id, String(job.payload.threadId), String(job.payload.inboundId));
      } catch (err) {
        if (lastAttempt(job)) await giveUp(ctx, null, String(job.payload.threadId), (err as Error).message);
        throw err;
      }
    },
    'qualification.timer': async (job, { db }) => {
      const step = job.payload.step === 'stall' ? 'stall' : 'nudge';
      const ctx = systemCtx(db, cfg, providers, job);
      try {
        await onTimer(ctx, String(job.payload.qualificationId), Number(job.payload.version), step);
      } catch (err) {
        if (lastAttempt(job)) await giveUp(ctx, String(job.payload.qualificationId), null, (err as Error).message);
        throw err;
      }
    },
    'qualification.after_booking': async (job, { db }) => {
      const ctx = systemCtx(db, cfg, providers, job);
      const r = await afterBooking(ctx, String(job.payload.qualificationId), true).catch(async (err) => {
        if (lastAttempt(job)) await giveUp(ctx, String(job.payload.qualificationId), null, (err as Error).message);
        throw err;
      });
      if (r === 'waiting') {
        if (lastAttempt(job)) return giveUp(ctx, String(job.payload.qualificationId), null, 'the calendar has not confirmed the booking');
        throw new Error('waiting for the calendar to confirm the booking');
      }
    },
    'qualification.notify_owner': async (job, { db }) => {
      await wrapProvider(job, async () => {
        await notifyOwner(db, cfg, providers, job.organization_id, String(job.payload.qualificationId), job.payload.reason === 'handoff' ? 'handoff' : 'needs_owner', job.correlation_id);
      });
    },
    'questionnaire.analyze': async (job, { db }) => {
      const id = String(job.payload.submissionId);
      const s = await one<{ answers: Record<string, string>; analysis_status: string }>(db, `select answers, analysis_status from ops.questionnaire_submissions where id=$1`, [id]);
      if (!s || s.analysis_status !== 'pending') return;
      try {
        const a = await providers.analyzer.analyze(s.answers);
        await db.query(`update ops.questionnaire_submissions set analysis_status='done', analysis=$2 where id=$1 and analysis_status='pending'`, [id, JSON.stringify(a)]);
      } catch (err) {
        // Honest fallback: after the last attempt the submission is marked
        // "analysis unavailable" — the answers themselves are already saved.
        if (lastAttempt(job)) {
          await db.query(`update ops.questionnaire_submissions set analysis_status='unavailable' where id=$1 and analysis_status='pending'`, [id]);
          return;
        }
        throw err;
      }
    },
  };
  // Practice environment (D-30): before ANY handler reaches a provider, a
  // job whose subject belongs to a practice (is_demo) client is refused for
  // good (dead-lettered with the reason) and audited. Nothing is sent,
  // charged, signed, booked or spent for a practice client.
  return Object.fromEntries(Object.entries(all).map(([kind, run]) => [kind, async (job: OutboxJob, helpers: { db: Db; owner: string }) => {
    const p = await practiceJob(helpers.db, job.payload ?? {});
    if (p) {
      if (kind === 'delivery.send' && typeof job.payload.deliveryId === 'string') await markDeliveryFailed(helpers.db, job.payload.deliveryId, PRACTICE_REASON);
      await auditPracticeRefusal(helpers.db, systemCtx(helpers.db, cfg, providers, job), { organizationId: job.organization_id, action: 'practice.job_refused', subjectType: 'outbox_job', subjectId: job.id, clientId: p.clientId, detail: { kind, via: p.key } });
      throw new PermanentJobError(PRACTICE_REASON);
    }
    return run(job, helpers);
  }]));
}
