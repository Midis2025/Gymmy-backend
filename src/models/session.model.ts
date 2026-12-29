import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';

export const SESSION_ROTATION_STATUSES = ['active', 'rotating', 'rotated', 'revoked'] as const;
export type SessionRotationStatus = (typeof SESSION_ROTATION_STATUSES)[number];

export interface ISession {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  refreshTokenHash: string;
  familyId: string;
  rotationStatus: SessionRotationStatus;
  rotationStartedAt: Date | null;
  rotationLeaseExpiresAt: Date | null;
  rotationIdempotencyKeyHash: string | null;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedBySessionId: Types.ObjectId | null;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type SessionDocument = HydratedDocument<ISession>;
export type SessionModelType = Model<ISession>;

function stripSensitiveSessionFields(
  _doc: unknown,
  ret: Record<string, unknown>,
): Record<string, unknown> {
  delete ret.refreshTokenHash;
  delete ret.rotationIdempotencyKeyHash;
  delete ret.__v;
  return ret;
}

const sessionSchema = new Schema<ISession, SessionModelType>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'userId is required'],
    },
    refreshTokenHash: {
      type: String,
      required: [true, 'refreshTokenHash is required'],
      select: false,
      unique: true,
      minlength: [32, 'refreshTokenHash must be a cryptographic hash'],
      maxlength: [256, 'refreshTokenHash exceeds maximum length'],
    },
    familyId: {
      type: String,
      required: [true, 'familyId is required'],
      trim: true,
      minlength: [8, 'familyId must be at least 8 characters'],
      maxlength: [128, 'familyId must not exceed 128 characters'],
    },
    rotationStatus: {
      type: String,
      required: true,
      enum: {
        values: SESSION_ROTATION_STATUSES,
        message: 'rotationStatus must be one of: active, rotating, rotated, revoked',
      },
      default: 'active',
    },
    rotationStartedAt: {
      type: Date,
      default: null,
    },
    rotationLeaseExpiresAt: {
      type: Date,
      default: null,
    },
    rotationIdempotencyKeyHash: {
      type: String,
      default: null,
      select: false,
      maxlength: [128, 'rotationIdempotencyKeyHash must not exceed 128 characters'],
    },
    expiresAt: {
      type: Date,
      required: [true, 'expiresAt is required'],
    },
    revokedAt: {
      type: Date,
      default: null,
    },
    replacedBySessionId: {
      type: Schema.Types.ObjectId,
      ref: 'Session',
      default: null,
    },
    ipAddress: {
      type: String,
      default: null,
      trim: true,
      maxlength: [64, 'ipAddress must not exceed 64 characters'],
    },
    userAgent: {
      type: String,
      default: null,
      trim: true,
      maxlength: [512, 'userAgent must not exceed 512 characters'],
    },
  },
  {
    collection: 'sessions',
    timestamps: true,
    strict: 'throw',
    toJSON: { transform: stripSensitiveSessionFields },
    toObject: { transform: stripSensitiveSessionFields },
  },
);

sessionSchema.index({ userId: 1, revokedAt: 1 });
sessionSchema.index({ familyId: 1 });
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const SessionModel =
  (mongoose.models.Session as SessionModelType | undefined) ??
  mongoose.model<ISession, SessionModelType>('Session', sessionSchema);

export { sessionSchema };
