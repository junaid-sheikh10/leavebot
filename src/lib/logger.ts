import pino from 'pino';

// Structured (JSON) logs: every line is an object that tools like Grafana Loki
// can filter by field, e.g. {"level":"error","requestId":"..."}.
export function createLogger(level: string) {
  return pino({
    level,
    // Safety net: never write these fields to the logs, even by accident.
    redact: ['req.headers.authorization', 'req.headers.cookie', '*.token', '*.password'],
  });
}

export type Logger = ReturnType<typeof createLogger>;
