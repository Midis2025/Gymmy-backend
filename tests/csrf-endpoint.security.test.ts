import { describe, expect, it } from 'vitest';
import { createAuthHandlers } from '@/lib/api-handlers/auth.handlers';
import { createTestEnv, TEST_ORIGIN } from './helpers/testEnv';
import { callRoute, expectErrorEnvelope, expectSuccessEnvelope } from './helpers/routeClient';

/**
 * Direct coverage for `GET /api/v1/auth/csrf`, the endpoint the admin console calls first.
 *
 * CSRF *validation* was already well covered, but the issuing endpoint itself was only ever
 * used as a fixture by other suites - nothing asserted the token's properties or the cookie's
 * attributes. Since the browser must be able to read this cookie, a mistake here either breaks
 * every state-changing request or silently removes the protection.
 */

function csrfCookieAttributes(raw: string[], cookieName: string): string {
  const entry = raw.find((c) => c.startsWith(`${cookieName}=`));
  expect(entry, `expected a ${cookieName} cookie`).toBeDefined();
  return entry as string;
}

describe('GET /api/v1/auth/csrf', () => {
  it('issues a high-entropy token and returns it in the success envelope', async () => {
    const env = createTestEnv();
    const handlers = createAuthHandlers({ env });

    const res = await callRoute(handlers.getCsrf, { path: '/api/v1/auth/csrf' });

    expect(res.status).toBe(200);
    const { data } = expectSuccessEnvelope<{ csrfToken: string }>(res);
    // 32 random bytes, base64url-encoded.
    expect(data.csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('sets the token as a cookie the browser can read, scoped to the whole site', async () => {
    const env = createTestEnv();
    const handlers = createAuthHandlers({ env });

    const res = await callRoute(handlers.getCsrf, { path: '/api/v1/auth/csrf' });
    const { data } = expectSuccessEnvelope<{ csrfToken: string }>(res);
    const cookie = csrfCookieAttributes(res.rawSetCookie, env.CSRF_COOKIE_NAME);

    expect(res.cookies[env.CSRF_COOKIE_NAME]).toBe(data.csrfToken);
    // Double-submit requires client-side JavaScript to echo the value into a header, so this
    // single cookie must NOT be HttpOnly - unlike the access and refresh cookies.
    expect(cookie).not.toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });

  it('marks the cookie Secure when cookies are configured as secure', async () => {
    const env = createTestEnv({ COOKIE_SECURE: 'true' });
    const handlers = createAuthHandlers({ env });

    const res = await callRoute(handlers.getCsrf, { path: '/api/v1/auth/csrf' });

    expect(csrfCookieAttributes(res.rawSetCookie, env.CSRF_COOKIE_NAME)).toMatch(/Secure/);
  });

  it('issues a distinct token on every call', async () => {
    const env = createTestEnv();
    const handlers = createAuthHandlers({ env });

    const tokens = new Set<string>();
    for (let i = 0; i < 5; i++) {
      const res = await callRoute(handlers.getCsrf, { path: '/api/v1/auth/csrf' });
      tokens.add(expectSuccessEnvelope<{ csrfToken: string }>(res).data.csrfToken);
    }

    expect(tokens.size).toBe(5);
  });

  it('serves without a database, so it stays available during a database outage', async () => {
    const env = createTestEnv();
    const handlers = createAuthHandlers({ env });

    // `requireDb: false`: no connection is established, and none is needed. This is why a 500
    // here could never have been a database fault.
    const res = await callRoute(handlers.getCsrf, { path: '/api/v1/auth/csrf' });

    expect(res.status).toBe(200);
  });

  it('issues a token that is actually accepted by a later state-changing request', async () => {
    const env = createTestEnv();
    const handlers = createAuthHandlers({ env });

    const issued = await callRoute(handlers.getCsrf, { path: '/api/v1/auth/csrf' });
    const { csrfToken } = expectSuccessEnvelope<{ csrfToken: string }>(issued).data;

    // `initial-setup` uses csrfMode 'required', so it rejects a request whose cookie and header
    // do not match. Reaching any status other than CSRF_TOKEN_INVALID proves the issued pair
    // satisfied the double-submit check.
    const accepted = await callRoute(handlers.initialSetup, {
      method: 'POST',
      path: '/api/v1/auth/initial-setup',
      origin: TEST_ORIGIN,
      cookies: { [env.CSRF_COOKIE_NAME]: csrfToken },
      headers: { 'x-csrf-token': csrfToken },
      body: { email: 'probe@example.com', password: 'Str0ng-Passw0rd!x', name: 'Probe User' },
    });

    expect(accepted.status).not.toBe(403);

    const rejected = await callRoute(handlers.initialSetup, {
      method: 'POST',
      path: '/api/v1/auth/initial-setup',
      origin: TEST_ORIGIN,
      cookies: { [env.CSRF_COOKIE_NAME]: csrfToken },
      headers: { 'x-csrf-token': `${csrfToken.slice(0, -1)}X` },
      body: { email: 'probe@example.com', password: 'Str0ng-Passw0rd!x', name: 'Probe User' },
    });

    expect(rejected.status).toBe(403);
    expect(expectErrorEnvelope(rejected).error.code).toBe('CSRF_TOKEN_INVALID');
  });
});
