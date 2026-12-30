import { z } from 'zod';
import { TEST_DATA_CATEGORIES } from '@/lib/testdata/marker';

const objectIdSchema = z
  .string()
  .trim()
  .regex(/^[a-f0-9]{24}$/i, { error: 'Must be a 24-character hex id.' });

export const listTestUsersQuerySchema = z
  .object({
    search: z.string().trim().min(1).max(120).optional(),
    category: z.enum([...TEST_DATA_CATEGORIES, 'all']).default('all'),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

export type ListTestUsersQuery = z.infer<typeof listTestUsersQuerySchema>;

/**
 * A deletion request.
 *
 * Note what is *absent*: there is no `isTestData` field and no way to say
 * "delete this user, they are synthetic". The marker is read from the stored
 * record on the server, never accepted from the caller. `confirm` must be the
 * exact word, so a mis-aimed request cannot destroy a batch by accident.
 */
export const deleteTestUsersSchema = z
  .object({
    userIds: z.array(objectIdSchema).min(1).max(200).optional(),
    all: z.literal(true).optional(),
    confirm: z.literal('DELETE TEST DATA', {
      error: 'confirm must be exactly "DELETE TEST DATA".',
    }),
  })
  .strict()
  .refine((value) => (value.userIds === undefined) !== (value.all === undefined), {
    error: 'Provide either userIds or all, not both.',
  });

export type DeleteTestUsersInput = z.infer<typeof deleteTestUsersSchema>;

/** A preview is the same selection without the confirmation word. */
export const previewDeletionSchema = z
  .object({
    userIds: z.array(objectIdSchema).min(1).max(200).optional(),
    all: z.literal(true).optional(),
  })
  .strict()
  .refine((value) => (value.userIds === undefined) !== (value.all === undefined), {
    error: 'Provide either userIds or all, not both.',
  });

export type PreviewDeletionInput = z.infer<typeof previewDeletionSchema>;
