import { z } from 'zod';
import { ENQUIRY_PRIORITIES, ENQUIRY_STATUSES, ENQUIRY_TYPES } from '@/models/enquiry.model';

/**
 * Public submission.
 *
 * `.strict()` so a crafted field cannot reach the model, and `website` is a
 * honeypot: it is never rendered for a human, so anything in it marks the
 * submission as automated. It is accepted here rather than rejected so the
 * response a bot sees is indistinguishable from a successful one.
 */
export const createEnquirySchema = z
  .object({
    type: z.enum(ENQUIRY_TYPES),
    name: z.string().trim().min(2).max(100),
    email: z.email().trim().toLowerCase().max(254),
    phone: z
      .string()
      .trim()
      .regex(/^[+0-9][0-9 ()-]{6,19}$/, { error: 'Phone number format is invalid.' })
      .optional(),
    subject: z.string().trim().min(3).max(160),
    message: z.string().trim().min(10).max(4000),
    referenceSlug: z
      .string()
      .trim()
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { error: 'Reference must be a slug.' })
      .max(100)
      .optional(),
    /** Honeypot. Must stay empty. */
    website: z.string().max(200).optional(),
  })
  .strict();

export const listEnquiriesQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    status: z.enum([...ENQUIRY_STATUSES, 'all', 'unresolved']).default('unresolved'),
    type: z.enum([...ENQUIRY_TYPES, 'all']).default('all'),
    priority: z.enum([...ENQUIRY_PRIORITIES, 'all']).default('all'),
    assignedTo: z.string().trim().min(1).max(64).optional(),
    search: z.string().trim().min(1).max(120).optional(),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict();

/**
 * Administrative update.
 *
 * Deliberately excludes the submitter's own fields (name, email, phone,
 * subject, message, type) so the record of what was received cannot be
 * rewritten after the fact.
 */
export const updateEnquirySchema = z
  .object({
    status: z.enum(ENQUIRY_STATUSES).optional(),
    priority: z.enum(ENQUIRY_PRIORITIES).optional(),
    /** `null` unassigns. */
    assignedToUserId: z.string().trim().min(1).max(64).nullable().optional(),
    /**
     * When to look at this again. `null` clears the schedule.
     *
     * Bounded to the future and to one year out: a reminder in the past would
     * fire immediately on the next job run, and one years away is almost
     * certainly a typo in the year field.
     */
    followUpAt: z
      .string()
      .trim()
      .refine((val) => !Number.isNaN(Date.parse(val)), { error: 'Must be an ISO date.' })
      .transform((val) => new Date(val))
      .refine((d) => d.getTime() > Date.now(), { error: 'Follow-up must be in the future.' })
      .refine((d) => d.getTime() < Date.now() + 365 * 86_400_000, {
        error: 'Follow-up must be within one year.',
      })
      .nullable()
      .optional(),
    /** Internal; never sent to the submitter. */
    resolutionSummary: z.string().trim().min(3).max(2000).nullable().optional(),
  })
  .strict()
  .refine((val) => Object.keys(val).length > 0, {
    error: 'At least one field must be provided.',
  });

export const createEnquiryNoteSchema = z
  .object({
    body: z.string().trim().min(1).max(4000),
  })
  .strict();

export type CreateEnquiryInput = z.infer<typeof createEnquirySchema>;
export type ListEnquiriesQuery = z.infer<typeof listEnquiriesQuerySchema>;
export type UpdateEnquiryInput = z.infer<typeof updateEnquirySchema>;
export type CreateEnquiryNoteInput = z.infer<typeof createEnquiryNoteSchema>;
