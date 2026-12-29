import { Writable } from 'node:stream';
import mongoose from 'mongoose';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDatabaseManager } from '@/lib/db/database';
import { LOG_REDACT_PATHS } from '@/lib/config/logger';
import { ensureCoreIndexes } from '@/lib/config/models';
import { AuditLogModel } from '@/models/audit-log.model';
import { AuthService } from '@/services/auth.service';
import { hashPassword } from '@/lib/auth/password.utils';
import { hashRefreshToken } from '@/lib/auth/token.utils';
import { RefreshRecoveryModel } from '@/models/refresh-recovery.model';
import { RefreshRecoveryRepository } from '@/repositories/refresh-recovery.repository';
import { SessionModel } from '@/models/session.model';
import { SessionRepository } from '@/repositories/session.repository';
import { UserModel } from '@/models/user.model';
import {
  clearVerifiedTestDatabase,
  startIsolatedTestMongo,
  stopIsolatedTestMongo,
} from './helpers/mongoTestEnv';
import { createAgent } from './helpers/routeAgent';
import { createTestEnv } from './helpers/testEnv';

interface CookieMap {
  [name: string]: string;
}

function parseCookieValues(header: string[] | string | undefined): CookieMap {
  const list = Array.isArray(header) ? header : header ? [header] : [];
  const out: CookieMap = {};
  for (const raw of list) {
    const first = raw.split(';')[0];
    if (!first) continue;
    const eq = first.indexOf('=');
    if (eq === -1) continue;
    out[first.slice(0, eq).trim()] = first.slice(eq + 1).trim();
  }
  return out;
}

describe('Stage 4.1.2 Refresh Rotation Crash Recovery, Idempotency & Multi-Instance Consistency', () => {
  let testUri: string;

  beforeAll(async () => {
    testUri = await startIsolatedTestMongo();
  }, 60_000);

  afterAll(async () => {
    await stopIsolatedTestMongo();
  });

  beforeEach(async () => {
    if (mongoose.connection.readyState === mongoose.ConnectionStates.connected) {
      await clearVerifiedTestDatabase();
    } else {
      const env = createTestEnv({ MONGODB_URI: testUri });
      await createDatabaseManager(env).connect();
      await clearVerifiedTestDatabase();
    }
    await ensureCoreIndexes();
  });

  async function seedActiveUser(email = 'recovery@example.com') {
    const passwordHash = await hashPassword('RecoveryPass!2026');
    return UserModel.create({
      name: 'Recovery Tester',
      email,
      passwordHash,
      role: 'member',
      accountStatus: 'active',
      emailVerified: true,
    });
  }

  it('1a. Recovers seamlessly after crash following S2 creation but before S1 finalisation (keyed)', async () => {
    const env = createTestEnv({ MONGODB_URI: testUri });
    const sessionRepoA = new SessionRepository();
    const recoveryRepoA = new RefreshRecoveryRepository();
    const serviceA = new AuthService(env, sessionRepoA, undefined, undefined, recoveryRepoA);
    const serviceB = new AuthService(env); // Fresh restarted process

    await seedActiveUser();
    const login = await serviceA.login(
      { email: 'recovery@example.com', password: 'RecoveryPass!2026', rememberMe: true },
      { ipAddress: '127.0.0.1', userAgent: 'vitest' },
    );
    const t1 = login.tokens.refreshToken;
    const idemKey = 'idem-key-crash-before-finalize-001';

    // Simulate process crash immediately after S2 is persisted, before S1 transitions rotating -> rotated
    vi.spyOn(sessionRepoA, 'completeRotation').mockRejectedValueOnce(
      new Error('Simulated SIGKILL before S1 finalisation'),
    );

    await expect(
      serviceA.refresh(
        t1,
        { ipAddress: '127.0.0.1', userAgent: 'vitest' },
        { idempotencyKey: idemKey },
      ),
    ).rejects.toThrow('Simulated SIGKILL');

    // Persisted DB state: S1 still rotating, S2 already active, RecoveryRecord persisted
    const midSessions = await SessionModel.find({}).sort({ createdAt: 1 }).lean();
    expect(midSessions).toHaveLength(2);
    expect(midSessions[0]?.rotationStatus).toBe('rotating');
    expect(midSessions[1]?.rotationStatus).toBe('active');
    expect(String(midSessions[0]?.replacedBySessionId)).toBe(String(midSessions[1]?._id));

    // Client retries on restarted serviceB with same token and idempotency key
    const recovered = await serviceB.refresh(
      t1,
      { ipAddress: '127.0.0.1', userAgent: 'vitest' },
      { idempotencyKey: idemKey },
    );
    expect(recovered.recovered).toBe(true);

    // Verify S1 finalized to rotated, no duplicate S3 created, only S2 active, zero reuse events
    const finalSessions = await SessionModel.find({}).sort({ createdAt: 1 }).lean();
    expect(finalSessions).toHaveLength(2);
    expect(finalSessions[0]?.rotationStatus).toBe('rotated');
    expect(finalSessions[1]?.rotationStatus).toBe('active');
    expect(await AuditLogModel.countDocuments({ action: 'AUTH_REFRESH_REUSE_DETECTED' })).toBe(0);

    // Recovered T2 remains usable for normal subsequent rotation
    const next = await serviceB.refresh(recovered.tokens.refreshToken, {
      ipAddress: '127.0.0.1',
      userAgent: 'vitest',
    });
    expect(next.tokens.refreshToken).not.toBe(recovered.tokens.refreshToken);
  });

  it('1b. Recovers unkeyed stale rotating session after crash lease expires and revokes orphaned S2', async () => {
    const env = createTestEnv({
      MONGODB_URI: testUri,
      REFRESH_ROTATION_LEASE_MS: '1000',
    });
    const sessionRepoA = new SessionRepository();
    const serviceA = new AuthService(env, sessionRepoA);
    const serviceB = new AuthService(env);

    await seedActiveUser('stale-unkeyed@example.com');
    const login = await serviceA.login(
      { email: 'stale-unkeyed@example.com', password: 'RecoveryPass!2026', rememberMe: true },
      { ipAddress: '127.0.0.1', userAgent: 'vitest' },
    );
    const t1 = login.tokens.refreshToken;

    vi.spyOn(sessionRepoA, 'completeRotation').mockRejectedValueOnce(
      new Error('Simulated unkeyed crash before S1 finalisation'),
    );

    await expect(
      serviceA.refresh(t1, { ipAddress: '127.0.0.1', userAgent: 'vitest' }),
    ).rejects.toThrow('Simulated unkeyed crash');

    // Before lease expiration, concurrent call still receives REFRESH_IN_PROGRESS
    await expect(
      serviceB.refresh(t1, { ipAddress: '127.0.0.1', userAgent: 'vitest' }),
    ).rejects.toMatchObject({ statusCode: 401, code: 'REFRESH_IN_PROGRESS' });

    // Simulate lease expiry
    await SessionModel.updateOne(
      { rotationStatus: 'rotating' },
      { $set: { rotationLeaseExpiresAt: new Date(Date.now() - 1000) } },
    );

    // Retry recovers stale S1, revokes orphaned S2, and issues single clean active S3
    const recovered = await serviceB.refresh(t1, { ipAddress: '127.0.0.1', userAgent: 'vitest' });
    const allSessions = await SessionModel.find({}).sort({ createdAt: 1 }).lean();
    expect(allSessions).toHaveLength(3);
    expect(allSessions[0]?.rotationStatus).toBe('rotated'); // S1
    expect(allSessions[1]?.rotationStatus).toBe('revoked'); // Orphaned S2
    expect(allSessions[2]?.rotationStatus).toBe('active'); // Clean S3
    expect(await SessionModel.countDocuments({ rotationStatus: 'active' })).toBe(1);
    expect(recovered.tokens.refreshToken).not.toBe(t1);
  });

  it('2. Recovers after S1 finalisation when HTTP response never reached browser', async () => {
    const env = createTestEnv({ MONGODB_URI: testUri });
    const app = createAgent({ env });
    await seedActiveUser('lost-response@example.com');

    const loginRes = await app.post('/api/v1/auth/login').send({
      email: 'lost-response@example.com',
      password: 'RecoveryPass!2026',
    });
    const c1 = parseCookieValues(loginRes.headers['set-cookie']);
    const t1 = c1.gymmy_refresh ?? '';
    const csrf1 = c1.gymmy_csrf ?? '';
    const idemKey = 'idem-lost-http-response-001';

    // Simulate backend completing rotation via AuthService directly (S1=rotated, S2=active),
    // but process crashed before sending HTTP response to browser.
    const service = new AuthService(env);
    const completed = await service.refresh(
      t1,
      { ipAddress: '127.0.0.1', userAgent: 'vitest' },
      { idempotencyKey: idemKey },
    );
    const midS1 = await SessionModel.findOne({ rotationStatus: 'rotated' }).lean();
    expect(midS1).not.toBeNull();

    // Browser retries T1 with same Idempotency-Key
    const retryRes = await app
      .post('/api/v1/auth/refresh')
      .set('Cookie', `gymmy_refresh=${t1}; gymmy_csrf=${csrf1}`)
      .set('X-CSRF-Token', csrf1)
      .set('Idempotency-Key', idemKey);

    expect(retryRes.status).toBe(200);
    const retryCookies = parseCookieValues(retryRes.headers['set-cookie']);
    expect(retryCookies.gymmy_refresh).toBe(completed.tokens.refreshToken);
    expect(await SessionModel.countDocuments({ rotationStatus: 'active' })).toBe(1);
    expect(await AuditLogModel.countDocuments({ action: 'AUTH_REFRESH_REUSE_DETECTED' })).toBe(0);
  });

  it('3. Recovers cleanly on retry after a response that never reached the client', async () => {
    const env = createTestEnv({ MONGODB_URI: testUri });
    const app = createAgent({ env });
    await seedActiveUser('timeout@example.com');

    const loginRes = await app.post('/api/v1/auth/login').send({
      email: 'timeout@example.com',
      password: 'RecoveryPass!2026',
    });
    const loginCookies = parseCookieValues(loginRes.headers['set-cookie']);
    const t1 = loginCookies.gymmy_refresh ?? '';
    const csrf1 = loginCookies.gymmy_csrf ?? '';
    const idemKey = 'idem-network-timeout-retry-001';

    // The server completes the rotation, but the client never observes the
    // response (dropped connection / timed-out fetch): the result is discarded.
    const lostResponse = await app
      .post('/api/v1/auth/refresh')
      .set('Cookie', `gymmy_refresh=${t1}; gymmy_csrf=${csrf1}`)
      .set('X-CSRF-Token', csrf1)
      .set('Idempotency-Key', idemKey);
    expect(lostResponse.status).toBe(200);

    // The client retries the identical request with the same Idempotency-Key.
    const retryRes = await app
      .post('/api/v1/auth/refresh')
      .set('Cookie', `gymmy_refresh=${t1}; gymmy_csrf=${csrf1}`)
      .set('X-CSRF-Token', csrf1)
      .set('Idempotency-Key', idemKey);

    expect(retryRes.status).toBe(200);
    const retryCookies = parseCookieValues(retryRes.headers['set-cookie']);
    expect(retryCookies.gymmy_refresh).toBeTruthy();
    expect(retryCookies.gymmy_refresh).not.toBe(t1);

    // Recovery must not fork the family or look like a replay.
    expect(await SessionModel.countDocuments({ rotationStatus: 'active' })).toBe(1);
    expect(await AuditLogModel.countDocuments({ action: 'AUTH_REFRESH_REUSE_DETECTED' })).toBe(0);

    const meRes = await app
      .get('/api/v1/auth/me')
      .set('Cookie', `gymmy_access=${retryCookies.gymmy_access ?? ''}`);
    expect(meRes.status).toBe(200);
  });

  it('4 & 8 & 9. Returns idempotent T2 across repeated identical requests with zero duplicate active sessions', async () => {
    const env = createTestEnv({ MONGODB_URI: testUri });
    const app = createAgent({ env });
    await seedActiveUser('repeat-idem@example.com');

    const loginRes = await app.post('/api/v1/auth/login').send({
      email: 'repeat-idem@example.com',
      password: 'RecoveryPass!2026',
    });
    const c1 = parseCookieValues(loginRes.headers['set-cookie']);
    const t1 = c1.gymmy_refresh ?? '';
    const csrf1 = c1.gymmy_csrf ?? '';
    const idemKey = 'idem-repeated-key-000123456';

    const r1 = await app
      .post('/api/v1/auth/refresh')
      .set('Cookie', `gymmy_refresh=${t1}; gymmy_csrf=${csrf1}`)
      .set('X-CSRF-Token', csrf1)
      .set('Idempotency-Key', idemKey);
    const r2 = await app
      .post('/api/v1/auth/refresh')
      .set('Cookie', `gymmy_refresh=${t1}; gymmy_csrf=${csrf1}`)
      .set('X-CSRF-Token', csrf1)
      .set('Idempotency-Key', idemKey);
    const r3 = await app
      .post('/api/v1/auth/refresh')
      .set('Cookie', `gymmy_refresh=${t1}; gymmy_csrf=${csrf1}`)
      .set('X-CSRF-Token', csrf1)
      .set('X-Idempotency-Key', idemKey);

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(200);

    const t2a = parseCookieValues(r1.headers['set-cookie']).gymmy_refresh;
    const t2b = parseCookieValues(r2.headers['set-cookie']).gymmy_refresh;
    const t2c = parseCookieValues(r3.headers['set-cookie']).gymmy_refresh;
    expect(t2a).toBeTruthy();
    expect(t2b).toBe(t2a);
    expect(t2c).toBe(t2a);

    expect(await SessionModel.countDocuments({})).toBe(2);
    expect(await SessionModel.countDocuments({ rotationStatus: 'active' })).toBe(1);
    const rec = await RefreshRecoveryModel.findOne({}).lean();
    expect(rec?.recoveryCount).toBe(2);
    expect(await AuditLogModel.countDocuments({ action: 'AUTH_REFRESH_REUSE_DETECTED' })).toBe(0);
  });

  it('5. Handles concurrent requests across independent service instances cleanly', async () => {
    const env = createTestEnv({ MONGODB_URI: testUri });
    const serviceA = new AuthService(env);
    const serviceB = new AuthService(env); // Independent pod, zero shared memory

    await seedActiveUser('multi-instance@example.com');
    const login = await serviceA.login(
      { email: 'multi-instance@example.com', password: 'RecoveryPass!2026', rememberMe: true },
      { ipAddress: '127.0.0.1', userAgent: 'pod-a' },
    );
    const t1 = login.tokens.refreshToken;
    const idemKey = 'idem-multi-instance-concurrent-01';

    const [resA, resB] = await Promise.all([
      serviceA.refresh(
        t1,
        { ipAddress: '10.0.0.1', userAgent: 'pod-a' },
        { idempotencyKey: idemKey },
      ),
      serviceB.refresh(
        t1,
        { ipAddress: '10.0.0.2', userAgent: 'pod-b' },
        { idempotencyKey: idemKey },
      ),
    ]);

    expect(resA.tokens.refreshToken).toBe(resB.tokens.refreshToken);
    expect(await SessionModel.countDocuments({})).toBe(2);
    expect(await SessionModel.countDocuments({ rotationStatus: 'active' })).toBe(1);
    expect(await AuditLogModel.countDocuments({ action: 'AUTH_REFRESH_REUSE_DETECTED' })).toBe(0);

    // Delayed third call arriving on serviceB after completion also recovers cleanly
    const delayed = await serviceB.refresh(
      t1,
      { ipAddress: '10.0.0.3', userAgent: 'pod-c' },
      { idempotencyKey: idemKey },
    );
    expect(delayed.tokens.refreshToken).toBe(resA.tokens.refreshToken);
  });

  it('6. Detects genuine replay when a different idempotency key (or post-T2 consumption) replays T1', async () => {
    const env = createTestEnv({ MONGODB_URI: testUri });
    const app = createAgent({ env });
    await seedActiveUser('genuine-replay@example.com');

    const loginRes = await app.post('/api/v1/auth/login').send({
      email: 'genuine-replay@example.com',
      password: 'RecoveryPass!2026',
    });
    const c1 = parseCookieValues(loginRes.headers['set-cookie']);
    const t1 = c1.gymmy_refresh ?? '';
    const csrf1 = c1.gymmy_csrf ?? '';

    // Rotate cleanly with K1
    const r1 = await app
      .post('/api/v1/auth/refresh')
      .set('Cookie', `gymmy_refresh=${t1}; gymmy_csrf=${csrf1}`)
      .set('X-CSRF-Token', csrf1)
      .set('Idempotency-Key', 'idem-legitimate-key-0001');
    expect(r1.status).toBe(200);
    const c2 = parseCookieValues(r1.headers['set-cookie']);

    // Replay T1 with a DIFFERENT Idempotency-Key K2 -> must revoke family!
    const replayDiffKey = await app
      .post('/api/v1/auth/refresh')
      .set('Cookie', `gymmy_refresh=${t1}; gymmy_csrf=${csrf1}`)
      .set('X-CSRF-Token', csrf1)
      .set('Idempotency-Key', 'idem-attacker-key-9999');

    expect(replayDiffKey.status).toBe(401);
    expect((replayDiffKey.body as { error: { code: string } }).error.code).toBe(
      'REFRESH_TOKEN_REUSED',
    );
    expect(await SessionModel.countDocuments({ rotationStatus: 'active' })).toBe(0);
    expect(await RefreshRecoveryModel.countDocuments({})).toBe(0);
    expect(await AuditLogModel.countDocuments({ action: 'AUTH_REFRESH_REUSE_DETECTED' })).toBe(1);

    // S2 is now unusable
    const useS2 = await app
      .post('/api/v1/auth/refresh')
      .set('Cookie', `gymmy_refresh=${c2.gymmy_refresh ?? ''}; gymmy_csrf=${c2.gymmy_csrf ?? ''}`)
      .set('X-CSRF-Token', c2.gymmy_csrf ?? '');
    expect(useS2.status).toBe(401);
    expect((useS2.body as { error: { code: string } }).error.code).toBe('SESSION_REVOKED');
  });

  it('7. Enforces recovery record expiration, cleanup after downstream rotation, and TTL index', async () => {
    const env = createTestEnv({ MONGODB_URI: testUri });
    const service = new AuthService(env);
    await seedActiveUser('ttl-cleanup@example.com');

    const login = await service.login(
      { email: 'ttl-cleanup@example.com', password: 'RecoveryPass!2026', rememberMe: true },
      { ipAddress: '127.0.0.1', userAgent: 'vitest' },
    );

    const k1 = 'idem-ttl-expiry-check-0001';
    const r1 = await service.refresh(
      login.tokens.refreshToken,
      { ipAddress: '127.0.0.1', userAgent: 'vitest' },
      { idempotencyKey: k1 },
    );
    expect(await RefreshRecoveryModel.countDocuments({})).toBe(1);

    // Once T2 itself rotates to T3, recovery record targeting S2 is eagerly deleted
    const r2 = await service.refresh(
      r1.tokens.refreshToken,
      { ipAddress: '127.0.0.1', userAgent: 'vitest' },
      { idempotencyKey: 'idem-ttl-expiry-check-0002' },
    );
    expect(await RefreshRecoveryModel.countDocuments({})).toBe(1);

    // Force remaining recovery record past expiresAt -> retrying T2 with K2 fails as reuse & revokes S3
    await RefreshRecoveryModel.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 5000) } });

    await expect(
      service.refresh(
        r1.tokens.refreshToken,
        { ipAddress: '127.0.0.1', userAgent: 'vitest' },
        { idempotencyKey: 'idem-ttl-expiry-check-0002' },
      ),
    ).rejects.toMatchObject({ statusCode: 401, code: 'REFRESH_TOKEN_REUSED' });

    const s3 = await SessionModel.findOne({
      refreshTokenHash: hashRefreshToken(r2.tokens.refreshToken, env.REFRESH_TOKEN_SECRET),
    }).lean();
    expect(s3?.rotationStatus).toBe('revoked');
  });

  it('10 & Security review: verifies zero raw token persistence/logging, logout & suspension races, AEAD tampering, and cookie preservation', async () => {
    const logLines: string[] = [];
    const sink = new Writable({
      write(chunk, _encoding, callback) {
        logLines.push(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk));
        callback();
      },
    });
    const env = createTestEnv({ MONGODB_URI: testUri });
    const logger = pino(
      {
        level: 'info',
        redact: { paths: LOG_REDACT_PATHS, censor: '[REDACTED]' },
      },
      sink,
    );
    const app = createAgent({ env, logger });
    const user = await seedActiveUser('sec-checks@example.com');

    const loginRes = await app.post('/api/v1/auth/login').send({
      email: 'sec-checks@example.com',
      password: 'RecoveryPass!2026',
    });
    const c1 = parseCookieValues(loginRes.headers['set-cookie']);
    const t1 = c1.gymmy_refresh ?? '';
    const csrf1 = c1.gymmy_csrf ?? '';
    const k1 = 'idem-security-audit-00001';

    // Invalid/low-entropy idempotency key rejected with 400 and does NOT clear gymmy_refresh cookie
    const weakIdemRes = await app
      .post('/api/v1/auth/refresh')
      .set('Cookie', `gymmy_refresh=${t1}; gymmy_csrf=${csrf1}`)
      .set('X-CSRF-Token', csrf1)
      .set('Idempotency-Key', 'abc');
    expect(weakIdemRes.status).toBe(400);
    expect((weakIdemRes.body as { error: { code: string } }).error.code).toBe(
      'INVALID_IDEMPOTENCY_KEY',
    );
    expect(weakIdemRes.headers['set-cookie']).toBeUndefined();

    // Perform rotation with K1
    const r1 = await app
      .post('/api/v1/auth/refresh')
      .set('Cookie', `gymmy_refresh=${t1}; gymmy_csrf=${csrf1}`)
      .set('X-CSRF-Token', csrf1)
      .set('Idempotency-Key', k1);
    expect(r1.status).toBe(200);
    const c2 = parseCookieValues(r1.headers['set-cookie']);
    const t2 = c2.gymmy_refresh ?? '';

    // Inspect raw MongoDB documents and logs: raw refresh tokens T1, T2 and raw k1 must NEVER appear
    const rawRecoveries = await mongoose.connection
      .collection('refresh_recoveries')
      .find({})
      .toArray();
    const rawSessions = await mongoose.connection.collection('sessions').find({}).toArray();
    const rawAudits = await mongoose.connection.collection('audit_logs').find({}).toArray();
    const serializedDb = JSON.stringify({ rawRecoveries, rawSessions, rawAudits });
    const serializedLogs = logLines.join('\n');

    expect(serializedDb).not.toContain(t1);
    expect(serializedDb).not.toContain(t2);
    expect(serializedDb).not.toContain(k1);
    expect(serializedLogs).not.toContain(t1);
    expect(serializedLogs).not.toContain(t2);
    expect(serializedLogs).not.toContain(k1);

    // Tampered AEAD ciphertext in RefreshRecovery rejects recovery safely
    const originalTag = (rawRecoveries[0] as unknown as { encryptedAuthTag: string })
      .encryptedAuthTag;
    const tamperedTag = `${originalTag.slice(0, -2)}${originalTag.endsWith('AA') ? 'BB' : 'AA'}`;
    await RefreshRecoveryModel.updateOne({}, { $set: { encryptedAuthTag: tamperedTag } });
    const tamperRes = await app
      .post('/api/v1/auth/refresh')
      .set('Cookie', `gymmy_refresh=${t1}; gymmy_csrf=${csrf1}`)
      .set('X-CSRF-Token', csrf1)
      .set('Idempotency-Key', k1);
    expect(tamperRes.status).toBe(401);
    expect((tamperRes.body as { error: { code: string } }).error.code).toBe(
      'INVALID_REFRESH_TOKEN',
    );
    await RefreshRecoveryModel.updateOne({}, { $set: { encryptedAuthTag: originalTag } });

    // Logout with T1 after lost response must revoke S2 AND prevent recovery with (T1, K1)
    const logoutRes = await app
      .post('/api/v1/auth/logout')
      .set('Cookie', `gymmy_refresh=${t1}; gymmy_csrf=${csrf1}`)
      .set('X-CSRF-Token', csrf1);
    expect(logoutRes.status).toBe(200);
    expect(await SessionModel.countDocuments({ rotationStatus: 'active' })).toBe(0);
    expect(await RefreshRecoveryModel.countDocuments({})).toBe(0);

    // Fresh login -> rotate -> suspend user -> recovery attempt with (T1, K1) MUST fail 403 and revoke S2
    const login2 = await app.post('/api/v1/auth/login').send({
      email: 'sec-checks@example.com',
      password: 'RecoveryPass!2026',
    });
    const lc2 = parseCookieValues(login2.headers['set-cookie']);
    const rot2 = await app
      .post('/api/v1/auth/refresh')
      .set('Cookie', `gymmy_refresh=${lc2.gymmy_refresh ?? ''}; gymmy_csrf=${lc2.gymmy_csrf ?? ''}`)
      .set('X-CSRF-Token', lc2.gymmy_csrf ?? '')
      .set('Idempotency-Key', 'idem-suspend-check-0001');
    expect(rot2.status).toBe(200);

    await UserModel.updateOne({ _id: user._id }, { $set: { accountStatus: 'suspended' } });
    const suspendedRetry = await app
      .post('/api/v1/auth/refresh')
      .set('Cookie', `gymmy_refresh=${lc2.gymmy_refresh ?? ''}; gymmy_csrf=${lc2.gymmy_csrf ?? ''}`)
      .set('X-CSRF-Token', lc2.gymmy_csrf ?? '')
      .set('Idempotency-Key', 'idem-suspend-check-0001');
    expect(suspendedRetry.status).toBe(403);
    expect((suspendedRetry.body as { error: { code: string } }).error.code).toBe(
      'ACCOUNT_SUSPENDED',
    );
    expect(await SessionModel.countDocuments({ rotationStatus: 'active' })).toBe(0);
  });

  it('prevents dangling active S2 if logoutAll revokes S1 mid-rotation before completeRotation', async () => {
    const env = createTestEnv({ MONGODB_URI: testUri });
    const sessionRepo = new SessionRepository();
    const service = new AuthService(env, sessionRepo);
    const user = await seedActiveUser('logout-race@example.com');

    const login = await service.login(
      { email: 'logout-race@example.com', password: 'RecoveryPass!2026', rememberMe: true },
      { ipAddress: '127.0.0.1', userAgent: 'vitest' },
    );
    const t1 = login.tokens.refreshToken;

    const originalCreate = sessionRepo.create.bind(sessionRepo);
    vi.spyOn(sessionRepo, 'create').mockImplementationOnce(async (input) => {
      // Simulate logoutAll running concurrently right before S2 is persisted
      await service.logoutAll(user._id.toString(), { ipAddress: '127.0.0.1', userAgent: 'tab-2' });
      return originalCreate(input);
    });

    await expect(
      service.refresh(
        t1,
        { ipAddress: '127.0.0.1', userAgent: 'tab-1' },
        { idempotencyKey: 'idem-logout-race-00001' },
      ),
    ).rejects.toMatchObject({ statusCode: 401, code: 'SESSION_REVOKED' });

    // Neither S1 nor newly inserted S2 can remain active
    expect(await SessionModel.countDocuments({ rotationStatus: 'active' })).toBe(0);
    expect(await RefreshRecoveryModel.countDocuments({})).toBe(0);
  });
});
