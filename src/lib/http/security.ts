import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { verifyAccessToken } from '@/lib/auth/token.utils';
import type { AppEnv } from '@/lib/config/env';
import { toUserPublicDto } from '@/lib/users/user.mapper';
import { AppError } from '@/lib/utils/AppError';
import { UserModel, type IUser, type UserRole } from '@/models/user.model';
import { SessionRepository } from '@/repositories/session.repository';
import type { AuthContext } from '@/types/api';

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

export function resolveRequestId(req: NextRequest | Request): string {
  const incoming = req.headers.get('x-request-id')?.trim();
  if (incoming && SAFE_REQUEST_ID_PATTERN.test(incoming)) {
    return incoming;
  }
  return randomUUID();
}

/**
 * Resolves the client address used for rate-limit partitioning and audit records.
 *
 * `X-Forwarded-For` is a client-writable request header. A caller may send its
 * own chain, and an edge that appends (rather than replaces) leaves that forged
 * value at the FRONT of the list. Reading the first entry therefore lets a
 * caller choose its own rate-limit bucket and its own audit-log IP by rotating a
 * header — see Phase 6.6 finding SEC-6601.
 *
 * The right-most entry is the hop our own edge observed, which is the only part
 * of the chain a caller cannot forge: with a platform that replaces the header
 * (one entry) and with one that appends (forged entries first), the last entry
 * is the real peer in both cases. Deployments behind more than one trusted
 * reverse proxy must revisit this selection.
 */
export function extractClientIp(req: NextRequest | Request): string | null {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const hops = forwarded
      .split(',')
      .map((hop) => hop.trim())
      .filter((hop) => hop.length > 0);
    const closest = hops[hops.length - 1];
    if (closest) return closest.slice(0, 64);
  }
  const realIp = req.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp.slice(0, 64);
  return '127.0.0.1';
}

export function extractRequestMeta(req: NextRequest | Request): {
  ipAddress: string | null;
  userAgent: string | null;
} {
  const ipAddress = extractClientIp(req);
  const uaRaw = req.headers.get('user-agent');
  const userAgent =
    typeof uaRaw === 'string' && uaRaw.trim().length > 0 ? uaRaw.trim().slice(0, 512) : null;
  return { ipAddress, userAgent };
}

function parseCookieHeader(rawCookieHeader: string | null): Record<string, string> {
  if (!rawCookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of rawCookieHeader.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const rawVal = trimmed.slice(eqIdx + 1).trim();
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

export function getRequestCookie(req: NextRequest | Request, name: string): string | undefined {
  if ('cookies' in req && typeof req.cookies?.get === 'function') {
    const val = req.cookies.get(name)?.value;
    if (typeof val === 'string' && val.length > 0) return val;
  }
  const parsed = parseCookieHeader(req.headers.get('cookie'));
  const val = parsed[name];
  return typeof val === 'string' && val.length > 0 ? val : undefined;
}

function safeCompareTokens(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

export function validateOriginHeader(
  req: NextRequest | Request,
  env: Pick<AppEnv, 'ALLOWED_ORIGINS'>,
): void {
  if (SAFE_HTTP_METHODS.has(req.method.toUpperCase())) {
    return;
  }

  const allowed = new Set(env.ALLOWED_ORIGINS);
  const originHeader = req.headers.get('origin');
  if (originHeader !== null) {
    if (!allowed.has(originHeader)) {
      throw new AppError(403, 'ORIGIN_NOT_ALLOWED', 'Request origin is not permitted.');
    }
    return;
  }

  const refererHeader = req.headers.get('referer');
  if (refererHeader !== null) {
    try {
      const refererOrigin = new URL(refererHeader).origin;
      if (!allowed.has(refererOrigin)) {
        throw new AppError(403, 'ORIGIN_NOT_ALLOWED', 'Request referer origin is not permitted.');
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(403, 'ORIGIN_NOT_ALLOWED', 'Invalid request referer header.');
    }
  }
}

export type CsrfMode = 'auto' | 'required' | 'exempt';

export function validateCsrfProtection(
  req: NextRequest | Request,
  env: Pick<AppEnv, 'ACCESS_COOKIE_NAME' | 'REFRESH_COOKIE_NAME' | 'CSRF_COOKIE_NAME'>,
  mode: CsrfMode = 'auto',
): void {
  if (SAFE_HTTP_METHODS.has(req.method.toUpperCase()) || mode === 'exempt') {
    return;
  }

  const hasAuthCookie = Boolean(
    getRequestCookie(req, env.ACCESS_COOKIE_NAME) ?? getRequestCookie(req, env.REFRESH_COOKIE_NAME),
  );

  if (mode === 'auto' && !hasAuthCookie) {
    return;
  }

  const csrfCookie = getRequestCookie(req, env.CSRF_COOKIE_NAME);
  const csrfHeader = req.headers.get('x-csrf-token');

  if (!csrfCookie || !csrfHeader || !safeCompareTokens(csrfCookie, csrfHeader)) {
    throw new AppError(403, 'CSRF_TOKEN_INVALID', 'Invalid or missing CSRF token.');
  }
}

function extractAccessToken(req: NextRequest | Request, accessCookieName: string): string | null {
  const cookieVal = getRequestCookie(req, accessCookieName);
  if (cookieVal && cookieVal.trim().length > 0) {
    return cookieVal.trim();
  }

  const authHeader = req.headers.get('authorization');
  if (authHeader?.startsWith('Bearer ')) {
    const bearer = authHeader.slice('Bearer '.length).trim();
    if (bearer.length > 0) {
      return bearer;
    }
  }

  return null;
}

export function assertSessionAccountEligible(
  user: Pick<IUser, 'role' | 'accountStatus' | 'emailVerified'>,
): { restrictedMember: boolean } {
  if (user.accountStatus === 'suspended') {
    throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account has been suspended.');
  }

  if (user.accountStatus === 'deleted') {
    throw new AppError(401, 'INVALID_ACCESS_TOKEN', 'Authentication session is no longer valid.');
  }

  if (user.role === 'member' && user.accountStatus === 'pending_verification') {
    return { restrictedMember: true };
  }

  if (user.accountStatus !== 'active') {
    throw new AppError(403, 'ACCOUNT_INACTIVE', 'Account is not active.');
  }

  if (user.role !== 'member' && !user.emailVerified) {
    throw new AppError(
      403,
      'EMAIL_VERIFICATION_REQUIRED',
      'Please verify your email address before accessing administrator features.',
    );
  }

  return { restrictedMember: false };
}

export async function authenticateRequest(
  req: NextRequest | Request,
  env: Pick<AppEnv, 'JWT_ACCESS_SECRET' | 'JWT_ISSUER' | 'JWT_AUDIENCE' | 'ACCESS_COOKIE_NAME'>,
  sessionRepo = new SessionRepository(),
): Promise<AuthContext> {
  const rawToken = extractAccessToken(req, env.ACCESS_COOKIE_NAME);
  if (!rawToken) {
    throw new AppError(401, 'AUTHENTICATION_REQUIRED', 'Authentication is required.');
  }

  const claims = verifyAccessToken(rawToken, env);

  const user = await UserModel.findById(claims.sub);
  if (!user) {
    throw new AppError(401, 'INVALID_ACCESS_TOKEN', 'Authentication session is no longer valid.');
  }

  assertSessionAccountEligible(user);

  if (user.tokenVersion !== claims.tv) {
    throw new AppError(401, 'TOKEN_REVOKED', 'Authentication token has been invalidated.');
  }

  const activeSession = await sessionRepo.findActiveById(claims.sid, user._id, new Date());
  if (!activeSession) {
    throw new AppError(401, 'SESSION_REVOKED', 'Authentication session is no longer active.');
  }

  return {
    userId: user._id.toString(),
    sessionId: activeSession._id.toString(),
    role: user.role,
    user: toUserPublicDto(user),
  };
}

export function assertHasRole(auth: AuthContext, allowedRoles: readonly UserRole[]): void {
  if (!allowedRoles.includes(auth.role)) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to perform this action.');
  }
}

export function parseBodyLimitToBytes(bodyLimit: string): number {
  const match = /^(\d+)(b|kb|mb)$/i.exec(bodyLimit.trim());
  if (!match) return 100 * 1024;
  const amount = Number(match[1]);
  const unit = match[2]?.toLowerCase();
  if (unit === 'mb') return amount * 1024 * 1024;
  if (unit === 'kb') return amount * 1024;
  return amount;
}

export async function parseBoundedJsonBody(
  req: NextRequest | Request,
  bodyLimit: string,
): Promise<unknown> {
  const maxBytes = parseBodyLimitToBytes(bodyLimit);
  const contentLengthHeader = req.headers.get('content-length');
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      throw new AppError(
        413,
        'PAYLOAD_TOO_LARGE',
        'Request payload exceeds the maximum allowed size.',
      );
    }
  }

  const rawText = await req.text();
  if (Buffer.byteLength(rawText, 'utf8') > maxBytes) {
    throw new AppError(
      413,
      'PAYLOAD_TOO_LARGE',
      'Request payload exceeds the maximum allowed size.',
    );
  }

  if (rawText.trim().length === 0) {
    return {};
  }

  try {
    return JSON.parse(rawText) as unknown;
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Malformed JSON in request body.');
  }
}
