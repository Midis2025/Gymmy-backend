import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuthHandlers } from '@/lib/api-handlers/auth.handlers';
import { hashPassword } from '@/lib/auth/password.utils';
import { hashRefreshToken } from '@/lib/auth/token.utils';
import type { AppEnv } from '@/lib/config/env';
import { AuditLogModel } from '@/models/audit-log.model';
import { SessionModel } from '@/models/session.model';
import { UserModel } from '@/models/user.model';
import { SessionRepository } from '@/repositories/session.repository';
import { AuthService } from '@/services/auth.service';
import { resetTestDatabase, setupTestDatabase, teardownTestDatabase } from './helpers/dbTestEnv';
import { CookieJar, callRoute, expectErrorEnvelope } from './helpers/routeClient';
import { createTestEnv } from './helpers/testEnv';

let testUri = '';
let env: AppEnv;

const PASSWORD = 'RotateSecure!2026';

async function seedActiveUser(email = 'rotator@example.com') {
  const passwordHash = await hashPassword(PASSWORD);
  return UserModel.create({
    name: 'Rotation Tester',
    email,
    passwordHash,
    role: 'member',
    accountStatus: 'active',
    emailVerified: true,
  });
}

/** Logs in through the real route handler and returns a cookie jar. */
async function loginJar(email: string): Promise<CookieJar> {
  const handlers = createAuthHandlers({ env });
  const res = await callRoute(handlers.login, {
    method: 'POST',
    path: '/api/v1/auth/login',
    body: { email, password: PASSWORD },
  });
  expect(res.status).toBe(200);
  return new CookieJar().absorb(res);
}

function refreshWith(jar: CookieJar, headers: Record<string, string> = {}) {
  const handlers = createAuthHandlers({ env });
  return callRoute(handlers.refresh, {
    method: 'POST',
    path: '/api/v1/auth/refresh',
    cookies: jar.toObject(),
    csrfToken: jar.get(env.CSRF_COOKIE_NAME) ?? '',
    headers,
  });
}

function refreshWithRawToken(rawToken: string) {
  const handlers = createAuthHandlers({ env });
  return callRoute(handlers.refresh, {
    method: 'POST',
    path: '/api/v1/auth/refresh',
    cookies: {
      [env.REFRESH_COOKIE_NAME]: rawToken,
      [env.CSRF_COOKIE_NAME]: 'csrf123',
    },
    csrfToken: 'csrf123',
  });
}

beforeAll(async () => {
  const ctx = await setupTestDatabase();
  testUri = ctx.uri;
  env = ctx.env;
}, 120_000);

afterAll(async () => {
  await teardownTestDatabase();
});

beforeEach(async () => {
  await resetTestDatabase();
});

describe('Stage 4.1.1 Refresh Token Rotation — Concurrency, Persisted State & Replay Security', () => {
  it('handles concurrent refresh requests without invalidating the winning replacement session', async () => {
    await seedActiveUser();
    const jar = await loginJar('rotator@example.com');

    const [resA, resB] = await Promise.all([refreshWith(jar), refreshWith(jar)]);
    const responses = [resA, resB];
    const winner = responses.find((r) => r.status === 200);
    const loser = responses.find((r) => r.status === 401);

    expect(winner).toBeDefined();
    expect(loser).toBeDefined();
    expect(expectErrorEnvelope(loser!).error.code).toBe('REFRESH_IN_PROGRESS');

    // Persisted family state: exactly one rotated + one active session.
    const allSessions = await SessionModel.find({}).sort({ createdAt: 1 }).lean();
    expect(allSessions).toHaveLength(2);
    const [s1, s2] = allSessions;
    expect(s1?.rotationStatus).toBe('rotated');
    expect(s1?.revokedAt).not.toBeNull();
    expect(s1?.replacedBySessionId?.equals(s2?._id ?? new Types.ObjectId())).toBe(true);
    expect(s2?.rotationStatus).toBe('active');
    expect(s2?.revokedAt).toBeNull();
    expect(s2?.familyId).toBe(s1?.familyId);

    // A benign concurrency loss must NOT be recorded as token reuse.
    expect(await AuditLogModel.countDocuments({ action: 'AUTH_REFRESH_REUSE_DETECTED' })).toBe(0);

    // The winning session stays fully usable on /me and on a subsequent rotation.
    const winnerJar = new CookieJar().absorb(winner!);
    const handlers = createAuthHandlers({ env });
    const me = await callRoute(handlers.me, {
      path: '/api/v1/auth/me',
      cookies: { [env.ACCESS_COOKIE_NAME]: winnerJar.get(env.ACCESS_COOKIE_NAME) ?? '' },
    });
    expect(me.status).toBe(200);

    const next = await refreshWith(winnerJar);
    expect(next.status).toBe(200);
  });

  it('prevents a cross-instance race when a second service instance arrives during active DB rotation', async () => {
    const repoA = new SessionRepository();
    const repoB = new SessionRepository();
    const serviceA = new AuthService(env, repoA);
    // Separate instance: no shared in-memory in-flight set, so coordination must
    // come from the database lease, not from process-local state.
    const serviceB = new AuthService(env, repoB);

    const user = await seedActiveUser('inflight@example.com');
    const loginResult = await serviceA.login(
      { email: 'inflight@example.com', password: PASSWORD, rememberMe: true },
      { ipAddress: '127.0.0.1', userAgent: 'vitest' },
    );
    const initialRefresh = loginResult.tokens.refreshToken;

    let releaseCreate!: () => void;
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    let signalInFlight!: () => void;
    const inFlightReached = new Promise<void>((resolve) => {
      signalInFlight = resolve;
    });

    const originalCreate = repoA.create.bind(repoA);
    vi.spyOn(repoA, 'create').mockImplementationOnce(async (input) => {
      signalInFlight();
      await createGate;
      return originalCreate(input);
    });

    const rotationAPromise = serviceA.refresh(initialRefresh, {
      ipAddress: '127.0.0.1',
      userAgent: 'tab-1',
    });

    await inFlightReached;

    await expect(
      serviceB.refresh(initialRefresh, { ipAddress: '127.0.0.1', userAgent: 'tab-2' }),
    ).rejects.toMatchObject({ statusCode: 401, code: 'REFRESH_IN_PROGRESS' });

    releaseCreate();
    const rotationAResult = await rotationAPromise;

    const sessions = await SessionModel.find({ userId: user._id }).sort({ createdAt: 1 }).lean();
    expect(sessions).toHaveLength(2);
    expect(sessions[0]?.rotationStatus).toBe('rotated');
    expect(sessions[1]?.rotationStatus).toBe('active');
    expect(sessions[1]?.revokedAt).toBeNull();

    const followUp = await serviceB.refresh(rotationAResult.tokens.refreshToken, {
      ipAddress: '127.0.0.1',
      userAgent: 'tab-1',
    });
    expect(followUp.tokens.refreshToken).not.toBe(rotationAResult.tokens.refreshToken);
  });

  it('rolls back the claimed session on transient failure so the user is not stranded', async () => {
    const repo = new SessionRepository();
    const service = new AuthService(env, repo);

    await seedActiveUser('rollback@example.com');
    const loginResult = await service.login(
      { email: 'rollback@example.com', password: PASSWORD, rememberMe: true },
      { ipAddress: '127.0.0.1', userAgent: 'vitest' },
    );
    const token = loginResult.tokens.refreshToken;

    vi.spyOn(repo, 'create').mockRejectedValueOnce(new Error('Transient write error'));

    await expect(
      service.refresh(token, { ipAddress: '127.0.0.1', userAgent: 'vitest' }),
    ).rejects.toThrow('Transient write error');

    const restored = await SessionModel.findOne({
      refreshTokenHash: hashRefreshToken(token, env.REFRESH_TOKEN_SECRET),
    }).lean();
    expect(restored?.rotationStatus).toBe('active');
    expect(restored?.revokedAt).toBeNull();
    expect(restored?.replacedBySessionId).toBeNull();

    const retry = await service.refresh(token, {
      ipAddress: '127.0.0.1',
      userAgent: 'vitest',
    });
    expect(retry.tokens.refreshToken).not.toBe(token);
  });

  it('detects genuine sequential replay across repeated rotations and revokes the whole family', async () => {
    const handlers = createAuthHandlers({ env });
    await seedActiveUser('replay@example.com');

    const jar1 = await loginJar('replay@example.com');

    const r2 = await refreshWith(jar1);
    expect(r2.status).toBe(200);
    const jar2 = new CookieJar().absorb(r2);

    const r3 = await refreshWith(jar2);
    expect(r3.status).toBe(200);
    const jar3 = new CookieJar().absorb(r3);

    // Replay of the original T1 after two completed rotations.
    const replay = await refreshWith(jar1);
    expect(replay.status).toBe(401);
    expect(expectErrorEnvelope(replay).error.code).toBe('REFRESH_TOKEN_REUSED');

    const sessions = await SessionModel.find({}).sort({ createdAt: 1 }).lean();
    expect(sessions).toHaveLength(3);
    expect(sessions[0]?.rotationStatus).toBe('rotated');
    expect(sessions[1]?.rotationStatus).toBe('rotated');
    expect(sessions[2]?.rotationStatus).toBe('revoked');
    expect(sessions[2]?.revokedAt).not.toBeNull();

    // The newest session's credentials are both dead.
    const me3 = await callRoute(handlers.me, {
      path: '/api/v1/auth/me',
      cookies: { [env.ACCESS_COOKIE_NAME]: jar3.get(env.ACCESS_COOKIE_NAME) ?? '' },
    });
    expect(me3.status).toBe(401);

    const refresh3 = await refreshWith(jar3);
    expect(refresh3.status).toBe(401);
    expect(expectErrorEnvelope(refresh3).error.code).toBe('SESSION_REVOKED');
  });

  it('rejects logged-out, manually revoked, expired, and unknown refresh tokens safely', async () => {
    const handlers = createAuthHandlers({ env });
    const user = await seedActiveUser('states@example.com');

    // 1. Logged-out token
    const jar = await loginJar('states@example.com');
    await callRoute(handlers.logout, {
      method: 'POST',
      path: '/api/v1/auth/logout',
      cookies: jar.toObject(),
      csrfToken: jar.get(env.CSRF_COOKIE_NAME) ?? '',
    });

    const loggedOut = await refreshWith(jar);
    expect(loggedOut.status).toBe(401);
    expect(expectErrorEnvelope(loggedOut).error.code).toBe('SESSION_REVOKED');

    // 2. Manually revoked token
    const rawRevoked = 'revoked-token-secret-value-1234567890';
    await SessionModel.create({
      userId: user._id,
      refreshTokenHash: hashRefreshToken(rawRevoked, env.REFRESH_TOKEN_SECRET),
      familyId: 'fam_manual_revoked',
      rotationStatus: 'revoked',
      revokedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    });
    const revoked = await refreshWithRawToken(rawRevoked);
    expect(revoked.status).toBe(401);
    expect(expectErrorEnvelope(revoked).error.code).toBe('SESSION_REVOKED');

    // 3. Expired token
    const rawExpired = 'expired-token-secret-value-1234567890';
    await SessionModel.create({
      userId: user._id,
      refreshTokenHash: hashRefreshToken(rawExpired, env.REFRESH_TOKEN_SECRET),
      familyId: 'fam_manual_expired',
      rotationStatus: 'active',
      expiresAt: new Date(Date.now() - 60_000),
    });
    const expired = await refreshWithRawToken(rawExpired);
    expect(expired.status).toBe(401);
    expect(expectErrorEnvelope(expired).error.code).toBe('REFRESH_TOKEN_EXPIRED');

    // 4. Unknown token
    const unknown = await refreshWithRawToken('unknown-token-value-1234567890');
    expect(unknown.status).toBe(401);
    expect(expectErrorEnvelope(unknown).error.code).toBe('INVALID_REFRESH_TOKEN');
  });

  it('expires the rotation lease so an abandoned rotation cannot strand the session forever', async () => {
    // A short lease proves the stale-claim path is driven by the database lease,
    // not by process-local state.
    const shortLeaseEnv = createTestEnv({
      MONGODB_URI: testUri,
      REFRESH_ROTATION_LEASE_MS: '1000',
    });
    const repo = new SessionRepository();
    const service = new AuthService(shortLeaseEnv, repo);

    await seedActiveUser('lease@example.com');
    const loginResult = await service.login(
      { email: 'lease@example.com', password: PASSWORD, rememberMe: true },
      { ipAddress: '127.0.0.1', userAgent: 'vitest' },
    );
    const token = loginResult.tokens.refreshToken;
    const tokenHash = hashRefreshToken(token, shortLeaseEnv.REFRESH_TOKEN_SECRET);

    // Simulate a crashed instance: the session is stuck in `rotating` with an expired lease.
    await SessionModel.updateOne(
      { refreshTokenHash: tokenHash },
      {
        $set: {
          rotationStatus: 'rotating',
          rotationStartedAt: new Date(Date.now() - 60_000),
          rotationLeaseExpiresAt: new Date(Date.now() - 30_000),
        },
      },
    );

    const stuck = await SessionModel.findOne({ refreshTokenHash: tokenHash }).lean();
    expect(stuck?.rotationStatus).toBe('rotating');

    // A fresh instance must be able to reclaim it once the lease has lapsed.
    const recovered = await service.refresh(token, {
      ipAddress: '127.0.0.1',
      userAgent: 'vitest',
    });
    expect(recovered.tokens.refreshToken).not.toBe(token);

    const after = await SessionModel.find({}).sort({ createdAt: 1 }).lean();
    expect(after.some((s) => s.rotationStatus === 'active' && s.revokedAt === null)).toBe(true);
  });
});
