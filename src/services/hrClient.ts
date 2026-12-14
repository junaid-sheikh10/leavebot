import { z } from 'zod';
import type { Logger } from '../lib/logger';
import { retry } from '../lib/retry';

// ---------------------------------------------------------------------------
// Errors. Each kind needs a different reaction, so each gets its own class.
// ---------------------------------------------------------------------------

export class HrError extends Error {
  readonly retryable: boolean = false;
}

/** Timeout, network failure, 5xx or 429. Might work if we try again. */
export class HrUnavailableError extends HrError {
  override readonly name = 'HrUnavailableError';
  override readonly retryable = true;
}

/** 401/403: our token is wrong. Retrying won't help; someone must fix the config. */
export class HrAuthError extends HrError {
  override readonly name = 'HrAuthError';
}

/** The employee does not exist in HR. */
export class HrNotFoundError extends HrError {
  override readonly name = 'HrNotFoundError';
}

/** Other 4xx: we sent a request HR doesn't accept. A bug on our side. */
export class HrRequestError extends HrError {
  override readonly name = 'HrRequestError';
}

/** HR answered, but not in the shape we rely on (e.g. a field was renamed). */
export class HrContractError extends HrError {
  override readonly name = 'HrContractError';
}

// ---------------------------------------------------------------------------
// The data we expect back. zod checks it at runtime: TypeScript types alone
// can't protect us from what another system actually sends.
// ---------------------------------------------------------------------------

const ODataPageSchema = z.object({
  d: z.object({
    results: z.array(z.unknown()),
    __next: z.string().optional(),
  }),
});

const EmployeeSchema = z.object({
  userId: z.string(),
  country: z.string(),
});

const BalanceSchema = z.object({
  userId: z.string(),
  timeAccountType: z.string(),
  balance: z.number(),
  unit: z.string(),
});

export type Employee = z.infer<typeof EmployeeSchema>;
export type Balance = z.infer<typeof BalanceSchema>;
export type LeaveFacts = { employee: Employee; balances: Balance[] };

/** Per-call context: which request this is for, so HR logs can be matched to ours. */
export type CallContext = { requestId?: string; log?: Logger };

export type HrClientOptions = {
  baseUrl: string; // e.g. http://localhost:4000/odata/v2
  token: string;
  timeoutMs: number; // per attempt
  retries: number;
  logger: Logger;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  maxPages?: number; // safety limit so a broken __next can't loop forever
};

/**
 * Puts a value inside OData quotes. A ' inside the value becomes '' so it can't
 * end the string early. Without this, userId = "x' or userId ne 'x" would change
 * the meaning of the filter (the same idea as SQL injection).
 */
export function odataString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

async function readErrorMessage(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { message?: { value?: string } } };
    return body.error?.message?.value ?? '';
  } catch {
    return '';
  }
}

export function createHrClient(options: HrClientOptions) {
  const {
    token,
    timeoutMs,
    retries,
    retryBaseDelayMs = 200,
    retryMaxDelayMs = 2000,
    maxPages = 20,
  } = options;
  // A trailing slash matters: new URL('User', 'http://h/odata/v2/') → http://h/odata/v2/User
  const base = new URL(options.baseUrl.endsWith('/') ? options.baseUrl : `${options.baseUrl}/`);

  /** One HTTP call, no retries. Turns every failure into one of our error classes. */
  async function fetchOnce(url: URL, ctx: CallContext): Promise<unknown> {
    const log = ctx.log ?? options.logger;
    const started = performance.now();
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    };
    if (ctx.requestId) headers['x-request-id'] = ctx.requestId;

    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
      const ms = Math.round(performance.now() - started);
      // Log the path and status only: never the token, never personal data.
      log.debug({ hr: { path: url.pathname, status: res.status, ms } }, 'HR call');

      if (res.ok) {
        try {
          return await res.json();
        } catch (err) {
          if (err instanceof Error && err.name === 'TimeoutError') throw err;
          throw new HrContractError('HR returned a body that is not JSON', { cause: err });
        }
      }

      const detail = await readErrorMessage(res);
      if (res.status === 401 || res.status === 403) {
        throw new HrAuthError(`HR rejected our token (${res.status})`);
      }
      if (res.status === 429 || res.status >= 500) {
        throw new HrUnavailableError(`HR answered ${res.status} ${detail}`.trim());
      }
      throw new HrRequestError(`HR rejected the request (${res.status}) ${detail}`.trim());
    } catch (err) {
      if (err instanceof HrError) throw err;
      // fetch throws for network problems; AbortSignal.timeout throws a TimeoutError.
      const timedOut = err instanceof Error && err.name === 'TimeoutError';
      throw new HrUnavailableError(
        timedOut ? `HR did not answer within ${timeoutMs} ms` : 'Could not connect to HR',
        { cause: err },
      );
    }
  }

  /** One call, retried with backoff if the error is retryable. */
  function fetchWithRetry(url: URL, ctx: CallContext) {
    const log = ctx.log ?? options.logger;
    return retry(() => fetchOnce(url, ctx), {
      retries,
      baseDelayMs: retryBaseDelayMs,
      maxDelayMs: retryMaxDelayMs,
      shouldRetry: (err) => err instanceof HrError && err.retryable,
      onRetry: ({ attempt, delayMs, error }) =>
        log.warn(
          { hr: { path: url.pathname, attempt, delayMs }, reason: (error as Error).message },
          'retrying HR call',
        ),
    });
  }

  /** Never follow a __next link to a different server: it would receive our token. */
  function checkNextLink(next: string): URL {
    let url: URL;
    try {
      url = new URL(next);
    } catch {
      throw new HrContractError('HR sent an invalid __next link');
    }
    if (url.origin !== base.origin) {
      throw new HrContractError(`HR's __next link points to another server (${url.origin})`);
    }
    return url;
  }

  /** Fetches every page of an entity set, following __next, and checks each row. */
  async function getAll<T>(
    entity: string,
    query: Record<string, string>,
    rowSchema: z.ZodType<T>,
    ctx: CallContext,
  ): Promise<T[]> {
    let url: URL | undefined = new URL(entity, base);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);

    const rows: T[] = [];
    for (let page = 0; url; page++) {
      if (page === maxPages) throw new HrContractError(`HR sent more than ${maxPages} pages`);

      const body = ODataPageSchema.safeParse(await fetchWithRetry(url, ctx));
      if (!body.success) throw new HrContractError(`HR ${entity} reply is not OData-shaped`);

      for (const raw of body.data.d.results) {
        const row = rowSchema.safeParse(raw);
        if (!row.success) {
          const problems = row.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
          throw new HrContractError(
            `HR ${entity} row has an unexpected shape: ${problems.join('; ')}`,
          );
        }
        rows.push(row.data);
      }
      url = body.data.d.__next ? checkNextLink(body.data.d.__next) : undefined;
    }
    return rows;
  }

  async function getEmployee(userId: string, ctx: CallContext = {}): Promise<Employee> {
    const rows = await getAll(
      'User',
      { $filter: `userId eq ${odataString(userId)}`, $select: 'userId,country' },
      EmployeeSchema,
      ctx,
    );
    if (rows.length === 0) throw new HrNotFoundError(`Employee ${userId} not found in HR`);
    return rows[0]!;
  }

  function getBalances(userId: string, ctx: CallContext = {}): Promise<Balance[]> {
    return getAll(
      'EmpTimeAccountBalance',
      {
        $filter: `userId eq ${odataString(userId)}`,
        $select: 'userId,timeAccountType,balance,unit',
      },
      BalanceSchema,
      ctx,
    );
  }

  return {
    getEmployee,
    getBalances,

    /** Everything LeaveBot needs about one employee. Both calls run at the same time. */
    async getLeaveFacts(userId: string, ctx: CallContext = {}): Promise<LeaveFacts> {
      const [employee, balances] = await Promise.all([
        getEmployee(userId, ctx),
        getBalances(userId, ctx),
      ]);
      return { employee, balances };
    },

    /** For /ready: one quick call, no retries. Throws if HR is not usable. */
    async ping(): Promise<void> {
      const url = new URL('User', base);
      url.searchParams.set('$top', '1');
      url.searchParams.set('$select', 'userId');
      await fetchOnce(url, {});
    },
  };
}

export type HrClient = ReturnType<typeof createHrClient>;
