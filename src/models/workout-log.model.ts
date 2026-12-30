import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import { applyTestDataFields, type ITestDataMarker } from '@/lib/testdata/marker';

/**
 * How a workout record came into existence.
 *
 * `manual` is a self-reported entry created by the member. `program_session`
 * is written only by the server when a member marks a specific programme
 * session complete, and it is the *only* source that is permitted to
 * correspond to programme progress. Keeping the two apart is a correctness
 * requirement, not a presentation choice: a member must never be able to
 * fabricate programme completion by posting manual entries.
 */
export const WORKOUT_SOURCES = ['manual', 'program_session'] as const;
export type WorkoutSource = (typeof WORKOUT_SOURCES)[number];

export const WORKOUT_CATEGORIES = [
  'Strength',
  'Cardio',
  'Mobility',
  'HIIT',
  'Sports',
  'Recovery',
  'Other',
] as const;
export type WorkoutCategory = (typeof WORKOUT_CATEGORIES)[number];

export const MAX_WORKOUT_EXERCISES = 30;
export const MAX_SETS_PER_EXERCISE = 30;

export interface IWorkoutSet {
  reps: number;
  weightKg: number | null;
  distanceMeters: number | null;
  durationSeconds: number | null;
}

export interface IWorkoutExercise {
  name: string;
  sets: IWorkoutSet[];
  notes: string | null;
}

export interface IWorkoutLog extends ITestDataMarker {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  source: WorkoutSource;
  title: string;
  category: WorkoutCategory;
  performedAt: Date;
  durationMinutes: number;
  perceivedEffort: number | null;
  completed: boolean;
  notes: string | null;
  exercises: IWorkoutExercise[];
  totalSets: number;
  totalReps: number;
  totalVolumeKg: number;
  enrollmentId: Types.ObjectId | null;
  programId: Types.ObjectId | null;
  programSlugSnapshot: string | null;
  programTitleSnapshot: string | null;
  sessionKey: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type WorkoutLogDocument = HydratedDocument<IWorkoutLog>;
export type WorkoutLogModelType = Model<IWorkoutLog>;

function stripInternalWorkoutFields(
  _doc: unknown,
  ret: Record<string, unknown>,
): Record<string, unknown> {
  delete ret.__v;
  return ret;
}

const workoutSetSchema = new Schema<IWorkoutSet>(
  {
    reps: { type: Number, required: true, min: 0, max: 1000 },
    weightKg: { type: Number, default: null, min: 0, max: 1000 },
    distanceMeters: { type: Number, default: null, min: 0, max: 500_000 },
    durationSeconds: { type: Number, default: null, min: 0, max: 86_400 },
  },
  { _id: false },
);

const workoutExerciseSchema = new Schema<IWorkoutExercise>(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    sets: {
      type: [workoutSetSchema],
      default: [],
      validate: {
        validator: (value: IWorkoutSet[]) => value.length <= MAX_SETS_PER_EXERCISE,
        message: `An exercise may not exceed ${MAX_SETS_PER_EXERCISE} sets`,
      },
    },
    notes: { type: String, default: null, trim: true, maxlength: 500 },
  },
  { _id: false },
);

const workoutLogSchema = new Schema<IWorkoutLog, WorkoutLogModelType>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    source: {
      type: String,
      required: true,
      enum: WORKOUT_SOURCES,
      default: 'manual',
      immutable: true,
    },
    title: { type: String, required: true, trim: true, maxlength: 140 },
    category: { type: String, required: true, enum: WORKOUT_CATEGORIES, default: 'Other' },
    performedAt: { type: Date, required: true },
    durationMinutes: { type: Number, required: true, min: 0, max: 1440 },
    perceivedEffort: { type: Number, default: null, min: 1, max: 10 },
    completed: { type: Boolean, required: true, default: true },
    notes: { type: String, default: null, trim: true, maxlength: 2000 },
    exercises: {
      type: [workoutExerciseSchema],
      default: [],
      validate: {
        validator: (value: IWorkoutExercise[]) => value.length <= MAX_WORKOUT_EXERCISES,
        message: `A workout may not exceed ${MAX_WORKOUT_EXERCISES} exercises`,
      },
    },
    totalSets: { type: Number, required: true, min: 0, default: 0 },
    totalReps: { type: Number, required: true, min: 0, default: 0 },
    totalVolumeKg: { type: Number, required: true, min: 0, default: 0 },

    // Programme linkage: populated only for `source: 'program_session'`.
    enrollmentId: {
      type: Schema.Types.ObjectId,
      ref: 'ProgramEnrollment',
      default: null,
      immutable: true,
    },
    programId: { type: Schema.Types.ObjectId, ref: 'Program', default: null, immutable: true },
    programSlugSnapshot: { type: String, default: null, trim: true, maxlength: 100 },
    programTitleSnapshot: { type: String, default: null, trim: true, maxlength: 140 },
    sessionKey: { type: String, default: null, trim: true, maxlength: 120, immutable: true },
  },
  {
    collection: 'workout_logs',
    timestamps: true,
    strict: 'throw',
    toJSON: { transform: stripInternalWorkoutFields },
    toObject: { transform: stripInternalWorkoutFields },
  },
);

/**
 * Derives set/rep/volume totals from the exercise array.
 *
 * Statistics read these fields instead of unwinding nested arrays on every
 * request, which keeps the aggregation bounded regardless of history size.
 */
export function deriveWorkoutTotals(exercises: readonly IWorkoutExercise[]): {
  totalSets: number;
  totalReps: number;
  totalVolumeKg: number;
} {
  let totalSets = 0;
  let totalReps = 0;
  let totalVolumeKg = 0;
  for (const exercise of exercises) {
    for (const set of exercise.sets) {
      totalSets += 1;
      totalReps += set.reps;
      if (typeof set.weightKg === 'number' && set.weightKg > 0) {
        totalVolumeKg += set.weightKg * set.reps;
      }
    }
  }
  return {
    totalSets,
    totalReps,
    totalVolumeKg: Math.round(totalVolumeKg * 100) / 100,
  };
}

workoutLogSchema.pre('validate', function applyWorkoutTotals() {
  const totals = deriveWorkoutTotals(this.exercises ?? []);
  this.totalSets = totals.totalSets;
  this.totalReps = totals.totalReps;
  this.totalVolumeKg = totals.totalVolumeKg;
});

/**
 * A programme session may be completed exactly once per enrolment. The partial
 * filter keeps manual logs (which carry `sessionKey: null`) out of the unique
 * constraint entirely, so the index can never collide across manual entries.
 */

// Synthetic-data marker: server-written, immutable, never accepted from a request.
applyTestDataFields(workoutLogSchema);

workoutLogSchema.index(
  { enrollmentId: 1, sessionKey: 1 },
  {
    unique: true,
    partialFilterExpression: { source: 'program_session' },
    name: 'unique_program_session_completion',
  },
);
workoutLogSchema.index({ userId: 1, performedAt: -1 });
workoutLogSchema.index({ userId: 1, source: 1, performedAt: -1 });
workoutLogSchema.index({ userId: 1, category: 1, performedAt: -1 });

export const WorkoutLogModel =
  (mongoose.models.WorkoutLog as WorkoutLogModelType | undefined) ??
  mongoose.model<IWorkoutLog, WorkoutLogModelType>('WorkoutLog', workoutLogSchema);

export { workoutLogSchema };
