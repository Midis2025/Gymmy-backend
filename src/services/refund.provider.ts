import type { Logger } from 'pino';
import { RazorpayClient } from '@/lib/billing/razorpay.client';
import type { AppEnv } from '@/lib/config/env';
import { AppError } from '@/lib/utils/AppError';

export interface RefundDispatchInput {
  providerPaymentId: string;
  /** Integer paise. */
  amountPaise: number;
  idempotencyKey: string;
}

/**
 * The provider's answer, as a value rather than an exception.
 *
 * A refund that the provider declines is an ordinary business outcome an
 * administrator needs to see, not a server fault. Returning it keeps the
 * request row truthful — `failed` with a reason — instead of letting a thrown
 * error abandon a row in `processing` forever.
 */
export type RefundDispatchResult =
  | { ok: true; providerRefundId: string; providerStatus: string }
  | { ok: false; failureCode: string };

/**
 * What the billing administration service needs from a payment provider.
 *
 * Narrow on purpose. Keeping the surface to "can you configure, and can you
 * refund" means the mocked implementation used in tests is a faithful stand-in
 * rather than an approximation, and it keeps provider specifics out of the
 * service that decides policy.
 */
export interface RefundProvider {
  readonly isConfigured: boolean;
  refund(input: RefundDispatchInput): Promise<RefundDispatchResult>;
}

/**
 * Razorpay-backed refunds.
 *
 * When credentials are absent this reports `isConfigured: false` and refuses
 * every dispatch with `PROVIDER_NOT_CONFIGURED`. It never simulates a success:
 * a local environment with no provider must not be able to produce a record
 * that says money was returned, because that record would later be
 * indistinguishable from a real one.
 */
export class RazorpayRefundProvider implements RefundProvider {
  private readonly client: RazorpayClient;

  constructor(
    env: AppEnv,
    private readonly logger?: Logger,
  ) {
    this.client = new RazorpayClient(env, logger);
  }

  get isConfigured(): boolean {
    return this.client.isConfigured;
  }

  async refund(input: RefundDispatchInput): Promise<RefundDispatchResult> {
    if (!this.client.isConfigured) {
      return { ok: false, failureCode: 'PROVIDER_NOT_CONFIGURED' };
    }

    try {
      const refund = await this.client.createRefund(
        input.providerPaymentId,
        input.amountPaise,
        input.idempotencyKey,
      );
      return { ok: true, providerRefundId: refund.id, providerStatus: refund.status };
    } catch (err) {
      // The client already logged the provider's error code without its body.
      const failureCode = err instanceof AppError ? err.code : 'PROVIDER_REFUND_ERROR';
      this.logger?.error({ provider: 'razorpay', failureCode }, 'Refund dispatch did not complete');
      return { ok: false, failureCode };
    }
  }
}
