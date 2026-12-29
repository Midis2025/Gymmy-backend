import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import { normalizeEmail } from './user.model';

export const INVITATION_STATUSES = ['pending', 'accepting', 'accepted', 'revoked'] as const;
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];

export interface IAdminInvitation {
  _id: Types.ObjectId;
  name: string;
  email: string;
  role: 'admin';
  tokenHash: string;
  status: InvitationStatus;
  invitedByUserId: Types.ObjectId;
  acceptedUserId: Types.ObjectId | null;
  expiresAt: Date;
  acceptedAt: Date | null;
  lastSentAt: Date;
  resendCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export type AdminInvitationDocument = HydratedDocument<IAdminInvitation>;
export type AdminInvitationModelType = Model<IAdminInvitation>;

function stripSensitiveInvitationFields(
  _doc: unknown,
  ret: Record<string, unknown>,
): Record<string, unknown> {
  delete ret.tokenHash;
  delete ret.__v;
  return ret;
}

const adminInvitationSchema = new Schema<IAdminInvitation, AdminInvitationModelType>(
  {
    name: {
      type: String,
      required: [true, 'Invitee name is required'],
      trim: true,
      minlength: [2, 'Name must be at least 2 characters'],
      maxlength: [100, 'Name must not exceed 100 characters'],
    },
    email: {
      type: String,
      required: [true, 'Invitee email is required'],
      trim: true,
      lowercase: true,
      maxlength: [254, 'Email must not exceed 254 characters'],
      set: (value: string) => normalizeEmail(value),
    },
    role: {
      type: String,
      required: true,
      enum: ['admin'],
      default: 'admin',
    },
    tokenHash: {
      type: String,
      required: [true, 'tokenHash is required'],
      select: false,
      unique: true,
      minlength: [32, 'tokenHash must be a cryptographic hash'],
      maxlength: [128, 'tokenHash exceeds maximum length'],
    },
    status: {
      type: String,
      required: true,
      enum: INVITATION_STATUSES,
      default: 'pending',
    },
    invitedByUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    acceptedUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    acceptedAt: {
      type: Date,
      default: null,
    },
    lastSentAt: {
      type: Date,
      required: true,
    },
    resendCount: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
  },
  {
    collection: 'admin_invitations',
    timestamps: true,
    strict: 'throw',
    toJSON: { transform: stripSensitiveInvitationFields },
    toObject: { transform: stripSensitiveInvitationFields },
  },
);

adminInvitationSchema.pre('validate', function normalizeInviteEmail() {
  if (typeof this.email === 'string') {
    this.email = normalizeEmail(this.email);
  }
});

adminInvitationSchema.index({ email: 1, status: 1 });
adminInvitationSchema.index({ createdAt: -1 });
adminInvitationSchema.index({ expiresAt: 1 });

export const AdminInvitationModel =
  (mongoose.models.AdminInvitation as AdminInvitationModelType | undefined) ??
  mongoose.model<IAdminInvitation, AdminInvitationModelType>(
    'AdminInvitation',
    adminInvitationSchema,
  );

export { adminInvitationSchema };
