import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHealthHandlers } from '@/lib/api-handlers/health.handlers';
import {
  assertVerifiedDatabaseConnection,
  createDatabaseManager,
  extractExplicitDatabaseName,
  sanitizeDatabaseErrorMessage,
} from '@/lib/db/database';
import { ensureCoreIndexes } from '@/lib/config/models';
import { AuditLogModel, sanitizeAuditMetadata } from '@/models/audit-log.model';
import { SessionModel } from '@/models/session.model';
import { UserModel } from '@/models/user.model';
import { AppError } from '@/lib/utils/AppError';
import { callRoute, expectSuccessEnvelope } from './helpers/routeClient';
import { createTestEnv } from './helpers/testEnv';
import {
  assertSafeTestUri,
  clearVerifiedTestDatabase,
  startIsolatedTestMongo,
  stopIsolatedTestMongo,
} from './helpers/mongoTestEnv';

/** Shared handle to the isolated in-memory URI started by the suite above. */
let sharedTestUri = '';
function testUriForMismatch(): string {
  if (!sharedTestUri) throw new Error('isolated test URI not initialised');
  return sharedTestUri;
}

const DUMMY_PASSWORD_HASH = '$argon2id$v=19$m=65536,t=3,p=1$c29tZXNhbHR2YWx1ZQ$hashvalue123';
const DUMMY_TOKEN_HASH = 'b'.repeat(64);

describe('MongoDB database integration (isolated test database)', () => {
  let testUri: string;

  beforeAll(async () => {
    testUri = await startIsolatedTestMongo();
    sharedTestUri = testUri;
  }, 60_000);

  afterAll(async () => {
    await stopIsolatedTestMongo();
  });

  beforeEach(async () => {
    if (mongoose.connection.readyState === mongoose.ConnectionStates.connected) {
      await clearVerifiedTestDatabase();
    } else {
      const env = createTestEnv({ MONGODB_URI: testUri });
      const manager = createDatabaseManager(env);
      await manager.connect();
      await clearVerifiedTestDatabase();
    }
    await ensureCoreIndexes();
  });

  it('rejects unsafe TEST_MONGODB_URI configurations and supports replica-set test URIs', () => {
    expect(() => {
      assertSafeTestUri('mongodb://localhost:27017/gymmy_prod');
    }).toThrow();

    // Preserves replica-set seedlists with "test" DB name
    expect(() => {
      assertSafeTestUri(
        'mongodb://host1.example:27017,host2.example:27017/gymmy_test?replicaSet=rs0',
      );
    }).not.toThrow();

    process.env.MONGODB_URI =
      'mongodb+srv://user:pass@cluster0.example.mongodb.net/gymmy_test?retryWrites=true&w=majority';
    try {
      // Rejects equivalent URI even when query parameter order differs
      expect(() => {
        assertSafeTestUri(
          'mongodb+srv://other:other@cluster0.example.mongodb.net/gymmy_test?w=majority&retryWrites=true',
        );
      }).toThrow();
    } finally {
      delete process.env.MONGODB_URI;
    }
  });

  it('handles connection lifecycle, deduplicates concurrent connects, updates health, and disconnects', async () => {
    await mongoose.disconnect();
    const env = createTestEnv({ MONGODB_URI: testUri });
    const manager = createDatabaseManager(env);

    expect(manager.getStatus()).toBe('disconnected');
    expect(await manager.getHealth()).toEqual({ status: 'disconnected', configured: true });

    // Concurrent connect attempts share one connection attempt cleanly
    await Promise.all([manager.connect(), manager.connect()]);
    expect(manager.getStatus()).toBe('connected');
    expect(await manager.getHealth()).toEqual({ status: 'connected', configured: true });

    const handlers = createHealthHandlers({ env, dbProbe: manager });
    const healthyRes = await callRoute(handlers.GET, { path: '/api/v1/health' });
    expect(healthyRes.status).toBe(200);
    expect(
      expectSuccessEnvelope<{ status: string; database: { status: string } }>(healthyRes).data,
    ).toMatchObject({
      status: 'ok',
      database: { status: 'connected', configured: true },
    });

    await manager.disconnect();
    expect(manager.getStatus()).toBe('disconnected');
    const disconnectedRes = await callRoute(handlers.GET, { path: '/api/v1/health' });
    expect(disconnectedRes.status).toBe(503);
    expect(
      expectSuccessEnvelope<{ status: string; database: { status: string } }>(disconnectedRes).data,
    ).toMatchObject({
      status: 'degraded',
      database: { status: 'disconnected', configured: true },
    });
  });

  it('handles initial connection failure safely without exposing credentials', async () => {
    await mongoose.disconnect();
    const secretUri =
      'mongodb://myuser:supersecret@127.0.0.1:1/gymmy_test?serverSelectionTimeoutMS=1000';
    const env = createTestEnv({
      MONGODB_URI: secretUri,
      MONGODB_SERVER_SELECTION_TIMEOUT_MS: '1000',
      MONGODB_CONNECT_TIMEOUT_MS: '1000',
    });
    const manager = createDatabaseManager(env);

    await expect(manager.connect()).rejects.toBeInstanceOf(AppError);
    expect(manager.getStatus()).toBe('degraded');
    expect(sanitizeDatabaseErrorMessage(new Error(`failed ${secretUri}`))).not.toContain(
      'supersecret',
    );
  });

  it('enforces unique normalized email index in MongoDB and excludes passwordHash from default queries', async () => {
    await UserModel.create({
      name: 'Alice Member',
      email: 'Alice@Example.COM',
      passwordHash: DUMMY_PASSWORD_HASH,
    });

    await expect(
      UserModel.create({
        name: 'Alice Duplicate',
        email: '  alice@example.com ',
        passwordHash: DUMMY_PASSWORD_HASH,
      }),
    ).rejects.toMatchObject({ code: 11000 });

    const fetched = await UserModel.findOne({ email: 'alice@example.com' }).lean();
    expect(fetched).not.toBeNull();
    expect(fetched?.passwordHash).toBeUndefined();
  });

  it('persists sessions with TTL index and enforces audit log immutability', async () => {
    const user = await UserModel.create({
      name: 'Session Owner',
      email: 'owner@example.com',
      passwordHash: DUMMY_PASSWORD_HASH,
    });

    const session = await SessionModel.create({
      userId: user._id,
      refreshTokenHash: DUMMY_TOKEN_HASH,
      familyId: 'fam_abcdef12',
      expiresAt: new Date(Date.now() + 3600_000),
      ipAddress: '127.0.0.1',
    });

    expect(session.userId.equals(user._id)).toBe(true);
    const indexes = await SessionModel.collection.indexes();
    const ttlIndex = indexes.find((idx) => 'expiresAt' in idx.key);
    expect(ttlIndex?.expireAfterSeconds).toBe(0);

    const audit = await AuditLogModel.create({
      actorUserId: null,
      action: 'TEST_EVENT',
      targetType: 'User',
      targetId: user._id.toString(),
      metadata: sanitizeAuditMetadata({
        stage: 3.2,
        nested: [[{ password: 'secret', reason: 'safe_value' }]],
      }),
    });
    expect(audit.createdAt).toBeInstanceOf(Date);

    // Existing-document save() must be rejected
    const fetchedAudit = await AuditLogModel.findById(audit._id);
    expect(fetchedAudit).not.toBeNull();
    if (fetchedAudit) {
      const originalCreatedAt = fetchedAudit.createdAt.getTime();
      fetchedAudit.action = 'MODIFIED_VIA_SAVE';
      fetchedAudit.createdAt = new Date(0);
      await expect(fetchedAudit.save()).rejects.toThrow(/immutable/i);

      const reloaded = await AuditLogModel.findById(audit._id).lean();
      expect(reloaded?.action).toBe('TEST_EVENT');
      expect(reloaded?.createdAt.getTime()).toBe(originalCreatedAt);
    }

    await expect(
      AuditLogModel.updateOne({ _id: audit._id }, { $set: { action: 'TAMPERED' } }),
    ).rejects.toThrow(/immutable/i);
    await expect(AuditLogModel.deleteOne({ _id: audit._id })).rejects.toThrow(/immutable/i);
    await expect(audit.deleteOne()).rejects.toThrow(/immutable/i);
  });

  it('bounds health ping duration, returns degraded on timeout/failure, and recovers on later ping', async () => {
    const env = createTestEnv({ MONGODB_URI: testUri });
    const manager = createDatabaseManager(env, undefined, { healthPingTimeoutMs: 50 });
    await manager.connect();

    const db = mongoose.connection.db;
    expect(db).toBeDefined();
    if (!db) return;

    const admin = db.admin();
    const adminSpy = vi.spyOn(db, 'admin').mockReturnValue(admin);
    const pingSpy = vi.spyOn(admin, 'ping');

    try {
      // 1. Successful ping
      expect(await manager.getHealth()).toEqual({ status: 'connected', configured: true });

      // 2. Failed ping
      pingSpy.mockRejectedValueOnce(new Error('socket reset'));
      expect(await manager.getHealth()).toEqual({ status: 'degraded', configured: true });

      // 3. Hanging ping (times out at ~50ms)
      pingSpy.mockImplementationOnce(() => new Promise(() => undefined));
      const start = Date.now();
      expect(await manager.getHealth()).toEqual({ status: 'degraded', configured: true });
      expect(Date.now() - start).toBeLessThan(1000);

      // 4. Recovery when ping succeeds again
      pingSpy.mockRestore();
      expect(await manager.getHealth()).toEqual({ status: 'connected', configured: true });
    } finally {
      pingSpy.mockRestore();
      adminSpy.mockRestore();
    }
  });

  describe('Explicit database-name enforcement and target-mismatch protection', () => {
    it('requires an explicit database name in MONGODB_URI', () => {
      expect(extractExplicitDatabaseName('mongodb://127.0.0.1:27017/gymmy_test')).toBe(
        'gymmy_test',
      );
      expect(
        extractExplicitDatabaseName('mongodb+srv://u:p@cluster.example.net/gymmy_test?w=majority'),
      ).toBe('gymmy_test');
      expect(extractExplicitDatabaseName('mongodb://127.0.0.1:27017/my%20db')).toBe('my db');

      // No path segment at all -> refuse, so Mongo's implicit "test" default is unreachable.
      expect(() => extractExplicitDatabaseName('mongodb://127.0.0.1:27017')).toThrow(
        /explicit database name/i,
      );
      expect(() => extractExplicitDatabaseName('mongodb://127.0.0.1:27017/?w=1')).toThrow(
        /cannot be empty/i,
      );
      expect(() => extractExplicitDatabaseName('postgres://127.0.0.1/db')).toThrow(
        /mongodb:\/\/ or mongodb\+srv:\/\//i,
      );
    });

    it('refuses the Mongo default "test" database outside NODE_ENV=test', () => {
      const devEnv = createTestEnv({
        NODE_ENV: 'development',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/test',
      });
      expect(() => assertVerifiedDatabaseConnection(devEnv)).toThrow(/default "test" database/i);
    });

    it('throws DATABASE_NOT_CONFIGURED when no URI is configured', () => {
      const env = createTestEnv();
      expect(() => assertVerifiedDatabaseConnection(env)).toThrow(/not configured/i);
    });

    it('detects a mismatch between the configured and the actually connected database', async () => {
      const env = createTestEnv({ MONGODB_URI: testUriForMismatch() });
      const manager = createDatabaseManager(env);
      await manager.connect();

      // Connected to the real isolated database: verification succeeds.
      const verified = assertVerifiedDatabaseConnection(env);
      expect(verified.dbName.toLowerCase()).toContain('test');

      // Point the configuration at a different database on the same host: must fail closed.
      const mismatched = createTestEnv({
        MONGODB_URI: testUriForMismatch().replace(/\/[^/?]+(\?|$)/, '/some_other_test_db$1'),
      });
      expect(() => assertVerifiedDatabaseConnection(mismatched)).toThrow(/does not match/i);
    });
  });
});
