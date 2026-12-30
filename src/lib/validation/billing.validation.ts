import { z } from 'zod';
import { MEMBERSHIP_PLAN_CODES } from '@/models/membership-plan.model';

/**
 * Idempotency keys are caller-supplied and become part of a unique index, so
 * they are constrained to an opaque, bounded, URL-safe shape. Rejecting
 * anything else keeps a hostile key from being used to probe the index.
 */
export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(8)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/, { error: 'idempotencyKey must be URL-safe.' });

const providerIdSchema = z
  .string()
  .trim()
  .min(4)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/, { error: 'Provider identifier has an unexpected format.' });

export const createCheckoutOrderSchema = z
  .object({
    planCode: z.enum(MEMBERSHIP_PLAN_CODES),
    idempotencyKey: idempotencyKeySchema,
  })
  .strict();

/**
 * Note the absence of `amount`. The charge is always read from the stored
 * plan, so a client cannot propose what it will be billed.
 */
export const verifyCheckoutSchema = z
  .object({
    razorpayOrderId: providerIdSchema,
    razorpayPaymentId: providerIdSchema,
    razorpaySignature: z
      .string()
      .trim()
      .regex(/^[0-9a-fA-F]{64}$/, { error: 'Signature has an unexpected format.' }),
  })
  .strict();

export const cancelSubscriptionSchema = z
  .object({
    reason: z.string().trim().max(300).optional(),
  })
  .strict();

export const startTrialSchema = z.object({}).strict();

export const listBillingHistoryQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

export type CreateCheckoutOrderInput = z.infer<typeof createCheckoutOrderSchema>;
export type VerifyCheckoutInput = z.infer<typeof verifyCheckoutSchema>;
export type CancelSubscriptionInput = z.infer<typeof cancelSubscriptionSchema>;
export type ListBillingHistoryQuery = z.infer<typeof listBillingHistoryQuerySchema>;
