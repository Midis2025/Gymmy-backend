import type { NextResponse } from 'next/server';
import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import { nextSuccess } from '@/lib/http/apiResponse';
import { createApiHandler, createOptionsHandler } from '@/lib/http/handler';
import { AppError } from '@/lib/utils/AppError';
import { parseSearchParamsStrict } from '@/lib/utils/query';
import {
  billingAnalyticsQuerySchema,
  changePlanStatusSchema,
  createMembershipPlanSchema,
  createRefundRequestSchema,
  listAdminPaymentsQuerySchema,
  listAdminPlansQuerySchema,
  listAdminSubscriptionsQuerySchema,
  listAdminTrialsQuerySchema,
  listRefundRequestsQuerySchema,
  updateMembershipPlanSchema,
  updateRefundRequestSchema,
} from '@/lib/validation/billing-admin.validation';
import { AuditLogService } from '@/services/audit-log.service';
import { BillingAdminService } from '@/services/billing-admin.service';
import { RazorpayRefundProvider, type RefundProvider } from '@/services/refund.provider';
import type { AuthContext } from '@/types/api';

export interface BillingAdminHandlerOverrides {
  env?: AppEnv;
  logger?: Logger;
  /** Injected by tests so refunds are exercised without a provider account. */
  refundProvider?: RefundProvider;
}

/**
 * Financial records are private and administrator-specific. A shared cache must
 * never be able to serve one administrator's billing view to another caller, so
 * every response here is explicitly uncacheable and varies by credential.
 */
function setPrivateNoStore(res: NextResponse): NextResponse {
  res.headers.set('Cache-Control', 'private, no-store');
  res.headers.set('Vary', 'Cookie, Authorization');
  return res;
}

function requireAuth(auth: AuthContext | null): AuthContext {
  if (!auth) {
    throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
  }
  return auth;
}

function requireParam(params: Record<string, string>, key: string, code: string): string {
  const raw = params[key];
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new AppError(400, code, `${key} is required.`);
  }
  return raw;
}

export function createBillingAdminHandlers(overrides: BillingAdminHandlerOverrides = {}) {
  const OPTIONS = createOptionsHandler(overrides.env);

  function getService(env: AppEnv, logger?: Logger): BillingAdminService {
    const provider = overrides.refundProvider ?? new RazorpayRefundProvider(env, logger);
    return new BillingAdminService(provider, new AuditLogService(logger), env, logger);
  }

  /**
   * `super_admin` only, enforced by the pipeline before the handler body runs
   * and again inside the service. A regular `admin` is refused with 403 at the
   * pipeline; hiding the navigation item is never the control.
   */
  const baseRead = {
    requireDb: true,
    requireAuth: true,
    allowedRoles: ['super_admin'] as const,
    envOverride: overrides.env,
    loggerOverride: overrides.logger,
  };

  const baseWrite = {
    ...baseRead,
    csrfMode: 'auto' as const,
    rateLimit: (env: AppEnv) => ({
      windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
      max: 60,
      keyPrefix: 'admin-billing-write-ip',
    }),
  };

  // --- membership plans -------------------------------------------------

  const listPlans = createApiHandler(baseRead, async ({ req, requestId, env, logger, auth }) => {
    const actor = requireAuth(auth);
    const query = listAdminPlansQuerySchema.parse(
      parseSearchParamsStrict(req.nextUrl.searchParams),
    );
    const plans = await getService(env, logger).listPlans(actor, query);
    return setPrivateNoStore(nextSuccess(requestId, 200, { plans }));
  });

  const getPlan = createApiHandler(baseRead, async ({ requestId, env, logger, auth, params }) => {
    const actor = requireAuth(auth);
    const plan = await getService(env, logger).getPlan(
      actor,
      requireParam(params, 'planId', 'INVALID_PLAN_ID'),
    );
    return setPrivateNoStore(nextSuccess(requestId, 200, { plan }));
  });

  const createPlan = createApiHandler(
    baseWrite,
    async ({ requestId, env, logger, auth, body, meta }) => {
      const actor = requireAuth(auth);
      const input = createMembershipPlanSchema.parse(body);
      const plan = await getService(env, logger).createPlan(actor, input, meta);
      return setPrivateNoStore(nextSuccess(requestId, 201, { plan }));
    },
  );

  const updatePlan = createApiHandler(
    baseWrite,
    async ({ requestId, env, logger, auth, body, meta, params }) => {
      const actor = requireAuth(auth);
      const input = updateMembershipPlanSchema.parse(body);
      const plan = await getService(env, logger).updatePlan(
        actor,
        requireParam(params, 'planId', 'INVALID_PLAN_ID'),
        input,
        meta,
      );
      return setPrivateNoStore(nextSuccess(requestId, 200, { plan }));
    },
  );

  const changePlanStatus = createApiHandler(
    baseWrite,
    async ({ requestId, env, logger, auth, body, meta, params }) => {
      const actor = requireAuth(auth);
      const input = changePlanStatusSchema.parse(body);
      const plan = await getService(env, logger).changePlanStatus(
        actor,
        requireParam(params, 'planId', 'INVALID_PLAN_ID'),
        input,
        meta,
      );
      return setPrivateNoStore(nextSuccess(requestId, 200, { plan }));
    },
  );

  // --- subscriptions ----------------------------------------------------

  const listSubscriptions = createApiHandler(
    baseRead,
    async ({ req, requestId, env, logger, auth }) => {
      const actor = requireAuth(auth);
      const query = listAdminSubscriptionsQuerySchema.parse(
        parseSearchParamsStrict(req.nextUrl.searchParams),
      );
      const data = await getService(env, logger).listSubscriptions(actor, query);
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  const getSubscription = createApiHandler(
    baseRead,
    async ({ requestId, env, logger, auth, params }) => {
      const actor = requireAuth(auth);
      const subscription = await getService(env, logger).getSubscription(
        actor,
        requireParam(params, 'subscriptionId', 'INVALID_SUBSCRIPTION_ID'),
      );
      return setPrivateNoStore(nextSuccess(requestId, 200, { subscription }));
    },
  );

  // --- payments ---------------------------------------------------------

  const listPayments = createApiHandler(baseRead, async ({ req, requestId, env, logger, auth }) => {
    const actor = requireAuth(auth);
    const query = listAdminPaymentsQuerySchema.parse(
      parseSearchParamsStrict(req.nextUrl.searchParams),
    );
    const data = await getService(env, logger).listPayments(actor, query);
    return setPrivateNoStore(nextSuccess(requestId, 200, data));
  });

  const getPayment = createApiHandler(
    baseRead,
    async ({ requestId, env, logger, auth, params }) => {
      const actor = requireAuth(auth);
      const payment = await getService(env, logger).getPayment(
        actor,
        requireParam(params, 'paymentId', 'INVALID_PAYMENT_ID'),
      );
      return setPrivateNoStore(nextSuccess(requestId, 200, { payment }));
    },
  );

  // --- refunds ----------------------------------------------------------

  const listRefunds = createApiHandler(baseRead, async ({ req, requestId, env, logger, auth }) => {
    const actor = requireAuth(auth);
    const query = listRefundRequestsQuerySchema.parse(
      parseSearchParamsStrict(req.nextUrl.searchParams),
    );
    const data = await getService(env, logger).listRefundRequests(actor, query);
    return setPrivateNoStore(nextSuccess(requestId, 200, data));
  });

  const createRefund = createApiHandler(
    baseWrite,
    async ({ requestId, env, logger, auth, body, meta }) => {
      const actor = requireAuth(auth);
      const input = createRefundRequestSchema.parse(body);
      const refund = await getService(env, logger).createRefundRequest(actor, input, meta);
      return setPrivateNoStore(nextSuccess(requestId, 201, { refund }));
    },
  );

  const updateRefund = createApiHandler(
    baseWrite,
    async ({ requestId, env, logger, auth, body, meta, params }) => {
      const actor = requireAuth(auth);
      const input = updateRefundRequestSchema.parse(body);
      const refund = await getService(env, logger).updateRefundRequest(
        actor,
        requireParam(params, 'refundId', 'INVALID_REFUND_ID'),
        input,
        meta,
      );
      return setPrivateNoStore(nextSuccess(requestId, 200, { refund }));
    },
  );

  // --- trials ------------------------------------------------------------

  const listTrials = createApiHandler(baseRead, async ({ req, requestId, env, logger, auth }) => {
    const actor = requireAuth(auth);
    const query = listAdminTrialsQuerySchema.parse(
      parseSearchParamsStrict(req.nextUrl.searchParams),
    );
    const data = await getService(env, logger).listTrials(actor, query);
    return setPrivateNoStore(nextSuccess(requestId, 200, data));
  });

  // --- analytics ----------------------------------------------------------

  const getAnalytics = createApiHandler(baseRead, async ({ req, requestId, env, logger, auth }) => {
    const actor = requireAuth(auth);
    const query = billingAnalyticsQuerySchema.parse(
      parseSearchParamsStrict(req.nextUrl.searchParams),
    );
    const analytics = await getService(env, logger).getAnalytics(actor, query);
    return setPrivateNoStore(nextSuccess(requestId, 200, { analytics }));
  });

  return {
    listPlans,
    getPlan,
    createPlan,
    updatePlan,
    changePlanStatus,
    listSubscriptions,
    getSubscription,
    listPayments,
    getPayment,
    listRefunds,
    createRefund,
    updateRefund,
    listTrials,
    getAnalytics,
    OPTIONS,
  };
}
