import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import { applyTestDataFields, type ITestDataMarker } from '@/lib/testdata/marker';
import { BILLING_CURRENCY, type BillingCurrency } from './membership-plan.model';

/**
 * Refund lifecycle.
 *
 * The split between `requested` and `processing` is deliberate. An
 * administrator can only ever move a request to `requested`: that records an
 * intent and nothing more, and it moves no money. Reaching `succeeded`
 * requires a provider response, so no administrative action can mark a refund
 * as paid out, just as no administrative action can mark a payment captured.
 *
 * `failed` and `cancelled` are terminal-but-retryable: the unique index below
 * only guards *open* requests, so a failed attempt can be re-requested while a
 * live one cannot be duplicated.
 */
export const REFUND_REQUEST_STATUSES = [
  'requested',
  'processing',
  'succeeded',
  'failed',
  'cancelled',
] as const;
export type RefundRequestStatus = (typeof REFUND_REQUEST_STATUSES)[number];

/** Statuses that represent an in-flight request no duplicate may join. */
export const OPEN_REFUND_STATUSES = ['requested', 'processing'] as const;

export const REFUND_REASONS = [
  'duplicate_payment',
  'service_not_delivered',
  'member_request',
  'billing_error',
  'goodwill',
  'other',
] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];

export interface IRefundRequest extends ITestDataMarker {
  _id: Types.ObjectId;
  paymentId: Types.ObjectId;
  userId: Types.ObjectId;
  subscriptionId: Types.ObjectId | null;
  /** Integer paise. Validated at request time against the payment's remaining refundable amount. */
  amountPaise: number;
  currency: BillingCurrency;
  reason: RefundReason;
  note: string | null;
  status: RefundRequestStatus;
  /** The Super Admin who asked for the refund. Never the member. */
  requestedByUserId: Types.ObjectId;
  requestedByNameSnapshot: string;
  /** Caller-supplied, unique per payment: the duplicate-request guard. */
  idempotencyKey: string;
  providerRefundId: string | null;
  /** Set only from a provider response, never from an administrative edit. */
  providerConfirmedAt: Date | null;
  failureCode: string | null;
  processedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type RefundRequestDocument = HydratedDocument<IRefundRequest>;
export type RefundRequestModelType = Model<IRefundRequest>;

const refundRequestSchema = new Schema<IRefundRequest, RefundRequestModelType>(
  {
    paymentId: { type: Schema.Types.ObjectId, ref: 'Payment', required: true, immutable: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    subscriptionId: { type: Schema.Types.ObjectId, ref: 'Subscription', default: null },
    amountPaise: {
      type: Number,
      required: true,
      immutable: true,
      min: [1, 'amountPaise must be at least 1'],
      max: 100_000_000,
      validate: {
        validator: Number.isInteger,
        message: 'amountPaise must be an integer number of paise',
      },
    },
    currency: { type: String, required: true, enum: [BILLING_CURRENCY], default: BILLING_CURRENCY },
    reason: { type: String, required: true, enum: REFUND_REASONS },
    note: { type: String, default: null, trim: true, maxlength: 500 },
    status: { type: String, required: true, enum: REFUND_REQUEST_STATUSES, default: 'requested' },
    requestedByUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
    requestedByNameSnapshot: { type: String, required: true, trim: true, maxlength: 120 },
    idempotencyKey: { type: String, required: true, trim: true, maxlength: 128, immutable: true },
    providerRefundId: { type: String, default: null, trim: true, maxlength: 128 },
    providerConfirmedAt: { type: Date, default: null },
    failureCode: { type: String, default: null, trim: true, maxlength: 80 },
    processedAt: { type: Date, default: null },
  },
  { collection: 'refund_requests', timestamps: true, strict: 'throw' },
);

// Synthetic-data marker: server-written, immutable, never accepted from a request.
applyTestDataFields(refundRequestSchema);

/**
 * Duplicate-request guard.
 *
 * Scoped to the payment rather than the user so two different payments may
 * legitimately carry the same caller key, while the same key on one payment
 * cannot create a second request.
 */
refundRequestSchema.index(
  { paymentId: 1, idempotencyKey: 1 },
  { unique: true, name: 'unique_refund_idempotency_key' },
);

/**
 * At most one *open* refund request per payment.
 *
 * This is the concurrency backstop: two administrators pressing refund at the
 * same moment race to insert, and MongoDB lets exactly one win. A request that
 * failed or was cancelled leaves the partial filter, so a legitimate retry is
 * still possible.
 */
refundRequestSchema.index(
  { paymentId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: { $in: [...OPEN_REFUND_STATUSES] } },
    name: 'unique_open_refund_per_payment',
  },
);

refundRequestSchema.index(
  { providerRefundId: 1 },
  {
    unique: true,
    partialFilterExpression: { providerRefundId: { $type: 'string' } },
    name: 'unique_provider_refund_id',
  },
);
refundRequestSchema.index({ status: 1, createdAt: -1 });
refundRequestSchema.index({ userId: 1, createdAt: -1 });

export const RefundRequestModel =
  (mongoose.models.RefundRequest as RefundRequestModelType | undefined) ??
  mongoose.model<IRefundRequest, RefundRequestModelType>('RefundRequest', refundRequestSchema);

export { refundRequestSchema };
