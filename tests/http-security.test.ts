import type { NextResponse } from 'next/server';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import nextConfig from '../next.config';
import {
  createNotFoundRouteHandlers,
  createUnimplementedRouteHandlers,
} from '@/lib/api-handlers/stubs.handlers';
import { createHealthHandlers } from '@/lib/api-handlers/health.handlers';
import { createLogger } from '@/lib/config/logger';
import { nextSuccess } from '@/lib/http/apiResponse';
import { handleRouteError } from '@/lib/http/errorHandler';
import { createApiHandler, createOptionsHandler } from '@/lib/http/handler';
import {
  parseBodyLimitToBytes,
  resolveRequestId,
  validateCsrfProtection,
  validateOriginHeader,
} from '@/lib/http/security';
import { AppError } from '@/lib/utils/AppError';
import { callRoute, expectErrorEnvelope, expectSuccessEnvelope } from './helpers/routeClient';
import { createTestEnv } from './helpers/testEnv';

const ALLOWED = 'http://localhost:3000';
const ALLOWED_ALT = 'https://gymmy-beta.vercel.app';
const DENIED = 'https://malicious.example.com';

describe('CORS allowlist', () => {
  it('echoes configured origins with credentials and never returns wildcard "*"', async () => {
    const env = createTestEnv();
    const handlers = createHealthHandlers({ env, version: '0.2.0-test' });

    for (const origin of [ALLOWED, ALLOWED_ALT]) {
      const res = await callRoute(handlers.GET, { path: '/api/v1/health', origin });
      expect(res.status).toBe(200);
      expect(res.headers.get('access-control-allow-origin')).toBe(origin);
      expect(res.headers.get('access-control-allow-origin')).not.toBe('*');
      expect(res.headers.get('access-control-allow-credentials')).toBe('true');
      expect(res.headers.get('vary')).toContain('Origin');
      expect(expectSuccessEnvelope<{ version: string }>(res).data.version).toBe('0.2.0-test');
    }
  });

  it('handles CORS preflight OPTIONS for allowed origins', async () => {
    const env = createTestEnv();
    const OPTIONS = createOptionsHandler(env);
    const res = await callRoute(OPTIONS, {
      method: 'OPTIONS',
      path: '/api/v1/health',
      origin: ALLOWED_ALT,
      headers: { 'access-control-request-method': 'GET' },
    });

    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(ALLOWED_ALT);
    expect(res.headers.get('access-control-allow-credentials')).toBe('true');
    expect(res.headers.get('access-control-allow-methods')).toContain('PATCH');
  });

  it('rejects requests from disallowed origins with 403 CORS_ORIGIN_DENIED and no CORS headers', async () => {
    const env = createTestEnv();
    const handlers = createHealthHandlers({ env });
    const res = await callRoute(handlers.GET, { path: '/api/v1/health', origin: DENIED });

    expect(res.status).toBe(403);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(expectErrorEnvelope(res).error.code).toBe('CORS_ORIGIN_DENIED');
  });

  it('serves same-origin requests that carry no Origin header', async () => {
    const handlers = createHealthHandlers({ env: createTestEnv() });
    const res = await callRoute(handlers.GET, { path: '/api/v1/health', origin: null });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('Origin and Referer validation on unsafe methods', () => {
  const env = createTestEnv();

  it('allows safe methods regardless of Origin', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      const req = new Request('http://localhost:3000/x', {
        method,
        headers: { origin: DENIED },
      });
      expect(() => {
        validateOriginHeader(req, env);
      }).not.toThrow();
    }
  });

  it('rejects an unsafe method from a disallowed Origin', () => {
    const req = new Request('http://localhost:3000/x', {
      method: 'POST',
      headers: { origin: DENIED },
    });
    expect(() => {
      validateOriginHeader(req, env);
    }).toThrow(AppError);
  });

  it('falls back to Referer when Origin is absent and rejects a foreign Referer', () => {
    const good = new Request('http://localhost:3000/x', {
      method: 'POST',
      headers: { referer: `${ALLOWED}/admin/users` },
    });
    expect(() => {
      validateOriginHeader(good, env);
    }).not.toThrow();

    const bad = new Request('http://localhost:3000/x', {
      method: 'POST',
      headers: { referer: `${DENIED}/attack` },
    });
    expect(() => {
      validateOriginHeader(bad, env);
    }).toThrow(/not permitted/i);

    const malformed = new Request('http://localhost:3000/x', {
      method: 'POST',
      headers: { referer: 'not-a-url' },
    });
    expect(() => {
      validateOriginHeader(malformed, env);
    }).toThrow(AppError);
  });
});

describe('CSRF double-submit validation', () => {
  const env = createTestEnv();

  const reqWith = (cookies: Record<string, string>, header?: string, method = 'POST'): Request =>
    new Request('http://localhost:3000/x', {
      method,
      headers: {
        ...(Object.keys(cookies).length
          ? {
              cookie: Object.entries(cookies)
                .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
                .join('; '),
            }
          : {}),
        ...(header !== undefined ? { 'x-csrf-token': header } : {}),
      },
    });

  it('skips safe methods entirely', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      expect(() => {
        validateCsrfProtection(reqWith({}, undefined, method), env, 'required');
      }).not.toThrow();
    }
  });

  it('in auto mode, skips when no auth cookie is present (bearer API clients)', () => {
    expect(() => {
      validateCsrfProtection(reqWith({}), env, 'auto');
    }).not.toThrow();
  });

  it('in auto mode, enforces the token once an auth cookie is present', () => {
    const cookies = { [env.ACCESS_COOKIE_NAME]: 'some-access-token' };
    expect(() => {
      validateCsrfProtection(reqWith(cookies), env, 'auto');
    }).toThrow(/CSRF/i);
    expect(() => {
      validateCsrfProtection(
        reqWith({ ...cookies, [env.CSRF_COOKIE_NAME]: 'tok-abc' }, 'tok-abc'),
        env,
        'auto',
      );
    }).not.toThrow();
  });

  it('in required mode, enforces the token even with no session cookie', () => {
    expect(() => {
      validateCsrfProtection(reqWith({}), env, 'required');
    }).toThrow(/CSRF/i);
  });

  it('in exempt mode, never enforces', () => {
    expect(() => {
      validateCsrfProtection(reqWith({}), env, 'exempt');
    }).not.toThrow();
  });

  it('rejects mismatched, empty, and length-differing tokens (timing-safe comparison)', () => {
    const base = { [env.ACCESS_COOKIE_NAME]: 'a' };

    // Different value, same length -> timingSafeEqual returns false.
    expect(() => {
      validateCsrfProtection(
        reqWith({ ...base, [env.CSRF_COOKIE_NAME]: 'aaaaaa' }, 'bbbbbb'),
        env,
        'required',
      );
    }).toThrow(/CSRF/i);

    // Different length -> rejected before timingSafeEqual (which would throw).
    expect(() => {
      validateCsrfProtection(
        reqWith({ ...base, [env.CSRF_COOKIE_NAME]: 'short' }, 'muchlongertoken'),
        env,
        'required',
      );
    }).toThrow(/CSRF/i);

    // Empty values are never considered equal.
    expect(() => {
      validateCsrfProtection(reqWith({ ...base, [env.CSRF_COOKIE_NAME]: '' }, ''), env, 'required');
    }).toThrow(/CSRF/i);
  });
});

describe('Request ID generation', () => {
  it('accepts a safe inbound id and replaces an unsafe one with a generated UUID', () => {
    const safe = new Request('http://localhost:3000/x', {
      headers: { 'x-request-id': 'req-trace_12345' },
    });
    expect(resolveRequestId(safe)).toBe('req-trace_12345');

    for (const unsafe of ['bad<script>id', 'a'.repeat(65), 'has space', '']) {
      const req = new Request('http://localhost:3000/x', {
        headers: { 'x-request-id': unsafe },
      });
      const id = resolveRequestId(req);
      expect(id).not.toBe(unsafe);
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
    }
  });

  it('generates a unique id when none is supplied', () => {
    const a = resolveRequestId(new Request('http://localhost:3000/x'));
    const b = resolveRequestId(new Request('http://localhost:3000/x'));
    expect(a).not.toBe(b);
  });
});

describe('Body-size limits and malformed JSON', () => {
  const echo = (env: ReturnType<typeof createTestEnv>) =>
    createApiHandler(
      { requireDb: false, csrfMode: 'exempt', envOverride: env },
      ({ requestId, body }) => nextSuccess(requestId, 200, { echoed: body }),
    );

  it('parses body size units correctly', () => {
    expect(parseBodyLimitToBytes('100kb')).toBe(102_400);
    expect(parseBodyLimitToBytes('1mb')).toBe(1_048_576);
    expect(parseBodyLimitToBytes('512b')).toBe(512);
    expect(parseBodyLimitToBytes('nonsense')).toBe(102_400);
  });

  it('rejects malformed JSON with 400 INVALID_JSON', async () => {
    const env = createTestEnv({ BODY_LIMIT: '1kb' });
    const res = await callRoute(echo(env), {
      method: 'POST',
      path: '/api/v1/echo',
      rawBody: '{"invalid":',
    });
    expect(res.status).toBe(400);
    expect(expectErrorEnvelope(res).error.code).toBe('INVALID_JSON');
  });

  it('rejects oversized payloads with 413 PAYLOAD_TOO_LARGE', async () => {
    const env = createTestEnv({ BODY_LIMIT: '1kb' });
    const res = await callRoute(echo(env), {
      method: 'POST',
      path: '/api/v1/echo',
      body: { payload: 'a'.repeat(2500) },
    });
    expect(res.status).toBe(413);
    expect(expectErrorEnvelope(res).error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('accepts an empty body as an empty object', async () => {
    const env = createTestEnv({ BODY_LIMIT: '1kb' });
    const res = await callRoute(echo(env), {
      method: 'POST',
      path: '/api/v1/echo',
      rawBody: '',
    });
    expect(res.status).toBe(200);
    expect(expectSuccessEnvelope<{ echoed: unknown }>(res).data.echoed).toEqual({});
  });
});

describe('Routing: 404 and 501 responses', () => {
  it('returns 404 ROUTE_NOT_FOUND for unknown endpoints', async () => {
    const env = createTestEnv();
    const handlers = createNotFoundRouteHandlers({ env });
    const res = await callRoute(handlers.GET, { path: '/api/v1/nonexistent' });

    expect(res.status).toBe(404);
    const body = expectErrorEnvelope(res);
    expect(body.error.code).toBe('ROUTE_NOT_FOUND');
    expect(body.error.message).toContain('/api/v1/nonexistent');
    expect(body.meta.requestId).toBeTruthy();
  });

  it('returns 501 NOT_IMPLEMENTED for reserved Phase 1 routes', async () => {
    const env = createTestEnv();
    const handlers = createUnimplementedRouteHandlers({
      groupName: 'Email verification',
      scheduledStage: 'Stage 7',
      env,
    });
    const res = await callRoute(handlers.GET, { path: '/api/v1/auth/verify-email' });

    expect(res.status).toBe(501);
    const body = expectErrorEnvelope(res);
    expect(body.error.code).toBe('NOT_IMPLEMENTED');
    expect(body.error.message).toContain('Stage 7');
  });

  it('runs authentication before a protected stub executes', async () => {
    const env = createTestEnv();
    const handlers = createUnimplementedRouteHandlers({
      groupName: 'Payments',
      scheduledStage: 'Stage 8',
      requireAuth: true,
      allowedRoles: ['admin', 'super_admin'],
      env,
    });
    const res = await callRoute(handlers.GET, { path: '/api/v1/admin/payments' });

    expect(res.status).toBe(401);
    expect(expectErrorEnvelope(res).error.code).toBe('AUTHENTICATION_REQUIRED');
  });
});

describe('Centralized error handling', () => {
  const env = createTestEnv({ NODE_ENV: 'production' });
  const logger = createLogger(env);

  const render = async (res: NextResponse) => ({
    status: res.status,
    body: (await res.json()) as {
      success: boolean;
      error: { code: string; message: string; details?: unknown; stack?: unknown };
      meta: { requestId: string; timestamp: string };
    },
  });

  it('renders AppError with its code and status', async () => {
    const out = await render(
      handleRouteError(
        new AppError(409, 'CONFLICT', 'Resource conflict occurred.'),
        'rid-1',
        logger,
        true,
      ),
    );
    expect(out.status).toBe(409);
    expect(out.body.error).toEqual({
      code: 'CONFLICT',
      message: 'Resource conflict occurred.',
    });
    expect(out.body.meta.requestId).toBe('rid-1');
  });

  it('renders ZodError as VALIDATION_ERROR with field details', async () => {
    const parsed = z.object({ email: z.email() }).safeParse({ email: 'not-an-email' });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;

    const out = await render(handleRouteError(parsed.error, 'rid-2', logger, true));
    expect(out.status).toBe(400);
    expect(out.body.error.code).toBe('VALIDATION_ERROR');
    expect(Array.isArray(out.body.error.details)).toBe(true);
  });

  it('never leaks internals or stack traces for unexpected errors in production', async () => {
    const out = await render(
      handleRouteError(new Error('Sensitive internal database string'), 'rid-3', logger, true),
    );
    expect(out.status).toBe(500);
    expect(out.body.error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(out.body.error.message).toBe('An unexpected internal error occurred.');
    expect(out.body.error.stack).toBeUndefined();
    expect(JSON.stringify(out.body)).not.toContain('Sensitive internal database string');
  });

  it('hides 5xx AppError details in production but keeps 4xx details', async () => {
    const prod = await render(
      handleRouteError(
        new AppError(500, 'BOOM', 'Server failed.', { details: { internal: 'secret-path' } }),
        'rid-4',
        logger,
        true,
      ),
    );
    expect(JSON.stringify(prod.body)).not.toContain('secret-path');

    const clientErr = await render(
      handleRouteError(
        new AppError(400, 'BAD', 'Bad input.', { details: [{ field: 'email' }] }),
        'rid-5',
        logger,
        true,
      ),
    );
    expect(clientErr.body.error.details).toEqual([{ field: 'email' }]);
  });
});

describe('Application security headers (next.config.ts)', () => {
  it('applies hardened headers to every route and disables x-powered-by', async () => {
    expect(nextConfig.poweredByHeader).toBe(false);

    const rules = await nextConfig.headers?.();
    expect(rules).toBeDefined();
    const all = rules?.find((r) => r.source === '/(.*)');
    expect(all).toBeDefined();

    const byKey = new Map(all?.headers.map((h) => [h.key, h.value]));
    expect(byKey.get('X-Content-Type-Options')).toBe('nosniff');
    expect(byKey.get('X-Frame-Options')).toBe('DENY');
    expect(byKey.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(byKey.get('X-DNS-Prefetch-Control')).toBe('off');
    expect(byKey.get('Permissions-Policy')).toContain('camera=()');

    const csp = byKey.get('Content-Security-Policy') ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
  });

  it('keeps native server-only packages external from the bundle', () => {
    expect(nextConfig.serverExternalPackages).toEqual(
      expect.arrayContaining(['argon2', 'mongoose', 'mongodb', 'pino']),
    );
  });
});
