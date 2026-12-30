import { z } from 'zod';
import { MEMBERSHIP_PLAN_CODES, MEMBERSHIP_PLAN_STATUSES } from '@/models/membership-plan.model';
import { PAYMENT_STATUSES } from '@/models/payment.model';
import { REFUND_REASONS, REFUND_REQUEST_STATUSES } from '@/models/refund-request.model';
import { SUBSCRIPTION_STATUSES } from '@/models/subscription.model';

const isoDateSchema = z
  .string()
  .trim()
  .refine((val) => !Number.isNaN(Date.parse(val)), { error: 'Must be an ISO date.' })
  .transform((val) => new Date(val));

const paginationFields = {
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
};

/**
 * Integer paise, always.
 *
 * Accepting a float here would let ₹399.005 through and leave a half-paise
 * rounding difference between what the plan says and what the provider charges.
 * Rupees never appear in a request body at all.
 */
const amountPaiseSchema = z
  .number()
  .int({ error: 'amountPaise must be an integer number of paise.' })
  .min(100, { error: 'amountPaise must be at least 100 (₹1.00).' })
  .max(100_000_000);

// --- membership plans ---------------------------------------------------

export const listAdminPlansQuerySchema = z
  .object({
    status: z.enum([...MEMBERSHIP_PLAN_STATUSES, 'all']).default('all'),
  })
  .strict();

/**
 * Plan creation.
 *
 * `code` is part of the identity of a plan and is what every historical
 * snapshot records, so it is set once here and never accepted by the update
 * schema. A new price is a new plan or an edit that leaves existing
 * subscriptions' snapshots alone — never a rewrite of what someone already paid.
 */
export const createMembershipPlanSchema = z
  .object({
    code: z.enum(MEMBERSHIP_PLAN_CODES),
    name: z.string().trim().min(2).max(120),
    description: z.string().trim().min(2).max(600),
    amountPaise: amountPaiseSchema,
    intervalMonths: z.number().int().min(1).max(36),
    trialDays: z.number().int().min(0).max(90).default(0),
    features: z.array(z.string().trim().min(1).max(160)).max(20).default([]),
    sortOrder: z.number().int().min(0).max(1000).default(0),
  })
  .strict();

export const updateMembershipPlanSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().min(2).max(600).optional(),
    amountPaise: amountPaiseSchema.optional(),
    intervalMonths: z.number().int().min(1).max(36).optional(),
    trialDays: z.number().int().min(0).max(90).optional(),
    features: z.array(z.string().trim().min(1).max(160)).max(20).optional(),
    sortOrder: z.number().int().min(0).max(1000).optional(),
  })
  .strict()
  .refine((val) => Object.keys(val).length > 0, {
    error: 'At least one field must be provided.',
  });

export const changePlanStatusSchema = z
  .object({
    status: z.enum(MEMBERSHIP_PLAN_STATUSES),
  })
  .strict();

// --- subscriptions ------------------------------------------------------

export const listAdminSubscriptionsQuerySchema = z
  .object({
    ...paginationFields,
    search: z.string().trim().min(1).max(120).optional(),
    status: z.enum([...SUBSCRIPTION_STATUSES, 'all']).default('all'),
    planCode: z.enum([...MEMBERSHIP_PLAN_CODES, 'all']).default('all'),
    kind: z.enum(['trial_internal', 'paid_order', 'all']).default('all'),
    createdFrom: isoDateSchema.optional(),
    createdTo: isoDateSchema.optional(),
    sortBy: z.enum(['createdAt', 'currentPeriodEnd', 'updatedAt']).default('createdAt'),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict()
  .refine(
    (val) =>
      val.createdFrom === undefined ||
      val.createdTo === undefined ||
      val.createdFrom <= val.createdTo,
    { error: '`createdFrom` must not be after `createdTo`.' },
  );

// --- payments -----------------------------------------------------------

export const listAdminPaymentsQuerySchema = z
  .object({
    ...paginationFields,
    search: z.string().trim().min(1).max(120).optional(),
    status: z.enum([...PAYMENT_STATUSES, 'all']).default('all'),
    planCode: z.enum([...MEMBERSHIP_PLAN_CODES, 'all']).default('all'),
    /**
     * Reconciliation view. `unreconciled` means captured money with no verified
     * signature, or a provider payment id we hold with no capture recorded —
     * exactly the states a human has to look at.
     */
    reconciliation: z.enum(['all', 'reconciled', 'unreconciled']).default('all'),
    createdFrom: isoDateSchema.optional(),
    createdTo: isoDateSchema.optional(),
    sortBy: z.enum(['createdAt', 'amountPaise', 'capturedAt']).default('createdAt'),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict()
  .refine(
    (val) =>
      val.createdFrom === undefined ||
      val.createdTo === undefined ||
      val.createdFrom <= val.createdTo,
    { error: '`createdFrom` must not be after `createdTo`.' },
  );

// --- refunds ------------------------------------------------------------

/**
 * Refund request.
 *
 * Note what is absent: no `status`, no `providerRefundId`, no
 * `providerConfirmedAt`. An administrator may ask for a refund; only a provider
 * response can say one happened. `amountPaise` is checked against the payment's
 * remaining refundable balance in the service, so a request cannot exceed what
 * was actually captured.
 */
export const createRefundRequestSchema = z
  .object({
    paymentId: z.string().trim().min(1).max(64),
    amountPaise: z.number().int().min(1).max(100_000_000),
    reason: z.enum(REFUND_REASONS),
    note: z.string().trim().min(1).max(500).optional(),
    idempotencyKey: z.string().trim().min(8).max(128),
  })
  .strict();

export const listRefundRequestsQuerySchema = z
  .object({
    ...paginationFields,
    status: z.enum([...REFUND_REQUEST_STATUSES, 'all']).default('all'),
    sortBy: z.enum(['createdAt', 'amountPaise']).default('createdAt'),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict();

/**
 * Administrative transitions a refund request may receive.
 *
 * `cancelled` is the only state an administrator can set directly. `processing`
 * is set by the service when it dispatches to the provider, and `succeeded`
 * only ever comes from a provider response — there is no input shape that can
 * produce it.
 */
export const updateRefundRequestSchema = z
  .object({
    status: z.literal('cancelled'),
    note: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

export const billingAnalyticsQuerySchema = z
  .object({
    from: isoDateSchema.optional(),
    to: isoDateSchema.optional(),
  })
  .strict()
  .refine((val) => val.from === undefined || val.to === undefined || val.from <= val.to, {
    error: '`from` must not be after `to`.',
  });

export type ListAdminPlansQuery = z.infer<typeof listAdminPlansQuerySchema>;
export type CreateMembershipPlanInput = z.infer<typeof createMembershipPlanSchema>;
export type UpdateMembershipPlanInput = z.infer<typeof updateMembershipPlanSchema>;
export type ChangePlanStatusInput = z.infer<typeof changePlanStatusSchema>;
export type ListAdminSubscriptionsQuery = z.infer<typeof listAdminSubscriptionsQuerySchema>;
export type ListAdminPaymentsQuery = z.infer<typeof listAdminPaymentsQuerySchema>;
export type CreateRefundRequestInput = z.infer<typeof createRefundRequestSchema>;
export type ListRefundRequestsQuery = z.infer<typeof listRefundRequestsQuerySchema>;
export type UpdateRefundRequestInput = z.infer<typeof updateRefundRequestSchema>;
export type BillingAnalyticsQuery = z.infer<typeof billingAnalyticsQuerySchema>;

export const listAdminTrialsQuerySchema = z
  .object({
    ...paginationFields,
    search: z.string().trim().min(1).max(120).optional(),
    /** `active` = still inside the trial window at read time. */
    state: z.enum(['all', 'active', 'ended']).default('all'),
    sortBy: z.enum(['startedAt', 'endsAt']).default('startedAt'),
    sortOrder: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict();

export type ListAdminTrialsQuery = z.infer<typeof listAdminTrialsQuerySchema>;
