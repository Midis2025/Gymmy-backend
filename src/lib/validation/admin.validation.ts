import { Types } from 'mongoose';
import { z } from 'zod';
import { emailSchema, nameSchema, strongPasswordSchema } from './auth.validation';
import {
  ACCOUNT_STATUSES,
  FITNESS_LEVELS,
  PREFERRED_ENVIRONMENTS,
  USER_ROLES,
} from '@/models/user.model';

const ASSIGNABLE_ADMIN_ROLES = ['member', 'admin'] as const;

export const listAdminUsersQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    search: z.string().trim().max(100).optional(),
    q: z.string().trim().max(100).optional(),
    role: z.enum(USER_ROLES).optional(),
    accountStatus: z.enum(ACCOUNT_STATUSES).optional(),
    status: z.enum(ACCOUNT_STATUSES).optional(),
    sortBy: z.enum(['createdAt', 'name', 'email']).default('createdAt'),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict();

export const createAdminUserSchema = z
  .object({
    name: nameSchema,
    email: emailSchema,
    password: strongPasswordSchema,
    role: z.enum(ASSIGNABLE_ADMIN_ROLES).default('admin'),
    accountStatus: z.enum(['active', 'pending_verification']).default('active'),
    emailVerified: z.boolean().optional(),
    fitnessLevel: z.enum(FITNESS_LEVELS).default('Beginner'),
    preferredEnvironment: z.enum(PREFERRED_ENVIRONMENTS).default('Hybrid'),
    weeklyGoalSessions: z.number().int().min(1).max(7).default(3),
  })
  .strict();

export const updateAdminUserSchema = z
  .object({
    name: nameSchema.optional(),
    role: z.enum(ASSIGNABLE_ADMIN_ROLES).optional(),
    fitnessLevel: z.enum(FITNESS_LEVELS).optional(),
    preferredEnvironment: z.enum(PREFERRED_ENVIRONMENTS).optional(),
    weeklyGoalSessions: z.number().int().min(1).max(7).optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.name !== undefined ||
      data.role !== undefined ||
      data.fitnessLevel !== undefined ||
      data.preferredEnvironment !== undefined ||
      data.weeklyGoalSessions !== undefined,
    { error: 'At least one permitted update field must be provided.' },
  );

export const updateAdminUserStatusSchema = z
  .object({
    accountStatus: z.enum(['active', 'suspended']),
    reason: z.string().trim().min(2).max(256).optional(),
  })
  .strict();

export const listAdminAuditLogsQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    action: z.string().trim().min(1).max(100).optional(),
    targetType: z.string().trim().min(1).max(64).optional(),
    actorUserId: z
      .string()
      .trim()
      .refine((val) => Types.ObjectId.isValid(val), {
        error: 'actorUserId must be a valid identifier.',
      })
      .optional(),
  })
  .strict();

export type ListAdminUsersQuery = z.infer<typeof listAdminUsersQuerySchema>;
export type CreateAdminUserInput = z.infer<typeof createAdminUserSchema>;
export type UpdateAdminUserInput = z.infer<typeof updateAdminUserSchema>;
export type UpdateAdminUserStatusInput = z.infer<typeof updateAdminUserStatusSchema>;
export type ListAdminAuditLogsQuery = z.infer<typeof listAdminAuditLogsQuerySchema>;
