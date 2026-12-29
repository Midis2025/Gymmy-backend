import mongoose from 'mongoose';
import type { Logger } from 'pino';
import type { AppEnv } from '../config/env';
import { createCoreIndexes, IndexInitializationError } from '../config/models';
import { AppError } from '../utils/AppError';

export type DatabaseStatus =
  'not_configured' | 'connected' | 'connecting' | 'disconnected' | 'degraded';

export interface DatabaseHealth {
  status: DatabaseStatus;
  configured: boolean;
}

export interface DatabaseProbe {
  getHealth(): Promise<DatabaseHealth>;
  disconnect(): Promise<void>;
}

export interface DatabaseManager extends DatabaseProbe {
  connect(): Promise<void>;
  getStatus(): DatabaseStatus;
}

export interface DatabaseManagerOptions {
  healthPingTimeoutMs?: number;
  disconnectTimeoutMs?: number;
}

export type DatabaseEnvConfig = Pick<
  AppEnv,
  | 'NODE_ENV'
  | 'MONGODB_URI'
  | 'MONGODB_MAX_POOL_SIZE'
  | 'MONGODB_MIN_POOL_SIZE'
  | 'MONGODB_SERVER_SELECTION_TIMEOUT_MS'
  | 'MONGODB_SOCKET_TIMEOUT_MS'
  | 'MONGODB_CONNECT_TIMEOUT_MS'
>;

const DEFAULT_HEALTH_PING_TIMEOUT_MS = 2000;
const DEFAULT_DISCONNECT_TIMEOUT_MS = 5000;

interface MongooseGlobalCache {
  connectionPromise: Promise<void> | null;
  indexInitPromise: Promise<void> | null;
  listenersAttached: boolean;
  lastErrorDegraded: boolean;
  indexesSyncedUri: string | null;
}

const globalForMongo = globalThis as unknown as {
  __gymmyMongoCache?: MongooseGlobalCache;
};

function getMongoCache(): MongooseGlobalCache {
  if (!globalForMongo.__gymmyMongoCache) {
    globalForMongo.__gymmyMongoCache = {
      connectionPromise: null,
      indexInitPromise: null,
      listenersAttached: false,
      lastErrorDegraded: false,
      indexesSyncedUri: null,
    };
  }
  return globalForMongo.__gymmyMongoCache;
}

export function mapMongooseReadyState(
  readyState: number,
): Exclude<DatabaseStatus, 'not_configured'> {
  switch (readyState) {
    case 1:
      return 'connected';
    case 2:
      return 'connecting';
    case 0:
    case 3:
    default:
      return 'disconnected';
  }
}

export function sanitizeDatabaseErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : 'Unknown database error';
  return raw.replace(/mongodb(?:\+srv)?:\/\/[^\s@]+@/gi, 'mongodb://[REDACTED]@');
}

/**
 * Extracts and validates the database name from MONGODB_URI so connections never
 * silently fall back to MongoDB's default "test" database outside test environments.
 */
export function extractExplicitDatabaseName(uri: string): string {
  const trimmed = uri.trim();
  const isSrv = trimmed.startsWith('mongodb+srv://');
  const isStandard = trimmed.startsWith('mongodb://');
  if (!isSrv && !isStandard) {
    throw new AppError(
      500,
      'DATABASE_CONFIGURATION_ERROR',
      'MONGODB_URI must use mongodb:// or mongodb+srv://.',
    );
  }

  const rest = isSrv ? trimmed.slice('mongodb+srv://'.length) : trimmed.slice('mongodb://'.length);
  const slashIdx = rest.indexOf('/');
  if (slashIdx === -1) {
    throw new AppError(
      500,
      'DATABASE_CONFIGURATION_ERROR',
      'MONGODB_URI must specify an explicit database name (e.g. /gymmy_dev).',
    );
  }

  const pathAndQuery = rest.slice(slashIdx + 1);
  const queryIdx = pathAndQuery.indexOf('?');
  const rawDb = queryIdx === -1 ? pathAndQuery : pathAndQuery.slice(0, queryIdx);
  const dbName = decodeURIComponent(rawDb).trim();

  if (!dbName) {
    throw new AppError(
      500,
      'DATABASE_CONFIGURATION_ERROR',
      'MONGODB_URI database name cannot be empty.',
    );
  }
  return dbName;
}

export function assertVerifiedDatabaseConnection(env: Pick<AppEnv, 'NODE_ENV' | 'MONGODB_URI'>): {
  dbName: string;
  host: string;
} {
  if (!env.MONGODB_URI) {
    throw new AppError(503, 'DATABASE_NOT_CONFIGURED', 'Database connection is not configured.');
  }

  const expectedDb = extractExplicitDatabaseName(env.MONGODB_URI);
  if (env.NODE_ENV !== 'test' && expectedDb.toLowerCase() === 'test') {
    throw new AppError(
      500,
      'DATABASE_CONFIGURATION_ERROR',
      'Refusing to use MongoDB default "test" database outside NODE_ENV=test.',
    );
  }

  const actualDb = mongoose.connection.db?.databaseName;
  if (!actualDb || actualDb !== expectedDb) {
    throw new AppError(
      503,
      'DATABASE_TARGET_MISMATCH',
      'Connected database name does not match configured target.',
    );
  }

  if (env.NODE_ENV !== 'test' && actualDb.toLowerCase() === 'test') {
    throw new AppError(
      503,
      'DATABASE_TARGET_MISMATCH',
      'Connected database must not fall back to "test".',
    );
  }

  return {
    dbName: actualDb,
    host: mongoose.connection.host || 'unknown',
  };
}

async function waitForExistingConnection(timeoutMs: number): Promise<void> {
  if (mongoose.connection.readyState === mongoose.ConnectionStates.connected) {
    return;
  }
  if (mongoose.connection.readyState !== mongoose.ConnectionStates.connecting) {
    return;
  }

  await new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      clearTimeout(timer);
      mongoose.connection.off('connected', onConnected);
      mongoose.connection.off('error', onError);
      mongoose.connection.off('disconnected', onDisconnected);
    };

    const onConnected = (): void => {
      cleanup();
      resolve();
    };

    const onError = (err: unknown): void => {
      cleanup();
      reject(
        new AppError(
          503,
          'DATABASE_CONNECTION_FAILED',
          'Failed to establish database connection.',
          {
            cause: err,
          },
        ),
      );
    };

    const onDisconnected = (): void => {
      cleanup();
      reject(
        new AppError(
          503,
          'DATABASE_CONNECTION_FAILED',
          'Database connection closed while connecting.',
        ),
      );
    };

    const timer = setTimeout(() => {
      cleanup();
      reject(
        new AppError(503, 'DATABASE_CONNECTION_FAILED', 'Timed out waiting for active connection.'),
      );
    }, timeoutMs);
    timer.unref();

    mongoose.connection.on('connected', onConnected);
    mongoose.connection.on('error', onError);
    mongoose.connection.on('disconnected', onDisconnected);
  });
}

export function createDatabaseManager(
  env: DatabaseEnvConfig,
  logger?: Logger,
  options: DatabaseManagerOptions = {},
): DatabaseManager {
  const configured = Boolean(env.MONGODB_URI);
  const healthPingTimeoutMs = options.healthPingTimeoutMs ?? DEFAULT_HEALTH_PING_TIMEOUT_MS;
  const disconnectTimeoutMs = options.disconnectTimeoutMs ?? DEFAULT_DISCONNECT_TIMEOUT_MS;
  const cache = getMongoCache();

  const onConnected = (): void => {
    cache.lastErrorDegraded = false;
    logger?.info({ dbStatus: 'connected' }, 'MongoDB connection established');
  };

  const onReconnected = (): void => {
    cache.lastErrorDegraded = false;
    logger?.info({ dbStatus: 'connected' }, 'MongoDB connection re-established');
  };

  const onDisconnected = (): void => {
    logger?.warn({ dbStatus: 'disconnected' }, 'MongoDB disconnected');
  };

  const onError = (err: unknown): void => {
    cache.lastErrorDegraded = true;
    logger?.error(
      {
        dbStatus: 'degraded',
        errorName: err instanceof Error ? err.name : 'DatabaseError',
        errorMessage: sanitizeDatabaseErrorMessage(err),
      },
      'MongoDB connection error event',
    );
  };

  const attachEventListeners = (): void => {
    if (cache.listenersAttached) return;
    cache.listenersAttached = true;

    mongoose.connection.on('connected', onConnected);
    mongoose.connection.on('reconnected', onReconnected);
    mongoose.connection.on('disconnected', onDisconnected);
    mongoose.connection.on('error', onError);
  };

  const detachEventListeners = (): void => {
    if (!cache.listenersAttached) return;
    cache.listenersAttached = false;

    mongoose.connection.off('connected', onConnected);
    mongoose.connection.off('reconnected', onReconnected);
    mongoose.connection.off('disconnected', onDisconnected);
    mongoose.connection.off('error', onError);
  };

  const getStatus = (): DatabaseStatus => {
    if (!configured) {
      return 'not_configured';
    }
    const mapped = mapMongooseReadyState(mongoose.connection.readyState);
    if (mapped === 'disconnected' && cache.lastErrorDegraded) {
      return 'degraded';
    }
    return mapped;
  };

  const connect = async (): Promise<void> => {
    if (!env.MONGODB_URI) {
      logger?.info(
        { dbStatus: 'not_configured' },
        'MONGODB_URI is not set; skipping database connection',
      );
      return;
    }

    const expectedDbName = extractExplicitDatabaseName(env.MONGODB_URI);
    if (env.NODE_ENV !== 'test' && expectedDbName.toLowerCase() === 'test') {
      throw new AppError(
        500,
        'DATABASE_CONFIGURATION_ERROR',
        'MONGODB_URI must specify an explicit non-test database name.',
      );
    }

    if (mongoose.connection.readyState === mongoose.ConnectionStates.connected) {
      return;
    }

    if (cache.connectionPromise) {
      return cache.connectionPromise;
    }

    if (mongoose.connection.readyState === mongoose.ConnectionStates.connecting) {
      return waitForExistingConnection(env.MONGODB_CONNECT_TIMEOUT_MS);
    }

    attachEventListeners();

    const uri = env.MONGODB_URI;
    cache.connectionPromise = (async () => {
      try {
        await mongoose.connect(uri, {
          maxPoolSize: env.MONGODB_MAX_POOL_SIZE,
          minPoolSize: env.MONGODB_MIN_POOL_SIZE,
          serverSelectionTimeoutMS: env.MONGODB_SERVER_SELECTION_TIMEOUT_MS,
          socketTimeoutMS: env.MONGODB_SOCKET_TIMEOUT_MS,
          connectTimeoutMS: env.MONGODB_CONNECT_TIMEOUT_MS,
          autoIndex: env.NODE_ENV !== 'production',
        });
        assertVerifiedDatabaseConnection(env);
        cache.lastErrorDegraded = false;
      } catch (err) {
        cache.lastErrorDegraded = true;
        if (err instanceof AppError) {
          throw err;
        }
        const safeMessage = sanitizeDatabaseErrorMessage(err);
        logger?.error(
          {
            dbStatus: 'degraded',
            errorName: err instanceof Error ? err.name : 'DatabaseConnectionError',
            errorMessage: safeMessage,
          },
          'Initial MongoDB connection failed',
        );
        throw new AppError(
          503,
          'DATABASE_CONNECTION_FAILED',
          'Failed to establish database connection.',
        );
      } finally {
        cache.connectionPromise = null;
      }
    })();

    return cache.connectionPromise;
  };

  const getHealth = async (): Promise<DatabaseHealth> => {
    if (!configured) {
      return { status: 'not_configured', configured: false };
    }

    const readyState = mongoose.connection.readyState;
    if (readyState === mongoose.ConnectionStates.connected) {
      const db = mongoose.connection.db;
      if (!db) {
        return { status: 'degraded', configured: true };
      }

      let pingTimeoutHandle: NodeJS.Timeout | undefined;
      try {
        const pingPromise = db.admin().ping({ maxTimeMS: healthPingTimeoutMs });
        pingPromise.catch(() => undefined);

        await Promise.race([
          pingPromise,
          new Promise<never>((_resolve, reject) => {
            pingTimeoutHandle = setTimeout(() => {
              reject(new Error('Database health ping timed out'));
            }, healthPingTimeoutMs);
            pingTimeoutHandle.unref();
          }),
        ]);

        return { status: 'connected', configured: true };
      } catch {
        return { status: 'degraded', configured: true };
      } finally {
        if (pingTimeoutHandle) {
          clearTimeout(pingTimeoutHandle);
        }
      }
    }

    if (readyState === mongoose.ConnectionStates.connecting) {
      return { status: 'connecting', configured: true };
    }

    return {
      status: cache.lastErrorDegraded ? 'degraded' : 'disconnected',
      configured: true,
    };
  };

  const disconnect = async (): Promise<void> => {
    detachEventListeners();

    if (mongoose.connection.readyState === mongoose.ConnectionStates.disconnected) {
      return;
    }

    let timeoutHandle: NodeJS.Timeout | undefined;
    try {
      const disconnectPromise = mongoose.disconnect();
      disconnectPromise.catch(() => undefined);

      await Promise.race([
        disconnectPromise,
        new Promise<void>((_resolve, reject) => {
          timeoutHandle = setTimeout(() => {
            reject(new Error('Database disconnect timed out'));
          }, disconnectTimeoutMs);
          timeoutHandle.unref();
        }),
      ]);
      cache.lastErrorDegraded = false;
      cache.indexesSyncedUri = null;
    } finally {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
    }
  };

  return {
    connect,
    disconnect,
    getHealth,
    getStatus,
  };
}

export function createDatabaseProbe(
  env: DatabaseEnvConfig,
  logger?: Logger,
  options?: DatabaseManagerOptions,
): DatabaseProbe {
  return createDatabaseManager(env, logger, options);
}

/**
 * Creates any missing core index once per process, after the connection is verified.
 *
 * Why this exists: `autoIndex` is disabled in production (building indexes
 * implicitly on a live cluster is unsafe), and `ensureCoreIndexes()` is only
 * invoked by the bootstrap CLI and the test harness. Without this hook a
 * production deployment would run with **no** indexes at all — including the
 * `unique_single_super_admin_role` partial unique index that is the database-level
 * backstop against two Super Admins being created concurrently, and the TTL
 * indexes that bound `refresh_recoveries` and `rate_limits` growth.
 *
 * Concurrency: the in-flight promise is cached on `globalThis`, so parallel
 * invocations inside one instance perform the work once. Across instances the
 * operation is naturally idempotent — `createIndexes()` never drops anything and
 * MongoDB treats an existing index as a no-op.
 *
 * Failure policy: a failure is logged at `error` level and the cache is left
 * unset so the next request retries. It deliberately does **not** fail the
 * request. An index build that is slow or transiently unavailable would
 * otherwise take the entire application down, and index creation is an
 * operational concern rather than a per-request precondition. The failure is
 * never recorded as success. Operators who need a hard guarantee should run
 * `npm run db:ensure-indexes` as a deploy step, which fails loudly.
 */
async function ensureRuntimeIndexes(uri: string, logger?: Logger): Promise<void> {
  const cache = getMongoCache();
  if (cache.indexesSyncedUri === uri) {
    return;
  }
  if (cache.indexInitPromise) {
    return cache.indexInitPromise;
  }

  cache.indexInitPromise = (async () => {
    try {
      await createCoreIndexes();
      cache.indexesSyncedUri = uri;
    } catch (err) {
      logger?.error(
        {
          modelName: err instanceof IndexInitializationError ? err.modelName : 'unknown',
          errorName: err instanceof Error ? err.name : 'IndexInitializationError',
          errorMessage: sanitizeDatabaseErrorMessage(err),
        },
        'Core index initialization failed; it will be retried on the next request',
      );
    } finally {
      cache.indexInitPromise = null;
    }
  })();

  return cache.indexInitPromise;
}

/**
 * Ensures the warm serverless instance holds a verified connection to the configured
 * MongoDB target before executing database operations.
 */
export async function ensureServerlessDatabaseConnection(
  env: DatabaseEnvConfig,
  logger?: Logger,
): Promise<void> {
  const manager = createDatabaseManager(env, logger);
  await manager.connect();
  if (env.MONGODB_URI) {
    assertVerifiedDatabaseConnection(env);
    await ensureRuntimeIndexes(env.MONGODB_URI, logger);
  }
}
