import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import { nextSuccess } from '@/lib/http/apiResponse';
import { createApiHandler, createOptionsHandler } from '@/lib/http/handler';
import { toUserPublicDto } from '@/lib/users/user.mapper';
import { AppError } from '@/lib/utils/AppError';
import { updateProfileSchema } from '@/lib/validation/user.validation';
import { UserModel } from '@/models/user.model';
import { AuditLogService } from '@/services/audit-log.service';

export interface UserHandlerOverrides {
  env?: AppEnv;
  logger?: Logger;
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

  return { OPTIONS, getProfile, updateProfile };
}
