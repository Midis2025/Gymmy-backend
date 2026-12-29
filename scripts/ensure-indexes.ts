/**
 * Deploy-time index initialization.
 *
 * The serverless request path calls `createCoreIndexes()` best-effort on cold
 * start (see `ensureRuntimeIndexes` in `src/lib/db/database.ts`): it logs and
 * retries rather than failing requests, because an index build that is slow or
 * transiently unavailable must not take the application down.
 *
 * This script is the hard-guarantee counterpart. Run it as a deploy step when
 * you need index creation to be verified before traffic arrives — it exits
 * non-zero on any failure, so a pipeline stops.
 *
 *   npm run db:ensure-indexes
 *
 * It is additive only: `createCoreIndexes()` never drops an index and never
 * touches documents, so it is safe against a database holding live data.
 */

import mongoose from 'mongoose';
import { loadEnv } from '../src/lib/config/env';
import { createLogger } from '../src/lib/config/logger';
import { createCoreIndexes, registeredModels } from '../src/lib/config/models';
import {
  assertVerifiedDatabaseConnection,
  extractExplicitDatabaseName,
} from '../src/lib/db/database';

async function main(): Promise<void> {
  const env = loadEnv();
  const logger = createLogger(env);

  if (!env.MONGODB_URI) {
    console.error('[ensure-indexes] MONGODB_URI is not configured.');
    process.exitCode = 1;
    return;
  }

  // Report the target database by name only — never the connection string.
  const dbName = extractExplicitDatabaseName(env.MONGODB_URI);
  console.log(`[ensure-indexes] Target database: ${dbName}`);

  await mongoose.connect(env.MONGODB_URI, {
    serverSelectionTimeoutMS: env.MONGODB_SERVER_SELECTION_TIMEOUT_MS,
    connectTimeoutMS: env.MONGODB_CONNECT_TIMEOUT_MS,
    autoIndex: false,
  });

  try {
    assertVerifiedDatabaseConnection(env);
    await createCoreIndexes();

    for (const [name, model] of Object.entries(registeredModels)) {
      const indexes: unknown[] = await model.listIndexes();
      console.log(
        `[ensure-indexes] ${name.padEnd(16)} ${String(indexes.length).padStart(2)} index(es)`,
      );
    }

    console.log('[ensure-indexes] All core indexes are present.');
  } catch (err) {
    logger.error(
      { errorName: err instanceof Error ? err.name : 'Error' },
      'Index initialization failed',
    );
    console.error(
      `[ensure-indexes] FAILED: ${err instanceof Error ? err.message : 'unknown error'}`,
    );
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(`[ensure-indexes] FAILED: ${err instanceof Error ? err.message : 'unknown error'}`);
  process.exitCode = 1;
});
