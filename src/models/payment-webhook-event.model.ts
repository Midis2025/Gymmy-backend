import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import { PAYMENT_PROVIDERS, type PaymentProvider } from './payment.model';

export const WEBHOOK_PROCESSING_STATUSES = [
  'received',
  'processed',
  'ignored',
  'rejected',
  'failed',
] as const;
export type WebhookProcessingStatus = (typeof WEBHOOK_PROCESSING_STATUSES)[number];

export interface IPaymentWebhookEvent {
  _id: Types.ObjectId;
  provider: PaymentProvider;
  /** Provider's per-event id. The unique index is the replay guard. */
  eventId: string;
  eventType: string;
  /** SHA-256 of the raw body. Lets duplicates be proven without storing PII. */
  payloadDigest: string;
  signatureValid: boolean;
  processingStatus: WebhookProcessingStatus;
  processingNote: string | null;
  relatedPaymentId: Types.ObjectId | null;
  relatedSubscriptionId: Types.ObjectId | null;
  relatedUserId: Types.ObjectId | null;
  receivedAt: Date;
  processedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type PaymentWebhookEventDocument = HydratedDocument<IPaymentWebhookEvent>;
export type PaymentWebhookEventModelType = Model<IPaymentWebhookEvent>;

const paymentWebhookEventSchema = new Schema<IPaymentWebhookEvent, PaymentWebhookEventModelType>(
  {
    provider: { type: String, required: true, enum: PAYMENT_PROVIDERS, immutable: true },
    eventId: { type: String, required: true, trim: true, maxlength: 200, immutable: true },
    eventType: { type: String, required: true, trim: true, maxlength: 120 },
    payloadDigest: { type: String, required: true, trim: true, maxlength: 64 },
    signatureValid: { type: Boolean, required: true },
    processingStatus: {
      type: String,
      required: true,
      enum: WEBHOOK_PROCESSING_STATUSES,
      default: 'received',
    },
    processingNote: { type: String, default: null, trim: true, maxlength: 300 },
    relatedPaymentId: { type: Schema.Types.ObjectId, ref: 'Payment', default: null },
    relatedSubscriptionId: { type: Schema.Types.ObjectId, ref: 'Subscription', default: null },
    relatedUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    receivedAt: { type: Date, required: true, default: () => new Date() },
    processedAt: { type: Date, default: null },
  },
  { collection: 'payment_webhook_events', timestamps: true, strict: 'throw' },
);

/**
 * Deliberately **not** a TTL index: webhook events are the audit trail behind
 * every financial state change and must remain available for reconciliation
 * and Indian financial record-retention obligations.
 */
paymentWebhookEventSchema.index(
  { provider: 1, eventId: 1 },
  { unique: true, name: 'unique_provider_webhook_event_id' },
);
paymentWebhookEventSchema.index({ eventType: 1, receivedAt: -1 });
paymentWebhookEventSchema.index({ processingStatus: 1, receivedAt: -1 });

export const PaymentWebhookEventModel =
  (mongoose.models.PaymentWebhookEvent as PaymentWebhookEventModelType | undefined) ??
  mongoose.model<IPaymentWebhookEvent, PaymentWebhookEventModelType>(
    'PaymentWebhookEvent',
    paymentWebhookEventSchema,
  );

export { paymentWebhookEventSchema };
