import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import { createApiHandler, createOptionsHandler } from '@/lib/http/handler';
import { AppError } from '@/lib/utils/AppError';
import type { UserRole } from '@/models/user.model';

export interface StubHandlerOptions {
  groupName: string;
  scheduledStage: string;
  requireAuth?: boolean;
  allowedRoles?: readonly UserRole[];
  env?: AppEnv;
  logger?: Logger;
}

export function createUnimplementedRouteHandlers(opts: StubHandlerOptions) {
  const OPTIONS = createOptionsHandler(opts.env);

  const handler = createApiHandler(
    {
      requireDb: Boolean(opts.requireAuth),
      requireAuth: Boolean(opts.requireAuth),
      allowedRoles: opts.allowedRoles,
      csrfMode: 'auto',
      envOverride: opts.env,
      loggerOverride: opts.logger,
    },
    () => {
      throw new AppError(
        501,
        'NOT_IMPLEMENTED',
        `${opts.groupName} endpoints are not implemented yet (scheduled for ${opts.scheduledStage}).`,
      );
    },
  );

  return {
    GET: handler,
    POST: handler,
    PUT: handler,
    PATCH: handler,
    DELETE: handler,
    OPTIONS,
  };
}

export function createNotFoundRouteHandlers(overrides: { env?: AppEnv; logger?: Logger } = {}) {
  const OPTIONS = createOptionsHandler(overrides.env);

  const handler = createApiHandler(
    {
      requireDb: false,
      csrfMode: 'exempt',
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    ({ req }) => {
      throw new AppError(
        404,
        'ROUTE_NOT_FOUND',
        `Route ${req.method} ${req.nextUrl.pathname} does not exist.`,
      );
    },
  );

  return {
    GET: handler,
    POST: handler,
    PUT: handler,
    PATCH: handler,
    DELETE: handler,
    OPTIONS,
  };
}
