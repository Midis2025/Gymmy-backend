import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import { applyTestDataFields, type ITestDataMarker } from '@/lib/testdata/marker';
import {
  BILLING_CURRENCY,
  MEMBERSHIP_PLAN_CODES,
  type BillingCurrency,
  type MembershipPlanCode,
} from './membership-plan.model';

/**
 * Payment lifecycle.
 *
 * `created` means an order exists at the provider and nothing more. Only
 * `captured` is money received, and only a signature-verified provider
 * response or webhook may set it — never a client callback on its own and
 * never an administrative edit.
 */
export const PAYMENT_STATUSES = [
  'created',
  'authorized',
  'captured',
  'failed',
  'refunded',
  'partially_refunded',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const PAYMENT_PROVIDERS = ['razorpay'] as const;
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

export interface IPaymentRefund {
  providerRefundId: string;
  amountPaise: number;
  status: string;
  createdAt: Date;
}

export interface IPayment extends ITestDataMarker {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  subscriptionId: Types.ObjectId | null;
  planId: Types.ObjectId | null;
  planCodeSnapshot: MembershipPlanCode | null;
  planNameSnapshot: string | null;
  /** Integer paise, snapshotted at order creation and never recalculated. */
  amountPaise: number;
  currency: BillingCurrency;
  status: PaymentStatus;
  provider: PaymentProvider;
  providerOrderId: string | null;
  providerPaymentId: string | null;
  /** Timestamp of successful HMAC verification. Null means unverified. */
  signatureVerifiedAt: Date | null;
  verifiedBy: 'checkout_callback' | 'webhook' | null;
  method: string | null;
  /** Provider error *code* only. Never a raw provider payload or card data. */
  failureCode: string | null;
  failureSource: string | null;
  capturedAt: Date | null;
  refundedAmountPaise: number;
  refunds: IPaymentRefund[];
  /** Caller-supplied idempotency key; unique per user. */
  idempotencyKey: string;
  createdAt: Date;
  updatedAt: Date;
}

export type PaymentDocument = HydratedDocument<IPayment>;
export type PaymentModelType = Model<IPayment>;

const paymentRefundSchema = new Schema<IPaymentRefund>(
  {
    providerRefundId: { type: String, required: true, trim: true, maxlength: 128 },
    amountPaise: { type: Number, required: true, min: 0, max: 100_000_000 },
    status: { type: String, required: true, trim: true, maxlength: 40 },
    createdAt: { type: Date, required: true },
  },
  { _id: false },
);

const paymentSchema = new Schema<IPayment, PaymentModelType>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    subscriptionId: { type: Schema.Types.ObjectId, ref: 'Subscription', default: null },
    planId: { type: Schema.Types.ObjectId, ref: 'MembershipPlan', default: null },
    planCodeSnapshot: { type: String, enum: [...MEMBERSHIP_PLAN_CODES, null], default: null },
    planNameSnapshot: { type: String, default: null, trim: true, maxlength: 120 },
    amountPaise: {
      type: Number,
      required: true,
      min: [100, 'amountPaise must be at least 100 (₹1.00)'],
      max: 100_000_000,
      validate: {
        validator: Number.isInteger,
        message: 'amountPaise must be an integer number of paise',
      },
    },
    currency: { type: String, required: true, enum: [BILLING_CURRENCY], default: BILLING_CURRENCY },
    status: { type: String, required: true, enum: PAYMENT_STATUSES, default: 'created' },
    provider: { type: String, required: true, enum: PAYMENT_PROVIDERS, default: 'razorpay' },
    providerOrderId: { type: String, default: null, trim: true, maxlength: 128 },
    providerPaymentId: { type: String, default: null, trim: true, maxlength: 128 },
    signatureVerifiedAt: { type: Date, default: null },
    verifiedBy: { type: String, enum: ['checkout_callback', 'webhook', null], default: null },
    method: { type: String, default: null, trim: true, maxlength: 40 },
    failureCode: { type: String, default: null, trim: true, maxlength: 80 },
    failureSource: { type: String, default: null, trim: true, maxlength: 80 },
    capturedAt: { type: Date, default: null },
    refundedAmountPaise: { type: Number, required: true, min: 0, default: 0 },
    refunds: { type: [paymentRefundSchema], default: [] },
    idempotencyKey: { type: String, required: true, trim: true, maxlength: 128, immutable: true },
  },
  { collection: 'payments', timestamps: true, strict: 'throw' },
);

// Synthetic-data marker: server-written, immutable, never accepted from a request.
applyTestDataFields(paymentSchema);

paymentSchema.index(
  { userId: 1, idempotencyKey: 1 },
  { unique: true, name: 'unique_payment_idempotency_key' },
);
paymentSchema.index(
  { providerOrderId: 1 },
  {
    unique: true,
    partialFilterExpression: { providerOrderId: { $type: 'string' } },
    name: 'unique_provider_order_id',
  },
);
paymentSchema.index(
  { providerPaymentId: 1 },
  {
    unique: true,
    partialFilterExpression: { providerPaymentId: { $type: 'string' } },
    name: 'unique_provider_payment_id',
  },
);
paymentSchema.index({ userId: 1, createdAt: -1 });
paymentSchema.index({ status: 1, createdAt: -1 });

export const PaymentModel =
  (mongoose.models.Payment as PaymentModelType | undefined) ??
  mongoose.model<IPayment, PaymentModelType>('Payment', paymentSchema);

export { paymentSchema };
