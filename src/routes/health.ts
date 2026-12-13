import { Router } from 'express';

// A readiness check answers "can I reach this dependency right now?".
// Stage 3 adds the HR service, Stage 5 adds Postgres.
export type ReadinessCheck = {
  name: string;
  check: () => Promise<void>; // resolves if healthy, throws if not
};

export function healthRouter(checks: ReadinessCheck[] = []) {
  const router = Router();

  // Liveness: is the process running? Never checks dependencies, so a slow
  // database never makes the orchestrator restart a healthy process.
  router.get('/health', (_req, res) => {
    res.json({ status: 'healthy' });
  });

  // Readiness: should traffic be sent here? 503 tells a load balancer "not yet".
  router.get('/ready', async (_req, res) => {
    const results = await Promise.all(
      checks.map(async ({ name, check }) => {
        try {
          await check();
          return [name, 'ok'] as const;
        } catch {
          return [name, 'failing'] as const;
        }
      }),
    );
    const allOk = results.every(([, status]) => status === 'ok');
    res.status(allOk ? 200 : 503).json({
      status: allOk ? 'ready' : 'not_ready',
      checks: Object.fromEntries(results),
    });
  });

  return router;
}
