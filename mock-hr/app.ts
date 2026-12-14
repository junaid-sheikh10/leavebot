import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import type { Logger } from 'pino';
import { pinoHttp } from 'pino-http';
import { z } from 'zod';
import {
  checkFields,
  matches,
  ODataError,
  parseCount,
  parseFilter,
  parseSelect,
  pick,
  type Row,
} from './odata';

export type HrData = Record<string, Row[]>;

// Fault switches for troubleshooting drills. They can be set at startup (env vars)
// or changed while running via PUT /__admin/faults, so no restart is needed.
export const FaultsSchema = z.object({
  delayMs: z.number().int().min(0).max(60_000), // wait this long before every OData reply
  failRate: z.number().min(0).max(1), // 0.3 = 30% of OData requests fail
  failStatus: z.number().int().min(400).max(599), // the status code used for those failures
  renameBalanceTo: z.string().min(1).nullable(), // e.g. "balanceAmount": breaks the contract
  pageSize: z.number().int().min(1).max(1000), // server-side page size (forces paging)
});
export type Faults = z.infer<typeof FaultsSchema>;

export const DEFAULT_FAULTS: Faults = {
  delayMs: 0,
  failRate: 0,
  failStatus: 503,
  renameBalanceTo: null,
  pageSize: 10,
};

type MockHrDeps = {
  token: string;
  logger: Logger;
  data: HrData;
  faults?: Faults;
  random?: () => number; // injectable so tests can force failures deterministically
};

// OData v2 error body: { "error": { "code": "...", "message": { "lang": "en-US", "value": "..." } } }
function sendError(res: express.Response, status: number, code: string, message: string) {
  res.status(status).json({ error: { code, message: { lang: 'en-US', value: message } } });
}

function oneParam(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new ODataError(400, 'INVALID_PARAMETER', `${name} must be given once`);
  }
  return value;
}

export function createMockHrApp({
  token,
  logger,
  data,
  faults = { ...DEFAULT_FAULTS },
  random = Math.random,
}: MockHrDeps) {
  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');

  // Same idea as LeaveBot: reuse the caller's request ID, so one ID connects
  // LeaveBot's logs and this service's logs.
  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const incoming = req.headers['x-request-id'];
        const id =
          typeof incoming === 'string' && /^[\w.-]{1,100}$/.test(incoming)
            ? incoming
            : randomUUID();
        res.setHeader('x-request-id', id);
        return id;
      },
      serializers: {
        req: (req) => ({ id: req.id, method: req.method, url: req.url }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
    }),
  );
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Every other route needs "Authorization: Bearer <token>".
  const requireToken: RequestHandler = (req, res, next) => {
    if (req.get('authorization') !== `Bearer ${token}`) {
      sendError(res, 401, 'UNAUTHORIZED', 'Missing or invalid bearer token');
      return;
    }
    next();
  };
  app.use(requireToken);

  // --- Drill switches -------------------------------------------------------
  app.get('/__admin/faults', (_req, res) => {
    res.json(faults);
  });
  app.put('/__admin/faults', (req, res) => {
    const parsed = FaultsSchema.partial().strict().safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'INVALID_FAULTS', parsed.error.issues.map((i) => i.message).join('; '));
      return;
    }
    Object.assign(faults, parsed.data);
    req.log.warn({ faults }, 'fault switches changed');
    res.json(faults);
  });
  app.delete('/__admin/faults', (req, res) => {
    Object.assign(faults, DEFAULT_FAULTS);
    req.log.info('fault switches reset');
    res.json(faults);
  });

  // --- OData ----------------------------------------------------------------
  const applyFaults: RequestHandler = async (_req, res, next) => {
    if (faults.delayMs > 0) await sleep(faults.delayMs);
    if (faults.failRate > 0 && random() < faults.failRate) {
      sendError(res, faults.failStatus, 'INJECTED_FAULT', 'Simulated failure (drill switch)');
      return;
    }
    next();
  };

  app.get('/odata/v2/:entity', applyFaults, (req, res) => {
    const entity = req.params.entity;
    const rows = Object.hasOwn(data, entity) && entity !== '_note' ? data[entity]! : undefined;
    if (!rows) {
      throw new ODataError(404, 'RESOURCE_NOT_FOUND', `Unknown entity set: ${entity}`);
    }
    const known = new Set(rows.flatMap((row) => Object.keys(row)));

    const filterText = oneParam(req.query.$filter, '$filter');
    const selectText = oneParam(req.query.$select, '$select');
    const skip = parseCount('$skip', oneParam(req.query.$skip, '$skip'), 0);
    const top = parseCount('$top', oneParam(req.query.$top, '$top'), Number.POSITIVE_INFINITY);
    const skipToken = parseCount('$skiptoken', oneParam(req.query.$skiptoken, '$skiptoken'), 0);

    const conditions = filterText ? parseFilter(filterText) : [];
    checkFields(
      conditions.map((c) => c.field),
      known,
      '$filter',
    );
    const fields = selectText ? parseSelect(selectText) : undefined;
    if (fields) checkFields(fields, known, '$select');

    // $filter → $skip/$top (what the client asked for) → server paging (what the server allows)
    const wanted = rows.filter((row) => matches(row, conditions)).slice(skip, skip + top);
    const page = wanted.slice(skipToken, skipToken + faults.pageSize);
    const hasMore = skipToken + faults.pageSize < wanted.length;

    const results = page.map((row) => {
      const out = pick(row, fields);
      if (faults.renameBalanceTo && 'balance' in out) {
        out[faults.renameBalanceTo] = out.balance!;
        delete out.balance;
      }
      return out;
    });

    // More rows than fit on one page? Tell the client where the next page is.
    let next: string | undefined;
    if (hasMore) {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(req.query)) {
        if (typeof value === 'string' && key !== '$skiptoken') params.set(key, value);
      }
      params.set('$skiptoken', String(skipToken + faults.pageSize));
      next = `${req.protocol}://${req.get('host')}${req.baseUrl}${req.path}?${params}`;
    }

    res.json({ d: { results, ...(next && { __next: next }) } });
  });

  app.use((_req, res) => {
    sendError(res, 404, 'RESOURCE_NOT_FOUND', 'Not found');
  });

  const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
    if (err instanceof ODataError) {
      sendError(res, err.status, err.code, err.message);
      return;
    }
    req.log.error({ err }, 'unhandled error');
    sendError(res, 500, 'INTERNAL_ERROR', 'Internal error');
  };
  app.use(errorHandler);

  return app;
}
