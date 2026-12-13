import express, { type ErrorRequestHandler } from 'express';
import { pinoHttp } from 'pino-http';
import type { Logger } from './lib/logger';
import { requestId } from './middleware/requestId';
import { healthRouter, type ReadinessCheck } from './routes/health';

type AppDeps = {
  logger: Logger;
  readinessChecks?: ReadinessCheck[];
};

// Builds the app without starting it. Tests call createApp() and send requests
// to it in memory; only server.ts opens a real port.
export function createApp({ logger, readinessChecks = [] }: AppDeps) {
  const app = express();
  app.disable('x-powered-by'); // don't advertise the framework

  app.use(requestId);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => req.id, // reuse the ID from the requestId middleware
      // Log only what helps debugging. Full headers can hold tokens and personal data.
      serializers: {
        req: (req) => ({ id: req.id, method: req.method, url: req.url }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
    }),
  );
  app.use(express.json({ limit: '10kb' }));

  app.use(healthRouter(readinessChecks));

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  // Last resort: log the real error, but never send stack traces to the caller.
  const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
    req.log.error({ err }, 'unhandled error');
    res.status(500).json({ error: 'internal_error', requestId: req.id });
  };
  app.use(errorHandler);

  return app;
}
