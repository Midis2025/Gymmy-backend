import { z } from 'zod';
import { ENQUIRY_STATUSES, ENQUIRY_TYPES } from '@/models/enquiry.model';
import { MEMBERSHIP_PLAN_CODES } from '@/models/membership-plan.model';
import { PAYMENT_STATUSES } from '@/models/payment.model';
import { ENROLLMENT_STATUSES } from '@/models/program-enrollment.model';
import { REFUND_REQUEST_STATUSES } from '@/models/refund-request.model';
import { SUBSCRIPTION_STATUSES } from '@/models/subscription.model';
import { ACCOUNT_STATUSES } from '@/models/user.model';

const isoDateSchema = z
  .string()
  .trim()
  .refine((val) => !Number.isNaN(Date.parse(val)), { error: 'Must be an ISO date.' })
  .transform((val) => new Date(val));

/**
 * How synthetic records are treated by a read.
 *
 * Seeded test data inflates every figure it touches, so an administrator
 * looking at the platform's real numbers needs to be able to take it out. The
 * default is `all` because that is what the database actually contains — a
 * default of `exclude` would quietly disagree with the row counts in the
 * directories and make the two look broken.
 */
export const TEST_DATA_SCOPES = ['all', 'exclude', 'only'] as const;
export type TestDataScope = (typeof TEST_DATA_SCOPES)[number];

const testDataScopeSchema = z.enum(TEST_DATA_SCOPES).default('all');

export const platformAnalyticsQuerySchema = z
  .object({
    /** Window for the "new in period" counters, in days. */
    windowDays: z.coerce.number().int().min(1).max(365).default(30),
    testData: testDataScopeSchema,
  })
  .strict();

export type PlatformAnalyticsQuery = z.infer<typeof platformAnalyticsQuerySchema>;

// --- exports ------------------------------------------------------------

export const EXPORT_KINDS = [
  'members',
  'subscriptions',
  'payments',
  'refunds',
  'enrollments',
  'enquiries',
] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

/**
 * Every export shares a creation-date window and a synthetic-data scope.
 *
 * Filtering happens in the database, never after the rows are in memory: the
 * row cap exists to stop an unbounded export, and a filter applied after the
 * fetch would defeat it.
 */
const baseExportFields = {
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  testData: testDataScopeSchema,
};

export const exportMembersQuerySchema = z
  .object({
    ...baseExportFields,
    accountStatus: z.enum([...ACCOUNT_STATUSES, 'all']).default('all'),
    emailVerified: z.enum(['all', 'true', 'false']).default('all'),
  })
  .strict();

export const exportSubscriptionsQuerySchema = z
  .object({
    ...baseExportFields,
    status: z.enum([...SUBSCRIPTION_STATUSES, 'all']).default('all'),
    planCode: z.enum([...MEMBERSHIP_PLAN_CODES, 'all']).default('all'),
  })
  .strict();

export const exportPaymentsQuerySchema = z
  .object({
    ...baseExportFields,
    status: z.enum([...PAYMENT_STATUSES, 'all']).default('all'),
  })
  .strict();

export const exportRefundsQuerySchema = z
  .object({
    ...baseExportFields,
    status: z.enum([...REFUND_REQUEST_STATUSES, 'all']).default('all'),
  })
  .strict();

export const exportEnrollmentsQuerySchema = z
  .object({
    ...baseExportFields,
    status: z.enum([...ENROLLMENT_STATUSES, 'all']).default('all'),
  })
  .strict();

export const exportEnquiriesQuerySchema = z
  .object({
    ...baseExportFields,
    status: z.enum([...ENQUIRY_STATUSES, 'all']).default('all'),
    type: z.enum([...ENQUIRY_TYPES, 'all']).default('all'),
  })
  .strict();

export type ExportMembersQuery = z.infer<typeof exportMembersQuerySchema>;
export type ExportSubscriptionsQuery = z.infer<typeof exportSubscriptionsQuerySchema>;
export type ExportPaymentsQuery = z.infer<typeof exportPaymentsQuerySchema>;
export type ExportRefundsQuery = z.infer<typeof exportRefundsQuerySchema>;
export type ExportEnrollmentsQuery = z.infer<typeof exportEnrollmentsQuerySchema>;
export type ExportEnquiriesQuery = z.infer<typeof exportEnquiriesQuerySchema>;

// --- Phase 6.5: background jobs -----------------------------------------

/**
 * Manual job invocation.
 *
 * `batchLimit` is a request, not an instruction: the runner clamps it. The job
 * name itself comes from the path, not the body, so a body cannot redirect a
 * run to a different job than the one the URL names.
 */
export const runJobSchema = z
  .object({
    batchLimit: z.number().int().min(1).max(5_000).optional(),
  })
  .strict();

export type RunJobInput = z.infer<typeof runJobSchema>;
