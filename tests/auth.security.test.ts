import { Writable } from 'node:stream';
import jwt from 'jsonwebtoken';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createAuthHandlers } from '@/lib/api-handlers/auth.handlers';
import { hashPassword } from '@/lib/auth/password.utils';
import { hashRefreshToken, signAccessToken } from '@/lib/auth/token.utils';
import type { AppEnv } from '@/lib/config/env';
import { LOG_REDACT_PATHS } from '@/lib/config/logger';
import { nextSuccess } from '@/lib/http/apiResponse';
import { createApiHandler } from '@/lib/http/handler';
import { AuditLogModel } from '@/models/audit-log.model';
import { SessionModel } from '@/models/session.model';
import { UserModel } from '@/models/user.model';
import { resetTestDatabase, setupTestDatabase, teardownTestDatabase } from './helpers/dbTestEnv';
import {
  CookieJar,
  callRoute,
  expectErrorEnvelope,
  expectSuccessEnvelope,
  type RouteResponse,
} from './helpers/routeClient';
import { createTestEnv } from './helpers/testEnv';

let testUri = '';
let baseEnv: AppEnv;

const envWith = (overrides: Record<string, string | undefined> = {}): AppEnv =>
  createTestEnv({ MONGODB_URI: testUri, ...overrides });

async function createVerifiedUser(overrides: {
  name?: string;
  email?: string;
  password?: string;
  role?: 'member' | 'admin' | 'super_admin';
  accountStatus?: 'active' | 'suspended' | 'pending_verification';
  emailVerified?: boolean;
}) {
  const passwordHash = await hashPassword(overrides.password ?? 'StrongPass!2026');
  return UserModel.create({
    name: overrides.name ?? 'Jordan Patel',
    email: overrides.email ?? 'jordan@example.com',
    passwordHash,
    role: overrides.role ?? 'member',
    accountStatus: overrides.accountStatus ?? 'active',
    emailVerified: overrides.emailVerified ?? true,
  });
}

/** Logs in and returns the response together with a populated cookie jar. */
async function login(
  env: AppEnv,
  email: string,
  password: string,
): Promise<{ res: RouteResponse; jar: CookieJar }> {
  const handlers = createAuthHandlers({ env });
  const res = await callRoute(handlers.login, {
    method: 'POST',
    path: '/api/v1/auth/login',
    body: { email, password },
  });
  const jar = new CookieJar().absorb(res);
  return { res, jar };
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
});

describe('Stage 4.1 Authentication & Security Integration Suite', () => {
  describe('POST /api/v1/auth/register', () => {
    it('registers a member with normalized email, pending_verification, Argon2id hash, and audit log without leaking passwordHash', async () => {
      const handlers = createAuthHandlers({ env: baseEnv });
      const res = await callRoute(handlers.register, {
        method: 'POST',
        path: '/api/v1/auth/register',
        body: {
          name: '  Jordan Patel  ',
          email: '  Jordan.Patel@Example.COM  ',
          password: 'MySecurePassword!123',
          confirmPassword: 'MySecurePassword!123',
        },
      });

      expect(res.status).toBe(201);
      const body = expectSuccessEnvelope<{
        user: Record<string, unknown>;
        verificationRequired: boolean;
        restrictedSession: boolean;
        csrfToken: string;
      }>(res);
      expect(body.data.verificationRequired).toBe(true);
      expect(body.data.restrictedSession).toBe(true);
      expect(body.data.csrfToken).toBeTruthy();
      expect(body.data.user.email).toBe('jordan.patel@example.com');
      expect(body.data.user.name).toBe('Jordan Patel');
      expect(body.data.user.role).toBe('member');
      expect(body.data.user.accountStatus).toBe('pending_verification');
      expect(body.data.user.emailVerified).toBe(false);
      expect(body.data.user.passwordHash).toBeUndefined();
      expect(body.data.user.tokenVersion).toBeUndefined();

      const stored = await UserModel.findOne({ email: 'jordan.patel@example.com' })
        .select('+passwordHash')
        .lean();
      expect(stored).not.toBeNull();
      expect(stored?.passwordHash).toMatch(/^\$argon2id\$/);
      expect(stored?.passwordHash).not.toContain('MySecurePassword!123');

      const audit = await AuditLogModel.findOne({ action: 'AUTH_REGISTER_SUCCESS' }).lean();
      expect(audit).not.toBeNull();
      expect(JSON.stringify(audit?.metadata ?? {})).not.toContain('MySecurePassword!123');
    });

    it('rejects duplicate emails (case-insensitive) without leaking internal Mongo errors', async () => {
      const handlers = createAuthHandlers({ env: baseEnv });
      const payload = {
        name: 'Jordan Patel',
        email: 'dupe@example.com',
        password: 'MySecurePassword!123',
        confirmPassword: 'MySecurePassword!123',
      };

      const first = await callRoute(handlers.register, {
        method: 'POST',
        path: '/api/v1/auth/register',
        body: payload,
      });
      expect(first.status).toBe(201);

      const second = await callRoute(handlers.register, {
        method: 'POST',
        path: '/api/v1/auth/register',
        body: { ...payload, email: 'DUPE@Example.com' },
      });

      expect(second.status).toBe(409);
      const err = expectErrorEnvelope(second);
      expect(err.error.code).toBe('EMAIL_ALREADY_EXISTS');
      expect(JSON.stringify(second.body)).not.toMatch(/E11000|duplicate key|MongoServerError/i);
    });

    it('rejects invalid email, weak password, confirmation mismatch, and client-supplied role', async () => {
      const handlers = createAuthHandlers({ env: baseEnv });
      const base = {
        name: 'Jordan Patel',
        email: 'valid@example.com',
        password: 'MySecurePassword!123',
        confirmPassword: 'MySecurePassword!123',
      };

      const invalidEmail = await callRoute(handlers.register, {
        method: 'POST',
        path: '/api/v1/auth/register',
        body: { ...base, email: 'not-an-email' },
      });
      expect(invalidEmail.status).toBe(400);
      expect(expectErrorEnvelope(invalidEmail).error.code).toBe('VALIDATION_ERROR');

      const weak = await callRoute(handlers.register, {
        method: 'POST',
        path: '/api/v1/auth/register',
        body: { ...base, password: 'weak', confirmPassword: 'weak' },
      });
      expect(weak.status).toBe(400);

      const mismatch = await callRoute(handlers.register, {
        method: 'POST',
        path: '/api/v1/auth/register',
        body: { ...base, confirmPassword: 'DifferentPassword!123' },
      });
      expect(mismatch.status).toBe(400);

      // A client-supplied role must never be honoured: the server assigns 'member'.
      const escalation = await callRoute(handlers.register, {
        method: 'POST',
        path: '/api/v1/auth/register',
        body: { ...base, email: 'escalate@example.com', role: 'super_admin' },
      });
      if (escalation.status === 201) {
        const created = await UserModel.findOne({ email: 'escalate@example.com' }).lean();
        expect(created?.role).toBe('member');
      } else {
        expect(escalation.status).toBe(400);
      }
    });
  });

  describe('POST /api/v1/auth/login', () => {
    it('logs in verified active user, sets HttpOnly cookies, and stores only hashed refresh token', async () => {
      await createVerifiedUser({ email: 'login@example.com', password: 'LoginPass!123' });

      const { res, jar } = await login(baseEnv, 'login@example.com', 'LoginPass!123');
      expect(res.status).toBe(200);

      const body = expectSuccessEnvelope<{
        user: Record<string, unknown>;
        csrfToken: string;
      }>(res);
      expect(body.data.user.email).toBe('login@example.com');
      expect(body.data.user.passwordHash).toBeUndefined();
      expect(body.data.csrfToken).toBeTruthy();
      expect(res.headers.get('x-csrf-token')).toBe(body.data.csrfToken);

      const accessRaw = res.rawSetCookie.find((c) =>
        c.startsWith(`${baseEnv.ACCESS_COOKIE_NAME}=`),
      );
      const refreshRaw = res.rawSetCookie.find((c) =>
        c.startsWith(`${baseEnv.REFRESH_COOKIE_NAME}=`),
      );
      const csrfRaw = res.rawSetCookie.find((c) => c.startsWith(`${baseEnv.CSRF_COOKIE_NAME}=`));

      expect(accessRaw).toMatch(/HttpOnly/i);
      expect(refreshRaw).toMatch(/HttpOnly/i);
      expect(refreshRaw).toMatch(/Path=\/api\/v1\/auth/i);
      // The CSRF cookie is intentionally readable by JavaScript (double-submit).
      expect(csrfRaw).not.toMatch(/HttpOnly/i);

      const rawRefresh = jar.get(baseEnv.REFRESH_COOKIE_NAME) ?? '';
      expect(rawRefresh).toBeTruthy();

      const sessions = await SessionModel.find().select('+refreshTokenHash').lean();
      expect(sessions).toHaveLength(1);
      expect(sessions[0]?.refreshTokenHash).toBeTruthy();
      expect(sessions[0]?.refreshTokenHash).not.toBe(rawRefresh);
      expect(sessions[0]?.refreshTokenHash).toBe(
        hashRefreshToken(rawRefresh, baseEnv.REFRESH_TOKEN_SECRET),
      );
    });

    it('rejects wrong password and unknown email identically, and blocks suspended or pending accounts', async () => {
      const handlers = createAuthHandlers({ env: baseEnv });
      await createVerifiedUser({
        email: 'active@example.com',
        password: 'ActivePass!123',
        accountStatus: 'active',
      });
      await createVerifiedUser({
        email: 'suspended@example.com',
        password: 'SuspendedPass!123',
        accountStatus: 'suspended',
      });
      await createVerifiedUser({
        email: 'pending.member@example.com',
        password: 'PendingPass!123',
        role: 'member',
        accountStatus: 'pending_verification',
        emailVerified: false,
      });
      await createVerifiedUser({
        email: 'pending.admin@example.com',
        password: 'PendingPass!123',
        role: 'admin',
        accountStatus: 'pending_verification',
        emailVerified: false,
      });

      const post = (body: unknown) =>
        callRoute(handlers.login, { method: 'POST', path: '/api/v1/auth/login', body });

      const wrongPass = await post({
        email: 'active@example.com',
        password: 'WrongPassword!999',
      });
      const unknownEmail = await post({
        email: 'nonexistent@example.com',
        password: 'WrongPassword!999',
      });

      expect(wrongPass.status).toBe(401);
      expect(unknownEmail.status).toBe(401);
      // Identical response shape prevents user enumeration.
      expect(expectErrorEnvelope(wrongPass).error).toEqual(expectErrorEnvelope(unknownEmail).error);

      const suspendedWrongPass = await post({
        email: 'suspended@example.com',
        password: 'WrongPassword!999',
      });
      expect(suspendedWrongPass.status).toBe(401);

      const suspended = await post({
        email: 'suspended@example.com',
        password: 'SuspendedPass!123',
      });
      expect(suspended.status).toBe(403);
      expect(expectErrorEnvelope(suspended).error.code).toBe('ACCOUNT_SUSPENDED');

      const pendingAdmin = await post({
        email: 'pending.admin@example.com',
        password: 'PendingPass!123',
      });
      expect(pendingAdmin.status).toBe(403);
      expect(expectErrorEnvelope(pendingAdmin).error.code).toBe('EMAIL_VERIFICATION_REQUIRED');

      // Phase 5.3 restricted registration model: pending_verification member gets a restricted session
      const pendingMember = await post({
        email: 'pending.member@example.com',
        password: 'PendingPass!123',
      });
      expect(pendingMember.status).toBe(200);
      expect(
        expectSuccessEnvelope<{ restrictedSession: boolean }>(pendingMember).data.restrictedSession,
      ).toBe(true);
    });

    it('rejects missing fields and malformed JSON, and enforces the authentication rate limit', async () => {
      const env = envWith({ AUTH_RATE_LIMIT_MAX: '3', AUTH_RATE_LIMIT_WINDOW_MS: '60000' });
      const handlers = createAuthHandlers({ env });

      const missing = await callRoute(handlers.login, {
        method: 'POST',
        path: '/api/v1/auth/login',
        body: { email: 'a@b.com' },
      });
      expect(missing.status).toBe(400);

      const malformed = await callRoute(handlers.login, {
        method: 'POST',
        path: '/api/v1/auth/login',
        rawBody: '{bad-json',
      });
      expect(malformed.status).toBe(400);
      expect(expectErrorEnvelope(malformed).error.code).toBe('INVALID_JSON');

      // Drive the limiter past max=3 and confirm it fails closed with 429.
      let limited: RouteResponse | null = null;
      let lastAllowed: RouteResponse | null = null;
      for (let i = 0; i < 8; i++) {
        const res = await callRoute(handlers.login, {
          method: 'POST',
          path: '/api/v1/auth/login',
          body: { email: 'x@example.com', password: 'Password!123' },
        });
        if (res.status === 429) {
          limited = res;
          break;
        }
        lastAllowed = res;
      }

      expect(limited).not.toBeNull();
      expect(limited?.status).toBe(429);
      expect(expectErrorEnvelope(limited as RouteResponse).error.code).toBe('RATE_LIMIT_EXCEEDED');

      expect(lastAllowed).not.toBeNull();

      // Stage 6.3: a 429 must still advertise the window so clients can back off
      // instead of retrying straight back into the wall.
      const blocked = limited as RouteResponse;
      expect(blocked.headers.get('ratelimit-limit')).toBe('3');
      expect(blocked.headers.get('ratelimit-remaining')).toBe('0');
      expect(Number(blocked.headers.get('ratelimit-reset'))).toBeGreaterThan(0);
      expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThanOrEqual(0);
    });

    it('advertises standard RateLimit-* headers on successful rate-limited responses', async () => {
      const env = envWith({ AUTH_RATE_LIMIT_MAX: '5', AUTH_RATE_LIMIT_WINDOW_MS: '60000' });
      const handlers = createAuthHandlers({ env });
      await createVerifiedUser({ email: 'rl@example.com', password: 'RateLimit!123' });

      const res = await callRoute(handlers.login, {
        method: 'POST',
        path: '/api/v1/auth/login',
        body: { email: 'rl@example.com', password: 'RateLimit!123' },
      });

      expect(res.status).toBe(200);
      expect(res.headers.get('ratelimit-limit')).toBe('5');
      expect(res.headers.get('ratelimit-remaining')).toBe('4');
      expect(Number(res.headers.get('ratelimit-reset'))).toBeGreaterThan(0);
    });
  });

  describe('Refresh rotation, reuse detection, concurrency, logout & logout-all', () => {
    it('rotates refresh tokens atomically and detects reuse by revoking the entire token family', async () => {
      const handlers = createAuthHandlers({ env: baseEnv });
      await createVerifiedUser({ email: 'rotate@example.com', password: 'RotatePass!123' });

      const { jar: loginJar } = await login(baseEnv, 'rotate@example.com', 'RotatePass!123');
      const originalRefresh = loginJar.get(baseEnv.REFRESH_COOKIE_NAME);
      const originalCsrf = loginJar.get(baseEnv.CSRF_COOKIE_NAME) ?? '';

      // 1. Valid rotation
      const rotated = await callRoute(handlers.refresh, {
        method: 'POST',
        path: '/api/v1/auth/refresh',
        cookies: loginJar.toObject(),
        csrfToken: originalCsrf,
      });
      expect(rotated.status).toBe(200);
      const rotatedJar = new CookieJar().absorb(rotated);
      expect(rotatedJar.get(baseEnv.REFRESH_COOKIE_NAME)).toBeTruthy();
      expect(rotatedJar.get(baseEnv.REFRESH_COOKIE_NAME)).not.toBe(originalRefresh);

      // 2. Replay of the OLD token must trip reuse detection
      const reuse = await callRoute(handlers.refresh, {
        method: 'POST',
        path: '/api/v1/auth/refresh',
        cookies: loginJar.toObject(),
        csrfToken: originalCsrf,
      });
      expect(reuse.status).toBe(401);
      expect(expectErrorEnvelope(reuse).error.code).toBe('REFRESH_TOKEN_REUSED');

      const reuseAudit = await AuditLogModel.findOne({
        action: 'AUTH_REFRESH_REUSE_DETECTED',
      }).lean();
      expect(reuseAudit).not.toBeNull();

      // 3. The newer token is invalidated too: the whole family was revoked
      const afterReuse = await callRoute(handlers.refresh, {
        method: 'POST',
        path: '/api/v1/auth/refresh',
        cookies: rotatedJar.toObject(),
        csrfToken: rotatedJar.get(baseEnv.CSRF_COOKIE_NAME) ?? '',
      });
      expect(afterReuse.status).toBe(401);
      expect(expectErrorEnvelope(afterReuse).error.code).toBe('SESSION_REVOKED');

      // Reuse revocation must clear the browser's auth cookies.
      expect(afterReuse.cookies[baseEnv.REFRESH_COOKIE_NAME]).toBe('');
    });

    it('allows at most one winner on concurrent refresh attempts with the same token', async () => {
      const handlers = createAuthHandlers({ env: baseEnv });
      await createVerifiedUser({ email: 'concurrent@example.com', password: 'Concurrent!123' });

      const { jar } = await login(baseEnv, 'concurrent@example.com', 'Concurrent!123');
      const call = () =>
        callRoute(handlers.refresh, {
          method: 'POST',
          path: '/api/v1/auth/refresh',
          cookies: jar.toObject(),
          csrfToken: jar.get(baseEnv.CSRF_COOKIE_NAME) ?? '',
        });

      const [r1, r2] = await Promise.all([call(), call()]);
      const statuses = [r1.status, r2.status].sort((a, b) => a - b);

      // Exactly one winner; the loser is rejected, never two valid rotations.
      expect(statuses[0]).toBe(200);
      expect(statuses[1]).toBeGreaterThanOrEqual(400);

      const active = await SessionModel.countDocuments({
        rotationStatus: 'active',
        revokedAt: null,
      });
      expect(active).toBeLessThanOrEqual(1);
    });

    it('rejects expired refresh tokens', async () => {
      const handlers = createAuthHandlers({ env: baseEnv });
      const user = await createVerifiedUser({
        email: 'expired@example.com',
        password: 'ExpiredPass!123',
      });

      const rawToken = 'expired-raw-token-value-1234567890';
      await SessionModel.create({
        userId: user._id,
        refreshTokenHash: hashRefreshToken(rawToken, baseEnv.REFRESH_TOKEN_SECRET),
        familyId: 'fam_expired_12345',
        expiresAt: new Date(Date.now() - 10_000),
      });

      const res = await callRoute(handlers.refresh, {
        method: 'POST',
        path: '/api/v1/auth/refresh',
        cookies: {
          [baseEnv.REFRESH_COOKIE_NAME]: rawToken,
          [baseEnv.CSRF_COOKIE_NAME]: 'csrf123',
        },
        csrfToken: 'csrf123',
      });

      expect(res.status).toBe(401);
      expect(expectErrorEnvelope(res).error.code).toBe('REFRESH_TOKEN_EXPIRED');
    });

    it('supports idempotent logout and full-device logout-all with tokenVersion invalidation', async () => {
      const handlers = createAuthHandlers({ env: baseEnv });
      await createVerifiedUser({ email: 'logout@example.com', password: 'LogoutPass!123' });

      const { jar: jar1 } = await login(baseEnv, 'logout@example.com', 'LogoutPass!123');
      const { jar: jar2 } = await login(baseEnv, 'logout@example.com', 'LogoutPass!123');

      const logoutRes = await callRoute(handlers.logout, {
        method: 'POST',
        path: '/api/v1/auth/logout',
        cookies: jar1.toObject(),
        csrfToken: jar1.get(baseEnv.CSRF_COOKIE_NAME) ?? '',
      });
      expect(logoutRes.status).toBe(200);
      expect(logoutRes.cookies[baseEnv.REFRESH_COOKIE_NAME]).toBe('');

      const meAfterLogout = await callRoute(handlers.me, {
        path: '/api/v1/auth/me',
        cookies: { [baseEnv.ACCESS_COOKIE_NAME]: jar1.get(baseEnv.ACCESS_COOKIE_NAME) ?? '' },
      });
      expect(meAfterLogout.status).toBe(401);

      // Repeated / unauthenticated logout stays safe and idempotent.
      const repeat = await callRoute(handlers.logout, {
        method: 'POST',
        path: '/api/v1/auth/logout',
      });
      expect(repeat.status).toBe(200);

      const me2Before = await callRoute(handlers.me, {
        path: '/api/v1/auth/me',
        cookies: { [baseEnv.ACCESS_COOKIE_NAME]: jar2.get(baseEnv.ACCESS_COOKIE_NAME) ?? '' },
      });
      expect(me2Before.status).toBe(200);

      const logoutAll = await callRoute(handlers.logoutAll, {
        method: 'POST',
        path: '/api/v1/auth/logout-all',
        cookies: jar2.toObject(),
        csrfToken: jar2.get(baseEnv.CSRF_COOKIE_NAME) ?? '',
      });
      expect(logoutAll.status).toBe(200);

      const me2After = await callRoute(handlers.me, {
        path: '/api/v1/auth/me',
        cookies: { [baseEnv.ACCESS_COOKIE_NAME]: jar2.get(baseEnv.ACCESS_COOKIE_NAME) ?? '' },
      });
      expect(me2After.status).toBe(401);

      const user = await UserModel.findOne({ email: 'logout@example.com' }).lean();
      expect(user?.tokenVersion).toBeGreaterThan(0);
    });
  });

  describe('Access-token verification, RBAC, CSRF, Origins & log redaction', () => {
    it('enforces access token validity, signature, issuer, audience, expiry, and suspended status on /me', async () => {
      const handlers = createAuthHandlers({ env: baseEnv });
      const user = await createVerifiedUser({
        email: 'me@example.com',
        password: 'MePassword!123',
      });

      const unauth = await callRoute(handlers.me, { path: '/api/v1/auth/me' });
      expect(unauth.status).toBe(401);
      expect(expectErrorEnvelope(unauth).error.code).toBe('AUTHENTICATION_REQUIRED');

      const { jar } = await login(baseEnv, 'me@example.com', 'MePassword!123');
      const access = jar.get(baseEnv.ACCESS_COOKIE_NAME) ?? '';

      const me = await callRoute(handlers.me, {
        path: '/api/v1/auth/me',
        cookies: { [baseEnv.ACCESS_COOKIE_NAME]: access },
      });
      expect(me.status).toBe(200);
      const meUser = expectSuccessEnvelope<{ user: Record<string, unknown> }>(me).data.user;
      expect(Object.keys(meUser).sort()).toEqual([
        'accountStatus',
        'createdAt',
        'email',
        'emailVerified',
        'fitnessLevel',
        'id',
        'name',
        'preferredEnvironment',
        'role',
        'weeklyGoalSessions',
      ]);

      const expiredToken = jwt.sign(
        { sid: '676000000000000000000001', tv: 0, role: 'member' },
        baseEnv.JWT_ACCESS_SECRET,
        {
          algorithm: 'HS256',
          issuer: baseEnv.JWT_ISSUER,
          audience: baseEnv.JWT_AUDIENCE,
          subject: user._id.toString(),
          jwtid: 'jti-1',
          expiresIn: -10,
        },
      );
      const expired = await callRoute(handlers.me, {
        path: '/api/v1/auth/me',
        headers: { authorization: `Bearer ${expiredToken}` },
      });
      expect(expired.status).toBe(401);
      expect(expectErrorEnvelope(expired).error.code).toBe('ACCESS_TOKEN_EXPIRED');

      const claims = {
        userId: user._id.toString(),
        sessionId: '676000000000000000000001',
        tokenVersion: 0,
        role: 'member' as const,
      };
      const wrongSig = signAccessToken(claims, {
        ...baseEnv,
        JWT_ACCESS_SECRET: 'b'.repeat(64),
      });
      const wrongIss = signAccessToken(claims, { ...baseEnv, JWT_ISSUER: 'other-issuer' });
      const wrongAud = signAccessToken(claims, { ...baseEnv, JWT_AUDIENCE: 'other-aud' });

      for (const badToken of [wrongSig, wrongIss, wrongAud, 'not.a.jwt']) {
        const res = await callRoute(handlers.me, {
          path: '/api/v1/auth/me',
          headers: { authorization: `Bearer ${badToken}` },
        });
        expect(res.status).toBe(401);
      }

      await UserModel.updateOne({ _id: user._id }, { $set: { accountStatus: 'suspended' } });
      const suspendedMe = await callRoute(handlers.me, {
        path: '/api/v1/auth/me',
        cookies: { [baseEnv.ACCESS_COOKIE_NAME]: access },
      });
      expect(suspendedMe.status).toBe(403);
      expect(expectErrorEnvelope(suspendedMe).error.code).toBe('ACCOUNT_SUSPENDED');
    });

    it('resolves role from the database so a forged JWT role claim cannot escalate privileges', async () => {
      const env = baseEnv;
      const adminOnly = createApiHandler(
        {
          requireDb: true,
          requireAuth: true,
          allowedRoles: ['admin', 'super_admin'],
          envOverride: env,
        },
        ({ requestId }) => nextSuccess(requestId, 200, { ok: true }),
      );
      const superOnly = createApiHandler(
        { requireDb: true, requireAuth: true, allowedRoles: ['super_admin'], envOverride: env },
        ({ requestId }) => nextSuccess(requestId, 200, { ok: true }),
      );

      const member = await createVerifiedUser({
        email: 'm@example.com',
        password: 'MemberPass!123',
        role: 'member',
      });
      const admin = await createVerifiedUser({
        email: 'a@example.com',
        password: 'AdminPass!123',
        role: 'admin',
      });

      const memberSess = await SessionModel.create({
        userId: member._id,
        refreshTokenHash: 'c'.repeat(64),
        familyId: 'fam_rbac_1',
        expiresAt: new Date(Date.now() + 60_000),
      });
      const adminSess = await SessionModel.create({
        userId: admin._id,
        refreshTokenHash: 'd'.repeat(64),
        familyId: 'fam_rbac_2',
        expiresAt: new Date(Date.now() + 60_000),
      });

      // Forged claim says super_admin; the database says member.
      const forgedMemberToken = signAccessToken(
        {
          userId: member._id.toString(),
          sessionId: memberSess._id.toString(),
          tokenVersion: 0,
          role: 'super_admin',
        },
        env,
      );
      const adminToken = signAccessToken(
        {
          userId: admin._id.toString(),
          sessionId: adminSess._id.toString(),
          tokenVersion: 0,
          role: 'admin',
        },
        env,
      );

      const bearer = (t: string) => ({ headers: { authorization: `Bearer ${t}` } });

      expect((await callRoute(adminOnly, bearer(forgedMemberToken))).status).toBe(403);
      expect((await callRoute(adminOnly, bearer(adminToken))).status).toBe(200);
      expect((await callRoute(superOnly, bearer(adminToken))).status).toBe(403);
    });

    it('rejects CSRF mismatches and disallowed Origins/Referers, and sets Secure cookies in production', async () => {
      const env = envWith({
        NODE_ENV: 'production',
        COOKIE_SAME_SITE: 'none',
        COOKIE_SECURE: 'true',
      });
      const handlers = createAuthHandlers({ env });
      await createVerifiedUser({ email: 'csrf@example.com', password: 'CsrfPassword!123' });

      const loginRes = await callRoute(handlers.login, {
        method: 'POST',
        path: '/api/v1/auth/login',
        origin: 'https://gymmy-beta.vercel.app',
        body: { email: 'csrf@example.com', password: 'CsrfPassword!123' },
      });
      expect(loginRes.status).toBe(200);

      const jar = new CookieJar().absorb(loginRes);
      const accessRaw = loginRes.rawSetCookie.find((c) =>
        c.startsWith(`${env.ACCESS_COOKIE_NAME}=`),
      );
      const refreshRaw = loginRes.rawSetCookie.find((c) =>
        c.startsWith(`${env.REFRESH_COOKIE_NAME}=`),
      );
      expect(accessRaw).toMatch(/Secure/i);
      expect(accessRaw).toMatch(/SameSite=None/i);
      expect(refreshRaw).toMatch(/Secure/i);
      expect(refreshRaw).toMatch(/SameSite=None/i);

      // Missing X-CSRF-Token on a cookie-authenticated refresh
      const missingCsrf = await callRoute(handlers.refresh, {
        method: 'POST',
        path: '/api/v1/auth/refresh',
        origin: 'https://gymmy-beta.vercel.app',
        cookies: jar.toObject(),
      });
      expect(missingCsrf.status).toBe(403);
      expect(expectErrorEnvelope(missingCsrf).error.code).toBe('CSRF_TOKEN_INVALID');

      // Mismatched token on logout-all
      const badCsrf = await callRoute(handlers.logoutAll, {
        method: 'POST',
        path: '/api/v1/auth/logout-all',
        origin: 'https://gymmy-beta.vercel.app',
        cookies: jar.toObject(),
        csrfToken: 'wrong-token',
      });
      expect(badCsrf.status).toBe(403);

      // Disallowed Referer on a state-changing request that carries no Origin
      const badReferer = await callRoute(handlers.login, {
        method: 'POST',
        path: '/api/v1/auth/login',
        origin: null,
        headers: { referer: 'https://evil.example.com/phish' },
        body: { email: 'csrf@example.com', password: 'CsrfPassword!123' },
      });
      expect(badReferer.status).toBe(403);
    });

    it('never writes passwords, password hashes, cookies, or tokens to structured logs', async () => {
      let logOutput = '';
      const stream = new Writable({
        write(chunk: Buffer, _encoding, callback) {
          logOutput += chunk.toString('utf8');
          callback();
        },
      });
      const env = envWith({ LOG_LEVEL: 'info' });
      const logger = pino(
        { level: 'info', redact: { paths: LOG_REDACT_PATHS, censor: '[REDACTED]' } },
        stream,
      );
      const handlers = createAuthHandlers({ env, logger });
      const secretPass = 'UltraSecretPassword!987';

      await createVerifiedUser({ email: 'logs@example.com', password: secretPass });

      const loginRes = await callRoute(handlers.login, {
        method: 'POST',
        path: '/api/v1/auth/login',
        body: { email: 'logs@example.com', password: secretPass },
      });
      const jar = new CookieJar().absorb(loginRes);
      const access = jar.get(env.ACCESS_COOKIE_NAME) ?? '';
      const refresh = jar.get(env.REFRESH_COOKIE_NAME) ?? '';

      await callRoute(handlers.me, {
        path: '/api/v1/auth/me',
        cookies: { [env.ACCESS_COOKIE_NAME]: access },
        headers: { authorization: `Bearer ${access}` },
      });

      expect(logOutput).not.toContain(secretPass);
      expect(logOutput).not.toContain('$argon2id$');
      expect(logOutput).not.toContain(access || 'NO_COOKIE');
      expect(logOutput).not.toContain(refresh || 'NO_REFRESH');
    });
  });
});
