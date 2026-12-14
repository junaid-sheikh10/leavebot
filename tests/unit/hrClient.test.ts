import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createMockHrApp, DEFAULT_FAULTS, type Faults, type HrData } from '../../mock-hr/app';
import rawData from '../../mock-hr/data.json';
import {
  createHrClient,
  HrAuthError,
  HrContractError,
  HrNotFoundError,
  HrUnavailableError,
  odataString,
  type HrClientOptions,
} from '../../src/services/hrClient';

// The real mock HR app runs inside the test on a random free port.
// A small wrapper in front of it counts calls and remembers request IDs.
const TOKEN = 'test-token-123';
const logger = pino({ level: 'silent' });
const faults: Faults = { ...DEFAULT_FAULTS };
let randomValues: number[] = []; // what the mock's "random" returns, in order
let calls = 0;
let seenRequestIds: string[] = [];
let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const mock = createMockHrApp({
    token: TOKEN,
    logger,
    data: rawData as unknown as HrData,
    faults,
    random: () => randomValues.shift() ?? 0.99,
  });
  const outer = express();
  outer.use((req, _res, next) => {
    if (req.path.startsWith('/odata')) {
      calls++;
      seenRequestIds.push(String(req.headers['x-request-id']));
    }
    next();
  });
  outer.use(mock);
  server = outer.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}/odata/v2`;
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
  Object.assign(faults, DEFAULT_FAULTS);
  randomValues = [];
  calls = 0;
  seenRequestIds = [];
});

function client(overrides: Partial<HrClientOptions> = {}) {
  return createHrClient({
    baseUrl,
    token: TOKEN,
    timeoutMs: 1000,
    retries: 2,
    retryBaseDelayMs: 1, // keep tests fast
    logger,
    ...overrides,
  });
}

describe('odataString', () => {
  it("doubles quotes so a value can't break out of the string", () => {
    expect(odataString('E1001')).toBe("'E1001'");
    expect(odataString("x' or userId ne 'x")).toBe("'x'' or userId ne ''x'");
  });
});

describe('hrClient: happy path', () => {
  it('gets country and balances for an employee', async () => {
    const facts = await client().getLeaveFacts('E1001');
    expect(facts).toEqual({
      employee: { userId: 'E1001', country: 'DE' },
      balances: [
        { userId: 'E1001', timeAccountType: 'VACATION', balance: 8, unit: 'DAYS' },
        { userId: 'E1001', timeAccountType: 'SICK', balance: 10, unit: 'DAYS' },
      ],
    });
  });

  it('returns an empty list for an employee with no balances', async () => {
    const facts = await client().getLeaveFacts('E1012');
    expect(facts.balances).toEqual([]);
  });

  it('sends the request ID to HR on every call', async () => {
    await client().getLeaveFacts('E1001', { requestId: 'req-42' });
    expect(seenRequestIds).toEqual(['req-42', 'req-42']);
  });

  it('follows __next until every page is read', async () => {
    faults.pageSize = 1; // one row per page
    const balances = await client().getBalances('E1001');
    expect(balances.map((b) => b.timeAccountType)).toEqual(['VACATION', 'SICK']);
    expect(calls).toBe(2);
  });
});

describe('hrClient: errors', () => {
  it('says "not found" for an unknown employee', async () => {
    await expect(client().getEmployee('E9999')).rejects.toBeInstanceOf(HrNotFoundError);
  });

  it('is not fooled by a quote-injection attempt', async () => {
    await expect(client().getEmployee("E1001' or userId ne '")).rejects.toBeInstanceOf(
      HrNotFoundError,
    );
  });

  it('does not retry a wrong token', async () => {
    await expect(client({ token: 'wrong-token' }).getEmployee('E1001')).rejects.toBeInstanceOf(
      HrAuthError,
    );
    expect(calls).toBe(1);
  });

  it('retries a temporary failure and then succeeds', async () => {
    faults.failRate = 0.5;
    randomValues = [0.1]; // first call fails (0.1 < 0.5), later calls pass
    const employee = await client().getEmployee('E1001');
    expect(employee.country).toBe('DE');
    expect(calls).toBe(2);
  });

  it('gives up after the retries when HR keeps failing', async () => {
    faults.failRate = 1;
    await expect(client().getEmployee('E1001')).rejects.toBeInstanceOf(HrUnavailableError);
    expect(calls).toBe(3); // 1 attempt + 2 retries
  });

  it('times out a slow HR instead of waiting forever', async () => {
    faults.delayMs = 300;
    const started = Date.now();
    await expect(client({ timeoutMs: 50, retries: 0 }).getEmployee('E1001')).rejects.toThrow(
      /did not answer within 50 ms/,
    );
    expect(Date.now() - started).toBeLessThan(250);
  });

  it('reports a renamed field as a contract error, naming the field', async () => {
    faults.renameBalanceTo = 'balanceAmount';
    const error = await client()
      .getBalances('E1001')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HrContractError);
    expect((error as Error).message).toMatch(/balance/);
  });

  it('says "unavailable" when nothing is listening', async () => {
    const nowhere = client({ baseUrl: 'http://localhost:1/odata/v2', retries: 0 });
    await expect(nowhere.getEmployee('E1001')).rejects.toThrow(/Could not connect/);
  });
});

describe('hrClient: __next safety', () => {
  it('refuses to send the token to another server', async () => {
    const evil = express();
    evil.get('/odata/v2/User', (_req, res) => {
      res.json({ d: { results: [], __next: 'http://attacker.example/steal' } });
    });
    const evilServer = evil.listen(0);
    await new Promise((resolve) => evilServer.once('listening', resolve));
    const port = (evilServer.address() as AddressInfo).port;
    try {
      await expect(
        client({ baseUrl: `http://localhost:${port}/odata/v2` }).getEmployee('E1001'),
      ).rejects.toThrow(/another server/);
    } finally {
      evilServer.close();
    }
  });
});

describe('hrClient: ping', () => {
  it('passes when HR is up and fails when it is down, without retrying', async () => {
    await expect(client().ping()).resolves.toBeUndefined();
    faults.failRate = 1;
    calls = 0;
    await expect(client().ping()).rejects.toBeInstanceOf(HrUnavailableError);
    expect(calls).toBe(1);
  });
});
