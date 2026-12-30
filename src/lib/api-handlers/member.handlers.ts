import type { NextResponse } from 'next/server';
import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import { nextSuccess } from '@/lib/http/apiResponse';
import { createApiHandler, createOptionsHandler } from '@/lib/http/handler';
import { AppError } from '@/lib/utils/AppError';
import { parseSearchParamsStrict } from '@/lib/utils/query';
import { slugParamSchema } from '@/lib/validation/catalogue.validation';
import {
  createEnrollmentSchema,
  listEnrollmentsQuerySchema,
  listMemberActivityQuerySchema,
  listMemberNutritionQuerySchema,
  updateEnrollmentSchema,
} from '@/lib/validation/member.validation';
import { AuditLogService } from '@/services/audit-log.service';
import { CatalogueService } from '@/services/catalogue.service';
import { EntitlementService, type MembershipStateProvider } from '@/services/entitlement.service';
import { databaseMembershipProvider } from '@/services/membership.provider';
import { MemberDashboardService } from '@/services/member-dashboard.service';

export interface MemberHandlerOverrides {
  env?: AppEnv;
  logger?: Logger;
  membershipProvider?: MembershipStateProvider;
}

function getMemberDashboardService(
  logger?: Logger,
  membershipProvider: MembershipStateProvider = databaseMembershipProvider,
): MemberDashboardService {
  return new MemberDashboardService(
    new EntitlementService(membershipProvider),
    membershipProvider,
    new AuditLogService(logger),
  );
}

function getCatalogueService(
  membershipProvider: MembershipStateProvider = databaseMembershipProvider,
): CatalogueService {
  return new CatalogueService(new EntitlementService(membershipProvider));
}

function setPrivateNoStore(res: NextResponse): NextResponse {
  res.headers.set('Cache-Control', 'private, no-store');
  res.headers.set('Vary', 'Cookie, Authorization');
  return res;
}

function extractEnrollmentIdParam(params: Record<string, string>): string {
  const raw = params.enrollmentId;
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new AppError(400, 'INVALID_ENROLLMENT_ID', 'Enrollment identifier is required.');
  }
  return raw;
}

function extractSlugParam(params: Record<string, string>): string {
  const raw = params.slug;
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new AppError(400, 'INVALID_SLUG', 'Guide slug is required.');
  }
  return slugParamSchema.parse(raw);
}

export function createMemberHandlers(overrides: MemberHandlerOverrides = {}) {
  const OPTIONS = createOptionsHandler(overrides.env);

  const getOverview = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      allowedRoles: ['member'],
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, logger, auth }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const service = getMemberDashboardService(logger, overrides.membershipProvider);
      const data = await service.getOverview(auth.userId);
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  const listActivity = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      allowedRoles: ['member'],
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ req, requestId, logger, auth }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const query = listMemberActivityQuerySchema.parse(
        parseSearchParamsStrict(req.nextUrl.searchParams),
      );
      const service = getMemberDashboardService(logger, overrides.membershipProvider);
      const data = await service.listActivity(auth.userId, query);
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  const listEnrollments = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      allowedRoles: ['member'],
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ req, requestId, logger, auth }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const query = listEnrollmentsQuerySchema.parse(
        parseSearchParamsStrict(req.nextUrl.searchParams),
      );
      const service = getMemberDashboardService(logger, overrides.membershipProvider);
      const data = await service.listEnrollments(auth.userId, query);
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  const createEnrollment = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      allowedRoles: ['member'],
      csrfMode: 'auto',
      rateLimit: (env) => ({
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        max: 60,
        keyPrefix: 'member-enroll-ip',
      }),
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, logger, auth, body, meta }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const input = createEnrollmentSchema.parse(body);
      const service = getMemberDashboardService(logger, overrides.membershipProvider);
      const data = await service.createEnrollment(auth.userId, input.programId, meta);
      return setPrivateNoStore(nextSuccess(requestId, 201, data));
    },
  );

  const getEnrollmentById = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      allowedRoles: ['member'],
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, logger, auth, params }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const enrollmentId = extractEnrollmentIdParam(params);
      const service = getMemberDashboardService(logger, overrides.membershipProvider);
      const data = await service.getEnrollmentById(auth.userId, enrollmentId);
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  const updateEnrollment = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      allowedRoles: ['member'],
      csrfMode: 'auto',
      rateLimit: (env) => ({
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        max: 60,
        keyPrefix: 'member-enroll-update-ip',
      }),
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, logger, auth, body, meta, params }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const enrollmentId = extractEnrollmentIdParam(params);
      const input = updateEnrollmentSchema.parse(body);
      const service = getMemberDashboardService(logger, overrides.membershipProvider);
      const data = await service.updateEnrollmentStatus(auth.userId, enrollmentId, input, meta);
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  const listNutrition = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      allowedRoles: ['member'],
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ req, requestId, auth }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const query = listMemberNutritionQuerySchema.parse(
        parseSearchParamsStrict(req.nextUrl.searchParams),
      );
      const service = getCatalogueService(overrides.membershipProvider);
      const data = await service.listMemberNutritionGuides(auth.userId, query);
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  const getNutritionBySlug = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      allowedRoles: ['member'],
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, auth, params }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const slug = extractSlugParam(params);
      const service = getCatalogueService(overrides.membershipProvider);
      const data = await service.getMemberNutritionGuideBySlug(auth.userId, slug);
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  return {
    OPTIONS,
    getOverview,
    listActivity,
    listEnrollments,
    createEnrollment,
    getEnrollmentById,
    updateEnrollment,
    listNutrition,
    getNutritionBySlug,
  };
}
