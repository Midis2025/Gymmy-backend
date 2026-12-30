import type { NextResponse } from 'next/server';
import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import { nextSuccess } from '@/lib/http/apiResponse';
import { createApiHandler, createOptionsHandler } from '@/lib/http/handler';
import { AppError } from '@/lib/utils/AppError';
import { parseSearchParamsStrict } from '@/lib/utils/query';
import {
  createEnquiryNoteSchema,
  createEnquirySchema,
  listEnquiriesQuerySchema,
  updateEnquirySchema,
} from '@/lib/validation/enquiry.validation';
import { AuditLogService } from '@/services/audit-log.service';
import { EnquiryMailService } from '@/services/enquiry-mail.service';
import { EnquiryService } from '@/services/enquiry.service';
import type { AuthContext } from '@/types/api';

export interface EnquiryHandlerOverrides {
  env?: AppEnv;
  logger?: Logger;
  /**
   * Injected by tests so the correspondence path is exercised without a mail
   * provider. Left out, a real one is built; it reports honestly that nothing
   * was delivered when no provider is configured.
   */
  mailService?: EnquiryMailService;
}

function getService(
  env: AppEnv,
  logger?: Logger,
  mailService?: EnquiryMailService,
): EnquiryService {
  return new EnquiryService(
    env,
    new AuditLogService(logger),
    logger,
    mailService ?? new EnquiryMailService(env, logger),
  );
}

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

export function createEnquiryHandlers(overrides: EnquiryHandlerOverrides = {}) {
  const OPTIONS = createOptionsHandler(overrides.env);

  /**
   * Public submission.
   *
   * CSRF-exempt because an anonymous visitor has no session to protect — there
   * is no state of theirs an attacker could act on. Origin validation and a
   * tight rate limit remain, and the submission itself grants nothing.
   * `optionalAuth` records a signed-in sender without requiring one.
   */
  const submitEnquiry = createApiHandler(
    {
      requireDb: true,
      optionalAuth: true,
      csrfMode: 'exempt',
      rateLimit: (env) => ({
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        max: 10,
        keyPrefix: 'public-enquiry-ip',
      }),
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, env, logger, body, meta, auth }) => {
      const input = createEnquirySchema.parse(body);
      const receipt = await getService(env, logger, overrides.mailService).submit(
        input,
        meta,
        auth,
      );
      return setPrivateNoStore(nextSuccess(requestId, 201, { enquiry: receipt }));
    },
  );

  const baseAdminRead = {
    requireDb: true,
    requireAuth: true,
    allowedRoles: ['admin', 'super_admin'] as const,
    envOverride: overrides.env,
    loggerOverride: overrides.logger,
  };

  const baseAdminWrite = {
    ...baseAdminRead,
    csrfMode: 'auto' as const,
    rateLimit: (env: AppEnv) => ({
      windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
      max: 60,
      keyPrefix: 'admin-enquiry-write-ip',
    }),
  };

  const listEnquiries = createApiHandler(
    baseAdminRead,
    async ({ req, requestId, env, logger, auth }) => {
      const actor = requireAuth(auth);
      const query = listEnquiriesQuerySchema.parse(
        parseSearchParamsStrict(req.nextUrl.searchParams),
      );
      const data = await getService(env, logger, overrides.mailService).listEnquiries(actor, query);
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  const getEnquiryAnalytics = createApiHandler(
    baseAdminRead,
    async ({ requestId, env, logger, auth }) => {
      const actor = requireAuth(auth);
      const analytics = await getService(env, logger, overrides.mailService).getAnalytics(actor);
      return setPrivateNoStore(nextSuccess(requestId, 200, { analytics }));
    },
  );

  const getEnquiry = createApiHandler(
    baseAdminRead,
    async ({ requestId, env, logger, auth, params }) => {
      const actor = requireAuth(auth);
      const data = await getService(env, logger, overrides.mailService).getEnquiry(
        actor,
        requireParam(params, 'enquiryId', 'INVALID_ENQUIRY_ID'),
      );
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  const updateEnquiry = createApiHandler(
    baseAdminWrite,
    async ({ requestId, env, logger, auth, body, meta, params }) => {
      const actor = requireAuth(auth);
      const input = updateEnquirySchema.parse(body);
      const data = await getService(env, logger, overrides.mailService).updateEnquiry(
        actor,
        requireParam(params, 'enquiryId', 'INVALID_ENQUIRY_ID'),
        input,
        meta,
      );
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  const addEnquiryNote = createApiHandler(
    baseAdminWrite,
    async ({ requestId, env, logger, auth, body, meta, params }) => {
      const actor = requireAuth(auth);
      const input = createEnquiryNoteSchema.parse(body);
      const data = await getService(env, logger, overrides.mailService).addInternalNote(
        actor,
        requireParam(params, 'enquiryId', 'INVALID_ENQUIRY_ID'),
        input,
        meta,
      );
      return setPrivateNoStore(nextSuccess(requestId, 201, data));
    },
  );

  return {
    OPTIONS,
    submitEnquiry,
    listEnquiries,
    getEnquiryAnalytics,
    getEnquiry,
    updateEnquiry,
    addEnquiryNote,
  };
}
