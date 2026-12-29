import type { Logger } from 'pino';
import { setAuthCookies } from '@/lib/auth/cookie.utils';
import type { AppEnv } from '@/lib/config/env';
import { nextSuccess } from '@/lib/http/apiResponse';
import { createApiHandler, createOptionsHandler } from '@/lib/http/handler';
import { AppError } from '@/lib/utils/AppError';
import {
  acceptInvitationSchema,
  createInvitationSchema,
  listInvitationsQuerySchema,
} from '@/lib/validation/invitation.validation';
import { AdminInvitationRepository } from '@/repositories/admin-invitation.repository';
import { RefreshRecoveryRepository } from '@/repositories/refresh-recovery.repository';
import { SessionRepository } from '@/repositories/session.repository';
import { AuditLogService } from '@/services/audit-log.service';
import { AuthService } from '@/services/auth.service';
import { EmailService } from '@/services/email.service';
import { InvitationService } from '@/services/invitation.service';

export interface InvitationHandlerOverrides {
  env?: AppEnv;
  logger?: Logger;
}

function getInvitationService(env: AppEnv, logger?: Logger): InvitationService {
  return new InvitationService(
    env,
    new AdminInvitationRepository(),
    new AuditLogService(logger),
    new EmailService(env, logger),
  );
}

function searchParamsToObject(searchParams: URLSearchParams): Record<string, string> {
  const obj: Record<string, string> = {};
  for (const [key, value] of searchParams.entries()) {
    obj[key] = value;
  }
  return obj;
}

export function createInvitationHandlers(overrides: InvitationHandlerOverrides = {}) {
  const OPTIONS = createOptionsHandler(overrides.env);

  const listInvitations = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      allowedRoles: ['super_admin'],
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ req, requestId, env, logger }) => {
      const query = listInvitationsQuerySchema.parse(
        searchParamsToObject(req.nextUrl.searchParams),
      );
      const service = getInvitationService(env, logger);
      const result = await service.listInvitations(query);
      return nextSuccess(requestId, 200, result);
    },
  );

  const createInvitation = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      allowedRoles: ['super_admin'],
      csrfMode: 'auto',
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, env, logger, auth, body, meta }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const input = createInvitationSchema.parse(body);
      const service = getInvitationService(env, logger);
      const result = await service.createInvitation(auth, input, meta);
      return nextSuccess(requestId, 201, result);
    },
  );

  const resendInvitation = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      allowedRoles: ['super_admin'],
      csrfMode: 'auto',
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, env, logger, auth, params, meta }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const id = params.id;
      if (!id) {
        throw new AppError(400, 'INVALID_INVITATION_ID', 'Invitation identifier is required.');
      }
      const service = getInvitationService(env, logger);
      const result = await service.resendInvitation(auth, id, meta);
      return nextSuccess(requestId, 200, result);
    },
  );

  const acceptInvitation = createApiHandler(
    {
      requireDb: true,
      csrfMode: 'auto',
      rateLimit: (env) => ({
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        max: env.AUTH_RATE_LIMIT_MAX,
        keyPrefix: 'admin-invite-accept',
      }),
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, env, logger, body, meta }) => {
      const input = acceptInvitationSchema.parse(body);
      const invitationService = getInvitationService(env, logger);
      const accepted = await invitationService.acceptInvitation(input, meta);

      const authService = new AuthService(
        env,
        new SessionRepository(),
        new AuditLogService(logger),
        undefined,
        new RefreshRecoveryRepository(),
      );
      const sessionResult = await authService.issueSessionForUser(
        accepted.userDoc,
        meta,
        true,
        'AUTH_LOGIN_SUCCESS',
      );

      const res = nextSuccess(requestId, 200, {
        user: sessionResult.user,
        csrfToken: sessionResult.tokens.csrfToken,
      });
      setAuthCookies(res, env, sessionResult.tokens);
      res.headers.set('X-CSRF-Token', sessionResult.tokens.csrfToken);
      return res;
    },
  );

  return {
    OPTIONS,
    listInvitations,
    createInvitation,
    resendInvitation,
    acceptInvitation,
  };
}
