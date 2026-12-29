import { randomBytes } from 'node:crypto';
import { parseEnv, type AppEnv } from '@/lib/config/env';

/**
 * Builds a complete, valid raw environment for tests.
 *
 * Secrets are random per call so no test can depend on a fixed key, and none of
 * these values is ever a real credential. `NODE_ENV` is pinned to `test` so the
 * database-name guards in `src/lib/db/database.ts` accept an isolated test database.
 */
export function buildTestRawEnv(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    NODE_ENV: 'test',
    PORT: '3000',
    LOG_LEVEL: 'silent',
    BODY_LIMIT: '10kb',
    FRONTEND_URL: 'http://localhost:3000',
    ALLOWED_ORIGINS: 'http://localhost:3000,https://gymmy-beta.vercel.app',
    JWT_ACCESS_SECRET: randomBytes(32).toString('hex'),
    JWT_ACCESS_EXPIRES_IN: '15m',
    REFRESH_TOKEN_SECRET: randomBytes(32).toString('hex'),
    REFRESH_TOKEN_EXPIRES_IN: '7d',
    REFRESH_RECOVERY_SECRET: randomBytes(32).toString('hex'),
    REFRESH_RECOVERY_TTL_MS: '120000',
    REFRESH_ROTATION_LEASE_MS: '5000',
    AUTH_RATE_LIMIT_WINDOW_MS: '900000',
    AUTH_RATE_LIMIT_MAX: '20',
    ...overrides,
  };
}

export function createTestEnv(overrides: Record<string, string | undefined> = {}): AppEnv {
  return parseEnv(buildTestRawEnv(overrides));
}

/** The canonical allowed browser origin used across the suite. */
export const TEST_ORIGIN = 'http://localhost:3000';
