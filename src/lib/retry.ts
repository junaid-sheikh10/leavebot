// Retry with exponential backoff and "full jitter".
//
// Exponential backoff: wait longer after each failure (100 ms, 200 ms, 400 ms, ...),
// so a struggling service gets time to recover instead of being hammered.
// Jitter: pick a random wait between 0 and that limit. Without it, many clients
// that failed at the same moment would all retry at the same moment again.

export type RetryOptions = {
  retries: number; // extra attempts after the first one (2 = up to 3 calls in total)
  baseDelayMs: number;
  maxDelayMs: number;
  shouldRetry: (error: unknown) => boolean; // only retry errors that might go away
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void;
  sleep?: (ms: number) => Promise<void>; // injectable so tests don't really wait
  random?: () => number; // injectable so tests get predictable delays
};

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// attempt 0 → up to base, attempt 1 → up to 2×base, attempt 2 → up to 4×base, capped at max
export function backoffDelay(attempt: number, baseMs: number, maxMs: number, random: () => number) {
  return Math.round(random() * Math.min(maxMs, baseMs * 2 ** attempt));
}

export async function retry<T>(
  fn: (attempt: number) => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const sleep = options.sleep ?? realSleep;
  const random = options.random ?? Math.random;

  for (let attempt = 0; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      const outOfAttempts = attempt >= options.retries;
      if (outOfAttempts || !options.shouldRetry(error)) throw error;

      const delayMs = backoffDelay(attempt, options.baseDelayMs, options.maxDelayMs, random);
      options.onRetry?.({ attempt: attempt + 1, delayMs, error });
      await sleep(delayMs);
    }
  }
}
