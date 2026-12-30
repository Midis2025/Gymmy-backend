import type { Types } from 'mongoose';
import { SubscriptionModel, type SubscriptionStatus } from '@/models/subscription.model';
import { EMPTY_OUTCOME, type JobContext, type JobOutcome } from './types';

/**
 * Expires subscriptions whose paid period or trial has run out.
 *
 * This is a *state* job, not a money job: it writes nothing to payments and
 * deletes nothing. A subscription whose period has ended is already expired in
 * fact; the job records that fact so entitlement checks and reporting agree
 * with reality instead of each deriving it separately.
 *
 * Idempotent by construction: the filter matches only subscriptions that are
 * not yet `expired`, so a second run in the same minute finds nothing. The
 * write is a conditional `updateOne` per record rather than a bulk
 * `updateMany`, so two runs racing each other produce one change and one miss
 * rather than two overlapping writes.
 */
export async function runSubscriptionExpiry(ctx: JobContext): Promise<JobOutcome> {
  const notes: string[] = [];
  let changed = 0;
  let skipped = 0;

  const due = await SubscriptionModel.find({
    $or: [
      { status: { $in: ['active', 'past_due'] }, currentPeriodEnd: { $lt: ctx.now } },
      { status: 'trialing', trialEndsAt: { $lt: ctx.now } },
    ],
  })
    .select({ _id: 1, status: 1, userId: 1 })
    .limit(ctx.batchLimit)
    .lean<{ _id: Types.ObjectId; status: SubscriptionStatus }[]>();

  for (const row of due) {
    const result = await SubscriptionModel.updateOne(
      // The status guard is the concurrency control: whoever gets there first
      // makes the change, and the loser's matchedCount is zero.
      { _id: row._id, status: row.status },
      { $set: { status: 'expired', expiredAt: ctx.now } },
    );
    if (result.modifiedCount === 1) changed += 1;
    else skipped += 1;
  }

  if (due.length === ctx.batchLimit) {
    notes.push(`BATCH_LIMIT_REACHED:${String(ctx.batchLimit)}`);
  }
  if (skipped > 0) {
    notes.push(`CONCURRENT_CHANGE_SKIPPED:${String(skipped)}`);
  }

  return { ...EMPTY_OUTCOME, examined: due.length, changed, skipped, notes };
}
