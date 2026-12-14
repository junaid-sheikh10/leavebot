import { describe, expect, it } from 'vitest';
import { backoffDelay, retry } from '../../src/lib/retry';

class Temporary extends Error {}
class Permanent extends Error {}

// Records the waits instead of really waiting, so tests run instantly.
function setup(retries = 3) {
  const waits: number[] = [];
  const options = {
    retries,
    baseDelayMs: 100,
    maxDelayMs: 1000,
    shouldRetry: (err: unknown) => err instanceof Temporary,
    sleep: async (ms: number) => {
      waits.push(ms);
    },
    random: () => 1, // always the maximum wait, so the numbers are predictable
  };
  return { waits, options };
}

describe('backoffDelay', () => {
  it('doubles each attempt and stops at the cap', () => {
    const delays = [0, 1, 2, 3, 4, 5].map((n) => backoffDelay(n, 100, 1000, () => 1));
    expect(delays).toEqual([100, 200, 400, 800, 1000, 1000]);
  });

  it('jitter picks a random wait between 0 and the limit', () => {
    expect(backoffDelay(2, 100, 1000, () => 0.5)).toBe(200);
    expect(backoffDelay(2, 100, 1000, () => 0)).toBe(0);
  });
});

describe('retry', () => {
  it('returns at once when the first attempt works', async () => {
    const { waits, options } = setup();
    await expect(retry(async () => 'ok', options)).resolves.toBe('ok');
    expect(waits).toEqual([]);
  });

  it('retries temporary errors with growing waits, then succeeds', async () => {
    const { waits, options } = setup();
    const result = await retry(async (attempt) => {
      if (attempt < 2) throw new Temporary();
      return `worked on attempt ${attempt}`;
    }, options);
    expect(result).toBe('worked on attempt 2');
    expect(waits).toEqual([100, 200]);
  });

  it('gives up after the allowed retries and throws the last error', async () => {
    const { waits, options } = setup(2);
    let calls = 0;
    await expect(
      retry(async () => {
        calls++;
        throw new Temporary();
      }, options),
    ).rejects.toBeInstanceOf(Temporary);
    expect(calls).toBe(3); // 1 attempt + 2 retries
    expect(waits).toEqual([100, 200]);
  });

  it('never retries an error that will not go away', async () => {
    const { options } = setup();
    let calls = 0;
    await expect(
      retry(async () => {
        calls++;
        throw new Permanent();
      }, options),
    ).rejects.toBeInstanceOf(Permanent);
    expect(calls).toBe(1);
  });

  it('reports each retry', async () => {
    const { options } = setup();
    const seen: number[] = [];
    await retry(
      async (attempt) => {
        if (attempt === 0) throw new Temporary();
        return 'ok';
      },
      { ...options, onRetry: ({ attempt }) => seen.push(attempt) },
    );
    expect(seen).toEqual([1]);
  });
});
