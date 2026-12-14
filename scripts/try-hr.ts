// Try the HR client by hand:  npm run hr:try -- E1001
// Uses the same config (.env) as the app. Logs go to stderr, the result to stdout.
import pino from 'pino';
import { loadConfig } from '../src/config';
import { createHrClient, HrError } from '../src/services/hrClient';

async function main() {
  const config = loadConfig();
  const logger = pino({ level: 'debug' }, pino.destination(2)); // show every HR call
  const hr = createHrClient({
    baseUrl: config.HR_BASE_URL,
    token: config.HR_TOKEN,
    timeoutMs: config.HR_TIMEOUT_MS,
    retries: config.HR_RETRIES,
    logger,
  });

  const userId = process.argv[2] ?? 'E1001';
  const requestId = `try-${Date.now()}`;
  const started = Date.now();
  try {
    const facts = await hr.getLeaveFacts(userId, { requestId });
    process.stdout.write(`${JSON.stringify(facts, null, 2)}\n`);
  } catch (err) {
    const kind = err instanceof HrError ? err.name : 'UnexpectedError';
    process.stdout.write(`${kind}: ${(err as Error).message}\n`);
    process.exitCode = 1;
  }
  process.stdout.write(`(request ID ${requestId}, took ${Date.now() - started} ms)\n`);
}

void main();
