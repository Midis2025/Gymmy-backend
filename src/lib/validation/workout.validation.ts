import { z } from 'zod';
import {
  MAX_SETS_PER_EXERCISE,
  MAX_WORKOUT_EXERCISES,
  WORKOUT_CATEGORIES,
} from '@/models/workout-log.model';
import { objectIdSchema } from './member.validation';

/**
 * Upper bound on how far in the past a workout may be back-dated. Members log
 * late, but an unbounded `performedAt` lets a single record distort every
 * trend window, and a future date is never legitimate.
 */
export const MAX_WORKOUT_BACKDATE_DAYS = 365;

const workoutSetSchema = z
  .object({
    reps: z.coerce.number().int().min(0).max(1000),
    weightKg: z.coerce.number().min(0).max(1000).nullable().optional(),
    distanceMeters: z.coerce.number().min(0).max(500_000).nullable().optional(),
    durationSeconds: z.coerce.number().int().min(0).max(86_400).nullable().optional(),
  })
  .strict();

const workoutExerciseSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    sets: z.array(workoutSetSchema).max(MAX_SETS_PER_EXERCISE).default([]),
    notes: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

const performedAtSchema = z
  .string()
  .trim()
  .refine((val) => !Number.isNaN(Date.parse(val)), { error: 'performedAt must be an ISO date.' })
  .transform((val) => new Date(val))
  .refine((date) => date.getTime() <= Date.now() + 60_000, {
    error: 'performedAt cannot be in the future.',
  })
  .refine(
    (date) => date.getTime() >= Date.now() - MAX_WORKOUT_BACKDATE_DAYS * 24 * 60 * 60 * 1000,
    { error: `performedAt cannot be more than ${MAX_WORKOUT_BACKDATE_DAYS} days in the past.` },
  );

/**
 * Manual workout creation.
 *
 * `source`, `userId`, `enrollmentId`, `programId` and `sessionKey` are
 * deliberately absent: ownership comes from the authenticated session and
 * programme linkage is server-assigned only. `.strict()` turns any attempt to
 * supply them into a 400 rather than a silently ignored field.
 */
export const createWorkoutSchema = z
  .object({
    title: z.string().trim().min(1).max(140),
    category: z.enum(WORKOUT_CATEGORIES).default('Other'),
    performedAt: performedAtSchema,
    durationMinutes: z.coerce.number().int().min(0).max(1440),
    perceivedEffort: z.coerce.number().int().min(1).max(10).nullable().optional(),
    completed: z.boolean().default(true),
    notes: z.string().trim().max(2000).nullable().optional(),
    exercises: z.array(workoutExerciseSchema).max(MAX_WORKOUT_EXERCISES).default([]),
  })
  .strict();

export const updateWorkoutSchema = z
  .object({
    title: z.string().trim().min(1).max(140).optional(),
    category: z.enum(WORKOUT_CATEGORIES).optional(),
    performedAt: performedAtSchema.optional(),
    durationMinutes: z.coerce.number().int().min(0).max(1440).optional(),
    perceivedEffort: z.coerce.number().int().min(1).max(10).nullable().optional(),
    completed: z.boolean().optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
    exercises: z.array(workoutExerciseSchema).max(MAX_WORKOUT_EXERCISES).optional(),
  })
  .strict()
  .refine((val) => Object.keys(val).length > 0, {
    error: 'At least one field must be provided.',
  });

export const completeProgramSessionSchema = z
  .object({
    enrollmentId: objectIdSchema,
    sessionKey: z.string().trim().min(1).max(120),
    durationMinutes: z.coerce.number().int().min(0).max(1440).default(0),
    perceivedEffort: z.coerce.number().int().min(1).max(10).nullable().optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
  })
  .strict();

export const listWorkoutsQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
    source: z.enum(['all', 'manual', 'program_session']).default('all'),
    category: z.enum([...WORKOUT_CATEGORIES, 'all']).default('all'),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict()
  .refine((val) => val.from === undefined || val.to === undefined || val.from <= val.to, {
    error: '`from` must not be after `to`.',
  });

export const workoutProgressQuerySchema = z
  .object({
    weeks: z.coerce.number().int().min(1).max(52).default(12),
  })
  .strict();

export type CreateWorkoutInput = z.infer<typeof createWorkoutSchema>;
export type UpdateWorkoutInput = z.infer<typeof updateWorkoutSchema>;
export type CompleteProgramSessionInput = z.infer<typeof completeProgramSessionSchema>;
export type ListWorkoutsQuery = z.infer<typeof listWorkoutsQuerySchema>;
export type WorkoutProgressQuery = z.infer<typeof workoutProgressQuerySchema>;
