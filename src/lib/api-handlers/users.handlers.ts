import type { Logger } from 'pino';
import { clearAuthCookies } from '@/lib/auth/cookie.utils';
import type { AppEnv } from '@/lib/config/env';
import { nextSuccess } from '@/lib/http/apiResponse';
import { createApiHandler, createOptionsHandler } from '@/lib/http/handler';
import { toUserPublicDto } from '@/lib/users/user.mapper';
import { AppError } from '@/lib/utils/AppError';
import {
  deleteAccountSchema,
  requestEmailChangeSchema,
  updateProfileSchema,
  verifyEmailChangeSchema,
} from '@/lib/validation/user.validation';
import { UserModel } from '@/models/user.model';
import { RefreshRecoveryRepository } from '@/repositories/refresh-recovery.repository';
import { SessionRepository } from '@/repositories/session.repository';
import { AuditLogService } from '@/services/audit-log.service';
import { EmailService } from '@/services/email.service';
import { EntitlementService } from '@/services/entitlement.service';
import {
  defaultSubscriptionDeletionGuard,
  UserAccountService,
  type SubscriptionDeletionGuard,
} from '@/services/user-account.service';

export interface UserHandlerOverrides {
  env?: AppEnv;
  logger?: Logger;
  subscriptionDeletionGuard?: SubscriptionDeletionGuard;
}

function getUserAccountService(
  env: AppEnv,
  logger?: Logger,
  subscriptionDeletionGuard?: SubscriptionDeletionGuard,
): UserAccountService {
  return new UserAccountService(
    env,
    new SessionRepository(),
    new RefreshRecoveryRepository(),
    new AuditLogService(logger),
    new EmailService(env, logger),
    new EntitlementService(),
    subscriptionDeletionGuard ?? defaultSubscriptionDeletionGuard,
  );
}

export function createUserHandlers(overrides: UserHandlerOverrides = {}) {
  const OPTIONS = createOptionsHandler(overrides.env);

  const getProfile = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, auth }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const user = await UserModel.findById(auth.userId).lean();
      if (!user) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
      }
      return nextSuccess(requestId, 200, { user: toUserPublicDto(user) });
    },
  );

  const updateProfile = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      csrfMode: 'auto',
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, logger, auth, body, meta }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const input = updateProfileSchema.parse(body);

      const setFields: Record<string, unknown> = {};
      if (input.name !== undefined) setFields.name = input.name.trim();
      if (input.fitnessLevel !== undefined) setFields.fitnessLevel = input.fitnessLevel;
      if (input.preferredEnvironment !== undefined) {
        setFields.preferredEnvironment = input.preferredEnvironment;
      }
      if (input.weeklyGoalSessions !== undefined) {
        setFields.weeklyGoalSessions = input.weeklyGoalSessions;
      }

      const updated = await UserModel.findByIdAndUpdate(
        auth.userId,
        { $set: setFields },
        { returnDocument: 'after', runValidators: true },
      ).lean();

      if (!updated) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
      }

      const auditService = new AuditLogService(logger);
      await auditService.record({
        actorUserId: auth.userId,
        action: 'USER_PROFILE_UPDATED',
        targetType: 'User',
        targetId: auth.userId,
        metadata: { updatedFields: Object.keys(setFields) },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });

      return nextSuccess(requestId, 200, { user: toUserPublicDto(updated) });
    },
  );

  const requestEmailChange = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      csrfMode: 'auto',
      rateLimit: (env) => ({
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        max: env.AUTH_RATE_LIMIT_MAX,
        keyPrefix: 'user-email-change-ip',
      }),
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, env, logger, auth, body, meta }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const input = requestEmailChangeSchema.parse(body);
      const service = getUserAccountService(env, logger, overrides.subscriptionDeletionGuard);
      const result = await service.requestEmailChange(auth.userId, input, meta);
      return nextSuccess(requestId, 202, result);
    },
  );

  const verifyEmailChange = createApiHandler(
    {
      requireDb: true,
      csrfMode: 'exempt',
      rateLimit: (env) => ({
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        max: env.AUTH_RATE_LIMIT_MAX,
        keyPrefix: 'user-email-change-verify-ip',
      }),
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, env, logger, body, meta }) => {
      const input = verifyEmailChangeSchema.parse(body);
      const service = getUserAccountService(env, logger, overrides.subscriptionDeletionGuard);
      const result = await service.verifyEmailChange(input, meta);
      const res = nextSuccess(requestId, 200, result);
      clearAuthCookies(res, env);
      return res;
    },
  );

  const deleteAccount = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      csrfMode: 'auto',
      rateLimit: (env) => ({
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        max: env.AUTH_RATE_LIMIT_MAX,
        keyPrefix: 'user-account-delete-ip',
      }),
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, env, logger, auth, body, meta }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const input = deleteAccountSchema.parse(body);
      const service = getUserAccountService(env, logger, overrides.subscriptionDeletionGuard);
      const result = await service.deleteAccount(auth.userId, input, meta);
      const res = nextSuccess(requestId, 200, result);
      clearAuthCookies(res, env);
      return res;
    },
  );

  return {
    OPTIONS,
    getProfile,
    updateProfile,
    requestEmailChange,
    verifyEmailChange,
    deleteAccount,
  };
}
