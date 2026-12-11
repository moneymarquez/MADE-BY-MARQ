import { hostname } from 'node:os';
import type { Db } from './db';
import type { OpsConfig } from './config';
import type { Providers } from './providers';
import { runOnce } from './outbox';
import { handlers } from './jobs';
import { enqueuePeriodic } from './scheduling';
import { enqueueReconciliation } from './reconciliation';
import { enqueueGrowthChecks } from './growth';
import { purgeExpired } from './voice-delegation';
import { runScheduledMarketingMonitor } from './studio-tools/marketing/performance';

const PERIODIC_MS = 10 * 60_000;

// Durable worker loop. Safe to run as several processes: leases use
// FOR UPDATE SKIP LOCKED and expire, so a crashed worker's job is picked
// up again after its lease. Stops cleanly on SIGTERM.

export function startWorker(db: Db, cfg: OpsConfig, providers: Providers, log: (m: Record<string, unknown>) => void, intervalMs = 2000) {
  const owner = `${hostname()}:${process.pid}`;
  const h = handlers(cfg, providers);
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let lastPeriodic = 0;
  const tick = async () => {
    if (stopped) return;
    try {
      // Calendar upkeep (holds, watch channels, daily reconcile). Hourly and
      // daily dedupe keys keep several workers from doubling it.
      if (Date.now() - lastPeriodic >= PERIODIC_MS) {
        lastPeriodic = Date.now();
        await enqueuePeriodic(db);
        // Daily Stripe ↔ ledger reconciliation, only with OPS_FLAG_RECONCILIATION.
        await enqueueReconciliation(db, cfg);
        await enqueueGrowthChecks(db); // Growth Manager checks (deterministic)
        // Voice notes past their retention period: audio deleted, transcript kept.
        await purgeExpired(db, providers, new Date());
        // Marketing underperformance rules (drafts and attention items only).
        await runScheduledMarketingMonitor(db, cfg, new Date());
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
