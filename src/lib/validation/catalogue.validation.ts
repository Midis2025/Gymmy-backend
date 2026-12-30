import { z } from 'zod';
import { NUTRITION_CATEGORIES } from '@/models/nutrition-guide.model';
import { CONTENT_ACCESS_TIERS, PROGRAM_ENVIRONMENTS, PROGRAM_LEVELS } from '@/models/program.model';

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const slugParamSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, 'Slug must be at least 3 characters.')
  .max(100, 'Slug must not exceed 100 characters.')
  .regex(SLUG_REGEX, 'Slug contains invalid characters.');

export const listProgramsQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    q: z.string().trim().max(100).optional(),
    category: z.string().trim().min(1).max(60).optional(),
    level: z.enum(PROGRAM_LEVELS).optional(),
    environment: z.enum(PROGRAM_ENVIRONMENTS).optional(),
    accessTier: z.enum(CONTENT_ACCESS_TIERS).optional(),
    sortBy: z.enum(['sortOrder', 'publishedAt', 'title', 'durationWeeks']).default('sortOrder'),
    sortOrder: z.enum(['asc', 'desc']).default('asc'),
  })
  .strict();

export const listNutritionQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    q: z.string().trim().max(100).optional(),
    category: z.enum(NUTRITION_CATEGORIES).optional(),
    accessTier: z.enum(CONTENT_ACCESS_TIERS).optional(),
    sortBy: z.enum(['sortOrder', 'publishedAt', 'title', 'readTimeMinutes']).default('sortOrder'),
    sortOrder: z.enum(['asc', 'desc']).default('asc'),
  })
  .strict();

export type ListProgramsQuery = z.infer<typeof listProgramsQuerySchema>;
export type ListNutritionQuery = z.infer<typeof listNutritionQuerySchema>;
