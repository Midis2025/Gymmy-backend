import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import { applyTestDataFields, type ITestDataMarker } from '@/lib/testdata/marker';

export const ADMIN_NOTE_CATEGORIES = [
  'general',
  'support',
  'billing',
  'compliance',
  'retention',
] as const;
export type AdminNoteCategory = (typeof ADMIN_NOTE_CATEGORIES)[number];

export const ADMIN_NOTE_STATUSES = ['active', 'archived'] as const;
export type AdminNoteStatus = (typeof ADMIN_NOTE_STATUSES)[number];

/**
 * Internal administrative notes about a member.
 *
 * These are never exposed on any member-facing endpoint. The author is
 * snapshotted by name as well as by id so an archived note still reads
 * correctly after the author's own account changes, and notes are archived
 * rather than deleted so the audit trail cannot be erased.
 */
export interface IAdminNote extends ITestDataMarker {
  _id: Types.ObjectId;
  memberId: Types.ObjectId;
  authorUserId: Types.ObjectId;
  authorNameSnapshot: string;
  authorRoleSnapshot: string;
  category: AdminNoteCategory;
  body: string;
  status: AdminNoteStatus;
  archivedAt: Date | null;
  archivedByUserId: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

export type AdminNoteDocument = HydratedDocument<IAdminNote>;
export type AdminNoteModelType = Model<IAdminNote>;

const adminNoteSchema = new Schema<IAdminNote, AdminNoteModelType>(
  {
    memberId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    authorUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    authorNameSnapshot: { type: String, required: true, trim: true, maxlength: 100 },
    authorRoleSnapshot: { type: String, required: true, trim: true, maxlength: 20 },
    category: { type: String, required: true, enum: ADMIN_NOTE_CATEGORIES, default: 'general' },
    body: { type: String, required: true, trim: true, minlength: 1, maxlength: 4000 },
    status: { type: String, required: true, enum: ADMIN_NOTE_STATUSES, default: 'active' },
    archivedAt: { type: Date, default: null },
    archivedByUserId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { collection: 'admin_notes', timestamps: true, strict: 'throw' },
);

// Synthetic-data marker: server-written, immutable, never accepted from a request.
applyTestDataFields(adminNoteSchema);

adminNoteSchema.index({ memberId: 1, status: 1, createdAt: -1 });
adminNoteSchema.index({ authorUserId: 1, createdAt: -1 });

export const AdminNoteModel =
  (mongoose.models.AdminNote as AdminNoteModelType | undefined) ??
  mongoose.model<IAdminNote, AdminNoteModelType>('AdminNote', adminNoteSchema);

export { adminNoteSchema };
