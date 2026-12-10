import { loadOpsConfig, OpsConfigError, runManifest } from './config';
import { createDb, migrate, migrationStatus, rollbackTo } from './db';
import { buildProviders } from './providers';
import { calendarCredentials } from './scheduling';
import { buildOpsApp } from './app';
import { fixtureIdp, supabaseIdp } from './auth/idp';
import { startWorker } from './worker';
import { bootstrapOwner } from './team';
import { seedAcademy, seedDemo, seedFixtureUsers } from './seed';
import { blockOutboundFetch } from '../outbound';
import { auditRollback, authorizeRollback } from './rollback';

// Entry point for dist-server/ops.js:
//   node dist-server/ops.js serve            API + SPA (+ worker if OPS_EMBEDDED_WORKER)
//   node dist-server/ops.js worker           outbox worker only
//   node dist-server/ops.js migrate          apply pending migrations
//   node dist-server/ops.js migrate:status   list applied/pending/drift
//   node dist-server/ops.js rollback <id> --approval-ref <ref> --confirm <id>
//                                            roll back to (and keep) <id>; owner-approved only
//   node dist-server/ops.js bootstrap-owner <org-slug> "<Org name>" <email> [--username <name>]
//   node dist-server/ops.js seed-academy <org-slug>
//   node dist-server/ops.js seed-demo <org-slug>   (development/test only)
//   node dist-server/ops.js manifest         print the A01 run manifest

const log = (m: Record<string, unknown>) => console.log(JSON.stringify({ time: new Date().toISOString(), ...m }));

async function main() {
  let cfg;
  try {
    cfg = loadOpsConfig();
  } catch (err) {
    if (err instanceof OpsConfigError) {
      log({ level: 'error', msg: err.message });
      process.exit(1);
    }
    throw err;
  }
  const [cmd = 'serve', ...args] = process.argv.slice(2);
  if (cmd === 'manifest') {
    console.log(JSON.stringify(runManifest(cfg), null, 2));
    return;
  }
  // Fixture mode makes no provider calls; enforce it at the network layer
  // too, allowing only the database (not HTTP) and the IdP if configured.
  if (cfg.providerMode === 'fixture') {
    const allow = cfg.auth.mode === 'supabase' && cfg.auth.supabaseUrl ? [new URL(cfg.auth.supabaseUrl).origin] : [];
    blockOutboundFetch((host) => log({ level: 'error', msg: 'blocked outbound request (fixture providers)', host }), allow);
  }
  const db = createDb(cfg.databaseUrl);
  let keepOpen = false;
  try {
    switch (cmd) {
      case 'migrate':
        log({ msg: 'migrated', applied: await migrate(db) });
        return;
      case 'migrate:status':
        console.log(JSON.stringify(await migrationStatus(db), null, 2));
        return;
      case 'rollback': {
        const req = authorizeRollback(args, { environment: cfg.environment, approvalRefEnv: process.env.OPS_ROLLBACK_APPROVAL_REF ?? null });
        const meta = { target: req.target ?? 'none', approval_ref: req.approvalRef, environment: cfg.environment };
        await auditRollback(db, 'allowed', meta);
        try {
          const rolled = await rollbackTo(db, req.target);
          await auditRollback(db, 'succeeded', { ...meta, rolled });
          log({ msg: 'rolled back', migrations: rolled, approval_ref: req.approvalRef });
        } catch (err) {
          await auditRollback(db, 'error', { ...meta, error: (err as Error).message.slice(0, 300) });
          throw err;
        }
        return;
      }
      case 'bootstrap-owner': {
        const ui = args.indexOf('--username');
        const username = ui >= 0 ? args[ui + 1] : null;
        const [slug, name, email] = ui >= 0 ? [...args.slice(0, ui), ...args.slice(ui + 2)] : args;
        if (!slug || !name || !email || (ui >= 0 && !username)) throw new Error('usage: bootstrap-owner <org-slug> "<Org name>" <email> [--username <name>]');
        const r = await bootstrapOwner(db, cfg.publicOrigin, slug, name, email, 24, username ?? null);
        // Printed once to the operator's terminal; only its hash is stored.
        // No password is created here: the owner chooses it privately on the
        // setup page this link opens.
        console.log(`Owner account setup link (valid 24h, single use${username ? `, username ${username}` : ''}):\n${r.claimUrl}`);
        return;
      }
      case 'seed-academy':
        log({ msg: 'academy seeded', ...(await seedAcademy(db, args[0] ?? 'made-by-marq')) });
        return;
      case 'seed-demo':
        if (cfg.environment !== 'development' && cfg.environment !== 'test') throw new Error('seed-demo is for development/test only');
        log({ msg: 'demo seeded', ...(await seedDemo(db, args[0] ?? 'made-by-marq')) });
        return;
      case 'worker':
      case 'serve':
        break;
      default:
        throw new Error(`unknown command ${cmd}`);
    }
    const status = await migrationStatus(db);
    if (status.pending.length || status.drift.length) log({ level: 'error', msg: 'migrations not current — run `migrate` (readyz will report 503)', ...status });
    const providers = buildProviders(cfg, globalThis.fetch, calendarCredentials(db, cfg));
    const stopWorker = cmd === 'worker' || cfg.embeddedWorker ? startWorker(db, cfg, providers, log) : () => {};
    keepOpen = true;
    if (cmd === 'worker') {
      log({ msg: 'worker started', manifest: runManifest(cfg) });
      process.on('SIGTERM', () => { stopWorker(); void db.end().then(() => process.exit(0)); });
      return;
    }
    const idp = cfg.auth.mode === 'fixture' ? fixtureIdp(cfg.auth.fixtureSecret!) : supabaseIdp(cfg);
    if (cfg.auth.mode === 'fixture') {
      // Local development: a demo owner (owner@example.test / fixture-password, code from fixtureTotp).
      await seedFixtureUsers(db, idp as ReturnType<typeof fixtureIdp>, log);
    }
    const app = await buildOpsApp({ db, cfg, providers, idp, log });
    await app.listen({ port: cfg.port, host: cfg.host });
    log({ msg: 'ops listening', port: cfg.port, manifest: runManifest(cfg) });
    const shutdown = async () => {
      stopWorker();
      await app.close();
      await db.end();
      process.exit(0);
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
    return;
  } catch (err) {
    log({ level: 'error', msg: (err as Error).message });
    process.exitCode = 1;
    keepOpen = false;
  } finally {
    if (!keepOpen) await db.end();
  }
}

void main();
