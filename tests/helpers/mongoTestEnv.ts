import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';

let memoryServer: MongoMemoryServer | null = null;
let verifiedTestUri: string | null = null;

export interface ParsedMongoTarget {
  scheme: 'mongodb' | 'mongodb+srv';
  hosts: string[];
  dbName: string;
}

/**
 * Parses both single-host / SRV and comma-separated replica-set MongoDB URIs
 * into a canonical host + database fingerprint independent of credentials or query param order.
 */
export function parseMongoTarget(uri: string): ParsedMongoTarget {
  const trimmed = uri.trim();
  let scheme: 'mongodb' | 'mongodb+srv';
  let rest: string;

  if (trimmed.startsWith('mongodb+srv://')) {
    scheme = 'mongodb+srv';
    rest = trimmed.slice('mongodb+srv://'.length);
  } else if (trimmed.startsWith('mongodb://')) {
    scheme = 'mongodb';
    rest = trimmed.slice('mongodb://'.length);
  } else {
    throw new Error('Safety violation: URI must start with mongodb:// or mongodb+srv://');
  }

  const slashIdx = rest.indexOf('/');
  if (slashIdx === -1) {
    throw new Error('Safety violation: MongoDB URI must specify a database name');
  }

  const authorityPart = rest.slice(0, slashIdx);
  const pathAndQuery = rest.slice(slashIdx + 1);
  const queryIdx = pathAndQuery.indexOf('?');
  const rawDbName = queryIdx === -1 ? pathAndQuery : pathAndQuery.slice(0, queryIdx);
  const dbName = decodeURIComponent(rawDbName).trim().toLowerCase();

  if (!dbName) {
    throw new Error('Safety violation: MongoDB URI database name cannot be empty');
  }

  const atIdx = authorityPart.lastIndexOf('@');
  const hostSection = atIdx === -1 ? authorityPart : authorityPart.slice(atIdx + 1);
  const hosts = hostSection
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean)
    .sort();

  if (hosts.length === 0) {
    throw new Error('Safety violation: MongoDB URI must include at least one host');
  }

  return { scheme, hosts, dbName };
}

/**
 * Verifies that an external TEST_MONGODB_URI is explicitly isolated for tests
 * and never falls back to or aliases MONGODB_URI (even with reordered query params).
 */
export function assertSafeTestUri(uri: string): void {
  const target = parseMongoTarget(uri);

  if (!target.dbName.includes('test')) {
    throw new Error('Safety violation: TEST_MONGODB_URI database name must contain "test"');
  }

  if (process.env.MONGODB_URI) {
    if (uri.trim() === process.env.MONGODB_URI.trim()) {
      throw new Error('Safety violation: TEST_MONGODB_URI must never match MONGODB_URI');
    }
    try {
      const prodTarget = parseMongoTarget(process.env.MONGODB_URI);
      const sameHosts =
        prodTarget.hosts.length === target.hosts.length &&
        prodTarget.hosts.every((h, idx) => h === target.hosts[idx]);
      if (sameHosts && prodTarget.dbName === target.dbName) {
        throw new Error(
          'Safety violation: TEST_MONGODB_URI targets the same host and database as MONGODB_URI',
        );
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Safety violation:')) {
        throw err;
      }
    }
  }
}

export async function startIsolatedTestMongo(): Promise<string> {
  if (process.env.TEST_MONGODB_URI) {
    assertSafeTestUri(process.env.TEST_MONGODB_URI);
    verifiedTestUri = process.env.TEST_MONGODB_URI;
    return verifiedTestUri;
  }

  if (!memoryServer) {
    memoryServer = await MongoMemoryServer.create({
      instance: {
        dbName: 'gymmy_test',
      },
    });
  }
  verifiedTestUri = memoryServer.getUri('gymmy_test');
  return verifiedTestUri;
}

export async function clearVerifiedTestDatabase(): Promise<void> {
  if (!verifiedTestUri || mongoose.connection.readyState !== mongoose.ConnectionStates.connected) {
    return;
  }
  const db = mongoose.connection.db;
  const currentDbName = db?.databaseName;
  if (!db || !currentDbName || !currentDbName.toLowerCase().includes('test')) {
    throw new Error('Refusing to clear an unverified database');
  }
  await db.dropDatabase();
}

export async function stopIsolatedTestMongo(): Promise<void> {
  if (mongoose.connection.readyState !== mongoose.ConnectionStates.disconnected) {
    await mongoose.disconnect();
  }
  if (memoryServer) {
    await memoryServer.stop();
    memoryServer = null;
  }
  verifiedTestUri = null;
}
