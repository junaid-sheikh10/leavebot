import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../src/config';

// The smallest environment the app accepts: only the values without defaults.
const REQUIRED = {
  HR_BASE_URL: 'http://localhost:4000/odata/v2',
  HR_TOKEN: 'test-token-123',
};

describe('loadConfig', () => {
  it('uses defaults when optional values are missing', () => {
    expect(loadConfig(REQUIRED)).toEqual({
      NODE_ENV: 'development',
      PORT: 3000,
      LOG_LEVEL: 'info',
      HR_BASE_URL: 'http://localhost:4000/odata/v2',
      HR_TOKEN: 'test-token-123',
      HR_TIMEOUT_MS: 2000,
      HR_RETRIES: 2,
    });
  });

  it('turns PORT from a string into a number', () => {
    expect(loadConfig({ ...REQUIRED, PORT: '8080' }).PORT).toBe(8080);
  });

  it('fails fast on an invalid value and names the variable', () => {
    expect(() => loadConfig({ ...REQUIRED, PORT: 'abc' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...REQUIRED, PORT: 'abc' })).toThrow(/PORT/);
  });

  it('rejects an unknown log level', () => {
    expect(() => loadConfig({ ...REQUIRED, LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL/);
  });

  it('refuses to start without the HR settings, and lists both', () => {
    expect(() => loadConfig({})).toThrow(/HR_BASE_URL[\s\S]*HR_TOKEN/);
  });

  it('rejects an HR URL that is not a URL', () => {
    expect(() => loadConfig({ ...REQUIRED, HR_BASE_URL: 'localhost-4000' })).toThrow(/HR_BASE_URL/);
  });
});
