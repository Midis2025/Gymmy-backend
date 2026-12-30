import { z } from 'zod';
import { NUTRITION_CATEGORIES } from '@/models/nutrition-guide.model';
import {
  CONTENT_ACCESS_TIERS,
  PROGRAM_ENVIRONMENTS,
  PROGRAM_LEVELS,
  PROGRAM_STATUSES,
} from '@/models/program.model';

const slugSchema = z
  .string()
  .trim()
  .min(3)
  .max(100)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    error: 'Slug must be lowercase alphanumeric words separated by single hyphens.',
  });

const programExerciseSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    sets: z.string().trim().min(1).max(40),
    reps: z.string().trim().min(1).max(40),
    restSeconds: z.coerce.number().int().min(0).max(1800),
    coachingCue: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

const programSessionSchema = z
  .object({
    sessionKey: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .regex(/^[A-Za-z0-9_-]+$/, { error: 'sessionKey must be URL-safe.' }),
    weekNumber: z.coerce.number().int().min(1).max(104),
    orderInWeek: z.coerce.number().int().min(1).max(14),
    title: z.string().trim().min(1).max(140),
    category: z.string().trim().min(1).max(60),
    estimatedMinutes: z.coerce.number().int().min(1).max(600),
    isFreePreview: z.boolean().default(false),
    exercises: z.array(programExerciseSchema).max(40).default([]),
  })
  .strict();

const weeklyStructureSchema = z
  .object({
    weekNumber: z.coerce.number().int().min(1).max(104),
    theme: z.string().trim().min(1).max(120),
    summary: z.string().trim().min(1).max(500),
  })
  .strict();

const programBodySchema = z.object({
  slug: slugSchema,
  title: z.string().trim().min(3).max(140),
  summary: z.string().trim().min(10).max(1000),
  category: z.string().trim().min(1).max(60),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  level: z.enum(PROGRAM_LEVELS),
  environment: z.enum(PROGRAM_ENVIRONMENTS),
  durationWeeks: z.coerce.number().int().min(1).max(104),
  sessionsPerWeek: z.coerce.number().int().min(1).max(14),
  sessionLengthMinutes: z.coerce.number().int().min(5).max(600),
  equipment: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
  whoItIsFor: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
  highlights: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
  safetyNote: z.string().trim().max(1000).optional(),
  weeklyStructure: z.array(weeklyStructureSchema).max(104).default([]),
  sessions: z.array(programSessionSchema).max(200).default([]),
  accessTier: z.enum(CONTENT_ACCESS_TIERS),
  sortOrder: z.coerce.number().int().min(0).max(10_000).default(0),
});

/**
 * Programme creation.
 *
 * `status` is absent on purpose: a new programme is always created as a draft
 * and reaches the public catalogue only through the explicit publish action,
 * so content cannot go live as a side effect of a create call.
 */
export const createProgramSchema = programBodySchema.strict().superRefine((val, ctx) => {
  const keys = new Set(val.sessions.map((s) => s.sessionKey));
  if (keys.size !== val.sessions.length) {
    ctx.addIssue({ code: 'custom', path: ['sessions'], message: 'sessionKey must be unique.' });
  }
});

export const updateProgramSchema = programBodySchema
  .partial()
  .strict()
  .refine((val) => Object.keys(val).length > 0, {
    error: 'At least one field must be provided.',
  })
  .refine(
    (val) =>
      val.sessions === undefined ||
      new Set(val.sessions.map((s) => s.sessionKey)).size === val.sessions.length,
    { error: 'sessionKey must be unique.' },
  );

const nutritionMealSchema = z
  .object({
    mealTime: z.string().trim().min(1).max(40),
    title: z.string().trim().min(1).max(140),
    description: z.string().trim().min(1).max(600),
  })
  .strict();

const nutritionBodySchema = z.object({
  slug: slugSchema,
  title: z.string().trim().min(3).max(140),
  category: z.enum(NUTRITION_CATEGORIES),
  readTimeMinutes: z.coerce.number().int().min(1).max(120),
  summary: z.string().trim().min(10).max(1000),
  keyTakeaways: z.array(z.string().trim().min(1).max(300)).max(20).default([]),
  exampleMeals: z.array(nutritionMealSchema).max(20).default([]),
  guidancePoints: z.array(z.string().trim().min(1).max(300)).max(30).default([]),
  disclaimer: z.string().trim().max(1000).optional(),
  accessTier: z.enum(CONTENT_ACCESS_TIERS),
  sortOrder: z.coerce.number().int().min(0).max(10_000).default(0),
});

export const createNutritionGuideSchema = nutritionBodySchema.strict();

export const updateNutritionGuideSchema = nutritionBodySchema
  .partial()
  .strict()
  .refine((val) => Object.keys(val).length > 0, {
    error: 'At least one field must be provided.',
  });

/** Publishing and archiving is a deliberate, separately audited transition. */
export const changeContentStatusSchema = z
  .object({
    status: z.enum(['draft', 'published', 'archived']),
  })
  .strict();

export const listAdminContentQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    status: z.enum([...PROGRAM_STATUSES, 'all']).default('all'),
    search: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

export type CreateProgramInput = z.infer<typeof createProgramSchema>;
export type UpdateProgramInput = z.infer<typeof updateProgramSchema>;
export type CreateNutritionGuideInput = z.infer<typeof createNutritionGuideSchema>;
export type UpdateNutritionGuideInput = z.infer<typeof updateNutritionGuideSchema>;
export type ChangeContentStatusInput = z.infer<typeof changeContentStatusSchema>;
export type ListAdminContentQuery = z.infer<typeof listAdminContentQuerySchema>;
