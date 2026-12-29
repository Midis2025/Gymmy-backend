import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetRuntimeEnvForTests } from '@/lib/config/env';
import { callRoute, expectErrorEnvelope } from './helpers/routeClient';

/**
 * Regression coverage for the production incident in which every `/api/v1/*` endpoint -
 * including `/auth/me`, `/auth/setup-status`, `/health` and the catch-all 404 - returned an
 * empty-bodied HTTP 500.
 *
 * The trigger was invalid deployment configuration, but the defect that made it opaque was
 * in the code: `getRuntimeEnv()` ran outside the request try/catch in `createApiHandler` and
 * `createOptionsHandler`, so an `EnvValidationError` escaped the handler entirely. No
 * envelope, no request id, no log line, and no way to tell a misconfigured deployment apart
 * from a crashed one.
 *
 * These tests drive the real route modules with no `env` override, so the production code
 * path - the one that actually reads `process.env` - is the one under test. A test that
 * injected a valid env would have passed throughout the incident.
 */

/** Marks the environment invalid in a way no local `.env` file can repair. */
function stubInvalidProductionEnv(): void {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('LOG_LEVEL', 'silent');
  // Rejected by the schema's production cross-field check. Explicit `process.env` entries
  // win over dotenv, so this holds whether or not a developer `.env` is present.
  vi.stubEnv('COOKIE_SECURE', 'false');
  resetRuntimeEnvForTests();
}

function stubInvalidDevelopmentEnv(): void {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('LOG_LEVEL', 'silent');
  vi.stubEnv('JWT_ACCESS_SECRET', 'too-short');
  resetRuntimeEnvForTests();
}

afterEach(() => {
  vi.unstubAllEnvs();
  resetRuntimeEnvForTests();
});

describe('invalid runtime configuration', () => {
  it('returns a structured 503 instead of an empty 500 from /auth/me', async () => {
    stubInvalidProductionEnv();
    const route = await import('@/app/api/v1/auth/me/route');

    const res = await callRoute(route.GET, { path: '/api/v1/auth/me' });

    expect(res.status).toBe(503);
    expect(res.status).not.toBe(500);
    expect(res.text.length).toBeGreaterThan(0);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(expectErrorEnvelope(res).error.code).toBe('SERVICE_CONFIGURATION_ERROR');
  });

  it('returns a structured 503 instead of an empty 500 from /auth/setup-status', async () => {
    stubInvalidProductionEnv();
    const route = await import('@/app/api/v1/auth/setup-status/route');

    const res = await callRoute(route.GET, { path: '/api/v1/auth/setup-status' });

    expect(res.status).toBe(503);
    expect(res.text.length).toBeGreaterThan(0);
    expect(expectErrorEnvelope(res).error.code).toBe('SERVICE_CONFIGURATION_ERROR');
  });

  it('fails the same way on routes that need neither database nor authentication', async () => {
    stubInvalidProductionEnv();
    const health = await import('@/app/api/v1/health/route');
    const notFound = await import('@/app/api/v1/[...notFound]/route');

    // `/health` declares `requireDb: false` and the catch-all only throws a 404. Both were
    // 500ing in production, which is what proved the fault sat ahead of every route's own
    // logic rather than in the database or auth layers.
    for (const handler of [health.GET, notFound.GET]) {
      const res = await callRoute(handler, { path: '/api/v1/health' });
      expect(res.status).toBe(503);
      expect(expectErrorEnvelope(res).error.code).toBe('SERVICE_CONFIGURATION_ERROR');
    }
  });

  it('keeps the OPTIONS preflight handler from throwing as well', async () => {
    stubInvalidProductionEnv();
    const route = await import('@/app/api/v1/auth/me/route');

    const res = await callRoute(route.OPTIONS, {
      method: 'OPTIONS',
      path: '/api/v1/auth/me',
      headers: { 'access-control-request-method': 'GET' },
    });

    expect(res.status).toBe(503);
    expect(expectErrorEnvelope(res).error.code).toBe('SERVICE_CONFIGURATION_ERROR');
  });

  it('still carries a correlation id so the response can be traced to a log line', async () => {
    stubInvalidProductionEnv();
    const route = await import('@/app/api/v1/health/route');

    const res = await callRoute(route.GET, {
      path: '/api/v1/health',
      headers: { 'x-request-id': 'b3f1c0de-0000-4000-8000-00000000abcd' },
    });

    expect(res.headers.get('x-request-id')).toBe('b3f1c0de-0000-4000-8000-00000000abcd');
    expect(expectErrorEnvelope(res).meta.requestId).toBe('b3f1c0de-0000-4000-8000-00000000abcd');
  });

  it('never discloses which configuration is wrong in production', async () => {
    stubInvalidProductionEnv();
    const route = await import('@/app/api/v1/health/route');

    const res = await callRoute(route.GET, { path: '/api/v1/health' });
    const envelope = expectErrorEnvelope(res);

    expect(envelope.error.details).toBeUndefined();
    // An unauthenticated caller must not learn the deployment's configuration shape.
    for (const leak of [
      'COOKIE_SECURE',
      'JWT_ACCESS_SECRET',
      'REFRESH_TOKEN_SECRET',
      'MONGODB_URI',
      'mongodb+srv',
      'EnvValidationError',
      'at Object.',
    ]) {
      expect(res.text).not.toContain(leak);
    }
  });

  it('names the offending fields outside production, without their values', async () => {
    stubInvalidDevelopmentEnv();
    const route = await import('@/app/api/v1/health/route');

    const res = await callRoute(route.GET, { path: '/api/v1/health' });
    const envelope = expectErrorEnvelope(res);

    expect(res.status).toBe(503);
    const details = envelope.error.details as { field: string; message: string }[] | undefined;
    expect(details).toBeDefined();
    expect(details?.some((d) => d.field === 'JWT_ACCESS_SECRET')).toBe(true);
    // The field name is a diagnostic; the rejected value is not.
    expect(res.text).not.toContain('too-short');
  });

  it('recovers on the next request once configuration is corrected', async () => {
    stubInvalidProductionEnv();
    const route = await import('@/app/api/v1/health/route');

    const broken = await callRoute(route.GET, { path: '/api/v1/health' });
    expect(broken.status).toBe(503);
    expect(expectErrorEnvelope(broken).error.code).toBe('SERVICE_CONFIGURATION_ERROR');

    // A failed parse must not be cached as the runtime environment, otherwise fixing the
    // deployment variables would still leave warm instances serving errors.
    vi.unstubAllEnvs();
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('LOG_LEVEL', 'silent');
    vi.stubEnv('MONGODB_URI', '');
    resetRuntimeEnvForTests();

    const fixed = await callRoute(route.GET, { path: '/api/v1/health' });
    expect(fixed.status).not.toBe(503);
    expect(fixed.status).not.toBe(500);
    expect((fixed.body as { success: boolean }).success).toBe(true);
  });
});
