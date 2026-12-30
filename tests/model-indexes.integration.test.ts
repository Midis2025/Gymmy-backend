import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createCoreIndexes,
  ensureCoreIndexes,
  IndexInitializationError,
  registeredModels,
} from '@/lib/config/models';
import { ensureServerlessDatabaseConnection } from '@/lib/db/database';
import { RateLimitModel } from '@/models/rate-limit.model';
import { UserModel } from '@/models/user.model';
import {
  assertConnectedToTestDatabase,
  resetTestDatabase,
  setupTestDatabase,
  teardownTestDatabase,
} from './helpers/dbTestEnv';
import { createTestEnv } from './helpers/testEnv';

interface IndexInfo {
  name: string;
  key: Record<string, number>;
  unique?: boolean;
  expireAfterSeconds?: number;
  partialFilterExpression?: Record<string, unknown>;
}

async function indexesOf(collection: string): Promise<IndexInfo[]> {
  const db = mongoose.connection.db;
  if (!db) throw new Error('no database connection');
  return (await db.collection(collection).indexes()) as unknown as IndexInfo[];
}

async function dropAllNonIdIndexes(): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) throw new Error('no database connection');
  for (const model of Object.values(registeredModels)) {
    const name = model.collection.collectionName;
    const existing = await db.listCollections({ name }).toArray();
    if (existing.length === 0) continue;
    for (const idx of await indexesOf(name)) {
      if (idx.name !== '_id_') await db.collection(name).dropIndex(idx.name);
    }
  }
}

/**
 * Stage 6.3.1 regression suite.
 *
 * `autoIndex` is disabled in production and `ensureCoreIndexes()` is only invoked
 * by the bootstrap CLI and the test harness, so before this stage a production
 * deployment ran with no indexes at all. These tests assert the indexes actually
 * exist after the paths the application really uses, rather than asserting that
 * a source file mentions them.
 */
describe('Core model index initialization', () => {
  let uri: string;

  beforeAll(async () => {
    const ctx = await setupTestDatabase();
    uri = ctx.uri;
    assertConnectedToTestDatabase();
  }, 120_000);

  afterAll(async () => {
    await teardownTestDatabase();
  });

  beforeEach(async () => {
    await resetTestDatabase();
  });

  describe('createCoreIndexes()', () => {
    it('creates every security-critical index across all six core collections', async () => {
      await dropAllNonIdIndexes();
      await createCoreIndexes();

      const users = await indexesOf('users');
      const superAdmin = users.find((i) => i.name === 'unique_single_super_admin_role');
      expect(superAdmin).toBeDefined();
      expect(superAdmin?.unique).toBe(true);
      expect(superAdmin?.partialFilterExpression).toEqual({ role: 'super_admin' });
      expect(users.some((i) => i.key.email === 1 && i.unique === true)).toBe(true);

      const verifyIdx = users.find((i) => i.name === 'unique_email_verification_token_hash');
      expect(verifyIdx).toBeDefined();
      expect(verifyIdx?.unique).toBe(true);
      expect(verifyIdx?.partialFilterExpression).toEqual({
        emailVerificationTokenHash: { $type: 'string' },
      });

      const resetIdx = users.find((i) => i.name === 'unique_password_reset_token_hash');
      expect(resetIdx).toBeDefined();
      expect(resetIdx?.unique).toBe(true);
      expect(resetIdx?.partialFilterExpression).toEqual({
        passwordResetTokenHash: { $type: 'string' },
      });

      const pendingEmailIdx = users.find((i) => i.name === 'unique_pending_email_token_hash');
      expect(pendingEmailIdx).toBeDefined();
      expect(pendingEmailIdx?.unique).toBe(true);
      expect(pendingEmailIdx?.partialFilterExpression).toEqual({
        pendingEmailTokenHash: { $type: 'string' },
      });

      // TTL indexes bound unbounded growth; without them recovery records and
      // rate-limit buckets would persist forever.
      for (const collection of ['sessions', 'refresh_recoveries', 'rate_limits']) {
        const ttl = (await indexesOf(collection)).find((i) => i.key.expiresAt === 1);
        expect(ttl, `${collection} is missing its expiresAt index`).toBeDefined();
        expect(ttl?.expireAfterSeconds, `${collection} expiresAt is not a TTL index`).toBe(0);
      }

      const sessions = await indexesOf('sessions');
      expect(sessions.some((i) => i.key.refreshTokenHash === 1 && i.unique === true)).toBe(true);

      const recoveries = await indexesOf('refresh_recoveries');
      expect(
        recoveries.some(
          (i) => i.key.sourceSessionId === 1 && i.key.idempotencyKeyHash === 1 && i.unique === true,
        ),
      ).toBe(true);

      const invitations = await indexesOf('admin_invitations');
      expect(invitations.some((i) => i.key.tokenHash === 1 && i.unique === true)).toBe(true);

      const programs = await indexesOf('programs');
      const programSlugIdx = programs.find((i) => i.name === 'unique_program_slug');
      expect(programSlugIdx).toBeDefined();
      expect(programSlugIdx?.unique).toBe(true);

      const guides = await indexesOf('nutrition_guides');
      const guideSlugIdx = guides.find((i) => i.name === 'unique_nutrition_guide_slug');
      expect(guideSlugIdx).toBeDefined();
      expect(guideSlugIdx?.unique).toBe(true);

      const enrollments = await indexesOf('program_enrollments');
      const activeEnrollIdx = enrollments.find(
        (i) => i.name === 'unique_active_program_enrollment',
      );
      expect(activeEnrollIdx).toBeDefined();
      expect(activeEnrollIdx?.unique).toBe(true);
      expect(activeEnrollIdx?.partialFilterExpression).toEqual({ status: 'active' });

      expect((await indexesOf('audit_logs')).length).toBeGreaterThan(1);
    });

    it('keeps the admin_invitations expiry index non-TTL so expired invitations stay auditable', async () => {
      await dropAllNonIdIndexes();
      await createCoreIndexes();

      const expiry = (await indexesOf('admin_invitations')).find((i) => i.key.expiresAt === 1);
      expect(expiry).toBeDefined();
      // Deliberate asymmetry with sessions/recoveries/rate_limits: an expired
      // invitation must remain visible rather than silently disappear.
      expect(expiry?.expireAfterSeconds).toBeUndefined();
    });

    it('is idempotent — repeated initialization creates no duplicate or conflicting indexes', async () => {
      await dropAllNonIdIndexes();
      await createCoreIndexes();
      const first = await Promise.all(
        Object.values(registeredModels).map(async (m) =>
          (await indexesOf(m.collection.collectionName)).map((i) => i.name).sort(),
        ),
      );

      await createCoreIndexes();
      await createCoreIndexes();

      const third = await Promise.all(
        Object.values(registeredModels).map(async (m) =>
          (await indexesOf(m.collection.collectionName)).map((i) => i.name).sort(),
        ),
      );
      expect(third).toEqual(first);
    });

    it('survives concurrent initialization from simulated parallel instances', async () => {
      await dropAllNonIdIndexes();
      await Promise.all([createCoreIndexes(), createCoreIndexes(), createCoreIndexes()]);

      const names = (await indexesOf('users')).map((i) => i.name);
      expect(new Set(names).size).toBe(names.length);
      expect(names).toContain('unique_single_super_admin_role');
    });

    it('rejects naming the offending model instead of reporting partial success', async () => {
      const boom = new Error('simulated index build failure');
      const spy = vi.spyOn(RateLimitModel, 'createIndexes').mockRejectedValueOnce(boom);

      await expect(createCoreIndexes()).rejects.toBeInstanceOf(IndexInitializationError);
      await expect(createCoreIndexes()).resolves.toBeUndefined();
      spy.mockRestore();

      const failing = new Error('simulated index build failure');
      const spy2 = vi.spyOn(RateLimitModel, 'createIndexes').mockRejectedValue(failing);
      await createCoreIndexes().then(
        () => expect.unreachable('createCoreIndexes must not resolve when a model fails'),
        (err: unknown) => {
          expect(err).toBeInstanceOf(IndexInitializationError);
          expect((err as IndexInitializationError).modelName).toBe('RateLimit');
          expect((err as IndexInitializationError).cause).toBe(failing);
        },
      );
      spy2.mockRestore();
    });
  });

  describe('ensureCoreIndexes()', () => {
    it('rejects naming the offending model', async () => {
      const spy = vi.spyOn(RateLimitModel, 'syncIndexes').mockRejectedValue(new Error('nope'));
      await expect(ensureCoreIndexes()).rejects.toMatchObject({
        name: 'IndexInitializationError',
        modelName: 'RateLimit',
      });
      spy.mockRestore();
    });
  });

  describe('indexes are enforced behaviourally, not just declared', () => {
    it('the partial unique index blocks a second super_admin at the database level', async () => {
      await dropAllNonIdIndexes();
      await createCoreIndexes();

      const base = {
        name: 'Root',
        passwordHash: '$argon2id$v=19$m=65536,t=3,p=1$c29tZXNhbHR2YWx1ZQ$hashvalue123',
        role: 'super_admin' as const,
        accountStatus: 'active' as const,
        emailVerified: true,
      };
      await UserModel.create({ ...base, email: 'first@example.com' });

      // Bypasses application-level checks on purpose: this asserts the database
      // backstop that guards the concurrent-setup race.
      await expect(
        UserModel.create({ ...base, email: 'second@example.com' }),
      ).rejects.toMatchObject({ code: 11000 });
    });

    it('the rate_limits TTL index exists so buckets cannot accumulate forever', async () => {
      await dropAllNonIdIndexes();
      await createCoreIndexes();

      await RateLimitModel.create({
        _id: 'ttl-probe:127.0.0.1:1',
        count: 1,
        expiresAt: new Date(Date.now() + 60_000),
      });

      const ttl = (await indexesOf('rate_limits')).find((i) => i.key.expiresAt === 1);
      expect(ttl?.expireAfterSeconds).toBe(0);
    });
  });

  describe('the serverless request path initializes indexes', () => {
    it('creates missing indexes on cold start via ensureServerlessDatabaseConnection', async () => {
      await dropAllNonIdIndexes();
      expect((await indexesOf('users')).map((i) => i.name)).toEqual(['_id_']);

      // Clear the per-process cache so this behaves like a cold instance.
      delete (globalThis as { __gymmyMongoCache?: unknown }).__gymmyMongoCache;

      await ensureServerlessDatabaseConnection(createTestEnv({ MONGODB_URI: uri }));

      const users = (await indexesOf('users')).map((i) => i.name);
      expect(users).toContain('unique_single_super_admin_role');
      const rateLimits = await indexesOf('rate_limits');
      expect(rateLimits.some((i) => i.key.expiresAt === 1)).toBe(true);
    });

    it('does not repeat the work once the instance is warm', async () => {
      delete (globalThis as { __gymmyMongoCache?: unknown }).__gymmyMongoCache;
      const env = createTestEnv({ MONGODB_URI: uri });
      await ensureServerlessDatabaseConnection(env);

      const spy = vi.spyOn(UserModel, 'createIndexes');
      await ensureServerlessDatabaseConnection(env);
      await ensureServerlessDatabaseConnection(env);
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    });

    it('does not fail the request when index initialization fails, and retries next time', async () => {
      delete (globalThis as { __gymmyMongoCache?: unknown }).__gymmyMongoCache;
      const env = createTestEnv({ MONGODB_URI: uri });

      const spy = vi
        .spyOn(RateLimitModel, 'createIndexes')
        .mockRejectedValueOnce(new Error('simulated failure'));

      // The connection must still succeed: an index build problem is an
      // operational concern, not a per-request precondition.
      await expect(ensureServerlessDatabaseConnection(env)).resolves.toBeUndefined();
      spy.mockRestore();

      // The failure must not have been cached as success — the next call retries.
      const retry = vi.spyOn(UserModel, 'createIndexes');
      await ensureServerlessDatabaseConnection(env);
      expect(retry).toHaveBeenCalled();
      retry.mockRestore();
    });
  });
});
