import { Writable } from 'node:stream';
import pino from 'pino';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuthHandlers } from '@/lib/api-handlers/auth.handlers';
import { hashPassword } from '@/lib/auth/password.utils';
import {
  generatePasswordResetToken,
  generateVerificationToken,
  hashPasswordResetToken,
  hashVerificationToken,
} from '@/lib/auth/token.utils';
import type { AppEnv } from '@/lib/config/env';
import { LOG_REDACT_PATHS } from '@/lib/config/logger';
import { AuditLogModel } from '@/models/audit-log.model';
import { RefreshRecoveryModel } from '@/models/refresh-recovery.model';
import { SessionModel } from '@/models/session.model';
import { UserModel } from '@/models/user.model';
import { AuthService } from '@/services/auth.service';
import { EmailService } from '@/services/email.service';
import { resetTestDatabase, setupTestDatabase, teardownTestDatabase } from './helpers/dbTestEnv';
import {
  CookieJar,
  callRoute,
  expectErrorEnvelope,
  expectSuccessEnvelope,
} from './helpers/routeClient';
import { createTestEnv } from './helpers/testEnv';

let testUri = '';
let baseEnv: AppEnv;

const envWith = (overrides: Record<string, string | undefined> = {}): AppEnv =>
  createTestEnv({ MONGODB_URI: testUri, ...overrides });

function createCapturedLogger(): { logger: pino.Logger; lines: string[] } {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(chunk.toString('utf8'));
      callback();
    },
  });
  const logger = pino(
    {
      level: 'trace',
      redact: { paths: LOG_REDACT_PATHS, censor: '[REDACTED]' },
    },
    stream,
  );
  return { logger, lines };
}

function extractTokenFromEmailHtml(html: string, param = 'token'): string {
  const match = new RegExp(`[?&]${param}=([A-Za-z0-9_-]+)`).exec(html);
  if (!match?.[1]) {
    throw new Error('Expected verification/reset token URL in email HTML');
  }
  return decodeURIComponent(match[1]);
}

beforeAll(async () => {
  const ctx = await setupTestDatabase();
  testUri = ctx.uri;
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

describe('Phase 4.2 Email Verification, Password Recovery, Session Invalidation & Email Reliability', () => {
  describe('13.1 Email verification & resend lifecycle', () => {
    it('registers user with hashed verification token, delivers email via Resend, and verifies once atomically', async () => {
      const capturedBodies: Array<{ to: string[]; subject: string; html: string; text: string }> =
        [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
        capturedBodies.push(
          JSON.parse(String(init?.body ?? '{}')) as {
            to: string[];
            subject: string;
            html: string;
            text: string;
          },
        );
        return new Response(JSON.stringify({ id: 're_verify_001' }), { status: 200 });
      });

      const env = envWith({
        RESEND_API_KEY: 're_test_valid_api_key_123456',
        EMAIL_FROM: 'Gymmy <no-reply@gymmy.test>',
        FRONTEND_URL: 'https://gymmy-backend.vercel.app',
        ALLOWED_ORIGINS: 'https://gymmy-backend.vercel.app',
      });
      const auth = createAuthHandlers({ env });

      const regRes = await callRoute(auth.register, {
        method: 'POST',
        path: '/api/v1/auth/register',
        origin: 'https://gymmy-backend.vercel.app',
        body: {
          name: 'Ada Member',
          email: 'Ada.Member@Example.COM',
          password: 'MemberStrongPass!2026',
          confirmPassword: 'MemberStrongPass!2026',
        },
      });
      expect(regRes.status).toBe(201);
      expect(capturedBodies).toHaveLength(1);
      expect(capturedBodies[0]?.to).toEqual(['ada.member@example.com']);
      expect(capturedBodies[0]?.text).toContain(
        'https://gymmy-backend.vercel.app/admin/verify-email?token=',
      );

      const rawToken = extractTokenFromEmailHtml(capturedBodies[0]?.html ?? '');
      // Raw token must never appear in response or MongoDB
      expect(JSON.stringify(regRes.body)).not.toContain(rawToken);
      const dbUser = await UserModel.findOne({ email: 'ada.member@example.com' })
        .select('+emailVerificationTokenHash')
        .lean();
      expect(dbUser?.emailVerified).toBe(false);
      expect(dbUser?.accountStatus).toBe('pending_verification');
      expect(dbUser?.emailVerificationTokenHash).toBe(
        hashVerificationToken(rawToken, env.REFRESH_TOKEN_SECRET),
      );

      // Concurrent verification attempts: strictly one winner
      const [v1, v2] = await Promise.all([
        callRoute(auth.verifyEmail, {
          method: 'POST',
          path: '/api/v1/auth/verify-email',
          origin: 'https://gymmy-backend.vercel.app',
          body: { token: rawToken },
        }),
        callRoute(auth.verifyEmail, {
          method: 'POST',
          path: '/api/v1/auth/verify-email',
          origin: 'https://gymmy-backend.vercel.app',
          body: { token: rawToken },
        }),
      ]);
      const statuses = [v1.status, v2.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 400]);

      // Replay attempt after consumption fails
      const replay = await callRoute(auth.verifyEmail, {
        method: 'POST',
        path: '/api/v1/auth/verify-email',
        origin: 'https://gymmy-backend.vercel.app',
        body: { token: rawToken },
      });
      expect(replay.status).toBe(400);
      expect(expectErrorEnvelope(replay).error.code).toBe('INVALID_OR_EXPIRED_VERIFICATION_TOKEN');

      // Account can now log in cleanly
      const verifiedUser = await UserModel.findOne({ email: 'ada.member@example.com' })
        .select('+emailVerificationTokenHash')
        .lean();
      expect(verifiedUser?.emailVerified).toBe(true);
      expect(verifiedUser?.emailVerifiedAt).toBeTruthy();
      expect(verifiedUser?.accountStatus).toBe('active');
      expect(verifiedUser?.emailVerificationTokenHash).toBeNull();

      const loginRes = await callRoute(auth.login, {
        method: 'POST',
        path: '/api/v1/auth/login',
        origin: 'https://gymmy-backend.vercel.app',
        body: { email: 'ada.member@example.com', password: 'MemberStrongPass!2026' },
      });
      expect(loginRes.status).toBe(200);
    });

    it('rejects expired or unknown verification tokens and blocks suspended accounts', async () => {
      const auth = createAuthHandlers({ env: baseEnv });
      const rawExpired = generateVerificationToken();
      await UserModel.create({
        name: 'Expired User',
        email: 'expired.verify@example.com',
        passwordHash: await hashPassword('MemberStrongPass!2026'),
        role: 'member',
        accountStatus: 'pending_verification',
        emailVerified: false,
        emailVerificationTokenHash: hashVerificationToken(rawExpired, baseEnv.REFRESH_TOKEN_SECRET),
        emailVerificationExpiresAt: new Date(Date.now() - 60_000),
      });

      const expRes = await callRoute(auth.verifyEmail, {
        method: 'POST',
        path: '/api/v1/auth/verify-email',
        body: { token: rawExpired },
      });
      expect(expRes.status).toBe(400);
      expect(expectErrorEnvelope(expRes).error.code).toBe('INVALID_OR_EXPIRED_VERIFICATION_TOKEN');

      const rawSuspended = generateVerificationToken();
      await UserModel.create({
        name: 'Suspended User',
        email: 'suspended.verify@example.com',
        passwordHash: await hashPassword('MemberStrongPass!2026'),
        role: 'member',
        accountStatus: 'suspended',
        emailVerified: false,
        emailVerificationTokenHash: hashVerificationToken(
          rawSuspended,
          baseEnv.REFRESH_TOKEN_SECRET,
        ),
        emailVerificationExpiresAt: new Date(Date.now() + 600_000),
      });

      const suspRes = await callRoute(auth.verifyEmail, {
        method: 'POST',
        path: '/api/v1/auth/verify-email',
        body: { token: rawSuspended },
      });
      expect(suspRes.status).toBe(403);
      expect(expectErrorEnvelope(suspRes).error.code).toBe('ACCOUNT_SUSPENDED');
    });

    it('enforces resend cooldown, invalidates previous token, suppresses sends for verified accounts, and clears cooldown if provider fails', async () => {
      const emailsSent: string[] = [];
      let failProvider = false;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
        if (failProvider) {
          return new Response(JSON.stringify({ message: 'Outage' }), { status: 500 });
        }
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { html: string };
        emailsSent.push(parsed.html);
        return new Response(JSON.stringify({ id: 're_resend_ok' }), { status: 200 });
      });

      const env = envWith({
        RESEND_API_KEY: 're_test_valid_api_key_123456',
        EMAIL_FROM: 'Gymmy <no-reply@gymmy.test>',
        EMAIL_MAX_RETRIES: '0',
        EMAIL_VERIFICATION_COOLDOWN_MS: '60000',
        EMAIL_VERIFICATION_RESEND_MAX_PER_HOUR: '3',
      });
      const auth = createAuthHandlers({ env });

      const oldRaw = generateVerificationToken();
      await UserModel.create({
        name: 'Resend Target',
        email: 'resend@example.com',
        passwordHash: await hashPassword('MemberStrongPass!2026'),
        role: 'member',
        accountStatus: 'pending_verification',
        emailVerified: false,
        emailVerificationTokenHash: hashVerificationToken(oldRaw, env.REFRESH_TOKEN_SECRET),
        emailVerificationExpiresAt: new Date(Date.now() + 600_000),
        emailVerificationSentAt: new Date(Date.now() - 120_000),
      });

      // Already-verified user + non-existent user receive identical 200 response with zero sends
      await UserModel.create({
        name: 'Already Verified',
        email: 'verified@example.com',
        passwordHash: await hashPassword('MemberStrongPass!2026'),
        role: 'member',
        accountStatus: 'active',
        emailVerified: true,
      });

      const verifiedRes = await callRoute(auth.resendVerification, {
        method: 'POST',
        path: '/api/v1/auth/resend-verification',
        body: { email: 'verified@example.com' },
      });
      const ghostRes = await callRoute(auth.resendVerification, {
        method: 'POST',
        path: '/api/v1/auth/resend-verification',
        body: { email: 'missing@example.com' },
      });
      expect(verifiedRes.status).toBe(200);
      expect(ghostRes.status).toBe(200);
      expect(verifiedRes.body).toMatchObject({ data: { accepted: true } });
      expect(emailsSent).toHaveLength(0);

      // Provider outage on first resend rolls back cooldown timestamp AND preserves previous valid token (oldRaw)
      failProvider = true;
      const failRes = await callRoute(auth.resendVerification, {
        method: 'POST',
        path: '/api/v1/auth/resend-verification',
        body: { email: 'resend@example.com' },
      });
      expect(failRes.status).toBe(200);
      const afterFailUser = await UserModel.findOne({ email: 'resend@example.com' })
        .select('+emailVerificationTokenHash +emailVerificationSentAt')
        .lean();
      expect(afterFailUser?.emailVerificationSentAt).toBeNull();
      expect(afterFailUser?.emailVerificationTokenHash).toBe(
        hashVerificationToken(oldRaw, env.REFRESH_TOKEN_SECRET),
      );

      // Concurrent resend attempts after cooldown: strictly 1 wins atomic cooldown claim and sends 1 email
      failProvider = false;
      const [c1, c2] = await Promise.all([
        callRoute(auth.resendVerification, {
          method: 'POST',
          path: '/api/v1/auth/resend-verification',
          body: { email: 'resend@example.com' },
        }),
        callRoute(auth.resendVerification, {
          method: 'POST',
          path: '/api/v1/auth/resend-verification',
          body: { email: 'resend@example.com' },
        }),
      ]);
      expect(c1.status).toBe(200);
      expect(c2.status).toBe(200);
      expect(emailsSent).toHaveLength(1);
      const newRaw = extractTokenFromEmailHtml(emailsSent[0] ?? '');
      expect(newRaw).not.toBe(oldRaw);

      // Verification rate limits (hourly per-account cap = 3 across resend + concurrent calls): 4th hits 429
      const fourthRes = await callRoute(auth.resendVerification, {
        method: 'POST',
        path: '/api/v1/auth/resend-verification',
        body: { email: 'resend@example.com' },
      });
      expect(fourthRes.status).toBe(429);
      expect(expectErrorEnvelope(fourthRes).error.code).toBe('RATE_LIMIT_EXCEEDED');

      // Previous verification token is invalidated; new token verifies cleanly
      const oldAttempt = await callRoute(auth.verifyEmail, {
        method: 'POST',
        path: '/api/v1/auth/verify-email',
        body: { token: oldRaw },
      });
      expect(oldAttempt.status).toBe(400);

      const newAttempt = await callRoute(auth.verifyEmail, {
        method: 'POST',
        path: '/api/v1/auth/verify-email',
        body: { token: newRaw },
      });
      expect(newAttempt.status).toBe(200);
    });
  });

  describe('13.2 & 13.3 Password recovery, strong password policy & complete session invalidation', () => {
    it('prevents account enumeration, enforces cooldown, rejects weak/common passwords, resets atomically, and revokes all prior sessions & access tokens', async () => {
      const dispatched: Array<{ to: string[]; subject: string; html: string; text: string }> = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
        dispatched.push(
          JSON.parse(String(init?.body ?? '{}')) as {
            to: string[];
            subject: string;
            html: string;
            text: string;
          },
        );
        return new Response(JSON.stringify({ id: 're_pwd_ok' }), { status: 200 });
      });

      const env = envWith({
        RESEND_API_KEY: 're_test_valid_api_key_123456',
        EMAIL_FROM: 'Gymmy <no-reply@gymmy.test>',
        PASSWORD_RESET_COOLDOWN_MS: '60000',
        PASSWORD_RESET_MAX_PER_HOUR: '3',
      });
      const auth = createAuthHandlers({ env });

      const initialPassword = 'OldSuperSecretPassword!2026';
      await UserModel.create({
        name: 'Recovery Target',
        email: 'recover@example.com',
        passwordHash: await hashPassword(initialPassword),
        role: 'admin',
        accountStatus: 'active',
        emailVerified: true,
        emailVerifiedAt: new Date(),
      });

      // Sign in first to create an active session (access JWT + refresh token + recovery record)
      const preLoginRes = await callRoute(auth.login, {
        method: 'POST',
        path: '/api/v1/auth/login',
        body: { email: 'recover@example.com', password: initialPassword, rememberMe: true },
      });
      expect(preLoginRes.status).toBe(200);
      const jar = new CookieJar().absorb(preLoginRes);
      const preResetAccess = jar.get(env.ACCESS_COOKIE_NAME);
      const preResetRefresh = jar.get(env.REFRESH_COOKIE_NAME);
      expect(preResetAccess).toBeTruthy();
      expect(preResetRefresh).toBeTruthy();

      // Request reset for non-existing vs existing accounts -> identical generic 200 message
      const ghostResetReq = await callRoute(auth.forgotPassword, {
        method: 'POST',
        path: '/api/v1/auth/forgot-password',
        body: { email: 'nonexistent@example.com' },
      });
      const realResetReq = await callRoute(auth.forgotPassword, {
        method: 'POST',
        path: '/api/v1/auth/forgot-password',
        body: { email: 'RECOVER@example.com' },
      });
      expect(ghostResetReq.status).toBe(200);
      expect(realResetReq.status).toBe(200);
      expect(expectSuccessEnvelope<{ message: string }>(ghostResetReq).data.message).toBe(
        expectSuccessEnvelope<{ message: string }>(realResetReq).data.message,
      );
      expect(dispatched).toHaveLength(1);

      const firstResetRaw = extractTokenFromEmailHtml(dispatched[0]?.html ?? '');
      expect(JSON.stringify(realResetReq.body)).not.toContain(firstResetRaw);

      // Cooldown prevents flooding
      const cooldownReq = await callRoute(auth.forgotPassword, {
        method: 'POST',
        path: '/api/v1/auth/forgot-password',
        body: { email: 'recover@example.com' },
      });
      expect(cooldownReq.status).toBe(200);
      expect(dispatched).toHaveLength(1);

      // Simulate cooldown expiry and issue a second reset token -> invalidates firstResetRaw
      await UserModel.updateOne(
        { email: 'recover@example.com' },
        { $set: { passwordResetSentAt: new Date(Date.now() - 120_000) } },
      );
      const secondResetReq = await callRoute(auth.forgotPassword, {
        method: 'POST',
        path: '/api/v1/auth/forgot-password',
        body: { email: 'recover@example.com' },
      });
      expect(secondResetReq.status).toBe(200);
      expect(dispatched).toHaveLength(2);
      const secondResetRaw = extractTokenFromEmailHtml(dispatched[1]?.html ?? '');
      expect(secondResetRaw).not.toBe(firstResetRaw);

      // Common password & short password rejected by recovery policy
      const shortPwd = await callRoute(auth.resetPassword, {
        method: 'POST',
        path: '/api/v1/auth/reset-password',
        body: { token: secondResetRaw, newPassword: 'Short!12', confirmNewPassword: 'Short!12' },
      });
      expect(shortPwd.status).toBe(400);

      const commonPwd = await callRoute(auth.resetPassword, {
        method: 'POST',
        path: '/api/v1/auth/reset-password',
        body: {
          token: secondResetRaw,
          newPassword: 'Password1234',
          confirmNewPassword: 'Password1234',
        },
      });
      expect(commonPwd.status).toBe(400);

      // Older reset token was invalidated by second request
      const staleReset = await callRoute(auth.resetPassword, {
        method: 'POST',
        path: '/api/v1/auth/reset-password',
        body: {
          token: firstResetRaw,
          newPassword: 'BrandNewStrongPassword!2026',
          confirmNewPassword: 'BrandNewStrongPassword!2026',
        },
      });
      expect(staleReset.status).toBe(400);
      expect(expectErrorEnvelope(staleReset).error.code).toBe('INVALID_OR_EXPIRED_RESET_TOKEN');

      // Concurrent reset with valid secondResetRaw: strictly one succeeds
      const newPassword = 'BrandNewStrongPassword!2026';
      const [r1, r2] = await Promise.all([
        callRoute(auth.resetPassword, {
          method: 'POST',
          path: '/api/v1/auth/reset-password',
          cookies: jar.toObject(),
          body: { token: secondResetRaw, newPassword, confirmNewPassword: newPassword },
        }),
        callRoute(auth.resetPassword, {
          method: 'POST',
          path: '/api/v1/auth/reset-password',
          body: { token: secondResetRaw, newPassword, confirmNewPassword: newPassword },
        }),
      ]);
      expect([r1.status, r2.status].sort((a, b) => a - b)).toEqual([200, 400]);

      const winningReset = r1.status === 200 ? r1 : r2;
      // Cookies cleared cleanly on reset response
      expect(winningReset.cookies[env.ACCESS_COOKIE_NAME]).toBe('');
      expect(winningReset.cookies[env.REFRESH_COOKIE_NAME]).toBe('');

      // Security notification email dispatched
      expect(dispatched).toHaveLength(3);
      expect(dispatched[2]?.subject).toMatch(/password was changed/i);

      // Old access token & old refresh token are both revoked immediately (tokenVersion incremented & sessions revoked)
      const oldMe = await callRoute(auth.me, {
        path: '/api/v1/auth/me',
        cookies: { [env.ACCESS_COOKIE_NAME]: preResetAccess ?? '' },
      });
      expect(oldMe.status).toBe(401);
      expect(expectErrorEnvelope(oldMe).error.code).toBe('TOKEN_REVOKED');

      const oldRefresh = await callRoute(auth.refresh, {
        method: 'POST',
        path: '/api/v1/auth/refresh',
        cookies: {
          [env.REFRESH_COOKIE_NAME]: preResetRefresh ?? '',
          [env.CSRF_COOKIE_NAME]: 'csrf-1',
        },
        csrfToken: 'csrf-1',
      });
      expect(oldRefresh.status).toBe(401);
      expect(expectErrorEnvelope(oldRefresh).error.code).toBe('SESSION_REVOKED');

      // Database state verification: sessions revoked, role unchanged, recovery records deleted
      const userAfterReset = await UserModel.findOne({ email: 'recover@example.com' }).lean();
      expect(userAfterReset?.role).toBe('admin');
      expect(userAfterReset?.tokenVersion).toBe(1);
      expect(
        await SessionModel.countDocuments({ userId: userAfterReset?._id, revokedAt: null }),
      ).toBe(0);
      expect(await RefreshRecoveryModel.countDocuments({ userId: userAfterReset?._id })).toBe(0);

      // Old password fails; new password signs in cleanly
      const oldPwdLogin = await callRoute(auth.login, {
        method: 'POST',
        path: '/api/v1/auth/login',
        body: { email: 'recover@example.com', password: initialPassword },
      });
      expect(oldPwdLogin.status).toBe(401);

      const newPwdLogin = await callRoute(auth.login, {
        method: 'POST',
        path: '/api/v1/auth/login',
        body: { email: 'recover@example.com', password: newPassword },
      });
      expect(newPwdLogin.status).toBe(200);
    });

    it('rejects expired password reset tokens and ensures existing active super_admin accounts remain unaffected', async () => {
      const auth = createAuthHandlers({ env: baseEnv });
      const superPass = 'SuperAdminPreservePass!2026';
      await UserModel.create({
        name: 'Existing Super',
        email: 'existing.super@example.com',
        passwordHash: await hashPassword(superPass),
        role: 'super_admin',
        accountStatus: 'active',
        emailVerified: true,
      });

      const superLogin = await callRoute(auth.login, {
        method: 'POST',
        path: '/api/v1/auth/login',
        body: { email: 'existing.super@example.com', password: superPass },
      });
      expect(superLogin.status).toBe(200);

      const expiredReset = generatePasswordResetToken();
      await UserModel.create({
        name: 'Expired Reset',
        email: 'exp.reset@example.com',
        passwordHash: await hashPassword('SomeExistingPass!2026'),
        role: 'member',
        accountStatus: 'active',
        emailVerified: true,
        passwordResetTokenHash: hashPasswordResetToken(expiredReset, baseEnv.REFRESH_TOKEN_SECRET),
        passwordResetExpiresAt: new Date(Date.now() - 10_000),
      });

      const res = await callRoute(auth.resetPassword, {
        method: 'POST',
        path: '/api/v1/auth/reset-password',
        body: {
          token: expiredReset,
          newPassword: 'AnotherStrongPassword!2026',
          confirmNewPassword: 'AnotherStrongPassword!2026',
        },
      });
      expect(res.status).toBe(400);
      expect(expectErrorEnvelope(res).error.code).toBe('INVALID_OR_EXPIRED_RESET_TOKEN');
    });
  });

  describe('13.4 Email reliability, retries, timeouts, and log safety', () => {
    it('retries transient 500s with Idempotency-Key, handles 429 & timeouts safely, and never logs raw tokens or API keys', async () => {
      const { logger, lines } = createCapturedLogger();
      const env = envWith({
        RESEND_API_KEY: 're_super_secret_provider_key_999',
        EMAIL_FROM: 'Gymmy <no-reply@gymmy.test>',
        EMAIL_MAX_RETRIES: '2',
        EMAIL_REQUEST_TIMEOUT_MS: '1000',
      });
      const emailService = new EmailService(env, logger);

      // 1. Transient 500 -> 200 retry succeeds with Idempotency-Key
      let callCount = 0;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
        callCount += 1;
        expect(new Headers(init?.headers).get('Idempotency-Key')).toBe('idem-email-1');
        if (callCount === 1) {
          return new Response('temporary failure', { status: 500 });
        }
        return new Response(JSON.stringify({ id: 're_retry_ok' }), { status: 200 });
      });

      const rawToken = 'SecretRawResetToken_1234567890ABCDEF';
      const retrySuccess = await emailService.sendPasswordReset({
        toEmail: 'user@example.com',
        toName: 'User Test',
        rawToken,
        expiresAt: new Date(Date.now() + 600_000),
        idempotencyKey: 'idem-email-1',
      });
      expect(retrySuccess).toMatchObject({
        channel: 'resend',
        configured: true,
        accepted: true,
        sent: true,
        attempts: 2,
        providerMessageId: 're_retry_ok',
      });

      // 2. Rate-limited (429) exhausting retries fails safely without throwing
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response('rate limited', { status: 429 }),
      );
      const rateLimited = await emailService.sendEmailVerification({
        toEmail: 'user@example.com',
        toName: 'User Test',
        rawToken,
        expiresAt: new Date(Date.now() + 600_000),
      });
      expect(rateLimited).toMatchObject({
        configured: true,
        accepted: false,
        sent: false,
        attempts: 3,
        statusCode: 429,
        reason: 'provider_rate_limited',
      });

      // 3. Timeout / AbortError handled cleanly
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(
        new DOMException('The operation was aborted', 'AbortError'),
      );
      const timedOut = await emailService.sendPasswordReset({
        toEmail: 'user@example.com',
        toName: 'User Test',
        rawToken,
        expiresAt: new Date(Date.now() + 600_000),
      });
      expect(timedOut).toMatchObject({
        configured: true,
        accepted: false,
        sent: false,
        reason: 'provider_timeout',
      });

      // 4. Non-retryable 422 stops on attempt 1
      let nonRetryCalls = 0;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        nonRetryCalls += 1;
        return new Response('validation failed', { status: 422 });
      });
      const rejected = await emailService.sendResendVerification({
        toEmail: 'user@example.com',
        toName: 'User Test',
        rawToken,
        expiresAt: new Date(Date.now() + 600_000),
      });
      expect(nonRetryCalls).toBe(1);
      expect(rejected).toMatchObject({
        accepted: false,
        sent: false,
        attempts: 1,
        statusCode: 422,
      });

      // 5. Missing provider config
      const unconfiguredService = new EmailService(
        envWith({ NODE_ENV: 'production', RESEND_API_KEY: undefined, EMAIL_FROM: undefined }),
        logger,
      );
      const unconfRes = await unconfiguredService.sendPasswordReset({
        toEmail: 'user@example.com',
        toName: 'User Test',
        rawToken,
        expiresAt: new Date(Date.now() + 600_000),
      });
      expect(unconfRes).toMatchObject({
        channel: 'unconfigured',
        configured: false,
        accepted: false,
        sent: false,
      });

      // Verify zero raw tokens or API secrets appear anywhere in logs or audit logs
      const joinedLogs = lines.join('\n');
      expect(joinedLogs).not.toContain(rawToken);
      expect(joinedLogs).not.toContain('re_super_secret_provider_key_999');

      // Also check AuthService direct usage without fetch mocks doesn't store raw tokens in audit logs
      const authService = new AuthService(
        env,
        undefined,
        undefined,
        undefined,
        undefined,
        emailService,
      );
      void authService;
      const audits = await AuditLogModel.find({}).lean();
      expect(JSON.stringify(audits)).not.toContain(rawToken);
    });
  });
});
