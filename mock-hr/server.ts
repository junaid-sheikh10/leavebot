import pino from 'pino';
import { z } from 'zod';
import { createMockHrApp, DEFAULT_FAULTS, type HrData } from './app';
import rawData from './data.json';

// The mock is its own service with its own config, separate from LeaveBot's.
const ConfigSchema = z.object({
  MOCK_HR_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  MOCK_HR_TOKEN: z.string().min(8, 'must be at least 8 characters'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  // Drill switches at startup (all optional)
  MOCK_HR_DELAY_MS: z.coerce.number().int().min(0).default(DEFAULT_FAULTS.delayMs),
  MOCK_HR_FAIL_RATE: z.coerce.number().min(0).max(1).default(DEFAULT_FAULTS.failRate),
  MOCK_HR_FAIL_STATUS: z.coerce.number().int().min(400).max(599).default(DEFAULT_FAULTS.failStatus),
  MOCK_HR_RENAME_BALANCE_TO: z.string().min(1).optional(),
  MOCK_HR_PAGE_SIZE: z.coerce.number().int().min(1).default(DEFAULT_FAULTS.pageSize),
});

const result = ConfigSchema.safeParse(process.env);
if (!result.success) {
  const problems = result.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
  process.stderr.write(`Invalid mock HR configuration:\n${problems.join('\n')}\n`);
  process.exit(1);
}
const config = result.data;

const logger = pino({ level: config.LOG_LEVEL, base: { service: 'mock-hr' } });
const faults = {
  delayMs: config.MOCK_HR_DELAY_MS,
  failRate: config.MOCK_HR_FAIL_RATE,
  failStatus: config.MOCK_HR_FAIL_STATUS,
  renameBalanceTo: config.MOCK_HR_RENAME_BALANCE_TO ?? null,
  pageSize: config.MOCK_HR_PAGE_SIZE,
};

const app = createMockHrApp({
  token: config.MOCK_HR_TOKEN,
  logger,
  data: rawData as unknown as HrData,
  faults,
});

const server = app.listen(config.MOCK_HR_PORT, (err?: Error) => {
  if (err) {
    logger.fatal({ err }, 'could not start mock HR');
    process.exit(1);
  }
  logger.info({ port: config.MOCK_HR_PORT, faults }, 'mock HR started');
});

const shutdown = () => server.close(() => process.exit(0));
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
