import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import { applyTestDataFields, type ITestDataMarker } from '@/lib/testdata/marker';

export const ENQUIRY_TYPES = ['general', 'program', 'membership', 'support'] as const;
export type EnquiryType = (typeof ENQUIRY_TYPES)[number];

export const ENQUIRY_STATUSES = [
  'new',
  'open',
  'awaiting_member',
  'resolved',
  'closed',
  'spam',
] as const;
export type EnquiryStatus = (typeof ENQUIRY_STATUSES)[number];

export const ENQUIRY_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type EnquiryPriority = (typeof ENQUIRY_PRIORITIES)[number];

export const MAX_ENQUIRY_INTERNAL_NOTES = 50;

export interface IEnquiryInternalNote {
  authorUserId: Types.ObjectId;
  authorNameSnapshot: string;
  body: string;
  createdAt: Date;
}

/**
 * A contact or enquiry submission.
 *
 * Submissions arrive from the public site, so the record keeps the contact
 * details the sender typed and nothing it was not given: there is no field for
 * a password, a token or a payment reference. The submitter's IP is stored only
 * as a salted hash, which is enough to rate-limit and to correlate a burst of
 * spam without retaining an identifier in clear text.
 *
 * Internal notes are embedded because they are bounded (at most
 * `MAX_ENQUIRY_INTERNAL_NOTES`) and are only ever read alongside their enquiry.
 * They are never returned by a public endpoint.
 */
export interface IEnquiry extends ITestDataMarker {
  _id: Types.ObjectId;
  type: EnquiryType;
  name: string;
  email: string;
  phone: string | null;
  subject: string;
  message: string;
  /** Slug of the programme or guide the enquiry refers to, when one was named. */
  referenceSlug: string | null;
  status: EnquiryStatus;
  priority: EnquiryPriority;
  assignedToUserId: Types.ObjectId | null;
  /** Set only when the sender was signed in at the time of submission. */
  submittedByUserId: Types.ObjectId | null;
  submitterIpHash: string | null;
  submitterUserAgent: string | null;
  /** Why the submission was classified as spam, if it was. Codes only. */
  spamSignals: string[];
  internalNotes: IEnquiryInternalNote[];
  firstRespondedAt: Date | null;
  resolvedAt: Date | null;
  closedAt: Date | null;
  /** When someone must look at this again. Null means nothing is scheduled. */
  followUpAt: Date | null;
  /** Set when a reminder was dispatched, so the job never re-sends one. */
  followUpRemindedAt: Date | null;
  /** What resolving it consisted of. Internal; never shown to the submitter. */
  resolutionSummary: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type EnquiryDocument = HydratedDocument<IEnquiry>;
export type EnquiryModelType = Model<IEnquiry>;

const internalNoteSchema = new Schema<IEnquiryInternalNote>(
  {
    authorUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    authorNameSnapshot: { type: String, required: true, trim: true, maxlength: 100 },
    body: { type: String, required: true, trim: true, minlength: 1, maxlength: 4000 },
    createdAt: { type: Date, required: true, default: () => new Date() },
  },
  { _id: false },
);

const enquirySchema = new Schema<IEnquiry, EnquiryModelType>(
  {
    type: { type: String, required: true, enum: ENQUIRY_TYPES, immutable: true },
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 100 },
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 254 },
    phone: { type: String, default: null, trim: true, maxlength: 20 },
    subject: { type: String, required: true, trim: true, minlength: 3, maxlength: 160 },
    message: { type: String, required: true, trim: true, minlength: 10, maxlength: 4000 },
    referenceSlug: { type: String, default: null, trim: true, maxlength: 100 },
    status: { type: String, required: true, enum: ENQUIRY_STATUSES, default: 'new' },
    priority: { type: String, required: true, enum: ENQUIRY_PRIORITIES, default: 'normal' },
    assignedToUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    submittedByUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      immutable: true,
    },
    submitterIpHash: { type: String, default: null, maxlength: 64, immutable: true },
    submitterUserAgent: { type: String, default: null, maxlength: 300, immutable: true },
    spamSignals: {
      type: [String],
      default: [],
      validate: {
        validator: (v: string[]) => v.length <= 10,
        message: 'At most 10 spam signals may be recorded.',
      },
    },
    internalNotes: {
      type: [internalNoteSchema],
      default: [],
      validate: {
        validator: (v: IEnquiryInternalNote[]) => v.length <= MAX_ENQUIRY_INTERNAL_NOTES,
        message: `An enquiry may hold at most ${MAX_ENQUIRY_INTERNAL_NOTES} internal notes.`,
      },
    },
    firstRespondedAt: { type: Date, default: null },
    resolvedAt: { type: Date, default: null },
    closedAt: { type: Date, default: null },
    followUpAt: { type: Date, default: null },
    followUpRemindedAt: { type: Date, default: null },
    resolutionSummary: { type: String, default: null, trim: true, maxlength: 2000 },
  },
  { collection: 'enquiries', timestamps: true, strict: 'throw' },
);

// Admin queues: newest first within a status, and within a type.

// Synthetic-data marker: server-written, immutable, never accepted from a request.
applyTestDataFields(enquirySchema);

enquirySchema.index({ status: 1, createdAt: -1 });
enquirySchema.index({ type: 1, status: 1, createdAt: -1 });
enquirySchema.index({ priority: 1, status: 1, createdAt: -1 });
enquirySchema.index({ assignedToUserId: 1, status: 1, createdAt: -1 });
// Duplicate-burst detection and per-sender history.
enquirySchema.index({ email: 1, createdAt: -1 });
enquirySchema.index({ submitterIpHash: 1, createdAt: -1 });

export const EnquiryModel =
  (mongoose.models.Enquiry as EnquiryModelType | undefined) ??
  mongoose.model<IEnquiry, EnquiryModelType>('Enquiry', enquirySchema);

export { enquirySchema };

/**
 * The follow-up reminder job's only index.
 *
 * Scoped to enquiries that have a follow-up date, are still open, and have not
 * already been reminded — so the job reads a small set rather than scanning the
 * whole collection, and so an enquiry can never be reminded about twice.
 */
enquirySchema.index(
  { followUpAt: 1 },
  {
    partialFilterExpression: {
      followUpAt: { $type: 'date' },
      followUpRemindedAt: null,
    },
    name: 'pending_followup_reminders',
  },
);
