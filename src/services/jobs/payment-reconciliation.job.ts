import type { Types } from 'mongoose';
import { PaymentModel } from '@/models/payment.model';
import { EMPTY_OUTCOME, type JobContext, type JobOutcome } from './types';

/** How long an unsettled order is left alone before it is looked at. */
export const RECONCILIATION_GRACE_HOURS = 24;

/**
 * Reconciles unsettled payment orders.
 *
 * The rule this job obeys is that **the provider decides whether money moved**.
 * It therefore never marks a payment captured, and it never marks one failed
 * on a guess. It does exactly two things:
 *
 * 1. An order older than the grace period that has **no provider order id at
 *    all** is closed as failed. Such a row exists only in this database: the
 *    provider was never told about it, so no money can have been taken against
 *    it, and leaving it `created` forever makes every pending figure wrong.
 *
 * 2. Everything else that looks unsettled is *reported*, not touched. An order
 *    the provider does know about may have been paid while a webhook was lost,
 *    and only the provider can say. With no credentials configured there is
 *    nobody to ask, so the job names the records and stops.
 *
 * Nothing is deleted. A payment row is a financial record and stays.
 */
export async function runPaymentReconciliation(ctx: JobContext): Promise<JobOutcome> {
  const notes: string[] = [];
  const cutoff = new Date(ctx.now.getTime() - RECONCILIATION_GRACE_HOURS * 3_600_000);

  const stale = await PaymentModel.find({
    status: { $in: ['created', 'authorized'] },
    createdAt: { $lt: cutoff },
  })
    .select({ _id: 1, status: 1, providerOrderId: 1, providerPaymentId: 1 })
    .limit(ctx.batchLimit)
    .lean<
      {
        _id: Types.ObjectId;
        status: 'created' | 'authorized';
        providerOrderId: string | null;
        providerPaymentId: string | null;
      }[]
    >();

  let changed = 0;
  let needsProvider = 0;

  for (const row of stale) {
    const providerNeverSawIt =
      row.status === 'created' && row.providerOrderId === null && row.providerPaymentId === null;

    if (!providerNeverSawIt) {
      needsProvider += 1;
      continue;
    }

    const result = await PaymentModel.updateOne(
      { _id: row._id, status: 'created' },
      {
        $set: {
          status: 'failed',
          failureCode: 'ABANDONED_BEFORE_PROVIDER_ORDER',
          failureSource: 'reconciliation_job',
        },
      },
    );
    if (result.modifiedCount === 1) changed += 1;
    else needsProvider += 1;
  }

  if (needsProvider > 0) {
    notes.push(`AWAITING_PROVIDER_CONFIRMATION:${String(needsProvider)}`);
  }
  if (!ctx.env.RAZORPAY_KEY_ID?.trim()) {
    notes.push('PROVIDER_NOT_CONFIGURED');
  }
  if (stale.length === ctx.batchLimit) {
    notes.push(`BATCH_LIMIT_REACHED:${String(ctx.batchLimit)}`);
  }

  return {
    ...EMPTY_OUTCOME,
    examined: stale.length,
    changed,
    skipped: needsProvider,
    notes,
  };
}
