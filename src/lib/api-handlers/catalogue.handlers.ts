import type { NextRequest, NextResponse } from 'next/server';
import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import { nextSuccess } from '@/lib/http/apiResponse';
import { createApiHandler, createOptionsHandler } from '@/lib/http/handler';
import { getRequestCookie } from '@/lib/http/security';
import { AppError } from '@/lib/utils/AppError';
import { parseSearchParamsStrict } from '@/lib/utils/query';
import {
  listNutritionQuerySchema,
  listProgramsQuerySchema,
  slugParamSchema,
} from '@/lib/validation/catalogue.validation';
import { CatalogueService } from '@/services/catalogue.service';
import { EntitlementService, type MembershipStateProvider } from '@/services/entitlement.service';
import { databaseMembershipProvider } from '@/services/membership.provider';
import type { AuthContext } from '@/types/api';

export interface CatalogueHandlerOverrides {
  env?: AppEnv;
  logger?: Logger;
  membershipProvider?: MembershipStateProvider;
}

function getCatalogueService(
  membershipProvider: MembershipStateProvider = databaseMembershipProvider,
): CatalogueService {
  return new CatalogueService(new EntitlementService(membershipProvider));
}

function hasPresentedCredentials(
  req: NextRequest,
  env: Pick<AppEnv, 'ACCESS_COOKIE_NAME'>,
): boolean {
  const authHeader = req.headers.get('authorization');
  if (typeof authHeader === 'string' && authHeader.trim().length > 0) {
    return true;
  }
  const cookieVal = getRequestCookie(req, env.ACCESS_COOKIE_NAME);
  return typeof cookieVal === 'string' && cookieVal.trim().length > 0;
}

function applyCatalogueCacheHeaders(
  res: NextResponse,
  req: NextRequest,
  env: Pick<AppEnv, 'ACCESS_COOKIE_NAME'>,
  auth: AuthContext | null,
): NextResponse {
  res.headers.set('Vary', 'Cookie, Authorization');
  if (auth || hasPresentedCredentials(req, env)) {
    res.headers.set('Cache-Control', 'private, no-store');
  } else {
    res.headers.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=30');
  }
  return res;
}

function extractSlugParam(params: Record<string, string>): string {
  const raw = params.slug;
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new AppError(400, 'INVALID_SLUG', 'Resource slug is required.');
  }
  return slugParamSchema.parse(raw);
}

export function createCatalogueHandlers(overrides: CatalogueHandlerOverrides = {}) {
  const OPTIONS = createOptionsHandler(overrides.env);

  const listPrograms = createApiHandler(
    {
      requireDb: true,
      optionalAuth: true,
      rateLimit: (env) => ({
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        max: 120,
        keyPrefix: 'public-programs-list-ip',
      }),
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ req, env, requestId, auth }) => {
      const query = listProgramsQuerySchema.parse(
        parseSearchParamsStrict(req.nextUrl.searchParams),
      );
      const service = getCatalogueService(overrides.membershipProvider);
      const data = await service.listPublishedPrograms(query);
      return applyCatalogueCacheHeaders(nextSuccess(requestId, 200, data), req, env, auth);
    },
  );

  const getProgramBySlug = createApiHandler(
    {
      requireDb: true,
      optionalAuth: true,
      rateLimit: (env) => ({
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        max: 120,
        keyPrefix: 'public-program-detail-ip',
      }),
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ req, env, requestId, auth, params }) => {
      const slug = extractSlugParam(params);
      const service = getCatalogueService(overrides.membershipProvider);
      const data = await service.getPublishedProgramBySlug(slug, auth);
      return applyCatalogueCacheHeaders(nextSuccess(requestId, 200, data), req, env, auth);
    },
  );

  const listNutrition = createApiHandler(
    {
      requireDb: true,
      optionalAuth: true,
      rateLimit: (env) => ({
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        max: 120,
        keyPrefix: 'public-nutrition-list-ip',
      }),
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ req, env, requestId, auth }) => {
      const query = listNutritionQuerySchema.parse(
        parseSearchParamsStrict(req.nextUrl.searchParams),
      );
      const service = getCatalogueService(overrides.membershipProvider);
      const data = await service.listPublishedNutritionPublic(query);
      return applyCatalogueCacheHeaders(nextSuccess(requestId, 200, data), req, env, auth);
    },
  );

  const getNutritionBySlug = createApiHandler(
    {
      requireDb: true,
      optionalAuth: true,
      rateLimit: (env) => ({
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        max: 120,
        keyPrefix: 'public-nutrition-detail-ip',
      }),
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ req, env, requestId, auth, params }) => {
      const slug = extractSlugParam(params);
      const service = getCatalogueService(overrides.membershipProvider);
      const data = await service.getPublishedNutritionPublicBySlug(slug, auth);
      return applyCatalogueCacheHeaders(nextSuccess(requestId, 200, data), req, env, auth);
    },
  );

  return {
    OPTIONS,
    listPrograms,
    getProgramBySlug,
    listNutrition,
    getNutritionBySlug,
  };
}
