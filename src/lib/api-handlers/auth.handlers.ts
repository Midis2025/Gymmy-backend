import type { NextRequest } from 'next/server';
import type { Logger } from 'pino';
import { clearAuthCookies, setAuthCookies, setCsrfCookie } from '@/lib/auth/cookie.utils';
import { generateCsrfToken, parseDurationToMs } from '@/lib/auth/token.utils';
import type { AppEnv } from '@/lib/config/env';
import { nextSuccess } from '@/lib/http/apiResponse';
import { createApiHandler, createOptionsHandler } from '@/lib/http/handler';
import { getRequestCookie } from '@/lib/http/security';
import { AppError } from '@/lib/utils/AppError';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  initialSetupSchema,
  loginSchema,
  mobileLogoutSchema,
  mobileRefreshSchema,
  registerSchema,
  resendVerificationSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from '@/lib/validation/auth.validation';
import { RefreshRecoveryRepository } from '@/repositories/refresh-recovery.repository';
import { SessionRepository } from '@/repositories/session.repository';
import { buildSafeRuntimeContext } from '@/services/admin.service';
import { AuditLogService } from '@/services/audit-log.service';
import { AuthService, type EmailVerificationHook } from '@/services/auth.service';
import { EmailService } from '@/services/email.service';
import { EntitlementService } from '@/services/entitlement.service';
import {
  inspectExistingSuperAdminState,
  provisionInitialSuperAdminFromWeb,
} from '@/services/super-admin-bootstrap.service';

export interface AuthHandlerOverrides {
  env?: AppEnv;
  logger?: Logger;
  verificationHook?: EmailVerificationHook;
}

const TERMINAL_REFRESH_ERROR_CODES = new Set([
  'REFRESH_TOKEN_MISSING',
  'INVALID_REFRESH_TOKEN',
  'REFRESH_TOKEN_REUSED',
  'SESSION_REVOKED',
  'REFRESH_TOKEN_EXPIRED',
  'ACCOUNT_SUSPENDED',
  'ACCOUNT_INACTIVE',
]);

const authServiceByEnv = new WeakMap<AppEnv, AuthService>();

function getAuthService(
  env: AppEnv,
  logger?: Logger,
  verificationHook?: EmailVerificationHook,
): AuthService {
  if (!verificationHook) {
    const cached = authServiceByEnv.get(env);
    if (cached) return cached;
  }
  const sessionRepo = new SessionRepository();
  const recoveryRepo = new RefreshRecoveryRepository();
  const auditService = new AuditLogService(logger);
  const emailService = new EmailService(env, logger);
  const service = new AuthService(
    env,
    sessionRepo,
    auditService,
    verificationHook,
    recoveryRepo,
    emailService,
  );
  if (!verificationHook) {
    authServiceByEnv.set(env, service);
  }
  return service;
}

function extractIdempotencyKeyHeader(req: NextRequest): string | undefined {
  const primary = req.headers.get('idempotency-key') ?? undefined;
  const alt = req.headers.get('x-idempotency-key') ?? undefined;

  if (primary !== undefined && alt !== undefined && primary.trim() !== alt.trim()) {
    throw new AppError(
      400,
      'INVALID_IDEMPOTENCY_KEY',
      'Conflicting Idempotency-Key and X-Idempotency-Key headers supplied.',
    );
  }

  return primary ?? alt;
}

type ClientPlatform = 'web' | 'mobile';

function hasBrowserContext(req: NextRequest, env: AppEnv): boolean {
  const browserHeaders = [
    'origin',
    'referer',
    'sec-fetch-site',
    'sec-fetch-mode',
    'sec-fetch-dest',
  ];
  if (browserHeaders.some((header) => Boolean(req.headers.get(header)))) {
    return true;
  }
  return Boolean(
    getRequestCookie(req, env.ACCESS_COOKIE_NAME) ||
    getRequestCookie(req, env.REFRESH_COOKIE_NAME) ||
    getRequestCookie(req, env.CSRF_COOKIE_NAME),
  );
}

function resolveClientPlatform(req: NextRequest, env: AppEnv): ClientPlatform {
  const raw = req.headers.get('x-client-platform');
  if (raw === null) {
    return 'web';
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'web') {
    return 'web';
  }
  if (normalized === 'mobile') {
    if (hasBrowserContext(req, env)) {
      throw new AppError(
        403,
        'NATIVE_AUTH_BROWSER_FORBIDDEN',
        'Native mobile authentication cannot be used from browser requests.',
      );
    }
    return 'mobile';
  }
  throw new AppError(
    400,
    'INVALID_CLIENT_PLATFORM',
    'Unsupported X-Client-Platform header value. Expected "web" or "mobile".',
  );
}

function buildMobileTokensPayload(
  env: Pick<AppEnv, 'JWT_ACCESS_EXPIRES_IN'>,
  tokens: {
    accessToken: string;
    refreshToken: string;
    rememberMe: boolean;
  },
) {
  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    tokenType: 'Bearer' as const,
    accessExpiresIn: env.JWT_ACCESS_EXPIRES_IN,
    accessExpiresInSeconds: Math.floor(parseDurationToMs(env.JWT_ACCESS_EXPIRES_IN) / 1000),
    rememberMe: tokens.rememberMe,
  };
}

export function createAuthHandlers(overrides: AuthHandlerOverrides = {}) {
  const OPTIONS = createOptionsHandler(overrides.env);

  const getCsrf = createApiHandler(
    {
      requireDb: false,
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    ({ requestId, env }) => {
      const csrfToken = generateCsrfToken();
      const res = nextSuccess(requestId, 200, { csrfToken });
      setCsrfCookie(res, env, csrfToken);
      return res;
    },
  );

  const getSetupStatus = createApiHandler(
    {
      requireDb: true,
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, env }) => {
      if (!env.MONGODB_URI) {
        throw new AppError(
          503,
          'DATABASE_NOT_CONFIGURED',
          'Database connection is not configured.',
        );
      }
      const state = await inspectExistingSuperAdminState();
      const superAdminExists = state !== 'none';
      return nextSuccess(requestId, 200, {
        setupRequired: !superAdminExists,
        superAdminExists,
      });
    },
  );

  const initialSetup = createApiHandler(
    {
      requireDb: true,
      csrfMode: 'required',
      rateLimit: (env) => ({
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        max: env.AUTH_RATE_LIMIT_MAX,
        keyPrefix: 'auth-initial-setup',
      }),
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, env, logger, body, meta }) => {
      const input = initialSetupSchema.parse(body);
      const auditService = new AuditLogService(logger);
      const createdUser = await provisionInitialSuperAdminFromWeb(env, input, meta, {
        auditService,
      });

      const authService = getAuthService(env, logger, overrides.verificationHook);
      const sessionResult = await authService.issueSessionForUser(
        createdUser,
        meta,
        true,
        'AUTH_LOGIN_SUCCESS',
      );

      const res = nextSuccess(requestId, 201, {
        user: sessionResult.user,
        csrfToken: sessionResult.tokens.csrfToken,
      });
      setAuthCookies(res, env, sessionResult.tokens);
      res.headers.set('X-CSRF-Token', sessionResult.tokens.csrfToken);
      return res;
    },
  );

  const register = createApiHandler(
    {
      requireDb: true,
      csrfMode: 'exempt',
      rateLimit: (env) => ({
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        max: env.AUTH_RATE_LIMIT_MAX,
        keyPrefix: 'auth-register',
      }),
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ req, requestId, env, logger, body, meta }) => {
      const platform = resolveClientPlatform(req, env);
      const input = registerSchema.parse(body);
      const authService = getAuthService(env, logger, overrides.verificationHook);
      const result = await authService.register(input, meta);

      if (platform === 'mobile') {
        return nextSuccess(requestId, 201, {
          user: result.user,
          verificationRequired: result.verificationRequired,
          restrictedSession: result.restrictedSession,
          tokens: buildMobileTokensPayload(env, result.tokens),
          ...(result.emailDelivery ? { emailDelivery: result.emailDelivery } : {}),
        });
      }

      const res = nextSuccess(requestId, 201, {
        user: result.user,
        verificationRequired: result.verificationRequired,
        restrictedSession: result.restrictedSession,
        csrfToken: result.tokens.csrfToken,
        ...(result.emailDelivery ? { emailDelivery: result.emailDelivery } : {}),
      });
      setAuthCookies(res, env, result.tokens);
      res.headers.set('X-CSRF-Token', result.tokens.csrfToken);
      return res;
    },
  );

  const verifyEmail = createApiHandler(
    {
      requireDb: true,
      csrfMode: 'exempt',
      rateLimit: (env) => ({
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        max: env.AUTH_RATE_LIMIT_MAX,
        keyPrefix: 'auth-verify-email',
      }),
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, env, logger, body, meta }) => {
      const input = verifyEmailSchema.parse(body);
      const authService = getAuthService(env, logger, overrides.verificationHook);
      const result = await authService.verifyEmail(input, meta);
      return nextSuccess(requestId, 200, result);
    },
  );

  const resendVerification = createApiHandler(
    {
      requireDb: true,
      csrfMode: 'exempt',
      rateLimit: (env) => ({
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        max: env.AUTH_RATE_LIMIT_MAX,
        keyPrefix: 'auth-resend-verify-ip',
      }),
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, env, logger, body, meta }) => {
      const input = resendVerificationSchema.parse(body);
      const authService = getAuthService(env, logger, overrides.verificationHook);
      const result = await authService.resendVerification(input, meta);
      return nextSuccess(requestId, 200, result);
    },
  );

  const forgotPassword = createApiHandler(
    {
      requireDb: true,
      csrfMode: 'exempt',
      rateLimit: (env) => ({
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        max: env.AUTH_RATE_LIMIT_MAX,
        keyPrefix: 'auth-forgot-pwd-ip',
      }),
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, env, logger, body, meta }) => {
      const input = forgotPasswordSchema.parse(body);
      const authService = getAuthService(env, logger, overrides.verificationHook);
      const result = await authService.forgotPassword(input, meta);
      return nextSuccess(requestId, 200, result);
    },
  );

  const resetPassword = createApiHandler(
    {
      requireDb: true,
      csrfMode: 'exempt',
      rateLimit: (env) => ({
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        max: env.AUTH_RATE_LIMIT_MAX,
        keyPrefix: 'auth-reset-pwd-ip',
      }),
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, env, logger, body, meta }) => {
      const input = resetPasswordSchema.parse(body);
      const authService = getAuthService(env, logger, overrides.verificationHook);
      const result = await authService.resetPassword(input, meta);
      const res = nextSuccess(requestId, 200, result);
      clearAuthCookies(res, env);
      return res;
    },
  );

  const login = createApiHandler(
    {
      requireDb: true,
      csrfMode: 'exempt',
      rateLimit: (env) => ({
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        max: env.AUTH_RATE_LIMIT_MAX,
        keyPrefix: 'auth-login',
      }),
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ req, requestId, env, logger, body, meta }) => {
      const platform = resolveClientPlatform(req, env);
      const input = loginSchema.parse(body);
      const authService = getAuthService(env, logger, overrides.verificationHook);
      const result = await authService.login(input, meta);

      if (platform === 'mobile') {
        return nextSuccess(requestId, 200, {
          user: result.user,
          restrictedSession: Boolean(result.restrictedSession),
          tokens: buildMobileTokensPayload(env, result.tokens),
          ...(result.user.role !== 'member' ? { runtime: buildSafeRuntimeContext(env) } : {}),
        });
      }

      const res = nextSuccess(requestId, 200, {
        user: result.user,
        restrictedSession: Boolean(result.restrictedSession),
        csrfToken: result.tokens.csrfToken,
        ...(result.user.role !== 'member' ? { runtime: buildSafeRuntimeContext(env) } : {}),
      });
      setAuthCookies(res, env, result.tokens);
      res.headers.set('X-CSRF-Token', result.tokens.csrfToken);
      return res;
    },
  );

  const refresh = createApiHandler(
    {
      requireDb: true,
      csrfMode: 'auto',
      rateLimit: (env) => ({
        windowMs: env.AUTH_RATE_LIMIT_WINDOW_MS,
        max: Math.max(env.AUTH_RATE_LIMIT_MAX, env.AUTH_RATE_LIMIT_MAX * 2),
        keyPrefix: 'auth-refresh',
      }),
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ req, requestId, env, logger, body, meta }) => {
      const platform = resolveClientPlatform(req, env);
      const rawRefreshToken =
        platform === 'mobile'
          ? mobileRefreshSchema.parse(body).refreshToken
          : getRequestCookie(req, env.REFRESH_COOKIE_NAME);
      const idempotencyKey = extractIdempotencyKeyHeader(req);
      const authService = getAuthService(env, logger, overrides.verificationHook);

      try {
        const result = await authService.refresh(rawRefreshToken, meta, { idempotencyKey });
        const restrictedSession =
          result.user.role === 'member' &&
          (result.user.accountStatus === 'pending_verification' || !result.user.emailVerified);

        if (platform === 'mobile') {
          return nextSuccess(requestId, 200, {
            user: result.user,
            restrictedSession,
            tokens: buildMobileTokensPayload(env, result.tokens),
          });
        }

        const res = nextSuccess(requestId, 200, {
          user: result.user,
          restrictedSession,
          csrfToken: result.tokens.csrfToken,
        });
        setAuthCookies(res, env, result.tokens);
        res.headers.set('X-CSRF-Token', result.tokens.csrfToken);
        return res;
      } catch (err) {
        if (err instanceof AppError && TERMINAL_REFRESH_ERROR_CODES.has(err.code)) {
          const { handleRouteError } = await import('@/lib/http/errorHandler');
          const formatted = handleRouteError(err, requestId, logger, env.NODE_ENV === 'production');
          if (platform === 'web') {
            clearAuthCookies(formatted, env);
          }
          return formatted;
        }
        throw err;
      }
    },
  );

  const logout = createApiHandler(
    {
      requireDb: true,
      optionalAuth: true,
      csrfMode: 'auto',
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ req, requestId, env, logger, auth, body, meta }) => {
      const platform = resolveClientPlatform(req, env);
      const rawRefreshToken =
        platform === 'mobile'
          ? mobileLogoutSchema.parse(body ?? {}).refreshToken
          : getRequestCookie(req, env.REFRESH_COOKIE_NAME);
      const authService = getAuthService(env, logger, overrides.verificationHook);
      await authService.logout(rawRefreshToken, auth?.userId, meta);
      if (platform === 'mobile' && !rawRefreshToken && auth?.userId && auth?.sessionId) {
        await authService.revokeSession(auth.userId, auth.sessionId, meta);
      }
      const res = nextSuccess(requestId, 200, { loggedOut: true });
      if (platform === 'web') {
        clearAuthCookies(res, env);
      }
      return res;
    },
  );

  const logoutAll = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      csrfMode: 'auto',
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ req, requestId, env, logger, auth, meta }) => {
      const platform = resolveClientPlatform(req, env);
      const authService = getAuthService(env, logger, overrides.verificationHook);
      if (auth?.userId) {
        await authService.logoutAll(auth.userId, meta);
      }
      const res = nextSuccess(requestId, 200, { loggedOutAll: true });
      if (platform === 'web') {
        clearAuthCookies(res, env);
      }
      return res;
    },
  );

  const changePassword = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      csrfMode: 'auto',
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ req, requestId, env, logger, auth, body, meta }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const platform = resolveClientPlatform(req, env);
      const input = changePasswordSchema.parse(body);
      const authService = getAuthService(env, logger, overrides.verificationHook);
      const result = await authService.changePassword(auth.userId, input, meta);

      if (platform === 'mobile') {
        return nextSuccess(requestId, 200, {
          user: result.user,
          restrictedSession: Boolean(result.restrictedSession),
          tokens: buildMobileTokensPayload(env, result.tokens),
          ...(result.user.role !== 'member' ? { runtime: buildSafeRuntimeContext(env) } : {}),
        });
      }

      const res = nextSuccess(requestId, 200, {
        user: result.user,
        restrictedSession: Boolean(result.restrictedSession),
        csrfToken: result.tokens.csrfToken,
        ...(result.user.role !== 'member' ? { runtime: buildSafeRuntimeContext(env) } : {}),
      });
      setAuthCookies(res, env, result.tokens);
      res.headers.set('X-CSRF-Token', result.tokens.csrfToken);
      return res;
    },
  );

  const me = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, env, auth }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const entitlementService = new EntitlementService();
      const resolved = await entitlementService.resolveForUser(auth.userId);
      return nextSuccess(requestId, 200, {
        user: auth.user,
        entitlement: resolved.snapshot,
        ...(auth.role !== 'member' ? { runtime: buildSafeRuntimeContext(env) } : {}),
      });
    },
  );

  const listSessions = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ requestId, env, logger, auth }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const authService = getAuthService(env, logger, overrides.verificationHook);
      const sessions = await authService.listSessions(auth.userId, auth.sessionId);
      return nextSuccess(requestId, 200, { sessions });
    },
  );

  const revokeSession = createApiHandler(
    {
      requireDb: true,
      requireAuth: true,
      csrfMode: 'auto',
      envOverride: overrides.env,
      loggerOverride: overrides.logger,
    },
    async ({ req, requestId, env, logger, auth, params, meta }) => {
      if (!auth) {
        throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
      }
      const platform = resolveClientPlatform(req, env);
      const sessionId = params.sessionId ?? '';
      const authService = getAuthService(env, logger, overrides.verificationHook);
      const result = await authService.revokeSession(auth.userId, sessionId, meta);
      const res = nextSuccess(requestId, 200, result);
      if (platform === 'web' && sessionId === auth.sessionId) {
        clearAuthCookies(res, env);
      }
      return res;
    },
  );

  return {
    OPTIONS,
    getCsrf,
    getSetupStatus,
    initialSetup,
    register,
    verifyEmail,
    resendVerification,
    forgotPassword,
    resetPassword,
    login,
    refresh,
    logout,
    logoutAll,
    changePassword,
    me,
    listSessions,
    revokeSession,
  };
}
