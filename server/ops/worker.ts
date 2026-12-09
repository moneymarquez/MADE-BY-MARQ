import { hostname } from 'node:os';
import type { Db } from './db';
import type { OpsConfig } from './config';
import type { Providers } from './providers';
import { runOnce } from './outbox';
import { handlers } from './jobs';

// Durable worker loop. Safe to run as several processes: leases use
// FOR UPDATE SKIP LOCKED and expire, so a crashed worker's job is picked
// up again after its lease. Stops cleanly on SIGTERM.

export function startWorker(db: Db, cfg: OpsConfig, providers: Providers, log: (m: Record<string, unknown>) => void, intervalMs = 2000) {
  const owner = `${hostname()}:${process.pid}`;
  const h = handlers(cfg, providers);
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const tick = async () => {
    if (stopped) return;
    try {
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
