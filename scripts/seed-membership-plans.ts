/**
 * Idempotent membership-plan seed.
 *
 * Prices come from the Phase 5.2 baseline-locked product decisions
 * (docs/reports/GYMMY_PHASE_5_2_OPEN_DECISIONS_AND_VERIFICATION.md §1):
 * ₹399/month, ₹999/quarter, ₹3,999/year, 7-day free trial. They are stored as
 * integer paise, never as rupee floats.
 *
 * Re-running updates presentation fields but never rewrites a plan's `_id`, so
 * purchase-time snapshots on existing subscriptions and payments stay valid.
 * The script refuses to run against a database it cannot verify as the
 * configured target.
 */
import mongoose from 'mongoose';
import { loadEnv } from '../src/lib/config/env';
import { createBootstrapLogger } from '../src/lib/config/logger';
import {
  assertVerifiedDatabaseConnection,
  extractExplicitDatabaseName,
} from '../src/lib/db/database';
import { MembershipPlanModel } from '../src/models/membership-plan.model';

const PLANS = [
  {
    code: 'monthly' as const,
    name: 'Monthly',
    description: 'Full access to every programme and nutrition guide, billed monthly.',
    amountPaise: 39_900,
    intervalMonths: 1,
    trialDays: 7,
    features: ['All training programmes', 'All nutrition guides', 'Progress tracking'],
    sortOrder: 1,
  },
  {
    code: 'quarterly' as const,
    name: 'Quarterly',
    description: 'Three months of full access at a reduced monthly rate.',
    amountPaise: 99_900,
    intervalMonths: 3,
    trialDays: 7,
    features: ['Everything in Monthly', 'Lower effective monthly price'],
    sortOrder: 2,
  },
  {
    code: 'annual' as const,
    name: 'Annual',
    description: 'Twelve months of full access at the lowest monthly rate.',
    amountPaise: 399_900,
    intervalMonths: 12,
    trialDays: 7,
    features: ['Everything in Quarterly', 'Best value', 'Priority support'],
    sortOrder: 3,
  },
];

async function main(): Promise<void> {
  const env = loadEnv();
  const logger = createBootstrapLogger();

  if (!env.MONGODB_URI) {
    console.error('FAIL - MONGODB_URI is not configured.');
    process.exit(1);
  }

  const dbName = extractExplicitDatabaseName(env.MONGODB_URI);
  await mongoose.connect(env.MONGODB_URI, { dbName, autoIndex: false });
  assertVerifiedDatabaseConnection(env);
  console.log(`Connected to database: ${dbName}`);

  for (const plan of PLANS) {
    const result = await MembershipPlanModel.updateOne(
      { code: plan.code },
      {
        $set: {
          name: plan.name,
          description: plan.description,
          amountPaise: plan.amountPaise,
          currency: 'INR',
          intervalMonths: plan.intervalMonths,
          trialDays: plan.trialDays,
          features: plan.features,
          status: 'active',
          sortOrder: plan.sortOrder,
        },
        $setOnInsert: { code: plan.code, razorpayPlanId: null },
      },
      { upsert: true, runValidators: true },
    );
    const action = result.upsertedCount > 0 ? 'created' : 'updated';
    console.log(
      `  ${plan.code.padEnd(10)} ${action.padEnd(8)} ${plan.amountPaise} paise / ${plan.intervalMonths} month(s)`,
    );
  }

  const total = await MembershipPlanModel.countDocuments({ status: 'active' });
  console.log(`PASS - ${total} active membership plan(s) present.`);
  logger.info({ activePlans: total }, 'Membership plan seed complete');
  await mongoose.disconnect();
}

main().catch(async (err: unknown) => {
  console.error(`FAIL - ${err instanceof Error ? err.message : 'Unknown error'}`);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
