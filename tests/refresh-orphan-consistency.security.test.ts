import { Writable } from 'node:stream';
import mongoose, { Types } from 'mongoose';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDatabaseManager } from '@/lib/db/database';
import { LOG_REDACT_PATHS } from '@/lib/config/logger';
import { ensureCoreIndexes } from '@/lib/config/models';
import { AuditLogModel } from '@/models/audit-log.model';
import { AuthService } from '@/services/auth.service';
import { hashPassword } from '@/lib/auth/password.utils';
import {
  deriveRecoveryEncryptionKey,
  encryptRecoveryPayload,
  generateRefreshToken,
  hashIdempotencyKey,
  hashRefreshToken,
} from '@/lib/auth/token.utils';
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

describe('Stage 4.1.3 Recovery-Record Orphan & Crash Consistency Verification', () => {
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

  async function seedActiveUser(email = 'orphan-audit@example.com') {
    const passwordHash = await hashPassword('AuditSecure!2026');
    return UserModel.create({
      name: 'Audit Tester',
      email,
      passwordHash,
      role: 'member',
      accountStatus: 'active',
      emailVerified: true,
    });
  }

  /**
   * Inserts realistic persisted crash state directly in MongoDB without mocking repositories:
   * S1 in `rotating`, optional RefreshRecovery record, optional S2.
   */
  async function seedPersistedCrashState(params: {
    userId: Types.ObjectId;
    env: ReturnType<typeof createTestEnv>;
    leaseExpiresAt: Date;
    idempotencyKey?: string;
    createRecovery: boolean;
    createS2: boolean;
    s1Status?: 'rotating' | 'rotated';
    recoveryExpiresAt?: Date;
  }) {
    const s1Id = new Types.ObjectId();
    const s2Id = new Types.ObjectId();
    const familyId = `fam_${new Types.ObjectId().toString()}`;
    const t1 = generateRefreshToken();
    const t2 = generateRefreshToken();
    const now = new Date();

    const idemHash = params.idempotencyKey
      ? hashIdempotencyKey(
          params.idempotencyKey,
          { userId: params.userId.toString(), sourceSessionId: s1Id.toString(), familyId },
          params.env.REFRESH_TOKEN_SECRET,
        )
      : null;

    await SessionModel.create({
      _id: s1Id,
      userId: params.userId,
      refreshTokenHash: hashRefreshToken(t1, params.env.REFRESH_TOKEN_SECRET),
      familyId,
      rotationStatus: params.s1Status ?? 'rotating',
      rotationStartedAt: now,
      rotationLeaseExpiresAt: params.s1Status === 'rotated' ? null : params.leaseExpiresAt,
      rotationIdempotencyKeyHash: idemHash,
      revokedAt: now,
      replacedBySessionId: s2Id,
      expiresAt: new Date(now.getTime() + 7 * 24 * 3600_000),
    });

    if (params.createRecovery) {
      if (!idemHash) {
        throw new Error('idempotencyKey required when createRecovery=true');
      }
      const key = deriveRecoveryEncryptionKey(params.env);
      const encrypted = encryptRecoveryPayload(
        { refreshToken: t2, rememberMe: true },
        {
          userId: params.userId.toString(),
          sourceSessionId: s1Id.toString(),
          targetSessionId: s2Id.toString(),
          familyId,
          idempotencyKeyHash: idemHash,
        },
        key,
      );
      await RefreshRecoveryModel.create({
        userId: params.userId,
        sourceSessionId: s1Id,
        targetSessionId: s2Id,
        familyId,
        idempotencyKeyHash: idemHash,
        encryptedCiphertext: encrypted.encryptedCiphertext,
        encryptedIv: encrypted.encryptedIv,
        encryptedAuthTag: encrypted.encryptedAuthTag,
        expiresAt:
          params.recoveryExpiresAt ?? new Date(now.getTime() + params.env.REFRESH_RECOVERY_TTL_MS),
      });
    }

    if (params.createS2) {
      await SessionModel.create({
        _id: s2Id,
        userId: params.userId,
        refreshTokenHash: hashRefreshToken(t2, params.env.REFRESH_TOKEN_SECRET),
        familyId,
        rotationStatus: 'active',
        revokedAt: null,
        replacedBySessionId: null,
        expiresAt: new Date(now.getTime() + 7 * 24 * 3600_000),
      });
    }

    return { s1Id, s2Id, familyId, t1, t2 };
  }

  it('Section 1 CRITICAL: recovers safely when RefreshRecovery exists in MongoDB but S2 does not (pre-lease 401 -> post-lease concurrent multi-instance rotation)', async () => {
    const env = createTestEnv({
      MONGODB_URI: testUri,
      REFRESH_ROTATION_LEASE_MS: '2000',
    });
    const user = await seedActiveUser();
    const idemKey = 'idem-orphan-recovery-without-s2-001';

    // Persist exact crash state: S1=rotating, RefreshRecovery persisted, S2 DOES NOT EXIST
    const { s1Id, s2Id, familyId, t1 } = await seedPersistedCrashState({
      userId: user._id,
      env,
      leaseExpiresAt: new Date(Date.now() + 2000),
      idempotencyKey: idemKey,
      createRecovery: true,
      createS2: false,
    });

    const app = createAgent({ env });

    // 1. Before lease expires: retry receives 401 REFRESH_IN_PROGRESS without clearing T1 cookie or revoking family
    const earlyRetry = await app
      .post('/api/v1/auth/refresh')
      .set('Cookie', `gymmy_refresh=${t1}; gymmy_csrf=csrf-orphan-01`)
      .set('X-CSRF-Token', 'csrf-orphan-01')
      .set('Idempotency-Key', idemKey);
    expect(earlyRetry.status).toBe(401);
    expect((earlyRetry.body as { error: { code: string } }).error.code).toBe('REFRESH_IN_PROGRESS');
    expect(earlyRetry.headers['set-cookie']).toBeUndefined();
    expect(await AuditLogModel.countDocuments({ action: 'AUTH_REFRESH_REUSE_DETECTED' })).toBe(0);

    // 2. Lease expires: two independent backend instances contend simultaneously to recover S1
    await SessionModel.updateOne(
      { _id: s1Id },
      { $set: { rotationLeaseExpiresAt: new Date(Date.now() - 100) } },
    );

    const instanceB = new AuthService(env);
    const instanceC = new AuthService(env);
    const settled = await Promise.allSettled([
      instanceB.refresh(
        t1,
        { ipAddress: '10.0.1.1', userAgent: 'pod-b' },
        { idempotencyKey: idemKey },
      ),
      instanceC.refresh(
        t1,
        { ipAddress: '10.0.1.2', userAgent: 'pod-c' },
        { idempotencyKey: idemKey },
      ),
    ]);

    const fulfilled = settled.filter((r) => r.status === 'fulfilled');
    const rejected = settled.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      statusCode: 401,
      code: 'REFRESH_IN_PROGRESS',
    });

    const t3 = (fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<AuthService['refresh']>>>)
      .value.tokens.refreshToken;
    expect(t3).not.toBe(t1);

    // Persisted DB verification:
    // - Orphan S2_id was never created; exactly 2 sessions exist (S1 rotated -> S3 active)
    // - Orphaned RefreshRecovery pointing to missing S2_id is gone; replaced by S1 -> S3 recovery
    // - Zero false reuse events; exactly 1 AUTH_REFRESH_STALE_RECOVERED audit log
    expect(await SessionModel.findById(s2Id)).toBeNull();
    const finalSessions = await SessionModel.find({ familyId }).sort({ createdAt: 1 }).lean();
    expect(finalSessions).toHaveLength(2);
    expect(finalSessions[0]?.rotationStatus).toBe('rotated');
    expect(finalSessions[1]?.rotationStatus).toBe('active');
    const s3Id = finalSessions[1]?._id;
    expect(s3Id?.equals(s2Id)).toBe(false);
    expect(finalSessions[0]?.replacedBySessionId?.equals(s3Id ?? new Types.ObjectId())).toBe(true);

    const recoveries = await RefreshRecoveryModel.find({ familyId }).lean();
    expect(recoveries).toHaveLength(1);
    expect(recoveries[0]?.targetSessionId.equals(s3Id ?? new Types.ObjectId())).toBe(true);
    expect(await AuditLogModel.countDocuments({ action: 'AUTH_REFRESH_REUSE_DETECTED' })).toBe(0);
    expect(await AuditLogModel.countDocuments({ action: 'AUTH_REFRESH_STALE_RECOVERED' })).toBe(1);

    // S3 remains fully usable afterward
    const next = await instanceC.refresh(t3, { ipAddress: '10.0.1.3', userAgent: 'pod-c' });
    expect(next.tokens.refreshToken).not.toBe(t3);
  });

  it('Section 1 & 3 security: rejects mismatched Idempotency-Key when orphaned RefreshRecovery exists without S2 and revokes family', async () => {
    const env = createTestEnv({ MONGODB_URI: testUri });
    const user = await seedActiveUser('mismatch-orphan@example.com');

    const { familyId, t1 } = await seedPersistedCrashState({
      userId: user._id,
      env,
      leaseExpiresAt: new Date(Date.now() - 100),
      idempotencyKey: 'idem-legit-owner-key-0001',
      createRecovery: true,
      createS2: false,
    });

    const service = new AuthService(env);
    await expect(
      service.refresh(
        t1,
        { ipAddress: '198.51.100.7', userAgent: 'attacker' },
        { idempotencyKey: 'idem-attacker-diff-key-0002' },
      ),
    ).rejects.toMatchObject({ statusCode: 401, code: 'REFRESH_TOKEN_REUSED' });

    const s1 = await SessionModel.findOne({ familyId }).lean();
    expect(s1?.rotationStatus).toBe('revoked');
    expect(await RefreshRecoveryModel.countDocuments({ familyId })).toBe(0);
    expect(await AuditLogModel.countDocuments({ action: 'AUTH_REFRESH_REUSE_DETECTED' })).toBe(1);
  });

  it('Section 2 boundary coverage: covers crash before recovery creation, crash during S2 creation rollback, and crash during stale-recovery cleanup', async () => {
    const env = createTestEnv({ MONGODB_URI: testUri });
    const user = await seedActiveUser('boundaries@example.com');
    const service = new AuthService(env);

    // Boundary A: Persisted S1=rotating BEFORE RefreshRecovery or S2 exists (expired lease)
    const beforeRec = await seedPersistedCrashState({
      userId: user._id,
      env,
      leaseExpiresAt: new Date(Date.now() - 100),
      createRecovery: false,
      createS2: false,
    });
    const resA = await service.refresh(
      beforeRec.t1,
      { ipAddress: '127.0.0.1', userAgent: 'vitest' },
      { idempotencyKey: 'idem-before-rec-retry-0001' },
    );
    expect(resA.tokens.refreshToken).not.toBe(beforeRec.t1);
    expect(
      await SessionModel.countDocuments({ familyId: beforeRec.familyId, rotationStatus: 'active' }),
    ).toBe(1);

    // Boundary B: Synchronous DB error during S2 creation cleans up RefreshRecovery & rolls back S1 immediately
    const sessionRepo = new SessionRepository();
    const recoveryRepo = new RefreshRecoveryRepository();
    const failingService = new AuthService(env, sessionRepo, undefined, undefined, recoveryRepo);
    vi.spyOn(sessionRepo, 'create').mockRejectedValueOnce(new Error('Disk full during S2 insert'));

    await expect(
      failingService.refresh(
        resA.tokens.refreshToken,
        { ipAddress: '127.0.0.1', userAgent: 'vitest' },
        { idempotencyKey: 'idem-fail-s2-create-0001' },
      ),
    ).rejects.toThrow('Disk full');

    const activeAfterB = await SessionModel.findOne({
      familyId: beforeRec.familyId,
      rotationStatus: 'active',
    }).lean();
    if (!activeAfterB) {
      throw new Error('Expected active session after Boundary B rollback');
    }
    expect(
      await SessionModel.countDocuments({ familyId: beforeRec.familyId, rotationStatus: 'active' }),
    ).toBe(1);
    expect(await RefreshRecoveryModel.countDocuments({ sourceSessionId: activeAfterB._id })).toBe(
      0,
    );

    // Boundary C: Crash DURING recovery cleanup (deleteByTargetSessionId throws after T2 -> T3 rotation)
    vi.spyOn(recoveryRepo, 'deleteByTargetSessionId').mockRejectedValueOnce(
      new Error('Crash during recovery cleanup'),
    );
    const k2 = 'idem-cleanup-step2-00001';
    const r2 = await failingService.refresh(
      resA.tokens.refreshToken,
      { ipAddress: '127.0.0.1', userAgent: 'vitest' },
      { idempotencyKey: k2 },
    );
    // T2 -> T3 still succeeded; orphaned recovery record for S1 -> S2 remained uncleaned,
    // verify replaying (T1=resA, k2) CANNOT recover already-rotated S2 and revokes S3 safely!
    const k3 = 'idem-cleanup-step3-00001';
    const r3 = await failingService.refresh(
      r2.tokens.refreshToken,
      { ipAddress: '127.0.0.1', userAgent: 'vitest' },
      { idempotencyKey: k3 },
    );
    expect(r3.tokens.refreshToken).not.toBe(r2.tokens.refreshToken);

    await expect(
      failingService.refresh(
        resA.tokens.refreshToken,
        { ipAddress: '127.0.0.1', userAgent: 'vitest' },
        { idempotencyKey: k2 },
      ),
    ).rejects.toMatchObject({ statusCode: 401, code: 'REFRESH_TOKEN_REUSED' });
    expect(
      await SessionModel.countDocuments({ familyId: beforeRec.familyId, rotationStatus: 'active' }),
    ).toBe(0);
  });

  it('Section 3 & 4 consistency: logout during rotating yields SESSION_REVOKED (not reuse), password change blocks recovery, AAD cross-binding & secret rotation fail closed', async () => {
    const logLines: string[] = [];
    const sink = new Writable({
      write(chunk, _encoding, callback) {
        logLines.push(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk));
        callback();
      },
    });
    const env = createTestEnv({
      MONGODB_URI: testUri,
      REFRESH_RECOVERY_SECRET: 'rec-secret-alpha-1234567890abcdef-recovery-key-v1-0001',
    });
    const logger = pino(
      { level: 'info', redact: { paths: LOG_REDACT_PATHS, censor: '[REDACTED]' } },
      sink,
    );
    const service = new AuthService(env);
    const user = await seedActiveUser('sec-orphan@example.com');
    const otherUser = await seedActiveUser('other-user@example.com');

    // 1. Logout while S1 is in `rotating` state -> retrying T1 returns SESSION_REVOKED (0 false reuse events)
    const state1 = await seedPersistedCrashState({
      userId: user._id,
      env,
      leaseExpiresAt: new Date(Date.now() + 5000),
      idempotencyKey: 'idem-logout-rotating-0001',
      createRecovery: true,
      createS2: false,
    });
    await service.logout(state1.t1, user._id.toString(), {
      ipAddress: '127.0.0.1',
      userAgent: 'vitest',
    });
    await expect(
      service.refresh(
        state1.t1,
        { ipAddress: '127.0.0.1', userAgent: 'vitest' },
        { idempotencyKey: 'idem-logout-rotating-0001' },
      ),
    ).rejects.toMatchObject({ statusCode: 401, code: 'SESSION_REVOKED' });
    expect(await AuditLogModel.countDocuments({ action: 'AUTH_REFRESH_REUSE_DETECTED' })).toBe(0);

    // 2. Password change after S2 creation blocks recovery of (T1, K1)
    const state2 = await seedPersistedCrashState({
      userId: user._id,
      env,
      leaseExpiresAt: new Date(Date.now() - 100),
      s1Status: 'rotated',
      idempotencyKey: 'idem-pw-change-rec-0001',
      createRecovery: true,
      createS2: true,
    });
    await UserModel.updateOne(
      { _id: user._id },
      { $set: { passwordChangedAt: new Date(Date.now() + 1000) } },
    );
    await expect(
      service.refresh(
        state2.t1,
        { ipAddress: '127.0.0.1', userAgent: 'vitest' },
        { idempotencyKey: 'idem-pw-change-rec-0001' },
      ),
    ).rejects.toMatchObject({ statusCode: 401, code: 'SESSION_REVOKED' });
    expect(
      await SessionModel.countDocuments({ familyId: state2.familyId, rotationStatus: 'active' }),
    ).toBe(0);

    // Clear passwordChangedAt for next check
    await UserModel.updateOne({ _id: user._id }, { $set: { passwordChangedAt: null } });

    // 3. AAD cross-binding & secret rotation fail closed without exposing tokens
    const idem3 = 'idem-aad-secret-rot-0001';
    const state3 = await seedPersistedCrashState({
      userId: user._id,
      env,
      leaseExpiresAt: new Date(Date.now() - 100),
      s1Status: 'rotated',
      idempotencyKey: idem3,
      createRecovery: true,
      createS2: true,
    });

    // Rotated REFRESH_RECOVERY_SECRET fails decryption closed with INVALID_REFRESH_TOKEN
    const rotatedSecretEnv = createTestEnv({
      MONGODB_URI: testUri,
      REFRESH_TOKEN_SECRET: env.REFRESH_TOKEN_SECRET,
      REFRESH_RECOVERY_SECRET: 'rec-secret-beta-0987654321fedcba-rotated-key-v2-0002',
    });
    const serviceWithNewSecret = new AuthService(rotatedSecretEnv);
    await expect(
      serviceWithNewSecret.refresh(
        state3.t1,
        { ipAddress: '127.0.0.1', userAgent: 'vitest' },
        { idempotencyKey: idem3 },
      ),
    ).rejects.toMatchObject({ statusCode: 401, code: 'INVALID_REFRESH_TOKEN' });

    // Swap encrypted ciphertext bound to otherUser -> AAD verification fails
    const otherRecovery = await RefreshRecoveryModel.findOne({ familyId: state3.familyId })
      .select('+idempotencyKeyHash +encryptedCiphertext +encryptedIv +encryptedAuthTag')
      .lean();
    if (!otherRecovery) {
      throw new Error('Expected recovery document to exist');
    }
    const key = deriveRecoveryEncryptionKey(env);
    const wrongUserEncrypted = encryptRecoveryPayload(
      { refreshToken: state3.t2, rememberMe: true },
      {
        userId: otherUser._id.toString(), // Wrong userId in AAD!
        sourceSessionId: state3.s1Id.toString(),
        targetSessionId: state3.s2Id.toString(),
        familyId: state3.familyId,
        idempotencyKeyHash: otherRecovery.idempotencyKeyHash,
      },
      key,
    );
    await RefreshRecoveryModel.updateOne({ _id: otherRecovery._id }, { $set: wrongUserEncrypted });

    const appWithLogs = createAgent({ env, logger });
    const badAadRes = await appWithLogs
      .post('/api/v1/auth/refresh')
      .set('Cookie', `gymmy_refresh=${state3.t1}; gymmy_csrf=csrf-aad-1`)
      .set('X-CSRF-Token', 'csrf-aad-1')
      .set('Idempotency-Key', idem3);
    expect(badAadRes.status).toBe(401);
    expect((badAadRes.body as { error: { code: string } }).error.code).toBe(
      'INVALID_REFRESH_TOKEN',
    );
    expect(JSON.stringify(badAadRes.body)).not.toContain(state3.t2);
    expect(logLines.join('\n')).not.toContain(state3.t1);
    expect(logLines.join('\n')).not.toContain(state3.t2);
    expect(logLines.join('\n')).not.toContain(idem3);
  });
});
