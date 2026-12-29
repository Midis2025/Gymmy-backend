import { z } from 'zod';
import {
  confirmPasswordSchema,
  emailSchema,
  nameSchema,
  strongPasswordSchema,
} from './auth.validation';

export const createInvitationSchema = z
  .object({
    name: nameSchema,
    email: emailSchema,
  })
  .strict();

export const acceptInvitationSchema = z
  .object({
    token: z
      .string()
      .trim()
      .min(20, 'Invalid invitation token.')
      .max(256, 'Invalid invitation token.'),
    password: strongPasswordSchema,
    confirmPassword: confirmPasswordSchema,
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.password !== data.confirmPassword) {
      ctx.addIssue({
        code: 'custom',
        path: ['confirmPassword'],
        message: 'Passwords do not match.',
      });
    }
  });

export const listInvitationsQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    status: z.enum(['pending', 'accepted', 'revoked', 'expired']).optional(),
  })
  .strict();

export type CreateInvitationInput = z.infer<typeof createInvitationSchema>;
export type AcceptInvitationInput = z.infer<typeof acceptInvitationSchema>;
export type ListInvitationsQuery = z.infer<typeof listInvitationsQuerySchema>;
