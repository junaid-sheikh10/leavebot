// Integration tests: LeaveBot's real HR client against the real mock HR *container*,
// over a real network. Start it first:   docker compose up -d --build --wait
//
// Unit tests (tests/unit) fake or embed their dependencies: fast, run anywhere.
// These check the parts unit tests can't: the Docker image builds and starts, the
// config inside the container is right, and the two services really talk over HTTP.
import pino from 'pino';
import request from 'supertest';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';
import {
  createHrClient,
  HrAuthError,
  HrContractError,
  HrNotFoundError,
  HrUnavailableError,
  type HrClientOptions,
} from '../../src/services/hrClient';

const HR_URL = process.env.HR_BASE_URL ?? 'http://localhost:4000/odata/v2';
const TOKEN = process.env.HR_TOKEN ?? 'dev-token-change-me';
const ADMIN_URL = new URL('/__admin/faults', HR_URL).toString();
const logger = pino({ level: 'silent' });

function client(overrides: Partial<HrClientOptions> = {}) {
  return createHrClient({
    baseUrl: HR_URL,
    token: TOKEN,
    timeoutMs: 2000,
    retries: 2,
    retryBaseDelayMs: 10,
    logger,
    ...overrides,
  });
}

// Flip the container's drill switches through its admin API.
async function setFaults(faults: Record<string, unknown> | null) {
  const res = await fetch(ADMIN_URL, {
    method: faults ? 'PUT' : 'DELETE',
    headers: { Authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: faults ? JSON.stringify(faults) : undefined,
  });
  if (!res.ok) throw new Error(`Could not change faults: ${res.status}`);
}

beforeAll(async () => {
  try {
    await client({ retries: 0 }).ping();
  } catch (err) {
    throw new Error(
      `Mock HR is not reachable at ${HR_URL}. Start it with: docker compose up -d --build --wait`,
      { cause: err },
    );
  }
  await setFaults(null);
});

// Faults live in the container and are shared by every test: always reset them.
afterEach(() => setFaults(null));

describe('HR client against the mock HR container', () => {
  it('gets the facts for a real employee', async () => {
    const facts = await client().getLeaveFacts('E1001', { requestId: 'it-facts' });
    expect(facts.employee).toEqual({ userId: 'E1001', country: 'DE' });
    expect(facts.balances).toContainEqual({
      userId: 'E1001',
      timeAccountType: 'VACATION',
      balance: 8,
      unit: 'DAYS',
    });
  });

  it('reads every page when the container pages aggressively', async () => {
    await setFaults({ pageSize: 1 });
    const balances = await client().getBalances('E1003');
    expect(balances.map((b) => b.timeAccountType)).toEqual(['VACATION', 'SICK']);
  });

  it('reports an unknown employee as not found', async () => {
    await expect(client().getEmployee('E9999')).rejects.toBeInstanceOf(HrNotFoundError);
  });

  it('reports a wrong token as an auth error', async () => {
    await expect(client({ token: 'wrong-token-123' }).getEmployee('E1001')).rejects.toBeInstanceOf(
      HrAuthError,
    );
  });

  it('gives up with "unavailable" when the container keeps failing', async () => {
    await setFaults({ failRate: 1, failStatus: 503 });
    await expect(client().getEmployee('E1001')).rejects.toBeInstanceOf(HrUnavailableError);
  });

  it('times out when the container is slow', async () => {
    await setFaults({ delayMs: 1500 });
    await expect(client({ timeoutMs: 300, retries: 0 }).getEmployee('E1001')).rejects.toThrow(
      /did not answer within 300 ms/,
    );
  });

  it('catches a renamed field as a contract error', async () => {
    await setFaults({ renameBalanceTo: 'balanceAmount' });
    await expect(client().getBalances('E1001')).rejects.toBeInstanceOf(HrContractError);
  });
});

describe('LeaveBot /ready against the mock HR container', () => {
  const app = () =>
    createApp({
      logger,
      readinessChecks: [{ name: 'hr', check: () => client().ping() }],
    });

  it('is ready when HR answers', async () => {
    const res = await request(app()).get('/ready');
    expect(res.status).toBe(200);
    expect(res.body.checks).toEqual({ hr: 'ok' });
  });

  it('is not ready when HR fails', async () => {
    await setFaults({ failRate: 1 });
    const res = await request(app()).get('/ready');
    expect(res.status).toBe(503);
    expect(res.body.checks).toEqual({ hr: 'failing' });
  });
});
