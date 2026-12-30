import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import { applyTestDataFields, type ITestDataMarker } from '@/lib/testdata/marker';
import {
  CONTENT_ACCESS_TIERS,
  PROGRAM_ENVIRONMENTS,
  PROGRAM_LEVELS,
  type ContentAccessTier,
  type ProgramEnvironment,
  type ProgramLevel,
} from './program.model';

export const ENROLLMENT_STATUSES = [
  'active',
  'paused',
  'completed',
  'cancelled',
  'archived',
] as const;
export type EnrollmentStatus = (typeof ENROLLMENT_STATUSES)[number];

export const MAX_ACTIVE_ENROLLMENTS = 3;

export interface IProgramEnrollment extends ITestDataMarker {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  programId: Types.ObjectId;
  programSlugSnapshot: string;
  programTitleSnapshot: string;
  programLevelSnapshot: ProgramLevel;
  programCategorySnapshot: string;
  programEnvironmentSnapshot: ProgramEnvironment;
  accessTierSnapshot: ContentAccessTier;
  totalSessionsSnapshot: number;
  status: EnrollmentStatus;
  currentWeek: number;
  completedSessionKeys: string[];
  completedCount: number;
  lastSessionCompletedAt: Date | null;
  startedAt: Date;
  pausedAt: Date | null;
  completedAt: Date | null;
  cancelledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type ProgramEnrollmentDocument = HydratedDocument<IProgramEnrollment>;
export type ProgramEnrollmentModelType = Model<IProgramEnrollment>;

function stripInternalEnrollmentFields(
  _doc: unknown,
  ret: Record<string, unknown>,
): Record<string, unknown> {
  delete ret.__v;
  return ret;
}

const programEnrollmentSchema = new Schema<IProgramEnrollment, ProgramEnrollmentModelType>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
    programId: {
      type: Schema.Types.ObjectId,
      ref: 'Program',
      required: true,
      immutable: true,
    },
    programSlugSnapshot: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    programTitleSnapshot: {
      type: String,
      required: true,
      trim: true,
      maxlength: 140,
    },
    programLevelSnapshot: {
      type: String,
      required: true,
      enum: PROGRAM_LEVELS,
    },
    programCategorySnapshot: {
      type: String,
      required: true,
      trim: true,
      maxlength: 60,
    },
    programEnvironmentSnapshot: {
      type: String,
      required: true,
      enum: PROGRAM_ENVIRONMENTS,
    },
    accessTierSnapshot: {
      type: String,
      required: true,
      enum: CONTENT_ACCESS_TIERS,
    },
    totalSessionsSnapshot: {
      type: Number,
      required: true,
      min: 0,
      max: 500,
    },
    status: {
      type: String,
      required: true,
      enum: ENROLLMENT_STATUSES,
      default: 'active',
    },
    currentWeek: {
      type: Number,
      required: true,
      min: 1,
      default: 1,
    },
    completedSessionKeys: {
      type: [String],
      default: [],
    },
    completedCount: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },
    lastSessionCompletedAt: {
      type: Date,
      default: null,
    },
    startedAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
    pausedAt: {
      type: Date,
      default: null,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    cancelledAt: {
      type: Date,
      default: null,
    },
  },
  {
    collection: 'program_enrollments',
    timestamps: true,
    strict: 'throw',
    toJSON: { transform: stripInternalEnrollmentFields },
    toObject: { transform: stripInternalEnrollmentFields },
  },
);

// Synthetic-data marker: server-written, immutable, never accepted from a request.
applyTestDataFields(programEnrollmentSchema);

programEnrollmentSchema.index(
  { userId: 1, programId: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'active' },
    name: 'unique_active_program_enrollment',
  },
);
programEnrollmentSchema.index({ userId: 1, status: 1, updatedAt: -1 });
programEnrollmentSchema.index({ programId: 1, status: 1 });

export const ProgramEnrollmentModel =
  (mongoose.models.ProgramEnrollment as ProgramEnrollmentModelType | undefined) ??
  mongoose.model<IProgramEnrollment, ProgramEnrollmentModelType>(
    'ProgramEnrollment',
    programEnrollmentSchema,
  );

export { programEnrollmentSchema };
