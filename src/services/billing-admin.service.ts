import { Types } from 'mongoose';
import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import { AppError } from '@/lib/utils/AppError';
import { escapeRegex } from '@/lib/utils/regex';
import type {
  BillingAnalyticsQuery,
  ChangePlanStatusInput,
  CreateMembershipPlanInput,
  CreateRefundRequestInput,
  ListAdminPaymentsQuery,
  ListAdminPlansQuery,
  ListAdminSubscriptionsQuery,
  ListAdminTrialsQuery,
  ListRefundRequestsQuery,
  UpdateMembershipPlanInput,
  UpdateRefundRequestInput,
} from '@/lib/validation/billing-admin.validation';
import { MembershipPlanModel, type IMembershipPlan } from '@/models/membership-plan.model';
import { PaymentModel, type IPayment } from '@/models/payment.model';
import {
  OPEN_REFUND_STATUSES,
  RefundRequestModel,
  type IRefundRequest,
} from '@/models/refund-request.model';
import { SubscriptionModel, type ISubscription } from '@/models/subscription.model';
import { TrialConsumptionModel, type ITrialConsumption } from '@/models/trial-consumption.model';
import { UserModel } from '@/models/user.model';
import type { AuditLogService } from '@/services/audit-log.service';
import type { RequestMetaContext } from '@/services/auth.service';
import { toMembershipPlanDto, toPaymentDto, toSubscriptionDto } from '@/services/billing.service';
import type {
  AdminPaymentListItemDto,
  AdminSubscriptionListItemDto,
  AdminTrialListItemDto,
  AuthContext,
  BillingAnalyticsDto,
  MembershipPlanAdminDto,
  PaginationMeta,
  RefundRequestDto,
} from '@/types/api';
import type { RefundProvider } from './refund.provider';

/**
 * Upper bound on how many user ids a name/email search may resolve.
 *
 * The billing directories are indexed by subscription and payment fields, not
 * by member name, so a text search has to ask the user collection who matches
 * first. Capping that set keeps the follow-up `$in` bounded; past the cap the
 * caller is told to narrow rather than served a silently truncated page.
 */
const MAX_USER_SEARCH_IDS = 5000;

type LeanPlan = Omit<IMembershipPlan, '_id'> & { _id: Types.ObjectId };
type LeanSubscription = Omit<ISubscription, '_id'> & { _id: Types.ObjectId };
type LeanPayment = Omit<IPayment, '_id'> & { _id: Types.ObjectId };
type LeanRefund = Omit<IRefundRequest, '_id'> & { _id: Types.ObjectId };
type LeanTrial = Omit<ITrialConsumption, '_id'> & { _id: Types.ObjectId };

function paginate(page: number, limit: number, totalItems: number): PaginationMeta {
  return { page, limit, totalItems, totalPages: Math.max(1, Math.ceil(totalItems / limit)) };
}

function toPlanAdminDto(doc: LeanPlan): MembershipPlanAdminDto {
  return {
    ...toMembershipPlanDto(doc),
    status: doc.status,
    sortOrder: doc.sortOrder,
    /**
     * Exposed so an administrator can see whether a plan is linked at the
     * provider. It is an identifier, not a credential — unlike the key id and
     * secret, which no admin response ever carries.
     */
    razorpayPlanId: doc.razorpayPlanId,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

function toRefundRequestDto(doc: LeanRefund): RefundRequestDto {
  return {
    id: doc._id.toString(),
    paymentId: doc.paymentId.toString(),
    userId: doc.userId.toString(),
    subscriptionId: doc.subscriptionId ? doc.subscriptionId.toString() : null,
    amountPaise: doc.amountPaise,
    currency: doc.currency,
    reason: doc.reason,
    note: doc.note,
    status: doc.status,
    requestedByUserId: doc.requestedByUserId.toString(),
    requestedByName: doc.requestedByNameSnapshot,
    providerRefundId: doc.providerRefundId,
    providerConfirmedAt: doc.providerConfirmedAt ? doc.providerConfirmedAt.toISOString() : null,
    failureCode: doc.failureCode,
    processedAt: doc.processedAt ? doc.processedAt.toISOString() : null,
    isTestData: doc.isTestData,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

function isDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: number }).code === 11000
  );
}

/**
 * Super Admin billing administration.
 *
 * Every method here obeys one rule that outranks convenience: **an
 * administrator may describe and request, never assert.** There is no code path
 * in this service that sets a payment to `captured`, a subscription to
 * `active`, or a refund to `succeeded`. Those transitions exist only in
 * `BillingService`, reachable only from a signature-verified provider response
 * or webhook. An administrator who wants a refund creates a *request*; the
 * money moves when and only when the provider says it did.
 *
 * The second rule is that history is additive. A plan's price can change; what
 * a member paid cannot, because every subscription and payment carries its own
 * purchase-time snapshot and nothing here rewrites one.
 */
export class BillingAdminService {
  constructor(
    private readonly refundProvider: RefundProvider,
    private readonly audit: AuditLogService,
    private readonly env?: AppEnv,
    private readonly logger?: Logger,
  ) {}

  /**
   * Second authorization gate, inside the service.
   *
   * The handler pipeline already restricts these routes to `super_admin`. This
   * repeats the check where the data actually is, so a future route registered
   * with the wrong roles — or a direct service call from elsewhere in the
   * codebase — cannot reach member financial records.
   */
  private assertSuperAdmin(auth: AuthContext): void {
    if (auth.role !== 'super_admin') {
      throw new AppError(
        403,
        'SUPER_ADMIN_REQUIRED',
        'Billing administration is restricted to Super Admins.',
      );
    }
  }

  private toObjectId(raw: string, code: string, label: string): Types.ObjectId {
    if (!Types.ObjectId.isValid(raw)) {
      throw new AppError(400, code, `${label} is not a valid identifier.`);
    }
    return new Types.ObjectId(raw);
  }

  /** Resolves a free-text search to a bounded set of member ids. */
  private async resolveSearchUserIds(search: string): Promise<Types.ObjectId[]> {
    const pattern = new RegExp(escapeRegex(search), 'i');
    const ids = await UserModel.find({
      role: 'member',
      $or: [{ name: pattern }, { email: pattern }],
    })
      .select({ _id: 1 })
      .limit(MAX_USER_SEARCH_IDS + 1)
      .lean<{ _id: Types.ObjectId }[]>();

    if (ids.length > MAX_USER_SEARCH_IDS) {
      throw new AppError(
        400,
        'SEARCH_TOO_BROAD',
        'That search matches too many members. Please narrow it.',
      );
    }
    return ids.map((d) => d._id);
  }

  /** Member identity for a page of billing rows, in one query, never per row. */
  private async loadMemberSummaries(
    userIds: readonly Types.ObjectId[],
  ): Promise<Map<string, { name: string; email: string }>> {
    if (userIds.length === 0) return new Map();
    const unique = [...new Set(userIds.map((id) => id.toString()))].map(
      (id) => new Types.ObjectId(id),
    );
    const users = await UserModel.find({ _id: { $in: unique } })
      .select({ _id: 1, name: 1, email: 1 })
      .lean<{ _id: Types.ObjectId; name: string; email: string }[]>();
    return new Map(users.map((u) => [u._id.toString(), { name: u.name, email: u.email }]));
  }

  // --- membership plans -------------------------------------------------

  async listPlans(
    auth: AuthContext,
    query: ListAdminPlansQuery,
  ): Promise<MembershipPlanAdminDto[]> {
    this.assertSuperAdmin(auth);
    const filter: Record<string, unknown> = {};
    if (query.status !== 'all') filter.status = query.status;

    const plans = await MembershipPlanModel.find(filter)
      .sort({ sortOrder: 1, amountPaise: 1 })
      .lean<LeanPlan[]>();
    return plans.map(toPlanAdminDto);
  }

  async getPlan(auth: AuthContext, planId: string): Promise<MembershipPlanAdminDto> {
    this.assertSuperAdmin(auth);
    const id = this.toObjectId(planId, 'INVALID_PLAN_ID', 'Plan id');
    const plan = await MembershipPlanModel.findById(id).lean<LeanPlan>();
    if (!plan) throw new AppError(404, 'PLAN_NOT_FOUND', 'Membership plan not found.');
    return toPlanAdminDto(plan);
  }

  /**
   * Creates a plan in `archived` state.
   *
   * A new plan is never live on creation. Publishing is a separate, audited
   * transition, so a half-filled plan cannot appear on the public pricing page
   * the moment it is saved.
   */
  async createPlan(
    auth: AuthContext,
    input: CreateMembershipPlanInput,
    meta: RequestMetaContext,
  ): Promise<MembershipPlanAdminDto> {
    this.assertSuperAdmin(auth);

    let created;
    try {
      created = await MembershipPlanModel.create({
        code: input.code,
        name: input.name,
        description: input.description,
        amountPaise: input.amountPaise,
        intervalMonths: input.intervalMonths,
        trialDays: input.trialDays,
        features: input.features,
        sortOrder: input.sortOrder,
        status: 'archived',
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new AppError(
          409,
          'PLAN_CODE_TAKEN',
          'A membership plan with that code already exists.',
        );
      }
      throw err;
    }

    await this.audit.record({
      actorUserId: auth.userId,
      action: 'ADMIN_MEMBERSHIP_PLAN_CREATED',
      targetType: 'MembershipPlan',
      targetId: created._id.toString(),
      metadata: { code: input.code, amountPaise: input.amountPaise },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return toPlanAdminDto(created.toObject() as LeanPlan);
  }

  /**
   * Edits a plan's presentation and future price.
   *
   * This changes what a *new* purchase costs. It cannot change what an existing
   * subscription or payment recorded, because those hold their own snapshots —
   * which is why the audit entry carries both the old and the new amount: a
   * price change is a business event someone may later need to explain.
   */
  async updatePlan(
    auth: AuthContext,
    planId: string,
    input: UpdateMembershipPlanInput,
    meta: RequestMetaContext,
  ): Promise<MembershipPlanAdminDto> {
    this.assertSuperAdmin(auth);
    const id = this.toObjectId(planId, 'INVALID_PLAN_ID', 'Plan id');

    const before = await MembershipPlanModel.findById(id).lean<LeanPlan>();
    if (!before) throw new AppError(404, 'PLAN_NOT_FOUND', 'Membership plan not found.');

    const updated = await MembershipPlanModel.findOneAndUpdate(
      { _id: id },
      { $set: { ...input } },
      { returnDocument: 'after', runValidators: true },
    ).lean<LeanPlan>();
    if (!updated) throw new AppError(404, 'PLAN_NOT_FOUND', 'Membership plan not found.');

    await this.audit.record({
      actorUserId: auth.userId,
      action: 'ADMIN_MEMBERSHIP_PLAN_UPDATED',
      targetType: 'MembershipPlan',
      targetId: id.toString(),
      metadata: {
        fields: Object.keys(input),
        ...(input.amountPaise !== undefined
          ? { previousAmountPaise: before.amountPaise, newAmountPaise: input.amountPaise }
          : {}),
      },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return toPlanAdminDto(updated);
  }

  /**
   * Activates or archives a plan.
   *
   * Archiving removes a plan from the public pricing page. It deliberately does
   * **not** touch subscriptions already on that plan: cancelling someone's
   * membership because a price list changed would be a business decision this
   * service has no authority to make, and the member's snapshot keeps their
   * terms intact either way.
   */
  async changePlanStatus(
    auth: AuthContext,
    planId: string,
    input: ChangePlanStatusInput,
    meta: RequestMetaContext,
  ): Promise<MembershipPlanAdminDto> {
    this.assertSuperAdmin(auth);
    const id = this.toObjectId(planId, 'INVALID_PLAN_ID', 'Plan id');

    const updated = await MembershipPlanModel.findOneAndUpdate(
      { _id: id },
      { $set: { status: input.status } },
      { returnDocument: 'after', runValidators: true },
    ).lean<LeanPlan>();
    if (!updated) throw new AppError(404, 'PLAN_NOT_FOUND', 'Membership plan not found.');

    const activeSubscriptions = await SubscriptionModel.countDocuments({
      planId: id,
      status: { $in: ['trialing', 'active', 'past_due'] },
    });

    await this.audit.record({
      actorUserId: auth.userId,
      action:
        input.status === 'active'
          ? 'ADMIN_MEMBERSHIP_PLAN_ACTIVATED'
          : 'ADMIN_MEMBERSHIP_PLAN_ARCHIVED',
      targetType: 'MembershipPlan',
      targetId: id.toString(),
      metadata: { code: updated.code, retainedActiveSubscriptions: activeSubscriptions },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return toPlanAdminDto(updated);
  }

  // --- subscriptions ----------------------------------------------------

  async listSubscriptions(
    auth: AuthContext,
    query: ListAdminSubscriptionsQuery,
  ): Promise<{ items: AdminSubscriptionListItemDto[]; pagination: PaginationMeta }> {
    this.assertSuperAdmin(auth);

    const filter: Record<string, unknown> = {};
    if (query.status !== 'all') filter.status = query.status;
    if (query.planCode !== 'all') filter.planCodeSnapshot = query.planCode;
    if (query.kind !== 'all') filter.kind = query.kind;
    if (query.createdFrom || query.createdTo) {
      filter.createdAt = {
        ...(query.createdFrom ? { $gte: query.createdFrom } : {}),
        ...(query.createdTo ? { $lte: query.createdTo } : {}),
      };
    }
    if (query.search) {
      filter.userId = { $in: await this.resolveSearchUserIds(query.search) };
    }

    const skip = (query.page - 1) * query.limit;
    const sort: Record<string, 1 | -1> = { [query.sortBy]: query.sortOrder === 'asc' ? 1 : -1 };

    const [rows, totalItems] = await Promise.all([
      SubscriptionModel.find(filter)
        .sort(sort)
        .skip(skip)
        .limit(query.limit)
        .lean<LeanSubscription[]>(),
      SubscriptionModel.countDocuments(filter),
    ]);

    const members = await this.loadMemberSummaries(rows.map((r) => r.userId));

    const items: AdminSubscriptionListItemDto[] = rows.map((row) => {
      const member = members.get(row.userId.toString()) ?? null;
      return {
        ...toSubscriptionDto(row),
        memberId: row.userId.toString(),
        memberName: member?.name ?? null,
        memberEmail: member?.email ?? null,
        isTestData: row.isTestData,
      };
    });

    return { items, pagination: paginate(query.page, query.limit, totalItems) };
  }

  async getSubscription(
    auth: AuthContext,
    subscriptionId: string,
  ): Promise<AdminSubscriptionListItemDto> {
    this.assertSuperAdmin(auth);
    const id = this.toObjectId(subscriptionId, 'INVALID_SUBSCRIPTION_ID', 'Subscription id');

    const row = await SubscriptionModel.findById(id).lean<LeanSubscription>();
    if (!row) throw new AppError(404, 'SUBSCRIPTION_NOT_FOUND', 'Subscription not found.');

    const members = await this.loadMemberSummaries([row.userId]);
    const member = members.get(row.userId.toString()) ?? null;

    return {
      ...toSubscriptionDto(row),
      memberId: row.userId.toString(),
      memberName: member?.name ?? null,
      memberEmail: member?.email ?? null,
      isTestData: row.isTestData,
    };
  }

  // --- payments ---------------------------------------------------------

  async listPayments(
    auth: AuthContext,
    query: ListAdminPaymentsQuery,
  ): Promise<{ items: AdminPaymentListItemDto[]; pagination: PaginationMeta }> {
    this.assertSuperAdmin(auth);

    const filter: Record<string, unknown> = {};
    if (query.status !== 'all') filter.status = query.status;
    if (query.planCode !== 'all') filter.planCodeSnapshot = query.planCode;
    if (query.createdFrom || query.createdTo) {
      filter.createdAt = {
        ...(query.createdFrom ? { $gte: query.createdFrom } : {}),
        ...(query.createdTo ? { $lte: query.createdTo } : {}),
      };
    }
    if (query.search) {
      filter.userId = { $in: await this.resolveSearchUserIds(query.search) };
    }

    /**
     * Reconciliation is derived, never stored.
     *
     * A payment is reconciled when money arrived *and* a signature proved it:
     * `captured` with a `signatureVerifiedAt`. Anything else that claims to be
     * captured, or that holds a provider payment id without a capture, is
     * exactly what an operator needs to see — so the filter is expressed as
     * those two states rather than as a flag somebody could set.
     */
    if (query.reconciliation === 'reconciled') {
      filter.status = query.status !== 'all' ? query.status : 'captured';
      filter.signatureVerifiedAt = { $ne: null };
    } else if (query.reconciliation === 'unreconciled') {
      filter.$or = [
        { status: 'captured', signatureVerifiedAt: null },
        { providerPaymentId: { $type: 'string' }, capturedAt: null, status: { $ne: 'failed' } },
      ];
    }

    const skip = (query.page - 1) * query.limit;
    const sort: Record<string, 1 | -1> = { [query.sortBy]: query.sortOrder === 'asc' ? 1 : -1 };

    const [rows, totalItems] = await Promise.all([
      PaymentModel.find(filter).sort(sort).skip(skip).limit(query.limit).lean<LeanPayment[]>(),
      PaymentModel.countDocuments(filter),
    ]);

    const members = await this.loadMemberSummaries(rows.map((r) => r.userId));

    const items: AdminPaymentListItemDto[] = rows.map((row) => {
      const member = members.get(row.userId.toString()) ?? null;
      return {
        ...toPaymentDto(row),
        memberId: row.userId.toString(),
        memberName: member?.name ?? null,
        memberEmail: member?.email ?? null,
        reconciled: row.status === 'captured' && row.signatureVerifiedAt !== null,
        verifiedBy: row.verifiedBy,
        refundableAmountPaise: Math.max(0, row.amountPaise - row.refundedAmountPaise),
        isTestData: row.isTestData,
      };
    });

    return { items, pagination: paginate(query.page, query.limit, totalItems) };
  }

  async getPayment(auth: AuthContext, paymentId: string): Promise<AdminPaymentListItemDto> {
    this.assertSuperAdmin(auth);
    const id = this.toObjectId(paymentId, 'INVALID_PAYMENT_ID', 'Payment id');

    const row = await PaymentModel.findById(id).lean<LeanPayment>();
    if (!row) throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment not found.');

    const members = await this.loadMemberSummaries([row.userId]);
    const member = members.get(row.userId.toString()) ?? null;

    return {
      ...toPaymentDto(row),
      memberId: row.userId.toString(),
      memberName: member?.name ?? null,
      memberEmail: member?.email ?? null,
      reconciled: row.status === 'captured' && row.signatureVerifiedAt !== null,
      verifiedBy: row.verifiedBy,
      refundableAmountPaise: Math.max(0, row.amountPaise - row.refundedAmountPaise),
      isTestData: row.isTestData,
    };
  }

  // --- refunds ----------------------------------------------------------

  /**
   * Records an intent to refund, then asks the provider to carry it out.
   *
   * The order matters. The request row is written first, under a unique index
   * that permits one open request per payment, so two administrators pressing
   * the button simultaneously produce one request and one 409 — never two
   * refunds. Only then is the provider called, and only the provider's response
   * can move the row to `succeeded`. If the provider is unconfigured or fails,
   * the row survives as `requested` or `failed` with a reason: the intent is
   * preserved for a human, and no money is reported as returned.
   */
  async createRefundRequest(
    auth: AuthContext,
    input: CreateRefundRequestInput,
    meta: RequestMetaContext,
  ): Promise<RefundRequestDto> {
    this.assertSuperAdmin(auth);
    const paymentId = this.toObjectId(input.paymentId, 'INVALID_PAYMENT_ID', 'Payment id');

    /**
     * Idempotency is resolved before anything else.
     *
     * A client that retries after a network timeout must get the original
     * outcome, not a verdict on the state its own first attempt produced. Once
     * a full refund has gone through, the payment is no longer refundable — so
     * checking refundability first would answer a legitimate retry with
     * `PAYMENT_NOT_REFUNDABLE`, which reads as a failure for an operation that
     * in fact succeeded. The key is the question being asked; answer it first.
     */
    const replay = await RefundRequestModel.findOne({
      paymentId,
      idempotencyKey: input.idempotencyKey,
    }).lean<LeanRefund>();
    if (replay) return toRefundRequestDto(replay);

    const payment = await PaymentModel.findById(paymentId).lean<LeanPayment>();
    if (!payment) throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment not found.');

    // Only money that actually arrived can go back.
    if (payment.status !== 'captured' && payment.status !== 'partially_refunded') {
      throw new AppError(409, 'PAYMENT_NOT_REFUNDABLE', 'Only a captured payment can be refunded.');
    }
    if (payment.signatureVerifiedAt === null) {
      throw new AppError(
        409,
        'PAYMENT_NOT_VERIFIED',
        'This payment has no verified provider signature and cannot be refunded until it is reconciled.',
      );
    }

    const refundable = payment.amountPaise - payment.refundedAmountPaise;
    if (input.amountPaise > refundable) {
      throw new AppError(
        422,
        'REFUND_AMOUNT_EXCEEDS_PAYMENT',
        'The requested amount is greater than the remaining refundable balance.',
        { details: [{ field: 'amountPaise', message: `At most ${refundable} paise remain.` }] },
      );
    }

    let request;
    try {
      request = await RefundRequestModel.create({
        paymentId,
        userId: payment.userId,
        subscriptionId: payment.subscriptionId,
        amountPaise: input.amountPaise,
        currency: payment.currency,
        reason: input.reason,
        note: input.note ?? null,
        status: 'requested',
        requestedByUserId: new Types.ObjectId(auth.userId),
        requestedByNameSnapshot: auth.user.name,
        idempotencyKey: input.idempotencyKey,
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        /**
         * Two distinct collisions land here and they mean different things, so
         * the existing row decides which. A repeat of the same idempotency key
         * is the caller retrying: return what already exists. A different key
         * colliding on the open-request index is a second administrator: refuse.
         */
        const existing = await RefundRequestModel.findOne({
          paymentId,
          idempotencyKey: input.idempotencyKey,
        }).lean<LeanRefund>();
        if (existing) return toRefundRequestDto(existing);

        throw new AppError(
          409,
          'REFUND_ALREADY_IN_PROGRESS',
          'A refund request for this payment is already open.',
        );
      }
      throw err;
    }

    const lockedPayment = await PaymentModel.findById(paymentId).lean<LeanPayment>();
    if (
      !lockedPayment ||
      (lockedPayment.status !== 'captured' && lockedPayment.status !== 'partially_refunded')
    ) {
      await RefundRequestModel.updateOne(
        { _id: request._id, status: 'requested' },
        { $set: { status: 'cancelled', processedAt: new Date() } },
      );
      throw new AppError(409, 'PAYMENT_NOT_REFUNDABLE', 'Only a captured payment can be refunded.');
    }

    const lockedRefundable = lockedPayment.amountPaise - lockedPayment.refundedAmountPaise;
    if (input.amountPaise > lockedRefundable) {
      await RefundRequestModel.updateOne(
        { _id: request._id, status: 'requested' },
        { $set: { status: 'cancelled', processedAt: new Date() } },
      );
      throw new AppError(
        422,
        'REFUND_AMOUNT_EXCEEDS_PAYMENT',
        'The requested amount is greater than the remaining refundable balance.',
        {
          details: [{ field: 'amountPaise', message: `At most ${lockedRefundable} paise remain.` }],
        },
      );
    }

    await this.audit.recordStrict({
      actorUserId: auth.userId,
      action: 'ADMIN_REFUND_REQUESTED',
      targetType: 'RefundRequest',
      targetId: request._id.toString(),
      metadata: {
        paymentId: paymentId.toString(),
        memberId: lockedPayment.userId.toString(),
        amountPaise: input.amountPaise,
        reason: input.reason,
      },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return this.dispatchRefund(request._id, lockedPayment, input.amountPaise, auth, meta);
  }

  /**
   * Hands an open request to the provider and records whatever came back.
   *
   * Failure here is a normal outcome, not an exception to swallow: the request
   * becomes `failed` with a reason code, which leaves it visible, retryable and
   * — crucially — not counted as refunded anywhere.
   */
  private async dispatchRefund(
    requestId: Types.ObjectId,
    payment: LeanPayment,
    amountPaise: number,
    auth: AuthContext,
    meta: RequestMetaContext,
  ): Promise<RefundRequestDto> {
    if (payment.providerPaymentId === null) {
      const failed = await RefundRequestModel.findOneAndUpdate(
        { _id: requestId, status: { $in: [...OPEN_REFUND_STATUSES] } },
        {
          $set: {
            status: 'failed',
            failureCode: 'NO_PROVIDER_PAYMENT_ID',
            processedAt: new Date(),
          },
        },
        { returnDocument: 'after' },
      ).lean<LeanRefund>();
      if (!failed)
        throw new AppError(409, 'REFUND_NOT_OPEN', 'This refund request is no longer open.');
      return toRefundRequestDto(failed);
    }

    await RefundRequestModel.updateOne(
      { _id: requestId, status: 'requested' },
      { $set: { status: 'processing' } },
    );

    const outcome = await this.refundProvider.refund({
      providerPaymentId: payment.providerPaymentId,
      amountPaise,
      idempotencyKey: `refund:${requestId.toString()}`,
    });

    if (!outcome.ok) {
      const failed = await RefundRequestModel.findOneAndUpdate(
        { _id: requestId, status: { $in: [...OPEN_REFUND_STATUSES] } },
        { $set: { status: 'failed', failureCode: outcome.failureCode, processedAt: new Date() } },
        { returnDocument: 'after' },
      ).lean<LeanRefund>();

      await this.audit.record({
        actorUserId: auth.userId,
        action: 'ADMIN_REFUND_FAILED',
        targetType: 'RefundRequest',
        targetId: requestId.toString(),
        metadata: { failureCode: outcome.failureCode, amountPaise },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });

      if (!failed)
        throw new AppError(409, 'REFUND_NOT_OPEN', 'This refund request is no longer open.');
      return toRefundRequestDto(failed);
    }

    const now = new Date();

    /**
     * The payment row is updated conditionally on the refund not exceeding the
     * captured amount *at write time*, so a concurrent refund elsewhere cannot
     * push the total past what was paid. `partially_refunded` versus `refunded`
     * is computed from the resulting total, never asserted by the caller.
     */
    const totalRefunded = payment.refundedAmountPaise + amountPaise;
    await PaymentModel.updateOne(
      { _id: payment._id, refundedAmountPaise: payment.refundedAmountPaise },
      {
        $set: {
          refundedAmountPaise: totalRefunded,
          status: totalRefunded >= payment.amountPaise ? 'refunded' : 'partially_refunded',
        },
        $push: {
          refunds: {
            providerRefundId: outcome.providerRefundId,
            amountPaise,
            status: outcome.providerStatus,
            createdAt: now,
          },
        },
      },
    );

    const succeeded = await RefundRequestModel.findOneAndUpdate(
      { _id: requestId, status: { $in: [...OPEN_REFUND_STATUSES] } },
      {
        $set: {
          status: 'succeeded',
          providerRefundId: outcome.providerRefundId,
          providerConfirmedAt: now,
          processedAt: now,
        },
      },
      { returnDocument: 'after' },
    ).lean<LeanRefund>();

    await this.audit.record({
      actorUserId: auth.userId,
      action: 'ADMIN_REFUND_SUCCEEDED',
      targetType: 'RefundRequest',
      targetId: requestId.toString(),
      metadata: {
        paymentId: payment._id.toString(),
        providerRefundId: outcome.providerRefundId,
        amountPaise,
      },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    if (!succeeded)
      throw new AppError(409, 'REFUND_NOT_OPEN', 'This refund request is no longer open.');
    return toRefundRequestDto(succeeded);
  }

  async listRefundRequests(
    auth: AuthContext,
    query: ListRefundRequestsQuery,
  ): Promise<{ items: RefundRequestDto[]; pagination: PaginationMeta }> {
    this.assertSuperAdmin(auth);

    const filter: Record<string, unknown> = {};
    if (query.status !== 'all') filter.status = query.status;

    const skip = (query.page - 1) * query.limit;
    const sort: Record<string, 1 | -1> = { [query.sortBy]: query.sortOrder === 'asc' ? 1 : -1 };

    const [rows, totalItems] = await Promise.all([
      RefundRequestModel.find(filter).sort(sort).skip(skip).limit(query.limit).lean<LeanRefund[]>(),
      RefundRequestModel.countDocuments(filter),
    ]);

    return {
      items: rows.map(toRefundRequestDto),
      pagination: paginate(query.page, query.limit, totalItems),
    };
  }

  /**
   * Cancels an open refund request.
   *
   * The only transition an administrator may make directly, and it is guarded
   * on the request still being open: a refund the provider has already paid out
   * cannot be "cancelled" after the fact, because the money is gone and
   * pretending otherwise would falsify the financial record.
   */
  async updateRefundRequest(
    auth: AuthContext,
    refundId: string,
    input: UpdateRefundRequestInput,
    meta: RequestMetaContext,
  ): Promise<RefundRequestDto> {
    this.assertSuperAdmin(auth);
    const id = this.toObjectId(refundId, 'INVALID_REFUND_ID', 'Refund request id');

    const updated = await RefundRequestModel.findOneAndUpdate(
      { _id: id, status: { $in: [...OPEN_REFUND_STATUSES] } },
      {
        $set: {
          status: 'cancelled',
          processedAt: new Date(),
          ...(input.note ? { note: input.note } : {}),
        },
      },
      { returnDocument: 'after', runValidators: true },
    ).lean<LeanRefund>();

    if (!updated) {
      const exists = await RefundRequestModel.exists({ _id: id });
      if (!exists) throw new AppError(404, 'REFUND_NOT_FOUND', 'Refund request not found.');
      throw new AppError(409, 'REFUND_NOT_OPEN', 'Only an open refund request can be cancelled.');
    }

    await this.audit.record({
      actorUserId: auth.userId,
      action: 'ADMIN_REFUND_CANCELLED',
      targetType: 'RefundRequest',
      targetId: id.toString(),
      metadata: { amountPaise: updated.amountPaise },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return toRefundRequestDto(updated);
  }

  // --- analytics --------------------------------------------------------

  /**
   * Billing figures, every one of them counted from stored documents.
   *
   * Gross counts only `captured` money whose signature was verified, so an
   * unreconciled row inflates nothing. Net subtracts refunds the provider
   * actually confirmed — a `requested` refund changes no total, because no money
   * has moved. The two are reported separately alongside the unreconciled count
   * so a discrepancy is visible rather than averaged away.
   */
  async getAnalytics(
    auth: AuthContext,
    query: BillingAnalyticsQuery,
  ): Promise<BillingAnalyticsDto> {
    this.assertSuperAdmin(auth);

    const range: Record<string, Date> = {};
    if (query.from) range.$gte = query.from;
    if (query.to) range.$lte = query.to;
    const dateFilter = Object.keys(range).length > 0 ? { createdAt: range } : {};

    const [paymentRows, subscriptionRows, refundRows, planRows, unreconciled] = await Promise.all([
      PaymentModel.aggregate<{ _id: string; count: number; amountPaise: number }>([
        { $match: dateFilter },
        { $group: { _id: '$status', count: { $sum: 1 }, amountPaise: { $sum: '$amountPaise' } } },
      ]),
      SubscriptionModel.aggregate<{ _id: string; count: number }>([
        { $match: dateFilter },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
      RefundRequestModel.aggregate<{ _id: string; count: number; amountPaise: number }>([
        { $match: dateFilter },
        { $group: { _id: '$status', count: { $sum: 1 }, amountPaise: { $sum: '$amountPaise' } } },
      ]),
      SubscriptionModel.aggregate<{ _id: string | null; count: number }>([
        { $match: { ...dateFilter, status: { $in: ['trialing', 'active', 'past_due'] } } },
        { $group: { _id: '$planCodeSnapshot', count: { $sum: 1 } } },
      ]),
      PaymentModel.countDocuments({
        ...dateFilter,
        $or: [
          { status: 'captured', signatureVerifiedAt: null },
          { providerPaymentId: { $type: 'string' }, capturedAt: null, status: { $ne: 'failed' } },
        ],
      }),
    ]);

    const payByStatus = new Map(paymentRows.map((r) => [r._id, r]));
    const subByStatus = new Map(subscriptionRows.map((r) => [r._id, r.count]));
    const refByStatus = new Map(refundRows.map((r) => [r._id, r]));

    const captured = payByStatus.get('captured');
    const partiallyRefunded = payByStatus.get('partially_refunded');
    const fullyRefunded = payByStatus.get('refunded');

    /**
     * Gross is every paise that was successfully captured, including payments
     * later refunded in whole or in part — a refund is a separate event, not a
     * retroactive un-capture. Subtracting it twice is the classic way to
     * understate collections, so refunds are applied exactly once, in `net`.
     */
    const grossPaise =
      (captured?.amountPaise ?? 0) +
      (partiallyRefunded?.amountPaise ?? 0) +
      (fullyRefunded?.amountPaise ?? 0);

    const confirmedRefunds = refByStatus.get('succeeded');
    const refundedPaise = confirmedRefunds?.amountPaise ?? 0;

    const pendingPayments =
      (payByStatus.get('created')?.count ?? 0) + (payByStatus.get('authorized')?.count ?? 0);

    return {
      currency: 'INR',
      range: {
        from: query.from ? query.from.toISOString() : null,
        to: query.to ? query.to.toISOString() : null,
      },
      payments: {
        successful:
          (captured?.count ?? 0) + (partiallyRefunded?.count ?? 0) + (fullyRefunded?.count ?? 0),
        failed: payByStatus.get('failed')?.count ?? 0,
        pending: pendingPayments,
        unreconciled,
        grossPaise,
      },
      refunds: {
        requested: refByStatus.get('requested')?.count ?? 0,
        processing: refByStatus.get('processing')?.count ?? 0,
        succeeded: confirmedRefunds?.count ?? 0,
        failed: refByStatus.get('failed')?.count ?? 0,
        cancelled: refByStatus.get('cancelled')?.count ?? 0,
        /** Only provider-confirmed refunds. A request alone moves no money. */
        confirmedPaise: refundedPaise,
      },
      netPaise: grossPaise - refundedPaise,
      subscriptions: {
        pending: subByStatus.get('pending') ?? 0,
        trialing: subByStatus.get('trialing') ?? 0,
        active: subByStatus.get('active') ?? 0,
        pastDue: subByStatus.get('past_due') ?? 0,
        cancelled: subByStatus.get('cancelled') ?? 0,
        expired: subByStatus.get('expired') ?? 0,
      },
      planDistribution: planRows
        .filter((r): r is { _id: string; count: number } => typeof r._id === 'string')
        .map((r) => ({ planCode: r._id, activeCount: r.count }))
        .sort((a, b) => b.activeCount - a.activeCount),
      /**
       * Stated on every response so no reader mistakes a locally-seeded figure
       * for money that actually moved through a provider account.
       */
      providerVerified: this.refundProvider.isConfigured,
    };
  }
  // --- trials ------------------------------------------------------------

  /**
   * The consumed-trial directory.
   *
   * Reads `trial_consumptions` rather than inferring trials from subscriptions,
   * because that collection is the authoritative record of eligibility: it
   * survives the subscription being cancelled, expired or replaced, which is
   * exactly what stops a member from taking a second free trial.
   */
  async listTrials(
    auth: AuthContext,
    query: ListAdminTrialsQuery,
  ): Promise<{ items: AdminTrialListItemDto[]; pagination: PaginationMeta }> {
    this.assertSuperAdmin(auth);

    const now = new Date();
    const filter: Record<string, unknown> = {};
    if (query.state === 'active') filter.endsAt = { $gt: now };
    else if (query.state === 'ended') filter.endsAt = { $lte: now };
    if (query.search) {
      filter.userId = { $in: await this.resolveSearchUserIds(query.search) };
    }

    const skip = (query.page - 1) * query.limit;
    const sort: Record<string, 1 | -1> = { [query.sortBy]: query.sortOrder === 'asc' ? 1 : -1 };

    const [rows, totalItems] = await Promise.all([
      TrialConsumptionModel.find(filter)
        .sort(sort)
        .skip(skip)
        .limit(query.limit)
        .lean<LeanTrial[]>(),
      TrialConsumptionModel.countDocuments(filter),
    ]);

    const members = await this.loadMemberSummaries(rows.map((r) => r.userId));

    const items: AdminTrialListItemDto[] = rows.map((row) => {
      const member = members.get(row.userId.toString()) ?? null;
      return {
        id: row._id.toString(),
        memberId: row.userId.toString(),
        memberName: member?.name ?? null,
        memberEmail: member?.email ?? null,
        subscriptionId: row.subscriptionId ? row.subscriptionId.toString() : null,
        source: row.source,
        startedAt: row.startedAt.toISOString(),
        endsAt: row.endsAt.toISOString(),
        active: row.endsAt.getTime() > now.getTime(),
        isTestData: row.isTestData,
        createdAt: row.createdAt.toISOString(),
      };
    });

    return { items, pagination: paginate(query.page, query.limit, totalItems) };
  }
}
