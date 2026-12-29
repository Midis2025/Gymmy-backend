import type { NextResponse } from 'next/server';
import type { AppEnv } from '@/lib/config/env';
import { parseDurationToMs } from './token.utils';

export type AuthCookieEnv = Pick<
  AppEnv,
  | 'COOKIE_DOMAIN'
  | 'COOKIE_SAME_SITE'
  | 'COOKIE_SECURE'
  | 'ACCESS_COOKIE_NAME'
  | 'REFRESH_COOKIE_NAME'
  | 'CSRF_COOKIE_NAME'
  | 'JWT_ACCESS_EXPIRES_IN'
  | 'REFRESH_TOKEN_EXPIRES_IN'
>;

export interface SetAuthCookiesInput {
  accessToken: string;
  refreshToken: string;
  csrfToken: string;
  rememberMe: boolean;
}

function baseCookieConfig(
  env: Pick<AuthCookieEnv, 'COOKIE_DOMAIN' | 'COOKIE_SAME_SITE' | 'COOKIE_SECURE'>,
) {
  return {
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAME_SITE,
    ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
  } as const;
}

export function setAuthCookies(
  res: NextResponse,
  env: AuthCookieEnv,
  input: SetAuthCookiesInput,
): void {
  const shared = baseCookieConfig(env);
  const accessMaxAgeSeconds = Math.floor(parseDurationToMs(env.JWT_ACCESS_EXPIRES_IN) / 1000);
  const refreshMaxAgeSeconds = Math.floor(parseDurationToMs(env.REFRESH_TOKEN_EXPIRES_IN) / 1000);

  res.cookies.set(env.ACCESS_COOKIE_NAME, input.accessToken, {
    ...shared,
    httpOnly: true,
    path: '/',
    maxAge: accessMaxAgeSeconds,
  });

  res.cookies.set(env.REFRESH_COOKIE_NAME, input.refreshToken, {
    ...shared,
    httpOnly: true,
    path: '/api/v1/auth',
    ...(input.rememberMe ? { maxAge: refreshMaxAgeSeconds } : {}),
  });

  res.cookies.set(env.CSRF_COOKIE_NAME, input.csrfToken, {
    ...shared,
    httpOnly: false,
    path: '/',
    ...(input.rememberMe ? { maxAge: refreshMaxAgeSeconds } : {}),
  });
}

export function setCsrfCookie(res: NextResponse, env: AuthCookieEnv, csrfToken: string): void {
  const shared = baseCookieConfig(env);
  res.cookies.set(env.CSRF_COOKIE_NAME, csrfToken, {
    ...shared,
    httpOnly: false,
    path: '/',
  });
}

export function clearAuthCookies(res: NextResponse, env: AuthCookieEnv): void {
  const shared = baseCookieConfig(env);

  res.cookies.set(env.ACCESS_COOKIE_NAME, '', {
    ...shared,
    httpOnly: true,
    path: '/',
    maxAge: 0,
  });

  res.cookies.set(env.REFRESH_COOKIE_NAME, '', {
    ...shared,
    httpOnly: true,
    path: '/api/v1/auth',
    maxAge: 0,
  });

  res.cookies.set(env.CSRF_COOKIE_NAME, '', {
    ...shared,
    httpOnly: false,
    path: '/',
    maxAge: 0,
  });
}
