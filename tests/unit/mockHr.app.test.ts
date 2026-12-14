import pino from 'pino';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createMockHrApp, DEFAULT_FAULTS, type Faults, type HrData } from '../../mock-hr/app';

const TOKEN = 'test-token-123';
const logger = pino({ level: 'silent' });

const data: HrData = {
  User: [
    { userId: 'E1', country: 'DE' },
    { userId: 'E2', country: 'GB' },
    { userId: 'E3', country: 'DE' },
  ],
  EmpTimeAccountBalance: [
    { userId: 'E1', timeAccountType: 'VACATION', balance: 8, unit: 'DAYS' },
    { userId: 'E1', timeAccountType: 'SICK', balance: 10, unit: 'DAYS' },
  ],
};

function makeApp(faults: Partial<Faults> = {}, random = () => 0.5) {
  return createMockHrApp({
    token: TOKEN,
    logger,
    data,
    faults: { ...DEFAULT_FAULTS, ...faults },
    random,
  });
}

const auth = { Authorization: `Bearer ${TOKEN}` };

describe('mock HR: auth', () => {
  it('lets /health through without a token', async () => {
    await request(makeApp()).get('/health').expect(200);
  });

  it('rejects OData calls without the right token, in OData error format', async () => {
    const res = await request(makeApp()).get('/odata/v2/User').set('Authorization', 'Bearer wrong');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });
});

describe('mock HR: queries', () => {
  it('filters and selects, wrapped in d.results', async () => {
    const res = await request(makeApp())
      .get('/odata/v2/EmpTimeAccountBalance')
      .query({ $filter: "userId eq 'E1' and timeAccountType eq 'VACATION'", $select: 'balance' })
      .set(auth);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ d: { results: [{ balance: 8 }] } });
  });

  it('returns 400 for an unknown field', async () => {
    const res = await request(makeApp())
      .get('/odata/v2/User')
      .query({ $select: 'salary' })
      .set(auth);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_PROPERTY');
  });

  it('returns 404 for an unknown entity set', async () => {
    await request(makeApp()).get('/odata/v2/Payroll').set(auth).expect(404);
  });

  it('passes the caller request ID through', async () => {
    const res = await request(makeApp())
      .get('/odata/v2/User')
      .set(auth)
      .set('x-request-id', 'trace-me');
    expect(res.headers['x-request-id']).toBe('trace-me');
  });
});

describe('mock HR: paging', () => {
  it('returns a __next link when rows do not fit on one page, and follows it', async () => {
    const app = makeApp({ pageSize: 2 });
    const first = await request(app).get('/odata/v2/User').set(auth);
    expect(first.body.d.results.map((r: { userId: string }) => r.userId)).toEqual(['E1', 'E2']);
    expect(first.body.d.__next).toContain('%24skiptoken=2');

    const nextPath = new URL(first.body.d.__next).pathname + new URL(first.body.d.__next).search;
    const second = await request(app).get(nextPath).set(auth);
    expect(second.body.d.results.map((r: { userId: string }) => r.userId)).toEqual(['E3']);
    expect(second.body.d.__next).toBeUndefined();
  });

  it('applies $skip and $top before server paging', async () => {
    const res = await request(makeApp())
      .get('/odata/v2/User')
      .query({ $skip: '1', $top: '1' })
      .set(auth);
    expect(res.body.d.results).toEqual([{ userId: 'E2', country: 'GB' }]);
  });
});

describe('mock HR: drill switches', () => {
  it('fails requests when failRate is hit', async () => {
    const res = await request(makeApp({ failRate: 0.3, failStatus: 502 }, () => 0.1))
      .get('/odata/v2/User')
      .set(auth);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('INJECTED_FAULT');
  });

  it('renames balance when the rename switch is on', async () => {
    const res = await request(makeApp({ renameBalanceTo: 'balanceAmount' }))
      .get('/odata/v2/EmpTimeAccountBalance')
      .query({ $filter: "timeAccountType eq 'VACATION'" })
      .set(auth);
    expect(res.body.d.results[0]).toEqual({
      userId: 'E1',
      timeAccountType: 'VACATION',
      balanceAmount: 8,
      unit: 'DAYS',
    });
  });

  it('changes switches at runtime and resets them', async () => {
    const app = makeApp();
    await request(app).put('/__admin/faults').set(auth).send({ delayMs: 50 }).expect(200);
    const started = Date.now();
    await request(app).get('/odata/v2/User').set(auth).expect(200);
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);

    const reset = await request(app).delete('/__admin/faults').set(auth).expect(200);
    expect(reset.body).toEqual(DEFAULT_FAULTS);
  });

  it('rejects unknown or invalid switches', async () => {
    await request(makeApp()).put('/__admin/faults').set(auth).send({ failRate: 2 }).expect(400);
    await request(makeApp()).put('/__admin/faults').set(auth).send({ explode: true }).expect(400);
  });
});
