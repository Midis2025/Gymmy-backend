import type { NextResponse } from 'next/server';
import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import { nextSuccess } from '@/lib/http/apiResponse';
import { createApiHandler, createOptionsHandler } from '@/lib/http/handler';
import { AppError } from '@/lib/utils/AppError';
import { parseSearchParamsStrict } from '@/lib/utils/query';
import {
  deleteTestUsersSchema,
  listTestUsersQuerySchema,
  previewDeletionSchema,
} from '@/lib/validation/test-data.validation';
import { AuditLogService } from '@/services/audit-log.service';
import { TestDataService } from '@/services/test-data.service';
import type { AuthContext } from '@/types/api';

export interface TestDataHandlerOverrides {
  env?: AppEnv;
  logger?: Logger;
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

export function createTestDataHandlers(overrides: TestDataHandlerOverrides = {}) {
  const OPTIONS = createOptionsHandler(overrides.env);

  function getService(logger?: Logger): TestDataService {
    return new TestDataService(new AuditLogService(logger), logger);
  }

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
    parseJsonBody: true,
    rateLimit: (env: AppEnv) => ({
      windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
      max: 30,
      keyPrefix: 'admin-test-data-ip',
    }),
  };

  const getSummary = createApiHandler(baseRead, async ({ requestId, logger, auth }) => {
    const actor = requireAuth(auth);
    const summary = await getService(logger).getSummary(actor);
    return setPrivateNoStore(nextSuccess(requestId, 200, { summary }));
  });

  const listTestUsers = createApiHandler(baseRead, async ({ req, requestId, logger, auth }) => {
    const actor = requireAuth(auth);
    const query = listTestUsersQuerySchema.parse(parseSearchParamsStrict(req.nextUrl.searchParams));
    const data = await getService(logger).listTestUsers(actor, query);
    return setPrivateNoStore(nextSuccess(requestId, 200, data));
  });

  /**
   * The preview is a POST because the selection can be a long list of ids, and
   * because a URL that enumerates records to delete is the kind of thing that
   * ends up in a log or a browser history.
   */
  const previewDeletion = createApiHandler(baseWrite, async ({ requestId, logger, auth, body }) => {
    const actor = requireAuth(auth);
    const input = previewDeletionSchema.parse(body);
    const preview = await getService(logger).previewDeletion(actor, input);
    return setPrivateNoStore(nextSuccess(requestId, 200, { preview }));
  });

  const deleteTestUsers = createApiHandler(
    baseWrite,
    async ({ requestId, logger, auth, body, meta }) => {
      const actor = requireAuth(auth);
      const input = deleteTestUsersSchema.parse(body);
      const result = await getService(logger).deleteTestUsers(actor, input, meta);
      return setPrivateNoStore(nextSuccess(requestId, 200, { result }));
    },
  );

  return { getSummary, listTestUsers, previewDeletion, deleteTestUsers, OPTIONS };
}
