/**
 * Development-only synthetic data seed.
 *
 * Creates 18 fictional member accounts and their associated records, all
 * marked `isTestData: true` with a fixed batch identifier. Safe to run as
 * often as you like: a member who already exists is left exactly as they are.
 *
 *   npm run db:seed-test-data
 *
 * To remove everything it created, use the Super Admin dashboard at
 * /admin/test-data, which deletes by the server-side marker. There is
 * deliberately no delete flag on this script: destroying data is a reviewed
 * action with an audit trail, not a command-line afterthought.
 *
 * Three refusals guard it:
 *
 * 1. `NODE_ENV` must not be `production`.
 * 2. The connected database name must match the configured one, and must be
 *    one of the approved development names.
 * 3. `--force` is required to run against anything not named `gymmy_dev`.
 *
 * Nothing here sends an email, contacts a payment provider, or creates a
 * Super Admin. Addresses are on the reserved `.test` domain and can never
 * receive mail.
 */
import mongoose from 'mongoose';
import { loadEnv } from '../src/lib/config/env';
import { createBootstrapLogger } from '../src/lib/config/logger';
import {
  assertVerifiedDatabaseConnection,
  extractExplicitDatabaseName,
} from '../src/lib/db/database';
import { TEST_DATA_BATCH_ID } from '../src/lib/testdata/marker';
import { seedTestData, SYNTHETIC_MEMBERS } from '../src/lib/testdata/seed';

/** Database names this seed may write to without `--force`. */
const APPROVED_DEV_DATABASES = ['gymmy_dev'];

async function main(): Promise<void> {
  const env = loadEnv();
  const logger = createBootstrapLogger();
  const force = process.argv.includes('--force');

  if (env.NODE_ENV === 'production') {
    console.error('FAIL - Refusing to seed synthetic data with NODE_ENV=production.');
    process.exit(1);
  }

  if (!env.MONGODB_URI) {
    console.error('FAIL - MONGODB_URI is not configured.');
    process.exit(1);
  }

  const dbName = extractExplicitDatabaseName(env.MONGODB_URI);

  if (!APPROVED_DEV_DATABASES.includes(dbName) && !force) {
    console.error(
      `FAIL - "${dbName}" is not an approved development database (${APPROVED_DEV_DATABASES.join(', ')}). Re-run with --force only if you are certain.`,
    );
    process.exit(1);
  }

  await mongoose.connect(env.MONGODB_URI, { dbName, autoIndex: false });
  // Verifies the connection actually landed on the database the URI named,
  // rather than a default the driver chose.
  assertVerifiedDatabaseConnection(env);
  console.log(`Connected to database: ${dbName}`);
  console.log(`Batch: ${TEST_DATA_BATCH_ID}`);

  const summary = await seedTestData();

  console.log('');
  console.log(`  members created   ${String(summary.members.created)}`);
  console.log(`  members existing  ${String(summary.members.existing)}`);
  console.log(`  of a defined set of ${String(SYNTHETIC_MEMBERS.length)}`);
  console.log('');
  for (const [collection, count] of Object.entries(summary.records)) {
    console.log(`  ${collection.padEnd(18)} ${String(count)}`);
  }
  if (summary.notes.length > 0) {
    console.log('');
    for (const note of summary.notes) console.log(`  NOTE ${note}`);
  }

  const totalRecords = Object.values(summary.records).reduce((a, b) => a + b, 0);
  console.log('');
  console.log(
    `PASS - ${String(summary.members.created)} synthetic member(s) created, ${String(summary.members.existing)} already present, ${String(totalRecords)} associated record(s) written.`,
  );
  console.log('Remove it all from the Super Admin dashboard: /admin/test-data');

  logger.info(
    {
      batchId: summary.batchId,
      created: summary.members.created,
      existing: summary.members.existing,
      totalRecords,
    },
    'Synthetic test-data seed complete',
  );
  await mongoose.disconnect();
}

main().catch(async (err: unknown) => {
  console.error(`FAIL - ${err instanceof Error ? err.message : 'Unknown error'}`);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
