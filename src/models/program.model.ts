import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';

export const PROGRAM_LEVELS = ['Beginner', 'Intermediate', 'Advanced'] as const;
export type ProgramLevel = (typeof PROGRAM_LEVELS)[number];

export const PROGRAM_ENVIRONMENTS = ['Gym', 'Home', 'Hybrid'] as const;
export type ProgramEnvironment = (typeof PROGRAM_ENVIRONMENTS)[number];

export const PROGRAM_STATUSES = ['draft', 'published', 'archived'] as const;
export type ProgramStatus = (typeof PROGRAM_STATUSES)[number];

export const CONTENT_ACCESS_TIERS = ['free', 'trial_or_paid', 'paid_only'] as const;
export type ContentAccessTier = (typeof CONTENT_ACCESS_TIERS)[number];

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface IProgramWeeklyStructureItem {
  weekNumber: number;
  theme: string;
  summary: string;
}

export interface IProgramExercise {
  name: string;
  sets: string;
  reps: string;
  restSeconds: number;
  coachingCue?: string | null;
}

export interface IProgramSession {
  sessionKey: string;
  weekNumber: number;
  orderInWeek: number;
  title: string;
  category: string;
  estimatedMinutes: number;
  isFreePreview: boolean;
  exercises: IProgramExercise[];
}

export interface IProgram {
  _id: Types.ObjectId;
  slug: string;
  title: string;
  summary: string;
  category: string;
  tags: string[];
  level: ProgramLevel;
  environment: ProgramEnvironment;
  durationWeeks: number;
  sessionsPerWeek: number;
  sessionLengthMinutes: number;
  equipment: string[];
  whoItIsFor: string[];
  highlights: string[];
  safetyNote: string;
  weeklyStructure: IProgramWeeklyStructureItem[];
  sessions: IProgramSession[];
  accessTier: ContentAccessTier;
  status: ProgramStatus;
  sortOrder: number;
  createdByUserId: Types.ObjectId | null;
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type ProgramDocument = HydratedDocument<IProgram>;
export type ProgramModelType = Model<IProgram>;

export function normalizeSlug(slug: string): string {
  return slug.trim().toLowerCase();
}

function stripInternalProgramFields(
  _doc: unknown,
  ret: Record<string, unknown>,
): Record<string, unknown> {
  delete ret.__v;
  delete ret.createdByUserId;
  return ret;
}

const weeklyStructureSchema = new Schema<IProgramWeeklyStructureItem>(
  {
    weekNumber: { type: Number, required: true, min: 1, max: 52 },
    theme: { type: String, required: true, trim: true, maxlength: 140 },
    summary: { type: String, required: true, trim: true, maxlength: 500 },
  },
  { _id: false, strict: 'throw' },
);

const exerciseSchema = new Schema<IProgramExercise>(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    sets: { type: String, required: true, trim: true, maxlength: 40 },
    reps: { type: String, required: true, trim: true, maxlength: 60 },
    restSeconds: { type: Number, required: true, min: 0, max: 600 },
    coachingCue: { type: String, trim: true, maxlength: 300, default: null },
  },
  { _id: false, strict: 'throw' },
);

const programSessionSchema = new Schema<IProgramSession>(
  {
    sessionKey: { type: String, required: true, trim: true, maxlength: 80 },
    weekNumber: { type: Number, required: true, min: 1, max: 52 },
    orderInWeek: { type: Number, required: true, min: 1, max: 14 },
    title: { type: String, required: true, trim: true, maxlength: 140 },
    category: { type: String, required: true, trim: true, maxlength: 60 },
    estimatedMinutes: { type: Number, required: true, min: 5, max: 180 },
    isFreePreview: { type: Boolean, required: true, default: false },
    exercises: { type: [exerciseSchema], required: true, default: [] },
  },
  { _id: false, strict: 'throw' },
);

const programSchema = new Schema<IProgram, ProgramModelType>(
  {
    slug: {
      type: String,
      required: [true, 'Program slug is required'],
      trim: true,
      lowercase: true,
      minlength: [3, 'Slug must be at least 3 characters'],
      maxlength: [100, 'Slug must not exceed 100 characters'],
      set: (value: string) => normalizeSlug(value),
      validate: {
        validator: (value: string) => SLUG_PATTERN.test(value),
        message: 'Slug must contain lowercase alphanumeric words separated by hyphens',
      },
    },
    title: {
      type: String,
      required: [true, 'Program title is required'],
      trim: true,
      minlength: 3,
      maxlength: 140,
    },
    summary: {
      type: String,
      required: [true, 'Program summary is required'],
      trim: true,
      minlength: 10,
      maxlength: 1000,
    },
    category: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 60,
    },
    tags: {
      type: [String],
      default: [],
      validate: {
        validator: (arr: string[]) => arr.length <= 15,
        message: 'Tags cannot exceed 15 items',
      },
    },
    level: {
      type: String,
      required: true,
      enum: {
        values: PROGRAM_LEVELS,
        message: 'Level must be Beginner, Intermediate, or Advanced',
      },
    },
    environment: {
      type: String,
      required: true,
      enum: {
        values: PROGRAM_ENVIRONMENTS,
        message: 'Environment must be Gym, Home, or Hybrid',
      },
    },
    durationWeeks: {
      type: Number,
      required: true,
      min: 1,
      max: 52,
    },
    sessionsPerWeek: {
      type: Number,
      required: true,
      min: 1,
      max: 7,
    },
    sessionLengthMinutes: {
      type: Number,
      required: true,
      min: 5,
      max: 180,
    },
    equipment: {
      type: [String],
      default: [],
      validate: {
        validator: (arr: string[]) => arr.length <= 30,
        message: 'Equipment list cannot exceed 30 items',
      },
    },
    whoItIsFor: {
      type: [String],
      default: [],
    },
    highlights: {
      type: [String],
      default: [],
    },
    safetyNote: {
      type: String,
      trim: true,
      maxlength: 500,
      default: 'Consult a qualified professional before starting any new exercise programme.',
    },
    weeklyStructure: {
      type: [weeklyStructureSchema],
      default: [],
    },
    sessions: {
      type: [programSessionSchema],
      default: [],
    },
    accessTier: {
      type: String,
      required: true,
      enum: CONTENT_ACCESS_TIERS,
      default: 'trial_or_paid',
    },
    status: {
      type: String,
      required: true,
      enum: PROGRAM_STATUSES,
      default: 'draft',
    },
    sortOrder: {
      type: Number,
      required: true,
      default: 0,
    },
    createdByUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    publishedAt: {
      type: Date,
      default: null,
    },
  },
  {
    collection: 'programs',
    timestamps: true,
    strict: 'throw',
    toJSON: { transform: stripInternalProgramFields },
    toObject: { transform: stripInternalProgramFields },
  },
);

programSchema.pre('validate', function normalizeProgramSlug() {
  if (typeof this.slug === 'string') {
    this.slug = normalizeSlug(this.slug);
  }
});

programSchema.index({ slug: 1 }, { unique: true, name: 'unique_program_slug' });
programSchema.index({ status: 1, sortOrder: 1, level: 1, category: 1 });
programSchema.index({ status: 1, environment: 1, sortOrder: 1 });
programSchema.index({ status: 1, accessTier: 1 });

export const ProgramModel =
  (mongoose.models.Program as ProgramModelType | undefined) ??
  mongoose.model<IProgram, ProgramModelType>('Program', programSchema);

export { programSchema };
