import { hostname } from 'node:os';
import type { Db } from './db';
import type { OpsConfig } from './config';
import type { Providers } from './providers';
import { runOnce } from './outbox';
import { handlers } from './jobs';
import { enqueuePeriodic } from './scheduling';
import { enqueueReconciliation } from './reconciliation';
import { enqueueGrowthChecks } from './growth';
import { enqueueAutopilot } from './lie-autopilot';
import { enqueueOrchestrator } from './growth-engine/orchestrator';
import { purgeExpired } from './voice-delegation';
import { runScheduledMarketingMonitor } from './studio-tools/marketing/performance';
import { runScheduledSeoMonitors } from './studio-tools/seo/monitors';
import { purgeExpiredReceptionistTranscripts } from './studio-tools/automation/service';

const PERIODIC_MS = 10 * 60_000;

type Log = (m: Record<string, unknown>) => void;
export interface PeriodicJob { name: string; run: (now: Date) => Promise<unknown> }

/** The jobs the worker runs every PERIODIC_MS, in order. Each is safe to run
 *  from several workers at once (dedupe keys, row locks or advisory locks). */
export function periodicJobs(db: Db, cfg: OpsConfig, providers: Providers): PeriodicJob[] {
  return [
    // Calendar upkeep (holds, watch channels, daily reconcile). Hourly and
    // daily dedupe keys keep several workers from doubling it.
    { name: 'calendar.periodic', run: () => enqueuePeriodic(db) },
    // Daily Stripe ↔ ledger reconciliation, only with OPS_FLAG_RECONCILIATION.
    { name: 'billing.reconciliation', run: () => enqueueReconciliation(db, cfg) },
    { name: 'growth.checks', run: () => enqueueGrowthChecks(db) }, // Growth Manager checks (deterministic)
    // Lead autopilot: one refill check a day for each search that has it on.
    { name: 'lie.autopilot', run: (now) => enqueueAutopilot(db, now) },
    // Growth Orchestrator: hourly, only for organizations whose owner switched autorun on.
    { name: 'growth.orchestrate', run: (now) => enqueueOrchestrator(db, now) },
    // Voice notes past their retention period: audio deleted, transcript kept.
    { name: 'voice.retention', run: (now) => purgeExpired(db, providers, now) },
    // Marketing underperformance rules (drafts and attention items only).
    { name: 'marketing.monitor', run: (now) => runScheduledMarketingMonitor(db, cfg, now) },
    // Due SEO monitors (fixture for test hosts; live PageSpeed only with its flag and key).
    { name: 'seo.monitors', run: (now) => runScheduledSeoMonitors(db, cfg, providers, now) },
    // Receptionist test transcripts past their retention days.
    { name: 'receptionist.retention', run: (now) => purgeExpiredReceptionistTranscripts(db, now) },
  ];
}

/** Runs every periodic job; one job throwing is logged (job name and error
 *  message only, no data) and the others still run. Returns the names of
 *  the jobs that failed. */
export async function runPeriodicJobs(jobs: PeriodicJob[], now: Date, log: Log) {
  const failed: string[] = [];
  for (const j of jobs) {
    try {
      const r = await j.run(now);
      // Per-organization failures inside the SEO job are reported, not thrown.
      const errs = (r as { errors?: { organizationId: string; error: string }[] } | undefined)?.errors;
      if (Array.isArray(errs)) for (const e of errs) log({ level: 'error', msg: 'periodic job failed for an organization', job: j.name, organizationId: e.organizationId, error: e.error });
    } catch (err) {
      failed.push(j.name);
      log({ level: 'error', msg: 'periodic job failed', job: j.name, error: (err as Error).message });
    }
  }
  return { failed };
}

// Durable worker loop. Safe to run as several processes: leases use
// FOR UPDATE SKIP LOCKED and expire, so a crashed worker's job is picked
// up again after its lease. Stops cleanly on SIGTERM.

export function startWorker(db: Db, cfg: OpsConfig, providers: Providers, log: Log, intervalMs = 2000) {
  const owner = `${hostname()}:${process.pid}`;
  const h = handlers(cfg, providers);
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let lastPeriodic = 0;
  const tick = async () => {
    if (stopped) return;
    try {
      // Periodic jobs (see periodicJobs); each one's failure is contained.
      if (Date.now() - lastPeriodic >= PERIODIC_MS) {
        lastPeriodic = Date.now();
        await runPeriodicJobs(periodicJobs(db, cfg, providers), new Date(), log);
      }
      const r = await runOnce(db, h, owner, 10);
      if (r.done || r.retried || r.dead) log({ level: 'info', msg: 'outbox', ...r });
    } catch (err) {
      log({ level: 'error', msg: 'worker tick failed', error: (err as Error).message });
    }
    if (!stopped) timer = setTimeout(tick, intervalMs);
  };
  timer = setTimeout(tick, 100);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
