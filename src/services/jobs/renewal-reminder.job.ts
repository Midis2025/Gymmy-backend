import type { Types } from 'mongoose';
import { SubscriptionModel } from '@/models/subscription.model';
import { EMPTY_OUTCOME, type JobContext, type JobOutcome } from './types';

/** How far ahead of the period end a member is reminded. */
export const RENEWAL_REMINDER_LEAD_DAYS = 7;

export interface RenewalReminderResult {
  delivered: boolean;
  reason: string | null;
}

/**
 * The channel a renewal reminder goes out on.
 *
 * Deliberately an abstraction with no default that sends anything. Whether a
 * renewal reminder is transactional or marketing, what it may say, and whether
 * members have consented to receive it are open business decisions, and no
 * verified sending domain exists yet. Until one is supplied, the job finds the
 * due renewals and reports them; it does not pretend to have told anybody.
 */
export interface RenewalNotifier {
  readonly isConfigured: boolean;
  notify(input: {
    subscriptionId: Types.ObjectId;
    userId: Types.ObjectId;
    periodEnd: Date;
  }): Promise<RenewalReminderResult>;
}

export class UnconfiguredRenewalNotifier implements RenewalNotifier {
  readonly isConfigured = false;

  async notify(): Promise<RenewalReminderResult> {
    return { delivered: false, reason: 'RENEWAL_CHANNEL_NOT_APPROVED' };
  }
}

/**
 * Reminds members whose period ends soon, once each.
 *
 * `renewalReminderSentAt` is stamped only when the notifier actually accepted
 * the message. A reminder that was not sent leaves the field null, so the next
 * run tries again rather than recording a delivery that never happened.
 */
export async function runRenewalReminder(
  ctx: JobContext,
  notifier: RenewalNotifier,
): Promise<JobOutcome> {
  const notes: string[] = [];
  let changed = 0;
  let skipped = 0;

  const horizon = new Date(ctx.now.getTime() + RENEWAL_REMINDER_LEAD_DAYS * 86_400_000);

  const due = await SubscriptionModel.find({
    status: 'active',
    renewalReminderSentAt: null,
    currentPeriodEnd: { $gt: ctx.now, $lte: horizon },
  })
    .select({ _id: 1, userId: 1, currentPeriodEnd: 1 })
    .limit(ctx.batchLimit)
    .lean<{ _id: Types.ObjectId; userId: Types.ObjectId; currentPeriodEnd: Date }[]>();

  if (!notifier.isConfigured) {
    if (due.length > 0) notes.push('RENEWAL_CHANNEL_NOT_CONFIGURED');
    return { ...EMPTY_OUTCOME, examined: due.length, skipped: due.length, notes };
  }

  for (const row of due) {
    const result = await notifier.notify({
      subscriptionId: row._id,
      userId: row.userId,
      periodEnd: row.currentPeriodEnd,
    });

    if (!result.delivered) {
      skipped += 1;
      if (result.reason && !notes.includes(result.reason)) notes.push(result.reason);
      continue;
    }

    // Claimed conditionally, so two runs overlapping send one reminder.
    const claim = await SubscriptionModel.updateOne(
      { _id: row._id, renewalReminderSentAt: null },
      { $set: { renewalReminderSentAt: ctx.now } },
    );
    if (claim.modifiedCount === 1) changed += 1;
    else skipped += 1;
  }

  if (due.length === ctx.batchLimit) {
    notes.push(`BATCH_LIMIT_REACHED:${String(ctx.batchLimit)}`);
  }

  return { ...EMPTY_OUTCOME, examined: due.length, changed, skipped, notes };
}
