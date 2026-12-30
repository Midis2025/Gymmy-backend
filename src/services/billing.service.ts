import { Types } from 'mongoose';
import type { Logger } from 'pino';
import { RazorpayClient } from '@/lib/billing/razorpay.client';
import {
  sha256Hex,
  verifyCheckoutSignature,
  verifyWebhookSignature,
} from '@/lib/billing/razorpay.signature';
import type { AppEnv } from '@/lib/config/env';
import { AppError } from '@/lib/utils/AppError';
import type {
  CancelSubscriptionInput,
  CreateCheckoutOrderInput,
  ListBillingHistoryQuery,
  VerifyCheckoutInput,
} from '@/lib/validation/billing.validation';
import {
  BILLING_CURRENCY,
  MembershipPlanModel,
  type IMembershipPlan,
} from '@/models/membership-plan.model';
import { PaymentModel, type IPayment, type PaymentStatus } from '@/models/payment.model';
import { PaymentWebhookEventModel } from '@/models/payment-webhook-event.model';
import { SubscriptionModel, type ISubscription } from '@/models/subscription.model';
import { TrialConsumptionModel } from '@/models/trial-consumption.model';
import { AuditLogService } from '@/services/audit-log.service';
import type { RequestMetaContext } from '@/services/auth.service';
import type { EntitlementService } from '@/services/entitlement.service';
import type {
  CheckoutOrderDto,
  MembershipPlanDto,
  MembershipStateDto,
  PaginationMeta,
  PaymentDto,
  SubscriptionDto,
} from '@/types/api';

type LeanPlan = Omit<IMembershipPlan, '_id'> & { _id: Types.ObjectId };
type LeanSubscription = Omit<ISubscription, '_id'> & { _id: Types.ObjectId };
type LeanPayment = Omit<IPayment, '_id'> & { _id: Types.ObjectId };

/**
 * Webhook events this system acts on. Anything else is recorded and marked
 * `ignored` — never silently dropped, so reconciliation can see the gap.
 */
const HANDLED_WEBHOOK_EVENTS = new Set([
  'payment.captured',
  'payment.authorized',
  'payment.failed',
  'refund.created',
  'refund.processed',
  'refund.failed',
]);

function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 11000
  );
}

function addMonths(from: Date, months: number): Date {
  const result = new Date(from.getTime());
  result.setUTCMonth(result.getUTCMonth() + months);
  return result;
}

export function toMembershipPlanDto(doc: LeanPlan): MembershipPlanDto {
  return {
    id: doc._id.toString(),
    code: doc.code,
    name: doc.name,
    description: doc.description,
    amountPaise: doc.amountPaise,
    currency: BILLING_CURRENCY,
    intervalMonths: doc.intervalMonths,
    trialDays: doc.trialDays,
    features: doc.features,
    sortOrder: doc.sortOrder,
  };
}

export function toSubscriptionDto(doc: LeanSubscription): SubscriptionDto {
  return {
    id: doc._id.toString(),
    kind: doc.kind,
    status: doc.status,
    planCode: doc.planCodeSnapshot,
    planName: doc.planNameSnapshot,
    amountPaise: doc.amountPaiseSnapshot,
    currency: BILLING_CURRENCY,
    intervalMonths: doc.intervalMonthsSnapshot,
    trialStartedAt: doc.trialStartedAt?.toISOString() ?? null,
    trialEndsAt: doc.trialEndsAt?.toISOString() ?? null,
    currentPeriodStart: doc.currentPeriodStart?.toISOString() ?? null,
    currentPeriodEnd: doc.currentPeriodEnd?.toISOString() ?? null,
    activatedAt: doc.activatedAt?.toISOString() ?? null,
    cancelAtPeriodEnd: doc.cancelAtPeriodEnd,
    cancelledAt: doc.cancelledAt?.toISOString() ?? null,
    expiredAt: doc.expiredAt?.toISOString() ?? null,
    createdAt: doc.createdAt.toISOString(),
  };
}

export function toPaymentDto(doc: LeanPayment): PaymentDto {
  return {
    id: doc._id.toString(),
    status: doc.status,
    provider: doc.provider,
    amountPaise: doc.amountPaise,
    currency: BILLING_CURRENCY,
    planCode: doc.planCodeSnapshot,
    planName: doc.planNameSnapshot,
    providerOrderId: doc.providerOrderId,
    providerPaymentId: doc.providerPaymentId,
    method: doc.method,
    failureCode: doc.failureCode,
    signatureVerified: doc.signatureVerifiedAt !== null,
    capturedAt: doc.capturedAt?.toISOString() ?? null,
    refundedAmountPaise: doc.refundedAmountPaise,
    refunds: doc.refunds.map((refund) => ({
      providerRefundId: refund.providerRefundId,
      amountPaise: refund.amountPaise,
      status: refund.status,
      createdAt: refund.createdAt.toISOString(),
    })),
    createdAt: doc.createdAt.toISOString(),
  };
}

export interface WebhookProcessingResult {
  accepted: boolean;
  duplicate: boolean;
  eventId: string | null;
  eventType: string | null;
  action: string;
}

/**
 * Membership, trial and payment orchestration.
 *
 * Two invariants govern every method here:
 *
 * 1. **Money is never taken from the client.** The charge amount is always read
 *    from the stored plan record and snapshotted; a request body cannot name a
 *    price, and verification re-checks the provider's reported amount against
 *    the snapshot.
 * 2. **Only a verified provider fact can advance financial state.** A browser
 *    reporting "payment succeeded" is not evidence. `captured` is set solely
 *    after an HMAC-verified signature *and* a server-side provider read, or by
 *    an HMAC-verified webhook.
 */
export class BillingService {
  private readonly razorpay: RazorpayClient;

  constructor(
    private readonly env: AppEnv,
    private readonly entitlementService: EntitlementService,
    private readonly auditLogService: AuditLogService = new AuditLogService(),
    private readonly logger?: Logger,
  ) {
    this.razorpay = new RazorpayClient(env, logger);
  }

  private async resolveMemberObjectId(userId: string): Promise<Types.ObjectId> {
    if (!Types.ObjectId.isValid(userId)) {
      throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
    }
    return new Types.ObjectId(userId);
  }

  async listPublicPlans(): Promise<MembershipPlanDto[]> {
    const plans = await MembershipPlanModel.find({ status: 'active' })
      .sort({ sortOrder: 1, amountPaise: 1 })
      .lean<LeanPlan[]>();
    return plans.map((plan) => toMembershipPlanDto(plan));
  }

  async getMembershipState(userId: string): Promise<MembershipStateDto> {
    const ownerId = await this.resolveMemberObjectId(userId);
    const now = new Date();

    const [resolved, subscription, trial, plans] = await Promise.all([
      this.entitlementService.resolveForUser(ownerId, now),
      SubscriptionModel.findOne({ userId: ownerId })
        .sort({ createdAt: -1 })
        .lean<LeanSubscription>(),
      TrialConsumptionModel.findOne({ userId: ownerId }).lean(),
      this.listPublicPlans(),
    ]);

    const eligibility = await this.entitlementService.checkTrialEligibility(ownerId, now);

    return {
      entitlement: resolved.snapshot,
      subscription: subscription ? toSubscriptionDto(subscription) : null,
      trial: {
        used: trial !== null,
        eligible: eligibility.allowed,
        ineligibleReason: eligibility.allowed ? null : eligibility.code,
        trialDays: this.env.MEMBERSHIP_TRIAL_DAYS,
        startedAt: trial?.startedAt.toISOString() ?? null,
        endsAt: trial?.endsAt.toISOString() ?? null,
      },
      billing: {
        provider: 'razorpay',
        available: this.razorpay.isConfigured,
        currency: BILLING_CURRENCY,
      },
      plans,
    };
  }

  /**
   * Activates the cardless internal trial.
   *
   * The `trial_consumptions` unique index on `userId` is the real guard: two
   * concurrent requests both pass the eligibility read, and the loser is
   * rejected by the database rather than by application timing.
   */
  async startTrial(
    userId: string,
    meta: RequestMetaContext,
  ): Promise<{ subscription: SubscriptionDto }> {
    const ownerId = await this.resolveMemberObjectId(userId);
    const now = new Date();

    const eligibility = await this.entitlementService.checkTrialEligibility(ownerId, now);
    if (!eligibility.allowed) {
      throw new AppError(eligibility.statusCode, eligibility.code, eligibility.message);
    }

    const endsAt = new Date(now.getTime() + this.env.MEMBERSHIP_TRIAL_DAYS * 86_400_000);

    let consumption;
    try {
      consumption = await TrialConsumptionModel.create({
        userId: ownerId,
        source: 'internal_cardless',
        startedAt: now,
        endsAt,
        subscriptionId: null,
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new AppError(
          409,
          'TRIAL_ALREADY_USED',
          'Each member is eligible for one free trial only.',
        );
      }
      throw err;
    }

    let subscription;
    try {
      subscription = await SubscriptionModel.create({
        userId: ownerId,
        planId: null,
        planCodeSnapshot: null,
        planNameSnapshot: `${this.env.MEMBERSHIP_TRIAL_DAYS}-day free trial`,
        amountPaiseSnapshot: 0,
        intervalMonthsSnapshot: 0,
        kind: 'trial_internal',
        status: 'trialing',
        trialStartedAt: now,
        trialEndsAt: endsAt,
        currentPeriodStart: now,
        currentPeriodEnd: endsAt,
        activatedAt: now,
      });
    } catch (err) {
      // Release the consumption claim so a failed activation does not burn the
      // member's single trial entitlement.
      await TrialConsumptionModel.deleteOne({ _id: consumption._id });
      if (isDuplicateKeyError(err)) {
        throw new AppError(
          409,
          'ACTIVE_SUBSCRIPTION_EXISTS',
          'Your account already has an active trial or paid subscription.',
        );
      }
      throw err;
    }

    await TrialConsumptionModel.updateOne(
      { _id: consumption._id },
      { $set: { subscriptionId: subscription._id } },
    );

    await this.auditLogService.record({
      actorUserId: ownerId,
      action: 'MEMBER_TRIAL_ACTIVATED',
      targetType: 'subscription',
      targetId: subscription._id.toString(),
      metadata: { source: 'internal_cardless', trialDays: this.env.MEMBERSHIP_TRIAL_DAYS },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return { subscription: toSubscriptionDto(subscription.toObject() as LeanSubscription) };
  }

  /**
   * Creates a provider order for a plan.
   *
   * The caller names a plan, never an amount. Replaying the same
   * `idempotencyKey` returns the existing order rather than creating a second
   * one, so a retried request cannot produce a duplicate charge.
   */
  async createCheckoutOrder(
    userId: string,
    input: CreateCheckoutOrderInput,
    meta: RequestMetaContext,
  ): Promise<CheckoutOrderDto> {
    const ownerId = await this.resolveMemberObjectId(userId);

    // Rejects suspended/deleted accounts, non-members and unverified members.
    await this.entitlementService.assertCanCheckout(ownerId);

    if (!this.razorpay.isConfigured) {
      throw new AppError(
        503,
        'PAYMENTS_NOT_CONFIGURED',
        'Online payments are not available at the moment.',
      );
    }

    const plan = await MembershipPlanModel.findOne({
      code: input.planCode,
      status: 'active',
    }).lean<LeanPlan>();
    if (!plan) {
      throw new AppError(404, 'PLAN_NOT_FOUND', 'The requested membership plan is unavailable.');
    }

    const existing = await PaymentModel.findOne({
      userId: ownerId,
      idempotencyKey: input.idempotencyKey,
    }).lean<LeanPayment>();
    if (existing) {
      if (existing.providerOrderId === null) {
        throw new AppError(
          409,
          'CHECKOUT_IN_PROGRESS',
          'A checkout with this key is still being created. Please retry shortly.',
        );
      }
      if (existing.status !== 'created' && existing.status !== 'authorized') {
        throw new AppError(
          409,
          'IDEMPOTENCY_KEY_ALREADY_USED',
          'This checkout has already been completed.',
        );
      }
      return {
        paymentId: existing._id.toString(),
        providerOrderId: existing.providerOrderId,
        amountPaise: existing.amountPaise,
        currency: BILLING_CURRENCY,
        razorpayKeyId: this.razorpay.publishableKeyId ?? '',
        planCode: existing.planCodeSnapshot ?? plan.code,
        planName: existing.planNameSnapshot ?? plan.name,
      };
    }

    let payment;
    try {
      payment = await PaymentModel.create({
        userId: ownerId,
        subscriptionId: null,
        planId: plan._id,
        planCodeSnapshot: plan.code,
        planNameSnapshot: plan.name,
        // Authoritative amount: taken from the plan record, not the request.
        amountPaise: plan.amountPaise,
        currency: BILLING_CURRENCY,
        status: 'created',
        provider: 'razorpay',
        idempotencyKey: input.idempotencyKey,
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new AppError(
          409,
          'IDEMPOTENCY_KEY_ALREADY_USED',
          'A checkout with this key already exists.',
        );
      }
      throw err;
    }

    let order;
    try {
      order = await this.razorpay.createOrder({
        amountPaise: plan.amountPaise,
        currency: BILLING_CURRENCY,
        receipt: payment._id.toString(),
        notes: { planCode: plan.code, paymentId: payment._id.toString() },
        idempotencyKey: input.idempotencyKey,
      });
    } catch (err) {
      // A local row with no provider order is unusable; remove it so the key
      // can be retried rather than permanently poisoned.
      await PaymentModel.deleteOne({ _id: payment._id, status: 'created', providerOrderId: null });
      throw err;
    }

    if (order.amount !== plan.amountPaise || order.currency !== BILLING_CURRENCY) {
      await PaymentModel.deleteOne({ _id: payment._id, status: 'created' });
      this.logger?.error(
        { paymentId: payment._id.toString(), expectedPaise: plan.amountPaise },
        'Razorpay order amount did not match the plan snapshot; order discarded',
      );
      throw new AppError(
        502,
        'PAYMENT_PROVIDER_ERROR',
        'The payment provider returned an unexpected order. Please try again.',
      );
    }

    await PaymentModel.updateOne({ _id: payment._id }, { $set: { providerOrderId: order.id } });

    await this.auditLogService.record({
      actorUserId: ownerId,
      action: 'MEMBER_CHECKOUT_ORDER_CREATED',
      targetType: 'payment',
      targetId: payment._id.toString(),
      metadata: { planCode: plan.code, amountPaise: plan.amountPaise, currency: BILLING_CURRENCY },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return {
      paymentId: payment._id.toString(),
      providerOrderId: order.id,
      amountPaise: plan.amountPaise,
      currency: BILLING_CURRENCY,
      razorpayKeyId: this.razorpay.publishableKeyId ?? '',
      planCode: plan.code,
      planName: plan.name,
    };
  }

  /**
   * Verifies a Standard Checkout callback.
   *
   * Three independent checks must all pass before anything is marked captured:
   * the HMAC over `order_id|payment_id`, ownership of the local payment row,
   * and a server-side read of the payment from Razorpay confirming both
   * capture and the exact snapshotted amount. The browser's claim alone is
   * never sufficient.
   */
  async verifyCheckout(
    userId: string,
    input: VerifyCheckoutInput,
    meta: RequestMetaContext,
  ): Promise<{ payment: PaymentDto; subscription: SubscriptionDto | null }> {
    const ownerId = await this.resolveMemberObjectId(userId);

    const keySecret = this.env.RAZORPAY_KEY_SECRET;
    if (typeof keySecret !== 'string') {
      throw new AppError(
        503,
        'PAYMENTS_NOT_CONFIGURED',
        'Online payments are not available at the moment.',
      );
    }

    const payment = await PaymentModel.findOne({
      userId: ownerId,
      providerOrderId: input.razorpayOrderId,
    });
    if (!payment) {
      throw new AppError(404, 'PAYMENT_NOT_FOUND', 'No matching checkout was found.');
    }

    const signatureOk = verifyCheckoutSignature(
      input.razorpayOrderId,
      input.razorpayPaymentId,
      input.razorpaySignature,
      keySecret,
    );
    if (!signatureOk) {
      await this.auditLogService.record({
        actorUserId: ownerId,
        action: 'PAYMENT_SIGNATURE_VERIFICATION_FAILED',
        targetType: 'payment',
        targetId: payment._id.toString(),
        metadata: { reason: 'checkout_signature_mismatch' },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      throw new AppError(
        400,
        'PAYMENT_SIGNATURE_INVALID',
        'The payment confirmation could not be verified.',
      );
    }

    // Already settled by the webhook: return the authoritative state.
    if (payment.status === 'captured' || payment.status === 'refunded') {
      const subscription = payment.subscriptionId
        ? await SubscriptionModel.findById(payment.subscriptionId).lean<LeanSubscription>()
        : null;
      return {
        payment: toPaymentDto(payment.toObject() as LeanPayment),
        subscription: subscription ? toSubscriptionDto(subscription) : null,
      };
    }

    const providerPayment = await this.razorpay.fetchPayment(input.razorpayPaymentId);
    if (
      providerPayment.order_id !== input.razorpayOrderId ||
      providerPayment.amount !== payment.amountPaise ||
      providerPayment.currency !== BILLING_CURRENCY
    ) {
      this.logger?.error(
        { paymentId: payment._id.toString(), reason: 'provider_mismatch' },
        'Razorpay payment did not match the stored order snapshot',
      );
      throw new AppError(
        400,
        'PAYMENT_VERIFICATION_MISMATCH',
        'The payment details do not match this order.',
      );
    }
    if (providerPayment.status !== 'captured') {
      throw new AppError(
        409,
        'PAYMENT_NOT_CAPTURED',
        'This payment has not been captured by the provider yet.',
      );
    }

    const result = await this.applyCapturedPayment(
      payment._id,
      input.razorpayPaymentId,
      'checkout_callback',
      providerPayment.method,
    );

    await this.auditLogService.record({
      actorUserId: ownerId,
      action: 'MEMBER_PAYMENT_VERIFIED',
      targetType: 'payment',
      targetId: payment._id.toString(),
      metadata: { verifiedBy: 'checkout_callback', amountPaise: payment.amountPaise },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return result;
  }

  /**
   * Marks a payment captured and grants or renews the membership.
   *
   * The status transition is conditional on the row *not* already being
   * captured, so a webhook and a checkout callback racing for the same payment
   * produce exactly one activation: the second `findOneAndUpdate` matches
   * nothing and the method short-circuits to the stored state.
   */
  private async applyCapturedPayment(
    paymentId: Types.ObjectId,
    providerPaymentId: string,
    verifiedBy: 'checkout_callback' | 'webhook',
    method: string | null,
  ): Promise<{ payment: PaymentDto; subscription: SubscriptionDto | null }> {
    const now = new Date();

    const claimed = await PaymentModel.findOneAndUpdate(
      { _id: paymentId, status: { $in: ['created', 'authorized'] } },
      {
        $set: {
          status: 'captured' satisfies PaymentStatus,
          providerPaymentId,
          signatureVerifiedAt: now,
          verifiedBy,
          method,
          capturedAt: now,
          failureCode: null,
          failureSource: null,
        },
      },
      { returnDocument: 'after', runValidators: true },
    ).lean<LeanPayment>();

    if (!claimed) {
      const current = await PaymentModel.findById(paymentId).lean<LeanPayment>();
      if (!current) {
        throw new AppError(404, 'PAYMENT_NOT_FOUND', 'No matching payment was found.');
      }
      const subscription = current.subscriptionId
        ? await SubscriptionModel.findById(current.subscriptionId).lean<LeanSubscription>()
        : null;
      return {
        payment: toPaymentDto(current),
        subscription: subscription ? toSubscriptionDto(subscription) : null,
      };
    }

    const intervalMonths = claimed.planId
      ? ((await MembershipPlanModel.findById(claimed.planId).select('intervalMonths').lean())
          ?.intervalMonths ?? 1)
      : 1;

    const subscription = await this.grantOrExtendSubscription(claimed, intervalMonths, now);

    await PaymentModel.updateOne(
      { _id: claimed._id },
      { $set: { subscriptionId: subscription._id } },
    );
    await SubscriptionModel.updateOne(
      { _id: subscription._id },
      { $set: { latestPaymentId: claimed._id } },
    );

    const refreshed = await PaymentModel.findById(claimed._id).lean<LeanPayment>();
    return {
      payment: toPaymentDto(refreshed ?? claimed),
      subscription: toSubscriptionDto(subscription),
    };
  }

  /**
   * Starts a paid period, or extends the one already running (renewal).
   *
   * An existing trial is superseded: the paid period begins immediately and the
   * trial record is closed, so a member never holds two entitling subscriptions
   * — which the partial unique index would reject anyway.
   */
  private async grantOrExtendSubscription(
    payment: LeanPayment,
    intervalMonths: number,
    now: Date,
  ): Promise<LeanSubscription> {
    const existing = await SubscriptionModel.findOne({
      userId: payment.userId,
      status: { $in: ['trialing', 'active', 'past_due'] },
    });

    if (existing && existing.kind === 'paid_order' && existing.status === 'active') {
      // Renewal: extend from the current period end when it is still in the
      // future, so a member is never charged for days they already hold.
      const base =
        existing.currentPeriodEnd && existing.currentPeriodEnd > now
          ? existing.currentPeriodEnd
          : now;
      const updated = await SubscriptionModel.findOneAndUpdate(
        { _id: existing._id },
        {
          $set: {
            status: 'active',
            planId: payment.planId,
            planCodeSnapshot: payment.planCodeSnapshot,
            planNameSnapshot: payment.planNameSnapshot,
            amountPaiseSnapshot: payment.amountPaise,
            intervalMonthsSnapshot: intervalMonths,
            currentPeriodEnd: addMonths(base, intervalMonths),
            cancelAtPeriodEnd: false,
            cancelledAt: null,
            cancellationReason: null,
            expiredAt: null,
          },
        },
        { returnDocument: 'after', runValidators: true },
      ).lean<LeanSubscription>();
      if (!updated) {
        throw new AppError(500, 'SUBSCRIPTION_UPDATE_FAILED', 'Could not update the subscription.');
      }
      return updated;
    }

    if (existing) {
      // Close out a trial (or past_due record) before the paid period starts.
      await SubscriptionModel.updateOne(
        { _id: existing._id },
        { $set: { status: 'expired', expiredAt: now } },
      );
    }

    const created = await SubscriptionModel.create({
      userId: payment.userId,
      planId: payment.planId,
      planCodeSnapshot: payment.planCodeSnapshot,
      planNameSnapshot: payment.planNameSnapshot,
      amountPaiseSnapshot: payment.amountPaise,
      intervalMonthsSnapshot: intervalMonths,
      kind: 'paid_order',
      status: 'active',
      currentPeriodStart: now,
      currentPeriodEnd: addMonths(now, intervalMonths),
      activatedAt: now,
      latestPaymentId: payment._id,
    });

    return created.toObject() as LeanSubscription;
  }

  /**
   * Processes a provider webhook.
   *
   * Order matters: the signature is checked against the raw body *before* the
   * payload is parsed, and the event id is persisted under a unique index
   * before any state changes, so a replayed delivery is recorded as a duplicate
   * and does nothing. An invalid signature is recorded and rejected — it never
   * reaches the handlers.
   */
  async handleWebhook(
    rawBody: string,
    signatureHeader: string | null,
    eventIdHeader: string | null,
  ): Promise<WebhookProcessingResult> {
    const secret = this.env.RAZORPAY_WEBHOOK_SECRET;
    if (typeof secret !== 'string') {
      throw new AppError(
        503,
        'PAYMENTS_NOT_CONFIGURED',
        'Payment webhooks are not configured for this deployment.',
      );
    }

    const signatureValid = verifyWebhookSignature(rawBody, signatureHeader, secret);
    const payloadDigest = sha256Hex(rawBody);

    if (!signatureValid) {
      this.logger?.warn(
        { provider: 'razorpay', payloadDigest, eventId: eventIdHeader },
        'Rejected a payment webhook with an invalid signature',
      );
      // Not recorded against the unique event id: an attacker could otherwise
      // burn a legitimate event id and make the real delivery look duplicate.
      throw new AppError(
        401,
        'WEBHOOK_SIGNATURE_INVALID',
        'Webhook signature verification failed.',
      );
    }

    let parsed: {
      event?: string;
      payload?: {
        payment?: { entity?: Record<string, unknown> };
        refund?: { entity?: Record<string, unknown> };
      };
    };
    try {
      parsed = JSON.parse(rawBody) as typeof parsed;
    } catch {
      throw new AppError(400, 'WEBHOOK_PAYLOAD_INVALID', 'Webhook payload is not valid JSON.');
    }

    const eventType = typeof parsed.event === 'string' ? parsed.event : 'unknown';
    // Razorpay guarantees `x-razorpay-event-id` is unique per event. Falling
    // back to the body digest still dedupes an exact redelivery.
    const eventId =
      typeof eventIdHeader === 'string' && eventIdHeader.trim().length > 0
        ? eventIdHeader.trim().slice(0, 200)
        : `digest:${payloadDigest}`;

    let eventRecord;
    try {
      eventRecord = await PaymentWebhookEventModel.create({
        provider: 'razorpay',
        eventId,
        eventType,
        payloadDigest,
        signatureValid: true,
        processingStatus: 'received',
        receivedAt: new Date(),
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        return {
          accepted: true,
          duplicate: true,
          eventId,
          eventType,
          action: 'duplicate_ignored',
        };
      }
      throw err;
    }

    if (!HANDLED_WEBHOOK_EVENTS.has(eventType)) {
      await PaymentWebhookEventModel.updateOne(
        { _id: eventRecord._id },
        {
          $set: {
            processingStatus: 'ignored',
            processingNote: 'Event type is not handled by this application.',
            processedAt: new Date(),
          },
        },
      );
      return { accepted: true, duplicate: false, eventId, eventType, action: 'ignored' };
    }

    try {
      const action = await this.applyWebhookEvent(eventType, parsed, eventRecord._id);
      return { accepted: true, duplicate: false, eventId, eventType, action };
    } catch (err) {
      await PaymentWebhookEventModel.updateOne(
        { _id: eventRecord._id },
        {
          $set: {
            processingStatus: 'failed',
            processingNote:
              err instanceof AppError ? err.code : (err as Error).name || 'ProcessingError',
            processedAt: new Date(),
          },
        },
      );
      throw err;
    }
  }

  private async applyWebhookEvent(
    eventType: string,
    parsed: {
      payload?: {
        payment?: { entity?: Record<string, unknown> };
        refund?: { entity?: Record<string, unknown> };
      };
    },
    eventRecordId: Types.ObjectId,
  ): Promise<string> {
    const now = new Date();
    const markProcessed = async (
      action: string,
      related?: {
        paymentId?: Types.ObjectId;
        subscriptionId?: Types.ObjectId;
        userId?: Types.ObjectId;
      },
    ): Promise<string> => {
      await PaymentWebhookEventModel.updateOne(
        { _id: eventRecordId },
        {
          $set: {
            processingStatus: 'processed',
            processingNote: action,
            processedAt: now,
            relatedPaymentId: related?.paymentId ?? null,
            relatedSubscriptionId: related?.subscriptionId ?? null,
            relatedUserId: related?.userId ?? null,
          },
        },
      );
      return action;
    };

    if (eventType.startsWith('payment.')) {
      const entity = parsed.payload?.payment?.entity;
      const providerPaymentId = typeof entity?.id === 'string' ? entity.id : null;
      const providerOrderId = typeof entity?.order_id === 'string' ? entity.order_id : null;
      const amount = typeof entity?.amount === 'number' ? entity.amount : null;
      const method = typeof entity?.method === 'string' ? entity.method : null;

      if (!providerPaymentId || !providerOrderId) {
        return markProcessed('missing_payment_identifiers');
      }

      const payment = await PaymentModel.findOne({ providerOrderId }).lean<LeanPayment>();
      if (!payment) {
        // An order this deployment never created. Recorded, not acted on.
        return markProcessed('unknown_order');
      }
      if (amount !== null && amount !== payment.amountPaise) {
        this.logger?.error(
          { paymentId: payment._id.toString(), reason: 'webhook_amount_mismatch' },
          'Webhook reported an amount that does not match the stored order',
        );
        return markProcessed('amount_mismatch', { paymentId: payment._id, userId: payment.userId });
      }

      if (eventType === 'payment.captured') {
        const result = await this.applyCapturedPayment(
          payment._id,
          providerPaymentId,
          'webhook',
          method,
        );
        await this.auditLogService.record({
          actorUserId: null,
          action: 'PAYMENT_CAPTURED_VIA_WEBHOOK',
          targetType: 'payment',
          targetId: payment._id.toString(),
          metadata: { amountPaise: payment.amountPaise, currency: BILLING_CURRENCY },
        });
        return markProcessed('payment_captured', {
          paymentId: payment._id,
          userId: payment.userId,
          ...(result.subscription
            ? { subscriptionId: new Types.ObjectId(result.subscription.id) }
            : {}),
        });
      }

      if (eventType === 'payment.authorized') {
        await PaymentModel.updateOne(
          { _id: payment._id, status: 'created' },
          {
            $set: {
              status: 'authorized',
              providerPaymentId,
              signatureVerifiedAt: now,
              verifiedBy: 'webhook',
              method,
            },
          },
        );
        return markProcessed('payment_authorized', {
          paymentId: payment._id,
          userId: payment.userId,
        });
      }

      if (eventType === 'payment.failed') {
        const errorCode = typeof entity?.error_code === 'string' ? entity.error_code : null;
        const errorSource = typeof entity?.error_source === 'string' ? entity.error_source : null;
        // A captured payment is never downgraded by a later failure event.
        await PaymentModel.updateOne(
          { _id: payment._id, status: { $in: ['created', 'authorized'] } },
          {
            $set: {
              status: 'failed',
              providerPaymentId,
              failureCode: errorCode,
              failureSource: errorSource,
              signatureVerifiedAt: now,
              verifiedBy: 'webhook',
            },
          },
        );
        await this.auditLogService.record({
          actorUserId: null,
          action: 'PAYMENT_FAILED_VIA_WEBHOOK',
          targetType: 'payment',
          targetId: payment._id.toString(),
          metadata: { failureCode: errorCode },
        });
        return markProcessed('payment_failed', {
          paymentId: payment._id,
          userId: payment.userId,
        });
      }

      return markProcessed('payment_event_ignored', {
        paymentId: payment._id,
        userId: payment.userId,
      });
    }

    // refund.*
    const refund = parsed.payload?.refund?.entity;
    const refundId = typeof refund?.id === 'string' ? refund.id : null;
    const refundPaymentId = typeof refund?.payment_id === 'string' ? refund.payment_id : null;
    const refundAmount = typeof refund?.amount === 'number' ? refund.amount : 0;
    const refundStatus = typeof refund?.status === 'string' ? refund.status : 'unknown';

    if (!refundId || !refundPaymentId) {
      return markProcessed('missing_refund_identifiers');
    }

    const payment = await PaymentModel.findOne({
      providerPaymentId: refundPaymentId,
    }).lean<LeanPayment>();
    if (!payment) {
      return markProcessed('unknown_refund_payment');
    }

    if (payment.refunds.some((entry) => entry.providerRefundId === refundId)) {
      return markProcessed('refund_already_recorded', {
        paymentId: payment._id,
        userId: payment.userId,
      });
    }

    if (eventType === 'refund.failed') {
      return markProcessed('refund_failed', { paymentId: payment._id, userId: payment.userId });
    }

    const totalRefunded = payment.refundedAmountPaise + refundAmount;
    await PaymentModel.updateOne(
      { _id: payment._id },
      {
        $push: {
          refunds: {
            providerRefundId: refundId,
            amountPaise: refundAmount,
            status: refundStatus,
            createdAt: now,
          },
        },
        $set: {
          refundedAmountPaise: totalRefunded,
          status: totalRefunded >= payment.amountPaise ? 'refunded' : 'partially_refunded',
        },
      },
    );

    await this.auditLogService.record({
      actorUserId: null,
      action: 'PAYMENT_REFUND_RECORDED',
      targetType: 'payment',
      targetId: payment._id.toString(),
      metadata: { amountPaise: refundAmount, refundStatus },
    });

    return markProcessed('refund_recorded', {
      paymentId: payment._id,
      userId: payment.userId,
    });
  }

  /**
   * Cancels the member's current subscription.
   *
   * Policy (provisional, pending OD-04 confirmation): a paid period is
   * cancelled at period end so the member keeps the days already paid for; a
   * trial is ended immediately because no money changed hands. Either way the
   * single trial entitlement stays consumed.
   */
  async cancelSubscription(
    userId: string,
    input: CancelSubscriptionInput,
    meta: RequestMetaContext,
  ): Promise<{ subscription: SubscriptionDto }> {
    const ownerId = await this.resolveMemberObjectId(userId);
    const now = new Date();

    const subscription = await SubscriptionModel.findOne({
      userId: ownerId,
      status: { $in: ['trialing', 'active', 'past_due'] },
    });
    if (!subscription) {
      throw new AppError(
        404,
        'NO_ACTIVE_SUBSCRIPTION',
        'There is no active subscription to cancel.',
      );
    }
    if (subscription.cancelAtPeriodEnd) {
      throw new AppError(
        409,
        'CANCELLATION_ALREADY_SCHEDULED',
        'This subscription is already scheduled for cancellation.',
      );
    }

    const immediate = subscription.kind === 'trial_internal';
    const updated = await SubscriptionModel.findOneAndUpdate(
      { _id: subscription._id, status: { $in: ['trialing', 'active', 'past_due'] } },
      {
        $set: immediate
          ? {
              status: 'cancelled',
              cancelAtPeriodEnd: false,
              cancelledAt: now,
              cancellationReason: input.reason ?? null,
              currentPeriodEnd: now,
              trialEndsAt: now,
            }
          : {
              cancelAtPeriodEnd: true,
              cancelledAt: now,
              cancellationReason: input.reason ?? null,
            },
      },
      { returnDocument: 'after', runValidators: true },
    ).lean<LeanSubscription>();

    if (!updated) {
      throw new AppError(
        409,
        'CANCELLATION_CONFLICT',
        'The subscription changed during cancellation.',
      );
    }

    await this.auditLogService.record({
      actorUserId: ownerId,
      action: 'MEMBER_SUBSCRIPTION_CANCELLED',
      targetType: 'subscription',
      targetId: updated._id.toString(),
      metadata: { immediate, kind: updated.kind },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return { subscription: toSubscriptionDto(updated) };
  }

  async listPayments(
    userId: string,
    query: ListBillingHistoryQuery,
  ): Promise<{ payments: PaymentDto[]; pagination: PaginationMeta }> {
    const ownerId = await this.resolveMemberObjectId(userId);
    const skip = (query.page - 1) * query.limit;
    const [docs, totalItems] = await Promise.all([
      PaymentModel.find({ userId: ownerId })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(query.limit)
        .lean<LeanPayment[]>(),
      PaymentModel.countDocuments({ userId: ownerId }),
    ]);
    return {
      payments: docs.map((doc) => toPaymentDto(doc)),
      pagination: {
        page: query.page,
        limit: query.limit,
        totalItems,
        totalPages: Math.max(1, Math.ceil(totalItems / query.limit)),
      },
    };
  }

  async listSubscriptions(
    userId: string,
    query: ListBillingHistoryQuery,
  ): Promise<{ subscriptions: SubscriptionDto[]; pagination: PaginationMeta }> {
    const ownerId = await this.resolveMemberObjectId(userId);
    const skip = (query.page - 1) * query.limit;
    const [docs, totalItems] = await Promise.all([
      SubscriptionModel.find({ userId: ownerId })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(query.limit)
        .lean<LeanSubscription[]>(),
      SubscriptionModel.countDocuments({ userId: ownerId }),
    ]);
    return {
      subscriptions: docs.map((doc) => toSubscriptionDto(doc)),
      pagination: {
        page: query.page,
        limit: query.limit,
        totalItems,
        totalPages: Math.max(1, Math.ceil(totalItems / query.limit)),
      },
    };
  }
}
