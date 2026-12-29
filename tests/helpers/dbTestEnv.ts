import mongoose from 'mongoose';
import { hashPassword } from '@/lib/auth/password.utils';
import type { AppEnv } from '@/lib/config/env';
import { ensureCoreIndexes } from '@/lib/config/models';
import {
  UserModel,
  type AccountStatus,
  type UserDocument,
  type UserRole,
} from '@/models/user.model';
import { createTestEnv } from './testEnv';
import {
  clearVerifiedTestDatabase,
  startIsolatedTestMongo,
  stopIsolatedTestMongo,
} from './mongoTestEnv';

/**
 * Hard safety interlock.
 *
 * Automated tests must never touch the Atlas development database `gymmy_dev`
 * or any other non-test target. Every connection this module opens is checked
 * against the connected database's real name before a single test runs.
 */
const FORBIDDEN_DB_NAMES = new Set(['gymmy_dev', 'gymmy', 'gymmy_prod', 'gymmy_production']);

export function assertConnectedToTestDatabase(): string {
  if (mongoose.connection.readyState !== mongoose.ConnectionStates.connected) {
    throw new Error('Safety violation: expected an active test database connection');
  }
  const dbName = mongoose.connection.db?.databaseName;
  if (!dbName) {
    throw new Error('Safety violation: connected database has no resolvable name');
  }
  const lower = dbName.toLowerCase();
  if (FORBIDDEN_DB_NAMES.has(lower)) {
    throw new Error(
      `Safety violation: tests attempted to run against non-test database "${dbName}"`,
    );
  }
  if (!lower.includes('test')) {
    throw new Error(`Safety violation: test database name "${dbName}" must contain "test"`);
  }
  return dbName;
}

export interface TestDbContext {
  env: AppEnv;
  uri: string;
  dbName: string;
}

/**
 * Boots an isolated in-memory MongoDB, connects Mongoose to it, synchronises
 * every schema index, and returns an AppEnv pointing at that database.
 */
export async function setupTestDatabase(
  envOverrides: Record<string, string | undefined> = {},
): Promise<TestDbContext> {
  const uri = await startIsolatedTestMongo();

  if (mongoose.connection.readyState !== mongoose.ConnectionStates.disconnected) {
    await mongoose.disconnect();
  }
  await mongoose.connect(uri);

  const dbName = assertConnectedToTestDatabase();
  await ensureCoreIndexes();

  const env = createTestEnv({ MONGODB_URI: uri, ...envOverrides });
  return { env, uri, dbName };
}

/** Removes all documents between tests so no test depends on another's data. */
export async function resetTestDatabase(): Promise<void> {
  assertConnectedToTestDatabase();
  const db = mongoose.connection.db;
  if (!db) return;
  const collections = await db.collections();
  // Includes the distributed rate-limit buckets, so no test inherits another's quota.
  await Promise.all(collections.map((c) => c.deleteMany({})));
}

export async function teardownTestDatabase(): Promise<void> {
  await stopIsolatedTestMongo();
}

export { clearVerifiedTestDatabase };

export interface SeedUserInput {
  name?: string;
  email: string;
  password?: string;
  role?: UserRole;
  accountStatus?: AccountStatus;
  emailVerified?: boolean;
  tokenVersion?: number;
  passwordChangedAt?: Date | null;
  bootstrapState?: 'pending_audit' | 'recovering' | 'completed' | null;
}

export const DEFAULT_TEST_PASSWORD = 'Str0ng!Passw0rd#2026';

/**
 * Creates a persisted user with a real Argon2id hash, so authentication paths
 * under test exercise the production hashing code rather than a stub.
 */
export async function seedUser(input: SeedUserInput): Promise<UserDocument> {
  const passwordHash = await hashPassword(input.password ?? DEFAULT_TEST_PASSWORD);
  const doc = new UserModel({
    name: input.name ?? 'Test User',
    email: input.email,
    passwordHash,
    role: input.role ?? 'member',
    accountStatus: input.accountStatus ?? 'active',
    emailVerified: input.emailVerified ?? true,
    tokenVersion: input.tokenVersion ?? 0,
    passwordChangedAt: input.passwordChangedAt ?? null,
    ...(input.bootstrapState !== undefined ? { bootstrapState: input.bootstrapState } : {}),
  });
  await doc.save();
  return doc;
}
