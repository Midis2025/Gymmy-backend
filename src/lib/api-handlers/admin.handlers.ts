import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import { nextSuccess } from '@/lib/http/apiResponse';
import { createApiHandler, createOptionsHandler } from '@/lib/http/handler';
import { AppError } from '@/lib/utils/AppError';
import { parseSearchParamsStrict } from '@/lib/utils/query';
import {
  createAdminUserSchema,
  listAdminAuditLogsQuerySchema,
  listAdminUsersQuerySchema,
  updateAdminUserSchema,
  updateAdminUserStatusSchema,
} from '@/lib/validation/admin.validation';
import { RefreshRecoveryRepository } from '@/repositories/refresh-recovery.repository';
import { SessionRepository } from '@/repositories/session.repository';
import { AdminService } from '@/services/admin.service';
import { AuditLogService } from '@/services/audit-log.service';

export interface AdminHandlerOverrides {
  env?: AppEnv;
  logger?: Logger;
}

function getAdminService(logger?: Logger): AdminService {
  return new AdminService(
    new SessionRepository(),
    new RefreshRecoveryRepository(),
    new AuditLogService(logger),
  );
}

function extractUserIdParam(params: Record<string, string>): string {
  const raw = params.id;
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new AppError(400, 'INVALID_USER_ID', 'User identifier is required.');
  }
  return raw;
}

export function createAdminHandlers(overrides: AdminHandlerOverrides = {}) {
  const OPTIONS = createOptionsHandler(overrides.env);

  const getOverview = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      allowedRoles: ['admin', 'super_admin'],
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, env, logger, auth }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const service = getAdminService(logger);
      const overview = await service.getOverview(auth, env);
      return nextSuccess(requestId, 200, overview);
    },
  );

  const listUsers = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      allowedRoles: ['admin', 'super_admin'],
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ req, requestId, logger, auth }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const query = listAdminUsersQuerySchema.parse(
        parseSearchParamsStrict(req.nextUrl.searchParams),
      );
      const service = getAdminService(logger);
      const result = await service.listUsers(auth, query);
      return nextSuccess(requestId, 200, result);
    },
  );

  const createUser = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      allowedRoles: ['super_admin'],
      csrfMode: 'auto',
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, logger, auth, body, meta }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const input = createAdminUserSchema.parse(body);
      const service = getAdminService(logger);
      const user = await service.createUser(auth, input, meta);
      return nextSuccess(requestId, 201, { user });
    },
  );

  const getUserById = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      allowedRoles: ['admin', 'super_admin'],
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, logger, auth, params }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const service = getAdminService(logger);
      const user = await service.getUserById(auth, extractUserIdParam(params));
      return nextSuccess(requestId, 200, { user });
    },
  );

  const updateUser = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      allowedRoles: ['admin', 'super_admin'],
      csrfMode: 'auto',
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, logger, auth, body, meta, params }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const input = updateAdminUserSchema.parse(body);
      const service = getAdminService(logger);
      const user = await service.updateUser(auth, extractUserIdParam(params), input, meta);
      return nextSuccess(requestId, 200, { user });
    },
  );

  const updateUserStatus = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      allowedRoles: ['admin', 'super_admin'],
      csrfMode: 'auto',
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, logger, auth, body, meta, params }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const input = updateAdminUserStatusSchema.parse(body);
      const service = getAdminService(logger);
      const user = await service.updateUserStatus(auth, extractUserIdParam(params), input, meta);
      return nextSuccess(requestId, 200, { user });
    },
  );

  const deleteUser = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      allowedRoles: ['super_admin'],
      csrfMode: 'auto',
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, logger, auth, meta, params }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const service = getAdminService(logger);
      const result = await service.deleteUser(auth, extractUserIdParam(params), meta);
      return nextSuccess(requestId, 200, result);
    },
  );

  const listAuditLogs = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      allowedRoles: ['admin', 'super_admin'],
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ req, requestId, logger, auth }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const query = listAdminAuditLogsQuerySchema.parse(
        parseSearchParamsStrict(req.nextUrl.searchParams),
      );
      const service = getAdminService(logger);
      const result = await service.listAuditLogs(auth, query);
      return nextSuccess(requestId, 200, result);
    },
  );

  return {
    OPTIONS,
    getOverview,
    listUsers,
    createUser,
    getUserById,
    updateUser,
    updateUserStatus,
    deleteUser,
    listAuditLogs,
  };
}
