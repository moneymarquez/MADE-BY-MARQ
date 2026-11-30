import { ConfigError, loadConfig } from './config';
import { createApp, jsonLogger } from './app';

// Production entry point (dist-server/server.js in the Docker image).

async function main(): Promise<void> {
  let cfg;
  try {
    cfg = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      // Name the missing settings, never their values.
      jsonLogger.error({ msg: err.message });
      process.exit(1);
    }
    throw err;
  }

  const server = await createApp(cfg);

  server.listen(cfg.port, cfg.host, () => {
    jsonLogger.info({
      msg: 'listening',
      host: cfg.host,
      port: cfg.port,
      staticDir: cfg.staticDir,
      version: process.env.APP_VERSION ?? 'dev',
      ai_diagnosis: Boolean(cfg.env.ANTHROPIC_API_KEY),
      email: Boolean(cfg.env.RESEND_API_KEY && cfg.env.RESEND_FROM_EMAIL),
    });
  });

  // Dokploy stops the old container with SIGTERM during a deploy. Stop
  // accepting connections, let in-flight requests (an audit submit waiting
  // on Claude, say) finish, then exit. Force-exit if that takes too long.
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    jsonLogger.info({ msg: 'shutting down', signal });
    server.close(() => process.exit(0));
    server.closeIdleConnections();
    setTimeout(() => {
      jsonLogger.error({ msg: 'forced exit after shutdown timeout' });
      process.exit(1);
    }, 25_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  process.on('unhandledRejection', (reason) => {
    jsonLogger.error({ msg: 'unhandled rejection', error: reason instanceof Error ? reason.stack : String(reason) });
  });
}

void main();
