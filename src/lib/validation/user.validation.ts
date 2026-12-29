import { z } from 'zod';
import { nameSchema } from './auth.validation';
import { FITNESS_LEVELS, PREFERRED_ENVIRONMENTS } from '@/models/user.model';

export const updateProfileSchema = z
  .object({
    name: nameSchema.optional(),
    fitnessLevel: z.enum(FITNESS_LEVELS).optional(),
    preferredEnvironment: z.enum(PREFERRED_ENVIRONMENTS).optional(),
    weeklyGoalSessions: z.number().int().min(1).max(7).optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.name !== undefined ||
      data.fitnessLevel !== undefined ||
      data.preferredEnvironment !== undefined ||
      data.weeklyGoalSessions !== undefined,
    { error: 'At least one permitted profile field must be provided.' },
  );

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
