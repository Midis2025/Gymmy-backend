import mongoose from 'mongoose';
import { z } from 'zod';
import { hashPassword, verifyPassword } from '@/lib/auth/password.utils';
import type { AppEnv } from '@/lib/config/env';
import { ensureCoreIndexes } from '@/lib/config/models';
import { assertVerifiedDatabaseConnection } from '@/lib/db/database';
import { toAdminUserDto } from '@/lib/users/user.mapper';
import { AppError } from '@/lib/utils/AppError';
import {
  confirmPasswordSchema,
  emailSchema,
  initialSetupSchema,
  nameSchema,
  strongPasswordSchema,
} from '@/lib/validation/auth.validation';
import { AuditLogModel, sanitizeAuditMetadata } from '@/models/audit-log.model';
import { UserModel, normalizeEmail, type IUser } from '@/models/user.model';
import type { AdminUserDto } from '@/types/api';
import { AuditLogService } from './audit-log.service';

const APPROVED_LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const APPROVED_ATLAS_DEV_HOST = 'cluster0.v9tzhkk.mongodb.net';
const APPROVED_ATLAS_DEV_SHARD_SUFFIX = '.v9tzhkk.mongodb.net';
const APPROVED_ATLAS_DEV_DB_NAME = 'gymmy_dev';
const FORBIDDEN_SYSTEM_DB_NAMES = new Set(['admin', 'local', 'config']);
const SAFE_DB_NAME_PATTERN = /^[a-zA-Z0-9_-]{2,64}$/;

export interface BootstrapDatabaseTarget {
  hostDisplay: string;
  hosts: string[];
  dbName: string;
  isApprovedAtlasDev: boolean;
}

export type SuperAdminCheckState = 'none' | 'active_or_complete' | 'interrupted_pending';

export const bootstrapSuperAdminSchema = z
  .object({
    name: nameSchema,
    email: emailSchema,
    password: strongPasswordSchema,
    confirmPassword: confirmPasswordSchema,
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.password !== data.confirmPassword) {
      ctx.addIssue({
        code: 'custom',
        path: ['confirmPassword'],
        message: 'Passwords do not match.',
      });
    }
  });

export type BootstrapSuperAdminInput = z.infer<typeof bootstrapSuperAdminSchema>;

function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 11000
  );
}

function extractHostnames(authorityPart: string): { hostnames: string[]; rawHosts: string[] } {
  const atIdx = authorityPart.lastIndexOf('@');
  const hostSection = atIdx === -1 ? authorityPart : authorityPart.slice(atIdx + 1);
  const rawHosts = hostSection
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean);

  if (rawHosts.length === 0) {
    throw new AppError(
      400,
      'BOOTSTRAP_INVALID_DB_HOST',
      'Database host is missing in MONGODB_URI.',
    );
  }

  const hostnames = rawHosts.map((entry) => {
    if (entry.startsWith('[')) {
      const closing = entry.indexOf(']');
      if (closing === -1) {
        throw new AppError(400, 'BOOTSTRAP_INVALID_DB_HOST', 'Malformed IPv6 host in MONGODB_URI.');
      }
      return entry.slice(1, closing).toLowerCase();
    }
    const colonIdx = entry.indexOf(':');
    return (colonIdx === -1 ? entry : entry.slice(0, colonIdx)).toLowerCase();
  });

  return { hostnames, rawHosts };
}

export function parseAndValidateBootstrapTarget(
  env: Pick<AppEnv, 'NODE_ENV' | 'MONGODB_URI'> & { ALLOW_ATLAS_DEV_BOOTSTRAP?: boolean },
): BootstrapDatabaseTarget {
  if (env.NODE_ENV === 'production') {
    throw new AppError(
      403,
      'BOOTSTRAP_FORBIDDEN_IN_PRODUCTION',
      'Super-admin bootstrap CLI is forbidden when NODE_ENV=production.',
    );
  }

  const rawUri = env.MONGODB_URI?.trim();
  if (!rawUri) {
    throw new AppError(
      400,
      'BOOTSTRAP_MISSING_MONGODB_URI',
      'MONGODB_URI is required and must point to an approved development MongoDB target.',
    );
  }

  const isSrv = rawUri.startsWith('mongodb+srv://');
  const isStandard = rawUri.startsWith('mongodb://');
  if (!isSrv && !isStandard) {
    throw new AppError(
      400,
      'BOOTSTRAP_INVALID_MONGODB_URI',
      'MONGODB_URI must start with mongodb:// or mongodb+srv://.',
    );
  }

  const rest = isSrv ? rawUri.slice('mongodb+srv://'.length) : rawUri.slice('mongodb://'.length);
  const slashIdx = rest.indexOf('/');
  if (slashIdx === -1) {
    throw new AppError(
      400,
      'BOOTSTRAP_AMBIGUOUS_DB_NAME',
      'MONGODB_URI must specify an explicit database name.',
    );
  }

  const authorityPart = rest.slice(0, slashIdx);
  const pathAndQuery = rest.slice(slashIdx + 1);
  const queryIdx = pathAndQuery.indexOf('?');
  const rawDbName = queryIdx === -1 ? pathAndQuery : pathAndQuery.slice(0, queryIdx);
  const dbName = decodeURIComponent(rawDbName).trim();

  const { hostnames, rawHosts } = extractHostnames(authorityPart);

  if (!dbName || !SAFE_DB_NAME_PATTERN.test(dbName)) {
    throw new AppError(
      400,
      'BOOTSTRAP_AMBIGUOUS_DB_NAME',
      'MONGODB_URI must specify a clear database name (2-64 alphanumeric/underscore/hyphen chars).',
    );
  }

  const lowerDb = dbName.toLowerCase();
  if (FORBIDDEN_SYSTEM_DB_NAMES.has(lowerDb) || lowerDb.includes('prod')) {
    throw new AppError(
      403,
      'BOOTSTRAP_FORBIDDEN_DB_NAME',
      `Database name "${dbName}" is not permitted for super-admin bootstrap.`,
    );
  }

  const allLocalHosts = hostnames.every((h) => APPROVED_LOCAL_HOSTS.has(h));

  if (!isSrv && allLocalHosts) {
    if (env.NODE_ENV === 'test' && !lowerDb.includes('test')) {
      throw new AppError(
        403,
        'BOOTSTRAP_UNSAFE_TEST_DB',
        'In NODE_ENV=test, bootstrap requires an isolated test database name containing "test".',
      );
    }

    return {
      hostDisplay: rawHosts.join(','),
      hosts: hostnames,
      dbName,
      isApprovedAtlasDev: false,
    };
  }

  const isApprovedAtlasHost =
    isSrv && hostnames.length === 1 && hostnames[0] === APPROVED_ATLAS_DEV_HOST;

  if (!isApprovedAtlasHost) {
    throw new AppError(
      403,
      'BOOTSTRAP_UNAUTHORIZED_HOST',
      'Remote MongoDB host is not in the approved local or development Atlas allowlist.',
    );
  }

  if (env.NODE_ENV !== 'development') {
    throw new AppError(
      403,
      'BOOTSTRAP_ATLAS_DEV_ENV_REQUIRED',
      'Approved Atlas development bootstrap is permitted strictly when NODE_ENV=development.',
    );
  }

  if (env.ALLOW_ATLAS_DEV_BOOTSTRAP !== true) {
    throw new AppError(
      403,
      'BOOTSTRAP_ATLAS_OPT_IN_REQUIRED',
      'Set ALLOW_ATLAS_DEV_BOOTSTRAP=true explicitly to authorize Atlas development bootstrap.',
    );
  }

  if (dbName !== APPROVED_ATLAS_DEV_DB_NAME) {
    throw new AppError(
      403,
      'BOOTSTRAP_FORBIDDEN_ATLAS_DB',
      `Atlas development bootstrap requires exact database name "${APPROVED_ATLAS_DEV_DB_NAME}".`,
    );
  }

  return {
    hostDisplay: rawHosts.join(','),
    hosts: hostnames,
    dbName,
    isApprovedAtlasDev: true,
  };
}

function isApprovedConnectedHost(actualHost: string, expected: BootstrapDatabaseTarget): boolean {
  const lowerHost = actualHost.toLowerCase();
  if (expected.isApprovedAtlasDev) {
    return (
      lowerHost === APPROVED_ATLAS_DEV_HOST || lowerHost.endsWith(APPROVED_ATLAS_DEV_SHARD_SUFFIX)
    );
  }
  return APPROVED_LOCAL_HOSTS.has(lowerHost);
}

export function assertConnectedBootstrapTarget(expected: BootstrapDatabaseTarget): void {
  if (mongoose.connection.readyState !== mongoose.ConnectionStates.connected) {
    throw new AppError(
      503,
      'BOOTSTRAP_DB_NOT_CONNECTED',
      'Database connection is not active for super-admin bootstrap.',
    );
  }

  const actualDbName = mongoose.connection.db?.databaseName;
  if (!actualDbName || actualDbName !== expected.dbName) {
    throw new AppError(
      403,
      'BOOTSTRAP_TARGET_MISMATCH',
      'Connected database name does not match the validated bootstrap target.',
    );
  }

  const actualHost = mongoose.connection.host;
  if (actualHost && !isApprovedConnectedHost(actualHost, expected)) {
    throw new AppError(
      403,
      'BOOTSTRAP_UNAUTHORIZED_HOST',
      'Connected database host is not an approved target host.',
    );
  }
}

export async function inspectExistingSuperAdminState(): Promise<SuperAdminCheckState> {
  const existing = await UserModel.findOne({ role: 'super_admin' })
    .select('_id accountStatus emailVerified +bootstrapState')
    .lean();

  if (!existing) {
    return 'none';
  }

  if (
    existing.accountStatus === 'pending_verification' &&
    !existing.emailVerified &&
    existing.bootstrapState === 'pending_audit'
  ) {
    return 'interrupted_pending';
  }

  return 'active_or_complete';
}

export async function ensureNoExistingSuperAdmin(): Promise<void> {
  const state = await inspectExistingSuperAdminState();
  if (state === 'active_or_complete') {
    throw new AppError(
      409,
      'SUPER_ADMIN_ALREADY_EXISTS',
      'An initial super_admin account already exists. Bootstrap is strictly one-time.',
    );
  }
}

export async function supportsReplicaSetTransactions(): Promise<boolean> {
  const db = mongoose.connection.db;
  if (!db) {
    return false;
  }
  try {
    const hello = (await db.admin().command({ hello: 1 })) as {
      setName?: unknown;
      msg?: unknown;
    };
    return Boolean(hello.setName) || hello.msg === 'isdbgrid';
  } catch {
    return false;
  }
}

export interface ProvisionSuperAdminDeps {
  auditService?: AuditLogService;
  syncIndexes?: () => Promise<void>;
  allowTransaction?: boolean;
}

async function recoverInterruptedProvisioning(
  env: Pick<AppEnv, 'NODE_ENV'>,
  target: BootstrapDatabaseTarget,
  normalizedEmail: string,
  rawPassword: string,
  auditService: AuditLogService,
): Promise<AdminUserDto> {
  const claimedPending = await UserModel.findOneAndUpdate(
    {
      role: 'super_admin',
      accountStatus: 'pending_verification',
      emailVerified: false,
      bootstrapState: 'pending_audit',
    },
    { $set: { bootstrapState: 'recovering' } },
    { returnDocument: 'before' },
  )
    .select('+passwordHash +bootstrapState')
    .lean();

  if (!claimedPending) {
    throw new AppError(
      409,
      'SUPER_ADMIN_ALREADY_EXISTS',
      'An initial super_admin account already exists or recovery is already in progress.',
    );
  }

  const emailMatches = claimedPending.email === normalizedEmail;
  const passwordMatches = await verifyPassword(claimedPending.passwordHash, rawPassword);
  if (!emailMatches || !passwordMatches) {
    await UserModel.updateOne(
      { _id: claimedPending._id, bootstrapState: 'recovering' },
      { $set: { bootstrapState: 'pending_audit' } },
    );
    throw new AppError(
      409,
      'SUPER_ADMIN_ALREADY_EXISTS',
      'An interrupted super_admin bootstrap exists for a different credential set; recovery denied.',
    );
  }

  try {
    const existingAudit = await AuditLogModel.findOne({
      action: 'ADMIN_SUPER_ADMIN_BOOTSTRAPPED',
      targetType: 'User',
      targetId: claimedPending._id.toString(),
    })
      .select('_id')
      .lean();

    if (!existingAudit) {
      await auditService.recordStrict({
        actorUserId: null,
        action: 'ADMIN_SUPER_ADMIN_BOOTSTRAPPED',
        targetType: 'User',
        targetId: claimedPending._id.toString(),
        metadata: {
          role: 'super_admin',
          accountStatus: 'active',
          bootstrapSource: 'cli',
          mechanism: 'standalone_two_phase',
          recoveredAfterInterruption: true,
          nodeEnv: env.NODE_ENV,
          databaseName: target.dbName,
        },
        ipAddress: null,
        userAgent: 'cli:bootstrap-super-admin',
      });
    } else {
      await auditService.recordStrict({
        actorUserId: null,
        action: 'ADMIN_SUPER_ADMIN_BOOTSTRAP_RECOVERED',
        targetType: 'User',
        targetId: claimedPending._id.toString(),
        metadata: {
          role: 'super_admin',
          bootstrapSource: 'cli',
          nodeEnv: env.NODE_ENV,
          databaseName: target.dbName,
        },
        ipAddress: null,
        userAgent: 'cli:bootstrap-super-admin',
      });
    }
  } catch {
    await UserModel.updateOne(
      { _id: claimedPending._id, bootstrapState: 'recovering' },
      { $set: { bootstrapState: 'pending_audit' } },
    );
    throw new AppError(
      500,
      'BOOTSTRAP_AUDIT_FAILED',
      'Super-admin recovery aborted because required audit logging failed.',
    );
  }

  const activated = await UserModel.findOneAndUpdate(
    {
      _id: claimedPending._id,
      role: 'super_admin',
      bootstrapState: 'recovering',
    },
    {
      $set: {
        accountStatus: 'active',
        emailVerified: true,
        bootstrapState: 'completed',
      },
    },
    { returnDocument: 'after' },
  ).lean();

  if (!activated) {
    throw new AppError(
      500,
      'BOOTSTRAP_ACTIVATION_FAILED',
      'Failed to activate recovered super_admin account.',
    );
  }

  return toAdminUserDto(activated);
}

export async function provisionInitialSuperAdmin(
  env: Pick<AppEnv, 'NODE_ENV' | 'MONGODB_URI'> & { ALLOW_ATLAS_DEV_BOOTSTRAP?: boolean },
  rawInput: unknown,
  deps: ProvisionSuperAdminDeps = {},
): Promise<AdminUserDto> {
  const parsed = bootstrapSuperAdminSchema.parse(rawInput);
  const target = parseAndValidateBootstrapTarget(env);
  assertConnectedBootstrapTarget(target);

  const syncIndexes = deps.syncIndexes ?? ensureCoreIndexes;
  await syncIndexes();

  const auditService = deps.auditService ?? new AuditLogService();
  const normalizedEmail = normalizeEmail(parsed.email);

  const state = await inspectExistingSuperAdminState();
  if (state === 'active_or_complete') {
    throw new AppError(
      409,
      'SUPER_ADMIN_ALREADY_EXISTS',
      'An initial super_admin account already exists. Bootstrap is strictly one-time.',
    );
  }

  if (state === 'interrupted_pending') {
    return recoverInterruptedProvisioning(
      env,
      target,
      normalizedEmail,
      parsed.password,
      auditService,
    );
  }

  const duplicateEmail = await UserModel.findOne({ email: normalizedEmail }).select('_id').lean();
  if (duplicateEmail) {
    throw new AppError(409, 'EMAIL_ALREADY_EXISTS', 'An account with this email already exists.');
  }

  const passwordHash = await hashPassword(parsed.password);
  const now = new Date();

  const useTransaction =
    (deps.allowTransaction ?? true) && (await supportsReplicaSetTransactions());

  if (useTransaction) {
    const dbSession = await mongoose.startSession();
    const txResult: { dto: AdminUserDto | null } = { dto: null };
    try {
      await dbSession.withTransaction(async () => {
        const createdDoc = new UserModel({
          name: parsed.name.trim(),
          email: normalizedEmail,
          passwordHash,
          role: 'super_admin',
          accountStatus: 'active',
          emailVerified: true,
          bootstrapState: 'completed',
          passwordChangedAt: now,
          tokenVersion: 0,
        });
        await createdDoc.save({ session: dbSession });

        await AuditLogModel.create(
          [
            {
              actorUserId: null,
              action: 'ADMIN_SUPER_ADMIN_BOOTSTRAPPED',
              targetType: 'User',
              targetId: createdDoc._id.toString(),
              metadata: sanitizeAuditMetadata({
                role: 'super_admin',
                accountStatus: 'active',
                bootstrapSource: 'cli',
                mechanism: 'replica_set_transaction',
                nodeEnv: env.NODE_ENV,
                databaseName: target.dbName,
              }),
              ipAddress: null,
              userAgent: 'cli:bootstrap-super-admin',
            },
          ],
          { session: dbSession },
        );

        txResult.dto = toAdminUserDto(createdDoc.toObject());
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        const concurrentState = await inspectExistingSuperAdminState();
        if (concurrentState !== 'none') {
          throw new AppError(
            409,
            'SUPER_ADMIN_ALREADY_EXISTS',
            'An initial super_admin account already exists. Concurrent bootstrap rejected.',
          );
        }
        throw new AppError(
          409,
          'EMAIL_ALREADY_EXISTS',
          'An account with this email already exists.',
        );
      }
      if (err instanceof AppError) {
        throw err;
      }
      throw new AppError(
        500,
        'BOOTSTRAP_AUDIT_FAILED',
        err instanceof Error
          ? `Transactional super-admin bootstrap failed: ${err.message}`
          : 'Transactional super-admin bootstrap failed.',
      );
    } finally {
      await dbSession.endSession();
    }

    if (!txResult.dto) {
      throw new AppError(500, 'BOOTSTRAP_FAILED', 'Super-admin transaction did not commit.');
    }
    return txResult.dto;
  }

  let pendingUser;
  try {
    pendingUser = await UserModel.create({
      name: parsed.name.trim(),
      email: normalizedEmail,
      passwordHash,
      role: 'super_admin',
      accountStatus: 'pending_verification',
      emailVerified: false,
      bootstrapState: 'pending_audit',
      passwordChangedAt: now,
      tokenVersion: 0,
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      const concurrentState = await inspectExistingSuperAdminState();
      if (concurrentState !== 'none') {
        throw new AppError(
          409,
          'SUPER_ADMIN_ALREADY_EXISTS',
          'An initial super_admin account already exists. Concurrent bootstrap rejected.',
        );
      }
      throw new AppError(409, 'EMAIL_ALREADY_EXISTS', 'An account with this email already exists.');
    }
    throw err;
  }

  try {
    await auditService.recordStrict({
      actorUserId: null,
      action: 'ADMIN_SUPER_ADMIN_BOOTSTRAPPED',
      targetType: 'User',
      targetId: pendingUser._id.toString(),
      metadata: {
        role: 'super_admin',
        accountStatus: 'active',
        bootstrapSource: 'cli',
        mechanism: 'standalone_two_phase',
        nodeEnv: env.NODE_ENV,
        databaseName: target.dbName,
      },
      ipAddress: null,
      userAgent: 'cli:bootstrap-super-admin',
    });
  } catch {
    await UserModel.deleteOne({
      _id: pendingUser._id,
      role: 'super_admin',
      bootstrapState: 'pending_audit',
    }).catch(() => undefined);
    throw new AppError(
      500,
      'BOOTSTRAP_AUDIT_FAILED',
      'Super-admin provisioning aborted because required audit logging failed.',
    );
  }

  const activated = await UserModel.findOneAndUpdate(
    {
      _id: pendingUser._id,
      role: 'super_admin',
      bootstrapState: 'pending_audit',
    },
    {
      $set: {
        accountStatus: 'active',
        emailVerified: true,
        bootstrapState: 'completed',
      },
    },
    { returnDocument: 'after' },
  ).lean();

  if (!activated) {
    throw new AppError(
      500,
      'BOOTSTRAP_ACTIVATION_FAILED',
      'Failed to activate provisioned super_admin account after audit logging.',
    );
  }

  return toAdminUserDto(activated);
}

/**
 * Web-initiated atomic first Super Admin setup (/admin/setup -> POST /api/v1/auth/initial-setup).
 * Works across development, test, and production environments while enforcing strict
 * role assignment, unique partial index concurrency safety, and mandatory audit persistence.
 */
export async function provisionInitialSuperAdminFromWeb(
  env: Pick<AppEnv, 'NODE_ENV' | 'MONGODB_URI'>,
  rawInput: unknown,
  ctx: { ipAddress: string | null; userAgent: string | null },
  deps: ProvisionSuperAdminDeps = {},
): Promise<IUser> {
  const parsed = initialSetupSchema.parse(rawInput);
  const { dbName } = assertVerifiedDatabaseConnection(env);

  const syncIndexes = deps.syncIndexes ?? ensureCoreIndexes;
  await syncIndexes();

  const auditService = deps.auditService ?? new AuditLogService();
  const normalizedEmail = normalizeEmail(parsed.email);

  const existingState = await inspectExistingSuperAdminState();
  if (existingState !== 'none') {
    throw new AppError(
      409,
      'SUPER_ADMIN_ALREADY_EXISTS',
      'Initial Super Admin setup has already been completed and is permanently closed.',
    );
  }

  const duplicateEmail = await UserModel.findOne({ email: normalizedEmail }).select('_id').lean();
  if (duplicateEmail) {
    throw new AppError(409, 'EMAIL_ALREADY_EXISTS', 'An account with this email already exists.');
  }

  const passwordHash = await hashPassword(parsed.password);
  const now = new Date();
  const useTransaction =
    (deps.allowTransaction ?? true) && (await supportsReplicaSetTransactions());

  if (useTransaction) {
    const dbSession = await mongoose.startSession();
    let createdUser: IUser | null = null;
    try {
      await dbSession.withTransaction(async () => {
        const doc = new UserModel({
          name: parsed.name.trim(),
          email: normalizedEmail,
          passwordHash,
          role: 'super_admin',
          accountStatus: 'active',
          emailVerified: true,
          bootstrapState: 'completed',
          passwordChangedAt: now,
          tokenVersion: 0,
        });
        await doc.save({ session: dbSession });

        await auditService.recordStrict(
          {
            actorUserId: doc._id,
            action: 'ADMIN_SUPER_ADMIN_INITIALIZED',
            targetType: 'User',
            targetId: doc._id.toString(),
            metadata: {
              role: 'super_admin',
              accountStatus: 'active',
              bootstrapSource: 'web_setup',
              mechanism: 'replica_set_transaction',
              nodeEnv: env.NODE_ENV,
              databaseName: dbName,
            },
            ipAddress: ctx.ipAddress,
            userAgent: ctx.userAgent,
          },
          dbSession,
        );

        createdUser = doc.toObject();
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        const concurrentState = await inspectExistingSuperAdminState();
        if (concurrentState !== 'none') {
          throw new AppError(
            409,
            'SUPER_ADMIN_ALREADY_EXISTS',
            'Initial Super Admin setup has already been completed.',
          );
        }
        throw new AppError(
          409,
          'EMAIL_ALREADY_EXISTS',
          'An account with this email already exists.',
        );
      }
      if (err instanceof AppError) {
        throw err;
      }
      throw new AppError(
        500,
        'INITIAL_SETUP_FAILED',
        'Super Admin setup could not be completed safely.',
      );
    } finally {
      await dbSession.endSession();
    }

    if (!createdUser) {
      throw new AppError(500, 'INITIAL_SETUP_FAILED', 'Super Admin setup transaction aborted.');
    }
    return createdUser;
  }

  // Standalone MongoDB two-phase provisioning with compensating rollback on audit failure
  let pendingUser;
  try {
    pendingUser = await UserModel.create({
      name: parsed.name.trim(),
      email: normalizedEmail,
      passwordHash,
      role: 'super_admin',
      accountStatus: 'pending_verification',
      emailVerified: false,
      bootstrapState: 'pending_audit',
      passwordChangedAt: now,
      tokenVersion: 0,
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      const concurrentState = await inspectExistingSuperAdminState();
      if (concurrentState !== 'none') {
        throw new AppError(
          409,
          'SUPER_ADMIN_ALREADY_EXISTS',
          'Initial Super Admin setup has already been completed.',
        );
      }
      throw new AppError(409, 'EMAIL_ALREADY_EXISTS', 'An account with this email already exists.');
    }
    throw err;
  }

  try {
    await auditService.recordStrict({
      actorUserId: pendingUser._id,
      action: 'ADMIN_SUPER_ADMIN_INITIALIZED',
      targetType: 'User',
      targetId: pendingUser._id.toString(),
      metadata: {
        role: 'super_admin',
        accountStatus: 'active',
        bootstrapSource: 'web_setup',
        mechanism: 'standalone_two_phase',
        nodeEnv: env.NODE_ENV,
        databaseName: dbName,
      },
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });
  } catch {
    await UserModel.deleteOne({
      _id: pendingUser._id,
      role: 'super_admin',
      bootstrapState: 'pending_audit',
    }).catch(() => undefined);
    throw new AppError(
      500,
      'INITIAL_SETUP_AUDIT_FAILED',
      'Super Admin setup aborted because required audit logging failed.',
    );
  }

  const activated = await UserModel.findOneAndUpdate(
    {
      _id: pendingUser._id,
      role: 'super_admin',
      bootstrapState: 'pending_audit',
    },
    {
      $set: {
        accountStatus: 'active',
        emailVerified: true,
        bootstrapState: 'completed',
      },
    },
    { returnDocument: 'after' },
  ).lean();

  if (!activated) {
    throw new AppError(
      500,
      'INITIAL_SETUP_FAILED',
      'Failed to activate Super Admin account after audit logging.',
    );
  }

  return activated;
}
