import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';

/**
 * Delivery record for one outbound transactional email.
 *
 * Two things are deliberately *not* here: the rendered body and the recipient's
 * address in the clear. A delivery log is read by administrators who have no
 * business reading a member's mail, and a log that reproduces message bodies
 * becomes a second copy of personal data with none of the access controls of
 * the first. The address is stored as a keyed hash plus a redacted display form
 * (`j***@example.com`), which is enough to answer "did this reach the right
 * person" and to deduplicate, and not enough to harvest.
 */
export const EMAIL_DELIVERY_STATUSES = [
  'queued',
  'sent',
  'failed',
  'suppressed_unconfigured',
] as const;
export type EmailDeliveryStatus = (typeof EMAIL_DELIVERY_STATUSES)[number];

export const EMAIL_DELIVERY_KINDS = [
  'enquiry_acknowledgement',
  'enquiry_admin_notification',
  'enquiry_assignment',
  'enquiry_followup_reminder',
  'enquiry_resolution',
] as const;
export type EmailDeliveryKind = (typeof EMAIL_DELIVERY_KINDS)[number];

export interface IEmailDelivery {
  _id: Types.ObjectId;
  kind: EmailDeliveryKind;
  /** Deduplication key. Unique, so a retry can never send twice. */
  idempotencyKey: string;
  /** HMAC of the recipient address. Never the address itself. */
  recipientHash: string;
  /** Partially masked address, safe to show an administrator. */
  recipientRedacted: string;
  subject: string;
  status: EmailDeliveryStatus;
  attempts: number;
  /** Provider message id on success; null otherwise. */
  providerMessageId: string | null;
  /** Error *class*, never a raw provider payload. */
  failureCode: string | null;
  relatedEnquiryId: Types.ObjectId | null;
  sentAt: Date | null;
  lastAttemptAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type EmailDeliveryDocument = HydratedDocument<IEmailDelivery>;
export type EmailDeliveryModelType = Model<IEmailDelivery>;

const emailDeliverySchema = new Schema<IEmailDelivery, EmailDeliveryModelType>(
  {
    kind: { type: String, required: true, enum: EMAIL_DELIVERY_KINDS, immutable: true },
    idempotencyKey: { type: String, required: true, trim: true, maxlength: 160, immutable: true },
    recipientHash: { type: String, required: true, trim: true, maxlength: 64, immutable: true },
    recipientRedacted: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
      immutable: true,
    },
    subject: { type: String, required: true, trim: true, maxlength: 200 },
    status: { type: String, required: true, enum: EMAIL_DELIVERY_STATUSES, default: 'queued' },
    attempts: { type: Number, required: true, min: 0, max: 20, default: 0 },
    providerMessageId: { type: String, default: null, trim: true, maxlength: 128 },
    failureCode: { type: String, default: null, trim: true, maxlength: 120 },
    relatedEnquiryId: { type: Schema.Types.ObjectId, ref: 'Enquiry', default: null },
    sentAt: { type: Date, default: null },
    lastAttemptAt: { type: Date, default: null },
  },
  { collection: 'email_deliveries', timestamps: true, strict: 'throw' },
);

/** The idempotency guard: one record per logical message, forever. */
emailDeliverySchema.index(
  { idempotencyKey: 1 },
  { unique: true, name: 'unique_email_idempotency_key' },
);
emailDeliverySchema.index({ status: 1, createdAt: -1 });
emailDeliverySchema.index({ kind: 1, createdAt: -1 });
emailDeliverySchema.index({ relatedEnquiryId: 1, createdAt: -1 });

export const EmailDeliveryModel =
  (mongoose.models.EmailDelivery as EmailDeliveryModelType | undefined) ??
  mongoose.model<IEmailDelivery, EmailDeliveryModelType>('EmailDelivery', emailDeliverySchema);

export { emailDeliverySchema };
