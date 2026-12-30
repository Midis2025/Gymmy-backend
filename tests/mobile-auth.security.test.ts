import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuthHandlers } from '@/lib/api-handlers/auth.handlers';
import { createBillingHandlers } from '@/lib/api-handlers/billing.handlers';
import { createMemberHandlers } from '@/lib/api-handlers/member.handlers';
import { createUserHandlers } from '@/lib/api-handlers/users.handlers';
import { hashPassword } from '@/lib/auth/password.utils';
import type { AppEnv } from '@/lib/config/env';
import { SessionModel } from '@/models/session.model';
import { UserModel } from '@/models/user.model';
import { resetTestDatabase, setupTestDatabase, teardownTestDatabase } from './helpers/dbTestEnv';
import {
  CookieJar,
  callRoute,
  expectErrorEnvelope,
  expectSuccessEnvelope,
} from './helpers/routeClient';

let baseEnv: AppEnv;

interface MobileTokensDto {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  accessExpiresIn: string;
  accessExpiresInSeconds: number;
  rememberMe: boolean;
}

beforeAll(async () => {
  const ctx = await setupTestDatabase();
  baseEnv = ctx.env;
}, 120_000);

afterAll(async () => {
  await teardownTestDatabase();
});

beforeEach(async () => {
  await resetTestDatabase();
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Native Mobile Authentication Security (X-Client-Platform: mobile)', () => {
  it('supports mobile registration with restrictedSession, Bearer access, and zero cookies', async () => {
    const auth = createAuthHandlers({ env: baseEnv });
    const member = createMemberHandlers({ env: baseEnv });
    const billing = createBillingHandlers({ env: baseEnv });

    const regRes = await callRoute(auth.register, {
      method: 'POST',
      path: '/api/v1/auth/register',
      origin: null,
      headers: { 'x-client-platform': 'mobile' },
      body: {
        name: 'Mobile Member',
        email: 'mobile-member@example.com',
        password: 'MobileStrongPass!2026',
        confirmPassword: 'MobileStrongPass!2026',
      },
    });

    expect(regRes.status).toBe(201);
    expect(regRes.rawSetCookie).toHaveLength(0);
    expect(regRes.headers.get('x-csrf-token')).toBeNull();

    const regData = expectSuccessEnvelope<{
      user: { id: string; role: string; emailVerified: boolean; accountStatus: string };
      verificationRequired: boolean;
      restrictedSession: boolean;
      csrfToken?: string;
      tokens: MobileTokensDto;
    }>(regRes).data;

    expect(regData.verificationRequired).toBe(true);
    expect(regData.restrictedSession).toBe(true);
    expect(regData.csrfToken).toBeUndefined();
    expect(regData.user.role).toBe('member');
    expect(regData.user.emailVerified).toBe(false);
    expect(regData.tokens.tokenType).toBe('Bearer');
    expect(regData.tokens.accessToken.length).toBeGreaterThan(20);
    expect(regData.tokens.refreshToken.length).toBeGreaterThan(20);
    expect(regData.tokens.accessExpiresInSeconds).toBeGreaterThan(0);

    // Bearer access works on /auth/me and /member/overview without cookies or CSRF tokens.
    const meRes = await callRoute(auth.me, {
      method: 'GET',
      path: '/api/v1/auth/me',
      origin: null,
      headers: {
        'x-client-platform': 'mobile',
        authorization: `Bearer ${regData.tokens.accessToken}`,
      },
    });
    expect(meRes.status).toBe(200);
    const meData = expectSuccessEnvelope<{
      user: { id: string; email: string };
      entitlement: {
        state: string;
        canStartTrial: boolean;
        canEnrollPrograms: boolean;
        canLogManualWorkouts: boolean;
      };
    }>(meRes).data;
    expect(meData.user.id).toBe(regData.user.id);
    expect(meData.entitlement.state).toBe('restricted');
    expect(meData.entitlement.canStartTrial).toBe(false);
    expect(meData.entitlement.canEnrollPrograms).toBe(false);
    expect(meData.entitlement.canLogManualWorkouts).toBe(true);

    const overviewRes = await callRoute(member.getOverview, {
      method: 'GET',
      path: '/api/v1/member/overview',
      origin: null,
      headers: {
        'x-client-platform': 'mobile',
        authorization: `Bearer ${regData.tokens.accessToken}`,
      },
    });
    expect(overviewRes.status).toBe(200);

    // Restricted mobile session must still be refused privileged endpoints.
    const trialRes = await callRoute(billing.startTrial, {
      method: 'POST',
      path: '/api/v1/member/membership/trial',
      origin: null,
      headers: {
        'x-client-platform': 'mobile',
        authorization: `Bearer ${regData.tokens.accessToken}`,
      },
      body: {},
    });
    expect(trialRes.status).toBe(403);
    expect(expectErrorEnvelope(trialRes).error.code).toBe('EMAIL_VERIFICATION_REQUIRED');

    // Refreshing an unverified member preserves restrictedSession: true on mobile.
    const restrictedRefresh = await callRoute(auth.refresh, {
      method: 'POST',
      path: '/api/v1/auth/refresh',
      origin: null,
      headers: { 'x-client-platform': 'mobile' },
      body: { refreshToken: regData.tokens.refreshToken },
    });
    expect(restrictedRefresh.status).toBe(200);
    expect(restrictedRefresh.rawSetCookie).toHaveLength(0);
    const refreshedData = expectSuccessEnvelope<{
      restrictedSession: boolean;
      tokens: MobileTokensDto;
    }>(restrictedRefresh).data;
    expect(refreshedData.restrictedSession).toBe(true);
  });

  it('keeps browser web auth cookie-only across register, login, refresh, changePassword, and logout', async () => {
    const auth = createAuthHandlers({ env: baseEnv });
    const billing = createBillingHandlers({ env: baseEnv });
    const jar = new CookieJar();

    const regRes = await callRoute(auth.register, {
      method: 'POST',
      path: '/api/v1/auth/register',
      headers: { 'x-client-platform': 'web' },
      body: {
        name: 'Web Member',
        email: 'web-member@example.com',
        password: 'WebStrongPass!2026',
        confirmPassword: 'WebStrongPass!2026',
      },
    });
    expect(regRes.status).toBe(201);
    expect(regRes.rawSetCookie.length).toBeGreaterThanOrEqual(3);
    jar.absorb(regRes);
    const regData = expectSuccessEnvelope<{
      tokens?: unknown;
      csrfToken: string;
      restrictedSession: boolean;
    }>(regRes).data;
    expect(regData.tokens).toBeUndefined();
    expect(regData.restrictedSession).toBe(true);
    expect(typeof regData.csrfToken).toBe('string');

    // Browser restricted session cannot activate trial either.
    const restrictedWebTrial = await callRoute(billing.startTrial, {
      method: 'POST',
      path: '/api/v1/member/membership/trial',
      cookies: jar.toObject(),
      csrfToken: regData.csrfToken,
      body: {},
    });
    expect(restrictedWebTrial.status).toBe(403);
    expect(expectErrorEnvelope(restrictedWebTrial).error.code).toBe('EMAIL_VERIFICATION_REQUIRED');

    // Browser refresh must never read refreshToken from JSON body when cookies are absent.
    const bodyRefreshAttempt = await callRoute(auth.refresh, {
      method: 'POST',
      path: '/api/v1/auth/refresh',
      body: { refreshToken: 'a'.repeat(32) },
    });
    expect(bodyRefreshAttempt.status).toBe(401);
    expect(expectErrorEnvelope(bodyRefreshAttempt).error.code).toBe('REFRESH_TOKEN_MISSING');

    // Browser refresh using HttpOnly cookies + CSRF succeeds without exposing tokens in JSON.
    const webRefresh = await callRoute(auth.refresh, {
      method: 'POST',
      path: '/api/v1/auth/refresh',
      cookies: jar.toObject(),
      csrfToken: regData.csrfToken,
      body: {},
    });
    expect(webRefresh.status).toBe(200);
    expect(webRefresh.rawSetCookie.length).toBeGreaterThanOrEqual(3);
    jar.absorb(webRefresh);
    const webRefreshData = expectSuccessEnvelope<{
      tokens?: unknown;
      csrfToken: string;
      restrictedSession: boolean;
    }>(webRefresh).data;
    expect(webRefreshData.tokens).toBeUndefined();
    expect(webRefreshData.restrictedSession).toBe(true);

    // Browser changePassword rotates cookies + CSRF without returning tokens in JSON.
    const webPwdRes = await callRoute(auth.changePassword, {
      method: 'POST',
      path: '/api/v1/auth/change-password',
      cookies: jar.toObject(),
      csrfToken: webRefreshData.csrfToken,
      body: {
        currentPassword: 'WebStrongPass!2026',
        newPassword: 'WebUpdatedPass!2026',
        confirmNewPassword: 'WebUpdatedPass!2026',
      },
    });
    expect(webPwdRes.status).toBe(200);
    expect(webPwdRes.rawSetCookie.length).toBeGreaterThanOrEqual(3);
    const prevJar = { ...jar.toObject() };
    const prevCsrf = webRefreshData.csrfToken;
    jar.absorb(webPwdRes);
    const webPwdData = expectSuccessEnvelope<{ tokens?: unknown; csrfToken: string }>(
      webPwdRes,
    ).data;
    expect(webPwdData.tokens).toBeUndefined();

    // Previous browser session cookie can no longer call /me after change-password.
    const staleWebMe = await callRoute(auth.me, {
      method: 'GET',
      path: '/api/v1/auth/me',
      cookies: prevJar,
    });
    expect(staleWebMe.status).toBe(401);

    // Browser logout clears cookies and rejects subsequent login with old password.
    const webLogout = await callRoute(auth.logout, {
      method: 'POST',
      path: '/api/v1/auth/logout',
      cookies: jar.toObject(),
      csrfToken: webPwdData.csrfToken,
      body: {},
    });
    expect(webLogout.status).toBe(200);
    expect(webLogout.cookies[baseEnv.ACCESS_COOKIE_NAME]).toBe('');
    expect(webLogout.cookies[baseEnv.REFRESH_COOKIE_NAME]).toBe('');

    const oldPwdLogin = await callRoute(auth.login, {
      method: 'POST',
      path: '/api/v1/auth/login',
      body: { email: 'web-member@example.com', password: 'WebStrongPass!2026' },
    });
    expect(oldPwdLogin.status).toBe(401);

    const newPwdLogin = await callRoute(auth.login, {
      method: 'POST',
      path: '/api/v1/auth/login',
      body: { email: 'web-member@example.com', password: 'WebUpdatedPass!2026' },
    });
    expect(newPwdLogin.status).toBe(200);
    const loginData = expectSuccessEnvelope<{ tokens?: unknown }>(newPwdLogin).data;
    expect(loginData.tokens).toBeUndefined();
    void prevCsrf;
  });

  it('rejects unverified admin login identically on both web and mobile', async () => {
    const auth = createAuthHandlers({ env: baseEnv });
    await UserModel.create({
      name: 'Pending Admin',
      email: 'pending-admin@example.com',
      passwordHash: await hashPassword('AdminStrongPass!2026'),
      role: 'admin',
      accountStatus: 'active',
      emailVerified: false,
    });

    const webRes = await callRoute(auth.login, {
      method: 'POST',
      path: '/api/v1/auth/login',
      body: { email: 'pending-admin@example.com', password: 'AdminStrongPass!2026' },
    });
    expect(webRes.status).toBe(403);
    expect(expectErrorEnvelope(webRes).error.code).toBe('EMAIL_VERIFICATION_REQUIRED');

    const mobileRes = await callRoute(auth.login, {
      method: 'POST',
      path: '/api/v1/auth/login',
      origin: null,
      headers: { 'x-client-platform': 'mobile' },
      body: { email: 'pending-admin@example.com', password: 'AdminStrongPass!2026' },
    });
    expect(mobileRes.status).toBe(403);
    expect(mobileRes.rawSetCookie).toHaveLength(0);
    expect(expectErrorEnvelope(mobileRes).error.code).toBe('EMAIL_VERIFICATION_REQUIRED');
  });

  it('rejects invalid X-Client-Platform headers and malformed refresh/logout payloads', async () => {
    const auth = createAuthHandlers({ env: baseEnv });

    for (const badPlatform of ['desktop', '   ', 'ios-app']) {
      const res = await callRoute(auth.login, {
        method: 'POST',
        path: '/api/v1/auth/login',
        origin: null,
        headers: { 'x-client-platform': badPlatform },
        body: { email: 'nobody@example.com', password: 'SomePassword123!' },
      });
      expect(res.status).toBe(400);
      expect(expectErrorEnvelope(res).error.code).toBe('INVALID_CLIENT_PLATFORM');
    }

    // Mobile refresh must reject missing token, short token, and non-string token.
    for (const badBody of [{}, { refreshToken: 'short' }, { refreshToken: 12345 }]) {
      const res = await callRoute(auth.refresh, {
        method: 'POST',
        path: '/api/v1/auth/refresh',
        origin: null,
        headers: { 'x-client-platform': 'mobile' },
        body: badBody,
      });
      expect(res.status).toBe(400);
      expect(res.rawSetCookie).toHaveLength(0);
    }

    // Cookie-only mobile refresh attempts without CSRF must be blocked with 403.
    const cookieOnlyRes = await callRoute(auth.refresh, {
      method: 'POST',
      path: '/api/v1/auth/refresh',
      origin: null,
      headers: { 'x-client-platform': 'mobile' },
      cookies: { [baseEnv.REFRESH_COOKIE_NAME]: 'c'.repeat(32) },
      body: { refreshToken: 'a'.repeat(40) },
    });
    expect(cookieOnlyRes.status).toBe(403);
    expect(cookieOnlyRes.rawSetCookie).toHaveLength(0);

    // Mobile logout rejects malformed token or unknown properties cleanly.
    const badLogout = await callRoute(auth.logout, {
      method: 'POST',
      path: '/api/v1/auth/logout',
      origin: null,
      headers: { 'x-client-platform': 'mobile' },
      body: { refreshToken: 'short', extra: true },
    });
    expect(badLogout.status).toBe(400);
  });

  it('handles concurrent mobile refresh requests safely and revokes family on token reuse', async () => {
    const auth = createAuthHandlers({ env: baseEnv });
    const passwordHash = await hashPassword('MemberVerified!2026');
    const user = await UserModel.create({
      name: 'Verified Mobile',
      email: 'verified-mobile@example.com',
      passwordHash,
      role: 'member',
      accountStatus: 'active',
      emailVerified: true,
    });

    const loginRes = await callRoute(auth.login, {
      method: 'POST',
      path: '/api/v1/auth/login',
      origin: null,
      headers: { 'x-client-platform': ' Mobile ' },
      body: {
        email: 'verified-mobile@example.com',
        password: 'MemberVerified!2026',
        rememberMe: true,
      },
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.rawSetCookie).toHaveLength(0);
    const loginData = expectSuccessEnvelope<{
      restrictedSession: boolean;
      tokens: MobileTokensDto;
    }>(loginRes).data;
    expect(loginData.restrictedSession).toBe(false);
    expect(loginData.tokens.rememberMe).toBe(true);

    // Fire two concurrent refresh requests with different idempotency keys using the same token.
    const [raceA, raceB] = await Promise.all([
      callRoute(auth.refresh, {
        method: 'POST',
        path: '/api/v1/auth/refresh',
        origin: null,
        headers: {
          'x-client-platform': 'mobile',
          'idempotency-key': 'mobile-race-key-aaaa',
        },
        body: { refreshToken: loginData.tokens.refreshToken },
      }),
      callRoute(auth.refresh, {
        method: 'POST',
        path: '/api/v1/auth/refresh',
        origin: null,
        headers: {
          'x-client-platform': 'mobile',
          'idempotency-key': 'mobile-race-key-bbbb',
        },
        body: { refreshToken: loginData.tokens.refreshToken },
      }),
    ]);

    const statuses = [raceA.status, raceB.status].sort((a, b) => a - b);
    expect(statuses[0]).toBe(200);
    expect(statuses[1]).toBeGreaterThanOrEqual(400);
    expect(raceA.rawSetCookie).toHaveLength(0);
    expect(raceB.rawSetCookie).toHaveLength(0);
    expect(
      await SessionModel.countDocuments({
        userId: user._id,
        rotationStatus: 'active',
        revokedAt: null,
      }),
    ).toBeLessThanOrEqual(1);

    // Fresh login for deterministic idempotent-recovery and replay-revocation verification.
    await SessionModel.deleteMany({ userId: user._id });
    const login2Res = await callRoute(auth.login, {
      method: 'POST',
      path: '/api/v1/auth/login',
      origin: null,
      headers: { 'x-client-platform': 'mobile' },
      body: {
        email: 'verified-mobile@example.com',
        password: 'MemberVerified!2026',
        rememberMe: true,
      },
    });
    expect(login2Res.status).toBe(200);
    const login2Data = expectSuccessEnvelope<{ tokens: MobileTokensDto }>(login2Res).data;

    const winner = await callRoute(auth.refresh, {
      method: 'POST',
      path: '/api/v1/auth/refresh',
      origin: null,
      headers: {
        'x-client-platform': 'mobile',
        'idempotency-key': 'mobile-idem-key-1111',
      },
      body: { refreshToken: login2Data.tokens.refreshToken },
    });
    expect(winner.status).toBe(200);
    const winnerData = expectSuccessEnvelope<{ tokens: MobileTokensDto }>(winner).data;
    expect(winnerData.tokens.refreshToken).not.toBe(login2Data.tokens.refreshToken);

    // Same idempotency key recovers safely without rotating a second session.
    const idempotentRetry = await callRoute(auth.refresh, {
      method: 'POST',
      path: '/api/v1/auth/refresh',
      origin: null,
      headers: {
        'x-client-platform': 'mobile',
        'idempotency-key': 'mobile-idem-key-1111',
      },
      body: { refreshToken: login2Data.tokens.refreshToken },
    });
    expect(idempotentRetry.status).toBe(200);
    expect(
      await SessionModel.countDocuments({
        userId: user._id,
        rotationStatus: 'active',
        revokedAt: null,
      }),
    ).toBe(1);

    // Advance one more legitimate rotation so winner token becomes old, then replay it.
    const nextRotation = await callRoute(auth.refresh, {
      method: 'POST',
      path: '/api/v1/auth/refresh',
      origin: null,
      headers: {
        'x-client-platform': 'mobile',
        'idempotency-key': 'mobile-next-rotation-1',
      },
      body: { refreshToken: winnerData.tokens.refreshToken },
    });
    expect(nextRotation.status).toBe(200);
    const nextData = expectSuccessEnvelope<{ tokens: MobileTokensDto }>(nextRotation).data;

    // Replaying an already rotated token with a fresh key must revoke the entire session family.
    const replayRes = await callRoute(auth.refresh, {
      method: 'POST',
      path: '/api/v1/auth/refresh',
      origin: null,
      headers: {
        'x-client-platform': 'mobile',
        'idempotency-key': 'mobile-replay-attack',
      },
      body: { refreshToken: winnerData.tokens.refreshToken },
    });
    expect(replayRes.status).toBe(401);
    expect(replayRes.rawSetCookie).toHaveLength(0);
    expect(expectErrorEnvelope(replayRes).error.code).toBe('REFRESH_TOKEN_REUSED');

    const revokedReplacement = await callRoute(auth.refresh, {
      method: 'POST',
      path: '/api/v1/auth/refresh',
      origin: null,
      headers: { 'x-client-platform': 'mobile' },
      body: { refreshToken: nextData.tokens.refreshToken },
    });
    expect(revokedReplacement.status).toBe(401);
    expect(
      await SessionModel.countDocuments({
        userId: user._id,
        rotationStatus: 'active',
        revokedAt: null,
      }),
    ).toBe(0);
  });

  it('supports mobile logout, changePassword token replacement, and Bearer profile updates without CSRF', async () => {
    const auth = createAuthHandlers({ env: baseEnv });
    const users = createUserHandlers({ env: baseEnv });

    await UserModel.create({
      name: 'Mobile Rotate',
      email: 'mobile-rotate@example.com',
      passwordHash: await hashPassword('InitialPass!2026'),
      role: 'member',
      accountStatus: 'active',
      emailVerified: true,
    });

    const loginRes = await callRoute(auth.login, {
      method: 'POST',
      path: '/api/v1/auth/login',
      origin: null,
      headers: { 'x-client-platform': 'mobile' },
      body: { email: 'mobile-rotate@example.com', password: 'InitialPass!2026' },
    });
    const loginData = expectSuccessEnvelope<{ tokens: MobileTokensDto }>(loginRes).data;

    const profileRes = await callRoute(users.updateProfile, {
      method: 'PATCH',
      path: '/api/v1/users/profile',
      origin: null,
      headers: {
        'x-client-platform': 'mobile',
        authorization: `Bearer ${loginData.tokens.accessToken}`,
      },
      body: { name: 'Mobile Updated Name', weeklyGoalSessions: 4 },
    });
    expect(profileRes.status).toBe(200);

    const pwdRes = await callRoute(auth.changePassword, {
      method: 'POST',
      path: '/api/v1/auth/change-password',
      origin: null,
      headers: {
        'x-client-platform': 'mobile',
        authorization: `Bearer ${loginData.tokens.accessToken}`,
      },
      body: {
        currentPassword: 'InitialPass!2026',
        newPassword: 'UpdatedPass!2026',
        confirmNewPassword: 'UpdatedPass!2026',
      },
    });
    expect(pwdRes.status).toBe(200);
    expect(pwdRes.rawSetCookie).toHaveLength(0);
    const pwdData = expectSuccessEnvelope<{ tokens: MobileTokensDto }>(pwdRes).data;
    expect(pwdData.tokens.accessToken).not.toBe(loginData.tokens.accessToken);
    expect(pwdData.tokens.refreshToken).not.toBe(loginData.tokens.refreshToken);

    // Old access token is rejected due to tokenVersion increment.
    const staleMe = await callRoute(auth.me, {
      method: 'GET',
      path: '/api/v1/auth/me',
      origin: null,
      headers: {
        'x-client-platform': 'mobile',
        authorization: `Bearer ${loginData.tokens.accessToken}`,
      },
    });
    expect(staleMe.status).toBe(401);

    // Mobile logout revokes refresh session cleanly.
    const logoutRes = await callRoute(auth.logout, {
      method: 'POST',
      path: '/api/v1/auth/logout',
      origin: null,
      headers: {
        'x-client-platform': 'mobile',
        authorization: `Bearer ${pwdData.tokens.accessToken}`,
      },
      body: { refreshToken: pwdData.tokens.refreshToken },
    });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.rawSetCookie).toHaveLength(0);

    const postLogoutMe = await callRoute(auth.me, {
      method: 'GET',
      path: '/api/v1/auth/me',
      origin: null,
      headers: {
        'x-client-platform': 'mobile',
        authorization: `Bearer ${pwdData.tokens.accessToken}`,
      },
    });
    expect(postLogoutMe.status).toBe(401);

    const postLogoutRefresh = await callRoute(auth.refresh, {
      method: 'POST',
      path: '/api/v1/auth/refresh',
      origin: null,
      headers: { 'x-client-platform': 'mobile' },
      body: { refreshToken: pwdData.tokens.refreshToken },
    });
    expect(postLogoutRefresh.status).toBe(401);
  });

  it('advertises X-Client-Platform in CORS preflight and rejects disallowed browser origins', async () => {
    const auth = createAuthHandlers({ env: baseEnv });
    const preflight = await callRoute(auth.OPTIONS, {
      method: 'OPTIONS',
      path: '/api/v1/auth/login',
      origin: baseEnv.ALLOWED_ORIGINS[0],
      headers: {
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'Content-Type, Authorization, X-Client-Platform',
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-headers')).toContain('X-Client-Platform');

    const denied = await callRoute(auth.login, {
      method: 'POST',
      path: '/api/v1/auth/login',
      headers: {
        'x-client-platform': 'mobile',
        origin: 'https://evil-attacker.example',
      },
      body: { email: 'nobody@example.com', password: 'SomePassword123!' },
    });
    expect(denied.status).toBe(403);
    expect(expectErrorEnvelope(denied).error.code).toBe('CORS_ORIGIN_DENIED');

    // Even from an allowed browser origin or browser Sec-Fetch request, native mobile tokens are forbidden.
    await UserModel.create({
      name: 'Browser Probe User',
      email: 'browser-probe@example.com',
      passwordHash: await hashPassword('ProbePass!2026'),
      role: 'member',
      accountStatus: 'active',
      emailVerified: true,
    });
    const browserMobileAttempt = await callRoute(auth.login, {
      method: 'POST',
      path: '/api/v1/auth/login',
      origin: baseEnv.ALLOWED_ORIGINS[0],
      headers: {
        'x-client-platform': 'mobile',
        'sec-fetch-site': 'same-site',
      },
      body: { email: 'browser-probe@example.com', password: 'ProbePass!2026' },
    });
    expect(browserMobileAttempt.status).toBe(403);
    expect(expectErrorEnvelope(browserMobileAttempt).error.code).toBe(
      'NATIVE_AUTH_BROWSER_FORBIDDEN',
    );
    expect(browserMobileAttempt.rawSetCookie).toHaveLength(0);
  });
});
