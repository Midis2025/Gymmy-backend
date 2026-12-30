import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import { applyTestDataFields, type ITestDataMarker } from '@/lib/testdata/marker';
import {
  BILLING_CURRENCY,
  MEMBERSHIP_PLAN_CODES,
  type BillingCurrency,
  type MembershipPlanCode,
} from './membership-plan.model';

/**
 * Authoritative lifecycle of a membership.
 *
 * `pending` means a checkout was started but no verified payment has arrived;
 * it grants nothing. Only `trialing` and `active` confer entitlement, and only
 * a verified provider event (or an internal cardless trial) may move a record
 * into them.
 */
export const SUBSCRIPTION_STATUSES = [
  'pending',
  'trialing',
  'active',
  'past_due',
  'cancelled',
  'expired',
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export const SUBSCRIPTION_KINDS = ['trial_internal', 'paid_order'] as const;
export type SubscriptionKind = (typeof SUBSCRIPTION_KINDS)[number];

export interface ISubscription extends ITestDataMarker {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  planId: Types.ObjectId | null;
  /** Purchase-time snapshot. A later plan price change never rewrites history. */
  planCodeSnapshot: MembershipPlanCode | null;
  planNameSnapshot: string | null;
  amountPaiseSnapshot: number | null;
  currencySnapshot: BillingCurrency;
  intervalMonthsSnapshot: number | null;
  kind: SubscriptionKind;
  status: SubscriptionStatus;
  trialStartedAt: Date | null;
  trialEndsAt: Date | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  activatedAt: Date | null;
  cancelAtPeriodEnd: boolean;
  cancelledAt: Date | null;
  cancellationReason: string | null;
  expiredAt: Date | null;
  razorpaySubscriptionId: string | null;
  latestPaymentId: Types.ObjectId | null;
  /** Set only when a renewal reminder was actually accepted for delivery. */
  renewalReminderSentAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type SubscriptionDocument = HydratedDocument<ISubscription>;
export type SubscriptionModelType = Model<ISubscription>;

const subscriptionSchema = new Schema<ISubscription, SubscriptionModelType>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    planId: { type: Schema.Types.ObjectId, ref: 'MembershipPlan', default: null },
    planCodeSnapshot: { type: String, enum: [...MEMBERSHIP_PLAN_CODES, null], default: null },
    planNameSnapshot: { type: String, default: null, trim: true, maxlength: 120 },
    amountPaiseSnapshot: { type: Number, default: null, min: 0, max: 100_000_000 },
    currencySnapshot: {
      type: String,
      required: true,
      enum: [BILLING_CURRENCY],
      default: BILLING_CURRENCY,
    },
    intervalMonthsSnapshot: { type: Number, default: null, min: 0, max: 36 },
    kind: { type: String, required: true, enum: SUBSCRIPTION_KINDS },
    status: { type: String, required: true, enum: SUBSCRIPTION_STATUSES, default: 'pending' },
    trialStartedAt: { type: Date, default: null },
    trialEndsAt: { type: Date, default: null },
    currentPeriodStart: { type: Date, default: null },
    currentPeriodEnd: { type: Date, default: null },
    activatedAt: { type: Date, default: null },
    cancelAtPeriodEnd: { type: Boolean, required: true, default: false },
    cancelledAt: { type: Date, default: null },
    cancellationReason: { type: String, default: null, trim: true, maxlength: 300 },
    expiredAt: { type: Date, default: null },
    razorpaySubscriptionId: { type: String, default: null, trim: true, maxlength: 128 },
    renewalReminderSentAt: { type: Date, default: null },
    latestPaymentId: { type: Schema.Types.ObjectId, ref: 'Payment', default: null },
  },
  { collection: 'subscriptions', timestamps: true, strict: 'throw' },
);

/**
 * A member may hold at most one entitlement-conferring subscription at a time.
 * The partial filter covers exactly the statuses that grant access, so a
 * cancelled or expired history row never blocks a new purchase, while a
 * concurrent double-activation is rejected by the database itself.
 */

// Synthetic-data marker: server-written, immutable, never accepted from a request.
applyTestDataFields(subscriptionSchema);

subscriptionSchema.index(
  { userId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: ['trialing', 'active', 'past_due'] } },
    name: 'unique_active_subscription_per_user',
  },
);
subscriptionSchema.index({ userId: 1, createdAt: -1 });
subscriptionSchema.index({ status: 1, currentPeriodEnd: 1 });

// The renewal-reminder job reads only subscriptions it has not yet reminded, so
// a run that repeats costs one index seek rather than a collection scan.
subscriptionSchema.index(
  { currentPeriodEnd: 1 },
  {
    name: 'pending_renewal_reminders',
    partialFilterExpression: { renewalReminderSentAt: null, status: 'active' },
  },
);
subscriptionSchema.index(
  { razorpaySubscriptionId: 1 },
  {
    unique: true,
    partialFilterExpression: { razorpaySubscriptionId: { $type: 'string' } },
    name: 'unique_razorpay_subscription_id',
  },
);

export const SubscriptionModel =
  (mongoose.models.Subscription as SubscriptionModelType | undefined) ??
  mongoose.model<ISubscription, SubscriptionModelType>('Subscription', subscriptionSchema);

export { subscriptionSchema };
