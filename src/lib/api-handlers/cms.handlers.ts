import type { NextResponse } from 'next/server';
import type { Logger } from 'pino';
import type { AppEnv } from '@/lib/config/env';
import { nextSuccess } from '@/lib/http/apiResponse';
import { createApiHandler, createOptionsHandler } from '@/lib/http/handler';
import { AppError } from '@/lib/utils/AppError';
import { parseSearchParamsStrict } from '@/lib/utils/query';
import {
  changeContentStatusSchema,
  createNutritionGuideSchema,
  createProgramSchema,
  listAdminContentQuerySchema,
  updateNutritionGuideSchema,
  updateProgramSchema,
} from '@/lib/validation/cms.validation';
import { AuditLogService } from '@/services/audit-log.service';
import { CatalogueAdminService } from '@/services/catalogue-admin.service';
import type { AuthContext } from '@/types/api';

export interface CmsHandlerOverrides {
  env?: AppEnv;
  logger?: Logger;
}

function getService(logger?: Logger): CatalogueAdminService {
  return new CatalogueAdminService(new AuditLogService(logger), logger);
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

export function createCmsHandlers(overrides: CmsHandlerOverrides = {}) {
  const OPTIONS = createOptionsHandler(overrides.env);

  // Both administrator roles may read the catalogue back office; only
  // `super_admin` may change what members see (enforced again in the service).
  const baseRead = {
    requireDb: true,
    requireAuth: true,
    allowedRoles: ['admin', 'super_admin'] as const,
    envOverride: overrides.env,
    loggerOverride: overrides.logger,
  };

  const baseWrite = {
    requireDb: true,
    requireAuth: true,
    allowedRoles: ['super_admin'] as const,
    csrfMode: 'auto' as const,
    envOverride: overrides.env,
    loggerOverride: overrides.logger,
    rateLimit: (env: AppEnv) => ({
      windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
      max: 60,
      keyPrefix: 'admin-cms-write-ip',
    }),
  };

  const listPrograms = createApiHandler(baseRead, async ({ req, requestId, logger, auth }) => {
    const actor = requireAuth(auth);
    const query = listAdminContentQuerySchema.parse(
      parseSearchParamsStrict(req.nextUrl.searchParams),
    );
    const data = await getService(logger).listPrograms(actor, query);
    return setPrivateNoStore(nextSuccess(requestId, 200, data));
  });

  const getProgram = createApiHandler(baseRead, async ({ requestId, logger, auth, params }) => {
    const actor = requireAuth(auth);
    const data = await getService(logger).getProgram(
      actor,
      requireParam(params, 'programId', 'INVALID_PROGRAM_ID'),
    );
    return setPrivateNoStore(nextSuccess(requestId, 200, data));
  });

  const createProgram = createApiHandler(
    baseWrite,
    async ({ requestId, logger, auth, body, meta }) => {
      const actor = requireAuth(auth);
      const input = createProgramSchema.parse(body);
      const data = await getService(logger).createProgram(actor, input, meta);
      return setPrivateNoStore(nextSuccess(requestId, 201, data));
    },
  );

  const updateProgram = createApiHandler(
    baseWrite,
    async ({ requestId, logger, auth, body, meta, params }) => {
      const actor = requireAuth(auth);
      const input = updateProgramSchema.parse(body);
      const data = await getService(logger).updateProgram(
        actor,
        requireParam(params, 'programId', 'INVALID_PROGRAM_ID'),
        input,
        meta,
      );
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  const changeProgramStatus = createApiHandler(
    baseWrite,
    async ({ requestId, logger, auth, body, meta, params }) => {
      const actor = requireAuth(auth);
      const input = changeContentStatusSchema.parse(body);
      const data = await getService(logger).changeProgramStatus(
        actor,
        requireParam(params, 'programId', 'INVALID_PROGRAM_ID'),
        input,
        meta,
      );
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  const listNutritionGuides = createApiHandler(
    baseRead,
    async ({ req, requestId, logger, auth }) => {
      const actor = requireAuth(auth);
      const query = listAdminContentQuerySchema.parse(
        parseSearchParamsStrict(req.nextUrl.searchParams),
      );
      const data = await getService(logger).listNutritionGuides(actor, query);
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  const getNutritionGuide = createApiHandler(
    baseRead,
    async ({ requestId, logger, auth, params }) => {
      const actor = requireAuth(auth);
      const data = await getService(logger).getNutritionGuide(
        actor,
        requireParam(params, 'guideId', 'INVALID_GUIDE_ID'),
      );
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  const createNutritionGuide = createApiHandler(
    baseWrite,
    async ({ requestId, logger, auth, body, meta }) => {
      const actor = requireAuth(auth);
      const input = createNutritionGuideSchema.parse(body);
      const data = await getService(logger).createNutritionGuide(actor, input, meta);
      return setPrivateNoStore(nextSuccess(requestId, 201, data));
    },
  );

  const updateNutritionGuide = createApiHandler(
    baseWrite,
    async ({ requestId, logger, auth, body, meta, params }) => {
      const actor = requireAuth(auth);
      const input = updateNutritionGuideSchema.parse(body);
      const data = await getService(logger).updateNutritionGuide(
        actor,
        requireParam(params, 'guideId', 'INVALID_GUIDE_ID'),
        input,
        meta,
      );
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  const changeNutritionGuideStatus = createApiHandler(
    baseWrite,
    async ({ requestId, logger, auth, body, meta, params }) => {
      const actor = requireAuth(auth);
      const input = changeContentStatusSchema.parse(body);
      const data = await getService(logger).changeNutritionGuideStatus(
        actor,
        requireParam(params, 'guideId', 'INVALID_GUIDE_ID'),
        input,
        meta,
      );
      return setPrivateNoStore(nextSuccess(requestId, 200, data));
    },
  );

  return {
    OPTIONS,
    listPrograms,
    getProgram,
    createProgram,
    updateProgram,
    changeProgramStatus,
    listNutritionGuides,
    getNutritionGuide,
    createNutritionGuide,
    updateNutritionGuide,
    changeNutritionGuideStatus,
  };
}
