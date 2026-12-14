import { z } from 'zod';

// One schema describes every environment variable the app needs.
// If anything is missing or wrong, the app refuses to start (fail fast),
// instead of crashing later in the middle of a user's request.
const ConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  // HR service (Stage 3). URL and token are required: no sensible default exists.
  HR_BASE_URL: z.url(),
  HR_TOKEN: z.string().min(8, 'must be at least 8 characters'),
  HR_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(2000),
  HR_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
});

export type Config = z.infer<typeof ConfigSchema>;

export class ConfigError extends Error {}

// Takes env as a parameter (instead of reading process.env directly) so tests
// can pass in any values they like.
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = ConfigSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new ConfigError(`Invalid configuration:\n${problems}`);
  }
  return result.data;
}
