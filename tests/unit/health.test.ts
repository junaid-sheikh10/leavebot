import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';
import { createLogger } from '../../src/lib/logger';

const logger = createLogger('silent');

describe('GET /health', () => {
  it('returns 200 and status ok', async () => {
    const res = await request(createApp({ logger })).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('adds a request ID header', async () => {
    const res = await request(createApp({ logger })).get('/health');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('keeps a safe request ID sent by the caller', async () => {
    const res = await request(createApp({ logger })).get('/health').set('x-request-id', 'abc-123');
    expect(res.headers['x-request-id']).toBe('abc-123');
  });

  it('replaces an unsafe request ID', async () => {
    const res = await request(createApp({ logger })).get('/health').set('x-request-id', '<script>');
    expect(res.headers['x-request-id']).not.toBe('<script>');
  });
});

describe('GET /ready', () => {
  it('is ready when there are no checks', async () => {
    const res = await request(createApp({ logger })).get('/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ready', checks: {} });
  });

  it('returns 503 when a check fails', async () => {
    const app = createApp({
      logger,
      readinessChecks: [
        { name: 'ok-thing', check: async () => {} },
        {
          name: 'broken-thing',
          check: async () => {
            throw new Error('down');
          },
        },
      ],
    });
    const res = await request(app).get('/ready');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      status: 'not_ready',
      checks: { 'ok-thing': 'ok', 'broken-thing': 'failing' },
    });
  });
});

describe('unknown routes', () => {
  it('returns 404 JSON', async () => {
    const res = await request(createApp({ logger })).get('/nope');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'not_found' });
  });
});
