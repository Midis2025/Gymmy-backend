import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EnvValidationError, loadEnv, parseEnv, resolveBackendRoot } from '@/lib/config/env';
import { buildTestRawEnv } from './helpers/testEnv';

describe('Environment configuration validation', () => {
  it('accepts valid Stage 2 environment without MONGODB_URI', () => {
    const env = parseEnv(buildTestRawEnv());

    expect(env.NODE_ENV).toBe('test');
    expect(env.PORT).toBe(3000);
    expect(env.MONGODB_URI).toBeUndefined();
    expect(env.FRONTEND_URL).toBe('http://localhost:3000');
    expect(env.ALLOWED_ORIGINS).toEqual(['http://localhost:3000', 'https://gymmy-beta.vercel.app']);
  });

  it('normalizes trailing slashes and accepts valid MongoDB SRV URI', () => {
    const env = parseEnv(
      buildTestRawEnv({
        FRONTEND_URL: 'http://localhost:3000/',
        ALLOWED_ORIGINS: 'http://localhost:3000/, https://gymmy-beta.vercel.app/',
        MONGODB_URI: 'mongodb+srv://user:pass@cluster0.example.mongodb.net/gymmy_dev',
      }),
    );

    expect(env.FRONTEND_URL).toBe('http://localhost:3000');
    expect(env.ALLOWED_ORIGINS).toEqual(['http://localhost:3000', 'https://gymmy-beta.vercel.app']);
    expect(env.MONGODB_URI).toContain('mongodb+srv://');
  });

  it('rejects wildcard "*" in ALLOWED_ORIGINS', () => {
    expect(() => parseEnv(buildTestRawEnv({ ALLOWED_ORIGINS: '*' }))).toThrow(EnvValidationError);
  });

  it('rejects ALLOWED_ORIGINS that omits FRONTEND_URL', () => {
    expect(() =>
      parseEnv(
        buildTestRawEnv({
          FRONTEND_URL: 'http://localhost:3000',
          ALLOWED_ORIGINS: 'https://gymmy-beta.vercel.app',
        }),
      ),
    ).toThrow(EnvValidationError);
  });

  it('rejects short or placeholder JWT secrets without leaking secret values', () => {
    const weakSecret = 'short-secret';
    let caught: unknown;
    try {
      parseEnv(buildTestRawEnv({ JWT_ACCESS_SECRET: weakSecret }));
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(EnvValidationError);
    expect((caught as Error).message).not.toContain(weakSecret);

    expect(() =>
      parseEnv(
        buildTestRawEnv({
          JWT_ACCESS_SECRET: 'replace-with-a-unique-minimum-32-char-random-access-secret',
        }),
      ),
    ).toThrow(EnvValidationError);
  });

  it('rejects identical JWT_ACCESS_SECRET and REFRESH_TOKEN_SECRET', () => {
    const sharedSecret = randomBytes(32).toString('hex');
    expect(() =>
      parseEnv(
        buildTestRawEnv({
          JWT_ACCESS_SECRET: sharedSecret,
          REFRESH_TOKEN_SECRET: sharedSecret,
        }),
      ),
    ).toThrow(EnvValidationError);
  });

  it('rejects malformed or placeholder MONGODB_URI', () => {
    expect(() =>
      parseEnv(buildTestRawEnv({ MONGODB_URI: 'postgres://localhost:5432/gymmy' })),
    ).toThrow(EnvValidationError);

    expect(() =>
      parseEnv(
        buildTestRawEnv({
          MONGODB_URI: 'mongodb+srv://<username>:<password>@cluster.mongodb.net/db',
        }),
      ),
    ).toThrow(EnvValidationError);
  });

  it('rejects invalid PORT values', () => {
    expect(() => parseEnv(buildTestRawEnv({ PORT: '0' }))).toThrow(EnvValidationError);
    expect(() => parseEnv(buildTestRawEnv({ PORT: '70000' }))).toThrow(EnvValidationError);
    expect(() => parseEnv(buildTestRawEnv({ PORT: 'abc' }))).toThrow(EnvValidationError);
  });

  it('rejects invalid MongoDB pool size combinations', () => {
    expect(() =>
      parseEnv(
        buildTestRawEnv({
          MONGODB_MIN_POOL_SIZE: '12',
          MONGODB_MAX_POOL_SIZE: '5',
        }),
      ),
    ).toThrow(EnvValidationError);
  });

  it('enforces explicit size limits on externally supplied env strings and origin lists (Zod 4)', () => {
    const tooManyOrigins = Array.from(
      { length: 21 },
      (_, i) => `https://app${String(i)}.example.com`,
    );
    tooManyOrigins[0] = 'http://localhost:3000';

    expect(() => parseEnv(buildTestRawEnv({ ALLOWED_ORIGINS: tooManyOrigins.join(',') }))).toThrow(
      EnvValidationError,
    );

    expect(() =>
      parseEnv(
        buildTestRawEnv({
          MONGODB_URI: `mongodb+srv://user:pass@cluster.example.mongodb.net/${'a'.repeat(2050)}`,
        }),
      ),
    ).toThrow(EnvValidationError);
  });

  it('enforces cookie security invariants (SameSite=none requires Secure, Secure required in prod, distinct cookie names)', () => {
    expect(() =>
      parseEnv(
        buildTestRawEnv({
          COOKIE_SAME_SITE: 'none',
          COOKIE_SECURE: 'false',
        }),
      ),
    ).toThrow(EnvValidationError);

    expect(() =>
      parseEnv(
        buildTestRawEnv({
          NODE_ENV: 'production',
          COOKIE_SECURE: 'false',
        }),
      ),
    ).toThrow(EnvValidationError);

    expect(() =>
      parseEnv(
        buildTestRawEnv({
          ACCESS_COOKIE_NAME: 'same_cookie',
          REFRESH_COOKIE_NAME: 'same_cookie',
        }),
      ),
    ).toThrow(EnvValidationError);

    const validProd = parseEnv(
      buildTestRawEnv({
        NODE_ENV: 'production',
        COOKIE_SAME_SITE: 'none',
        COOKIE_SECURE: 'true',
      }),
    );
    expect(validProd.COOKIE_SECURE).toBe(true);
    expect(validProd.COOKIE_SAME_SITE).toBe('none');
  });

  it('validates REFRESH_RECOVERY_SECRET distinctness and bounded recovery TTL / lease settings', () => {
    const sharedRefresh = randomBytes(32).toString('hex');
    expect(() =>
      parseEnv(
        buildTestRawEnv({
          REFRESH_TOKEN_SECRET: sharedRefresh,
          REFRESH_RECOVERY_SECRET: sharedRefresh,
        }),
      ),
    ).toThrow(EnvValidationError);

    expect(() => parseEnv(buildTestRawEnv({ REFRESH_RECOVERY_TTL_MS: '600000' }))).toThrow(
      EnvValidationError,
    );

    const custom = parseEnv(
      buildTestRawEnv({
        REFRESH_RECOVERY_SECRET: randomBytes(32).toString('hex'),
        REFRESH_RECOVERY_TTL_MS: '60000',
        REFRESH_ROTATION_LEASE_MS: '3000',
      }),
    );
    expect(custom.REFRESH_RECOVERY_TTL_MS).toBe(60_000);
    expect(custom.REFRESH_ROTATION_LEASE_MS).toBe(3000);
  });

  it('loadEnv loads backend-root .env cleanly without overwriting injected variables and fails safely when missing', () => {
    const backendRoot = resolveBackendRoot();
    expect(backendRoot.toLowerCase()).toContain('gymmy-backend');

    const tempDir = mkdtempSync(join(tmpdir(), 'gymmy-env-test-'));
    try {
      const envFile = join(tempDir, '.env');
      const accessSecret = randomBytes(32).toString('hex');
      const refreshSecret = randomBytes(32).toString('hex');
      const injectedRefreshSecret = randomBytes(32).toString('hex');

      writeFileSync(
        envFile,
        [
          'NODE_ENV=development',
          'PORT=4123',
          'FRONTEND_URL=http://localhost:3000',
          'ALLOWED_ORIGINS=http://localhost:3000',
          `JWT_ACCESS_SECRET=${accessSecret}`,
          `REFRESH_TOKEN_SECRET=${refreshSecret}`,
        ].join('\n'),
        'utf8',
      );

      // Existing injected process variable must NOT be overwritten by .env
      const targetEnv: Record<string, string | undefined> = {
        REFRESH_TOKEN_SECRET: injectedRefreshSecret,
      };
      const loaded = loadEnv({ envFilePath: envFile, targetEnv });
      expect(loaded.PORT).toBe(4123);
      expect(loaded.NODE_ENV).toBe('development');
      expect(loaded.REFRESH_TOKEN_SECRET).toBe(injectedRefreshSecret);

      // Missing .env with empty targetEnv yields actionable EnvValidationError mentioning envFile
      const missingPath = join(tempDir, 'nonexistent.env');
      let missingErr: unknown;
      try {
        loadEnv({ envFilePath: missingPath, targetEnv: {} });
      } catch (err) {
        missingErr = err;
      }
      expect(missingErr).toBeInstanceOf(EnvValidationError);
      expect((missingErr as EnvValidationError).issues.some((i) => i.field === 'envFile')).toBe(
        true,
      );
      expect((missingErr as Error).message).not.toContain(accessSecret);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
