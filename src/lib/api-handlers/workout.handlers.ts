import type { NextResponse } from 'next/server';
import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import { nextSuccess } from '@/lib/http/apiResponse';
import { createApiHandler, createOptionsHandler } from '@/lib/http/handler';
import { AppError } from '@/lib/utils/AppError';
import { parseSearchParamsStrict } from '@/lib/utils/query';
import {
  completeProgramSessionSchema,
  createWorkoutSchema,
  listWorkoutsQuerySchema,
  updateWorkoutSchema,
  workoutProgressQuerySchema,
} from '@/lib/validation/workout.validation';
import { AuditLogService } from '@/services/audit-log.service';
import { EntitlementService, type MembershipStateProvider } from '@/services/entitlement.service';
import { databaseMembershipProvider } from '@/services/membership.provider';
import { WorkoutService } from '@/services/workout.service';

export interface WorkoutHandlerOverrides {
  env?: AppEnv;
  logger?: Logger;
  membershipProvider?: MembershipStateProvider;
}

function getWorkoutService(
  logger?: Logger,
  membershipProvider: MembershipStateProvider = databaseMembershipProvider,
): WorkoutService {
  return new WorkoutService(
    new EntitlementService(membershipProvider),
    new AuditLogService(logger),
    logger,
  );
}

function setPrivateNoStore(res: NextResponse): NextResponse {
  res.headers.set('Cache-Control', 'private, no-store');
  res.headers.set('Vary', 'Cookie, Authorization');
  return res;
}

function extractWorkoutIdParam(params: Record<string, string>): string {
  const raw = params.workoutId;
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new AppError(400, 'INVALID_WORKOUT_ID', 'Workout identifier is required.');
  }
  return raw;
}

export function createWorkoutHandlers(overrides: WorkoutHandlerOverrides = {}) {
  const OPTIONS = createOptionsHandler(overrides.env);

  const baseRead = {
    requireDb: true,
    requireAuth: true,
    allowedRoles: ['member'] as const,
    envOverride: overrides.env,
    loggerOverride: overrides.logger,
  };

  const baseWrite = {
    ...baseRead,
    csrfMode: 'auto' as const,
    rateLimit: (env: AppEnv) => ({
      windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
      max: 120,
      keyPrefix: 'member-workout-write-ip',
    }),
  };

  const listWorkouts = createApiHandler(baseRead, async ({ req, requestId, logger, auth }) => {
    if (!auth) {
      throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
    }
    const query = listWorkoutsQuerySchema.parse(parseSearchParamsStrict(req.nextUrl.searchParams));
    const service = getWorkoutService(logger, overrides.membershipProvider);
    const data = await service.listWorkouts(auth.userId, query);
    return setPrivateNoStore(nextSuccess(requestId, 200, data));
  });

  const createWorkout = createApiHandler(
    baseWrite,
    async ({ requestId, logger, auth, body, meta }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const input = createWorkoutSchema.parse(body);
      const service = getWorkoutService(logger, overrides.membershipProvider);
      const workout = await service.createWorkout(auth.userId, input, meta);
      return setPrivateNoStore(nextSuccess(requestId, 201, { workout }));
    },
  );

  const getWorkoutById = createApiHandler(baseRead, async ({ requestId, logger, auth, params }) => {
    if (!auth) {
      throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
    }
    const service = getWorkoutService(logger, overrides.membershipProvider);
    const workout = await service.getWorkoutById(auth.userId, extractWorkoutIdParam(params));
    return setPrivateNoStore(nextSuccess(requestId, 200, { workout }));
  });

  const updateWorkout = createApiHandler(
    baseWrite,
    async ({ requestId, logger, auth, body, meta, params }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const input = updateWorkoutSchema.parse(body);
      const service = getWorkoutService(logger, overrides.membershipProvider);
      const workout = await service.updateWorkout(
        auth.userId,
        extractWorkoutIdParam(params),
        input,
        meta,
      );
      return setPrivateNoStore(nextSuccess(requestId, 200, { workout }));
    },
  );

  const deleteWorkout = createApiHandler(
    baseWrite,
    async ({ requestId, logger, auth, meta, params }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const service = getWorkoutService(logger, overrides.membershipProvider);
      const result = await service.deleteWorkout(auth.userId, extractWorkoutIdParam(params), meta);
      return setPrivateNoStore(nextSuccess(requestId, 200, result));
    },
  );

  const completeProgramSession = createApiHandler(
    baseWrite,
    async ({ requestId, logger, auth, body, meta }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const input = completeProgramSessionSchema.parse(body);
      const service = getWorkoutService(logger, overrides.membershipProvider);
      const data = await service.completeProgramSession(auth.userId, input, meta);
      return setPrivateNoStore(nextSuccess(requestId, 201, data));
    },
  );

  const getProgress = createApiHandler(baseRead, async ({ req, requestId, logger, auth }) => {
    if (!auth) {
      throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
    }
    const query = workoutProgressQuerySchema.parse(
      parseSearchParamsStrict(req.nextUrl.searchParams),
    );
    const service = getWorkoutService(logger, overrides.membershipProvider);
    const data = await service.getProgress(auth.userId, query);
    return setPrivateNoStore(nextSuccess(requestId, 200, data));
  });

  return {
    OPTIONS,
    listWorkouts,
    createWorkout,
    getWorkoutById,
    updateWorkout,
    deleteWorkout,
    completeProgramSession,
    getProgress,
  };
}
