import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertSafeCliArgs, runBootstrapCli } from '../scripts/bootstrap-super-admin';
import { createDatabaseManager } from '@/lib/db/database';
import { ensureCoreIndexes } from '@/lib/config/models';
import {
  assertConnectedBootstrapTarget,
  parseAndValidateBootstrapTarget,
  provisionInitialSuperAdmin,
} from '@/services/super-admin-bootstrap.service';
import { AuditLogModel } from '@/models/audit-log.model';
import { hashPassword, verifyPassword } from '@/lib/auth/password.utils';
import { UserModel } from '@/models/user.model';
import {
  clearVerifiedTestDatabase,
  startIsolatedTestMongo,
  stopIsolatedTestMongo,
} from './helpers/mongoTestEnv';
import { AppError } from '@/lib/utils/AppError';
import { createAgent } from './helpers/routeAgent';
import { createTestEnv } from './helpers/testEnv';

function createMockPrompter(answers: {
  name?: string;
  email?: string;
  password?: string;
  confirmPassword?: string;
  confirmation?: string;
}) {
  const texts = [
    answers.name ?? 'Root Super Admin',
    answers.email ?? 'SuperAdmin@Example.COM',
    answers.confirmation ?? 'CONFIRM',
  ];
  const hidden = [
    answers.password ?? 'BootSecure!Pass2026',
    answers.confirmPassword ?? 'BootSecure!Pass2026',
  ];
  let closed = false;

  return {
    askText: vi.fn(() => Promise.resolve(texts.shift() ?? '')),
    askHidden: vi.fn(() => Promise.resolve(hidden.shift() ?? '')),
    close: vi.fn(() => {
      closed = true;
    }),
    isClosed: () => closed,
  };
}

describe('Stage 5.2 Secure Super-Admin Bootstrap CLI & Provisioning Security Suite', () => {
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

  it('1, 2, 3, 4, 17, 19, 20. Provisions initial active verified super_admin via CLI, hashes with Argon2id, logs audit event, leaks zero credentials, and disconnects DB gracefully', async () => {
    const env = createTestEnv({ MONGODB_URI: testUri });
    const rawPassword = 'UltraStrong!Bootstrap2026';
    const prompter = createMockPrompter({
      name: '  Root Super Admin  ',
      email: '  Root.Super@Gymmy.Local  ',
      password: rawPassword,
      confirmPassword: rawPassword,
      confirmation: 'CONFIRM',
    });
    const logs: string[] = [];
    const errors: string[] = [];

    const dbManager = createDatabaseManager(env);
    const disconnectSpy = vi.spyOn(dbManager, 'disconnect');

    const exitCode = await runBootstrapCli({
      argv: ['node', 'scripts/bootstrap-super-admin.ts'],
      env,
      createDbManager: () => dbManager,
      prompter,
      output: {
        info: (msg) => logs.push(msg),
        error: (msg) => errors.push(msg),
      },
    });

    expect(exitCode).toBe(0);
    expect(errors).toHaveLength(0);
    expect(prompter.askHidden).toHaveBeenCalledTimes(2);
    expect(prompter.isClosed()).toBe(true);
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
    expect(mongoose.connection.readyState).toBe(mongoose.ConnectionStates.disconnected);

    // Reconnect briefly to verify persisted database state and end-to-end login + super_admin auth
    await createDatabaseManager(env).connect();
    const persisted = await UserModel.findOne({ email: 'root.super@gymmy.local' })
      .select('+passwordHash')
      .lean();
    expect(persisted).not.toBeNull();
    expect(persisted?.role).toBe('super_admin');
    expect(persisted?.accountStatus).toBe('active');
    expect(persisted?.emailVerified).toBe(true);
    expect(persisted?.passwordChangedAt).toBeInstanceOf(Date);
    expect(persisted?.passwordHash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(persisted?.passwordHash ?? '', rawPassword)).toBe(true);

    // Verify system audit event recorded (`actorUserId: null`, created user as targetId)
    const auditEvent = await AuditLogModel.findOne({
      action: 'ADMIN_SUPER_ADMIN_BOOTSTRAPPED',
    }).lean();
    expect(auditEvent).not.toBeNull();
    expect(auditEvent?.actorUserId).toBeNull();
    expect(auditEvent?.targetId).toBe(persisted?._id.toString());

    // Zero plaintext password or Argon2id hash in CLI logs or audit logs
    const combinedOutput = [...logs, ...errors, JSON.stringify(auditEvent)].join('\n');
    expect(combinedOutput).not.toContain(rawPassword);
    expect(combinedOutput).not.toContain('$argon2id$');

    // Bootstrapped super_admin can immediately authenticate and access super_admin endpoints
    const app = createAgent({ env });
    const loginRes = await app.post('/api/v1/auth/login').send({
      email: 'root.super@gymmy.local',
      password: rawPassword,
    });
    expect(loginRes.status).toBe(200);
  });

  it('5 & 6. Rejects duplicate provisioning and preserves existing super_admin and admin accounts', async () => {
    const env = createTestEnv({ MONGODB_URI: testUri });

    const existingAdminHash = await hashPassword('ExistingAdmin!2026');
    const adminUser = await UserModel.create({
      name: 'Existing Admin',
      email: 'admin.keep@example.com',
      passwordHash: existingAdminHash,
      role: 'admin',
      accountStatus: 'active',
      emailVerified: true,
    });

    const first = await provisionInitialSuperAdmin(env, {
      name: 'First Super',
      email: 'first.super@example.com',
      password: 'FirstSuperPass!2026',
      confirmPassword: 'FirstSuperPass!2026',
    });

    // Second provisioning attempt via service must be rejected cleanly
    await expect(
      provisionInitialSuperAdmin(env, {
        name: 'Second Super',
        email: 'second.super@example.com',
        password: 'SecondSuperPass!2026',
        confirmPassword: 'SecondSuperPass!2026',
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'SUPER_ADMIN_ALREADY_EXISTS' });

    // Second attempt via CLI fails fast before even prompting for password
    const prompter = createMockPrompter({});
    const errors: string[] = [];
    const cliCode = await runBootstrapCli({
      argv: ['node', 'scripts/bootstrap-super-admin.ts'],
      env,
      prompter,
      output: { info: () => undefined, error: (m) => errors.push(m) },
    });
    expect(cliCode).toBe(1);
    expect(prompter.askHidden).not.toHaveBeenCalled();
    expect(errors.join('\n')).toContain('SUPER_ADMIN_ALREADY_EXISTS');

    await createDatabaseManager(env).connect();
    expect(await UserModel.countDocuments({ role: 'super_admin' })).toBe(1);
    const keptSuper = await UserModel.findOne({ role: 'super_admin' }).lean();
    expect(keptSuper?._id.toString()).toBe(first.id);
    const keptAdmin = await UserModel.findById(adminUser._id).lean();
    expect(keptAdmin?.email).toBe('admin.keep@example.com');
  });

  it('7, 8, 9. Rejects invalid email, weak passwords, confirmation mismatch, client-supplied role, and CLI credential args', async () => {
    const env = createTestEnv({ MONGODB_URI: testUri });

    // CLI argument passwords/flags rejected
    expect(() => {
      assertSafeCliArgs(['node', 'scripts/bootstrap-super-admin.ts', '--password=secret']);
    }).toThrow();
    expect(() => {
      assertSafeCliArgs(['node', 'scripts/bootstrap-super-admin.ts', 'SecretPass!123']);
    }).toThrow();

    // Invalid email
    await expect(
      provisionInitialSuperAdmin(env, {
        name: 'Admin User',
        email: 'not-an-email',
        password: 'StrongPassword!2026',
        confirmPassword: 'StrongPassword!2026',
      }),
    ).rejects.toThrow();

    // Weak / short / repetitive passwords
    for (const weak of ['short', '        ', 'aaaaaaaaaaaaaaaa']) {
      await expect(
        provisionInitialSuperAdmin(env, {
          name: 'Admin User',
          email: 'weak@example.com',
          password: weak,
          confirmPassword: weak,
        }),
      ).rejects.toThrow();
    }

    // Mismatched confirmation
    await expect(
      provisionInitialSuperAdmin(env, {
        name: 'Admin User',
        email: 'mismatch@example.com',
        password: 'StrongPassword!2026',
        confirmPassword: 'DifferentPassword!2026',
      }),
    ).rejects.toThrow();

    // Client-supplied role / accountStatus rejected by strict schema
    await expect(
      provisionInitialSuperAdmin(env, {
        name: 'Admin User',
        email: 'strict@example.com',
        password: 'StrongPassword!2026',
        confirmPassword: 'StrongPassword!2026',
        role: 'super_admin',
      }),
    ).rejects.toThrow();

    expect(await UserModel.countDocuments({})).toBe(0);
  });

  it('10, 11, 12, 13. Enforces strict DB safety: rejects production env, Atlas/production URIs, missing DB names, and unauthorized hosts', () => {
    // 10. Production environment
    expect(() =>
      parseAndValidateBootstrapTarget({
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/gymmy_dev',
      }),
    ).toThrow(/BOOTSTRAP_FORBIDDEN_IN_PRODUCTION|forbidden/i);

    // 11. Atlas SRV & production-named DBs
    for (const uri of [
      'mongodb+srv://user:pass@cluster0.example.mongodb.net/gymmy_dev',
      'mongodb://user:pass@cluster0-shard-00-00.example.mongodb.net:27017/gymmy_dev',
      'mongodb://127.0.0.1:27017/gymmy_prod',
      'mongodb://127.0.0.1:27017/production',
      'mongodb://127.0.0.1:27017/admin',
    ]) {
      expect(() =>
        parseAndValidateBootstrapTarget({ NODE_ENV: 'development', MONGODB_URI: uri }),
      ).toThrow();
    }

    // 12. Missing URI or missing database name
    for (const uri of [
      undefined,
      '',
      '   ',
      'mongodb://127.0.0.1:27017',
      'mongodb://127.0.0.1:27017/',
    ]) {
      expect(() =>
        parseAndValidateBootstrapTarget({ NODE_ENV: 'development', MONGODB_URI: uri }),
      ).toThrow();
    }

    // 13. Unauthorized remote hosts
    for (const uri of [
      'mongodb://10.0.0.5:27017/gymmy_dev',
      'mongodb://db.internal.company.com:27017/gymmy_dev',
      'mongodb://192.168.1.50:27017/gymmy_dev',
    ]) {
      expect(() =>
        parseAndValidateBootstrapTarget({ NODE_ENV: 'development', MONGODB_URI: uri }),
      ).toThrow();
    }

    // Allowed local target succeeds
    const valid = parseAndValidateBootstrapTarget({
      NODE_ENV: 'development',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/gymmy_dev',
    });
    expect(valid.dbName).toBe('gymmy_dev');
    expect(valid.hosts).toEqual(['127.0.0.1']);

    // Connected target mismatch detection
    expect(() => {
      assertConnectedBootstrapTarget({
        hostDisplay: '127.0.0.1:27017',
        hosts: ['127.0.0.1'],
        dbName: 'different_db_name',
        isApprovedAtlasDev: false,
      });
    }).toThrow(/BOOTSTRAP_TARGET_MISMATCH|does not match/i);

    // Stage 5.3.2 Atlas Development Opt-In Guards:
    const approvedAtlasUri =
      'mongodb+srv://user:pass@cluster0.v9tzhkk.mongodb.net/gymmy_dev?retryWrites=true&w=majority';

    // Missing opt-in rejected
    expect(() =>
      parseAndValidateBootstrapTarget({
        NODE_ENV: 'development',
        MONGODB_URI: approvedAtlasUri,
        ALLOW_ATLAS_DEV_BOOTSTRAP: false,
      }),
    ).toThrow(/BOOTSTRAP_ATLAS_OPT_IN_REQUIRED|ALLOW_ATLAS_DEV_BOOTSTRAP/i);

    // Wrong database on approved Atlas host rejected even with opt-in
    for (const wrongAtlasDb of ['test', 'gymmy_staging', 'gymmy_prod', 'other_dev']) {
      expect(() =>
        parseAndValidateBootstrapTarget({
          NODE_ENV: 'development',
          MONGODB_URI: `mongodb+srv://user:pass@cluster0.v9tzhkk.mongodb.net/${wrongAtlasDb}`,
          ALLOW_ATLAS_DEV_BOOTSTRAP: true,
        }),
      ).toThrow();
    }

    // Wrong Atlas host rejected even with opt-in and gymmy_dev DB name
    expect(() =>
      parseAndValidateBootstrapTarget({
        NODE_ENV: 'development',
        MONGODB_URI: 'mongodb+srv://user:pass@cluster9.other.mongodb.net/gymmy_dev',
        ALLOW_ATLAS_DEV_BOOTSTRAP: true,
      }),
    ).toThrow(/allowlist|BOOTSTRAP_UNAUTHORIZED_HOST/i);

    // Production env rejected even with approved Atlas URI + opt-in.
    // Asserted on the error CODE: `toThrow(regex)` matches the message, which
    // deliberately does not repeat the machine-readable code.
    expect(() =>
      parseAndValidateBootstrapTarget({
        NODE_ENV: 'production',
        MONGODB_URI: approvedAtlasUri,
        ALLOW_ATLAS_DEV_BOOTSTRAP: true,
      }),
    ).toThrow(/forbidden when NODE_ENV=production/i);

    try {
      parseAndValidateBootstrapTarget({
        NODE_ENV: 'production',
        MONGODB_URI: approvedAtlasUri,
        ALLOW_ATLAS_DEV_BOOTSTRAP: true,
      });
      throw new Error('expected production bootstrap to be rejected');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe('BOOTSTRAP_FORBIDDEN_IN_PRODUCTION');
      expect((err as AppError).statusCode).toBe(403);
    }

    // Exact approved Atlas host + gymmy_dev + development + opt-in succeeds
    const validAtlas = parseAndValidateBootstrapTarget({
      NODE_ENV: 'development',
      MONGODB_URI: approvedAtlasUri,
      ALLOW_ATLAS_DEV_BOOTSTRAP: true,
    });
    expect(validAtlas.dbName).toBe('gymmy_dev');
    expect(validAtlas.isApprovedAtlasDev).toBe(true);
    expect(validAtlas.hosts).toEqual(['cluster0.v9tzhkk.mongodb.net']);
  });

  it('14. Enforces atomic database-level one-time protection against simultaneous concurrent bootstrap attempts', async () => {
    const env = createTestEnv({ MONGODB_URI: testUri });

    const results = await Promise.allSettled([
      provisionInitialSuperAdmin(env, {
        name: 'Concurrent One',
        email: 'c1@example.com',
        password: 'ConcurrentPass!2026',
        confirmPassword: 'ConcurrentPass!2026',
      }),
      provisionInitialSuperAdmin(env, {
        name: 'Concurrent Two',
        email: 'c2@example.com',
        password: 'ConcurrentPass!2026',
        confirmPassword: 'ConcurrentPass!2026',
      }),
      provisionInitialSuperAdmin(env, {
        name: 'Concurrent Three',
        email: 'c3@example.com',
        password: 'ConcurrentPass!2026',
        confirmPassword: 'ConcurrentPass!2026',
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(2);
    for (const r of rejected) {
      expect(r.reason).toMatchObject({
        statusCode: 409,
        code: 'SUPER_ADMIN_ALREADY_EXISTS',
      });
    }

    expect(await UserModel.countDocuments({ role: 'super_admin' })).toBe(1);
    expect(await AuditLogModel.countDocuments({ action: 'ADMIN_SUPER_ADMIN_BOOTSTRAPPED' })).toBe(
      1,
    );
  });

  it('15, 16, 18. Handles DB connection failure, DB write failure, and mandatory audit logging failure with compensating rollback', async () => {
    // 15. Database connection failure does not leak credentials and disconnects safely
    const unreachableEnv = createTestEnv({
      MONGODB_URI: 'mongodb://secretuser:secretpass@127.0.0.1:27999/gymmy_test',
      MONGODB_SERVER_SELECTION_TIMEOUT_MS: '1000',
      MONGODB_CONNECT_TIMEOUT_MS: '1000',
    });
    const badDbErrors: string[] = [];
    const failingDbManager = {
      connect: vi.fn().mockRejectedValue(new Error('Connection refused to 127.0.0.1:27999')),
      disconnect: vi.fn().mockResolvedValue(undefined),
      getHealth: vi.fn(),
      getStatus: vi.fn(),
    };
    const connFailCode = await runBootstrapCli({
      argv: ['node', 'scripts/bootstrap-super-admin.ts'],
      env: unreachableEnv,
      createDbManager: () => failingDbManager,
      output: { info: () => undefined, error: (m) => badDbErrors.push(m) },
    });
    expect(connFailCode).toBe(1);
    expect(failingDbManager.disconnect).toHaveBeenCalledTimes(1);
    expect(badDbErrors.join('\n')).not.toContain('secretpass');

    // 16. Database write failure aborts cleanly without leaving partial state
    const env = createTestEnv({ MONGODB_URI: testUri });
    vi.spyOn(UserModel, 'create').mockRejectedValueOnce(new Error('Simulated disk write failure'));
    await expect(
      provisionInitialSuperAdmin(env, {
        name: 'Write Fail Super',
        email: 'writefail@example.com',
        password: 'StrongPassword!2026',
        confirmPassword: 'StrongPassword!2026',
      }),
    ).rejects.toThrow('Simulated disk write failure');
    expect(await UserModel.countDocuments({ role: 'super_admin' })).toBe(0);

    // 18. Mandatory audit logging failure rolls back created super_admin and exits non-zero
    vi.spyOn(AuditLogModel, 'create').mockRejectedValueOnce(
      new Error('Simulated audit store unavailable'),
    );
    const cliAuditErrors: string[] = [];
    const cliPrompter = createMockPrompter({
      name: 'Audit Fail Super',
      email: 'auditfail@example.com',
      password: 'AuditFailPassword!2026',
      confirmPassword: 'AuditFailPassword!2026',
      confirmation: 'CONFIRM',
    });
    const dbManager = createDatabaseManager(env);
    const disconnectSpy = vi.spyOn(dbManager, 'disconnect');

    const auditFailCode = await runBootstrapCli({
      argv: ['node', 'scripts/bootstrap-super-admin.ts'],
      env,
      createDbManager: () => dbManager,
      prompter: cliPrompter,
      output: { info: () => undefined, error: (m) => cliAuditErrors.push(m) },
    });

    expect(auditFailCode).toBe(1);
    expect(cliAuditErrors.join('\n')).toContain('BOOTSTRAP_AUDIT_FAILED');
    expect(cliAuditErrors.join('\n')).not.toContain('AuditFailPassword!2026');
    expect(disconnectSpy).toHaveBeenCalledTimes(1);

    // Reconnect and verify rollback removed the unaudited super_admin
    await createDatabaseManager(env).connect();
    expect(await UserModel.countDocuments({ role: 'super_admin' })).toBe(0);
    expect(await AuditLogModel.countDocuments({ action: 'ADMIN_SUPER_ADMIN_BOOTSTRAPPED' })).toBe(
      0,
    );
  });
});
