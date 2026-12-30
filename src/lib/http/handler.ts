import type { NextRequest, NextResponse } from 'next/server';
import type { Logger } from 'pino';
import { EnvValidationError, getRuntimeEnv, type AppEnv } from '@/lib/config/env';
import { createBootstrapLogger, createLogger } from '@/lib/config/logger';
import { ensureServerlessDatabaseConnection, type DatabaseProbe } from '@/lib/db/database';
import type { UserRole } from '@/models/user.model';
import type { AuthContext } from '@/types/api';
import { nextError } from './apiResponse';
import { applyCorsHeaders, buildCorsPreflightResponse, validateAndBuildCorsHeaders } from './cors';
import { handleRouteError } from './errorHandler';
import {
  buildRateLimitHeaders,
  enforceRateLimit,
  RateLimitExceededError,
  type RateLimitOptions,
} from './rateLimit';
import {
  assertHasRole,
  authenticateRequest,
  extractClientIp,
  extractRequestMeta,
  parseBoundedJsonBody,
  resolveRequestId,
  validateCsrfProtection,
  validateOriginHeader,
  type CsrfMode,
} from './security';

export interface RouteContextDeps {
  req: NextRequest;
  requestId: string;
  env: AppEnv;
  logger: Logger;
  auth: AuthContext | null;
  body: unknown;
  meta: {
    ipAddress: string | null;
    userAgent: string | null;
  };
  params: Record<string, string>;
}

export interface ApiHandlerOptions {
  requireDb?: boolean;
  requireAuth?: boolean;
  optionalAuth?: boolean;
  allowedRoles?: readonly UserRole[];
  csrfMode?: CsrfMode;
  validateOrigin?: boolean;
  parseJsonBody?: boolean;
  rateLimit?: (env: AppEnv) => RateLimitOptions;
  envOverride?: AppEnv;
  loggerOverride?: Logger;
  dbProbeOverride?: DatabaseProbe;
}

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

interface ResolvedRuntime {
  env?: AppEnv;
  logger: Logger;
  configError?: unknown;
}

/**
 * Builds the validated environment and logger every route needs, without throwing.
 *
 * Previously this ran as bare statements outside the request try/catch, so a deployment
 * whose environment failed validation threw before any error handling existed. The
 * platform returned an empty-bodied 500 for every endpoint - including ones that touch
 * neither database nor auth - with no envelope, no request id in the payload and no
 * structured log line. Returning the failure instead of throwing keeps a misconfiguration
 * diagnosable, which is the only way an operator can tell it apart from a code fault.
 */
function resolveRuntime(envOverride?: AppEnv, loggerOverride?: Logger): ResolvedRuntime {
  try {
    const env = envOverride ?? getRuntimeEnv();
    return { env, logger: loggerOverride ?? createLogger(env) };
  } catch (err) {
    return { logger: loggerOverride ?? createBootstrapLogger(), configError: err };
  }
}

/**
 * Reports invalid runtime configuration without disclosing it.
 *
 * Validation messages name fields and constraints but never values, so they are safe to
 * log in full; they are still withheld from production responses, because an unauthenticated
 * caller learning which secrets a deployment is missing gains reconnaissance for nothing.
 * Outside production the field names are returned, matching how `AppError` details are gated.
 */
function buildConfigurationErrorResponse(
  requestId: string,
  logger: Logger,
  err: unknown,
): NextResponse {
  const issues = err instanceof EnvValidationError ? err.issues : [];
  logger.fatal(
    {
      requestId,
      errorName: err instanceof Error ? err.name : 'UnknownError',
      invalidFields: issues.map((issue) => issue.field),
      issues,
    },
    'Runtime configuration is invalid; API cannot serve requests',
  );

  const isProduction = process.env.NODE_ENV === 'production';
  return nextError(requestId, 503, {
    code: 'SERVICE_CONFIGURATION_ERROR',
    message: 'Service is not correctly configured and cannot handle requests.',
    ...(!isProduction && issues.length > 0
      ? { details: issues.map((issue) => ({ field: issue.field, message: issue.message })) }
      : {}),
  });
}

export function createApiHandler(
  options: ApiHandlerOptions,
  handler: (ctx: RouteContextDeps) => Promise<NextResponse> | NextResponse,
) {
  return async (
    req: NextRequest,
    routeCtx?: { params?: Promise<Record<string, string>> },
  ): Promise<NextResponse> => {
    const requestId = resolveRequestId(req);
    const runtime = resolveRuntime(options.envOverride, options.loggerOverride);
    if (!runtime.env) {
      return buildConfigurationErrorResponse(requestId, runtime.logger, runtime.configError);
    }
    const env = runtime.env;
    const logger = runtime.logger;

    let corsHeaders = new Headers();
    try {
      corsHeaders = validateAndBuildCorsHeaders(req, env.ALLOWED_ORIGINS);

      if (options.validateOrigin !== false) {
        validateOriginHeader(req, env);
      }

      validateCsrfProtection(req, env, options.csrfMode ?? 'auto');

      let body: unknown = undefined;
      if (options.parseJsonBody !== false && BODY_METHODS.has(req.method.toUpperCase())) {
        const contentType = req.headers.get('content-type')?.toLowerCase() ?? '';
        if (contentType.includes('application/json') || req.headers.get('content-length')) {
          body = await parseBoundedJsonBody(req, env.BODY_LIMIT);
        }
      }

      if (options.requireDb !== false && env.MONGODB_URI) {
        await ensureServerlessDatabaseConnection(env, logger);
      }

      let rateLimitHeaders: Record<string, string> | undefined;
      if (options.rateLimit) {
        const clientIp = extractClientIp(req) ?? '127.0.0.1';
        const rl = await enforceRateLimit(clientIp, options.rateLimit(env));
        rateLimitHeaders = buildRateLimitHeaders(rl);
      }

      let auth: AuthContext | null = null;
      if (options.requireAuth) {
        auth = await authenticateRequest(req, env);
        if (options.allowedRoles && options.allowedRoles.length > 0) {
          assertHasRole(auth, options.allowedRoles);
        }
      } else if (options.optionalAuth) {
        try {
          auth = await authenticateRequest(req, env);
        } catch {
          auth = null;
        }
      }

      const resolvedParams = routeCtx?.params ? await routeCtx.params : {};
      const response = await handler({
        req,
        requestId,
        env,
        logger,
        auth,
        body,
        meta: extractRequestMeta(req),
        params: resolvedParams,
      });

      if (rateLimitHeaders) {
        for (const [k, v] of Object.entries(rateLimitHeaders)) {
          response.headers.set(k, v);
        }
      }
      response.headers.set('X-Request-Id', requestId);
      return applyCorsHeaders(response, corsHeaders);
    } catch (err) {
      const errorResponse = handleRouteError(err, requestId, logger, env.NODE_ENV === 'production');
      // A 429 must still advertise the window, otherwise well-behaved clients
      // cannot back off and simply retry into the same wall.
      if (err instanceof RateLimitExceededError) {
        for (const [k, v] of Object.entries(buildRateLimitHeaders(err.rateLimit))) {
          errorResponse.headers.set(k, v);
        }
        const retryAfterSeconds = Math.max(
          0,
          err.rateLimit.resetUnixSeconds - Math.ceil(Date.now() / 1000),
        );
        errorResponse.headers.set('Retry-After', String(retryAfterSeconds));
      }
      return applyCorsHeaders(errorResponse, corsHeaders);
    }
  };
}

export function createOptionsHandler(envOverride?: AppEnv) {
  return (req: NextRequest): NextResponse => {
    const requestId = resolveRequestId(req);
    const runtime = resolveRuntime(envOverride);
    if (!runtime.env) {
      return buildConfigurationErrorResponse(requestId, runtime.logger, runtime.configError);
    }
    const env = runtime.env;
    const logger = runtime.logger;
    try {
      return buildCorsPreflightResponse(req, env.ALLOWED_ORIGINS, requestId);
    } catch (err) {
      return handleRouteError(err, requestId, logger, env.NODE_ENV === 'production');
    }
  };
}
