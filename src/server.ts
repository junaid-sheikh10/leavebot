import { createApp } from './app';
import { ConfigError, loadConfig } from './config';
import { createLogger } from './lib/logger';
import { createHrClient } from './services/hrClient';

function main() {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      // The logger isn't set up yet, so write straight to stderr.
      process.stderr.write(`${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }

  const logger = createLogger(config.LOG_LEVEL);
  const hr = createHrClient({
    baseUrl: config.HR_BASE_URL,
    token: config.HR_TOKEN,
    timeoutMs: config.HR_TIMEOUT_MS,
    retries: config.HR_RETRIES,
    logger,
  });
  const app = createApp({
    logger,
    readinessChecks: [{ name: 'hr', check: () => hr.ping() }],
  });

  // In Express 5 this callback also runs when listening fails (e.g. the port is
  // already in use), with the error as its argument. Check it before saying "started".
  const server = app.listen(config.PORT, (err?: Error) => {
    if (err) {
      logger.fatal({ err, port: config.PORT }, 'could not start server');
      process.exit(1);
    }
    logger.info({ port: config.PORT, env: config.NODE_ENV }, 'server started');
  });

  // Graceful shutdown: Docker and other hosts send SIGTERM before stopping a
  // container. Finish in-flight requests instead of cutting them off.
  const shutdown = (signal: string) => {
    logger.info({ signal }, 'shutting down');
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref(); // give up after 10 s
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main();
