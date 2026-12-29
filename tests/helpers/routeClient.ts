import { NextRequest } from 'next/server';
import type { NextResponse } from 'next/server';

/**
 * Invokes Next.js App Router route handlers directly, in-process.
 *
 * This replaces the Express + supertest harness used before Stage 6.2. Handlers
 * are plain `(NextRequest, { params }) => Promise<NextResponse>` functions, so the
 * entire `createApiHandler` pipeline — CORS, Origin, CSRF, body limits, rate
 * limiting, auth and RBAC — executes exactly as it does in production, with no
 * HTTP server and no network.
 */
export type RouteHandler = (
  req: NextRequest,
  ctx?: { params?: Promise<Record<string, string>> },
) => Promise<NextResponse> | NextResponse;

export interface RouteResponse<T = unknown> {
  status: number;
  body: T;
  text: string;
  headers: Headers;
  /** Cookies set by this response, name -> value ('' means cleared). */
  cookies: Record<string, string>;
  /** Raw Set-Cookie strings, for asserting HttpOnly / SameSite / Path attributes. */
  rawSetCookie: string[];
}

export interface CallRouteOptions {
  method?: string;
  path?: string;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  /** Sent verbatim; use to craft malformed JSON or oversized payloads. */
  rawBody?: string;
  headers?: Record<string, string>;
  cookies?: Record<string, string>;
  params?: Record<string, string>;
  origin?: string | null;
  csrfToken?: string;
  contentType?: string | null;
}

const BASE = 'http://localhost:3000';

function buildUrl(path: string, query?: CallRouteOptions['query']): string {
  const url = new URL(path.startsWith('http') ? path : `${BASE}${path}`);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

function parseSetCookies(res: NextResponse): {
  cookies: Record<string, string>;
  raw: string[];
} {
  const raw =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : res.headers.get('set-cookie')
        ? [res.headers.get('set-cookie') as string]
        : [];

  const cookies: Record<string, string> = {};
  for (const entry of raw) {
    const first = entry.split(';')[0] ?? '';
    const eq = first.indexOf('=');
    if (eq === -1) continue;
    const name = first.slice(0, eq).trim();
    const value = first.slice(eq + 1).trim();
    if (name) {
      try {
        cookies[name] = decodeURIComponent(value);
      } catch {
        cookies[name] = value;
      }
    }
  }
  return { cookies, raw };
}

export async function callRoute<T = unknown>(
  handler: RouteHandler,
  options: CallRouteOptions = {},
): Promise<RouteResponse<T>> {
  const method = (options.method ?? 'GET').toUpperCase();
  const url = buildUrl(options.path ?? '/api/v1/test', options.query);

  const headers = new Headers();
  for (const [k, v] of Object.entries(options.headers ?? {})) {
    headers.set(k, v);
  }

  if (options.origin !== null && !headers.has('origin')) {
    headers.set('origin', options.origin ?? BASE);
  }
  if (options.csrfToken !== undefined) {
    headers.set('x-csrf-token', options.csrfToken);
  }

  const cookieEntries = Object.entries(options.cookies ?? {}).filter(
    ([, v]) => v !== undefined && v !== '',
  );
  if (cookieEntries.length > 0) {
    headers.set(
      'cookie',
      cookieEntries.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; '),
    );
  }

  let payload: string | undefined;
  if (options.rawBody !== undefined) {
    payload = options.rawBody;
  } else if (options.body !== undefined) {
    payload = JSON.stringify(options.body);
  }

  if (payload !== undefined) {
    if (options.contentType !== null && !headers.has('content-type')) {
      headers.set('content-type', options.contentType ?? 'application/json');
    }
    headers.set('content-length', String(Buffer.byteLength(payload, 'utf8')));
  }

  const req = new NextRequest(url, {
    method,
    headers,
    ...(payload !== undefined && method !== 'GET' && method !== 'HEAD' ? { body: payload } : {}),
  });

  const ctx = options.params
    ? { params: Promise.resolve(options.params) }
    : { params: Promise.resolve({}) };

  const res = await handler(req, ctx);

  const text = await res.text();
  let body: unknown = undefined;
  if (text.length > 0) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }

  const { cookies, raw } = parseSetCookies(res);

  return {
    status: res.status,
    body: body as T,
    text,
    headers: res.headers,
    cookies,
    rawSetCookie: raw,
  };
}

/**
 * Minimal cookie jar so multi-step browser flows (login -> refresh -> logout)
 * can be expressed the way a real client experiences them.
 */
export class CookieJar {
  private store = new Map<string, string>();

  absorb(res: RouteResponse): this {
    for (const [name, value] of Object.entries(res.cookies)) {
      if (value === '') {
        this.store.delete(name);
      } else {
        this.store.set(name, value);
      }
    }
    return this;
  }

  set(name: string, value: string): this {
    this.store.set(name, value);
    return this;
  }

  get(name: string): string | undefined {
    return this.store.get(name);
  }

  remove(name: string): this {
    this.store.delete(name);
    return this;
  }

  clear(): this {
    this.store.clear();
    return this;
  }

  toObject(): Record<string, string> {
    return Object.fromEntries(this.store.entries());
  }
}

/** Shape assertions shared by every endpoint in the API. */
export interface ApiEnvelopeError {
  success: false;
  error: { code: string; message: string; details?: unknown };
  meta: { requestId: string; timestamp: string };
}

export interface ApiEnvelopeSuccess<T> {
  success: true;
  data: T;
  meta: { requestId: string; timestamp: string };
}

export function expectErrorEnvelope(res: RouteResponse): ApiEnvelopeError {
  const body = res.body as ApiEnvelopeError;
  if (body?.success !== false || typeof body?.error?.code !== 'string') {
    throw new Error(
      `Expected a standard error envelope, received: ${JSON.stringify(res.body).slice(0, 400)}`,
    );
  }
  return body;
}

export function expectSuccessEnvelope<T>(res: RouteResponse): ApiEnvelopeSuccess<T> {
  const body = res.body as ApiEnvelopeSuccess<T>;
  if (body?.success !== true) {
    throw new Error(
      `Expected a standard success envelope, received: ${JSON.stringify(res.body).slice(0, 400)}`,
    );
  }
  return body;
}
