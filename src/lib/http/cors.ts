import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { AppError } from '@/lib/utils/AppError';

const ALLOWED_METHODS = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
const ALLOWED_HEADERS =
  'Content-Type, Authorization, X-Request-Id, X-CSRF-Token, X-Client-Platform, Idempotency-Key, X-Idempotency-Key';
const EXPOSED_HEADERS = 'X-Request-Id, X-CSRF-Token';

export function validateAndBuildCorsHeaders(
  req: NextRequest | Request,
  allowedOrigins: readonly string[],
): Headers {
  const headers = new Headers();
  const origin = req.headers.get('origin');
  if (!origin) {
    return headers;
  }

  const allowlist = new Set(allowedOrigins);
  if (!allowlist.has(origin)) {
    throw new AppError(403, 'CORS_ORIGIN_DENIED', 'Origin is not permitted by CORS policy.');
  }

  headers.set('Access-Control-Allow-Origin', origin);
  headers.set('Access-Control-Allow-Credentials', 'true');
  headers.set('Access-Control-Allow-Methods', ALLOWED_METHODS);
  headers.set('Access-Control-Allow-Headers', ALLOWED_HEADERS);
  headers.set('Access-Control-Expose-Headers', EXPOSED_HEADERS);
  headers.set('Access-Control-Max-Age', '600');
  headers.set('Vary', 'Origin');

  return headers;
}

export function applyCorsHeaders(res: NextResponse, corsHeaders: Headers): NextResponse {
  corsHeaders.forEach((value, key) => {
    if (key.toLowerCase() === 'vary') {
      const existing = res.headers.get('vary');
      if (existing) {
        const merged = Array.from(
          new Set(
            `${existing}, ${value}`
              .split(',')
              .map((part) => part.trim())
              .filter(Boolean),
          ),
        ).join(', ');
        res.headers.set('Vary', merged);
        return;
      }
    }
    res.headers.set(key, value);
  });
  return res;
}

export function buildCorsPreflightResponse(
  req: NextRequest | Request,
  allowedOrigins: readonly string[],
  requestId: string,
): NextResponse {
  const corsHeaders = validateAndBuildCorsHeaders(req, allowedOrigins);
  corsHeaders.set('X-Request-Id', requestId);
  return new NextResponse(null, { status: 204, headers: corsHeaders });
}
