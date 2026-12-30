import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAdminHandlers } from '@/lib/api-handlers/admin.handlers';
import { createAuthHandlers } from '@/lib/api-handlers/auth.handlers';
import { hashPassword } from '@/lib/auth/password.utils';
import { getRuntimeEnv, resetRuntimeEnvForTests, type AppEnv } from '@/lib/config/env';
import { UserModel } from '@/models/user.model';
import { proxy } from '@/proxy';
import { resetTestDatabase, setupTestDatabase, teardownTestDatabase } from './helpers/dbTestEnv';
import {
  CookieJar,
  callRoute,
  expectErrorEnvelope,
  expectSuccessEnvelope,
  type RouteHandler,
  type RouteResponse,
} from './helpers/routeClient';
import { buildTestRawEnv, createTestEnv } from './helpers/testEnv';

const PROD_ORIGIN = 'https://gymmy-backend.vercel.app';
const LEGACY_BETA_ORIGIN = 'https://gymmy-beta.vercel.app';
const DEV_LOCAL_ORIGIN = 'http://localhost:3000';
const EVIL_ORIGIN = 'https://evil.example.com';

let testUri = '';

function buildProdCorsEnv(overrides: Record<string, string | undefined> = {}): AppEnv {
  return createTestEnv({
    NODE_ENV: 'production',
    MONGODB_URI: testUri,
    FRONTEND_URL: PROD_ORIGIN,
    ALLOWED_ORIGINS: PROD_ORIGIN,
    COOKIE_SECURE: 'true',
    COOKIE_SAME_SITE: 'lax',
    ...overrides,
  });
}

/**
 * Populates all 32 variables parsed by `envSchema` in `process.env` with explicit
 * production test values so `dotenv.config({ override: false })` inside `loadEnv()`
 * cannot inherit stale values from a developer `.env` or prior test.
 */
function stubRealProductionProcessEnv(overrides: Record<string, string | undefined> = {}): AppEnv {
  vi.unstubAllEnvs();
  const raw: Record<string, string | undefined> = {
    ...buildTestRawEnv(),
    NODE_ENV: 'production',
    LOG_LEVEL: 'silent',
    MONGODB_URI: testUri,
    ALLOW_ATLAS_DEV_BOOTSTRAP: 'false',
    MONGODB_MAX_POOL_SIZE: '10',
    MONGODB_MIN_POOL_SIZE: '2',
    MONGODB_SERVER_SELECTION_TIMEOUT_MS: '5000',
    MONGODB_SOCKET_TIMEOUT_MS: '20000',
    MONGODB_CONNECT_TIMEOUT_MS: '10000',
    FRONTEND_URL: PROD_ORIGIN,
    ALLOWED_ORIGINS: PROD_ORIGIN,
    JWT_ISSUER: 'gymmy-api',
    JWT_AUDIENCE: 'gymmy-web',
    COOKIE_DOMAIN: '',
    COOKIE_SAME_SITE: 'lax',
    COOKIE_SECURE: 'true',
    ACCESS_COOKIE_NAME: 'gymmy_test_access',
    REFRESH_COOKIE_NAME: 'gymmy_test_refresh',
    CSRF_COOKIE_NAME: 'gymmy_test_csrf',
    RESEND_API_KEY: '',
    EMAIL_FROM: '',
    ...overrides,
  };
  for (const [key, value] of Object.entries(raw)) {
    if (value !== undefined) {
      vi.stubEnv(key, value);
    }
  }
  resetRuntimeEnvForTests();
  return getRuntimeEnv();
}

/**
 * Dispatches a request through `src/proxy.ts` first, applies Next.js's forwarded
 * `x-middleware-request-*` header mutations (specifically `x-request-id`) onto the
 * downstream `NextRequest`, and invokes the actual Next.js `route.ts` handler.
 *
 * Limitation: runs Next.js's `proxy -> route` header contract in-process inside Vitest
 * rather than over an external HTTP socket (`next start`).
 */
async function dispatchThroughProxyPipeline<T = unknown>(
  handler: RouteHandler,
  options: {
    method?: string;
    path: string;
    origin?: string | null;
    headers?: Record<string, string>;
    cookies?: Record<string, string>;
    csrfToken?: string;
    body?: unknown;
  },
): Promise<{
  proxyRequestId: string;
  response: RouteResponse<T>;
}> {
  const method = (options.method ?? 'GET').toUpperCase();
  const fullUrl = options.path.startsWith('http') ? options.path : `${PROD_ORIGIN}${options.path}`;
  const reqHeaders = new Headers(options.headers);
  if (options.origin !== null && !reqHeaders.has('origin')) {
    reqHeaders.set('origin', options.origin ?? PROD_ORIGIN);
  }
  if (options.csrfToken !== undefined) {
    reqHeaders.set('x-csrf-token', options.csrfToken);
  }
  const cookieEntries = Object.entries(options.cookies ?? {}).filter(
    ([, value]) => value !== undefined && value !== '',
  );
  if (cookieEntries.length > 0) {
    reqHeaders.set(
      'cookie',
      cookieEntries.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('; '),
    );
  }

  const initialReq = new NextRequest(fullUrl, { method, headers: reqHeaders });
  const proxyRes = proxy(initialReq);
  const proxyRequestId =
    proxyRes.headers.get('x-middleware-request-x-request-id') ??
    proxyRes.headers.get('x-request-id') ??
    '';

  expect(proxyRequestId).toMatch(/^[A-Za-z0-9._-]{1,64}$/);

  // Apply Next.js `x-middleware-override-headers` & `x-middleware-request-*` contract
  const downstreamHeaders: Record<string, string> = {};
  const overrideList = proxyRes.headers.get('x-middleware-override-headers');
  if (overrideList) {
    for (const rawKey of overrideList.split(',')) {
      const headerName = rawKey.trim().toLowerCase();
      if (!headerName) continue;
      const forwarded = proxyRes.headers.get(`x-middleware-request-${headerName}`);
      if (forwarded !== null) {
        downstreamHeaders[headerName] = forwarded;
      }
    }
  } else {
    for (const [k, v] of Object.entries(options.headers ?? {})) {
      downstreamHeaders[k] = v;
    }
    proxyRes.headers.forEach((value, key) => {
      if (key.startsWith('x-middleware-request-')) {
        const targetKey = key.slice('x-middleware-request-'.length);
        downstreamHeaders[targetKey] = value;
      }
    });
  }
  if (!downstreamHeaders['x-request-id']) {
    downstreamHeaders['x-request-id'] = proxyRequestId;
  }

  const response = await callRoute<T>(handler, {
    method,
    path: fullUrl,
    origin: options.origin,
    headers: downstreamHeaders,
    cookies: options.cookies,
    csrfToken: options.csrfToken,
    body: options.body,
  });

  return { proxyRequestId, response };
}

beforeAll(async () => {
  const ctx = await setupTestDatabase();
  testUri = ctx.uri;
}, 120_000);

afterAll(async () => {
  await teardownTestDatabase();
});

beforeEach(async () => {
  await resetTestDatabase();
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetRuntimeEnvForTests();
});

describe('Production CORS & Super Admin Authentication Lifecycle Regression Suite', () => {
  it('reproduces the Vercel misconfiguration symptom when ALLOWED_ORIGINS omits canonical production origin', async () => {
    const misconfiguredEnv = createTestEnv({
      NODE_ENV: 'production',
      MONGODB_URI: testUri,
      FRONTEND_URL: DEV_LOCAL_ORIGIN,
      ALLOWED_ORIGINS: `${DEV_LOCAL_ORIGIN},${LEGACY_BETA_ORIGIN}`,
      COOKIE_SECURE: 'true',
    });

    const auth = createAuthHandlers({ env: misconfiguredEnv });

    const csrfGet = await callRoute(auth.getCsrf, {
      path: '/api/v1/auth/csrf',
      origin: null,
    });
    expect(csrfGet.status).toBe(200);

    const meGet = await callRoute(auth.me, {
      path: '/api/v1/auth/me',
      origin: null,
    });
    expect(meGet.status).toBe(401);
    expect(expectErrorEnvelope(meGet).error.code).toBe('AUTHENTICATION_REQUIRED');

    const loginPost = await callRoute(auth.login, {
      method: 'POST',
      path: '/api/v1/auth/login',
      origin: PROD_ORIGIN,
      body: { email: 'admin@gymmy.test', password: 'SomePassword!2026' },
    });
    expect(loginPost.status).toBe(403);
    expect(expectErrorEnvelope(loginPost).error.code).toBe('CORS_ORIGIN_DENIED');

    const refreshPost = await callRoute(auth.refresh, {
      method: 'POST',
      path: '/api/v1/auth/refresh',
      origin: PROD_ORIGIN,
    });
    expect(refreshPost.status).toBe(403);
    expect(expectErrorEnvelope(refreshPost).error.code).toBe('CORS_ORIGIN_DENIED');
  });

  it('allows canonical production origin across preflight, CSRF, Super Admin login, dashboard, refresh, and logout', async () => {
    const password = 'ProductionSuperAdmin!2026';
    await UserModel.create({
      name: 'Gymmy Production Super Admin',
      email: 'super@gymmy.test',
      passwordHash: await hashPassword(password),
      role: 'super_admin',
      accountStatus: 'active',
      emailVerified: true,
    });

    const prodEnv = buildProdCorsEnv();
    const auth = createAuthHandlers({ env: prodEnv });
    const admin = createAdminHandlers({ env: prodEnv });

    const preflight = await callRoute(auth.OPTIONS, {
      method: 'OPTIONS',
      path: '/api/v1/auth/login',
      origin: PROD_ORIGIN,
      headers: { 'access-control-request-method': 'POST' },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(PROD_ORIGIN);
    expect(preflight.headers.get('access-control-allow-origin')).not.toBe('*');
    expect(preflight.headers.get('access-control-allow-credentials')).toBe('true');

    const setupRes = await callRoute(auth.getSetupStatus, {
      path: '/api/v1/auth/setup-status',
      origin: null,
    });
    expect(setupRes.status).toBe(200);
    expect(
      expectSuccessEnvelope<{ superAdminExists: boolean }>(setupRes).data.superAdminExists,
    ).toBe(true);

    const jar = new CookieJar();
    const csrfRes = await callRoute(auth.getCsrf, {
      path: '/api/v1/auth/csrf',
      origin: PROD_ORIGIN,
    });
    expect(csrfRes.status).toBe(200);
    expect(csrfRes.headers.get('access-control-allow-origin')).toBe(PROD_ORIGIN);
    const csrfCookieHeader = csrfRes.rawSetCookie.find((c) =>
      c.startsWith(`${prodEnv.CSRF_COOKIE_NAME}=`),
    );
    expect(csrfCookieHeader).toContain('Secure');
    expect(csrfCookieHeader?.toLowerCase()).toContain('samesite=lax');
    expect(csrfCookieHeader).not.toContain('HttpOnly');
    jar.absorb(csrfRes);

    const badLogin = await callRoute(auth.login, {
      method: 'POST',
      path: '/api/v1/auth/login',
      origin: PROD_ORIGIN,
      body: { email: 'super@gymmy.test', password: 'WrongPassword!2026' },
    });
    expect(badLogin.status).toBe(401);
    expect(expectErrorEnvelope(badLogin).error.code).toBe('INVALID_CREDENTIALS');
    expect(badLogin.headers.get('access-control-allow-origin')).toBe(PROD_ORIGIN);
    expect(badLogin.cookies[prodEnv.ACCESS_COOKIE_NAME]).toBeUndefined();

    const loginRes = await callRoute(auth.login, {
      method: 'POST',
      path: '/api/v1/auth/login',
      origin: PROD_ORIGIN,
      body: { email: 'super@gymmy.test', password, rememberMe: true },
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.headers.get('access-control-allow-origin')).toBe(PROD_ORIGIN);
    expect(loginRes.headers.get('access-control-allow-credentials')).toBe('true');

    const accessCookieHeader = loginRes.rawSetCookie.find((c) =>
      c.startsWith(`${prodEnv.ACCESS_COOKIE_NAME}=`),
    );
    const refreshCookieHeader = loginRes.rawSetCookie.find((c) =>
      c.startsWith(`${prodEnv.REFRESH_COOKIE_NAME}=`),
    );
    expect(accessCookieHeader).toContain('HttpOnly');
    expect(accessCookieHeader).toContain('Secure');
    expect(refreshCookieHeader).toContain('HttpOnly');
    expect(refreshCookieHeader).toContain('Secure');

    jar.absorb(loginRes);
    const firstRefreshToken = jar.get(prodEnv.REFRESH_COOKIE_NAME);
    const firstCsrf = jar.get(prodEnv.CSRF_COOKIE_NAME);
    expect(firstRefreshToken).toBeTruthy();
    expect(firstCsrf).toBeTruthy();

    const meRes = await callRoute(auth.me, {
      path: '/api/v1/auth/me',
      origin: null,
      cookies: jar.toObject(),
    });
    expect(meRes.status).toBe(200);
    expect(expectSuccessEnvelope<{ user: { role: string } }>(meRes).data.user.role).toBe(
      'super_admin',
    );

    const overviewRes = await callRoute(admin.getOverview, {
      path: '/api/v1/admin/overview',
      origin: null,
      cookies: jar.toObject(),
    });
    expect(overviewRes.status).toBe(200);

    const badCsrfRefresh = await callRoute(auth.refresh, {
      method: 'POST',
      path: '/api/v1/auth/refresh',
      origin: PROD_ORIGIN,
      cookies: jar.toObject(),
      csrfToken: 'wrong-csrf-token',
    });
    expect(badCsrfRefresh.status).toBe(403);
    expect(expectErrorEnvelope(badCsrfRefresh).error.code).toBe('CSRF_TOKEN_INVALID');

    const refreshRes = await callRoute(auth.refresh, {
      method: 'POST',
      path: '/api/v1/auth/refresh',
      origin: PROD_ORIGIN,
      cookies: jar.toObject(),
      csrfToken: firstCsrf,
      headers: { 'idempotency-key': 'prod-cors-refresh-1' },
    });
    expect(refreshRes.status).toBe(200);
    expect(refreshRes.headers.get('access-control-allow-origin')).toBe(PROD_ORIGIN);
    jar.absorb(refreshRes);
    expect(jar.get(prodEnv.REFRESH_COOKIE_NAME)).not.toBe(firstRefreshToken);

    const logoutRes = await callRoute(auth.logout, {
      method: 'POST',
      path: '/api/v1/auth/logout',
      origin: PROD_ORIGIN,
      cookies: jar.toObject(),
      csrfToken: jar.get(prodEnv.CSRF_COOKIE_NAME),
    });
    expect(logoutRes.status).toBe(200);
    jar.absorb(logoutRes);
    expect(jar.get(prodEnv.ACCESS_COOKIE_NAME)).toBeUndefined();
    expect(jar.get(prodEnv.REFRESH_COOKIE_NAME)).toBeUndefined();

    const postLogoutMe = await callRoute(auth.me, {
      path: '/api/v1/auth/me',
      origin: null,
      cookies: jar.toObject(),
    });
    expect(postLogoutMe.status).toBe(401);
  });

  it('rejects unauthorized external origins and localhost when production allowlist contains only canonical origin', async () => {
    const prodEnv = buildProdCorsEnv();
    const auth = createAuthHandlers({ env: prodEnv });

    for (const disallowedOrigin of [
      EVIL_ORIGIN,
      `${PROD_ORIGIN}.evil.com`,
      'https://evil-gymmy-backend.vercel.app',
      'http://gymmy-backend.vercel.app',
      DEV_LOCAL_ORIGIN,
      LEGACY_BETA_ORIGIN,
    ]) {
      const preflight = await callRoute(auth.OPTIONS, {
        method: 'OPTIONS',
        path: '/api/v1/auth/login',
        origin: disallowedOrigin,
        headers: { 'access-control-request-method': 'POST' },
      });
      expect(preflight.status).toBe(403);
      expect(preflight.headers.get('access-control-allow-origin')).toBeNull();
      expect(preflight.headers.get('access-control-allow-credentials')).toBeNull();
      expect(expectErrorEnvelope(preflight).error.code).toBe('CORS_ORIGIN_DENIED');

      const post = await callRoute(auth.login, {
        method: 'POST',
        path: '/api/v1/auth/login',
        origin: disallowedOrigin,
        body: { email: 'super@gymmy.test', password: 'SomePassword!2026' },
      });
      expect(post.status).toBe(403);
      expect(post.headers.get('access-control-allow-origin')).toBeNull();
      expect(post.headers.get('access-control-allow-credentials')).toBeNull();
      expect(expectErrorEnvelope(post).error.code).toBe('CORS_ORIGIN_DENIED');
    }
  });

  it('permits explicitly configured localhost origin in development mode', async () => {
    const devEnv = createTestEnv({
      NODE_ENV: 'development',
      MONGODB_URI: testUri,
      FRONTEND_URL: DEV_LOCAL_ORIGIN,
      ALLOWED_ORIGINS: DEV_LOCAL_ORIGIN,
    });
    const auth = createAuthHandlers({ env: devEnv });

    const preflight = await callRoute(auth.OPTIONS, {
      method: 'OPTIONS',
      path: '/api/v1/auth/login',
      origin: DEV_LOCAL_ORIGIN,
      headers: { 'access-control-request-method': 'POST' },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(DEV_LOCAL_ORIGIN);
    expect(preflight.headers.get('access-control-allow-credentials')).toBe('true');
  });

  describe('Real Next.js route.ts exports & proxy.ts pipeline (no envOverride)', () => {
    it('propagates proxy request-id and executes real login/refresh/logout/csrf/me/overview routes via process.env', async () => {
      const runtimeEnv = stubRealProductionProcessEnv();
      expect(runtimeEnv.CSRF_COOKIE_NAME).toBe('gymmy_test_csrf');
      expect(runtimeEnv.ACCESS_COOKIE_NAME).toBe('gymmy_test_access');
      expect(runtimeEnv.REFRESH_COOKIE_NAME).toBe('gymmy_test_refresh');

      const password = 'RealPipelineSuperAdmin!2026';
      await UserModel.create({
        name: 'Pipeline Super Admin',
        email: 'pipeline-super@gymmy.test',
        passwordHash: await hashPassword(password),
        role: 'super_admin',
        accountStatus: 'active',
        emailVerified: true,
      });

      const [
        csrfRoute,
        setupStatusRoute,
        loginRoute,
        meRoute,
        refreshRoute,
        logoutRoute,
        overviewRoute,
      ] = await Promise.all([
        import('@/app/api/v1/auth/csrf/route'),
        import('@/app/api/v1/auth/setup-status/route'),
        import('@/app/api/v1/auth/login/route'),
        import('@/app/api/v1/auth/me/route'),
        import('@/app/api/v1/auth/refresh/route'),
        import('@/app/api/v1/auth/logout/route'),
        import('@/app/api/v1/admin/overview/route'),
      ]);

      // 1. Preflight & CSRF through proxy -> route pipeline
      const optRun = await dispatchThroughProxyPipeline(loginRoute.OPTIONS, {
        method: 'OPTIONS',
        path: '/api/v1/auth/login',
        origin: PROD_ORIGIN,
        headers: { 'access-control-request-method': 'POST' },
      });
      expect(optRun.response.status).toBe(204);
      expect(optRun.response.headers.get('x-request-id')).toBe(optRun.proxyRequestId);
      expect(optRun.response.headers.get('access-control-allow-origin')).toBe(PROD_ORIGIN);
      expect(optRun.response.headers.get('access-control-allow-origin')).not.toBe('*');
      expect(optRun.response.headers.get('access-control-allow-credentials')).toBe('true');
      expect(optRun.response.headers.get('access-control-allow-methods')).toContain('POST');
      expect(optRun.response.headers.get('access-control-allow-headers')).toContain('X-CSRF-Token');
      expect(optRun.response.headers.get('access-control-allow-headers')).toContain(
        'Idempotency-Key',
      );

      const jar = new CookieJar();
      const csrfRun = await dispatchThroughProxyPipeline(csrfRoute.GET, {
        path: '/api/v1/auth/csrf',
        origin: PROD_ORIGIN,
      });
      expect(csrfRun.response.status).toBe(200);
      expect(csrfRun.response.headers.get('x-request-id')).toBe(csrfRun.proxyRequestId);
      expect(expectSuccessEnvelope(csrfRun.response).meta.requestId).toBe(csrfRun.proxyRequestId);
      const csrfCookieHeader = csrfRun.response.rawSetCookie.find((c) =>
        c.startsWith(`${runtimeEnv.CSRF_COOKIE_NAME}=`),
      );
      expect(csrfCookieHeader).toContain('Secure');
      expect(csrfCookieHeader?.toLowerCase()).toContain('samesite=lax');
      expect(csrfCookieHeader).not.toContain('HttpOnly');
      jar.absorb(csrfRun.response);

      const setupRun = await dispatchThroughProxyPipeline(setupStatusRoute.GET, {
        path: '/api/v1/auth/setup-status',
        origin: null,
      });
      expect(setupRun.response.status).toBe(200);
      expect(setupRun.response.headers.get('x-request-id')).toBe(setupRun.proxyRequestId);

      // 2. Invalid credentials rejected safely without issuing auth cookies
      const badLoginRun = await dispatchThroughProxyPipeline(loginRoute.POST, {
        method: 'POST',
        path: '/api/v1/auth/login',
        origin: PROD_ORIGIN,
        body: { email: 'pipeline-super@gymmy.test', password: 'WrongPassword!2026' },
      });
      expect(badLoginRun.response.status).toBe(401);
      expect(expectErrorEnvelope(badLoginRun.response).error.code).toBe('INVALID_CREDENTIALS');
      expect(badLoginRun.response.cookies[runtimeEnv.ACCESS_COOKIE_NAME]).toBeUndefined();
      expect(badLoginRun.response.cookies[runtimeEnv.REFRESH_COOKIE_NAME]).toBeUndefined();

      // 3. Super Admin login through proxy -> real POST route export
      const loginRun = await dispatchThroughProxyPipeline(loginRoute.POST, {
        method: 'POST',
        path: '/api/v1/auth/login',
        origin: PROD_ORIGIN,
        body: { email: 'pipeline-super@gymmy.test', password, rememberMe: true },
      });
      expect(loginRun.response.status).toBe(200);
      expect(loginRun.response.headers.get('x-request-id')).toBe(loginRun.proxyRequestId);
      expect(expectSuccessEnvelope(loginRun.response).meta.requestId).toBe(loginRun.proxyRequestId);
      expect(loginRun.response.headers.get('access-control-allow-origin')).toBe(PROD_ORIGIN);
      expect(loginRun.response.headers.get('access-control-allow-origin')).not.toBe('*');
      expect(loginRun.response.headers.get('access-control-allow-credentials')).toBe('true');

      const accessHeader = loginRun.response.rawSetCookie.find((c) =>
        c.startsWith(`${runtimeEnv.ACCESS_COOKIE_NAME}=`),
      );
      const refreshHeader = loginRun.response.rawSetCookie.find((c) =>
        c.startsWith(`${runtimeEnv.REFRESH_COOKIE_NAME}=`),
      );
      expect(accessHeader).toContain('HttpOnly');
      expect(accessHeader).toContain('Secure');
      expect(refreshHeader).toContain('HttpOnly');
      expect(refreshHeader).toContain('Secure');

      jar.absorb(loginRun.response);
      expect(jar.get(runtimeEnv.CSRF_COOKIE_NAME)).toBeTruthy();

      // 4. Authenticated /me and /admin/overview
      const meRun = await dispatchThroughProxyPipeline(meRoute.GET, {
        path: '/api/v1/auth/me',
        origin: null,
        cookies: jar.toObject(),
      });
      expect(meRun.response.status).toBe(200);
      expect(meRun.response.headers.get('x-request-id')).toBe(meRun.proxyRequestId);

      const overviewRun = await dispatchThroughProxyPipeline(overviewRoute.GET, {
        path: '/api/v1/admin/overview',
        origin: null,
        cookies: jar.toObject(),
      });
      expect(overviewRun.response.status).toBe(200);
      expect(overviewRun.response.headers.get('x-request-id')).toBe(overviewRun.proxyRequestId);

      // 5. CSRF mismatch must be rejected on real /refresh route export
      const badCsrfRefresh = await dispatchThroughProxyPipeline(refreshRoute.POST, {
        method: 'POST',
        path: '/api/v1/auth/refresh',
        origin: PROD_ORIGIN,
        cookies: jar.toObject(),
        csrfToken: 'forged-csrf-token',
      });
      expect(badCsrfRefresh.response.status).toBe(403);
      expect(expectErrorEnvelope(badCsrfRefresh.response).error.code).toBe('CSRF_TOKEN_INVALID');

      // 6. Valid refresh rotation using dynamic runtimeEnv cookie name
      const previousRefresh = jar.get(runtimeEnv.REFRESH_COOKIE_NAME);
      const refreshRun = await dispatchThroughProxyPipeline(refreshRoute.POST, {
        method: 'POST',
        path: '/api/v1/auth/refresh',
        origin: PROD_ORIGIN,
        cookies: jar.toObject(),
        csrfToken: jar.get(runtimeEnv.CSRF_COOKIE_NAME),
        headers: { 'idempotency-key': 'real-route-refresh-1' },
      });
      expect(refreshRun.response.status).toBe(200);
      expect(refreshRun.response.headers.get('x-request-id')).toBe(refreshRun.proxyRequestId);
      expect(refreshRun.response.headers.get('access-control-allow-origin')).toBe(PROD_ORIGIN);
      jar.absorb(refreshRun.response);
      expect(jar.get(runtimeEnv.REFRESH_COOKIE_NAME)).not.toBe(previousRefresh);

      // 7. Unauthorized external origin rejected through real proxy -> route pipeline
      const foreignLogin = await dispatchThroughProxyPipeline(loginRoute.POST, {
        method: 'POST',
        path: '/api/v1/auth/login',
        origin: EVIL_ORIGIN,
        body: { email: 'pipeline-super@gymmy.test', password },
      });
      expect(foreignLogin.response.status).toBe(403);
      expect(foreignLogin.response.headers.get('access-control-allow-origin')).toBeNull();
      expect(foreignLogin.response.headers.get('access-control-allow-credentials')).toBeNull();
      expect(expectErrorEnvelope(foreignLogin.response).error.code).toBe('CORS_ORIGIN_DENIED');

      // 8. Logout invalidates session via real POST /logout route export and clears cookies cleanly
      const activeRefreshBeforeLogout = jar.get(runtimeEnv.REFRESH_COOKIE_NAME);
      expect(activeRefreshBeforeLogout).toBeTruthy();

      const logoutRun = await dispatchThroughProxyPipeline(logoutRoute.POST, {
        method: 'POST',
        path: '/api/v1/auth/logout',
        origin: PROD_ORIGIN,
        cookies: jar.toObject(),
        csrfToken: jar.get(runtimeEnv.CSRF_COOKIE_NAME),
      });
      expect(logoutRun.response.status).toBe(200);
      expect(logoutRun.response.headers.get('x-request-id')).toBe(logoutRun.proxyRequestId);

      const clearedAccess = logoutRun.response.rawSetCookie.find((c) =>
        c.startsWith(`${runtimeEnv.ACCESS_COOKIE_NAME}=`),
      );
      const clearedRefresh = logoutRun.response.rawSetCookie.find((c) =>
        c.startsWith(`${runtimeEnv.REFRESH_COOKIE_NAME}=`),
      );
      const clearedCsrf = logoutRun.response.rawSetCookie.find((c) =>
        c.startsWith(`${runtimeEnv.CSRF_COOKIE_NAME}=`),
      );
      expect(clearedAccess).toContain('HttpOnly');
      expect(clearedAccess).toContain('Secure');
      expect(clearedAccess?.toLowerCase()).toContain('samesite=lax');
      expect(clearedAccess).toContain('Max-Age=0');
      expect(clearedRefresh).toContain('HttpOnly');
      expect(clearedRefresh).toContain('Secure');
      expect(clearedRefresh?.toLowerCase()).toContain('samesite=lax');
      expect(clearedRefresh).toContain('Path=/api/v1/auth');
      expect(clearedRefresh).toContain('Max-Age=0');
      expect(clearedCsrf).not.toContain('HttpOnly');
      expect(clearedCsrf).toContain('Secure');
      expect(clearedCsrf?.toLowerCase()).toContain('samesite=lax');
      expect(clearedCsrf).toContain('Max-Age=0');

      jar.absorb(logoutRun.response);
      expect(jar.get(runtimeEnv.ACCESS_COOKIE_NAME)).toBeUndefined();
      expect(jar.get(runtimeEnv.REFRESH_COOKIE_NAME)).toBeUndefined();
      expect(jar.get(runtimeEnv.CSRF_COOKIE_NAME)).toBeUndefined();

      const postLogoutMe = await dispatchThroughProxyPipeline(meRoute.GET, {
        path: '/api/v1/auth/me',
        origin: null,
        cookies: jar.toObject(),
      });
      expect(postLogoutMe.response.status).toBe(401);

      // 9. Attempt refresh with the pre-logout active refresh token -> rejected as SESSION_REVOKED
      const loggedOutRefreshAttempt = await dispatchThroughProxyPipeline(refreshRoute.POST, {
        method: 'POST',
        path: '/api/v1/auth/refresh',
        origin: PROD_ORIGIN,
        cookies: {
          [runtimeEnv.REFRESH_COOKIE_NAME]: activeRefreshBeforeLogout ?? '',
          [runtimeEnv.CSRF_COOKIE_NAME]: 'post-logout-csrf',
        },
        csrfToken: 'post-logout-csrf',
        headers: { 'idempotency-key': 'real-route-post-logout-1' },
      });
      expect(loggedOutRefreshAttempt.response.status).toBe(401);
      expect(expectErrorEnvelope(loggedOutRefreshAttempt.response).error.code).toBe(
        'SESSION_REVOKED',
      );

      // 10. Replaying the previously rotated refresh token is rejected with family revocation
      const replayPreviousRefresh = await dispatchThroughProxyPipeline(refreshRoute.POST, {
        method: 'POST',
        path: '/api/v1/auth/refresh',
        origin: PROD_ORIGIN,
        cookies: {
          [runtimeEnv.REFRESH_COOKIE_NAME]: previousRefresh ?? '',
          [runtimeEnv.CSRF_COOKIE_NAME]: 'replay-csrf',
        },
        csrfToken: 'replay-csrf',
        headers: { 'idempotency-key': 'real-route-replay-1' },
      });
      expect(replayPreviousRefresh.response.status).toBe(401);
      expect(expectErrorEnvelope(replayPreviousRefresh.response).error.code).toBe(
        'REFRESH_TOKEN_REUSED',
      );
    });

    it('re-reads reset process.env without stale cache when ALLOWED_ORIGINS omits production origin', async () => {
      // First warm global runtime env cache with canonical production origin
      stubRealProductionProcessEnv({ ALLOWED_ORIGINS: PROD_ORIGIN });
      const [loginRoute, refreshRoute] = await Promise.all([
        import('@/app/api/v1/auth/login/route'),
        import('@/app/api/v1/auth/refresh/route'),
      ]);
      const validPreflight = await dispatchThroughProxyPipeline(loginRoute.OPTIONS, {
        method: 'OPTIONS',
        path: '/api/v1/auth/login',
        origin: PROD_ORIGIN,
        headers: { 'access-control-request-method': 'POST' },
      });
      expect(validPreflight.response.status).toBe(204);

      // Now reset runtime env cache and replace process.env with misconfigured origins on SAME route module instances
      stubRealProductionProcessEnv({
        FRONTEND_URL: DEV_LOCAL_ORIGIN,
        ALLOWED_ORIGINS: `${DEV_LOCAL_ORIGIN},${LEGACY_BETA_ORIGIN}`,
      });

      const loginPost = await dispatchThroughProxyPipeline(loginRoute.POST, {
        method: 'POST',
        path: '/api/v1/auth/login',
        origin: PROD_ORIGIN,
        body: { email: 'admin@gymmy.test', password: 'SomePassword!2026' },
      });
      expect(loginPost.response.status).toBe(403);
      expect(expectErrorEnvelope(loginPost.response).error.code).toBe('CORS_ORIGIN_DENIED');

      const refreshPost = await dispatchThroughProxyPipeline(refreshRoute.POST, {
        method: 'POST',
        path: '/api/v1/auth/refresh',
        origin: PROD_ORIGIN,
      });
      expect(refreshPost.response.status).toBe(403);
      expect(expectErrorEnvelope(refreshPost.response).error.code).toBe('CORS_ORIGIN_DENIED');
    });
  });
});
