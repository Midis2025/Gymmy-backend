import { z } from 'zod';
import { actionTokenSchema, emailSchema, nameSchema } from './auth.validation';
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

export const requestEmailChangeSchema = z
  .object({
    newEmail: emailSchema,
    currentPassword: z
      .string()
      .min(1, 'Current password is required.')
      .max(128, 'Password exceeds maximum length.'),
  })
  .strict();

export const verifyEmailChangeSchema = z
  .object({
    token: actionTokenSchema,
  })
  .strict();

export const deleteAccountSchema = z
  .object({
    currentPassword: z
      .string()
      .min(1, 'Current password is required.')
      .max(128, 'Password exceeds maximum length.'),
    confirmation: z.literal('DELETE', {
      error: 'Explicit confirmation "DELETE" is required.',
    }),
  })
  .strict();

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
export type RequestEmailChangeInput = z.infer<typeof requestEmailChangeSchema>;
export type VerifyEmailChangeInput = z.infer<typeof verifyEmailChangeSchema>;
export type DeleteAccountInput = z.infer<typeof deleteAccountSchema>;
