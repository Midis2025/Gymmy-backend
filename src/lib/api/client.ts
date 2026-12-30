import type { ApiErrorResponse, ApiSuccessResponse } from './types';

export class ApiClientError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: Array<{ field?: string; message: string }>,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

const CSRF_COOKIE_NAME = 'gymmy_csrf';
const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const REFRESH_ELIGIBLE_CODES = new Set(['ACCESS_TOKEN_EXPIRED', 'AUTHENTICATION_REQUIRED']);
const NON_REFRESHABLE_PATHS = new Set([
  '/api/v1/auth/login',
  '/api/v1/auth/initial-setup',
  '/api/v1/auth/refresh',
  '/api/v1/auth/csrf',
  '/api/v1/auth/verify-email',
  '/api/v1/auth/resend-verification',
  '/api/v1/auth/forgot-password',
  '/api/v1/auth/reset-password',
  '/api/v1/admin/invitations/accept',
]);

let inFlightRefreshPromise: Promise<boolean> | null = null;
let csrfTokenMemoryCache: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function registerUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export function setCsrfMemoryToken(token: string | null): void {
  csrfTokenMemoryCache = token;
}

export function resetClientAuthStateForTests(): void {
  inFlightRefreshPromise = null;
  csrfTokenMemoryCache = null;
}

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') {
    return null;
  }
  const cookies = document.cookie ? document.cookie.split(';') : [];
  const prefix = `${name}=`;
  for (const part of cookies) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      const value = decodeURIComponent(trimmed.slice(prefix.length));
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

async function ensureCsrfToken(): Promise<string | null> {
  const fromCookie = readCookie(CSRF_COOKIE_NAME);
  if (fromCookie) {
    csrfTokenMemoryCache = fromCookie;
    return fromCookie;
  }
  if (csrfTokenMemoryCache) {
    return csrfTokenMemoryCache;
  }

  try {
    const res = await fetch('/api/v1/auth/csrf', {
      method: 'GET',
      credentials: 'include',
    });
    if (!res.ok) {
      return null;
    }
    const json = (await res.json()) as ApiSuccessResponse<{ csrfToken: string }>;
    if (json.success && json.data?.csrfToken) {
      csrfTokenMemoryCache = json.data.csrfToken;
      return json.data.csrfToken;
    }
  } catch {
    return null;
  }
  return null;
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `gymmy-ref-${crypto.randomUUID()}`;
  }
  return `gymmy-ref-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

async function executeRefreshRequest(): Promise<boolean> {
  const csrfToken = await ensureCsrfToken();
  const idempotencyKey = generateIdempotencyKey();

  const attempt = async (): Promise<Response> => {
    const headers: Record<string, string> = {
      'Idempotency-Key': idempotencyKey,
    };
    if (csrfToken) {
      headers['X-CSRF-Token'] = csrfToken;
    }
    return fetch('/api/v1/auth/refresh', {
      method: 'POST',
      credentials: 'include',
      headers,
    });
  };

  let res: Response;
  try {
    res = await attempt();
  } catch {
    try {
      res = await attempt();
    } catch {
      return false;
    }
  }

  if (!res.ok) {
    csrfTokenMemoryCache = null;
    return false;
  }

  try {
    const body = (await res.json()) as ApiSuccessResponse<{ csrfToken?: string }>;
    if (body.success && body.data?.csrfToken) {
      csrfTokenMemoryCache = body.data.csrfToken;
    }
  } catch {
    // Cookies still carry refreshed credentials even if JSON body wasn't read
  }
  return true;
}

export async function refreshSessionSingleFlight(): Promise<boolean> {
  if (inFlightRefreshPromise) {
    return inFlightRefreshPromise;
  }

  const run = async (): Promise<boolean> => {
    if (typeof navigator !== 'undefined' && navigator.locks?.request) {
      return navigator.locks.request('gymmy_admin_refresh_lock', () => executeRefreshRequest());
    }
    return executeRefreshRequest();
  };

  inFlightRefreshPromise = run().finally(() => {
    inFlightRefreshPromise = null;
  });

  return inFlightRefreshPromise;
}

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  skipRefresh?: boolean;
  _retried?: boolean;
}

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase() as NonNullable<
    ApiRequestOptions['method']
  >;
  const headers: Record<string, string> = {};

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (STATE_CHANGING_METHODS.has(method)) {
    const csrf = await ensureCsrfToken();
    if (csrf) {
      headers['X-CSRF-Token'] = csrf;
    }
  }

  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'include',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new ApiClientError(0, 'NETWORK_ERROR', 'Unable to reach the Gymmy server.');
  }

  let payload: ApiSuccessResponse<T> | ApiErrorResponse | null = null;
  try {
    payload = (await res.json()) as ApiSuccessResponse<T> | ApiErrorResponse;
  } catch {
    payload = null;
  }

  if (!res.ok) {
    const errBody = payload && !payload.success ? payload.error : null;
    const code = errBody?.code ?? `HTTP_${String(res.status)}`;
    const message = errBody?.message ?? 'Request failed.';

    const canAttemptRefresh =
      res.status === 401 &&
      !options.skipRefresh &&
      !options._retried &&
      !NON_REFRESHABLE_PATHS.has(path) &&
      REFRESH_ELIGIBLE_CODES.has(code);

    if (canAttemptRefresh) {
      const refreshed = await refreshSessionSingleFlight();
      if (refreshed) {
        return apiRequest<T>(path, { ...options, _retried: true });
      }
      unauthorizedHandler?.();
    }

    throw new ApiClientError(res.status, code, message, errBody?.details);
  }

  if (!payload || !payload.success) {
    throw new ApiClientError(res.status, 'INVALID_RESPONSE', 'Unexpected server response format.');
  }

  return payload.data;
}
