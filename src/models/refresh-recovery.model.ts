import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';

export interface IRefreshRecovery {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  sourceSessionId: Types.ObjectId;
  targetSessionId: Types.ObjectId;
  familyId: string;
  idempotencyKeyHash: string;
  encryptedCiphertext: string;
  encryptedIv: string;
  encryptedAuthTag: string;
  recoveryCount: number;
  lastRecoveredAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type RefreshRecoveryDocument = HydratedDocument<IRefreshRecovery>;
export type RefreshRecoveryModelType = Model<IRefreshRecovery>;

function stripSensitiveRecoveryFields(
  _doc: unknown,
  ret: Record<string, unknown>,
): Record<string, unknown> {
  delete ret.idempotencyKeyHash;
  delete ret.encryptedCiphertext;
  delete ret.encryptedIv;
  delete ret.encryptedAuthTag;
  delete ret.__v;
  return ret;
}

const refreshRecoverySchema = new Schema<IRefreshRecovery, RefreshRecoveryModelType>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'userId is required'],
    },
    sourceSessionId: {
      type: Schema.Types.ObjectId,
      ref: 'Session',
      required: [true, 'sourceSessionId is required'],
    },
    targetSessionId: {
      type: Schema.Types.ObjectId,
      ref: 'Session',
      required: [true, 'targetSessionId is required'],
    },
    familyId: {
      type: String,
      required: [true, 'familyId is required'],
      trim: true,
      minlength: [8, 'familyId must be at least 8 characters'],
      maxlength: [128, 'familyId must not exceed 128 characters'],
    },
    idempotencyKeyHash: {
      type: String,
      required: [true, 'idempotencyKeyHash is required'],
      select: false,
      minlength: [32, 'idempotencyKeyHash must be a cryptographic hash'],
      maxlength: [128, 'idempotencyKeyHash must not exceed 128 characters'],
    },
    encryptedCiphertext: {
      type: String,
      required: [true, 'encryptedCiphertext is required'],
      select: false,
      minlength: [16, 'encryptedCiphertext is too short'],
      maxlength: [1024, 'encryptedCiphertext exceeds maximum length'],
    },
    encryptedIv: {
      type: String,
      required: [true, 'encryptedIv is required'],
      select: false,
      minlength: [12, 'encryptedIv is invalid'],
      maxlength: [64, 'encryptedIv exceeds maximum length'],
    },
    encryptedAuthTag: {
      type: String,
      required: [true, 'encryptedAuthTag is required'],
      select: false,
      minlength: [16, 'encryptedAuthTag is invalid'],
      maxlength: [64, 'encryptedAuthTag exceeds maximum length'],
    },
    recoveryCount: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'recoveryCount must be an integer',
      },
    },
    lastRecoveredAt: {
      type: Date,
      default: null,
    },
    expiresAt: {
      type: Date,
      required: [true, 'expiresAt is required'],
    },
  },
  {
    collection: 'refresh_recoveries',
    timestamps: true,
    strict: 'throw',
    toJSON: { transform: stripSensitiveRecoveryFields },
    toObject: { transform: stripSensitiveRecoveryFields },
  },
);

refreshRecoverySchema.index({ sourceSessionId: 1, idempotencyKeyHash: 1 }, { unique: true });
refreshRecoverySchema.index({ targetSessionId: 1 });
refreshRecoverySchema.index({ familyId: 1 });
refreshRecoverySchema.index({ userId: 1 });
refreshRecoverySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const RefreshRecoveryModel =
  (mongoose.models.RefreshRecovery as RefreshRecoveryModelType | undefined) ??
  mongoose.model<IRefreshRecovery, RefreshRecoveryModelType>(
    'RefreshRecovery',
    refreshRecoverySchema,
  );

export { refreshRecoverySchema };
