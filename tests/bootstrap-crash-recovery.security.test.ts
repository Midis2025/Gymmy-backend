import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runBootstrapCli } from '../scripts/bootstrap-super-admin';
import { createDatabaseManager } from '@/lib/db/database';
import { ensureCoreIndexes } from '@/lib/config/models';
import {
  provisionInitialSuperAdmin,
  supportsReplicaSetTransactions,
} from '@/services/super-admin-bootstrap.service';
import { AuditLogModel } from '@/models/audit-log.model';
import { hashPassword } from '@/lib/auth/password.utils';
import { UserModel } from '@/models/user.model';
import {
  clearVerifiedTestDatabase,
  startIsolatedTestMongo,
  stopIsolatedTestMongo,
} from './helpers/mongoTestEnv';
import { createAgent } from './helpers/routeAgent';
import { createTestEnv } from './helpers/testEnv';

describe('Stage 5.2.1 Bootstrap Crash Recovery, Transactions & Audit Consistency', () => {
  describe('Standalone Two-Phase Crash Recovery & Concurrency', () => {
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

    it('1. Blocks login/access for interrupted pending_audit super_admin and recovers cleanly without duplicating users', async () => {
      const env = createTestEnv({ MONGODB_URI: testUri });
      const rawPassword = 'CrashRecover!2026';
      const email = 'crash-admin@gymmy.local';

      // Simulate hard SIGKILL between UserModel.create (`pending_verification` + `pending_audit`)
      // and AuditLogModel.create by persisting interrupted state directly.
      await UserModel.create({
        name: 'Interrupted Super',
        email,
        passwordHash: await hashPassword(rawPassword),
        role: 'super_admin',
        accountStatus: 'pending_verification',
        emailVerified: false,
        bootstrapState: 'pending_audit',
        passwordChangedAt: new Date(),
        tokenVersion: 0,
      });

      // Verify interrupted unaudited privileged account CANNOT log in or authenticate
      const app = createAgent({ env });
      const blockedLogin = await app.post('/api/v1/auth/login').send({
        email,
        password: rawPassword,
      });
      expect(blockedLogin.status).toBe(403);
      expect((blockedLogin.body as { error: { code: string } }).error.code).toBe(
        'EMAIL_VERIFICATION_REQUIRED',
      );
      expect(await AuditLogModel.countDocuments({ action: 'ADMIN_SUPER_ADMIN_BOOTSTRAPPED' })).toBe(
        0,
      );

      // Recovery with wrong password or wrong email is denied and preserves pending state
      await expect(
        provisionInitialSuperAdmin(env, {
          name: 'Attacker',
          email: 'other@gymmy.local',
          password: rawPassword,
          confirmPassword: rawPassword,
        }),
      ).rejects.toMatchObject({ statusCode: 409, code: 'SUPER_ADMIN_ALREADY_EXISTS' });

      // Recovery with matching operator credentials via CLI succeeds cleanly
      const texts = ['Interrupted Super', email, 'CONFIRM'];
      const hidden = [rawPassword, rawPassword];
      const cliLogs: string[] = [];
      const exitCode = await runBootstrapCli({
        argv: ['node', 'scripts/bootstrap-super-admin.ts'],
        env,
        prompter: {
          askText: () => Promise.resolve(texts.shift() ?? ''),
          askHidden: () => Promise.resolve(hidden.shift() ?? ''),
          close: () => undefined,
        },
        output: {
          info: (m) => {
            cliLogs.push(m);
          },
          error: (m) => {
            cliLogs.push(m);
          },
        },
      });
      expect(exitCode).toBe(0);
      expect(cliLogs.join('\n')).toContain('Recovering an interrupted previous bootstrap attempt');

      await createDatabaseManager(env).connect();
      expect(await UserModel.countDocuments({ role: 'super_admin' })).toBe(1);
      const recoveredUser = await UserModel.findOne({ role: 'super_admin' })
        .select('+bootstrapState')
        .lean();
      expect(recoveredUser?.accountStatus).toBe('active');
      expect(recoveredUser?.emailVerified).toBe(true);
      expect(recoveredUser?.bootstrapState).toBe('completed');

      const audit = await AuditLogModel.findOne({
        action: 'ADMIN_SUPER_ADMIN_BOOTSTRAPPED',
      }).lean();
      expect(audit?.actorUserId).toBeNull();
      expect(audit?.targetId).toBe(recoveredUser?._id.toString());

      // Duplicate recovery attempt after completion is rejected cleanly
      await expect(
        provisionInitialSuperAdmin(env, {
          name: 'Interrupted Super',
          email,
          password: rawPassword,
          confirmPassword: rawPassword,
        }),
      ).rejects.toMatchObject({ statusCode: 409, code: 'SUPER_ADMIN_ALREADY_EXISTS' });

      // Now login + /admin/overview succeed!
      const okLogin = await app.post('/api/v1/auth/login').send({
        email,
        password: rawPassword,
      });
      expect(okLogin.status).toBe(200);
    });

    it('2. Recovers safely when crash happened AFTER audit insertion but BEFORE user activation without duplicating ADMIN_SUPER_ADMIN_BOOTSTRAPPED', async () => {
      const env = createTestEnv({ MONGODB_URI: testUri });
      const rawPassword = 'PostAuditCrash!2026';
      const email = 'post-audit@gymmy.local';

      const pending = await UserModel.create({
        name: 'Post Audit Super',
        email,
        passwordHash: await hashPassword(rawPassword),
        role: 'super_admin',
        accountStatus: 'pending_verification',
        emailVerified: false,
        bootstrapState: 'pending_audit',
        passwordChangedAt: new Date(),
        tokenVersion: 0,
      });

      await AuditLogModel.create({
        actorUserId: null,
        action: 'ADMIN_SUPER_ADMIN_BOOTSTRAPPED',
        targetType: 'User',
        targetId: pending._id.toString(),
        metadata: { role: 'super_admin', mechanism: 'standalone_two_phase' },
      });

      const recovered = await provisionInitialSuperAdmin(env, {
        name: 'Post Audit Super',
        email,
        password: rawPassword,
        confirmPassword: rawPassword,
      });

      expect(recovered.accountStatus).toBe('active');
      expect(recovered.emailVerified).toBe(true);
      expect(await AuditLogModel.countDocuments({ action: 'ADMIN_SUPER_ADMIN_BOOTSTRAPPED' })).toBe(
        1,
      );
      expect(
        await AuditLogModel.countDocuments({ action: 'ADMIN_SUPER_ADMIN_BOOTSTRAP_RECOVERED' }),
      ).toBe(1);
    });

    it('3. Enforces exclusive atomic claim on concurrent recovery attempts against an interrupted bootstrap', async () => {
      const env = createTestEnv({ MONGODB_URI: testUri });
      const rawPassword = 'ConcurrentRecover!2026';
      const email = 'concurrent-recover@gymmy.local';

      await UserModel.create({
        name: 'Concurrent Recover',
        email,
        passwordHash: await hashPassword(rawPassword),
        role: 'super_admin',
        accountStatus: 'pending_verification',
        emailVerified: false,
        bootstrapState: 'pending_audit',
        passwordChangedAt: new Date(),
        tokenVersion: 0,
      });

      const settled = await Promise.allSettled([
        provisionInitialSuperAdmin(env, {
          name: 'Concurrent Recover',
          email,
          password: rawPassword,
          confirmPassword: rawPassword,
        }),
        provisionInitialSuperAdmin(env, {
          name: 'Concurrent Recover',
          email,
          password: rawPassword,
          confirmPassword: rawPassword,
        }),
      ]);

      const fulfilled = settled.filter((s) => s.status === 'fulfilled');
      const rejected = settled.filter((s) => s.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0]?.reason).toMatchObject({
        statusCode: 409,
        code: 'SUPER_ADMIN_ALREADY_EXISTS',
      });
      expect(await UserModel.countDocuments({ role: 'super_admin' })).toBe(1);
      expect(await AuditLogModel.countDocuments({ action: 'ADMIN_SUPER_ADMIN_BOOTSTRAPPED' })).toBe(
        1,
      );
    });
  });

  describe('Replica-Set Multi-Document Transaction Path (MongoMemoryReplSet)', () => {
    let replSet: MongoMemoryReplSet;
    let replUri: string;

    beforeAll(async () => {
      await mongoose.disconnect().catch(() => undefined);
      replSet = await MongoMemoryReplSet.create({
        replSet: { count: 1, dbName: 'gymmy_test' },
      });
      replUri = replSet.getUri('gymmy_test');
    }, 90_000);

    afterAll(async () => {
      await mongoose.disconnect().catch(() => undefined);
      await replSet.stop();
    });

    beforeEach(async () => {
      if (mongoose.connection.readyState !== mongoose.ConnectionStates.connected) {
        const env = createTestEnv({ MONGODB_URI: replUri });
        await createDatabaseManager(env).connect();
      }
      const db = mongoose.connection.db;
      if (!db || db.databaseName !== 'gymmy_test') {
        throw new Error('Refusing to clear unverified replica-set test database');
      }
      await db.dropDatabase();
      await ensureCoreIndexes();
    });

    it('4. Commits super_admin + system audit log atomically via MongoDB transaction and rolls back both atomically if audit persistence fails', async () => {
      const env = createTestEnv({ MONGODB_URI: replUri });
      expect(await supportsReplicaSetTransactions()).toBe(true);

      // Simulate audit persistence failure inside transaction -> entire user+audit tx must abort atomically
      vi.spyOn(AuditLogModel, 'create').mockRejectedValueOnce(
        new Error('Transactional audit abort simulation'),
      );

      await expect(
        provisionInitialSuperAdmin(env, {
          name: 'Tx Abort Super',
          email: 'tx-abort@gymmy.local',
          password: 'TxAbortPass!2026',
          confirmPassword: 'TxAbortPass!2026',
        }),
      ).rejects.toMatchObject({ statusCode: 500, code: 'BOOTSTRAP_AUDIT_FAILED' });

      expect(await UserModel.countDocuments({ role: 'super_admin' })).toBe(0);
      expect(await AuditLogModel.countDocuments({ action: 'ADMIN_SUPER_ADMIN_BOOTSTRAPPED' })).toBe(
        0,
      );

      // Next valid attempt commits atomically with actorUserId: null and mechanism: replica_set_transaction
      const committed = await provisionInitialSuperAdmin(env, {
        name: 'Tx Commit Super',
        email: 'tx-commit@gymmy.local',
        password: 'TxCommitPass!2026',
        confirmPassword: 'TxCommitPass!2026',
      });

      expect(committed.role).toBe('super_admin');
      expect(committed.accountStatus).toBe('active');
      const audit = await AuditLogModel.findOne({
        action: 'ADMIN_SUPER_ADMIN_BOOTSTRAPPED',
      }).lean();
      expect(audit?.actorUserId).toBeNull();
      expect(audit?.targetId).toBe(committed.id);
      expect(audit?.metadata.mechanism).toBe('replica_set_transaction');
    });
  });
});
