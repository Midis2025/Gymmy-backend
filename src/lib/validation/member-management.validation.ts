import { z } from 'zod';
import { ADMIN_NOTE_CATEGORIES } from '@/models/admin-note.model';
import { MEMBERSHIP_PLAN_CODES } from '@/models/membership-plan.model';
import { ENROLLMENT_STATUSES } from '@/models/program-enrollment.model';
import { SUBSCRIPTION_STATUSES } from '@/models/subscription.model';
import { ACCOUNT_STATUSES, FITNESS_LEVELS, PREFERRED_ENVIRONMENTS } from '@/models/user.model';

const isoDateSchema = z
  .string()
  .trim()
  .refine((val) => !Number.isNaN(Date.parse(val)), { error: 'Must be an ISO date.' })
  .transform((val) => new Date(val));

/**
 * Member directory query.
 *
 * Every filter maps to an indexed field or to a bounded id resolution against
 * the related collection; nothing here can produce an unbounded scan or an
 * aggregation over the full member base.
 */
export const listAdminMembersQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    search: z.string().trim().min(1).max(120).optional(),
    accountStatus: z.enum([...ACCOUNT_STATUSES, 'all']).default('all'),
    emailVerified: z.enum(['all', 'verified', 'pending']).default('all'),
    subscriptionStatus: z.enum([...SUBSCRIPTION_STATUSES, 'none', 'all']).default('all'),
    planCode: z.enum([...MEMBERSHIP_PLAN_CODES, 'all']).default('all'),
    enrollmentStatus: z.enum([...ENROLLMENT_STATUSES, 'any', 'all']).default('all'),
    registeredFrom: isoDateSchema.optional(),
    registeredTo: isoDateSchema.optional(),
    sortBy: z.enum(['createdAt', 'name', 'email', 'updatedAt']).default('createdAt'),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict()
  .refine(
    (val) =>
      val.registeredFrom === undefined ||
      val.registeredTo === undefined ||
      val.registeredFrom <= val.registeredTo,
    { error: '`registeredFrom` must not be after `registeredTo`.' },
  );

/**
 * Permitted administrative edits to a member profile.
 *
 * Deliberately excludes `email`, `role`, `accountStatus`, `emailVerified`,
 * `passwordHash` and every token field. Status changes go through the existing
 * dedicated status endpoint so they keep their own confirmation and audit path,
 * and nothing here can grant privilege or verify an address on a member's
 * behalf.
 */
export const updateAdminMemberSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    fitnessLevel: z.enum(FITNESS_LEVELS).optional(),
    preferredEnvironment: z.enum(PREFERRED_ENVIRONMENTS).optional(),
    weeklyGoalSessions: z.coerce.number().int().min(1).max(7).optional(),
  })
  .strict()
  .refine((val) => Object.keys(val).length > 0, {
    error: 'At least one field must be provided.',
  });

export const listMemberSubResourceQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

export const listMemberWorkoutsQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    source: z.enum(['all', 'manual', 'program_session']).default('all'),
  })
  .strict();

export const createAdminNoteSchema = z
  .object({
    body: z.string().trim().min(1).max(4000),
    category: z.enum(ADMIN_NOTE_CATEGORIES).default('general'),
  })
  .strict();

export const updateAdminNoteSchema = z
  .object({
    body: z.string().trim().min(1).max(4000).optional(),
    category: z.enum(ADMIN_NOTE_CATEGORIES).optional(),
    status: z.enum(['active', 'archived']).optional(),
  })
  .strict()
  .refine((val) => Object.keys(val).length > 0, {
    error: 'At least one field must be provided.',
  });

export type ListAdminMembersQuery = z.infer<typeof listAdminMembersQuerySchema>;
export type UpdateAdminMemberInput = z.infer<typeof updateAdminMemberSchema>;
export type ListMemberSubResourceQuery = z.infer<typeof listMemberSubResourceQuerySchema>;
export type ListMemberWorkoutsQuery = z.infer<typeof listMemberWorkoutsQuerySchema>;
export type CreateAdminNoteInput = z.infer<typeof createAdminNoteSchema>;
export type UpdateAdminNoteInput = z.infer<typeof updateAdminNoteSchema>;

/**
 * Member account status change.
 *
 * `suspended` and `active` only. `deleted` is deliberately absent: deletion is
 * the member's own right, exercised through the account endpoint, and
 * `pending_verification` is a state the verification flow owns — an
 * administrator who could set it would be able to lock a verified member out of
 * their own account.
 */
export const changeMemberStatusSchema = z
  .object({
    accountStatus: z.enum(['active', 'suspended']),
    reason: z.string().trim().min(3).max(300).optional(),
  })
  .strict();

export type ChangeMemberStatusInput = z.infer<typeof changeMemberStatusSchema>;
