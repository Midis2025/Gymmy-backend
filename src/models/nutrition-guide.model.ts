import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';
import {
  CONTENT_ACCESS_TIERS,
  normalizeSlug,
  PROGRAM_STATUSES,
  type ContentAccessTier,
  type ProgramStatus,
} from './program.model';

export const NUTRITION_CATEGORIES = [
  'Balanced Meal Guides',
  'Vegetarian Ideas',
  'Non-Vegetarian Ideas',
  'Nutrition Education',
  'Healthy Habits',
  'Hydration Guidance',
] as const;
export type NutritionCategory = (typeof NUTRITION_CATEGORIES)[number];

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface IExampleMeal {
  mealTime: string;
  title: string;
  description: string;
}

export interface INutritionGuide {
  _id: Types.ObjectId;
  slug: string;
  title: string;
  category: NutritionCategory;
  readTimeMinutes: number;
  summary: string;
  keyTakeaways: string[];
  exampleMeals: IExampleMeal[];
  guidancePoints: string[];
  disclaimer: string;
  accessTier: ContentAccessTier;
  status: ProgramStatus;
  sortOrder: number;
  createdByUserId: Types.ObjectId | null;
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type NutritionGuideDocument = HydratedDocument<INutritionGuide>;
export type NutritionGuideModelType = Model<INutritionGuide>;

function stripInternalGuideFields(
  _doc: unknown,
  ret: Record<string, unknown>,
): Record<string, unknown> {
  delete ret.__v;
  delete ret.createdByUserId;
  return ret;
}

const exampleMealSchema = new Schema<IExampleMeal>(
  {
    mealTime: { type: String, required: true, trim: true, maxlength: 60 },
    title: { type: String, required: true, trim: true, maxlength: 140 },
    description: { type: String, required: true, trim: true, maxlength: 500 },
  },
  { _id: false, strict: 'throw' },
);

const nutritionGuideSchema = new Schema<INutritionGuide, NutritionGuideModelType>(
  {
    slug: {
      type: String,
      required: [true, 'Guide slug is required'],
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
      required: [true, 'Title is required'],
      trim: true,
      minlength: 3,
      maxlength: 140,
    },
    category: {
      type: String,
      required: true,
      enum: {
        values: NUTRITION_CATEGORIES,
        message: 'Invalid nutrition category',
      },
    },
    readTimeMinutes: {
      type: Number,
      required: true,
      min: 1,
      max: 60,
    },
    summary: {
      type: String,
      required: [true, 'Summary is required'],
      trim: true,
      minlength: 10,
      maxlength: 1000,
    },
    keyTakeaways: {
      type: [String],
      default: [],
    },
    exampleMeals: {
      type: [exampleMealSchema],
      default: [],
    },
    guidancePoints: {
      type: [String],
      default: [],
    },
    disclaimer: {
      type: String,
      trim: true,
      maxlength: 600,
      default:
        'Educational nutrition guidance only; not medical advice. Consult a registered professional for personalised clinical advice.',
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
    collection: 'nutrition_guides',
    timestamps: true,
    strict: 'throw',
    toJSON: { transform: stripInternalGuideFields },
    toObject: { transform: stripInternalGuideFields },
  },
);

nutritionGuideSchema.pre('validate', function normalizeGuideSlug() {
  if (typeof this.slug === 'string') {
    this.slug = normalizeSlug(this.slug);
  }
});

nutritionGuideSchema.index({ slug: 1 }, { unique: true, name: 'unique_nutrition_guide_slug' });
nutritionGuideSchema.index({ status: 1, sortOrder: 1, category: 1 });
nutritionGuideSchema.index({ status: 1, accessTier: 1, publishedAt: -1 });

export const NutritionGuideModel =
  (mongoose.models.NutritionGuide as NutritionGuideModelType | undefined) ??
  mongoose.model<INutritionGuide, NutritionGuideModelType>('NutritionGuide', nutritionGuideSchema);

export { nutritionGuideSchema };
