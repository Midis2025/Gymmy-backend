import { Types } from 'mongoose';
import { z } from 'zod';
import { ENROLLMENT_STATUSES } from '@/models/program-enrollment.model';
import { listNutritionQuerySchema, type ListNutritionQuery } from './catalogue.validation';

export const objectIdSchema = z
  .string()
  .trim()
  .refine((val) => Types.ObjectId.isValid(val), {
    error: 'Identifier is invalid.',
  });

export const listEnrollmentsQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    status: z.enum([...ENROLLMENT_STATUSES, 'all']).default('all'),
  })
  .strict();

export const createEnrollmentSchema = z
  .object({
    programId: objectIdSchema,
  })
  .strict();

export const updateEnrollmentSchema = z
  .object({
    status: z.enum(['active', 'paused', 'cancelled']),
  })
  .strict();

export const listMemberActivityQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    type: z.enum(['all', 'enrollment', 'account']).default('all'),
  })
  .strict();

export const listMemberNutritionQuerySchema = listNutritionQuerySchema;

export type ListEnrollmentsQuery = z.infer<typeof listEnrollmentsQuerySchema>;
export type CreateEnrollmentInput = z.infer<typeof createEnrollmentSchema>;
export type UpdateEnrollmentInput = z.infer<typeof updateEnrollmentSchema>;
export type ListMemberActivityQuery = z.infer<typeof listMemberActivityQuerySchema>;
export type ListMemberNutritionQuery = ListNutritionQuery;
