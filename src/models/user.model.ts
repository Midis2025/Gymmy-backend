import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import { applyTestDataFields, type ITestDataMarker } from '@/lib/testdata/marker';

export const USER_ROLES = ['member', 'admin', 'super_admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const ACCOUNT_STATUSES = ['active', 'suspended', 'pending_verification', 'deleted'] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

export const FITNESS_LEVELS = ['Beginner', 'Intermediate', 'Advanced'] as const;
export type FitnessLevel = (typeof FITNESS_LEVELS)[number];

export const PREFERRED_ENVIRONMENTS = ['Gym', 'Home', 'Hybrid'] as const;
export type PreferredEnvironment = (typeof PREFERRED_ENVIRONMENTS)[number];

export const BOOTSTRAP_STATES = ['pending_audit', 'recovering', 'completed'] as const;
export type BootstrapState = (typeof BOOTSTRAP_STATES)[number];

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface IUser extends ITestDataMarker {
  _id: Types.ObjectId;
  name: string;
  email: string;
  emailVerified: boolean;
  emailVerifiedAt?: Date | null;
  emailVerificationTokenHash?: string | null;
  emailVerificationExpiresAt?: Date | null;
  emailVerificationSentAt?: Date | null;
  passwordHash: string;
  passwordResetTokenHash?: string | null;
  passwordResetExpiresAt?: Date | null;
  passwordResetSentAt?: Date | null;
  pendingEmail?: string | null;
  pendingEmailTokenHash?: string | null;
  pendingEmailExpiresAt?: Date | null;
  pendingEmailSentAt?: Date | null;
  deletedAt?: Date | null;
  anonymizedAt?: Date | null;
  role: UserRole;
  accountStatus: AccountStatus;
  bootstrapState?: BootstrapState | null;
  fitnessLevel: FitnessLevel;
  preferredEnvironment: PreferredEnvironment;
  weeklyGoalSessions: number;
  activeEnrollmentCount: number;
  passwordChangedAt: Date | null;
  tokenVersion: number;
  createdAt: Date;
  updatedAt: Date;
}

export type UserDocument = HydratedDocument<IUser>;
export type UserModelType = Model<IUser>;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function stripSensitiveUserFields(
  _doc: unknown,
  ret: Record<string, unknown>,
): Record<string, unknown> {
  delete ret.passwordHash;
  delete ret.bootstrapState;
  delete ret.emailVerificationTokenHash;
  delete ret.emailVerificationExpiresAt;
  delete ret.emailVerificationSentAt;
  delete ret.passwordResetTokenHash;
  delete ret.passwordResetExpiresAt;
  delete ret.passwordResetSentAt;
  delete ret.pendingEmail;
  delete ret.pendingEmailTokenHash;
  delete ret.pendingEmailExpiresAt;
  delete ret.pendingEmailSentAt;
  delete ret.deletedAt;
  delete ret.anonymizedAt;
  delete ret.activeEnrollmentCount;
  delete ret.__v;
  return ret;
}

const userSchema = new Schema<IUser, UserModelType>(
  {
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true,
      minlength: [2, 'Name must be at least 2 characters'],
      maxlength: [100, 'Name must not exceed 100 characters'],
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      trim: true,
      lowercase: true,
      unique: true,
      maxlength: [254, 'Email must not exceed 254 characters'],
      set: (value: string) => normalizeEmail(value),
      validate: {
        validator: (value: string) => EMAIL_PATTERN.test(value),
        message: 'Email must be a valid email address',
      },
    },
    emailVerified: {
      type: Boolean,
      required: true,
      default: false,
    },
    emailVerifiedAt: {
      type: Date,
      default: null,
    },
    emailVerificationTokenHash: {
      type: String,
      select: false,
      default: null,
    },
    emailVerificationExpiresAt: {
      type: Date,
      default: null,
    },
    emailVerificationSentAt: {
      type: Date,
      default: null,
    },
    passwordHash: {
      type: String,
      required: [true, 'Password hash is required'],
      select: false,
      minlength: [10, 'Password hash length is invalid'],
    },
    passwordResetTokenHash: {
      type: String,
      select: false,
      default: null,
    },
    passwordResetExpiresAt: {
      type: Date,
      default: null,
    },
    passwordResetSentAt: {
      type: Date,
      default: null,
    },
    pendingEmail: {
      type: String,
      trim: true,
      lowercase: true,
      maxlength: [254, 'Pending email must not exceed 254 characters'],
      default: null,
      set: (value: string | null | undefined) =>
        typeof value === 'string' ? normalizeEmail(value) : null,
      validate: {
        validator: (value: string | null) => value === null || EMAIL_PATTERN.test(value),
        message: 'Pending email must be a valid email address',
      },
    },
    pendingEmailTokenHash: {
      type: String,
      select: false,
      default: null,
    },
    pendingEmailExpiresAt: {
      type: Date,
      default: null,
    },
    pendingEmailSentAt: {
      type: Date,
      default: null,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
    anonymizedAt: {
      type: Date,
      default: null,
    },
    role: {
      type: String,
      required: true,
      enum: {
        values: USER_ROLES,
        message: 'Role must be one of: member, admin, super_admin',
      },
      default: 'member',
    },
    accountStatus: {
      type: String,
      required: true,
      enum: {
        values: ACCOUNT_STATUSES,
        message: 'Account status must be one of: active, suspended, pending_verification, deleted',
      },
      default: 'pending_verification',
    },
    bootstrapState: {
      type: String,
      enum: {
        values: [...BOOTSTRAP_STATES, null],
        message: 'bootstrapState must be one of: pending_audit, recovering, completed, or null',
      },
      default: null,
      select: false,
    },
    fitnessLevel: {
      type: String,
      required: true,
      enum: {
        values: FITNESS_LEVELS,
        message: 'Fitness level must be one of: Beginner, Intermediate, Advanced',
      },
      default: 'Beginner',
    },
    preferredEnvironment: {
      type: String,
      required: true,
      enum: {
        values: PREFERRED_ENVIRONMENTS,
        message: 'Preferred environment must be one of: Gym, Home, Hybrid',
      },
      default: 'Hybrid',
    },
    weeklyGoalSessions: {
      type: Number,
      required: true,
      default: 3,
      min: [1, 'Weekly goal must be at least 1 session'],
      max: [7, 'Weekly goal must not exceed 7 sessions'],
      validate: {
        validator: (value: number) => Number.isInteger(value),
        message: 'Weekly goal must be an integer between 1 and 7',
      },
    },
    activeEnrollmentCount: {
      type: Number,
      required: true,
      default: 0,
      min: [0, 'Active enrollment count cannot be negative'],
      max: [3, 'Active enrollment count cannot exceed 3'],
      validate: {
        validator: (value: number) => Number.isInteger(value),
        message: 'Active enrollment count must be an integer',
      },
    },
    passwordChangedAt: {
      type: Date,
      default: null,
    },
    tokenVersion: {
      type: Number,
      required: true,
      default: 0,
      min: [0, 'Token version cannot be negative'],
      validate: {
        validator: (value: number) => Number.isInteger(value),
        message: 'Token version must be an integer',
      },
    },
  },
  {
    collection: 'users',
    timestamps: true,
    strict: 'throw',
    toJSON: { transform: stripSensitiveUserFields },
    toObject: { transform: stripSensitiveUserFields },
  },
);

userSchema.pre('validate', function normalizeUserEmail() {
  if (typeof this.email === 'string') {
    this.email = normalizeEmail(this.email);
  }
});

// Synthetic-data marker: server-written, immutable, never accepted from a request.
applyTestDataFields(userSchema);

userSchema.index({ role: 1, accountStatus: 1 });
userSchema.index({ accountStatus: 1 });
userSchema.index(
  { role: 1 },
  {
    unique: true,
    partialFilterExpression: { role: 'super_admin' },
    name: 'unique_single_super_admin_role',
  },
);
userSchema.index(
  { emailVerificationTokenHash: 1 },
  {
    unique: true,
    partialFilterExpression: { emailVerificationTokenHash: { $type: 'string' } },
    name: 'unique_email_verification_token_hash',
  },
);
userSchema.index(
  { passwordResetTokenHash: 1 },
  {
    unique: true,
    partialFilterExpression: { passwordResetTokenHash: { $type: 'string' } },
    name: 'unique_password_reset_token_hash',
  },
);
userSchema.index(
  { pendingEmailTokenHash: 1 },
  {
    unique: true,
    partialFilterExpression: { pendingEmailTokenHash: { $type: 'string' } },
    name: 'unique_pending_email_token_hash',
  },
);

export const UserModel =
  (mongoose.models.User as UserModelType | undefined) ??
  mongoose.model<IUser, UserModelType>('User', userSchema);

export { userSchema };
