import type { NextResponse } from 'next/server';
import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import { nextSuccess } from '@/lib/http/apiResponse';
import { createApiHandler, createOptionsHandler } from '@/lib/http/handler';
import { AppError } from '@/lib/utils/AppError';
import { parseSearchParamsStrict } from '@/lib/utils/query';
import {
  cancelSubscriptionSchema,
  createCheckoutOrderSchema,
  listBillingHistoryQuerySchema,
  verifyCheckoutSchema,
} from '@/lib/validation/billing.validation';
import { AuditLogService } from '@/services/audit-log.service';
import { BillingService } from '@/services/billing.service';
import { EntitlementService, type MembershipStateProvider } from '@/services/entitlement.service';
import { databaseMembershipProvider } from '@/services/membership.provider';

export interface BillingHandlerOverrides {
  env?: AppEnv;
  logger?: Logger;
  membershipProvider?: MembershipStateProvider;
}

/** Hard cap on a webhook body, independent of the JSON body limit. */
function assertWebhookBodySize(raw: string, limitBytes: number): void {
  if (Buffer.byteLength(raw, 'utf8') > limitBytes) {
    throw new AppError(413, 'WEBHOOK_PAYLOAD_TOO_LARGE', 'Webhook payload is too large.');
  }
}

function setPrivateNoStore(res: NextResponse): NextResponse {
  res.headers.set('Cache-Control', 'private, no-store');
  res.headers.set('Vary', 'Cookie, Authorization');
  return res;
}

export function createBillingHandlers(overrides: BillingHandlerOverrides = {}) {
  const OPTIONS = createOptionsHandler(overrides.env);

  const provider = overrides.membershipProvider ?? databaseMembershipProvider;

  const getService = (env: AppEnv, logger?: Logger): BillingService =>
    new BillingService(env, new EntitlementService(provider), new AuditLogService(logger), logger);

  const memberRead = {
    requireDb: true,
    requireAuth: true,
    allowedRoles: ['member'] as const,
    envOverride: overrides.env,
    loggerOverride: overrides.logger,
  };

  const memberWrite = {
    ...memberRead,
    csrfMode: 'auto' as const,
    rateLimit: (env: AppEnv) => ({
      windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
      max: 30,
      keyPrefix: 'member-billing-write-ip',
    }),
  };

  // Public plan catalogue. No authentication: prices are public information,
  // and the response contains no provider credentials.
  const listPlans = createApiHandler(
    {
      requireDb: true,
      csrfMode: 'exempt',
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, env, logger }) => {
      const plans = await getService(env, logger).listPublicPlans();
      const res = nextSuccess(requestId, 200, { plans });
      res.headers.set('Cache-Control', 'public, max-age=60');
      return res;
    },
  );

  const getMembership = createApiHandler(memberRead, async ({ requestId, env, logger, auth }) => {
    if (!auth) {
      throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
    }
    const data = await getService(env, logger).getMembershipState(auth.userId);
    return setPrivateNoStore(nextSuccess(requestId, 200, data));
  });

  const startTrial = createApiHandler(
    memberWrite,
    async ({ requestId, env, logger, auth, meta }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const data = await getService(env, logger).startTrial(auth.userId, meta);
      return setPrivateNoStore(nextSuccess(requestId, 201, data));
    },
  );

  const createCheckout = createApiHandler(
    memberWrite,
    async ({ requestId, env, logger, auth, body, meta }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const input = createCheckoutOrderSchema.parse(body);
      const data = await getService(env, logger).createCheckoutOrder(auth.userId, input, meta);
      return setPrivateNoStore(nextSuccess(requestId, 201, data));
    },
  );

  const verifyCheckout = createApiHandler(
    memberWrite,
    async ({ requestId, env, logger, auth, body, meta }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const input = verifyCheckoutSchema.parse(body);
      const data = await getService(env, logger).verifyCheckout(auth.userId, input, meta);
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  const cancelSubscription = createApiHandler(
    memberWrite,
    async ({ requestId, env, logger, auth, body, meta }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const input = cancelSubscriptionSchema.parse(body);
      const data = await getService(env, logger).cancelSubscription(auth.userId, input, meta);
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  const listPayments = createApiHandler(
    memberRead,
    async ({ req, requestId, env, logger, auth }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const query = listBillingHistoryQuerySchema.parse(
        parseSearchParamsStrict(req.nextUrl.searchParams),
      );
      const data = await getService(env, logger).listPayments(auth.userId, query);
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  const listSubscriptions = createApiHandler(
    memberRead,
    async ({ req, requestId, env, logger, auth }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const query = listBillingHistoryQuerySchema.parse(
        parseSearchParamsStrict(req.nextUrl.searchParams),
      );
      const data = await getService(env, logger).listSubscriptions(auth.userId, query);
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  /**
   * Razorpay webhook receiver.
   *
   * `parseJsonBody: false` keeps the shared pipeline from consuming the stream,
   * so the handler can read the exact bytes Razorpay signed. Parsing and
   * re-serialising first would change the digest and fail every signature.
   *
   * CSRF and Origin checks are exempt by necessity: a server-to-server caller
   * sends neither. Authenticity comes from the HMAC signature instead, which is
   * a strictly stronger guarantee than either header.
   */
  const razorpayWebhook = createApiHandler(
    {
      requireDb: true,
      requireAuth: false,
      csrfMode: 'exempt',
      validateOrigin: false,
      parseJsonBody: false,
      rateLimit: () => ({
        windowMs: 60_000,
        max: 600,
        keyPrefix: 'razorpay-webhook-ip',
      }),
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ req, requestId, env, logger }) => {
      const rawBody = await req.text();
      assertWebhookBodySize(rawBody, env.WEBHOOK_BODY_LIMIT);

      const result = await getService(env, logger).handleWebhook(
        rawBody,
        req.headers.get('x-razorpay-signature'),
        req.headers.get('x-razorpay-event-id'),
      );

      // Razorpay retries on a non-2xx, so a duplicate must answer 200.
      const res = nextSuccess(requestId, 200, {
        received: result.accepted,
        duplicate: result.duplicate,
        action: result.action,
      });
      res.headers.set('Cache-Control', 'no-store');
      return res;
    },
  );

  return {
    OPTIONS,
    listPlans,
    getMembership,
    startTrial,
    createCheckout,
    verifyCheckout,
    cancelSubscription,
    listPayments,
    listSubscriptions,
    razorpayWebhook,
  };
}
